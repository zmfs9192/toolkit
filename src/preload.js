// toolkit — preload: safe bridge between renderer and main process.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('toolkit', {
  loadState: () => ipcRenderer.invoke('toolkit:load-state'),
  saveState: (state) => ipcRenderer.invoke('toolkit:save-state', state),
  appInfo: () => ipcRenderer.invoke('toolkit:app-info'),
  exportJson: (filename, content) => ipcRenderer.invoke('toolkit:export-json', { filename, content }),
  importJson: () => ipcRenderer.invoke('toolkit:import-json'),
  openExternal: (url) => ipcRenderer.invoke('toolkit:open-external', url),
  checkForUpdates: () => ipcRenderer.invoke('toolkit:check-for-updates'),
  downloadUpdate: () => ipcRenderer.invoke('toolkit:download-update'),
  quitAndInstall: () => ipcRenderer.invoke('toolkit:quit-and-install'),
  llmCall: (args) => ipcRenderer.invoke('toolkit:llm-call', args),
  probeEndpoint: (args) => ipcRenderer.invoke('toolkit:probe-endpoint', args),
  onUpdateAvailable: (fn) => ipcRenderer.on('toolkit:update-available', (_e, v) => fn(v)),
  onUpdateNotAvailable: (fn) => ipcRenderer.on('toolkit:update-not-available', () => fn()),
  onUpdateError: (fn) => ipcRenderer.on('toolkit:update-error', (_e, m) => fn(m)),
  onUpdateDownloaded: (fn) => ipcRenderer.on('toolkit:update-downloaded', () => fn()),
});
