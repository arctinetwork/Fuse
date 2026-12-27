'use strict';

const {contextBridge, ipcRenderer} = require('electron');
const invoke = (name, arg) => ipcRenderer.invoke('fuse-call:' + name, arg);
contextBridge.exposeInMainWorld('fuseCall', {
  info: () => invoke('info'),
  appearance: name => ipcRenderer.invoke('voice-appearance', name),
  onAppearance: callback => { ipcRenderer.on('voice-appearance-changed', (_event, name) => callback(name)); },
  start: () => invoke('start'),
  ready: () => invoke('ready'),
  hear: wav => invoke('hear', wav),
  discard: () => invoke('discard'),
  send: () => invoke('send'),
  poll: () => invoke('poll'),
  play: () => invoke('play'),
  offer: wav => invoke('offer', wav),
  cancelExtra: () => invoke('cancelExtra'),
  force: () => invoke('force'),
  next: () => invoke('next'),
  finishReply: () => invoke('finishReply'),
  end: () => invoke('end'),
});
