'use strict';
// Use Xvfb and an isolated profile. Live downloads are opt-in, into a new test profile only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {app, BaseWindow, BrowserWindow, session} = require('electron');
const url = 'https://chat.example.test/chat?t=manager';
const restart = process.env.FUSE_TEST_RESTART === '1';
const install = process.env.FUSE_TEST_DOWNLOAD === '1';
if (install) assert(!restart && !process.env.FUSE_VOICE_DATA);
const output = process.env.FUSE_TEST_OUTPUT;
const config = fs.realpathSync(process.env.XDG_CONFIG_HOME || '/');
assert(config.startsWith('/tmp/') && !app.isPackaged);
const profile = path.join(config, 'manager-test');
if (!restart) fs.mkdirSync(profile, {mode:0o700});
app.setPath('appData',profile);
app.setPath('userData',profile);
app.setPath('sessionData',profile);
process.env.FUSE_URL = url;
app.enableSandbox();
for (const flag of ['use-fake-device-for-media-stream','mute-audio','disable-background-networking']) app.commandLine.appendSwitch(flag);
app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
const section = `<section><h2>Appearance</h2><template data-desktop-gpu><input type="checkbox" data-desktop-gpu-toggle></template></section>`;
const html = `<!doctype html><title>Test chat</title><form data-chat-form><textarea data-chat-input></textarea><button data-chat-send>Send</button></form>${section}${section}`;

async function until(name, check) {
  const deadline = Date.now() + 12000;
  do {
    const found = await check();
    if (found) return found;
    await delay(35);
  } while (Date.now() < deadline);
  throw Error('Timed out: ' + name);
}

async function run() {
  const {protocol} = session.defaultSession;
  protocol.handle('http', () => Response.error());
  protocol.handle('https', req => req.url === url ? new Response(html,{headers:{'Content-Type':'text/html'}}) : Response.error());
  const parent = await until('main window', () => BaseWindow.getAllWindows()[0]);
  const child = test => parent.contentView.children.map(item => item.webContents).find(wc => wc && !wc.isDestroyed() && test(wc.getURL()));
  const site = await until('site', () => child(u => u === url));
  const bar = await until('bar', () => child(u => u.endsWith('/titlebar/index.html')));
  const modal = () => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/manager.html'));
  const controls = 'document.querySelectorAll("button[data-voice-models]")';
  await until('both appearance sections', () => site.executeJavaScript(`${controls}.length===2`));
  assert.equal(await site.executeJavaScript('typeof window.voiceModels'),'undefined');
  await site.executeJavaScript(`${controls}[0].click()`);
  await delay(150);
  assert(!modal(), 'untrusted page events must not open the manager');

  async function open(index) {
    parent.focus(); site.focus();
    await site.executeJavaScript(`${controls}[${index}].focus()`);
    for (const type of ['keyDown','keyUp']) site.sendInputEvent({type,keyCode:'Space'});
    const win = await until('Appearance manager', modal);
    const wc = win.webContents;
    await until('model catalog', () => wc.executeJavaScript('document.querySelectorAll("#recognition .row").length===3'));
    assert.equal(win.getParentWindow(),parent);
    assert(win.isModal());
    assert(wc.getLastWebPreferences().sandbox && wc.getLastWebPreferences().contextIsolation);
    assert(!wc.getLastWebPreferences().nodeIntegration);
    return win;
  }

  const first = await open(0);
  const wc = first.webContents;
  const read = () => wc.executeJavaScript('window.voiceModels.read()');
  const state = await read();
  assert.deepEqual(state.models.map(x=>x.id),['tiny.en','base.en','small.en','kokoro']);
  assert.equal(state.voices.length,10);
  if (output) {
    await wc.executeJavaScript('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
    fs.writeFileSync(path.join(output,'manager.png'),(await wc.capturePage()).toPNG());
  }
  if (process.env.FUSE_VOICE_DATA) {
    const installed = state.models.find(m=>m.id!=='kokoro' && m.installed);
    assert(installed && state.runtime && state.models.at(-1).installed);
    if (restart) {
      assert.equal(state.voice,'am_michael');
      assert.equal(state.selected,installed.id);
      assert.equal(state.enabled,true);
    } else {
      if (state.selected !== installed.id) await wc.executeJavaScript(`voiceModels.command('select', '${installed.id}')`);
      await wc.executeJavaScript(`voiceModels.command('voice', 'am_michael')`);
      await wc.executeJavaScript(`voiceModels.command('enable', false)`);
      await until('disabled voice', () => bar.executeJavaScript('!document.querySelector("#voice-call").checkVisibility()'));
      await wc.executeJavaScript(`voiceModels.command('enable', true)`);
    }
    await until('enabled voice', () => bar.executeJavaScript('document.querySelector("#voice-call:enabled").checkVisibility()'));
  } else {
    assert(!state.ready && !state.enabled && !state.runtime);
    assert.equal(await wc.executeJavaScript('document.querySelector("#recognition .action").innerText'),'Set up');
    if (install) {
      const result = await wc.executeJavaScript(`new Promise(resolve => {
        let progress = false;
        voiceModels.onChange(state => {
          if (state.progress?.total > 0 && state.progress.received > 0) progress = true;
          if (state.error || state.ready && !state.progress) resolve({state,progress});
        });
        document.querySelector('#recognition .action').click();
      })`);
      assert.equal(result.state.error, null);
      assert(result.progress && result.state.enabled && result.state.runtime);
      assert.equal(result.state.selected, 'tiny.en');
      await until('remove action', () => wc.executeJavaScript('!!document.querySelector("#recognition .remove:enabled")'));
      await wc.executeJavaScript('document.querySelector("#recognition .remove").click()');
      assert(await wc.executeJavaScript('document.querySelector("dialog").open'));
      await wc.executeJavaScript('document.querySelector("dialog [value=remove]").click()');
      await until('uninstall', async () => !(await read()).enabled);
      const after = await read();
      assert(!after.models[0].installed && after.models.at(-1).installed);
      console.log('PASS: fresh installation, progress, confirmed removal and preserved Kokoro');
    }
  }
  first.destroy();
  if (process.env.FUSE_VOICE_DATA) {
    await bar.executeJavaScript('document.querySelector("#voice-call").click()');
    const panel = await until('voice panel', () => child(u=>u.endsWith('/call.html')));
    assert.equal(await panel.executeJavaScript('typeof window.voiceModels'),'undefined');
    assert.equal(await panel.executeJavaScript('document.querySelectorAll("[data-voice-models]").length'),0);
  }
  const second = await open(1);
  if (process.env.FUSE_VOICE_DATA) {
    const current = await second.webContents.executeJavaScript('voiceModels.read()');
    assert(current.busy);
    assert.equal(current.voice,'am_michael');
    assert.equal(await second.webContents.executeJavaScript('document.querySelector("#voice").disabled'),true);
  }
  console.log('PASS: trusted Appearance controls, manager isolation, model state, voice panel lockout');
}
function fail(e) { console.error('FAIL:',e); app.exit(1); }
process.once('uncaughtException', fail);
setTimeout(()=>fail(Error('test timeout')),install ? 300000 : 42000);
app.whenReady().then(run).then(()=>app.exit(0),fail);
require('../main.js');
