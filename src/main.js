// toolkit — Electron main process.
// Real local desktop app: window, local JSON persistence in the user-data
// directory (with build-marker / old-archive invalidation, as required),
// and in-app updates from github.com/zmfs9192/toolkit releases.
'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const APP_BUILD = 'toolkit-0.4.0';
const STATE_FILE = 'toolkit-state.json';

function userDataDir() { return app.getPath('userData'); }
function statePath() { return path.join(userDataDir(), STATE_FILE); }

/** Load persisted state. Any state whose build marker does not match the
 *  current build is discarded wholesale (old-archive invalidation) and the
 *  app starts from the seed state. Returns null when there is no usable state. */
function loadState() {
  try {
    const raw = fs.readFileSync(statePath(), 'utf8');
    const data = JSON.parse(raw);
    if (!data || data.build !== APP_BUILD) return null; // old archive: discard
    return data.state || null;
  } catch { return null; }
}

function saveState(state) {
  try {
    fs.mkdirSync(userDataDir(), { recursive: true });
    fs.writeFileSync(statePath(), JSON.stringify({ build: APP_BUILD, savedAt: new Date().toISOString(), state }, null, 2), 'utf8');
    return true;
  } catch (e) { return false; }
}

let win = null;
let remote = null; // 远程接管 control plane (src/remote.js); created after app ready.
function remoteEvent(payload) { try { win?.webContents.send('toolkit:remote-event', payload); } catch {} }
function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 960, minHeight: 600,
    title: 'toolkit — 智能体群聊工作台',
    backgroundColor: '#15161a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => { win = null; });
}

app.whenReady().then(async () => {
  // Remote takeover: master switch is DEFAULT OFF; if the user left it on,
  // resume the server from the persisted config (remote-config.json).
  try {
    const { createRemote } = require('./remote');
    remote = createRemote(userDataDir(), remoteEvent);
    if (remote.getConfig().enabled) await remote.start();
  } catch (e) { /* remote unavailable — UI still works */ }
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  // electron-updater is loaded lazily so `electron .` still works before install.
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('update-available', (info) => win?.webContents.send('toolkit:update-available', info && info.version ? String(info.version) : ''));
    autoUpdater.on('update-not-available', () => win?.webContents.send('toolkit:update-not-available'));
    autoUpdater.on('error', (err) => win?.webContents.send('toolkit:update-error', String(err && err.message ? err.message : err)));
    autoUpdater.on('update-downloaded', () => win?.webContents.send('toolkit:update-downloaded'));
    ipcMain.handle('toolkit:check-for-updates', async () => { try { return await autoUpdater.checkForUpdates(); } catch (e) { return { error: String(e && e.message ? e.message : e) }; } });
    ipcMain.handle('toolkit:download-update', async () => { try { await autoUpdater.downloadUpdate(); return { ok: true }; } catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; } });
    ipcMain.handle('toolkit:quit-and-install', () => { autoUpdater.quitAndInstall(); return { ok: true }; });
  } catch (e) { /* updater unavailable in dev / before install — UI still works */ }
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { try { remote?.stop('应用退出，接管服务已关闭'); } catch {} });

// ---- Remote takeover IPC (Controller > 远程接管) ----
const remoteOrErr = () => remote || null;
ipcMain.handle('toolkit:remote-status', () => remoteOrErr() ? remote.status() : { enabled: false, listening: false, port: 0, clients: [], sessions: [], pending: [], audit: [], tools: [] });
ipcMain.handle('toolkit:remote-set-config', async (_e, cfg) => remoteOrErr() ? remote.setConfig(cfg || {}) : { ok: false, error: '远程接管服务不可用' });
ipcMain.handle('toolkit:remote-create-client', (_e, args) => remoteOrErr() ? remote.createClient(args || {}) : { ok: false, error: '远程接管服务不可用' });
ipcMain.handle('toolkit:remote-revoke-client', (_e, id) => remoteOrErr() ? remote.revokeClient(id) : { ok: false, error: '远程接管服务不可用' });
ipcMain.handle('toolkit:remote-approve-session', (_e, id, minutes) => remoteOrErr() ? remote.approveSession(id, minutes) : { ok: false, error: '远程接管服务不可用' });
ipcMain.handle('toolkit:remote-reject-session', (_e, id) => remoteOrErr() ? remote.rejectSession(id) : { ok: false, error: '远程接管服务不可用' });
ipcMain.handle('toolkit:remote-disconnect-session', (_e, id) => remoteOrErr() ? remote.disconnectSession(id) : { ok: false, error: '远程接管服务不可用' });
ipcMain.handle('toolkit:remote-extend-session', (_e, id, minutes) => remoteOrErr() ? remote.extendSession(id, minutes) : { ok: false, error: '远程接管服务不可用' });
ipcMain.handle('toolkit:remote-kill-all', () => remoteOrErr() ? remote.killAllSessions('用户一键断开全部会话') : { ok: false, error: '远程接管服务不可用' });
ipcMain.handle('toolkit:remote-screenshot', async () => remoteOrErr() ? remote.screenshot() : { ok: false, error: '远程接管服务不可用' });

ipcMain.handle('toolkit:sys-stats', async () => {
  const snap = () => os.cpus().map(c => { const t = c.times; return { idle: t.idle, total: t.user + t.nice + t.sys + t.idle + t.irq }; });
  const a = snap(); await new Promise(r => setTimeout(r, 300)); const b = snap();
  let idle = 0, total = 0; for (let i = 0; i < a.length; i++) { idle += b[i].idle - a[i].idle; total += b[i].total - a[i].total; }
  const cpuPct = total ? Math.round((1 - idle / total) * 100) : 0;
  const totalMem = os.totalmem(), freeMem = os.freemem();
  let gpu = null;
  try { const info = await app.getGPUInfo('basic'); const dev = info && info.gpuDevice && info.gpuDevice[0]; gpu = dev ? (dev.deviceName || null) : null; } catch {}
  const c0 = os.cpus()[0] || {};
  return { cpuPct, cores: os.cpus().length, speedGHz: c0.speed ? (c0.speed / 1000).toFixed(2) : null, cpuModel: c0.model || null,
    memUsedGB: ((totalMem - freeMem) / 1073741824).toFixed(1), memTotalGB: (totalMem / 1073741824).toFixed(1),
    memPct: Math.round((1 - freeMem / totalMem) * 100), hostname: os.hostname(), gpu };
});
ipcMain.handle('toolkit:load-state', () => ({ build: APP_BUILD, state: loadState() }));
ipcMain.handle('toolkit:save-state', (_e, state) => ({ ok: saveState(state) }));
ipcMain.handle('toolkit:app-info', () => ({ name: 'toolkit', version: app.getVersion(), build: APP_BUILD, platform: process.platform, userDataDir: userDataDir() }));
ipcMain.handle('toolkit:export-json', async (_e, { filename, content }) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: filename || 'toolkit-export.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (r.canceled || !r.filePath) return { ok: false, canceled: true };
  fs.writeFileSync(r.filePath, content, 'utf8'); return { ok: true, path: r.filePath };
});
ipcMain.handle('toolkit:import-json', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
  return { ok: true, content: fs.readFileSync(r.filePaths[0], 'utf8') };
});
ipcMain.handle('toolkit:open-external', (_e, url) => { shell.openExternal(url); return { ok: true }; });
ipcMain.handle('toolkit:win-min', () => { win?.minimize(); return { ok: true }; });
ipcMain.handle('toolkit:win-max', () => { if (!win) return { ok: false }; if (win.isMaximized()) win.unmaximize(); else win.maximize(); return { ok: true }; });
ipcMain.handle('toolkit:win-close', () => { win?.close(); return { ok: true }; });

// ---- Real upstream request path (Node fetch, no CORS, no faked results) ----
// POST {endpoint}/chat/completions (OpenAI-compatible) with streaming read so
// TTFT (first byte) is a real measurement. Returns ok:false with the real
// HTTP status / network error — never a simulated reply. Callers must check
// for a missing apiKey first and surface that instead of calling this.
async function doLlmCall({ endpoint, model, apiKey, messages, temperature, timeoutMs, callId }) {
  const base = String(endpoint || '').replace(/\/+$/, '');
  const started = Date.now();
  const ctrl = new AbortController();
  if (callId) liveCalls.set(callId, ctrl);
  const timer = setTimeout(() => ctrl.abort(), Math.max(1000, timeoutMs || 120000));
  try {
    const res = await fetch(base + '/chat/completions', {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
      body: JSON.stringify({ model, messages, temperature: temperature ?? 0.7, stream: true }),
    });
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      return { ok: false, status: res.status, error: 'HTTP ' + res.status + (text ? ': ' + text.slice(0, 300) : ''), totalMs: Date.now() - started };
    }
    const reader = res.body.getReader(); const dec = new TextDecoder();
    let out = '', ttftMs = null, buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (ttftMs === null) ttftMs = Date.now() - started;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n'); buf = lines.pop();
      for (const line of lines) {
        const t = line.trim(); if (!t.startsWith('data:')) continue;
        const d = t.slice(5).trim(); if (d === '[DONE]') continue;
        try { const j = JSON.parse(d); const c = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content; if (c) out += c; } catch { /* ignore partial SSE frames */ }
      }
      if (Date.now() - started > Math.max(1000, timeoutMs || 120000)) { try { await reader.cancel(); } catch {} break; }
    }
    return { ok: true, status: 200, text: out, ttftMs, totalMs: Date.now() - started };
  } catch (e) {
    return { ok: false, status: 0, error: String(e && e.name === 'AbortError' ? '请求超时' : (e && e.message ? e.message : e)), totalMs: Date.now() - started };
  } finally { clearTimeout(timer); if (callId) liveCalls.delete(callId); }
}
ipcMain.handle('toolkit:llm-call', async (_e, args) => doLlmCall(args || {}));

// ---- Abortable LLM calls: renderer can cancel a generation in flight ----
const liveCalls = new Map();
ipcMain.handle('toolkit:llm-cancel', (_e, callId) => { const c = liveCalls.get(callId); if (c) { try { c.abort(); } catch {} liveCalls.delete(callId); return { ok: true }; } return { ok: false }; });

// ---- Generic real HTTP for GitHub / IP check / monitor watches / sniff ----
// No faked results: returns the real status / body / error.
async function httpFetch(url, { method, headers, body, timeoutMs } = {}) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(1000, timeoutMs || 15000));
  try {
    const res = await fetch(url, { method: method || 'GET', signal: ctrl.signal, headers: { 'User-Agent': 'toolkit/0.4.0', ...(headers || {}) }, body });
    const text = await res.text().catch(() => '');
    return { ok: res.ok, status: res.status, text: text.slice(0, 200000), latencyMs: Date.now() - started };
  } catch (e) { return { ok: false, status: 0, error: String(e && e.name === 'AbortError' ? '请求超时' : (e && e.message ? e.message : e)), latencyMs: Date.now() - started }; }
  finally { clearTimeout(timer); }
}
ipcMain.handle('toolkit:http-get', (_e, url) => httpFetch(url));
ipcMain.handle('toolkit:http-request', (_e, args) => httpFetch(args.url, { method: args.method, headers: args.headers }));
ipcMain.handle('toolkit:github-fetch', (_e, path) => httpFetch('https://api.github.com' + path, { headers: { Accept: 'application/vnd.github+json' } }));

// ---- Terminal: allow-list only. Anything else is refused, never executed. ----
const SAFE_CMDS = ['echo', 'date', 'whoami', 'ls', 'pwd', 'node', 'npm'];
const { execFile } = require('child_process');
ipcMain.handle('toolkit:exec-safe', (_e, cmd, opts) => new Promise((resolve) => {
  const parts = String(cmd || '').trim().split(/\s+/);
  const base = parts[0];
  if (!SAFE_CMDS.includes(base) && !(opts && opts.forceOnce)) return resolve({ ok: false, error: '命令不在安全白名单内：' + base + '（仅允许 ' + SAFE_CMDS.join(' / ') + '；危险命令需单独确认且仅本次放行）', needConfirm: true });
  if (!SAFE_CMDS.includes(base) && opts && opts.forceOnce) return resolve({ ok: false, error: '仅本次放行仅适用于已确认的命令，本次仍拒绝执行 ' + base });
  execFile(base, parts.slice(1), { timeout: 8000, windowsHide: true }, (err, stdout, stderr) => {
    if (err) return resolve({ ok: false, error: String(err.message || err) });
    resolve({ ok: true, output: (stdout || stderr || '').slice(0, 4000) || '（无输出）' });
  });
}));

// Lightweight credential / connectivity probe: GET {endpoint}/models with the
// key. 200 = credential accepted, 401/403 = credential rejected, anything
// else = the real status. No fake success.
ipcMain.handle('toolkit:probe-endpoint', async (_e, { endpoint, apiKey }) => {
  const base = String(endpoint || '').replace(/\/+$/, '');
  const started = Date.now();
  try {
    const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 10000);
    const res = await fetch(base + '/models', { signal: ctrl.signal, headers: apiKey ? { Authorization: 'Bearer ' + apiKey } : {} });
    clearTimeout(timer);
    return { ok: res.ok, status: res.status, latencyMs: Date.now() - started };
  } catch (e) { return { ok: false, status: 0, latencyMs: Date.now() - started, error: String(e && e.message ? e.message : e) }; }
});
