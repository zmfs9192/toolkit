// toolkit — preload: safe bridge between renderer and main process.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('toolkit', {
  loadState: () => ipcRenderer.invoke('toolkit:load-state'),
  saveState: (state) => ipcRenderer.invoke('toolkit:save-state', state),
  appInfo: () => ipcRenderer.invoke('toolkit:app-info'),
  sysStats: () => ipcRenderer.invoke('toolkit:sys-stats'),
  exportJson: (filename, content) => ipcRenderer.invoke('toolkit:export-json', { filename, content }),
  importJson: () => ipcRenderer.invoke('toolkit:import-json'),
  openExternal: (url) => ipcRenderer.invoke('toolkit:open-external', url),
  checkForUpdates: () => ipcRenderer.invoke('toolkit:check-for-updates'),
  downloadUpdate: () => ipcRenderer.invoke('toolkit:download-update'),
  quitAndInstall: () => ipcRenderer.invoke('toolkit:quit-and-install'),
  llmCall: (args) => ipcRenderer.invoke('toolkit:llm-call', args),
  cancelLlm: (callId) => ipcRenderer.invoke('toolkit:llm-cancel', callId),
  probeEndpoint: (args) => ipcRenderer.invoke('toolkit:probe-endpoint', args),
  httpGet: (url) => ipcRenderer.invoke('toolkit:http-get', url),
  httpRequest: (args) => ipcRenderer.invoke('toolkit:http-request', args),
  githubFetch: (path) => ipcRenderer.invoke('toolkit:github-fetch', path),
  execSafe: (cmd, opts) => ipcRenderer.invoke('toolkit:exec-safe', cmd, opts || {}),
  winMin: () => ipcRenderer.invoke('toolkit:win-min'),
  winMax: () => ipcRenderer.invoke('toolkit:win-max'),
  winClose: () => ipcRenderer.invoke('toolkit:win-close'),
  onUpdateAvailable: (fn) => ipcRenderer.on('toolkit:update-available', (_e, v) => fn(v)),
  onUpdateNotAvailable: (fn) => ipcRenderer.on('toolkit:update-not-available', () => fn()),
  onUpdateError: (fn) => ipcRenderer.on('toolkit:update-error', (_e, m) => fn(m)),
  onUpdateDownloaded: (fn) => ipcRenderer.on('toolkit:update-downloaded', () => fn()),
});
