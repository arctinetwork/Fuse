'use strict';

const {BrowserWindow, session} = require('electron');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {ModelManager} = require('./model-manager.cjs');

// The remote Appearance section may open this window but cannot install, select
// or delete files. Only this bundled top-level renderer receives those methods.
function createManager(options, refresh) {
  let dialog;
  let previous = false;
  const file = path.join(__dirname, 'manager.html');
  const href = pathToFileURL(file).href;
  function changed(state) {
    if (previous !== manager.enabled || (!dialog && !manager.running)) {
      previous = manager.enabled;
      refresh();
    }
    const wc = dialog?.webContents;
    if (wc && !wc.isDestroyed() && wc.getURL() === href) wc.send('voice-models:state', state);
  }
  const manager = new ModelManager({...options, changed});
  function open(parent) {
    if (dialog && !dialog.isDestroyed()) {
      dialog.focus();
      return;
    }
    const isolated = session.fromPartition('local-model-manager', {cache:false});
    const allowed = new Set(['manager.html','manager.css','manager.js'].map(name => pathToFileURL(path.join(__dirname,name)).href));
    isolated.webRequest.onBeforeRequest((request, reply) => reply({cancel:!allowed.has(request.url)}));
    isolated.setPermissionRequestHandler((_sender, _permission, reply) => reply(false));
    isolated.setPermissionCheckHandler(() => false);
    const win = dialog = new BrowserWindow({
      parent, modal:true, show:false, width:540, height:680, minWidth:395, minHeight:540,
      title:'Voice models', autoHideMenuBar:true, webPreferences:{
        session:isolated, sandbox:true, contextIsolation:true, nodeIntegration:false,
        preload:path.join(__dirname,'manager-preload.cjs'),
      },
    });
    win.setMenu(null);
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({action:'deny'}));
    for (const event of ['will-navigate','will-attach-webview']) wc.on(event, e => e.preventDefault());
    const local = event => event.sender === wc && event.senderFrame === wc.mainFrame && wc.getURL() === href;
    wc.ipc.handle('voice-models:read', event => {
      if (!local(event)) throw Error('Invalid manager window.');
      return manager.state();
    });
    wc.ipc.handle('voice-models:command', (event, action, value) => {
      if (!local(event) || !win.isVisible()) throw Error('Invalid manager window.');
      return manager.command(action, value);
    });
    win.once('closed', () => {
      if (dialog !== win) return;
      dialog = null;
      refresh();
    });
    win.once('ready-to-show', () => win.show());
    win.loadFile(file).catch(() => { if (!win.isDestroyed()) win.destroy(); });
  }
  return {manager, open, isOpen: () => Boolean(dialog), refresh: () => changed(manager.state())};
}

module.exports = {createManager};
