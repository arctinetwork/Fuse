'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {EventEmitter} = require('node:events');
const vm = require('node:vm');
const {attachProvider} = require('../voice/provider.cjs');

const preload = readFileSync(require.resolve('../site-preload.js'), 'utf8');
const origin = 'https://chat.example.test:8443';
const env = {FUSE_VOICE_HOST:'studio-pc', FUSE_VOICE_ORIGIN:origin};
const id = 'f'.repeat(32), other = '1'.repeat(32);
const wav = Buffer.from('fixture').toString('base64');

// Run the real isolated preload and main IPC handler against fake browser,
// Electron and model boundaries. No account, network or model files needed.
function fixture(overrides = {}) {
  const sockets = [], workers = [], timers = new Map();
  const ipcRenderer = new EventEmitter();
  const location = new URL(overrides.url ?? origin + '/chat/thread');
  const cookies = new EventEmitter();
  const wc = Object.assign(new EventEmitter(), {
    ipc:{handle(channel, fn) { assert.equal(channel, 'voice-provider'); wc.handle = fn; }},
    session:{cookies}, mainFrame:{get url() { return location.href; }},
    getURL:() => location.href, isDestroyed:() => false, isCrashed:() => false,
    send:(name, state) => ipcRenderer.emit(name, {}, state),
  });
  const event = {sender:wc, senderFrame:wc.mainFrame};
  ipcRenderer.invoke = (channel, ...args) => {
    assert.equal(channel, 'voice-provider');
    return wc.handle(event, ...args);
  };
  class Socket {
    sent = [];
    constructor(url) { this.url = url; sockets.push(this); }
    send(json) { this.sent.push(JSON.parse(json)); }
    receive(message) { return this.onmessage({data:JSON.stringify(message)}); }
    close() { this.closed = true; this.onclose(); }
  }
  const window = {addEventListener() {}};
  vm.runInNewContext(preload, {
    require(name) { assert.equal(name, 'electron'); return {ipcRenderer}; },
    location, window, WebSocket:Socket,
    document:{addEventListener() {}, querySelector(selector) {
      if (selector === 'dialog#desktop-voice') return overrides.mobile === false ? null : {};
      assert.equal(selector, 'meta[name="csrf-token"]');
      return {getAttribute:() => overrides.csrf ?? 'test-token'};
    }},
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout:fn => timers.delete(fn),
  });
  class Speech {
    pulls = 0;
    stops = 0;
    constructor(root, options) { this.options = options; workers.push(this); }
    async warm() { await overrides.warm; }
    async listen(bytes) {
      assert.equal(bytes.toString(), 'fixture');
      return {text:'transcript', reliable:true};
    }
    async *stream(text) {
      for (let i = 0; i < 2; i++) {
        this.pulls++;
        yield Buffer.from(text + i + i);
      }
    }
    stop() { this.stops++; }
    close() { this.closed = true; }
  }
  const manager = {enabled:overrides.enabled ?? true, model:'tiny.en', options() {
    return {data:'/private', model:this.model, voice:'af_heart'};
  }};
  const provider = attachProvider(wc, {
    manager, origin:() => overrides.origin ?? origin, busy:() => overrides.busy, root:'/runtime',
  }, overrides.env ?? env, Speech);
  wc.emit('did-finish-load');
  function tick(ms) {
    assert.deepEqual([...timers.values()], [ms]);
    const [fn] = timers.keys();
    timers.delete(fn);
    fn();
  }
  return {provider, event, wc, manager, location, sockets, workers, tick, timers, cookies};
}

test('sharing needs explicit host, exact HTTPS app origin, enabled local voice, chat and CSRF', () => {
  for (const settings of [
    {mobile:false}, {env:{}}, {env:{FUSE_VOICE_HOST:'test'}}, {env:{FUSE_VOICE_ORIGIN:origin}},
    {env:{...env, FUSE_VOICE_HOST:'../test'}}, {env:{...env, FUSE_VOICE_HOST:'local'}},
    {env:{...env, FUSE_VOICE_ORIGIN:origin + '/'}}, {origin:'https://another.test'},
    {url:origin + '/chatty'}, {url:'https://another.test/chat'}, {csrf:''}, {enabled:false}, {busy:true},
  ]) assert.equal(fixture(settings).sockets.length, 0);
});

test('cookie socket handshake has no URL secrets, unready servers back off without warming', async () => {
  const {sockets, workers, tick} = fixture();
  for (const ms of [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
    const ws = sockets.at(-1);
    assert.equal(ws.url, 'wss://chat.example.test:8443/speech/desktop');
    ws.onopen();
    assert.deepEqual(ws.sent, [{host:'studio-pc', csrf:'test-token', model:'tiny.en', voice:'af_heart'}]);
    if (ms === 1000) tick(15000);
    else ws.close();
    tick(ms);
  }
  assert.equal(workers.length, 0);
  const ws = sockets.at(-1);
  await ws.receive({ready:true});
  assert.equal(workers.length, 1);
  tick(75000);
  assert(workers[0].closed);
  tick(1000);
});

test('one worker, checked transcript, one chunk per pull and silent stale/cancel handling', async () => {
  const {sockets:[ws], workers} = fixture();
  await ws.receive({ready:true});
  const [worker] = workers;
  await ws.receive({ping:true});
  await ws.receive({id, op:'listen', wav});
  await ws.receive({id:other, op:'speak', text:'Hi'});
  assert.equal(worker.pulls, 1);
  await ws.receive({id, op:'next'});
  await ws.receive({id, op:'cancel'});
  assert.equal(worker.pulls, 1);
  assert.equal(worker.stops, 0);
  await ws.receive({id:other, op:'next'});
  await ws.receive({id:other, op:'next'});
  assert.deepEqual(ws.sent, [{pong:true}, {id, text:'transcript', reliable:true},
    {id:other, pcm:'SGkwMA=='}, {id:other, pcm:'SGkxMQ=='}, {id:other, done:true}]);
  assert.equal(workers.length, 1);
});

test('cancel while warming or listening cannot reply to a later turn', async () => {
  const warm = Promise.withResolvers(), listen = Promise.withResolvers();
  const {sockets:[ws], workers} = fixture({warm:warm.promise});
  const warming = ws.receive({ready:true});
  const first = ws.receive({id, op:'listen', wav});
  await ws.receive({id, op:'cancel'});
  warm.resolve();
  await Promise.all([warming, first]);
  assert.equal(workers[0].stops, 0);
  workers[0].listen = () => listen.promise;
  const second = ws.receive({id:other, op:'listen', wav});
  await ws.receive({ping:true});
  await ws.receive({id:other, op:'cancel'});
  await ws.receive({id, op:'speak', text:'Hi'});
  listen.resolve({text:'stale', reliable:true});
  await second;
  await ws.receive({id, op:'cancel'});
  await ws.receive({id, op:'next'});
  assert.equal(workers[0].stops, 2);
  assert.deepEqual(ws.sent, [{pong:true}, {id, pcm:'SGkwMA=='}]);
});

test('main rejects non-site frames, foreign URLs, stale generations and malformed requests', async () => {
  const {wc, event, location, sockets:[ws], workers} = fixture();
  for (const bad of [{...event, sender:{}}, {...event, senderFrame:{}}, {...event, senderFrame:null}]) {
    assert.equal(await wc.handle(bad, 1, 'warm'), null);
  }
  location.pathname = '/login';
  assert.equal(await wc.handle(event, 1, 'warm'), null);
  location.pathname = '/chat';
  assert.equal(await wc.handle(event, 0, 'warm'), null);
  assert.equal(workers.length, 0);
  await ws.receive({ready:true});
  for (const message of [{op:'disconnect'}, {op:'warm'}, {op:'listen', wav:'!'},
    {op:'listen', wav:'a'.repeat(1_280_061)}, {op:'speak', text:'x'.repeat(601)}, {op:'speak', text:'\0'}]) {
    await ws.receive({id, ...message});
    assert.deepEqual(ws.sent.pop(), {id, error:true});
  }
  assert(!workers[0].closed);
  await ws.receive({op:'speak', id:'wrong', text:'test'});
  assert(workers[0].closed);
});

test('local priority, model changes, navigation, logout and renderer exit release the worker', async () => {
  const settings = {};
  const {provider, sockets, workers, wc, manager, cookies, timers} = fixture(settings);
  await sockets[0].receive({ready:true});
  settings.busy = true;
  provider.suspend();
  provider.refresh();
  assert(workers[0].closed && sockets[0].closed);
  assert.equal(timers.size, 0);
  manager.model = 'small.en';
  settings.busy = false;
  provider.refresh();
  await sockets[1].receive({ready:true});
  assert.equal(workers[1].options.model, 'small.en');
  wc.emit('did-start-navigation', {isMainFrame:true, isSameDocument:false});
  assert(workers[1].closed);
  wc.emit('did-finish-load');
  await sockets[2].receive({ready:true});
  const cookie = {name:'session', domain:'chat.example.test'};
  cookies.emit('changed', {}, cookie, 'overwrite', true);
  assert(!workers[2].closed);
  cookies.emit('changed', {}, cookie, 'expired-overwrite', true);
  provider.refresh();
  assert(workers[2].closed);
  assert.equal(sockets.length, 3);
  wc.emit('did-finish-load');
  await sockets[3].receive({ready:true});
  wc.emit('render-process-gone');
  assert(workers[3].closed);
  wc.emit('destroyed');
  assert.equal(cookies.listenerCount('changed'), 0);
});
