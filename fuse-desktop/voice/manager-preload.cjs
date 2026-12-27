'use strict';

const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('voiceModels', {
  read: () => ipcRenderer.invoke('voice-models:read'),
  command: (action, value) => ipcRenderer.invoke('voice-models:command', action, value),
  onChange: callback => {
    ipcRenderer.on('voice-models:state', (_event, state) => callback(state));
  },
});
