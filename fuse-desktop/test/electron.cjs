'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {app, BaseWindow, session} = require('electron');

const url = 'https://chat.example.test/chat?t=fixture';
const transient = process.env.FUSE_TEST_TRANSIENT === '1';
const extra = process.env.FUSE_FOLLOWUP_WAV;
const cancelExtra = process.env.FUSE_TEST_CANCEL === '1';
const summary = transient ? 'The response is ready.' : 'The isolated voice call received exactly one message.';
const output = process.env.FUSE_TEST_OUTPUT;
let step = 'initializing';
let finished = false;

function finish(error) {
  if (finished) return;
  finished = true;
  if (error) console.error(`FAIL: ${step}`, error);
  else console.log('PASS:', extra ? (cancelExtra ? 'cancelled follow-up' : 'verified follow-up with Send now') : transient ? 'two turns with queued submission and disabled editor' : 'one voice turn', 'summary, resumed listening, hangup, panel closed, model unchanged');
  app.exit(error ? 1 : 0);
}

process.once('uncaughtException', finish);
process.once('unhandledRejection', finish);
setTimeout(() => finish(Error('120 second timeout')), 120000);

const fixture = String.raw`<!doctype html>
<meta charset="utf-8"><title>Isolated chat</title>
<h1 data-chat-title>Voice fixture</h1>
<label>Model <select id="model"><option>Other</option><option selected>Chosen</option></select></label>
<div data-chat-log></div>
<form data-chat-form>
  <textarea data-chat-input aria-label="Message"></textarea>
  <button data-chat-send aria-label="Send" type="submit">Send</button>
</form>
<script>
  const field = document.querySelector('textarea');
  const model = document.querySelector('#model');
  window.turns = [];
  window.modelChanges = 0;
  const submit = document.querySelector('[data-chat-send]');
  function mode(stop) {
    submit.classList.toggle('is-stop', stop);
    submit.innerText = submit.ariaLabel = stop ? 'Stop' : 'Send';
    submit.title = stop ? 'Stop (Esc twice)' : '';
  }
  window.forced = 0;
  window.stops = 0;
  field.oninput = () => mode(false);
  model.onchange = () => window.modelChanges++;
  document.querySelector('form').onsubmit = event => {
    event.preventDefault();
    if (submit.classList.contains('is-stop')) { window.stops++; return; }
    const text = field.value;
    window.turns.push({text, model: model.value});
    field.value = '';
    const match = text.match(/\n\n\[Voice call ([a-f0-9]{8})\]/);
    if (!match) return;
    const tag = match[1];
    const message = document.createElement('article');
    message.className = 'chat-assistant';
    const paragraph = document.createElement('p');
    paragraph.textContent = 'Voice ' + tag + ': ' + ${JSON.stringify(summary)} + ' End ' + tag;
    message.append('Written answer stays in the chat.', paragraph);
    if (${Boolean(extra)}) {
      mode(true);
      window.releaseReply = () => { mode(false); document.querySelector('[data-chat-log]').append(message); };
      if (window.turns.length === 1) return;
      const row = document.createElement('div');
      row.setAttribute('data-chat-queue', '');
      row.innerHTML = '<div class="chat-qrow"><span class="chat-qrow-text"></span><button class="chat-qrow-btn is-send" data-queue-send="0" type="button" aria-label="Send now" title="Stop the current reply and send this message now">Send now</button></div>';
      row.querySelector('span').title = row.querySelector('span').textContent = text;
      row.querySelector('button').onclick = () => {window.forced++; row.remove(); window.releaseReply();};
      field.form.prepend(row);
    } else if (${transient}) {
      const queue = document.createElement('div');
      queue.setAttribute('data-chat-queue', '');
      queue.textContent = 'Sending';
      field.form.append(queue);
      field.disabled = true;
      setTimeout(() => {
        queue.remove();
        document.querySelector('[data-chat-log]').append(message);
      }, 950);
    } else {
      document.querySelector('[data-chat-log]').append(message);
    }
  };
</script>`;

function configure() {
  const wav = process.env.FUSE_TEST_WAV;
  if (extra) assert(!transient && path.isAbsolute(extra) && fs.statSync(extra).isFile());
  assert(wav && path.isAbsolute(wav) && fs.statSync(wav).isFile(), 'Set FUSE_TEST_WAV to an absolute WAV file path');
  const config = fs.realpathSync(process.env.XDG_CONFIG_HOME || '/');
  assert(config.startsWith('/tmp/'), 'Launch with XDG_CONFIG_HOME=$(mktemp -d /tmp/fuse-test.XXXXXXXX)');
  assert(!app.isPackaged, 'Run from source with Electron');
  const profile = fs.mkdtempSync(path.join(config, 'profile-'));
  app.setPath('appData', config);
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  process.env.FUSE_VOICE_DATA ||= path.resolve(__dirname, '../voice-runtime/engine');
  process.env.FUSE_URL = url;
  for (const flag of ['use-fake-device-for-media-stream', 'use-fake-ui-for-media-stream', 'mute-audio', 'disable-background-networking', 'no-proxy-server']) {
    app.commandLine.appendSwitch(flag);
  }
  app.commandLine.appendSwitch('use-file-for-fake-audio-capture', wav);
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
  if (output) fs.mkdirSync(output, {recursive: true});
}

function intercept() {
  const {protocol} = session.defaultSession;
  protocol.handle('http', () => Response.error());
  protocol.handle('https', request => {
    if (request.url !== url || request.method !== 'GET') return Response.error();
    return new Response(fixture, {headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'}});
  });
}

async function until(description, check) {
  step = description;
  console.log(step);
  for (;;) {
    const result = await check();
    if (result) return result;
    await delay(50);
  }
}

function view(win, matches) {
  return win.contentView.children.find(child => {
    const wc = child.webContents;
    return wc && !wc.isDestroyed() && matches(wc.getURL()) && !wc.isLoadingMainFrame() && child.getVisible();
  })?.webContents;
}

async function click(wc, id) {
  step = `click #${id}`;
  await wc.executeJavaScript(`(() => {
    const button = document.getElementById(${JSON.stringify(id)});
    if (!button || button.disabled || !button.checkVisibility() || !button.getClientRects().length) {
      throw Error('Missing or unavailable button: ${id}');
    }
    button.click();
  })()`, true);
}

async function screenshot(wc, name) {
  if (!output) return;
  await wc.executeJavaScript('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
  const image = await wc.capturePage();
  assert(!image.isEmpty(), `Empty screenshot: ${name}`);
  fs.writeFileSync(path.join(output, `${name}.png`), image.toPNG());
}

async function smoke() {
  const win = await until('desktop window', () => BaseWindow.getAllWindows()[0]);
  const site = await until('fixture', () => view(win, value => value === url));
  const bar = await until('titlebar', () => view(win, value => value.endsWith('/titlebar/index.html')));
  const isPanel = value => value.startsWith('file:') && new URL(value).pathname.endsWith('/call.html');
  assert(!view(win, isPanel));
  const chat = () => site.executeJavaScript(`({turns: window.turns, changes: window.modelChanges,
    model: document.querySelector('#model').value, draft: document.querySelector('textarea').value})`);
  assert.deepEqual(await chat(), {turns: [], changes: 0, model: 'Chosen', draft: ''});
  await screenshot(bar, 'titlebar');
  await click(bar, 'voice-call');
  const panel = await until('voice panel', () => view(win, isPanel));
  const bounds = wc => win.contentView.children.find(child => child.webContents === wc).getBounds();
  assert.equal(bounds(site).width, win.contentView.getBounds().width);
  assert(bounds(panel).width <= 304 && bounds(panel).height <= 400);
  assert(bounds(panel).x > 0 && bounds(panel).y > bounds(bar).height);
  const state = (...expected) => until(`panel: ${expected.join(' or ')}`, async () => {
    const ui = await panel.executeJavaScript(`({state: document.body.dataset.state,
      caption: document.getElementById('caption').innerText, detail: document.getElementById('detail').textContent})`);
    if (expected.includes(ui.state)) return ui;
    if (['error', 'ended'].includes(ui.state)) throw Error(`${ui.state}: ${ui.detail}`);
  });
  await state('idle');
  await click(panel, 'start');
  await state('listening');
  await screenshot(panel, 'listening');
  if (transient) {
    // Resize from a full-height design to the compact dock during capture.
    await panel.executeJavaScript('document.querySelector("#appearance").focus()');
    panel.focus();
    for (let i = 0; i < 5; i++) {
      for (const type of ['keyDown', 'keyUp']) panel.sendInputEvent({type, keyCode: 'Down'});
    }
    await until('live Glide switch', () => panel.executeJavaScript('document.body.dataset.theme === "Glide"'));
    assert.equal(await panel.executeJavaScript('document.body.dataset.state'), 'listening');
    assert.equal(bounds(panel).height, 222);
    assert.equal(bounds(site).width, win.contentView.getBounds().width);
  }
  const draft = await state('preview', 'review');
  assert(draft.caption.trim(), 'Empty transcription');
  if (extra) {
    // Chromium replays the same fake WAV on each mic open. Supply a distinct
    // synthetic second track after checking the real permission request.
    const wav = fs.readFileSync(extra).toString('base64');
    await panel.executeJavaScript(`(() => {
      const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async options => {
        navigator.mediaDevices.getUserMedia = get;
        const mic = await get(options);
        mic.getTracks().forEach(track => track.stop());
        const ctx = new AudioContext();
        const source = ctx.createBufferSource();
        source.buffer = await ctx.decodeAudioData(Uint8Array.from(atob('${wav}'), c=>c.charCodeAt(0)).buffer);
        const output = ctx.createMediaStreamDestination();
        source.connect(output); source.start();
        source.onended = () => ctx.close();
        return output.stream;
      };
    })()`, true);
  }
  if (draft.state === 'review') await click(panel, 'send');
  if (extra) {
    await state('thinking');
    await screenshot(panel, 'thinking');
    const follow = await state('followup');
    assert.match(follow.caption, /build/i);
    assert.doesNotMatch(follow.caption, /hey[, ]+fuse/i);
    assert.equal((await chat()).turns.length, 1);
    await screenshot(panel, 'followup');
    if (cancelExtra) {
      await click(panel,'retry');
      await state('thinking');
      await site.executeJavaScript('window.releaseReply()');
    }
  }
  assert.equal((await state('speaking')).caption, summary);
  if (extra) {
    assert.equal(await site.executeJavaScript('window.stops'), 0);
    assert.equal(await site.executeJavaScript('window.forced'), cancelExtra ? 0 : 1);
    if (!cancelExtra) assert.match((await chat()).turns[1].text, /build/i);
  }
  await screenshot(panel, 'speaking');
  if (transient) {
    await state('starting');
    await site.executeJavaScript('setTimeout(() => { field.disabled = false; }, 800); true');
  }
  await state('listening');
  if (transient) {
    assert.equal((await chat()).turns.length, 1);
    const second = await state('preview', 'review');
    if (second.state === 'review') await click(panel, 'send');
    assert.equal((await state('speaking')).caption, summary);
    await site.executeJavaScript('field.disabled = false');
    await state('listening');
    assert.equal((await chat()).turns[1].text.split('\n\n[Voice call ')[0], second.caption);
  }
  await click(panel, 'end');
  await state('ended');
  assert.equal(await panel.executeJavaScript('document.querySelector("#start span").innerText'), 'Restart AI Voice');
  if (transient) {
    await site.executeJavaScript('field.value = "Keep this draft"');
    await click(panel, 'start');
    await state('error');
    assert.equal(await panel.executeJavaScript('document.querySelector("#status").innerText'), 'Voice interrupted');
    assert.equal(await panel.executeJavaScript('document.querySelector("#start span").innerText'), 'Restart AI Voice');
    await screenshot(panel, 'interrupted');
    assert.equal((await chat()).draft, 'Keep this draft');
    await site.executeJavaScript('field.value = ""');
  }
  await click(bar, 'voice-call');
  await until('panel closed', () => !view(win, isPanel));
  await delay(2200); // Wait beyond the automatic send countdown.
  assert.equal(site.getURL(), url);
  const result = await chat();
  assert.equal(result.turns.length, transient || (extra && !cancelExtra) ? 2 : 1);
  assert.equal(result.turns[0].text.split('\n\n[Voice call ')[0], draft.caption);
  assert.equal(result.turns[0].model, 'Chosen');
  assert.equal(result.model, 'Chosen');
  assert.equal(result.changes, 0);
  assert.equal(result.draft, '');
}

try {
  configure();
  // Install the protocol before main.js registers its own ready callback.
  app.whenReady().then(() => {
    try { intercept(); } catch (error) { return finish(error); }
    smoke().then(() => finish(), finish);
  });
  require('../main.js');
} catch (error) {
  finish(error);
}
