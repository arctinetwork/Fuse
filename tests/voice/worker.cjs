// Stand in for Electron's window, keeping the real provider and local speech worker.
'use strict';
const {EventEmitter} = require('node:events');
const {createInterface} = require('node:readline');
const {resolve} = require('node:path');
const {attachProvider} = require('../../fuse-desktop/voice/provider.cjs');

const origin = 'https://testserver';
const url = origin + '/chat';
const options = {data:process.env.FUSE_VOICE_DATA, model:'small.en', voice:'af_heart'};
const wc = Object.assign(new EventEmitter(), {
  ipc:{handle(channel, fn) { wc.handle = fn; }}, session:{cookies:new EventEmitter()},
  mainFrame:{url}, getURL:() => url, isDestroyed:() => false, isCrashed:() => false,
  send(name, state) { wc.state = state; },
});
const provider = attachProvider(wc, {
  root:resolve(__dirname, '../../fuse-desktop/voice-runtime'), origin:() => origin,
  busy:() => false, manager:{enabled:true, options:() => options},
}, {FUSE_VOICE_HOST:'main', FUSE_VOICE_ORIGIN:origin});
wc.emit('did-finish-load');
const invoke = (...args) => wc.handle({sender:wc, senderFrame:wc.mainFrame}, wc.state.generation, ...args);
(async () => {
  if (!await invoke('warm')) throw Error('Speech models unavailable');
  console.log(JSON.stringify(wc.state));
  for await (const line of createInterface({input:process.stdin})) {
    const {op, id, text, wav} = JSON.parse(line);
    const reply = await invoke(op, id, text ?? wav);
    if (reply) console.log(JSON.stringify(reply));
  }
})().finally(() => provider.suspend());
