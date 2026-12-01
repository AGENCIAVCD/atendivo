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
  toggleAlerts: enabled => ipcRenderer.invoke('app:toggle-alerts', enabled),
  groupRemovalPreview: phone => ipcRenderer.invoke('app:group-removal-preview', phone),
  groupRemovalExecute: input => ipcRenderer.invoke('app:group-removal-execute', input),
  groupRemovalStatus: id => ipcRenderer.invoke('app:group-removal-status', id),
  onUpdate: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('app:update-state', listener);
    return () => ipcRenderer.removeListener('app:update-state', listener);
  }
}));
