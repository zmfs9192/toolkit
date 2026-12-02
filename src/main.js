// toolkit — Electron main process.
// Real local desktop app: window, local JSON persistence in the user-data
// directory (with build-marker / old-archive invalidation, as required),
// and in-app updates from github.com/zmfs9192/toolkit releases.
'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const APP_BUILD = 'toolkit-0.4.2';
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
let pioneer = null; // Pioneer VPN (src/pioneer.js): real login / regions / trojan tunnel.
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
  // Pioneer VPN: credentials live in pioneer-state.json (main process
  // only, never in the renderer workspace state). On start, clean up a
  // system-proxy takeover left behind by a crash — but only if it is
  // ours (127.0.0.1:19351) and the tunnel is not actually listening.
  try {
    pioneer = require('./pioneer');
    pioneer.init(userDataDir());
    await pioneer.cleanupStaleSysProxy();
  } catch (e) { /* pioneer unavailable — UI still works */ }
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  // electron-updater is loaded lazily so `electron .` still works before install.
  // ---- 增量更新（差分下载）----
  // electron-updater 对 NSIS 安装包默认就是差分下载：它先拉取新旧两个版本的
  // .blockmap（随每个 Release 一起发布），只下载变化的块（block），再用本地
  // 旧安装包里没变的块拼出新安装包；失败时自动回落到完整下载。
  // 关键前提：差分需要本机缓存里有旧版安装包。electron-updater 会把每次经
  // 它下载的安装包留在缓存里，所以从第二次更新起就是增量；但刚用安装包全新
  // 装好的那台机器，本地还没有旧安装包缓存，第一次更新只能下载完整包
  // （87.6 MB），从下一次起才只拉取变化部分——这点在设置页如实说明，不谎称
  // 每次都是增量。disableDifferentialDownload 显式设为 false，把“增量开启”
  // 写死，防止未来默认值变化。
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.disableDifferentialDownload = false;
    autoUpdater.on('update-available', (info) => win?.webContents.send('toolkit:update-available', info && info.version ? String(info.version) : ''));
    autoUpdater.on('update-not-available', () => win?.webContents.send('toolkit:update-not-available'));
    autoUpdater.on('error', (err) => win?.webContents.send('toolkit:update-error', String(err && err.message ? err.message : err)));
    autoUpdater.on('update-downloaded', () => win?.webContents.send('toolkit:update-downloaded'));
    // download-progress: total = 完整包大小；delta = 本次实际传输的字节数
    // （差分下载时 delta < total，省下的就是没变的块）；transferred = 已传。
    autoUpdater.on('download-progress', (p) => win?.webContents.send('toolkit:update-progress', { total: p.total || 0, delta: p.delta || 0, transferred: p.transferred || 0, percent: p.percent || 0, bytesPerSecond: p.bytesPerSecond || 0 }));
    ipcMain.handle('toolkit:check-for-updates', async () => {
      try {
        const r = await autoUpdater.checkForUpdates();
        // 开发运行（未安装）时更新器未激活，checkForUpdates 返回 null——
        // 这不是“已是最新”，要如实报错，别让界面误报。
        if (!r) return { ok: false, error: '更新器未激活（开发运行，未安装）' };
        const info = r && (r.updateInfo || r.versionInfo);
        const file = info && info.files && info.files.find(f => /\.exe$/i.test(f.url || ''));
        return { ok: true, isUpdateAvailable: !!(r && r.isUpdateAvailable), latestVersion: info ? String(info.version) : '', fullSize: file ? (file.size || 0) : 0 };
      } catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; }
    });
    ipcMain.handle('toolkit:download-update', async () => { try { await autoUpdater.downloadUpdate(); return { ok: true }; } catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; } });
    ipcMain.handle('toolkit:quit-and-install', () => { autoUpdater.quitAndInstall(); return { ok: true }; });
    ipcMain.handle('toolkit:update-config', () => ({ ok: true, provider: 'github', owner: 'zmfs9192', repo: 'toolkit', currentVersion: app.getVersion(), differentialEnabled: !autoUpdater.disableDifferentialDownload }));
    ipcMain.handle('toolkit:get-update-info', () => getRepoUpdateInfo());
  } catch (e) { /* updater unavailable in dev / before install — UI still works */ }
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { try { remote?.stop('应用退出，接管服务已关闭'); } catch {} try { pioneer?.stopAllSync(); } catch {} });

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

// ---- Pioneer VPN IPC (代理 > Pioneer VPN) ----
// Credentials never cross this bridge in the clear except the login
// call itself (username/password go main-process only and are stored
// in pioneer-state.json, never returned to the renderer).
const pioneerOrErr = () => pioneer || null;
ipcMain.handle('toolkit:pioneer-status', async () => pioneerOrErr() ? pioneer.status() : { ok: false, error: 'Pioneer 服务不可用', loggedIn: false, regions: [] });
ipcMain.handle('toolkit:pioneer-login', async (_e, u, p) => pioneerOrErr() ? pioneer.login(u, p) : { ok: false, error: 'Pioneer 服务不可用' });
ipcMain.handle('toolkit:pioneer-logout', async (_e, clear) => pioneerOrErr() ? pioneer.logout(!!clear) : { ok: false, error: 'Pioneer 服务不可用' });
ipcMain.handle('toolkit:pioneer-regions', async () => pioneerOrErr() ? pioneer.fetchRegions() : { ok: false, error: 'Pioneer 服务不可用' });
ipcMain.handle('toolkit:pioneer-connect', async (_e, id, opts) => pioneerOrErr() ? pioneer.connect(id, opts || {}) : { ok: false, error: 'Pioneer 服务不可用' });
ipcMain.handle('toolkit:pioneer-disconnect', async () => pioneerOrErr() ? pioneer.disconnect() : { ok: false, error: 'Pioneer 服务不可用' });
ipcMain.handle('toolkit:pioneer-set-mode', async (_e, mode) => pioneerOrErr() ? pioneer.setMode(mode) : { ok: false, error: 'Pioneer 服务不可用' });
ipcMain.handle('toolkit:pioneer-trojan-connect', async (_e, host, port, pass, sni) => pioneerOrErr() ? pioneer.trojanConnect(host, port, pass, sni) : { ok: false, error: 'Pioneer 服务不可用' });
ipcMain.handle('toolkit:pioneer-ip-check', async () => pioneerOrErr() ? pioneer.checkIpPurity() : { ok: false, error: 'Pioneer 服务不可用' });
ipcMain.handle('toolkit:pioneer-sysproxy', async () => pioneerOrErr() ? pioneer.sysProxyStatus() : { ok: false, error: 'Pioneer 服务不可用' });
ipcMain.handle('toolkit:pioneer-set-sysproxy', async (_e, enable) => pioneerOrErr() ? pioneer.setSysProxy(!!enable) : { ok: false, error: 'Pioneer 服务不可用' });
ipcMain.handle('toolkit:pioneer-tcp-probe', async (_e, host, port) => pioneerOrErr() ? pioneer.tcpProbe(host, port) : { ok: false, error: 'Pioneer 服务不可用' });
ipcMain.handle('toolkit:pioneer-sub-fetch', async (_e, url) => pioneerOrErr() ? pioneer.fetchSubscription(url) : { ok: false, error: 'Pioneer 服务不可用' });

// ---- Real git operations for GitHub 下载管理 ----
// Allowlist only: clone / pull / status. Clone target is forced under
// D:\Projects on Windows (~/Projects elsewhere); repo slugs are
// validated (owner/repo, no shell metacharacters). No fake records:
// a clone that fails returns the real git error and adds nothing.
const GIT_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
function gitBaseDir() { return process.platform === 'win32' ? 'D:\\Projects' : path.join(os.homedir(), 'Projects'); }
function gitRun(args, cwd, timeoutMs) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd: cwd || undefined, timeout: timeoutMs || 120000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const out = String(stdout || '') + String(stderr || '');
      if (err) return resolve({ ok: false, error: String(err.message || err).slice(0, 500), output: out.slice(0, 2000) });
      resolve({ ok: true, output: out.slice(0, 4000) });
    });
  });
}
ipcMain.handle('toolkit:git-clone', async (_e, slug) => {
  if (!GIT_SLUG.test(String(slug || ''))) return { ok: false, error: '仓库地址格式不对，应为 owner/repo' };
  const name = slug.split('/')[1];
  const base = gitBaseDir();
  const target = path.join(base, name);
  if (fs.existsSync(target)) return { ok: false, error: '目标目录已存在：' + target + '（请先移走或删除）' };
  const ver = await gitRun(['--version']);
  if (!ver.ok) return { ok: false, error: '本机没有安装 git（git --version 失败），请先安装 Git for Windows 再克隆' };
  try { fs.mkdirSync(base, { recursive: true }); } catch (e) { return { ok: false, error: '无法创建目录 ' + base + '：' + String(e.message || e) }; }
  const r = await gitRun(['clone', '--depth', '1', 'https://github.com/' + slug + '.git', target]);
  if (!r.ok) return { ok: false, error: '克隆失败：' + r.error, output: r.output };
  let sizeMB = 0;
  try { const du = (d) => { let t = 0; for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) { if (f.name !== '.git') t += du(p); } else { try { t += fs.statSync(p).size; } catch {} } } return t; }; sizeMB = Math.round(du(target) / 1048576); } catch {}
  return { ok: true, path: target, sizeMB, output: r.output };
});
ipcMain.handle('toolkit:git-pull', async (_e, dir) => {
  const base = gitBaseDir();
  const target = path.resolve(String(dir || ''));
  if (!target.startsWith(path.resolve(base) + path.sep)) return { ok: false, error: '只允许更新 ' + base + ' 下的仓库' };
  if (!fs.existsSync(path.join(target, '.git'))) return { ok: false, error: '该目录不是 git 仓库：' + target };
  const r = await gitRun(['-C', target, 'pull', '--ff-only'], undefined, 60000);
  if (!r.ok) return { ok: false, error: '更新失败：' + r.error, output: r.output };
  return { ok: true, output: r.output };
});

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
ipcMain.handle('toolkit:open-path', async (_e, target) => {
  try { const err = await shell.openPath(String(target || '')); if (err) return { ok: false, error: '打开失败：' + err }; return { ok: true }; }
  catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; }
});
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
// 代理感知：Electron 35 自带的 Node 22 的全局 fetch 不认 NODE_USE_ENV_PROXY，
// 在需要代理的网络下会直接失败；undici 的 ProxyAgent 会读 HTTPS_PROXY 等
// 环境变量。无代理环境时仍走全局 fetch。更新检查、GitHub 探活等都走这里。
let _proxyAgent = null;
let _tunnelAgent = null;
function proxyAwareFetch(url, opts) {
  // Pioneer 隧道已连接时，本应用的出站请求（GitHub、IP 检测等）真实
  // 走本地隧道 127.0.0.1:19351——这就是“下载走代理”的实际含义；
  // 隧道没连时才按环境变量代理 / 直连。
  try {
    if (pioneer && pioneer.tunnelRunning()) {
      if (!_tunnelAgent) { const { ProxyAgent } = require('undici'); _tunnelAgent = new ProxyAgent('http://127.0.0.1:19351'); }
      const { fetch: ufetch } = require('undici');
      return ufetch(url, { ...(opts || {}), dispatcher: _tunnelAgent });
    }
  } catch {}
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (!proxy) return fetch(url, opts);
  try {
    if (!_proxyAgent) { const { ProxyAgent } = require('undici'); _proxyAgent = new ProxyAgent(proxy); }
    const { fetch: ufetch } = require('undici');
    return ufetch(url, { ...(opts || {}), dispatcher: _proxyAgent });
  } catch { return fetch(url, opts); }
}
// No faked results: returns the real status / body / error.
async function httpFetch(url, { method, headers, body, timeoutMs } = {}) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(1000, timeoutMs || 15000));
  try {
    const res = await proxyAwareFetch(url, { method: method || 'GET', signal: ctrl.signal, headers: { 'User-Agent': 'toolkit/0.4.2', ...(headers || {}) }, body });
    const text = await res.text().catch(() => '');
    return { ok: res.ok, status: res.status, text: text.slice(0, 200000), latencyMs: Date.now() - started };
  } catch (e) { return { ok: false, status: 0, error: String(e && e.name === 'AbortError' ? '请求超时' : (e && e.message ? e.message : e)), latencyMs: Date.now() - started }; }
  finally { clearTimeout(timer); }
}
// ---- 直接读仓库拉取更新信息 ----
// 不经过 electron-updater 的内部状态，直接从 github.com/zmfs9192/toolkit
// 的 Release 拉取 latest.yml（electron-builder 每次发布都会生成，里面有
// 最新版本号和完整包大小），再和本机版本比对。latest.yml 拉不到时退回
// GitHub API 的 latest release。返回的都是仓库里的真实数据，不伪造。
function parseLatestYml(text) {
  if (!text) return null;
  const ver = (text.match(/^version:\s*(.+)$/m) || [])[1];
  if (!ver) return null;
  const files = [];
  const fileRe = /-\s*url:\s*(.+)\n(?:\s+sha512:\s*(.+)\n)?\s+size:\s*(\d+)/g;
  let m; while ((m = fileRe.exec(text))) files.push({ url: m[1].trim(), size: parseInt(m[3], 10) });
  const exe = files.find(f => /\.exe$/i.test(f.url)) || files[0];
  return { version: ver.trim(), fullSize: exe ? exe.size : 0, files: files.map(f => ({ url: f.url, size: f.size })) };
}
async function getRepoUpdateInfo() {
  const checkedAt = new Date().toISOString();
  const current = app.getVersion();
  try {
    const r = await httpFetch('https://github.com/zmfs9192/toolkit/releases/latest/download/latest.yml', { timeoutMs: 15000 });
    if (r.ok && r.text) {
      const p = parseLatestYml(r.text);
      if (p) return { ok: true, source: 'latest.yml', current, latest: p.version, fullSize: p.fullSize, files: p.files, checkedAt };
    }
  } catch {}
  try {
    const r = await httpFetch('https://api.github.com/repos/zmfs9192/toolkit/releases/latest', { headers: { Accept: 'application/vnd.github+json' }, timeoutMs: 15000 });
    if (r.ok && r.text) {
      const j = JSON.parse(r.text);
      const exe = (j.assets || []).find(a => /\.exe$/i.test(a.name || '')) || (j.assets || [])[0];
      if (j.tag_name) return { ok: true, source: 'github-api', current, latest: String(j.tag_name).replace(/^v/, ''), fullSize: exe ? exe.size : 0, files: (j.assets || []).map(a => ({ url: a.name, size: a.size })), checkedAt };
    }
  } catch {}
  return { ok: false, error: '无法从 github.com/zmfs9192/toolkit 读取最新版本', current, checkedAt };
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
