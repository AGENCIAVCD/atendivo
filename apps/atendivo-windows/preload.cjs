'use strict';
const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('atendivo', Object.freeze({
  getSnapshot: () => ipcRenderer.invoke('app:get-snapshot'),
  refresh: () => ipcRenderer.invoke('app:refresh'),
  pair: () => ipcRenderer.invoke('app:pair'),
  getMessages: id => ipcRenderer.invoke('app:get-messages', id),
  resolve: id => ipcRenderer.invoke('app:resolve', id),
  defer: id => ipcRenderer.invoke('app:defer', id),
  checkForUpdates: () => ipcRenderer.invoke('app:check-updates'),
  onUpdate: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('app:update-state', listener);
    return () => ipcRenderer.removeListener('app:update-state', listener);
  }
}));
