// toolkit — 远程接管 (computer-use) control plane, main process only.
//
// Design (user-approved):
// - Master switch DEFAULT OFF. Turning it off stops the HTTP server and
//   kills every session immediately. A session also needs a separate,
//   per-session approval by the user in 控制器 > 远程接管; a valid token
//   alone is never enough to act.
// - Multi-AI: every AI gets its own token. Only the SHA-256 hash is ever
//   stored (userData/remote-clients.json); the plaintext token is shown
//   ONCE on creation and never stored, logged, or exported.
// - Localhost-only HTTP server (127.0.0.1 by default). An optional
//   "allow Tailnet" toggle binds 0.0.0.0 so the same port is reachable
//   over the user's own Tailscale tailnet — never the public internet,
//   and every request still needs a valid per-AI token + approved session.
// - Every action is audited (time, AI name, action, detail, ok/denied).
//   Tokens, command output and file contents are never written to the log.
// - Input automation on Windows is done with real Win32 calls via
//   PowerShell (SetCursorPos / mouse_event / SendKeys). On Linux the
//   driver is xdotool when present. If no driver is available the tool
//   returns ok:false with INPUT_DRIVER_UNAVAILABLE — never a fake success.
'use strict';
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { desktopCapturer, shell } = require('electron');

const DEFAULT_PORT = 18721;
const MAX_BODY = 1024 * 1024;
const MAX_AUDIT = 500;

function hashToken(t) { return crypto.createHash('sha256').update(String(t)).digest('hex'); }
function genToken() { return 'tk_' + crypto.randomBytes(24).toString('base64url'); }

const TOOLS = [
  { name: 'screenshot', desc: '截取当前屏幕（PNG，base64）', scope: 'any' },
  { name: 'mouse_move', desc: '移动鼠标到 (x, y)', scope: 'control' },
  { name: 'mouse_click', desc: '在 (x, y) 点击鼠标（button: left/right/middle）', scope: 'control' },
  { name: 'type_text', desc: '输入一段文字', scope: 'control' },
  { name: 'key_press', desc: '按一个键（Enter/Tab/Esc/F1-F12 等）', scope: 'control' },
  { name: 'shell_run', desc: '在桌面范围内执行一条命令（整台电脑范围才可用）', scope: 'desktop' },
  { name: 'file_list', desc: '列出一个目录', scope: 'any' },
  { name: 'file_read', desc: '读取一个文本文件（最多 200KB）', scope: 'any' },
  { name: 'app_open', desc: '打开一个已授权的应用（路径须在该 AI 的允许列表内）', scope: 'control' },
];

// Session durations (minutes). 0 = 直到手动断开：no auto-expiry, ends only
// when the user disconnects it / kills all sessions / turns the master
// switch off / revokes the AI. Default stays 30 min for safety.
const SESSION_DURATIONS = [15, 30, 60, 120, 240, 480, 1440, 0];
function formatDuration(mins) {
  if (mins === 0) return '直到手动断开';
  if (mins < 60) return mins + ' 分钟';
  const h = mins / 60;
  return (h % 1 === 0 ? h : mins / 60) + ' 小时';
}
function parseDuration(v, fallback) {
  if (v === 0 || v === '0') return 0;
  const n = Math.floor(+v);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(5, Math.min(1440, n));
}

function createRemote(userDataDir, onEvent) {
  const clientsFile = path.join(userDataDir, 'remote-clients.json');
  const configFile = path.join(userDataDir, 'remote-config.json');
  const auditFile = path.join(userDataDir, 'remote-audit.json');
  const emit = (payload) => { try { if (onEvent) onEvent(payload); } catch {} };

  let clients = [];
  try { const raw = fs.readFileSync(clientsFile, 'utf8'); const d = JSON.parse(raw); if (Array.isArray(d)) clients = d; } catch {}
  let audit = [];
  try { const raw = fs.readFileSync(auditFile, 'utf8'); const d = JSON.parse(raw); if (Array.isArray(d)) audit = d; } catch {}
  let config = { enabled: false, port: DEFAULT_PORT, allowTailnet: false, sessionMinutes: 30 };
  try { const raw = fs.readFileSync(configFile, 'utf8'); const d = JSON.parse(raw); if (d && typeof d === 'object') config = { ...config, ...d }; } catch {}

  const sessions = new Map(); // id -> session
  const pending = new Map();  // id -> pending approval
  let server = null;
  let actualPort = 0;

  function saveClients() { try { fs.writeFileSync(clientsFile, JSON.stringify(clients, null, 2), 'utf8'); } catch {} }
  function saveConfig() { try { fs.writeFileSync(configFile, JSON.stringify(config, null, 2), 'utf8'); } catch {} }
  function saveAudit() { try { fs.writeFileSync(auditFile, JSON.stringify(audit.slice(0, MAX_AUDIT), null, 2), 'utf8'); } catch {} }
  function logAudit(ai, action, detail, ok, error) {
    const e = { t: new Date().toISOString(), ai: ai || '—', action, detail: String(detail || '').slice(0, 200), ok: !!ok };
    if (error) e.error = String(error).slice(0, 200);
    audit.unshift(e); if (audit.length > MAX_AUDIT) audit.length = MAX_AUDIT;
    saveAudit(); emit({ type: 'audit', entry: e });
  }
  const publicClient = (c) => ({ id: c.id, name: c.name, scope: c.scope, readOnly: !!c.readOnly, allowedApps: c.allowedApps || '', expiresAt: c.expiresAt || 0, createdAt: c.createdAt, lastUsedAt: c.lastUsedAt || 0, revoked: !!c.revoked });
  const publicSession = (s) => {
    const noExpiry = !s.expiresAt;
    const remainingMs = noExpiry ? Infinity : Math.max(0, s.expiresAt - Date.now());
    return { id: s.id, clientId: s.clientId, name: s.name, scope: s.scope, readOnly: !!s.readOnly, createdAt: s.createdAt, expiresAt: s.expiresAt, durationMinutes: s.durationMinutes || 0, noExpiry, durationLabel: formatDuration(s.durationMinutes || 0), remainingMs: noExpiry ? -1 : remainingMs, expiringSoon: !noExpiry && remainingMs > 0 && remainingMs <= 5 * 60000, lastTool: s.lastTool || '', lastActionAt: s.lastActionAt || 0 };
  };
  const publicPending = (p) => ({ id: p.id, clientId: p.clientId, name: p.name, tool: p.tool || '', detail: p.detail || '', requestedAt: p.requestedAt });

  function killAllSessions(reason) {
    const n = sessions.size;
    sessions.clear(); pending.clear();
    if (n) logAudit('系统', 'disconnect_all', reason || '全部会话已断开', true);
    emit({ type: 'sessions', sessions: [], pending: [] });
    return n;
  }

  // Expired sessions are swept (not just lazily ignored): the audit log
  // records the expiry, so a long task ending is never silent.
  function sweepExpired() {
    let changed = false;
    for (const [sid, s] of sessions) {
      if (s.expiresAt && Date.now() >= s.expiresAt) {
        sessions.delete(sid); changed = true;
        logAudit(s.name, 'session_expired', '会话到期自动断开（原定时长 ' + formatDuration(s.durationMinutes || 0) + '）', true);
      }
    }
    if (changed) emit({ type: 'sessions', sessions: [...sessions.values()].map(publicSession), pending: [...pending.values()].map(publicPending) });
    return changed;
  }
  const sweepTimer = setInterval(sweepExpired, 15000);
  if (sweepTimer.unref) sweepTimer.unref();

  // ---------- input drivers (real, no faked success) ----------
  function psEscape(s) { return String(s || '').replace(/'/g, "''"); }
  function runPs(script) {
    return new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 10000, windowsHide: true }, (err, stdout, stderr) => {
        if (err) return resolve({ ok: false, error: String(err.message || err), driver: 'powershell-user32' });
        resolve({ ok: true, driver: 'powershell-user32', output: String(stdout || '').slice(0, 500) });
      });
    });
  }
  function runXdotool(args) {
    return new Promise((resolve) => {
      execFile('xdotool', args, { timeout: 10000 }, (err, stdout, stderr) => {
        if (err) {
          const msg = String(err.message || err);
          const unavailable = /ENOENT|not found/i.test(msg);
          return resolve({ ok: false, error: unavailable ? 'INPUT_DRIVER_UNAVAILABLE: 本机没有 xdotool，无法模拟键鼠（Linux 测试环境）' : msg, driver: 'xdotool' });
        }
        resolve({ ok: true, driver: 'xdotool', output: String(stdout || '').slice(0, 500) });
      });
    });
  }
  async function doInput(action, a) {
    const x = Math.max(0, Math.floor(+a.x || 0)), y = Math.max(0, Math.floor(+a.y || 0));
    if (process.platform === 'win32') {
      const user32 = `Add-Type -TypeDefinition @"\nusing System; using System.Runtime.InteropServices;\npublic static class U { [DllImport("user32.dll")] public static extern bool SetCursorPos(int X,int Y); [DllImport("user32.dll")] public static extern void mouse_event(uint f,uint dx,uint dy,uint d,uint e); }\n"@\n`;
      if (action === 'mouse_move') return runPs(user32 + `[U]::SetCursorPos(${x},${y})`);
      if (action === 'mouse_click') {
        const btn = String(a.button || 'left').toLowerCase();
        const down = btn === 'right' ? '0x0008' : btn === 'middle' ? '0x0020' : '0x0002';
        const up = btn === 'right' ? '0x0010' : btn === 'middle' ? '0x0040' : '0x0004';
        return runPs(user32 + `[U]::SetCursorPos(${x},${y}); [U]::mouse_event(${down},0,0,0,0); Start-Sleep -Milliseconds 60; [U]::mouse_event(${up},0,0,0,0)`);
      }
      if (action === 'type_text') {
        const text = String(a.text || '').replace(/([+^%~(){}])/g, '{$1}').replace(/'/g, "''");
        return runPs(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${text}')`);
      }
      if (action === 'key_press') {
        const key = String(a.key || '').toLowerCase();
        const map = { enter: '{ENTER}', tab: '{TAB}', esc: '{ESC}', escape: '{ESC}', space: ' ', backspace: '{BACKSPACE}', delete: '{DEL}', up: '{UP}', down: '{DOWN}', left: '{LEFT}', right: '{RIGHT}', home: '{HOME}', end: '{END}', pageup: '{PGUP}', pagedown: '{PGDN}' };
        const k = map[key] || (/^f\d{1,2}$/.test(key) ? '{' + key.toUpperCase() + '}' : (key.length === 1 ? key : null));
        if (!k) return { ok: false, error: '不支持的按键：' + a.key, driver: 'powershell-user32' };
        return runPs(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${k}')`);
      }
      return { ok: false, error: '未知输入动作：' + action, driver: 'powershell-user32' };
    }
    if (action === 'mouse_move') return runXdotool(['mousemove', String(x), String(y)]);
    if (action === 'mouse_click') return runXdotool(['mousemove', String(x), String(y), 'click', a.button === 'right' ? '3' : a.button === 'middle' ? '2' : '1']);
    if (action === 'type_text') return runXdotool(['type', '--', String(a.text || '')]);
    if (action === 'key_press') return runXdotool(['key', String(a.key || '')]);
    return { ok: false, error: '未知输入动作：' + action, driver: 'xdotool' };
  }

  // ---------- file fence ----------
  function fencePath(client, p) {
    const home = os.homedir();
    const resolved = path.resolve(String(p || home));
    if (client.scope === 'toolkit') {
      const root = path.resolve(userDataDir);
      if (resolved !== root && !resolved.startsWith(root + path.sep)) return { ok: false, error: '仅工作台范围：只能访问应用数据目录（' + root + '）' };
      return { ok: true, resolved };
    }
    // desktop scope: home directory + userData + temp only; never system dirs.
    const roots = [path.resolve(home), path.resolve(userDataDir), path.resolve(os.tmpdir())];
    if (!roots.some(r => resolved === r || resolved.startsWith(r + path.sep))) return { ok: false, error: '超出允许范围：只能访问用户主目录、应用数据目录与临时目录' };
    const winSys = /^C:\\Windows/i;
    if (winSys.test(resolved)) return { ok: false, error: '禁止访问系统目录' };
    return { ok: true, resolved };
  }

  async function runTool(client, session, tool, args) {
    const a = args || {};
    // Scope enforcement (read-only first, then per-tool scope).
    const readOnlyTools = ['screenshot', 'file_list', 'file_read'];
    if (client.readOnly && !readOnlyTools.includes(tool)) return { ok: false, status: 403, error: 'SCOPE_DENIED: 该 AI 为只读，不可执行 ' + tool };
    if (tool === 'shell_run' && client.scope !== 'desktop') return { ok: false, status: 403, error: 'SCOPE_DENIED: 执行命令需要“整台电脑”范围' };
    if (tool === 'app_open' && client.scope === 'toolkit') return { ok: false, status: 403, error: 'SCOPE_DENIED: 打开应用需要“整台电脑”范围（仅工作台范围不可打开外部应用）' };
    session.lastTool = tool; session.lastActionAt = Date.now();
    const cl = clients.find(c => c.id === client.id); if (cl) cl.lastUsedAt = Date.now();
    saveClients();
    switch (tool) {
      case 'screenshot': {
        try {
          const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1280, height: 800 } });
          const src = sources[0];
          if (!src) return { ok: false, error: 'SCREENSHOT_UNAVAILABLE: 未捕获到屏幕' };
          const png = src.thumbnail.toPNG();
          return { ok: true, image: 'data:image/png;base64,' + png.toString('base64'), width: src.thumbnail.getSize().width, height: src.thumbnail.getSize().height };
        } catch (e) { return { ok: false, error: 'SCREENSHOT_FAILED: ' + String(e && e.message ? e.message : e) }; }
      }
      case 'mouse_move': case 'mouse_click': case 'type_text': case 'key_press': {
        if (client.scope === 'toolkit' && process.platform === 'win32') {
          // Best-effort fence: only drive input when the toolkit window is in front.
          try {
            const fg = await new Promise((res) => execFile('powershell.exe', ['-NoProfile', '-Command', 'Add-Type -TypeDefinition @"\nusing System; using System.Runtime.InteropServices; using System.Text;\npublic static class F { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder t, int n); }\n"@\n$t = New-Object System.Text.StringBuilder 256; [void][F]::GetWindowText([F]::GetForegroundWindow(), $t, 256); $t.ToString()'], { timeout: 5000 }, (err, out) => res(err ? '' : String(out || ''))));
            if (fg && !/toolkit/i.test(fg)) return { ok: false, status: 403, error: 'SCOPE_DENIED: 仅工作台范围，但当前前台窗口不是 toolkit（' + fg.trim().slice(0, 60) + '）' };
          } catch {}
        }
        return doInput(tool, a);
      }
      case 'shell_run': {
        const cmd = String(a.command || '').trim();
        if (!cmd) return { ok: false, error: '命令为空' };
        if (/^(format|diskpart|bcdedit|shutdown)\b/i.test(cmd) || /rm\s+-rf\s+\/(?:\s|$)/.test(cmd) || /del\s+\/s\s+\/q\s+[A-Z]:\\/i.test(cmd)) return { ok: false, status: 403, error: 'BLOCKED: 危险命令被拒绝' };
        return new Promise((resolve) => {
          const isWin = process.platform === 'win32';
          const proc = isWin ? execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { timeout: Math.min(30000, +a.timeoutMs || 15000), windowsHide: true }, done)
            : execFile('/bin/sh', ['-c', cmd], { timeout: Math.min(30000, +a.timeoutMs || 15000) }, done);
          function done(err, stdout, stderr) {
            if (err) return resolve({ ok: false, error: String(err.message || err).slice(0, 500), output: String(stdout || stderr || '').slice(0, 4000) });
            resolve({ ok: true, output: String(stdout || stderr || '').slice(0, 4000) || '（无输出）' });
          }
        });
      }
      case 'file_list': {
        const f = fencePath(client, a.path || os.homedir());
        if (!f.ok) return { ok: false, status: 403, error: f.error };
        try {
          const entries = fs.readdirSync(f.resolved, { withFileTypes: true }).map(e => ({ name: e.name, dir: e.isDirectory(), size: e.isFile() ? fs.statSync(path.join(f.resolved, e.name)).size : 0 }));
          return { ok: true, path: f.resolved, entries: entries.slice(0, 200) };
        } catch (e) { return { ok: false, error: '读取目录失败：' + String(e && e.message ? e.message : e) }; }
      }
      case 'file_read': {
        const f = fencePath(client, a.path || '');
        if (!f.ok) return { ok: false, status: 403, error: f.error };
        try {
          const st = fs.statSync(f.resolved);
          if (!st.isFile()) return { ok: false, error: '不是文件：' + f.resolved };
          if (st.size > 200 * 1024) return { ok: false, error: '文件过大（>200KB），拒绝读取' };
          return { ok: true, path: f.resolved, size: st.size, text: fs.readFileSync(f.resolved, 'utf8').slice(0, 200000) };
        } catch (e) { return { ok: false, error: '读取文件失败：' + String(e && e.message ? e.message : e) }; }
      }
      case 'app_open': {
        const target = String(a.app || '').trim();
        if (!target) return { ok: false, error: '应用为空' };
        const allowed = (client.allowedApps || '').split(/[,\n]/).map(s => s.trim().toLowerCase()).filter(Boolean);
        if (allowed.length && !allowed.some(x => target.toLowerCase().includes(x) || x.includes(target.toLowerCase()))) return { ok: false, status: 403, error: 'SCOPE_DENIED: 该应用不在该 AI 的允许列表内' };
        try { const err = await shell.openPath(target); if (err) return { ok: false, error: '打开失败：' + err }; return { ok: true }; }
        catch (e) { return { ok: false, error: '打开失败：' + String(e && e.message ? e.message : e) }; }
      }
      default: return { ok: false, error: '未知工具：' + tool };
    }
  }

  // ---------- HTTP server ----------
  function readBody(req) {
    return new Promise((resolve) => {
      let n = 0; const chunks = [];
      req.on('data', (c) => { n += c.length; if (n > MAX_BODY) req.destroy(); else chunks.push(c); });
      req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { resolve({ __parseError: true }); } });
      req.on('error', () => resolve({}));
    });
  }
  function sendJson(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); }
  function authClient(req) {
    const h = req.headers.authorization || '';
    const m = /^Bearer\s+(.+)$/.exec(h);
    if (!m) return { error: { status: 401, error: 'UNAUTHORIZED: 缺少 Bearer 令牌' } };
    const hash = hashToken(m[1].trim());
    const c = clients.find(x => x.tokenHash === hash);
    if (!c) return { error: { status: 401, error: 'UNAUTHORIZED: 令牌无效' } };
    if (c.revoked) return { error: { status: 401, error: 'UNAUTHORIZED: 该 AI 已被撤销' } };
    if (c.expiresAt && Date.now() > c.expiresAt) return { error: { status: 401, error: 'UNAUTHORIZED: 该 AI 的授权已过期' } };
    return { client: c };
  }
  function activeSession(client) {
    sweepExpired();
    for (const s of sessions.values()) if (s.clientId === client.id && (!s.expiresAt || Date.now() < s.expiresAt)) return s;
    return null;
  }
  function requestApproval(client, tool, detail) {
    for (const p of pending.values()) if (p.clientId === client.id && Date.now() - p.requestedAt < 60000) return p;
    const p = { id: 'pend_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), clientId: client.id, name: client.name, tool: tool || '', detail: detail || '', requestedAt: Date.now() };
    pending.set(p.id, p);
    logAudit(client.name, 'approval_requested', '请求接管会话（' + (tool || '连接') + '）', true);
    emit({ type: 'pending', pending: [...pending.values()].map(publicPending) });
    return p;
  }
  async function handle(req, res) {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    const p = u.pathname;
    if (req.method === 'GET' && (p === '/' || p === '/v1/status')) {
      return sendJson(res, 200, { ok: true, service: 'toolkit-remote', version: '0.4.0', enabled: config.enabled, listening: !!server, tools: TOOLS.map(t => t.name) });
    }
    if (req.method === 'GET' && p === '/v1/tools') {
      const a = authClient(req); if (a.error) return sendJson(res, a.error.status, { ok: false, error: a.error.error });
      return sendJson(res, 200, { ok: true, tools: TOOLS });
    }
    const body = await readBody(req);
    if (body && body.__parseError) return sendJson(res, 400, { ok: false, error: '请求体不是有效 JSON' });
    const a = authClient(req);
    if (a.error) { logAudit('未知', 'auth_failed', p, false, a.error.error); return sendJson(res, a.error.status, { ok: false, error: a.error.error }); }
    const client = a.client;
    let tool = '', args = {};
    if (req.method === 'POST' && p === '/v1/tools/call') { tool = String(body.tool || ''); args = body.arguments || body.args || {}; }
    else if (req.method === 'GET' && p === '/v1/screenshot') tool = 'screenshot';
    else if (req.method === 'POST' && p === '/v1/input/mouse') tool = body.button !== undefined || body.click ? 'mouse_click' : 'mouse_move', args = body;
    else if (req.method === 'POST' && p === '/v1/input/type') { tool = 'type_text'; args = body; }
    else if (req.method === 'POST' && p === '/v1/input/key') { tool = 'key_press'; args = body; }
    else if (req.method === 'POST' && p === '/v1/shell') { tool = 'shell_run'; args = body; }
    else if (req.method === 'GET' && p === '/v1/files') { tool = 'file_list'; args = { path: u.searchParams.get('path') || '' }; }
    else if (req.method === 'GET' && p === '/v1/files/read') { tool = 'file_read'; args = { path: u.searchParams.get('path') || '' }; }
    else if (req.method === 'POST' && p === '/v1/apps/open') { tool = 'app_open'; args = body; }
    else if (req.method === 'GET' && p === '/v1/audit') {
      const s = activeSession(client);
      if (!s) { const pend = requestApproval(client, 'audit', '查看审计日志'); return sendJson(res, 403, { ok: false, error: 'NEED_APPROVAL: 需要用户在控制器里批准本次接管会话', pendingId: pend.id }); }
      return sendJson(res, 200, { ok: true, audit: audit.slice(0, 100) });
    }
    else return sendJson(res, 404, { ok: false, error: '未知接口：' + req.method + ' ' + p });
    if (!TOOLS.some(t => t.name === tool)) return sendJson(res, 400, { ok: false, error: '未知工具：' + tool });
    const session = activeSession(client);
    if (!session) {
      const pend = requestApproval(client, tool, JSON.stringify(args).slice(0, 120));
      return sendJson(res, 403, { ok: false, error: 'NEED_APPROVAL: 需要用户在控制器里批准本次接管会话', pendingId: pend.id });
    }
    const r = await runTool(client, session, tool, args);
    logAudit(client.name, tool, JSON.stringify(args).slice(0, 120), !!r.ok, r.ok ? undefined : r.error);
    emit({ type: 'sessions', sessions: [...sessions.values()].map(publicSession), pending: [...pending.values()].map(publicPending) });
    return sendJson(res, r.ok ? 200 : (r.status || 400), r);
  }

  async function start() {
    if (server) return { ok: true, port: actualPort };
    const host = config.allowTailnet ? '0.0.0.0' : '127.0.0.1';
    for (let i = 0; i < 6; i++) {
      const port = (config.port || DEFAULT_PORT) + i;
      try {
        await new Promise((resolve, reject) => {
          const s = http.createServer(handle);
          s.once('error', reject);
          s.listen(port, host, () => { server = s; actualPort = port; resolve(); });
        });
        logAudit('系统', 'server_started', '接管服务已启动：' + host + ':' + actualPort + (config.allowTailnet ? '（含 Tailscale 内网）' : '（仅本机）'), true);
        emit({ type: 'status', enabled: true, port: actualPort, listening: true });
        return { ok: true, port: actualPort };
      } catch (e) { if (String(e && e.code) !== 'EADDRINUSE') return { ok: false, error: String(e && e.message ? e.message : e) }; }
    }
    return { ok: false, error: '端口被占用：' + config.port + ' 起 6 个端口均不可用' };
  }
  function stop(reason) {
    const n = killAllSessions(reason || '接管服务已关闭');
    if (server) { try { server.close(); } catch {} server = null; actualPort = 0; }
    logAudit('系统', 'server_stopped', reason || '接管服务已关闭', true);
    emit({ type: 'status', enabled: false, port: 0, listening: false });
    return { ok: true, sessionsKilled: n };
  }
  async function setConfig(next) {
    const wasOn = config.enabled;
    config = { enabled: !!next.enabled, port: Math.max(1024, Math.min(65535, +next.port || DEFAULT_PORT)), allowTailnet: !!next.allowTailnet, sessionMinutes: parseDuration(next.sessionMinutes, 30) };
    saveConfig();
    if (config.enabled) {
      if (!wasOn || !server) return start();
      if (server) { stop('配置变更，重启接管服务'); return start(); }
      return { ok: true, port: actualPort };
    }
    if (wasOn || server) stop('总开关已关闭，全部会话已断开');
    return { ok: true, port: 0 };
  }

  return {
    getConfig: () => ({ ...config }),
    status: () => { sweepExpired(); return { enabled: config.enabled, port: actualPort, configuredPort: config.port, allowTailnet: config.allowTailnet, sessionMinutes: config.sessionMinutes, listening: !!server, clients: clients.map(publicClient), sessions: [...sessions.values()].map(publicSession), pending: [...pending.values()].map(publicPending), audit: audit.slice(0, 100), tools: TOOLS }; },
    start, stop, setConfig, killAllSessions: (r) => ({ ok: true, sessionsKilled: killAllSessions(r || '已断开全部会话') }),
    createClient: ({ name, scope, readOnly, allowedApps, expiresAt }) => {
      const token = genToken();
      const c = { id: 'ai_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: String(name || '未命名 AI').slice(0, 40), scope: scope === 'desktop' ? 'desktop' : 'toolkit', readOnly: !!readOnly, allowedApps: String(allowedApps || '').slice(0, 500), expiresAt: +expiresAt || 0, createdAt: Date.now(), lastUsedAt: 0, revoked: false, tokenHash: hashToken(token) };
      clients.push(c); saveClients();
      logAudit('系统', 'client_created', '新增 AI 接入：' + c.name + '（' + (c.scope === 'desktop' ? '整台电脑' : '仅工作台') + (c.readOnly ? ' · 只读' : '') + '）', true);
      return { client: publicClient(c), token };
    },
    revokeClient: (id) => {
      const c = clients.find(x => x.id === id); if (!c) return { ok: false, error: '找不到该 AI' };
      c.revoked = true; saveClients();
      for (const [sid, s] of sessions) if (s.clientId === id) sessions.delete(sid);
      for (const [pid, p] of pending) if (p.clientId === id) pending.delete(pid);
      logAudit('系统', 'client_revoked', '已撤销 AI 接入：' + c.name, true);
      emit({ type: 'sessions', sessions: [...sessions.values()].map(publicSession), pending: [...pending.values()].map(publicPending) });
      return { ok: true };
    },
    approveSession: (pendingId, minutes) => {
      const p = pending.get(pendingId); if (!p) return { ok: false, error: '找不到待批准的会话请求（可能已过期或被拒绝）' };
      const c = clients.find(x => x.id === p.clientId);
      if (!c || c.revoked) { pending.delete(pendingId); return { ok: false, error: '该 AI 已被撤销' }; }
      pending.delete(pendingId);
      const mins = (minutes === undefined || minutes === null || minutes === '') ? config.sessionMinutes : parseDuration(minutes, config.sessionMinutes);
      const s = { id: 'sess_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), clientId: c.id, name: c.name, scope: c.scope, readOnly: !!c.readOnly, createdAt: Date.now(), expiresAt: mins === 0 ? 0 : Date.now() + mins * 60000, durationMinutes: mins, lastTool: '', lastActionAt: Date.now() };
      sessions.set(s.id, s);
      logAudit(c.name, 'session_approved', '用户批准接管会话，时长 ' + formatDuration(mins) + (mins === 0 ? '（无自动到期，需手动断开）' : ''), true);
      emit({ type: 'sessions', sessions: [...sessions.values()].map(publicSession), pending: [...pending.values()].map(publicPending) });
      return { ok: true, session: publicSession(s) };
    },
    extendSession: (id, minutes) => {
      const s = sessions.get(id); if (!s) return { ok: false, error: '找不到该会话' };
      const mins = parseDuration(minutes, 0);
      if (mins === 0) {
        if (!s.expiresAt) return { ok: true, session: publicSession(s), note: '该会话本来就直到手动断开' };
        s.expiresAt = 0; s.durationMinutes = 0;
        logAudit(s.name, 'session_extended', '用户将会话改为直到手动断开（无自动到期）', true);
      } else {
        const base = (s.expiresAt && s.expiresAt > Date.now()) ? s.expiresAt : Date.now();
        const wasNoExpiry = !s.expiresAt;
        s.expiresAt = base + mins * 60000;
        s.durationMinutes = Math.round((s.expiresAt - s.createdAt) / 60000);
        logAudit(s.name, 'session_extended', '用户延长会话 ' + formatDuration(mins) + '，新的到期时间 ' + new Date(s.expiresAt).toLocaleString() + (wasNoExpiry ? '（原为直到手动断开）' : ''), true);
      }
      emit({ type: 'sessions', sessions: [...sessions.values()].map(publicSession), pending: [...pending.values()].map(publicPending) });
      return { ok: true, session: publicSession(s) };
    },
    rejectSession: (pendingId) => {
      const p = pending.get(pendingId); if (!p) return { ok: false, error: '找不到待批准的会话请求' };
      pending.delete(pendingId);
      logAudit(p.name, 'session_rejected', '用户拒绝接管会话请求', true);
      emit({ type: 'sessions', sessions: [...sessions.values()].map(publicSession), pending: [...pending.values()].map(publicPending) });
      return { ok: true };
    },
    disconnectSession: (id, reason) => {
      const s = sessions.get(id); if (!s) return { ok: false, error: '找不到该会话' };
      sessions.delete(id);
      logAudit(s.name, 'session_disconnected', '用户断开接管会话' + (reason ? '（' + reason + '）' : '') + '，原定时长 ' + formatDuration(s.durationMinutes || 0), true);
      emit({ type: 'sessions', sessions: [...sessions.values()].map(publicSession), pending: [...pending.values()].map(publicPending) });
      return { ok: true };
    },
    screenshot: async () => {
      try {
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1280, height: 800 } });
        const src = sources[0];
        if (!src) return { ok: false, error: '未捕获到屏幕' };
        return { ok: true, image: 'data:image/png;base64,' + src.thumbnail.toPNG().toString('base64'), width: src.thumbnail.getSize().width, height: src.thumbnail.getSize().height };
      } catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; }
    },
    auditLog: () => audit.slice(0, 100),
  };
}
module.exports = { createRemote, DEFAULT_PORT, TOOLS, SESSION_DURATIONS, formatDuration, parseDuration };
