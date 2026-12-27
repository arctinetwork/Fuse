'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {app, BaseWindow, session} = require('electron');

const url = 'https://chat.example.test/chat?t=fixture';
const themes = ['Facet', 'Aurora', 'Relay', 'Radar', 'Bloom', 'Glide', 'Orbit', 'Ember', 'Verse', 'Horizon'];
const siteSelect = 'select[data-voice-appearance]';
const panelSelect = 'select#appearance';
const restart = process.env.FUSE_TEST_RESTART === '1';
const output = process.env.FUSE_TEST_OUTPUT;
const section = `<section class="appearance-page"><h2>Appearance</h2>
  <template data-desktop-gpu>
    <label>Use hardware acceleration <input type="checkbox" data-desktop-gpu-toggle></label>
    <p data-desktop-gpu-note></p>
  </template>
</section>`;
const fixture = `<!doctype html>
<meta charset="utf-8"><title>Isolated chat</title>
<h1 data-chat-title>Test chat</h1>
<div data-chat-log></div>
<form data-chat-form><textarea data-chat-input aria-label="Message"></textarea>
<button data-chat-send type="submit">Send</button></form>
${section}${section}`;

let step = 'initializing';
let finished = false;
function finish(error) {
  if (finished) return;
  finished = true;
  if (error) console.error(`FAIL: ${step}`, error);
  else console.log('PASS:', restart ? 'restored Horizon' : 'default Facet', 'site and panel sync, 10 voice layouts, reopened Horizon');
  app.exit(error ? 1 : 0);
}
process.once('uncaughtException', finish);
process.once('unhandledRejection', finish);
setTimeout(() => finish(Error('60 second timeout')), 60000);

function configure() {
  assert(!app.isPackaged, 'Run from source with Electron');
  const config = fs.realpathSync(process.env.XDG_CONFIG_HOME || '/');
  assert(config.startsWith('/tmp/'), 'Launch with XDG_CONFIG_HOME=$(mktemp -d /tmp/fuse-test.XXXXXXXX)');
  // Only reuse this isolated test profile on an explicit restart.
  const data = path.join(config, 'appearance-test');
  const profile = path.join(data, 'profile');
  if (restart) assert.equal(fs.realpathSync(profile), profile);
  else {
    fs.mkdirSync(data, {mode: 0o700});
    fs.mkdirSync(profile, {mode: 0o700});
  }
  app.setPath('appData', data);
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  process.env.FUSE_VOICE_DATA ||= path.resolve(__dirname, '../voice-runtime/engine');
  process.env.FUSE_URL = url;
  for (const flag of ['use-fake-device-for-media-stream', 'mute-audio', 'disable-background-networking', 'no-proxy-server']) {
    app.commandLine.appendSwitch(flag);
  }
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
  const deadline = Date.now() + 8000;
  do {
    const result = await check();
    if (result) return result;
    await delay(50);
  } while (Date.now() < deadline);
  throw Error(`Timed out waiting for ${description}`);
}

function view(win, matches) {
  return win.contentView.children.find(child => {
    const wc = child.webContents;
    return wc && !wc.isDestroyed() && matches(wc.getURL()) && !wc.isLoadingMainFrame() && child.getVisible();
  })?.webContents;
}

async function checkOptions(wc, selector, count) {
  const lists = await wc.executeJavaScript(`Array.from(document.querySelectorAll('${selector}'),
    select => Array.from(select.options, option => option.value))`);
  assert.equal(lists.length, count, selector);
  for (const list of lists) assert.deepEqual(list, themes, selector);
}

async function choose(wc, selector, index, keyCode, expected) {
  step = `${selector}[${index}] ${keyCode} to ${expected}`;
  wc.focus();
  await wc.executeJavaScript(`(() => {
    const select = document.querySelectorAll('${selector}')[${index}];
    select.focus();
    if (document.activeElement !== select || !select.checkVisibility()) throw Error('Select unavailable');
    window.lastTrustedChoice = null;
    select.addEventListener('change', event => {
      if (event.isTrusted) window.lastTrustedChoice = select.value;
    }, {once: true, capture: true});
  })()`);
  for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({type, keyCode});
  await until(`trusted change: ${step}`, () => wc.executeJavaScript(`window.lastTrustedChoice === '${expected}'`));
}

async function layout(panel, theme) {
  step = `${theme} speaking layout`;
  const caption = 'The voice preview is ready.';
  await panel.executeJavaScript(`callSurface.render({state:'speaking', caption:'${caption}', speaker:'Fuse', chat:'Test chat'});
    new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
  const problem = await panel.executeJavaScript(`(() => {
    try {
    if (document.body.dataset.theme !== '${theme}' || document.body.dataset.state !== 'speaking' ||
        document.querySelector('#caption').textContent !== '${caption}') throw Error('Unexpected speaking view');
    for (const selector of ['.stage canvas', '#caption', '#appearance', '#end']) {
      const element = document.querySelector(selector);
      const box = element.getBoundingClientRect();
      if (!element.checkVisibility() || !box.width || !box.height || box.x < -1 || box.y < -1 ||
          box.right > innerWidth + 1 || box.bottom > innerHeight + 1) throw Error('Hidden or clipped: ' + selector);
    }
    const canvas = document.querySelector('.stage canvas');
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    const colors = new Uint32Array(pixels.buffer);
    if (!colors.some(pixel => pixel !== colors[0])) throw Error('Blank voice canvas');
    } catch (err) { return err.message; }
  })()`);
  assert(!problem, problem);
  if (output) {
    const image = await panel.capturePage();
    assert(!image.isEmpty(), `Empty screenshot: ${theme}`);
    fs.writeFileSync(path.join(output, `${theme}.png`), image.toPNG());
  }
  const clipped = await panel.executeJavaScript(`(() => {
    for (const state of ['idle','starting','transcribing','thinking','preview','followup','review','paused','error','ended']) {
      const hasText = ['thinking','preview','followup','review'].includes(state);
      callSurface.render({state, muted: state === 'paused', chat:'A long chat title '.repeat(6),
        detail:'Check the selected chat, open dialogs and unsent drafts.',
        speaker:hasText?'You':'', caption:hasText?'A long transcribed request. '.repeat(16):''});
      for (const el of document.querySelectorAll('canvas,#status,#appearance,#caption,.controls button,footer')) {
        if (!el.checkVisibility()) continue;
        const b=el.getBoundingClientRect();
        if (b.width<1 || b.height<1 || b.left < -1 || b.top < -1 || b.right > innerWidth+1 || b.bottom > innerHeight+1) {
          return state + ': ' + (el.id || el.tagName) + ' ' + JSON.stringify(b);
        }
      }
    }
    callSurface.render({state:'idle'});
    return null;
  })()`);
  assert(!clipped, `${theme}: ${clipped}`);
}

async function smoke() {
  const win = await until('desktop window', () => BaseWindow.getAllWindows()[0]);
  const site = await until('fixture', () => view(win, value => value === url));
  const bar = await until('titlebar', () => view(win, value => value.endsWith('/titlebar/index.html')));
  const voice = () => view(win, value => value.startsWith('file:') && new URL(value).pathname.endsWith('/call.html'));
  const toggle = async () => {
    await until('voice button enabled', () => bar.executeJavaScript(`!!document.querySelector('#voice-call:enabled')`));
    await bar.executeJavaScript(`document.getElementById('voice-call').click()`, true);
  };
  if (restart) win.setSize(820, 480);
  const initial = restart ? 'Horizon' : 'Facet';
  const siteShows = theme => site.executeJavaScript(`(() => {
    const controls = document.querySelectorAll('${siteSelect}');
    return controls.length === 2 && Array.from(controls).every(select => select.value === '${theme}');
  })()`);
  await until(`both Appearance sections: ${initial}`, async () => await siteShows(initial) && site.executeJavaScript(`
    document.querySelectorAll('section.appearance-page').length === 2 &&
    Array.from(document.querySelectorAll('section.appearance-page')).every(section => {
      const select = section.querySelector('${siteSelect}');
      const gpu = section.querySelector('[data-desktop-gpu-toggle]');
      return select && gpu && (select.compareDocumentPosition(gpu) & Node.DOCUMENT_POSITION_FOLLOWING);
    })`));
  await checkOptions(site, siteSelect, 2);
  assert(!voice());
  win.focus();
  await toggle();
  const panel = await until('voice panel', voice);
  const synced = (wc, theme) => until(`site and panel: ${theme}`, async () => await siteShows(theme) &&
    wc.executeJavaScript(`document.body.dataset.theme === '${theme}' && document.querySelector('${panelSelect}')?.value === '${theme}'`));
  await synced(panel, initial);
  await checkOptions(panel, panelSelect, 1);
  await choose(site, siteSelect, 0, restart ? 'Home' : 'Down', restart ? 'Facet' : 'Aurora');
  await synced(panel, restart ? 'Facet' : 'Aurora');
  await choose(site, siteSelect, 1, 'End', 'Horizon');
  await synced(panel, 'Horizon');
  for (const theme of themes) {
    await choose(panel, panelSelect, 0, theme === 'Facet' ? 'Home' : 'Down', theme);
    await synced(panel, theme);
    await layout(panel, theme);
    console.log('Checked', theme);
  }
  await toggle();
  await until('panel closed', () => !voice() && panel.isDestroyed());
  await toggle();
  const reopened = await until('panel reopened', voice);
  await synced(reopened, 'Horizon');
  assert.equal(site.getURL(), url);
}

try {
  configure();
  // Register the offline fixture before main.js registers its ready callback.
  app.whenReady().then(async () => {
    intercept();
    await smoke();
  }).then(() => finish(), finish);
  require('../main.js');
} catch (error) {
  finish(error);
}
