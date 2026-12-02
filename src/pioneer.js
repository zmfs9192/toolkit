// toolkit — Pioneer VPN (代理 > Pioneer VPN), real implementation.
// Ported from the reference repo zmfs9192/zhuo-mian-liao-tian-kong-jian
// (client/src/App.tsx, server/src/actions.ts, desktop-toolbox/main.js):
// the official Pioneer client protocol, recovered from the official
// installer PioneerV3.0.24.exe the user supplied and verified live
// 2026-11-17 in the reference repo:
//   - API hosts: app.genershake.com / app.bestmodes.com /
//     letssaubpub.azureedge.net
//   - Every call: headers did / lang / os / version /
//     User-Agent: Pioneer/3.0.24, token after login.
//   - Envelope {Status, Ret, Message, Data}; Data is base64 AES-128-CBC
//     (key/IV below, recovered from Pioneer.exe beside the decrypt
//     routine in the installer) encrypted JSON; POST bodies are
//     {"Data": "<encrypted JSON>"}.
//   - POST /api/login {type:2, userName, password, deviceId}; wrong
//     password returns the server's real "api.account_or_password_wrong".
//   - GET /api/server with token returns region list (vip: 20 regions,
//     country_id / country_name only — no node addresses).
//   - POST /api/connect {type:1, country_id, deviceId} returns that
//     region's node (host/port/protocol/credentials, often a trojan://
//     share link); a Trojan node is really connected through the local
//     Trojan tunnel below (127.0.0.1:19351, SOCKS5 + HTTP CONNECT in,
//     trojan over TLS out) and the exit IP is verified through it.
// Credentials, session token and raw node config live ONLY in
// %APPDATA%\toolkit\pioneer-state.json (main-process file, never in the
// renderer workspace state, never in workspace export, never in logs).
// What the renderer ever sees is the public status: username,
// hasPassword, account facts the server returned, region list, node
// display facts (name/host/port/protocol/resolved IPs) and the verified
// exit IP. "已连接" is only ever reported when the local tunnel port
// is actually listening (verified on every status read); a dead tunnel
// clears the flag and restores the system proxy.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const tls = require('tls');
const { execFile, execFileSync } = require('child_process');

const PIONEER_HOSTS = ['https://app.genershake.com', 'https://app.bestmodes.com', 'https://letssaubpub.azureedge.net'];
const PIONEER_VERSION = '3.0.24';
const PIONEER_KEY = Buffer.from('btB0KwUmFcNk0PE3', 'utf8');
const PIONEER_IV = Buffer.from('hMeYA6IvQj2Vc7xc', 'utf8');
const LOCAL_PORT = 19351;
const STATE_FILE = 'pioneer-state.json';
const PREV_PROXY_FILE = 'pioneer-prev-proxy.json';
const SYS_PROXY_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';

let userData = '';
let server = null;      // local trojan tunnel server (net.Server)
let trojanCfg = null;   // {host, port, password, sni}
let connections = 0;
let lastError = '';

function init(dir) { userData = dir || ''; }
function statePath() { return path.join(userData, STATE_FILE); }
function load() {
  try { const v = JSON.parse(fs.readFileSync(statePath(), 'utf8')); return v && typeof v === 'object' ? v : {}; }
  catch { return {}; }
}
function save(s) {
  try { fs.mkdirSync(userData, { recursive: true }); fs.writeFileSync(statePath(), JSON.stringify(s, null, 2), 'utf8'); } catch {}
}
function log(text, ok) {
  try {
    const s = load(); const logs = Array.isArray(s.logs) ? s.logs : [];
    logs.unshift({ at: Date.now(), text: String(text || ''), ok: ok !== false });
    s.logs = logs.slice(0, 100); save(s);
  } catch {}
}
function publicStatus(extra) {
  const s = load();
  return {
    loggedIn: !!(s.token), username: s.username || '', hasPassword: !!(s.password),
    account: s.loginName || s.username || '', accountType: s.accountType || '', dueTime: s.dueTime || '',
    regions: Array.isArray(s.regions) ? s.regions : [],
    regionsAt: s.regionsAt || '', selectedId: s.selectedId || 0, selectedName: s.selectedName || '',
    node: s.nodeInfo || null, nodeError: s.nodeError || '',
    connected: !!(s.connected), tunnelRunning: !!server, localPort: LOCAL_PORT,
    exitIp: s.exitIp || '', exitCountry: s.exitCountry || '', exitCity: s.exitCity || '',
    purity: s.purity || null, proxyMode: s.proxyMode || 'global',
    sysProxyOn: s.sysProxyOn || false, error: s.error || '',
    logs: Array.isArray(s.logs) ? s.logs.slice(0, 30) : [],
    ...(extra || {}),
  };
}

// ---- Proxy-aware fetch (same reason as main.js httpFetch) ----
// Node's global fetch ignores the egress proxy in sandboxed/proxied
// networks and hangs; undici's ProxyAgent honours HTTPS_PROXY. On a
// normal Windows PC there is no proxy env and this is plain fetch.
let _pAgent = null;
function pFetch(url, opts) {
  // Localhost (and NO_PROXY hosts) must never go through the proxy —
  // the egress proxy cannot reach 127.0.0.1 (this broke local subs).
  try {
    const h = new URL(String(url)).hostname.toLowerCase();
    if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local')) return fetch(url, opts);
    const noProxy = String(process.env.NO_PROXY || process.env.no_proxy || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (noProxy.some((n) => h === n || h.endsWith('.' + n))) return fetch(url, opts);
  } catch {}
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (!proxy) return fetch(url, opts);
  try {
    if (!_pAgent) { const { ProxyAgent } = require('undici'); _pAgent = new ProxyAgent(proxy); }
    const { fetch: ufetch } = require('undici');
    return ufetch(url, { ...(opts || {}), dispatcher: _pAgent });
  } catch { return fetch(url, opts); }
}

// ---- AES-128-CBC envelope ----
function pioneerEncrypt(obj) {
  const c = crypto.createCipheriv('aes-128-cbc', PIONEER_KEY, PIONEER_IV);
  return Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]).toString('base64');
}
function pioneerDecrypt(b64) {
  const d = crypto.createDecipheriv('aes-128-cbc', PIONEER_KEY, PIONEER_IV);
  return Buffer.concat([d.update(Buffer.from(String(b64 || ''), 'base64')), d.final()]).toString('utf8');
}
function pioneerErrorText(m) {
  if (m === 'api.account_or_password_wrong') return '帐号或密码不正确（Pioneer 服务器返回）';
  return m;
}
async function pioneerCall(pth, method, deviceId, token, payload, customHost) {
  const hosts = [];
  const custom = String(customHost || '').trim().replace(/\/+$/, '');
  if (custom && /^https:\/\//i.test(custom)) hosts.push(custom);
  for (const h of PIONEER_HOSTS) if (!hosts.includes(h)) hosts.push(h);
  let lastErr = '无法连接 Pioneer 服务器';
  for (const host of hosts) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    try {
      const headers = {
        'User-Agent': 'Pioneer/' + PIONEER_VERSION, Accept: 'application/json',
        did: deviceId, lang: 'zh-CN', os: 'win', version: PIONEER_VERSION,
        ...(token ? { token } : {}),
      };
      let body;
      if (method === 'POST') {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify({ Data: pioneerEncrypt(payload || {}) });
      }
      const res = await pFetch(host + pth, { method, headers, body, signal: ctrl.signal });
      const text = await res.text();
      let env = null; try { env = JSON.parse(text); } catch {}
      if (!env || typeof env !== 'object') { lastErr = host + ' 返回了无法解析的响应（HTTP ' + res.status + '）'; continue; }
      const status = String(env.Status || ''), message = String(env.Message || '');
      if (status !== 'success') {
        return { ok: false, error: pioneerErrorText(message || ('Pioneer 服务器返回失败（HTTP ' + res.status + '）')), tokenProblem: /token/i.test(message) };
      }
      let data = null;
      const raw = env.Data;
      if (typeof raw === 'string' && raw !== '') {
        try { data = JSON.parse(pioneerDecrypt(raw)); }
        catch { return { ok: false, error: 'Pioneer 服务器返回的数据无法解密（协议可能已变更）', tokenProblem: false }; }
      } else if (raw && typeof raw === 'object') data = raw;
      return { ok: true, data, host };
    } catch (e) {
      lastErr = e && e.name === 'AbortError' ? host + ' 请求超时（10 秒）' : host + ' 网络错误，无法连接';
      continue;
    } finally { clearTimeout(timer); }
  }
  return { ok: false, error: lastErr, tokenProblem: false };
}
function ensureDeviceId() {
  const s = load();
  if (s.deviceId) return s.deviceId;
  const id = crypto.randomUUID(); s.deviceId = id; save(s); return id;
}
const strField = (v) => typeof v === 'string' ? v : (typeof v === 'number' ? String(v) : '');

// ---- Real account login ----
async function doLogin(username, password) {
  const deviceId = ensureDeviceId();
  const s = load();
  const r = await pioneerCall('/api/login', 'POST', deviceId, '', { type: 2, userName: username, password, deviceId }, s.customHost);
  if (!r.ok) {
    const cur = load(); cur.status = 'error'; cur.error = r.error; cur.token = ''; save(cur);
    log('登录失败：' + r.error, false);
    return { ok: false, error: r.error };
  }
  const token = strField(r.data && (r.data.accessToken || r.data.token));
  if (!token) {
    const err = 'Pioneer 服务器未返回登录令牌（协议可能已变更）';
    const cur = load(); cur.status = 'error'; cur.error = err; cur.token = ''; save(cur);
    log('登录失败：' + err, false);
    return { ok: false, error: err };
  }
  const account = strField(r.data && (r.data.email || r.data.userNumber)) || username;
  const cur = load();
  cur.username = username; cur.password = password; cur.token = token;
  cur.loginName = account;
  cur.accountType = strField(r.data && (r.data.userType || r.data.accountType));
  cur.dueTime = strField(r.data && (r.data.dueTime || r.data.due_time));
  cur.status = 'logged_in'; cur.error = ''; cur.host = r.host;
  save(cur);
  log('登录成功：帐号 ' + account + (cur.accountType ? '（' + cur.accountType + '）' : ''));
  return { ok: true, account, userType: cur.accountType, dueTime: cur.dueTime };
}
async function login(username, password) {
  username = String(username || '').trim(); password = String(password || '');
  if (!username || !password) return { ok: false, error: '请填写 Pioneer 帐号（邮箱）与密码' };
  return doLogin(username, password);
}
function logout(clearCredentials) {
  stopTunnel(); restoreSysProxySync();
  const s = load();
  if (clearCredentials) { s.username = ''; s.password = ''; }
  s.token = ''; s.status = ''; s.error = ''; s.regions = []; s.selectedId = 0; s.selectedName = '';
  s.nodeInfo = null; s.nodeError = ''; s.connected = false; s.exitIp = ''; s.exitCountry = ''; s.exitCity = ''; s.purity = null; s.sysProxyOn = false;
  save(s);
  log(clearCredentials ? '已退出登录并清除已保存的帐号密码' : '已退出登录（帐号密码仍保存在本机，可一键重新登录）');
  return { ok: true };
}

// ---- Region list ----
async function fetchRegions() {
  let s = load();
  if (!s.token) {
    if (s.username && s.password) { const l = await doLogin(s.username, s.password); if (!l.ok) return { ok: false, error: l.error }; s = load(); }
    else return { ok: false, error: '尚未登录 Pioneer 帐号' };
  }
  const deviceId = ensureDeviceId();
  let r = await pioneerCall('/api/server', 'GET', deviceId, s.token, null, s.customHost);
  if (!r.ok && r.tokenProblem && s.username && s.password) {
    const l = await doLogin(s.username, s.password);
    if (l.ok) { s = load(); r = await pioneerCall('/api/server', 'GET', deviceId, s.token, null, s.customHost); }
  }
  if (!r.ok) { const cur = load(); cur.error = r.error; save(cur); log('服务器列表识别失败：' + r.error, false); return { ok: false, error: r.error }; }
  const regions = [];
  if (r.data) {
    for (const value of Object.values(r.data)) {
      if (!Array.isArray(value)) continue;
      for (const v of value) {
        if (!v || typeof v !== 'object' || typeof v.country_name !== 'string') continue;
        regions.push({ id: typeof v.country_id === 'number' ? v.country_id : 0, name: v.country_name, icon: typeof v.country_icon === 'string' ? v.country_icon : '' });
      }
    }
  }
  regions.sort((a, b) => (a.id || 0) - (b.id || 0));
  const cur = load(); cur.regions = regions; cur.regionsAt = new Date().toISOString(); cur.error = ''; cur.host = r.host; save(cur);
  log('服务器列表已识别：共 ' + regions.length + ' 个地区');
  return { ok: true, regions };
}

// ---- Node extraction from /api/connect ----
function flatten(value, depth, out) {
  if (depth > 4 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) { for (const it of value) flatten(it, depth + 1, out); return; }
  for (const [k, v] of Object.entries(value)) { out.push([String(k).toLowerCase(), v]); if (v !== null && typeof v === 'object') flatten(v, depth + 1, out); }
}
function firstField(pairs, keys) {
  for (const key of keys) for (const [k, v] of pairs) {
    if (k !== key) continue;
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return '';
}
function extractNode(data, countryId) {
  const pairs = []; flatten(data, 0, pairs);
  const info = { countryId, name: strField(data && data.name), country: strField(data && data.country), protocol: '', host: '', port: 0, sni: '', ips: [] };
  let link = '';
  for (const [, v] of pairs) {
    if (typeof v !== 'string') continue; const t = v.trim();
    if (/^(vless|vmess|trojan|ss|hysteria2|hy2|tuic):\/\//i.test(t)) { link = t; break; }
  }
  if (link.toLowerCase().startsWith('vmess://')) {
    try {
      const j = JSON.parse(Buffer.from(link.slice('vmess://'.length).split('#')[0] || '', 'base64').toString('utf8'));
      info.protocol = 'vmess'; info.host = strField(j.add) || strField(j.host);
      info.port = typeof j.port === 'number' ? j.port : Number(strField(j.port)) || 0;
      if (!info.name) info.name = strField(j.ps);
      info.sni = strField(j.sni) || strField(j.host);
    } catch { info.protocol = 'vmess'; }
  } else if (link) {
    try {
      const u = new URL(link);
      info.protocol = u.protocol.replace(/:$/, ''); info.host = u.hostname; info.port = u.port ? Number(u.port) : 0;
      info.sni = u.searchParams.get('sni') || u.searchParams.get('peer') || '';
      if (!info.name && u.hash) info.name = decodeURIComponent(u.hash.slice(1));
    } catch {}
  }
  if (!info.host) info.host = firstField(pairs, ['host', 'ip', 'address', 'server', 'domain', 'endpoint', 'hostname', 'add']);
  if (!info.port) { const p = firstField(pairs, ['port', 'server_port', 'serverport']); info.port = p ? Number(p) || 0 : 0; }
  if (!info.protocol) info.protocol = firstField(pairs, ['protocol', 'scheme', 'method']);
  if (!info.sni) info.sni = firstField(pairs, ['sni', 'servername', 'server_name']);
  if (!info.name) info.name = firstField(pairs, ['ps', 'remark', 'remarks', 'title']);
  return info;
}
function extractTrojan(data, info) {
  if (!data) return null;
  const pairs = []; flatten(data, 0, pairs);
  for (const [, v] of pairs) {
    if (typeof v !== 'string') continue; const t = v.trim();
    if (!t.toLowerCase().startsWith('trojan://')) continue;
    try {
      const u = new URL(t);
      const password = decodeURIComponent(u.username);
      const host = u.hostname || (info && info.host) || '';
      const port = u.port ? Number(u.port) : (info && info.port) || 0;
      if (!password || !host || !port) return null;
      return { host, port, password, sni: u.searchParams.get('sni') || u.searchParams.get('peer') || (info && info.sni) || '' };
    } catch { return null; }
  }
  const protocol = String((info && info.protocol) || '').toLowerCase();
  if (protocol && protocol !== 'trojan') return null;
  const password = firstField(pairs, ['password', 'pass', 'passwd', 'pwd']);
  const host = (info && info.host) || ''; const port = (info && info.port) || 0;
  if (!password || !host || !port) return null;
  return { host, port, password, sni: (info && info.sni) || '' };
}
async function resolveIps(host) {
  const h = String(host || '').trim(); if (!h) return [];
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':')) return [h];
  for (const make of [
    (n, t) => 'https://dns.google/resolve?name=' + encodeURIComponent(n) + '&type=' + t,
    (n, t) => 'https://cloudflare-dns.com/dns-query?name=' + encodeURIComponent(n) + '&type=' + t,
  ]) {
    try {
      const ips = [];
      for (const type of ['A', 'AAAA']) {
        const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 8000);
        try {
          const res = await pFetch(make(h, type), { headers: { Accept: 'application/dns-json' }, signal: ctrl.signal });
          if (!res.ok) continue;
          const body = await res.json().catch(() => null);
          const answers = Array.isArray(body && body.Answer) ? body.Answer : [];
          for (const a of answers) {
            const d = a && typeof a.data === 'string' ? a.data : '';
            if (d && (/^\d{1,3}(\.\d{1,3}){3}$/.test(d) || d.includes(':')) && !ips.includes(d)) ips.push(d);
          }
        } finally { clearTimeout(timer); }
      }
      if (ips.length) return ips.slice(0, 4);
    } catch { continue; }
  }
  return [];
}

// ---- Trojan tunnel (local proxy 127.0.0.1:19351) ----
// In: SOCKS5 + HTTP CONNECT. Out: trojan protocol over TLS to the node
// (SHA-224 of the password + CRLF + SOCKS5 address header, as the
// official trojan protocol specifies). Ported from the reference
// desktop-toolbox/main.js pioneerStartTunnel.
function trojanHash(pw) { return crypto.createHash('sha224').update(String(pw || ''), 'utf8').digest('hex'); }
function ipv6Bytes(ip) {
  let addr = ip; const zone = addr.indexOf('%'); if (zone >= 0) addr = addr.slice(0, zone);
  const halves = addr.split('::'); let parts = [];
  if (halves.length === 2) {
    const left = halves[0] ? halves[0].split(':') : [];
    const right = halves[1] ? halves[1].split(':') : [];
    parts = left.concat(new Array(Math.max(0, 8 - left.length - right.length)).fill('0'), right);
  } else parts = addr.split(':');
  const buf = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) buf.writeUInt16BE(parseInt(parts[i] || '0', 16) || 0, i * 2);
  return buf;
}
function addrBytes(host) {
  const v = net.isIP(host);
  if (v === 4) return Buffer.concat([Buffer.from([1]), Buffer.from(host.split('.').map((x) => Number(x) & 255))]);
  if (v === 6) return Buffer.concat([Buffer.from([4]), ipv6Bytes(host)]);
  const b = Buffer.from(host, 'utf8');
  return Buffer.concat([Buffer.from([3, b.length & 255]), b]);
}
function trojanHead(host, port) {
  const pb = Buffer.alloc(2); pb.writeUInt16BE(port & 65535, 0);
  return Buffer.concat([Buffer.from(trojanHash(trojanCfg.password) + '\r\n', 'ascii'), Buffer.from([1]), addrBytes(host), pb, Buffer.from('\r\n', 'ascii')]);
}
function egressProxy() {
  const raw = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '';
  if (!raw) return null;
  try {
    const u = new URL(raw); if (!u.hostname) return null;
    return { host: u.hostname, port: Number(u.port) || 8080, auth: u.username ? Buffer.from(decodeURIComponent(u.username) + ':' + decodeURIComponent(u.password || ''), 'utf8').toString('base64') : '' };
  } catch { return null; }
}
function openUpstream(host, port, first, cb) {
  let settled = false;
  const timer = setTimeout(() => { if (!settled) { settled = true; lastError = '连接节点超时（20 秒）'; cb(new Error('连接节点超时（20 秒）'), null); } }, 20000);
  function fail(e) {
    lastError = '节点连接失败：' + (e && e.message ? e.message : String(e));
    if (!settled) { settled = true; clearTimeout(timer); cb(e, null); }
  }
  function beginTls(sock) {
    const up = tls.connect({ socket: sock, servername: trojanCfg.sni || trojanCfg.host, rejectUnauthorized: false });
    up.once('secureConnect', () => {
      if (settled) { try { up.destroy(); } catch {} return; }
      settled = true; clearTimeout(timer); connections += 1;
      try { up.write(Buffer.concat([trojanHead(host, port), first])); } catch {}
      cb(null, up);
    });
    up.once('error', fail);
  }
  const px = egressProxy();
  if (!px) {
    const direct = tls.connect({ host: trojanCfg.host, port: Number(trojanCfg.port), servername: trojanCfg.sni || trojanCfg.host, rejectUnauthorized: false });
    direct.once('secureConnect', () => {
      if (settled) { try { direct.destroy(); } catch {} return; }
      settled = true; clearTimeout(timer); connections += 1;
      try { direct.write(Buffer.concat([trojanHead(host, port), first])); } catch {}
      cb(null, direct);
    });
    direct.once('error', fail);
    return;
  }
  const rawSock = net.createConnection({ host: px.host, port: px.port });
  rawSock.once('error', fail);
  rawSock.once('connect', () => {
    let head = 'CONNECT ' + trojanCfg.host + ':' + Number(trojanCfg.port) + ' HTTP/1.1\r\nHost: ' + trojanCfg.host + ':' + Number(trojanCfg.port) + '\r\n';
    if (px.auth) head += 'Proxy-Authorization: Basic ' + px.auth + '\r\n';
    head += '\r\n';
    rawSock.write(head);
    let acc = Buffer.alloc(0);
    const onData = (chunk) => {
      acc = Buffer.concat([acc, chunk]);
      const idx = acc.indexOf('\r\n\r\n');
      if (idx < 0) { if (acc.length > 8192) { rawSock.removeListener('data', onData); fail(new Error('代理握手响应过长')); } return; }
      rawSock.removeListener('data', onData);
      if (!/^HTTP\/\d\.\d 200/.test(acc.slice(0, idx).toString('latin1'))) { fail(new Error('代理拒绝连接')); return; }
      beginTls(rawSock);
    };
    rawSock.on('data', onData);
  });
}
function pipePair(a, b) {
  a.pipe(b); b.pipe(a);
  a.on('close', () => { try { b.destroy(); } catch {} });
  b.on('close', () => { try { a.destroy(); } catch {} });
}
function startTunnel(cfg) {
  return new Promise((resolve) => {
    stopTunnel();
    trojanCfg = cfg; connections = 0; lastError = '';
    const srv = net.createServer((client) => {
      client.once('data', (first) => {
        if (!first || first.length === 0) { client.destroy(); return; }
        if (first[0] === 5) {
          // SOCKS5
          const requestLen = (buf) => {
            if (buf.length < 4) return 0;
            const atyp = buf[3];
            if (atyp === 1) return 10;
            if (atyp === 3) { if (buf.length < 5) return 0; return 5 + buf[4] + 2; }
            if (atyp === 4) return 22;
            return -1;
          };
          const handleRequest = (req) => {
            if (req.length < 4 || req[1] !== 1) { try { client.write(Buffer.from([5, 7, 0, 1, 0, 0, 0, 0, 0, 0])); client.end(); } catch {} return; }
            const atyp = req[3]; let host = ''; let off = 4;
            if (atyp === 1) { host = Array.from(req.slice(4, 8)).join('.'); off = 8; }
            else if (atyp === 3) { const l = req[4]; host = req.slice(5, 5 + l).toString('utf8'); off = 5 + l; }
            else if (atyp === 4) { const segs = []; for (let i = 0; i < 8; i++) segs.push(req.readUInt16BE(4 + i * 2).toString(16)); host = segs.join(':'); off = 20; }
            else { client.destroy(); return; }
            if (req.length < off + 2) { client.destroy(); return; }
            const port = req.readUInt16BE(off); const rest = req.slice(off + 2);
            openUpstream(host, port, rest, (err, up) => {
              if (err || !up) { try { client.write(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0])); client.end(); } catch {} return; }
              try { client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])); } catch {}
              pipePair(client, up);
            });
          };
          const handleGreeting = (greet) => {
            const greetingLen = 2 + greet[1];
            try { client.write(Buffer.from([5, 0])); } catch {}
            const rest0 = greet.slice(greetingLen);
            const need = requestLen(rest0);
            if (need > 0 && rest0.length >= need) { handleRequest(rest0); return; }
            if (need < 0) { client.destroy(); return; }
            let acc = rest0;
            const onReq = (chunk) => {
              acc = Buffer.concat([acc, chunk]);
              const n = requestLen(acc);
              if (n < 0) { client.removeListener('data', onReq); client.destroy(); return; }
              if (n > 0 && acc.length >= n) { client.removeListener('data', onReq); handleRequest(acc); }
              else if (acc.length > 512) { client.removeListener('data', onReq); client.destroy(); }
            };
            client.on('data', onReq);
          };
          const greetLen = (buf) => (buf.length < 2 ? 0 : 2 + buf[1]);
          let greet = first; const n0 = greetLen(greet);
          if (n0 > 0 && greet.length >= n0) { handleGreeting(greet); return; }
          const onGreet = (chunk) => {
            greet = Buffer.concat([greet, chunk]);
            const n = greetLen(greet);
            if (n > 0 && greet.length >= n) { client.removeListener('data', onGreet); handleGreeting(greet); }
            else if (greet.length > 258) { client.removeListener('data', onGreet); client.destroy(); }
          };
          client.on('data', onGreet);
          return;
        }
        // HTTP (CONNECT / absolute-form)
        let acc = first;
        const handleHttp = (buf) => {
          const headEnd = buf.indexOf('\r\n\r\n');
          const head = (headEnd >= 0 ? buf.slice(0, headEnd) : buf).toString('latin1');
          const rest = headEnd >= 0 ? buf.slice(headEnd + 4) : Buffer.alloc(0);
          const lines = head.split('\r\n');
          const m = /^(\S+)\s+(\S+)\s+HTTP\/\d\.\d$/.exec(lines[0] || '');
          if (!m) { client.destroy(); return; }
          const method = m[1].toUpperCase(); const target = m[2];
          if (method === 'CONNECT') {
            const hp = target.split(':'); const port = Number(hp[hp.length - 1]) || 443;
            const host = hp.slice(0, hp.length - 1).join(':').replace(/^\[|\]$/g, '');
            openUpstream(host, port, rest, (err, up) => {
              if (err || !up) { try { client.write('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n'); client.end(); } catch {} return; }
              try { client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); } catch {}
              pipePair(client, up);
            });
            return;
          }
          let u = null; try { u = new URL(target); } catch {}
          if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) { try { client.write('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n'); client.end(); } catch {} return; }
          const host = u.hostname; const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
          const pathQ = (u.pathname || '/') + (u.search || '');
          const headers = lines.slice(1).filter((l) => l && !/^proxy-/i.test(l));
          const out = method + ' ' + pathQ + ' HTTP/1.1\r\n' + headers.join('\r\n') + '\r\n\r\n';
          openUpstream(host, port, Buffer.concat([Buffer.from(out, 'latin1'), rest]), (err, up) => {
            if (err || !up) { try { client.write('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n'); client.end(); } catch {} return; }
            pipePair(client, up);
          });
        };
        if (acc.indexOf('\r\n\r\n') >= 0) { handleHttp(acc); return; }
        const onData = (chunk) => { acc = Buffer.concat([acc, chunk]); if (acc.indexOf('\r\n\r\n') >= 0 || acc.length > 65536) { client.removeListener('data', onData); handleHttp(acc); } };
        client.on('data', onData);
      });
      client.on('error', () => {});
    });
    srv.on('error', (e) => { lastError = '本地代理启动失败：' + (e && e.message ? e.message : String(e)); resolve({ ok: false, error: lastError }); });
    srv.listen(LOCAL_PORT, '127.0.0.1', () => { server = srv; resolve({ ok: true }); });
  });
}
function tunnelRunning() { return !!server; }
function stopTunnel() {
  if (server) { try { server.close(); } catch {} server = null; }
  trojanCfg = null;
}
function checkLocalPort(timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const sock = net.createConnection({ host: '127.0.0.1', port: LOCAL_PORT });
    const timer = setTimeout(() => finish(false, '本地代理端口 127.0.0.1:' + LOCAL_PORT + ' 连接超时'), timeoutMs || 3000);
    function finish(ok, error) {
      if (done) return; done = true; clearTimeout(timer);
      try { sock.destroy(); } catch {}
      resolve(ok ? { ok: true } : { ok: false, error: error || '本地代理端口未监听' });
    }
    sock.once('connect', () => finish(true));
    sock.once('error', (e) => finish(false, '本地代理端口连接失败：' + (e.message || String(e))));
  });
}

// ---- Exit IP through the tunnel (real verification) ----
async function fetchViaTunnel(url, timeoutMs) {
  // undici ProxyAgent speaks HTTP CONNECT to the local tunnel.
  try {
    const { ProxyAgent, fetch: ufetch } = require('undici');
    const agent = new ProxyAgent('http://127.0.0.1:' + LOCAL_PORT);
    const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), timeoutMs || 10000);
    try {
      const res = await ufetch(url, { dispatcher: agent, signal: ctrl.signal, headers: { 'User-Agent': 'toolkit' } });
      const text = await res.text();
      return { ok: res.ok, status: res.status, text };
    } finally { clearTimeout(timer); }
  } catch (e) { return { ok: false, status: 0, error: String(e && e.message ? e.message : e) }; }
}
function parseIp(text) {
  const s = String(text || '');
  try { const rec = JSON.parse(s); if (rec && rec.ip) return String(rec.ip); if (rec && rec.query) return String(rec.query); } catch {}
  const m = s.match(/((?:\d{1,3}\.){3}\d{1,3})/);
  return m ? m[1] : '';
}
async function verifyExitIp() {
  const detectors = ['https://api.ipify.org?format=json', 'https://icanhazip.com', 'https://ifconfig.me/ip', 'http://ip-api.com/json/'];
  let lastErr = '经隧道查询出口 IP 失败';
  for (const url of detectors) {
    const r = await fetchViaTunnel(url, 10000);
    if (r.ok) { const ip = parseIp(r.text); if (ip) return { ok: true, ip }; lastErr = url + ' 返回中没有 IP'; continue; }
    const em = String(r.error || '');
    lastErr = url + '：' + (/aborted|aborted/i.test(em) ? '隧道到检测服务的连接被中断（节点可能无法出站）' : (r.error || ('HTTP ' + r.status)));
  }
  return { ok: false, error: lastErr };
}
async function ipMeta(direct) {
  // ip-api.com gives country/isp/org for an IP; direct =本机直连, else via tunnel.
  const url = 'http://ip-api.com/json/?fields=status,country,city,isp,org,as,query';
  let r;
  if (direct) {
    try { const res = await pFetch(url, { signal: AbortSignal.timeout(8000) }); r = { ok: res.ok, text: await res.text() }; }
    catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; }
  } else {
    r = await fetchViaTunnel(url, 10000);
    if (!r.ok) return { ok: false, error: r.error || ('HTTP ' + r.status) };
  }
  try {
    const j = JSON.parse(r.text);
    if (j.status !== 'success') return { ok: false, error: j.message || 'IP 信息查询失败' };
    return { ok: true, ip: j.query, country: j.country || '', city: j.city || '', isp: j.isp || '', org: j.org || '', asn: j.as || '' };
  } catch { return { ok: false, error: 'IP 信息返回无法解析' }; }
}
// Purity is a local heuristic (reference repo), not a commercial database:
// 100起；机房/云厂商 ASN -30；出口国家与所选地区不一致 -15；
// 识别不到运营商 -10。>=90优秀、>=70良好、>=50一般、<50较差。
function scorePurity(meta, regionCountry) {
  const DATACENTER = /hosting|cloud|datacenter|data\s*center|\bvps\b|server|alibaba|amazon|google|microsoft|tencent|digitalocean|linode|vultr|ovh|hetzner|leaseweb|choopa|psychz|m247|quadranet|colocrossing|frantech|datacamp|contabo|kamatera/i;
  let score = 100; const reasons = [];
  const hay = (meta.org || '') + ' ' + (meta.asn || '') + ' ' + (meta.isp || '');
  if (DATACENTER.test(hay)) { score -= 30; reasons.push('机房/云服务商 IP（ASN 属托管或云厂商）'); }
  else if (!meta.org && !meta.isp) { score -= 10; reasons.push('识别不到运营商'); }
  const want = String(regionCountry || '').trim();
  if (want && meta.country && meta.country !== want && !want.includes(meta.country) && !meta.country.includes(want)) {
    score -= 15; reasons.push('出口国家（' + meta.country + '）与所选地区（' + want + '）不一致');
  }
  if (score < 0) score = 0;
  if (!reasons.length) reasons.push('住宅/本地运营商 IP，未命中机房与代理特征');
  return { score, grade: score >= 90 ? '优秀' : score >= 70 ? '良好' : score >= 50 ? '一般' : '较差', reasons };
}
async function checkIpPurity() {
  const s = load();
  const viaTunnel = tunnelRunning() && !!s.connected;
  const metaRes = await ipMeta(!viaTunnel);
  if (!metaRes.ok) return { ok: false, error: metaRes.error, viaTunnel, ip: s.exitIp || '' };
  const scored = scorePurity(metaRes, s.selectedName || '');
  const purity = { ...scored, country: metaRes.country, city: metaRes.city, org: metaRes.org || metaRes.isp, asn: metaRes.asn, checkedAt: Date.now(), viaTunnel };
  const cur = load(); cur.purity = purity; save(cur);
  return { ok: true, ip: metaRes.ip, viaTunnel, ...purity };
}

// ---- Windows system proxy (HKCU registry + WinINET refresh) ----
function runCmd(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs || 10000, windowsHide: true }, (err, stdout) => {
      resolve({ code: err ? (err.code || 1) : 0, out: String(stdout || ''), error: err ? String(err.message || err) : '' });
    });
  });
}
function prevProxyPath() { return path.join(userData, PREV_PROXY_FILE); }
async function savePrevSysProxy() {
  if (process.platform !== 'win32') return;
  try { if (fs.existsSync(prevProxyPath())) return; } catch {}
  const prev = {};
  for (const name of ['ProxyEnable', 'ProxyServer', 'ProxyOverride', 'AutoConfigURL']) {
    const r = await runCmd('reg', ['query', SYS_PROXY_KEY, '/v', name], 10000);
    const m = (r.out || '').match(new RegExp(name + '\\s+(REG_\\w+)\\s+(.+)'));
    prev[name] = (r.code === 0 && m) ? { type: m[1], data: m[2].trim() } : null;
  }
  try { fs.writeFileSync(prevProxyPath(), JSON.stringify(prev, null, 2), 'utf8'); } catch {}
}
function loadPrevSysProxy() {
  try { return JSON.parse(fs.readFileSync(prevProxyPath(), 'utf8')); } catch { return null; }
}
function refreshWinInetSync() {
  if (process.platform !== 'win32') return;
  const ps = "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class W { [DllImport(\"wininet.dll\")] public static extern bool InternetSetOption(IntPtr h, int o, IntPtr b, int l); }'; [W]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0) | Out-Null; [W]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0) | Out-Null";
  try { execFileSync('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true, timeout: 10000, stdio: 'ignore' }); } catch {}
}
async function setSysProxy(enable) {
  if (process.platform !== 'win32') return { ok: false, error: '系统代理接管只支持 Windows（本机为 ' + process.platform + '）' };
  if (!enable) { restoreSysProxySync(); return { ok: true }; }
  await savePrevSysProxy();
  const cmds = [
    ['reg', ['add', SYS_PROXY_KEY, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '1', '/f']],
    ['reg', ['add', SYS_PROXY_KEY, '/v', 'ProxyServer', '/t', 'REG_SZ', '/d', '127.0.0.1:' + LOCAL_PORT, '/f']],
    ['reg', ['add', SYS_PROXY_KEY, '/v', 'ProxyOverride', '/t', 'REG_SZ', '/d', 'localhost;127.*;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.2*;172.30.*;172.31.*;192.168.*', '/f']],
    ['reg', ['delete', SYS_PROXY_KEY, '/v', 'AutoConfigURL', '/f']],
  ];
  for (const [cmd, args] of cmds) await runCmd(cmd, args, 10000);
  refreshWinInetSync();
  return { ok: true };
}
function restoreSysProxySync() {
  if (process.platform !== 'win32') return;
  const prev = loadPrevSysProxy();
  const cmds = [];
  if (prev) {
    for (const name of ['ProxyEnable', 'ProxyServer', 'ProxyOverride', 'AutoConfigURL']) {
      const v = prev[name];
      if (v) cmds.push(['reg', ['add', SYS_PROXY_KEY, '/v', name, '/t', v.type, '/d', v.data, '/f']]);
      else cmds.push(['reg', ['delete', SYS_PROXY_KEY, '/v', name, '/f']]);
    }
  } else {
    cmds.push(['reg', ['add', SYS_PROXY_KEY, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '0', '/f']]);
  }
  for (const [cmd, args] of cmds) { try { execFileSync(cmd, args, { windowsHide: true, timeout: 10000, stdio: 'ignore' }); } catch {} }
  try { fs.unlinkSync(prevProxyPath()); } catch {}
  refreshWinInetSync();
}
async function sysProxyStatus() {
  if (process.platform !== 'win32') return { ok: true, supported: false, platform: process.platform, enable: false, server: '', note: '系统代理接管只支持 Windows' };
  const q = async (name) => {
    const r = await runCmd('reg', ['query', SYS_PROXY_KEY, '/v', name], 10000);
    const m = (r.out || '').match(new RegExp(name + '\\s+(REG_\\w+)\\s+(.+)'));
    return m ? m[2].trim() : '';
  };
  const enable = await q('ProxyEnable');
  const serverV = await q('ProxyServer');
  return { ok: true, supported: true, platform: 'win32', enable: enable === '1' || enable === '0x1', server: serverV, isOurs: serverV === '127.0.0.1:' + LOCAL_PORT };
}
async function cleanupStaleSysProxy() {
  if (process.platform !== 'win32') return;
  try {
    const port = await checkLocalPort(1500);
    if (port.ok) return;
    const st = await sysProxyStatus();
    if (st.isOurs) { restoreSysProxySync(); log('已清理上次退出残留的系统代理接管'); }
  } catch {}
}

// ---- Connect / disconnect ----
async function connect(countryId, opts) {
  const mode = (opts && opts.mode) || load().proxyMode || 'global';
  let s = load();
  if (!s.token) {
    if (s.username && s.password) { const l = await doLogin(s.username, s.password); if (!l.ok) return { ok: false, error: l.error }; s = load(); }
    else return { ok: false, error: '尚未登录 Pioneer 帐号' };
  }
  if (!s.regions || !s.regions.length) {
    const fr = await fetchRegions();
    if (!fr.ok) return { ok: false, error: fr.error };
    s = load();
  }
  const selected = (s.regions || []).find((e) => e.id === countryId);
  const selectedName = selected ? selected.name : '';
  let cur = load(); cur.selectedId = countryId; cur.selectedName = selectedName; cur.proxyMode = mode; save(cur);
  const deviceId = ensureDeviceId();
  let r = await pioneerCall('/api/connect', 'POST', deviceId, s.token, { type: 1, country_id: countryId, deviceId }, s.customHost);
  if (!r.ok && r.tokenProblem && s.username && s.password) {
    const l = await doLogin(s.username, s.password);
    if (l.ok) { s = load(); r = await pioneerCall('/api/connect', 'POST', deviceId, s.token, { type: 1, country_id: countryId, deviceId }, s.customHost); }
  }
  if (!r.ok) {
    cur = load(); cur.nodeInfo = null; cur.nodeError = r.error; cur.connected = false; cur.exitIp = ''; save(cur);
    log('连接 ' + (selectedName || countryId) + ' 失败：' + r.error, false);
    return { ok: false, error: r.error };
  }
  if (!r.data) {
    const err = 'Pioneer 服务器未返回节点数据（协议可能已变更）';
    cur = load(); cur.nodeInfo = null; cur.nodeError = err; cur.connected = false; save(cur);
    return { ok: false, error: err };
  }
  const info = extractNode(r.data, countryId);
  if (!info.name) info.name = selectedName;
  if (!info.country) info.country = selectedName;
  info.ips = await resolveIps(info.host);
  cur = load(); cur.nodeInfo = info; cur.nodeError = ''; save(cur);
  if (!info.host || !info.port) {
    const err = 'Pioneer 返回的节点没有可用地址（host/port 为空），无法建立隧道';
    cur = load(); cur.nodeError = err; cur.connected = false; save(cur);
    log('连接 ' + selectedName + ' 失败：' + err, false);
    return { ok: false, error: err };
  }
  const trojan = extractTrojan(r.data, info);
  if (!trojan) {
    const err = '该节点不是 Trojan 节点（协议：' + (info.protocol || '未知') + '），本应用只支持 Trojan 隧道，无法连接';
    cur = load(); cur.nodeError = err; cur.connected = false; save(cur);
    log('连接 ' + selectedName + ' 失败：' + err, false);
    return { ok: false, error: err };
  }
  const started = await startTunnel(trojan);
  if (!started.ok) {
    cur = load(); cur.nodeError = started.error; cur.connected = false; save(cur);
    log('隧道启动失败：' + started.error, false);
    return { ok: false, error: started.error };
  }
  const portCheck = await checkLocalPort();
  if (!portCheck.ok) {
    stopTunnel();
    cur = load(); cur.nodeError = portCheck.error; cur.connected = false; save(cur);
    return { ok: false, error: portCheck.error };
  }
  // Verify the exit IP really changed through the tunnel.
  const exit = await verifyExitIp();
  if (!exit.ok) {
    stopTunnel();
    cur = load(); cur.nodeError = '隧道已建立，但出口验证失败：' + exit.error; cur.connected = false; save(cur);
    log('连接 ' + selectedName + ' 失败：出口验证失败（' + exit.error + '）', false);
    return { ok: false, error: '隧道已建立，但出口验证失败：' + exit.error };
  }
  cur = load(); cur.connected = true; cur.exitIp = exit.ip; save(cur);
  const meta = await ipMeta(false);
  if (meta.ok) { cur = load(); cur.exitCountry = meta.country; cur.exitCity = meta.city; save(cur); }
  if (mode === 'global') {
    const sp = await setSysProxy(true);
    cur = load(); cur.sysProxyOn = !!sp.ok; save(cur);
    if (!sp.ok) log('系统代理接管失败：' + sp.error, false);
  }
  log('已连接 ' + (selectedName || info.name) + '（节点 ' + info.host + ':' + info.port + '，出口 ' + exit.ip + '）');
  return { ok: true, node: info, exitIp: exit.ip, mode };
}
async function disconnect() {
  stopTunnel(); restoreSysProxySync();
  const s = load(); s.connected = false; s.exitIp = ''; s.exitCountry = ''; s.exitCity = ''; s.sysProxyOn = false; save(s);
  log('已断开 Pioneer 连接，系统代理已恢复');
  return { ok: true };
}
async function trojanConnect(host, port, password, sni) {
  host = String(host || '').trim(); port = Number(port) || 0; password = String(password || '');
  if (!host || !port || !password) return { ok: false, error: '请填写服务器地址、端口与密码' };
  const started = await startTunnel({ host, port, password, sni: String(sni || '') });
  if (!started.ok) return { ok: false, error: started.error };
  const portCheck = await checkLocalPort();
  if (!portCheck.ok) { stopTunnel(); return { ok: false, error: portCheck.error }; }
  const exit = await verifyExitIp();
  if (!exit.ok) { stopTunnel(); return { ok: false, error: '隧道已建立，但出口验证失败：' + exit.error }; }
  const s = load(); s.connected = true; s.exitIp = exit.ip; s.selectedName = '手动 Trojan：' + host; s.nodeInfo = { countryId: 0, name: host, country: '', protocol: 'trojan', host, port, sni: String(sni || ''), ips: [] }; save(s);
  log('手动 Trojan 已连接（' + host + ':' + port + '，出口 ' + exit.ip + '）');
  return { ok: true, exitIp: exit.ip };
}
// Status read verifies liveness: a claimed connection whose tunnel port
// is dead is cleared (and the system proxy restored) instead of lying.
async function status() {
  const s = load();
  if (s.connected || tunnelRunning()) {
    const port = await checkLocalPort(1200);
    if (!server || !port.ok) {
      if (s.connected) log('Pioneer 隧道已断开（本地代理端口未监听），状态已回到未连接', false);
      stopTunnel(); restoreSysProxySync();
      const cur = load(); cur.connected = false; cur.exitIp = ''; cur.exitCountry = ''; cur.exitCity = ''; cur.sysProxyOn = false; save(cur);
      return publicStatus({ connected: false, tunnelRunning: false, liveChecked: true, liveError: port.error || '隧道进程已退出' });
    }
  }
  return publicStatus({ liveChecked: true });
}
function setMode(mode) {
  const m = mode === 'local' ? 'local' : 'global';
  const s = load(); s.proxyMode = m; save(s); return { ok: true, mode: m };
}

// ---- TCP probe (real socket connect) ----
function tcpProbe(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const h = String(host || '').trim(); const p = Number(port) || 0;
    if (!h || !p) return resolve({ ok: false, reachable: false, error: '没有服务器地址，无法探测' });
    const t0 = Date.now(); let done = false;
    const sock = net.createConnection({ host: h, port: p });
    const timer = setTimeout(() => finish(false, '连接超时（' + (timeoutMs || 5000) + 'ms）'), timeoutMs || 5000);
    function finish(reachable, error) {
      if (done) return; done = true; clearTimeout(timer);
      try { sock.destroy(); } catch {}
      resolve({ ok: reachable, reachable, latencyMs: Date.now() - t0, error: error || '' });
    }
    sock.once('connect', () => finish(true));
    sock.once('error', (e) => finish(false, String(e && e.message ? e.message : e)));
  });
}

// ---- Subscription fetch: real ss/trojan/vmess/vless/hy2 link parsing ----
function parseSubLinks(text) {
  const raw = String(text || '');
  let body = raw;
  const trimmed = raw.trim();
  if (/^[A-Za-z0-9+/=\s\r\n]+$/.test(trimmed) && !trimmed.includes('://')) {
    try { body = Buffer.from(trimmed.replace(/\s+/g, ''), 'base64').toString('utf8'); } catch {}
  }
  const lines = body.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const nodes = [];
  for (const l of lines) {
    const m = /^(ss|trojan|vmess|vless|hysteria2|hy2|tuic):\/\//i.exec(l);
    if (!m) continue;
    let name = '';
    try {
      if (m[1].toLowerCase() === 'vmess') {
        const j = JSON.parse(Buffer.from(l.slice(8).split('#')[0], 'base64').toString('utf8'));
        name = String(j.ps || j.add || '');
      } else {
        const u = new URL(l);
        name = u.hash ? decodeURIComponent(u.hash.slice(1)) : u.hostname;
      }
    } catch { name = l.slice(0, 40); }
    nodes.push({ scheme: m[1].toLowerCase(), name: name || l.slice(0, 40) });
  }
  return nodes;
}
async function fetchSubscription(url) {
  const u = String(url || '').trim();
  if (!u) return { ok: false, error: '订阅 URL 为空' };
  if (!/^https?:\/\//i.test(u)) return { ok: false, error: '订阅 URL 须以 http:// 或 https:// 开头' };
  try {
    const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 20000);
    let res;
    try { res = await pFetch(u, { headers: { 'User-Agent': 'toolkit' }, signal: ctrl.signal }); }
    finally { clearTimeout(timer); }
    const text = await res.text();
    if (!res.ok) return { ok: false, error: '订阅地址返回 HTTP ' + res.status };
    const nodes = parseSubLinks(text);
    return { ok: true, count: nodes.length, nodes: nodes.slice(0, 200) };
  } catch (e) { return { ok: false, error: String(e && e.name === 'AbortError' ? '订阅请求超时（20 秒）' : (e && e.message ? e.message : e)) }; }
}

module.exports = {
  init, load, save, publicStatus, status, login, logout, fetchRegions, connect, disconnect,
  trojanConnect, setMode, tunnelRunning, checkLocalPort, verifyExitIp, checkIpPurity,
  sysProxyStatus, setSysProxy, restoreSysProxySync, cleanupStaleSysProxy, tcpProbe,
  fetchSubscription, parseSubLinks, stopTunnel,
  stopAllSync() { stopTunnel(); restoreSysProxySync(); },
  LOCAL_PORT,
};
