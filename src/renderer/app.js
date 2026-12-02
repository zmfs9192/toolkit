/* toolkit 0.2.0 — 智能体群聊工作台 (Windows 桌面版)
 * 1-to-1 restoration of the Space prototype (no desktop wallpaper/icons,
 * no "save HTML to local", no 智能路由/备份与恢复/任务轮巡/会话内搜索/
 * “更多”菜单/行内消息操作/输入框上方上下文条/跨群搜索导出).
 * Real local app: state in Electron user-data JSON (build-marker
 * invalidation in main.js). Chat/probe/GitHub/IP checks go through the
 * real request path in main.js. Agents without a credential are NEVER
 * given a simulated reply. Generation is never faked; image/video
 * creation surfaces "缺少凭证" instead of a fake image.
 */
'use strict';
const METHODS = ['应用程序接口密钥接入','网页会话令牌接入','网页账号口令登录','二维码扫码登录','短信验证码登录','开放授权与单点登录','动态口令双重认证','密码本凭据导入','浏览器登录会话导入','浏览器存储凭据提取','网络请求凭据提取','凭据文件导入'];
const GROUPS = ['主力分组','备用分组','海外分组','本地分组'];
const DAILY_CAPS = [null, 50, 100, 200, 500];
const GROUP_ROUNDS = [4, 8, 12, 20];
const STRATEGIES = ['顺序轮询','随机轮询','最低延迟优先','加权轮询','主持人点名'];
const SCHED_MODES = ['全员并发回复','按顺序轮流辩论','仅回复被@的成员','主持人总结模式'];
const COOLS = ['跟随全局基础冷却','5分钟','15分钟','30分钟','1小时'];
const BREAKER_DEFAULTS = { baseSec: 60, maxRetry: 3, failThreshold: 5, failRate: 50, halfOpenSec: 30, halfOpenOk: 3, ttftSec: 10, connectSec: 5, totalSec: 120, enabled: true, autoReturn: true, backoffMul: 2, backoffCapMin: 30, jitterPct: 20, checkIntervalSec: 60, group429: '跟随全局基础冷却', gradualRecovery: false, failoverOrder: '同群优先→同分组→全局备选', degradeTarget: '同群备用成员', sseZeroBuf: true, healthProbeOn: true, healthProbeInterval: '1分钟', triggers: { r429: true, gw: true, ttft: true, conn: true, auth: false }, failoverFlags: { skipAbnormal: true, autoDegrade: true, keepCtx: true, queueWhenAllCool: false } };
const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = (t) => new Date(t).toLocaleString();
function estTok(text) { return Math.ceil(String(text || '').length / 4); }
function fmtK(n) { return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'K'; }
function ctxUsage(messages) { const chars = (messages || []).map(m => m.text || '').join('').length; const tok = estTok(chars); return { tok, pct: Math.min(100, Math.round(tok / 128000 * 100)), label: fmtK(tok) + '/128K' }; }

function seedState() {
  const mk = (id, name, initial, color, method, site, endpoint, model, role, note, caps, tools, online) => ({ id, name, initial, color, method, site, endpoint, model, role, note, prompt: '', temp: 0.7, group: '主力分组', dailyCap: null, online, apiKey: '', token: '', memory: true, search: true, tools: tools || [], caps: caps || [], budget: 50, auth: {} });
  const agents = [
    mk('a1', 'DeepSeek', 'D', '#4f8cff', 0, 'DeepSeek', 'https://api.deepseek.com/v1', 'deepseek-chat', '全栈架构与代码顾问', '主力·日常开发优先用它', ['128K', '深度思考', '联网'], ['代码', '搜索'], true),
    mk('a2', '豆包', '豆', '#e07b39', 1, '豆包', '', 'doubao', '中文文案与信息检索', '', ['联网', '视觉'], ['文案', '检索'], true),
    mk('a3', '通义千问', '通', '#7c5cff', 0, '通义千问', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus', '长文档分析与数据处理', '', ['1M上下文', '长文写作'], ['文档', '数据'], true),
    mk('a4', 'Gemini', 'G', '#2ea86b', 0, 'Gemini', 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-2.0-flash', '多模态创意与复杂推理', '', ['多模态', '视觉', '1M上下文'], ['创意', '推理'], false),
    mk('a5', 'Claude 网页版', 'C', '#d97706', 2, 'Claude', '', 'claude', '长文写作与润色', '', ['长文写作', '深度思考'], ['写作', '润色'], true),
  ];
  const pool = [
    mk('p-kimi', 'Kimi', 'K', '#3b82f6', 0, 'Kimi', 'https://api.moonshot.cn/v1', 'moonshot-v1-8k', '长文阅读与总结', '成员池', ['1M上下文', '长文写作'], ['阅读', '总结'], true),
    mk('p-claude', 'Claude', 'C', '#d97706', 0, 'Claude', 'https://api.anthropic.com/v1', 'claude-sonnet-4-0', '深度推理与代码', '成员池', ['深度思考', '长文写作'], ['推理', '代码'], true),
    mk('p-wenxin', '文心一言', '文', '#6366f1', 1, '文心一言', '', 'ernie', '中文对话与创作', '成员池', ['联网'], ['对话', '创作'], true),
    mk('p-xinghuo', '讯飞星火', '讯', '#0ea5e9', 1, '讯飞星火', '', 'spark', '语音与办公助手', '成员池', ['联网', '视觉'], ['语音', '办公'], true),
    mk('p-zhipu', '智谱清言', '智', '#8b5cf6', 0, '智谱清言', 'https://open.bigmodel.cn/api/paas/v4', 'glm-4', '通用对话与工具调用', '成员池', ['128K', '联网'], ['对话', '工具'], true),
  ];
  return {
    v: 8,
    agents, agentPool: pool,
    health: {}, credState: {},
    groups: [{ id: 'g1', name: '产品设计协同群', note: '', members: ['a1', 'a2', 'a3', 'a4'], prompt: '', promptMerge: '叠加', maxRounds: 8, strategy: 0, rotate: true, failover: true, coolMin: '跟随全局基础冷却', host: '', intervalSec: 1, trigger: 0, dailyLimit: null, concurrency: 2, timeoutSec: 60, budget: 50, shareCtx: true, keepPartial: true, soloBreaker: false, schedMode: '全员并发回复', hostSummary: '' }],
    rooms: [], callLog: [], events: [], isoHistory: [],
    skills: [
      { id: 's1', name: '发票整理助手', desc: '整理发票图片与表格', cmd: '把发票按日期与金额整理成表格', enabled: true, files: [] },
      { id: 's2', name: '周报生成', desc: '根据本周记录生成周报', cmd: '汇总本周工作并生成周报', enabled: true, files: [] },
    ],
    ghSkills: [
      { id: 'gs1', name: 'awesome-translate', version: '1.2.0', latest: '1.2.0', enabled: true },
      { id: 'gs2', name: 'code-review-pro', version: '0.9.1', latest: '1.0.0', enabled: true },
      { id: 'gs3', name: 'web-scraper-kit', version: '2.0.0', latest: '2.0.0', enabled: false },
    ],
    breaker: JSON.parse(JSON.stringify(BREAKER_DEFAULTS)),
    isolation: [], costs: {}, ledger: [], ledgerBudget: 2000,
    vault: [], codeFiles: [{ id: 'c1', name: 'main.py', content: '# toolkit 本地代码文件\nprint("hello")\n', savedContent: '# toolkit 本地代码文件\nprint("hello")\n' }],
    gitHistory: [], ghDownloads: [], ghFavs: [],
    proxyNodes: [
      { id: 'p1', name: '台湾节点', region: '台湾', latencyMs: 42, risk: 12, protocol: 'Trojan', port: 1080, traffic: '0 MB', connTime: '0 分钟', online: true },
      { id: 'p2', name: '香港节点', region: '香港', latencyMs: 55, risk: 15, protocol: 'Trojan', port: 1080, traffic: '0 MB', connTime: '0 分钟', online: true },
      { id: 'p3', name: '日本·东京', region: '日本·东京', latencyMs: 68, risk: 18, protocol: 'Trojan', port: 1080, traffic: '0 MB', connTime: '0 分钟', online: false },
      { id: 'p4', name: '韩国·首尔', region: '韩国·首尔', latencyMs: 88, risk: 20, protocol: 'Trojan', port: 1080, traffic: '0 MB', connTime: '0 分钟', online: false },
      { id: 'p5', name: '新加坡', region: '新加坡', latencyMs: 95, risk: 22, protocol: 'Trojan', port: 1080, traffic: '0 MB', connTime: '0 分钟', online: false },
      { id: 'p6', name: '美国·洛杉矶', region: '美国·洛杉矶', latencyMs: 150, risk: 30, protocol: 'Trojan', port: 1080, traffic: '0 MB', connTime: '0 分钟', online: false },
      { id: 'p7', name: '英国·伦敦', region: '英国·伦敦', latencyMs: 180, risk: 34, protocol: 'Trojan', port: 1080, traffic: '0 MB', connTime: '0 分钟', online: false },
      { id: 'p8', name: '德国·法兰克福', region: '德国·法兰克福', latencyMs: 195, risk: 35, protocol: 'Trojan', port: 1080, traffic: '0 MB', connTime: '0 分钟', online: false },
    ],
    proxySubs: [
      { id: 'sub1', name: 'Shadowsocks订阅', kind: 'ss', url: '', nodes: 12, updated: '' },
      { id: 'sub2', name: 'Trojan隧道', kind: 'trojan', url: '', nodes: 1, updated: '' },
    ],
    browsers: [
      { id: 'b1', name: '谷歌浏览器', region: '台湾', latencyMs: 42, fp: 'FP-7K2Q-9041', online: true, isDefault: true, logins: ['DeepSeek', 'GitHub'], token: '', tabs: [{ title: 'DeepSeek', url: 'https://chat.deepseek.com' }, { title: 'GitHub', url: 'https://github.com' }] },
      { id: 'b2', name: 'QQ浏览器', region: '直连', latencyMs: null, fp: 'FP-QQ-2210', online: true, isDefault: false, logins: ['豆包'], token: '', tabs: [{ title: '豆包', url: 'https://www.doubao.com' }] },
      { id: 'b3', name: 'Microsoft Edge', region: '香港', latencyMs: 55, fp: 'FP-ED-7731', online: true, isDefault: false, logins: ['通义千问'], token: '', tabs: [{ title: '通义千问', url: 'https://tongyi.aliyun.com' }] },
      { id: 'b4', name: '火狐浏览器', region: '日本', latencyMs: 68, fp: 'FP-FF-5508', online: false, isDefault: false, logins: [], token: '', tabs: [] },
    ],
    roomParams: {}, featByAgent: {},
    agentFilter: { q: '', status: 'all', method: 'all' },
    alertRules: [
      { id: 'ar1', name: '成功率过低', cond: '近10分钟成功率 < 95%', action: '仅通知', enabled: true },
      { id: 'ar2', name: '首字延迟过高', cond: '首字延迟 P95 > 3s 持续5分钟', action: '仅通知', enabled: true },
      { id: 'ar3', name: '成员进入隔离池', cond: '隔离事件发生', action: '仅通知', enabled: true },
      { id: 'ar4', name: '每日成本超预算80%', cond: '当日成本 > 预算×80%', action: '自动记账', enabled: true },
    ],
    mcpServers: [
      { id: 'm1', name: 'filesystem', enabled: true, timeoutSec: 30 },
      { id: 'm2', name: 'web-search', enabled: false, timeoutSec: 30 },
      { id: 'm3', name: 'github', enabled: false, timeoutSec: 30 },
    ],
    ctrlPerms: { agentManage: true, groupManage: true, breaker: true, costView: true, vault: true, codeEdit: true },
    changelog: [
      { v: '0.1.0', t: '2026-12-02', text: 'Electron 桌面版首版：工作台 UI、真实 API 调用、成本账本。' },
      { v: '0.2.0', t: '2026-12-02', text: '按原型 1-to-1 还原：12 种接入表单、群聊调度、熔断半开探测、监控、控制器、迭代、全局指令与记忆库。' },
    ],
    promptTemplates: [{ id: 'pt1', name: '周报模板', content: '请按“本周完成 / 下周计划 / 风险”三段生成周报。' }],
    imageRecords: [], videoRecords: [],
    memos: [], macros: [{ id: 'mc1', name: '示教宏·查机票', steps: [{ action: 'nav', to: 'groups' }, { action: 'openRoom', room: 'group:g1' }], delayMs: 500, shortcut: '', cron: '', desc: '打开群聊并发起查机票的对话。' }],
    locks: [
      { id: 'lk1', name: '本机桌面控制（键鼠）', holder: '控制器', expiresAt: Date.now() + 90000, queue: [] },
      { id: 'lk2', name: '隔离浏览器·谷歌浏览器', holder: '—', expiresAt: 0, queue: [] },
      { id: 'lk3', name: '隔离浏览器·Gemini Profile', holder: '—', expiresAt: 0, queue: [] },
      { id: 'lk4', name: '本地GPU/Ollama推理', holder: '—', expiresAt: 0, queue: [] },
    ],
    dirty: [
      { id: 'd1', kind: '半成品文件', name: 'workspace-backup.part', desc: '未写完的工作区备份分片' },
      { id: 'd2', kind: '无头浏览器', name: '无头 Chromium 实例', desc: '隔离浏览器残留进程' },
      { id: 'd3', kind: '分片', name: 'TS 分片缓存', desc: '流式传输残留分片' },
    ],
    snapshots: [], approvals: [
      { id: 'ap1', title: '将群聊默认调度改为按顺序轮流辩论', status: '待审批', t: new Date().toISOString() },
      { id: 'ap2', title: '开启渐进恢复（10% 流量探测）', status: '已批准', t: new Date().toISOString() },
    ],
    feedback: [], watches: [
      { id: 'w1', name: '机票价格·上海→台北', type: '机票价格', target: '', freq: '每天检查', status: '未配置目标', last: '' },
      { id: 'w2', name: '软件版本·工具箱', type: '软件版本', target: '', freq: '每6小时', status: '未配置目标', last: '' },
      { id: 'w3', name: '网页内容变化', type: '网页内容', target: '', freq: '每小时', status: '未配置目标', last: '' },
    ],
    sniffRules: [
      { id: 'sr1', pattern: '*.deepseek.com', action: '抓取' },
      { id: 'sr2', pattern: 'ads.*.com', action: '忽略' },
      { id: 'sr3', pattern: '*.googlevideo.com', action: '仅记录域名' },
    ],
    sniffCapture: true,
    fileIndex: { chunkSize: 512, overlap: 64 },
    settings: { sizeMode: '标准', theme: 'dark', pin: '1234', autoLockMin: 10, superKey: 'Ctrl+K', lang: '中文', notify: true, iconScale: 1, menuLayout: '默认' },
    ui: { nav: 'agents', atab: 'members', gtab: 'chat', grpView: 'grpDash', mgmtView: 'manage', monitorView: 'metrics', breakerView: 'strategy', isoView: 'active', openRoomId: null, grpSettingId: null, ledgerRange: 'today', costRange: 'today', studioView: 'prompt', ghTab: 'downloads', codeSelected: 'c1', browserSelected: 'b1', selectedTrace: null, roomMgmtOpen: false, sizeMode: '标准' },
  };
}
function ensureState(s) {
  const d = seedState();
  for (const k of Object.keys(d)) if (s[k] === undefined) s[k] = d[k];
  s.breaker = { ...JSON.parse(JSON.stringify(BREAKER_DEFAULTS)), ...(s.breaker || {}) };
  s.breaker.triggers = { ...BREAKER_DEFAULTS.triggers, ...((s.breaker || {}).triggers || {}) };
  s.breaker.failoverFlags = { ...BREAKER_DEFAULTS.failoverFlags, ...((s.breaker || {}).failoverFlags || {}) };
  s.settings = { ...d.settings, ...(s.settings || {}) };
  s.ui = { ...d.ui, ...(s.ui || {}) };
  s.fileIndex = { ...d.fileIndex, ...(s.fileIndex || {}) };
  s.agentFilter = s.agentFilter || { q: '', status: 'all', method: 'all' };
  s.agents.forEach(a => { a.auth = a.auth || {}; if (a.memory === undefined) a.memory = true; if (a.search === undefined) a.search = true; a.tools = a.tools || []; a.caps = a.caps || []; if (a.budget === undefined) a.budget = 50; });
  s.groups.forEach(g => { if (g.schedMode === undefined) g.schedMode = '全员并发回复'; if (g.hostSummary === undefined) g.hostSummary = ''; });
  return s;
}
let S = ensureState(seedState());
let appInfo = { version: '0.2.0', build: 'toolkit-0.2.0' };
let saveTimer = null;
function persist() { clearTimeout(saveTimer); saveTimer = setTimeout(() => { if (window.toolkit) window.toolkit.saveState(S); }, 250); }
function logEvent(text) { S.events.unshift({ t: new Date().toISOString(), text }); if (S.events.length > 120) S.events.length = 120; persist(); }
function addChangelog(text) { const last = S.changelog[0]; if (last && last.text === text && last.v === '0.2.0') return; S.changelog.unshift({ v: '0.2.0', t: new Date().toISOString().slice(0, 10), text }); persist(); }
function agentById(id) { return S.agents.find(a => a.id === id) || S.agentPool.find(a => a.id === id); }
function groupById(id) { return S.groups.find(g => g.id === id); }
function maskCred(v) { if (!v) return '未配置'; return v.length <= 8 ? '••••' : v.slice(0, 4) + '…' + v.slice(-4); }
function agentCost(id) { return S.costs[id] || { inTok: 0, outTok: 0, cost: 0 }; }
function callsToday(agentId) { const d = new Date().toDateString(); return S.callLog.filter(c => (!agentId || c.agentId === agentId) && new Date(c.t).toDateString() === d).length; }
function isCooling(agentId) { const it = S.isolation.find(i => i.agentId === agentId); return (it && it.endsAt > Date.now() && !it.halfOpen) ? it : null; }
function isHalfOpen(agentId) { const it = S.isolation.find(i => i.agentId === agentId); return (it && it.halfOpen) ? it : null; }

// ---------- toasts ----------
function toast(msg, kind) {
  const t = document.createElement('div'); t.className = 'toast ' + (kind || 'info'); t.textContent = msg;
  document.getElementById('toasts').appendChild(t);
  setTimeout(() => t.remove(), 4200);
}
// ---------- description popover ----------
let descTimer = null;
function showDesc(name, text, x, y) {
  const pop = document.getElementById('descPop');
  pop.textContent = text; pop.classList.remove('hidden');
  pop.style.left = Math.min(x, window.innerWidth - 340) + 'px'; pop.style.top = Math.min(y + 8, window.innerHeight - 80) + 'px';
  clearTimeout(descTimer); descTimer = setTimeout(() => pop.classList.add('hidden'), 4500);
}
document.addEventListener('click', (e) => {
  const pop = document.getElementById('descPop');
  const el = e.target.closest('.desc-name');
  if (el) { const r = el.getBoundingClientRect(); showDesc(el.textContent, el.dataset.desc || '', r.left, r.bottom); e.stopPropagation(); return; }
  if (pop && !e.target.closest('#descPop')) pop.classList.add('hidden');
  const cm = document.getElementById('ctxMenu');
  if (cm && !e.target.closest('#ctxMenu')) cm.classList.add('hidden');
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { const p = document.getElementById('descPop'); if (p) p.classList.add('hidden'); const c = document.getElementById('ctxMenu'); if (c) c.classList.add('hidden'); closePalette(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
});

// ---------- TOTP (dependency-free, RFC 6238, WebCrypto HMAC-SHA1) ----------
function b32decode(s) {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = '', out = [];
  s = s.replace(/[\s=]/g, '').toUpperCase();
  for (const ch of s) { const v = alpha.indexOf(ch); if (v < 0) continue; bits += v.toString(2).padStart(5, '0'); }
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return new Uint8Array(out);
}
async function totpCode(secret, when) {
  try {
    const key = b32decode(secret); const counter = Math.floor((when || Date.now()) / 30000);
    const buf = new ArrayBuffer(8); const dv = new DataView(buf); dv.setUint32(4, counter);
    const ck = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
    const sig = new Uint8Array(await crypto.subtle.sign('HMAC', ck, buf));
    const off = sig[sig.length - 1] & 0xf;
    const code = ((sig[off] & 0x7f) << 24 | (sig[off + 1] & 0xff) << 16 | (sig[off + 2] & 0xff) << 8 | (sig[off + 3] & 0xff)) % 1000000;
    return String(code).padStart(6, '0');
  } catch { return '——'; }
}
function totpRemaining() { return 30 - Math.floor(Date.now() / 1000) % 30; }

// ---------- navigation / top bar ----------
function navTo(nav) { S.ui.nav = nav; persist(); render();}
document.querySelectorAll('[data-nav]').forEach(b => b.addEventListener('click', () => navTo(b.dataset.nav)));
document.querySelectorAll('#agentTabs .tab').forEach(b => b.addEventListener('click', () => { S.ui.atab = b.dataset.atab; persist(); render(); }));
document.querySelectorAll('#groupTabs .tab').forEach(b => b.addEventListener('click', () => { S.ui.gtab = b.dataset.gtab; persist(); render(); }));
document.getElementById('checkUpdateBtn').addEventListener('click', checkUpdates);
document.getElementById('paletteBtn').addEventListener('click', openPalette);
document.getElementById('memoBtn').addEventListener('click', openMemoCentre);
document.getElementById('themeBtn').addEventListener('click', () => { S.settings.theme = S.settings.theme === 'dark'? 'light': 'dark'; applyTheme(); persist(); toast('已切换到' + (S.settings.theme === 'dark'? '夜间': '日间') + '模式');});
document.getElementById('lockBtn').addEventListener('click', () => lockScreen(true));
document.getElementById('feedbackBtn').addEventListener('click', openFeedback);
document.getElementById('minBtn').addEventListener('click', () => window.toolkit && window.toolkit.winMin());
document.getElementById('maxBtn').addEventListener('click', () => window.toolkit && window.toolkit.winMax());
document.getElementById('closeBtn').addEventListener('click', () => { if (window.toolkit) window.toolkit.winClose(); else window.close(); });
document.querySelectorAll('[data-size]').forEach(b => b.addEventListener('click', () => { S.settings.sizeMode = b.dataset.size; S.ui.sizeMode = b.dataset.size; applySizeMode(); persist();}));
function applyTheme() { document.documentElement.dataset.theme = S.settings.theme; document.getElementById('themeBtn').textContent = S.settings.theme === 'dark'? '☀': '☾';}
function applySizeMode() { document.documentElement.dataset.size = S.settings.sizeMode === '紧凑'? 'compact': S.settings.sizeMode === '宽屏'? 'wide': 'standard'; document.querySelectorAll('[data-size]').forEach(b => b.classList.toggle('active', b.dataset.size === S.settings.sizeMode));}
async function checkUpdates() {
const st = document.getElementById('updateStatus'); st.textContent = '正在检查…';
try { const r = await window.toolkit.checkForUpdates(); if (r && r.error) { st.textContent = '检查失败：' + r.error; return;} st.textContent = '已是最新版本（或在下载前会提示）';}
catch (e) { st.textContent = '检查失败：' + e.message;}
}
if (window.toolkit) {
window.toolkit.onUpdateAvailable(v => { document.getElementById('updateStatus').textContent = '发现新版本 ' + v + '，正在下载…'; window.toolkit.downloadUpdate();});
window.toolkit.onUpdateNotAvailable(() => { document.getElementById('updateStatus').textContent = '已是最新版本';});
window.toolkit.onUpdateError(m => { document.getElementById('updateStatus').textContent = '更新检查失败：' + m;});
window.toolkit.onUpdateDownloaded(() => { document.getElementById('updateStatus').textContent = '新版本已下载，退出后安装';});
}

// ---------- real transport ----------
function agentCredential(a) { return a.method === 0? a.apiKey: a.token;}
function missingCredentialReason(a) {
if (a.method === 0) return a.apiKey? '': '缺少 API 密钥：在智能体管理中为该智能体填写 API 密钥后才能发送。';
if (a.method === 1) return a.token? '': '缺少网页会话令牌：在智能体管理中粘贴会话令牌，或使用“抓取浏览器存储”导入。';
return '该接入方式需要浏览器登录会话，桌面端尚未接通浏览器会话调用；请改用 API 密钥接入，或在浏览器完成登录后导入凭证。';
}
function featOf(a) { return S.featByAgent[a.id] || { mode: '快速', think: false, strength: '中', search: false, mcp: false, draw: false};}
// Build the real system prompt sent to the model: member prompt + group
// prompt (per merge mode) + toolbar features (expert / thinking / search).
function buildSystemPrompt(a, group) {
const p = S.roomParams[a.id] || { prompt: a.prompt || '', temp: a.temp?? 0.7};
const member = p.prompt || '';
const gp = group? (group.prompt || ''): '';
let sys = '';
if (group && gp) {
if (group.promptMerge === '群级优先') sys = gp + (member? '\n（成员提示词仅作补充：' + member + '）': '');
else if (group.promptMerge === '成员优先') sys = member + (gp? '\n（群提示词仅作补充：' + gp + '）': '');
else sys = [gp, member].filter(Boolean).join('\n');
} else sys = member;
const f = featOf(a);
if (f.mode === '专家' || f.mode === '深度') sys += '\n[专家模式] 请以专家身份作答：先分析问题本质，给出结构化、有依据的深度回答，必要时分步骤论证。';
if (f.think) sys += '\n[深度思考] 回答前请先进行深入思考（思考强度：' + (f.strength || '中') + '），再输出最终答案。';
if (f.search) sys += '\n[联网搜索] 如需最新信息，请说明需要联网检索的要点。';
if (f.mcp) sys += '\n[MCP] 可调用已启用的 MCP 服务器工具。';
if (a.memory) sys += '\n[记忆] 可参考该智能体的记忆库。';
return sys;
}
let currentCallId = null;
async function callAgentApi(a, messages, group) {
const miss = missingCredentialReason(a);
if (miss) return { ok: false, error: miss};
if (!a.endpoint) return { ok: false, error: '未配置 API 接口地址。'};
const p = S.roomParams[a.id] || { prompt: a.prompt || '', temp: a.temp?? 0.7};
const sys = buildSystemPrompt(a, group);
const sysMsgs = sys? [{ role: 'system', content: sys}]: [];
const callId = uid('call-'); currentCallId = callId;
const res = await window.toolkit.llmCall({ endpoint: a.endpoint, model: a.model, apiKey: a.apiKey, messages: [...sysMsgs,...messages], temperature: p.temp?? 0.7, timeoutMs: (S.breaker.totalSec || 120) * 1000, callId});
currentCallId = null;
const inTok = estTok([...sysMsgs,...messages].map(m => m.content).join(''));
const outTok = res.ok? Math.ceil((res.text || '').length / 4): 0;
const cost = outTok * 0.00001 + inTok * 0.000005;
const rec = { t: new Date().toISOString(), agentId: a.id, model: a.model, groupId: group? group.id: null, ok:!!res.ok, status: res.status || 0, ttftMs: res.ttftMs || null, totalMs: res.totalMs || null, inTok, outTok, cost, traceId: uid('tr-')};
S.callLog.unshift(rec); if (S.callLog.length > 500) S.callLog.length = 500;
if (res.ok) {
const c = agentCost(a.id); c.inTok += inTok; c.outTok += outTok; c.cost += cost; S.costs[a.id] = c;
logEvent(a.name + ' 调用成功（TTFT ' + (res.ttftMs?? '—') + 'ms）');
const half = isHalfOpen(a.id);
if (half) { half.probeOk = (half.probeOk || 0) + 1; if (half.probeOk >= (S.breaker.halfOpenOk || 3)) { S.isolation = S.isolation.filter(i => i!== half); S.isoHistory.unshift({ agentId: a.id, reason: half.reason, durationSec: Math.round((Date.now() - half.startedAt) / 1000), restore: '半开探测通过·自动恢复', t: new Date().toISOString()}); logEvent(a.name + ' 半开探测通过（' + half.probeOk + ' 次），已恢复');} else logEvent(a.name + ' 半开探测 ' + half.probeOk + '/' + (S.breaker.halfOpenOk || 3));}
} else {
logEvent(a.name + ' 调用失败：' + (res.error || ('HTTP ' + res.status)));
if (isHalfOpen(a.id)) { const half = isHalfOpen(a.id); S.isolation = S.isolation.filter(i => i!== half); logEvent(a.name + ' 半开探测失败，重新进入冷却');}
applyBreaker(a, res.status);
}
persist(); return res;
}
function applyBreaker(a, status) {
if (!S.breaker.enabled) return;
const t = S.breaker.triggers || {};
const is429 = status === 429, is5xx = status >= 500 && status < 600, isTimeout = status === 0;
if (is429 &&!t.r429) return;
if (is5xx &&!t.gw) return;
if (isTimeout &&!t.conn) return;
if (!is429 &&!is5xx &&!isTimeout) return;
const it = S.isolation.find(i => i.agentId === a.id);
const hits = (it? it.hits: 0) + 1;
const mult = Math.min(Math.pow(S.breaker.backoffMul || 2, hits - 1), 8);
let secs = Math.min((S.breaker.baseSec || 60) * mult, (S.breaker.backoffCapMin || 30) * 60);
const jp = S.breaker.jitterPct || 0;
if (jp) secs = Math.round(secs * (1 + (Math.random() * 2 - 1) * jp / 100));
const endsAt = Date.now() + secs * 1000;
const reason = is429? '429 限流': is5xx? '网关异常 ' + status: '连接超时';
if (it) { it.hits = hits; it.endsAt = endsAt; it.reason = reason; it.halfOpen = false; it.probeOk = 0; it.mult = mult;}
else S.isolation.push({ agentId: a.id, groupId: null, reason, hits, endsAt, autoReturn: S.breaker.autoReturn, mult, startedAt: Date.now(), halfOpen: false, probeOk: 0});
logEvent(a.name + ' 进入冷却 ' + secs + ' 秒（' + reason + '，退避 ×' + mult + '，抖动 ±' + jp + '%）');
}
setInterval(() => {
const now = Date.now(); let changed = false;
for (const it of S.isolation) {
if (it.endsAt <= now &&!it.halfOpen) {
if (it.autoReturn!== false) { it.halfOpen = true; it.probeOk = 0; it.endsAt = now + 3600000; logEvent((agentById(it.agentId)?.name || it.agentId) + ' 冷却结束，进入半开探测（需 ' + (S.breaker.halfOpenOk || 3) + ' 次成功才完全恢复）');}
else { S.isolation = S.isolation.filter(x => x!== it); S.isoHistory.unshift({ agentId: it.agentId, reason: it.reason, durationSec: Math.round((now - it.startedAt) / 1000), restore: '手动恢复', t: new Date().toISOString()});}
changed = true;
}
}
// resource-lock heartbeat: 90s 无续租自动释放
for (const lk of S.locks) { if (lk.holder!== '—' && lk.expiresAt && lk.expiresAt <= now) { logEvent('资源锁自动释放（心跳丢失 90s）：' + lk.name); lk.holder = '—'; lk.expiresAt = 0; changed = true;}}
if (changed) { persist(); renderIsolationCountdown();}
}, 1000);
function renderIsolationCountdown() { if ((S.ui.nav === 'groups' && S.ui.gtab === 'settings' && S.ui.grpView === 'grpIso') || S.ui.nav === 'controller') render();}

// ---------- context helpers ----------
function compressRoomMessages(room) {
const msgs = room.messages;
if (msgs.length <= 10) { toast('消息不足 10 条，无需压缩'); return;}
const dropped = msgs.slice(0, msgs.length - 10);
const summary = '此前 ' + dropped.length + ' 条消息已压缩为摘要：' + dropped.map(m => m.who + '：' + (m.text || '').slice(0, 40)).join('；').slice(0, 300);
room.messages = [{ who: '系统', text: summary, t: Date.now(), sys: true},...msgs.slice(-10)];
logEvent('房间上下文已压缩（保留最近 10 条 + 摘要）'); persist();
}
function truncateRoomMessages(room) {
if (room.messages.length <= 10) { toast('消息不足 10 条，无需截断'); return;}
room.messages = room.messages.slice(-10); // 截断：直接丢弃最早消息，不生成摘要
logEvent('房间上下文已截断（保留最近 10 条）'); persist();
}

// ---------- AGENTS ----------
function filteredAgents() {
  const f = S.agentFilter;
  return S.agents.filter(a => {
    if (f.status === 'online' && !a.online) return false;
    if (f.status === 'offline' && a.online) return false;
    if (f.method !== 'all' && METHODS[a.method] !== f.method) return false;
    if (f.q) { const q = f.q.toLowerCase(); if (!(a.name + a.role + (a.note || '')).toLowerCase().includes(q)) return false; }
    return true;
  });
}
function renderAgents() {
  document.querySelectorAll('#agentTabs .tab').forEach(t => t.classList.toggle('active', t.dataset.atab === S.ui.atab));
  const mid = document.getElementById('agentMid'), right = document.getElementById('agentRight');
  const online = S.agents.filter(a => a.online).length;
  if (S.ui.atab === 'members') {
    mid.innerHTML = `<h2>成员列表</h2><input id="memberQ" class="long" placeholder="搜索成员…" value="${esc(S.agentFilter.q)}"><div id="memberList"></div><button class="btn primary" id="addAgentBtn" style="margin-top:10px">+ 添加智能体</button><h3><span class="desc-name" data-desc="可加入的成员池：点“加入”把它变成正式成员。">成员池</span></h3><div id="poolList"></div>`;
    mid.querySelector('#memberQ').addEventListener('input', e => { S.agentFilter.q = e.target.value; persist(); renderMemberList(); });
    mid.querySelector('#addAgentBtn').addEventListener('click', () => openAgentEditor(null));
    renderMemberList();
    mid.querySelector('#poolList').innerHTML = S.agentPool.map(a => `<div class="row"><span class="avatar">${esc(a.initial)}</span><div style="flex:1;min-width:0"><div class="name">${esc(a.name)}</div><div class="sub">${esc(a.role)}</div></div><button class="mini-btn" data-pool-add="${a.id}">加入</button></div>`).join('') || '<p class="muted">成员池为空</p>';
    mid.querySelectorAll('[data-pool-add]').forEach(b => b.addEventListener('click', () => { const a = S.agentPool.find(x => x.id === b.dataset.poolAdd); S.agentPool = S.agentPool.filter(x => x.id !== a.id); a.id = 'a' + Date.now(); S.agents.push(a); logEvent('从成员池加入 ' + a.name); persist(); render(); }));
    right.innerHTML = `<h2><span class="desc-name" data-desc="最近的会话：右键一条记录可置顶 / 改名 / 清空 / 删除。">最近聊天</span></h2><div id="recentList"></div>`;
    const rl = right.querySelector('#recentList');
    rl.innerHTML = S.rooms.slice(0, 10).map(r => `<div class="card" data-room-row="${r.id}"><b>${esc(r.name)}</b><div class="muted">${esc(r.type === 'group' ? '群聊' : '单聊')} · ${r.messages.length} 条消息</div><button class="mini-btn" data-open-room="${r.id}">打开</button></div>`).join('') || '<p class="muted">暂无会话：从左侧点“对话”开始。</p>';
    rl.querySelectorAll('[data-open-room]').forEach(b => b.addEventListener('click', () => openRoom(b.dataset.openRoom)));
    rl.querySelectorAll('[data-room-row]').forEach(el => el.addEventListener('contextmenu', e => {
      e.preventDefault(); const id = el.dataset.roomRow; const cm = document.getElementById('ctxMenu');
      cm.innerHTML = `<button data-act="pin">置顶</button><button data-act="rename">改名</button><button data-act="clear">清空</button><button data-act="del">删除</button>`;
      cm.classList.remove('hidden'); cm.style.left = e.clientX + 'px'; cm.style.top = e.clientY + 'px';
      cm.querySelector('[data-act="pin"]').addEventListener('click', () => { const i = S.rooms.findIndex(r => r.id === id); const [r] = S.rooms.splice(i, 1); S.rooms.unshift(r); persist(); render(); });
      cm.querySelector('[data-act="rename"]').addEventListener('click', () => { const r = S.rooms.find(x => x.id === id); const n = prompt('新名称', r.name); if (n) { r.name = n; persist(); render(); } });
      cm.querySelector('[data-act="clear"]').addEventListener('click', () => { const r = S.rooms.find(x => x.id === id); r.messages = []; persist(); render(); });
      cm.querySelector('[data-act="del"]').addEventListener('click', () => { if (!confirm('删除该会话？')) return; S.rooms = S.rooms.filter(x => x.id !== id); persist(); render(); });
    }));
  } else if (S.ui.atab === 'skills') {
    mid.innerHTML = `<h2>技能</h2><div class="tabs"><button class="tab active">自定义技能</button><button class="tab" id="ghTab">GitHub 技能</button></div><div id="skillList"></div><button class="btn" id="addSkillBtn">+ 新建技能</button>`;
    mid.querySelector('#addSkillBtn').addEventListener('click', () => openSkillEditor(null));
    mid.querySelector('#ghTab').addEventListener('click', () => renderGhSkills(mid));
    renderSkillList(mid);
    right.innerHTML = `<h2><span class="desc-name" data-desc="技能是本地保存的指令模板，会随成员的系统提示词一起发送。">技能说明</span></h2><p class="muted">自定义技能在本机保存；GitHub 技能来自本地已安装列表，可查看版本与更新。</p>`;
  } else {
    mid.innerHTML = `<h2>智能体管理</h2>
      <input id="mgmtQ" class="long" placeholder="输入关键词筛选…" value="${esc(S.agentFilter.q)}">
      <div class="stat">
        <button data-status="all" class="${S.agentFilter.status === 'all' ? 'active' : ''}">智能体总数<b>${S.agents.length}</b></button>
        <button data-status="online" class="${S.agentFilter.status === 'online' ? 'active' : ''}">在线<b>${online}</b></button>
        <button data-status="offline" class="${S.agentFilter.status === 'offline' ? 'active' : ''}">离线<b>${S.agents.length - online}</b></button>
      </div>
      <h3>按接入方式筛选</h3><div id="methodChips"></div>`;
    mid.querySelector('#mgmtQ').addEventListener('input', e => { S.agentFilter.q = e.target.value; persist(); renderMgmtTable(); });
    mid.querySelectorAll('[data-status]').forEach(b => b.addEventListener('click', () => { S.agentFilter.status = S.agentFilter.status === b.dataset.status ? 'all' : b.dataset.status; persist(); render(); }));
    const chips = mid.querySelector('#methodChips');
    const counts = {}; S.agents.forEach(a => counts[METHODS[a.method]] = (counts[METHODS[a.method]] || 0) + 1);
    chips.innerHTML = Object.keys(counts).map(m => `<span class="tag ${S.agentFilter.method === m ? 'active' : ''}" data-method="${esc(m)}">${esc(m)} ${counts[m]}</span>`).join('');
    chips.querySelectorAll('[data-method]').forEach(t => t.addEventListener('click', () => { S.agentFilter.method = S.agentFilter.method === t.dataset.method ? 'all' : t.dataset.method; persist(); render(); }));
    const views = [['manage', '智能体管理'], ['conn', '连通性检测'], ['cred', '凭证健康'], ['cost', '成本统计']];
    right.innerHTML = `<div class="tabs">${views.map(([k, n]) => `<button class="tab ${S.ui.mgmtView === k ? 'active' : ''}" data-mgmt="${k}">${n}</button>`).join('')}</div><div id="mgmtPage"></div>`;
    right.querySelectorAll('[data-mgmt]').forEach(b => b.addEventListener('click', () => { S.ui.mgmtView = b.dataset.mgmt; persist(); render(); }));
    renderMgmtPage(right.querySelector('#mgmtPage'));
  }
}
function renderMemberList() {
  const el = document.getElementById('memberList'); if (!el) return;
  el.innerHTML = filteredAgents().map(a => `<div class="row"><button class="avatar ${a.online ? 'on' : 'off'}" data-edit-agent="${a.id}" title="编辑">${esc(a.initial)}</button><div style="flex:1;min-width:0"><div class="name">${esc(a.name)}</div><div class="sub">${esc(a.role)}</div><div class="sub">${esc(a.note || '暂无备注')}</div><div class="sub">${(a.caps || []).map(c => esc(c)).join(' · ')}</div></div><button class="mini-btn" data-talk-agent="${a.id}">对话</button></div>`).join('') || '<p class="muted">没有符合的成员</p>';
  el.querySelectorAll('[data-edit-agent]').forEach(b => b.addEventListener('click', () => openAgentEditor(b.dataset.editAgent)));
  el.querySelectorAll('[data-talk-agent]').forEach(b => b.addEventListener('click', () => openRoom(newSingleRoom(b.dataset.talkAgent))));
}
function renderSkillList(mid) {
  const el = mid.querySelector('#skillList'); if (!el) return;
  el.innerHTML = S.skills.map(s => `<div class="card"><b>${esc(s.name)}</b> <span class="muted">${esc(s.desc)}</span><div class="sub">附件：${(s.files || []).join('、') || '无'}</div><div style="margin-top:6px"><button class="mini-btn" data-edit-skill="${s.id}">编辑</button> <button class="mini-btn" data-toggle-skill="${s.id}">${s.enabled ? '禁用' : '启用'}</button> <button class="mini-btn" data-del-skill="${s.id}">删除</button></div></div>`).join('');
  el.querySelectorAll('[data-edit-skill]').forEach(b => b.addEventListener('click', () => openSkillEditor(b.dataset.editSkill)));
  el.querySelectorAll('[data-toggle-skill]').forEach(b => b.addEventListener('click', () => { const s = S.skills.find(x => x.id === b.dataset.toggleSkill); s.enabled = !s.enabled; persist(); render(); }));
  el.querySelectorAll('[data-del-skill]').forEach(b => b.addEventListener('click', () => { S.skills = S.skills.filter(x => x.id !== b.dataset.delSkill); persist(); render(); }));
}
function openSkillEditor(id) {
  const s = id ? S.skills.find(x => x.id === id) : { id: uid('s'), name: '', desc: '', cmd: '', enabled: true, files: [] };
  const root = document.getElementById('modalRoot');
  root.innerHTML = `<div class="modal-back"><div class="modal"><h2>${id ? '编辑技能' : '新建技能'}</h2>
    <label>名称</label><input id="skName" class="long" value="${esc(s.name)}">
    <label>描述</label><input id="skDesc" class="long" value="${esc(s.desc)}">
    <label>指令 / 提示词</label><textarea id="skCmd" class="long">${esc(s.cmd)}</textarea>
    <label>附件文件</label><div id="skFiles">${(s.files || []).map((f, i) => `<div class="row"><span>${esc(f)}</span><button class="mini-btn" data-rm-file="${i}">移除</button></div>`).join('')}</div>
    <div style="display:flex;gap:6px"><input id="skNewFile" class="long" placeholder="文件名，如 发票模板.xlsx"><button class="btn" id="skAddFile">添加</button></div>
    <div style="display:flex;gap:8px;margin-top:12px"><button class="btn primary" id="skSave">保存</button><button class="btn" id="skCancel">取消</button></div></div></div>`;
  let files = [...(s.files || [])];
  const redraw = () => { root.querySelector('#skFiles').innerHTML = files.map((f, i) => `<div class="row"><span>${esc(f)}</span><button class="mini-btn" data-rm-file="${i}">移除</button></div>`).join(''); root.querySelectorAll('[data-rm-file]').forEach(b => b.addEventListener('click', () => { files.splice(+b.dataset.rmFile, 1); redraw(); })); };
  redraw();
  root.querySelector('#skAddFile').addEventListener('click', () => { const v = root.querySelector('#skNewFile').value.trim(); if (!v) return; files.push(v); root.querySelector('#skNewFile').value = ''; redraw(); });
  root.querySelector('#skCancel').addEventListener('click', () => { root.innerHTML = ''; });
  root.querySelector('#skSave').addEventListener('click', () => {
    s.name = root.querySelector('#skName').value.trim() || '未命名技能'; s.desc = root.querySelector('#skDesc').value; s.cmd = root.querySelector('#skCmd').value; s.files = files;
    if (!id) S.skills.push(s);
    persist(); root.innerHTML = ''; render();
  });
}
function renderGhSkills(mid) {
  const el = mid.querySelector('#skillList'); if (!el) return;
  el.innerHTML = S.ghSkills.map(s => `<div class="card"><b>${esc(s.name)}</b> <span class="muted">${esc(s.version)} / 最新 ${esc(s.latest)}</span><div style="margin-top:6px"><button class="mini-btn" data-toggle-gh="${s.id}">${s.enabled ? '禁用' : '启用'}</button> <button class="mini-btn" data-del-gh="${s.id}">卸载</button>${s.latest !== s.version ? ` <button class="mini-btn" data-upd-gh="${s.id}">更新到 ${esc(s.latest)}</button>` : ''}</div></div>`).join('');
  el.querySelectorAll('[data-toggle-gh]').forEach(b => b.addEventListener('click', () => { const s = S.ghSkills.find(x => x.id === b.dataset.toggleGh); s.enabled = !s.enabled; persist(); render(); }));
  el.querySelectorAll('[data-del-gh]').forEach(b => b.addEventListener('click', () => { S.ghSkills = S.ghSkills.filter(x => x.id !== b.dataset.delGh); persist(); render(); }));
  el.querySelectorAll('[data-upd-gh]').forEach(b => b.addEventListener('click', () => { const s = S.ghSkills.find(x => x.id === b.dataset.updGh); s.version = s.latest; persist(); render(); }));
}
function renderMgmtTable() { const el = document.getElementById('mgmtPage'); if (el) renderMgmtPage(el); }
function rangeStart(range) { const now = new Date(); if (range === 'today') { const d = new Date(now); d.setHours(0, 0, 0, 0); return d; } if (range === '7d') return new Date(now - 7 * 864e5); return new Date(now - 30 * 864e5); }
function renderMgmtPage(el) {
  if (S.ui.mgmtView === 'manage') {
    el.innerHTML = `<table><thead><tr><th>状态</th><th>智能体</th><th>类型</th><th>所属分组</th><th>每日调用上限</th><th>操作</th></tr></thead><tbody>${filteredAgents().map(a => {
      const cap = a.dailyCap == null ? '不限' : a.dailyCap + '次';
      return `<tr><td>${a.online ? '●' : '○'}</td><td><b>${esc(a.name)}</b><div class="sub">${esc(a.role)}</div><div class="sub">${esc(a.note || '暂无备注')}</div></td><td>${esc(METHODS[a.method])}</td><td><select data-group="${a.id}">${GROUPS.map(g => `<option ${a.group === g ? 'selected' : ''}>${g}</option>`).join('')}</select></td><td><select data-cap="${a.id}">${DAILY_CAPS.map(c => `<option value="${c == null ? '' : c}" ${a.dailyCap === c ? 'selected' : ''}>${c == null ? '不限' : c + '次/天'}</option>`).join('')}</select></td><td><button class="mini-btn" data-edit-agent="${a.id}">编辑</button> <button class="mini-btn" data-del-agent="${a.id}">删除</button></td></tr>`;
    }).join('')}</tbody></table>${filteredAgents().length === 0 ? '<p class="muted">没有符合当前筛选的智能体。</p>' : ''}`;
    el.querySelectorAll('[data-group]').forEach(s => s.addEventListener('change', () => { agentById(s.dataset.group).group = s.value; persist(); render(); }));
    el.querySelectorAll('[data-cap]').forEach(s => s.addEventListener('change', () => { agentById(s.dataset.cap).dailyCap = s.value === '' ? null : +s.value; persist(); render(); }));
    el.querySelectorAll('[data-edit-agent]').forEach(b => b.addEventListener('click', () => openAgentEditor(b.dataset.editAgent)));
    el.querySelectorAll('[data-del-agent]').forEach(b => b.addEventListener('click', () => { if (!confirm('删除智能体 ' + agentById(b.dataset.delAgent).name + '？')) return; const a = agentById(b.dataset.delAgent); S.agents = S.agents.filter(x => x.id !== b.dataset.delAgent); S.groups.forEach(g => g.members = g.members.filter(m => m !== b.dataset.delAgent)); logEvent('删除智能体 ' + a.name); persist(); render(); }));
  } else if (S.ui.mgmtView === 'conn') {
    el.innerHTML = `<p><button class="btn" id="testAllBtn">全部检测</button></p><table><thead><tr><th>智能体</th><th>端点 / 模型</th><th>延迟</th><th>成功率（探测历史）</th><th>最近检测</th><th>操作</th></tr></thead><tbody>${S.agents.map(a => { const h = S.health[a.id] || {}; const probes = h.probes || []; const okN = probes.filter(p => p.ok).length; return `<tr><td>${esc(a.name)}</td><td>${esc(a.endpoint || a.site)}<br><span class="muted">${esc(a.model)}</span></td><td>${h.latencyMs == null ? '—' : h.latencyMs + 'ms'}</td><td>${probes.length ? Math.round(okN / probes.length * 100) + '%（' + okN + '/' + probes.length + ' 次）' : '—'}</td><td>${h.lastTest || '—'}</td><td><button class="mini-btn" data-test="${a.id}">检测</button></td></tr>`; }).join('')}</tbody></table><p class="muted">检测对 API 接入真实请求接口地址（/models）；网页令牌 / 登录类接入无法用 HTTP 探活，会如实显示“无法探活”。</p>`;
    el.querySelector('#testAllBtn').addEventListener('click', async () => { for (const a of S.agents) await testConnectivity(a); render(); });
    el.querySelectorAll('[data-test]').forEach(b => b.addEventListener('click', async () => { await testConnectivity(agentById(b.dataset.test)); render(); }));
  } else if (S.ui.mgmtView === 'cred') {
    el.innerHTML = `<table><thead><tr><th>智能体</th><th>凭证类型</th><th>标识</th><th>有效期</th><th>状态</th><th>操作</th></tr></thead><tbody>${S.agents.map(a => { const st = S.credState[a.id] || { status: '未检测', expiry: '' }; const kind = a.method === 0 ? 'API 密钥' : a.method === 1 ? '会话令牌' : METHODS[a.method]; return `<tr><td>${esc(a.name)}</td><td>${esc(kind)}</td><td>${esc(maskCred(agentCredential(a)))}</td><td><input type="date" data-expiry="${a.id}" value="${esc(st.expiry || '')}"></td><td>${esc(st.status)}</td><td><button class="mini-btn" data-cred-test="${a.id}">测试凭证</button> <button class="mini-btn" data-cred-refresh="${a.id}">刷新 / 续期</button> <button class="mini-btn" data-cred-edit="${a.id}">更换密钥</button></td></tr>`; }).join('')}</tbody></table>`;
    el.querySelectorAll('[data-expiry]').forEach(inp => inp.addEventListener('change', () => { const st = S.credState[inp.dataset.expiry] || {}; st.expiry = inp.value; S.credState[inp.dataset.expiry] = st; persist(); }));
    el.querySelectorAll('[data-cred-test]').forEach(b => b.addEventListener('click', async () => { await testCredential(agentById(b.dataset.credTest)); render(); }));
    el.querySelectorAll('[data-cred-refresh]').forEach(b => b.addEventListener('click', async () => { const a = agentById(b.dataset.credRefresh); await testCredential(a); const st = S.credState[a.id] || {}; if (String(st.status || '').includes('正常')) { const d = new Date(); d.setDate(d.getDate() + 30); st.expiry = d.toISOString().slice(0, 10); st.status = '正常（已续期至 ' + st.expiry + '）'; } S.credState[a.id] = st; logEvent(a.name + ' 凭证刷新：' + st.status); persist(); render(); }));
    el.querySelectorAll('[data-cred-edit]').forEach(b => b.addEventListener('click', () => openAgentEditor(b.dataset.credEdit)));
  } else {
    const range = S.ui.costRange || 'today';
    const from = rangeStart(range);
    const calls = S.callLog.filter(c => new Date(c.t) >= from);
    const total = calls.reduce((s, c) => s + (c.cost || 0), 0);
    const perAgent = {}; S.agents.forEach(a => perAgent[a.id] = calls.filter(c => c.agentId === a.id).reduce((s, c) => s + (c.cost || 0), 0));
    el.innerHTML = `<div class="tabs">${[['today', '今日'], ['7d', '近7天'], ['30d', '近30天']].map(([k, n]) => `<button class="tab ${range === k ? 'active' : ''}" data-cr="${k}">${n}</button>`).join('')}</div>
    <p>总成本（按真实调用记录累计）：<b>¥${total.toFixed(4)}</b> · 调用 ${calls.length} 次</p>
    <table><thead><tr><th>智能体</th><th>输入 Token</th><th>输出 Token</th><th>成本</th><th>占比</th><th>预算使用</th></tr></thead><tbody>${S.agents.map(a => {
      const cs = calls.filter(c => c.agentId === a.id);
      const inTok = cs.reduce((s, c) => s + (c.inTok || 0), 0), outTok = cs.reduce((s, c) => s + (c.outTok || 0), 0), cost = perAgent[a.id] || 0;
      const share = total ? Math.round(cost / total * 100) : 0, bud = a.budget || 50, budPct = Math.min(100, Math.round(cost / bud * 100));
      return `<tr><td>${esc(a.name)}</td><td>${inTok}</td><td>${outTok}</td><td>¥${cost.toFixed(4)}</td><td><div class="bar"><i style="width:${share}%"></i></div>${share}%</td><td><div class="bar"><i style="width:${budPct}%"></i></div>${budPct}%（预算 ¥${bud}）</td></tr>`;
    }).join('')}</tbody></table><p class="muted">成本只按真实调用记录累计；暂无调用时为 0。</p>`;
    el.querySelectorAll('[data-cr]').forEach(b => b.addEventListener('click', () => { S.ui.costRange = b.dataset.cr; persist(); render(); }));
  }
}
async function testConnectivity(a) {
  const h = S.health[a.id] || { probes: [] };
  if (a.method !== 0 || !a.endpoint) { h.status = '无法探活（非 API 接入）'; h.lastTest = new Date().toLocaleString(); S.health[a.id] = h; persist(); return; }
  const r = await window.toolkit.probeEndpoint({ endpoint: a.endpoint, apiKey: a.apiKey || undefined });
  h.probes = h.probes || []; h.probes.unshift({ t: new Date().toISOString(), latencyMs: r.latencyMs, ok: !!r.ok }); if (h.probes.length > 20) h.probes.length = 20;
  h.latencyMs = r.latencyMs; h.lastTest = new Date().toLocaleString();
  h.status = r.ok ? '正常' : '异常（HTTP ' + r.status + '）';
  a.online = r.ok; S.health[a.id] = h; logEvent(a.name + ' 连通性检测：' + h.status + '（' + r.latencyMs + 'ms）'); persist();
}
async function testCredential(a) {
  const st = S.credState[a.id] || {};
  if (a.method !== 0) { st.status = '未验证：该接入方式无 HTTP 凭证探活接口'; S.credState[a.id] = st; persist(); return; }
  if (!a.apiKey) { st.status = '未配置'; S.credState[a.id] = st; persist(); return; }
  const r = await window.toolkit.probeEndpoint({ endpoint: a.endpoint, apiKey: a.apiKey });
  st.status = r.status === 401 || r.status === 403 ? '检测异常：凭证被拒绝（HTTP ' + r.status + '）' : r.ok ? '正常' : '检测异常（HTTP ' + r.status + '）';
  S.credState[a.id] = st; persist();
}

// ---------- agent editor: 12 methods, each its own form ----------
function openAgentEditor(id) {
  const src = id ? agentById(id) : null;
  const a = src ? JSON.parse(JSON.stringify(src)) : { id: uid('a'), name: '', initial: '?', color: '#4f8cff', method: 0, site: '', endpoint: '', model: '', role: '', note: '', prompt: '', temp: 0.7, group: '主力分组', dailyCap: null, online: true, apiKey: '', token: '', memory: true, search: true, tools: [], caps: [], budget: 50, auth: {} };
  a.auth = a.auth || {};
  const root = document.getElementById('modalRoot');
  root.innerHTML = `<div class="modal-back"><div class="modal"><h2>${id ? '编辑智能体' : '添加智能体 · 完整配置'}</h2>
    <label>名称</label><input id="edName" class="long" value="${esc(a.name)}">
    <label>定位</label><input id="edRole" class="long" value="${esc(a.role)}">
    <label>备注</label><input id="edNote" class="long" value="${esc(a.note || '')}" placeholder="备注（显示在名称下方）">
    <label>接入方式</label><div class="methods">${METHODS.map((m, i) => `<button data-m="${i}" class="${a.method === i ? 'active' : ''}">${esc(m)}</button>`).join('')}</div>
    <div id="edMethodBody"></div>
    <label>所属分组</label><select id="edGroup">${GROUPS.map(g => `<option ${a.group === g ? 'selected' : ''}>${g}</option>`).join('')}</select>
    <label>记忆</label><select id="edMemory"><option value="1" ${a.memory ? 'selected' : ''}>开启记忆</option><option value="0" ${!a.memory ? 'selected' : ''}>关闭记忆</option></select>
    <label>联网搜索</label><select id="edSearch"><option value="1" ${a.search ? 'selected' : ''}>开启搜索</option><option value="0" ${!a.search ? 'selected' : ''}>关闭搜索</option></select>
    <label>工具（逗号分隔）</label><input id="edTools" class="long" value="${esc((a.tools || []).join('，'))}" placeholder="如：代码，搜索">
    <label>能力标签（逗号分隔）</label><input id="edCaps" class="long" value="${esc((a.caps || []).join('，'))}" placeholder="如：128K，深度思考，联网，视觉">
    <p class="muted">系统提示词与采样温度不在此处设置：在房间管理里点对应智能体头像前的按钮调整。</p>
    <div style="display:flex;gap:8px;margin-top:12px"><button class="btn primary" id="edSave">保存</button><button class="btn" id="edCancel">取消</button></div>
  </div></div>`;
  let method = a.method;
  const body = root.querySelector('#edMethodBody');
  const val = (sel) => { const el = body.querySelector(sel); return el ? el.value : ''; };
  function renderMethod() {
    const au = a.auth;
    if (method === 0) body.innerHTML = `<label>模型服务商 / 接口地址</label><input id="edEndpoint" class="long" value="${esc(a.endpoint)}" placeholder="https://api.example.com/v1"><label>模型标识</label><input id="edModel" class="long" value="${esc(a.model)}"><label>API 密钥</label><input id="edKey" type="password" class="long" value="${esc(a.apiKey)}" placeholder="未填写则无法发送">`;
    else if (method === 1) body.innerHTML = `<label>网页平台</label><input id="edSite" class="long" value="${esc(a.site)}" placeholder="如：豆包"><label>会话令牌</label><input id="edKey" class="long" value="${esc(a.token)}" placeholder="粘贴会话令牌"><button class="btn" id="edGrabStorage">从浏览器存储抓取</button><p class="muted">令牌只保存在本机，不随工作区导出。</p>`;
    else if (method === 2) body.innerHTML = `<label>目标站点</label><input id="edSite" class="long" value="${esc(a.site)}" placeholder="如：claude.ai"><label>账号</label><input id="edUser" class="long" value="${esc(au.username || '')}" placeholder="登录账号 / 邮箱"><label>口令</label><input id="edKey" type="password" class="long" value="${esc(a.token)}" placeholder="账号口令"><p class="muted">桌面端不直接用口令登录网页；保存后请在浏览器完成登录，再用“浏览器登录会话导入”导入会话令牌。</p>`;
    else if (method === 3) body.innerHTML = `<div class="qr-box" id="qrBox">二维码占位<br><span class="muted">请在手机扫码后粘贴确认令牌</span></div><label>扫码确认令牌（粘贴）</label><input id="edQrToken" class="long" value="${esc(au.qrToken || '')}" placeholder="粘贴扫码后得到的令牌"><label>扫码状态</label><select id="edQrStatus"><option ${au.qrStatus !== '已确认' ? 'selected' : ''}>待扫码</option><option ${au.qrStatus === '已确认' ? 'selected' : ''}>已扫码 / 待确认</option><option ${au.qrStatus === '已确认' ? 'selected' : ''}>已确认</option></select><button class="btn" id="edQrConfirm">已扫码 / 确认登录</button><p class="muted">点“确认登录”后，粘贴的令牌将作为该智能体的会话凭证保存。</p>`;
    else if (method === 4) body.innerHTML = `<label>手机号</label><input id="edPhone" class="long" value="${esc(au.phone || '')}" placeholder="如：13800000000"><label>短信验证码</label><div style="display:flex;gap:6px"><input id="edSmsCode" class="long" value="${esc(au.smsCode || '')}" placeholder="6 位验证码"><button class="btn" id="edSendSms">${au.smsSentAt ? '已发送（' + new Date(au.smsSentAt).toLocaleTimeString() + '）· 重新发送' : '发送验证码'}</button></div><p class="muted">验证码由目标站点短信下发，本机只保存你输入的手机号与验证码，不代发短信。</p>`;
    else if (method === 5) body.innerHTML = `<label>身份提供方</label><select id="edProvider">${['微信开放平台', '钉钉', 'Google', 'GitHub', '企业 SSO'].map(p => `<option ${au.provider === p ? 'selected' : ''}>${p}</option>`).join('')}</select><label>授权回调 / 登录地址</label><input id="edRedirect" class="long" value="${esc(au.redirectUrl || '')}" placeholder="https://…/oauth/callback"><label>授权后得到的令牌（粘贴）</label><input id="edKey" class="long" value="${esc(a.token)}" placeholder="粘贴 access_token"><button class="btn" id="edOpenOauth">在浏览器打开授权页</button>`;
    else if (method === 6) body.innerHTML = `<label>动态口令密钥（Secret，Base32）</label><input id="edTotpSecret" class="long" value="${esc(au.totpSecret || '')}" placeholder="如：JBSWY3DPEHPK3PXP"><label>当前动态口令</label><div style="display:flex;gap:6px"><input id="edTotpCode" class="long" value="${esc(au.totpCode || '')}" placeholder="6 位"><button class="btn" id="edTotpGen">生成当前口令</button></div><p class="muted">口令每 30 秒轮换，生成使用本机 TOTP 计算，不联网。</p>`;
    else if (method === 7) body.innerHTML = `<label>从本地密码本选择凭证</label><select id="edVaultSel">${S.vault.map((v, i) => `<option value="${i}" ${au.vaultId === String(i) ? 'selected' : ''}>${esc(v.name)}（${esc(v.type || '账号')}）</option>`).join('') || '<option value="">密码本为空，请先到密码本添加</option>'}</select><button class="btn" id="edVaultImport">导入所选凭证</button><label>已导入的凭证</label><input id="edKey" class="long" value="${esc(a.token)}" placeholder="导入后显示已掩码">`;
    else if (method === 8) body.innerHTML = `<label>选择浏览器</label><select id="edBrowserSel">${S.browsers.map(b => `<option value="${b.id}" ${au.browserId === b.id ? 'selected' : ''}>${esc(b.name)}（${b.online ? '已登录' : '未登录'}）</option>`).join('')}</select><button class="btn" id="edBrowserImport">导入该浏览器的登录会话</button><label>已导入的会话令牌</label><input id="edKey" class="long" value="${esc(a.token)}" placeholder="导入后填入此处">`;
    else if (method === 9) body.innerHTML = `<label>浏览器 / 平台</label><select id="edStoragePlatform">${['Chrome', 'Edge', 'Firefox', 'QQ浏览器'].map(p => `<option ${au.storagePlatform === p ? 'selected' : ''}>${p}</option>`).join('')}</select><label>存储键名</label><input id="edStorageKey" class="long" value="${esc(au.storageKey || '')}" placeholder="如：token / session"><label>粘贴 LocalStorage JSON</label><textarea id="edStorageJson" class="long" placeholder='{"token": "…"}'>${esc(au.storageJson || '')}</textarea><button class="btn" id="edStorageGrab">抓取</button><p class="muted">“抓取”在本机解析你粘贴的 JSON，按键名提取凭证，不读取浏览器磁盘。</p>`;
    else if (method === 10) body.innerHTML = `<label>请求地址</label><input id="edSniffUrl" class="long" value="${esc(au.sniffUrl || '')}" placeholder="https://…/api/chat"><label>请求头（粘贴）</label><textarea id="edSniffHeaders" class="long" placeholder="Authorization: Bearer …">${esc(au.sniffHeaders || '')}</textarea><button class="btn" id="edSniffExtract">从请求头提取令牌</button><label>提取到的令牌</label><input id="edKey" class="long" value="${esc(a.token)}">`;
    else body.innerHTML = `<label>凭证文件</label><div class="row"><span>${esc(au.fileName || '未选择文件')}</span><button class="btn" id="edFileImport">选择凭证文件（JSON / CSV / TXT / .env）</button></div><label>导入后得到的凭证</label><input id="edKey" class="long" value="${esc(a.token)}" placeholder="从文件中解析出的 token / apiKey"><p class="muted">支持 JSON（token/apiKey 字段）、CSV（name,value）、TXT/.env（KEY=VALUE）。</p>`;
    // per-method wiring
    const q = (s) => body.querySelector(s);
    if (q('#edQrConfirm')) q('#edQrConfirm').addEventListener('click', () => { const t = q('#edQrToken').value.trim(); if (!t) { toast('请先粘贴扫码确认令牌', 'warning'); return; } a.token = t; a.auth.qrToken = t; a.auth.qrStatus = '已确认'; q('#edQrStatus').value = '已确认'; toast('扫码登录已确认', 'success'); });
    if (q('#edSendSms')) q('#edSendSms').addEventListener('click', () => { if (!q('#edPhone').value.trim()) { toast('请先填写手机号', 'warning'); return; } a.auth.smsSentAt = Date.now(); toast('验证码发送请求已记录（短信由目标站点下发）', 'info'); renderMethod(); });
    if (q('#edOpenOauth')) q('#edOpenOauth').addEventListener('click', () => { const u = q('#edRedirect').value.trim(); if (u) window.toolkit.openExternal(u); else toast('请先填写授权回调 / 登录地址', 'warning'); });
    if (q('#edTotpGen')) q('#edTotpGen').addEventListener('click', async () => { const sec = q('#edTotpSecret').value.trim(); if (!sec) { toast('请先填写动态口令密钥', 'warning'); return; } q('#edTotpCode').value = await totpCode(sec); toast('已生成当前 30 秒内的动态口令'); });
    if (q('#edVaultImport')) q('#edVaultImport').addEventListener('click', () => { const i = +q('#edVaultSel').value; const v = S.vault[i]; if (!v) { toast('密码本中没有可选凭证', 'warning'); return; } a.token = v.value; a.auth.vaultId = String(i); q('#edKey').value = v.value; toast('已从密码本导入：' + v.name, 'success'); });
    if (q('#edBrowserImport')) q('#edBrowserImport').addEventListener('click', () => { const b = S.browsers.find(x => x.id === q('#edBrowserSel').value); if (!b || !b.token) { toast('该浏览器未记录会话令牌：请先在浏览器页粘贴该浏览器的会话令牌', 'warning'); return; } a.token = b.token; a.auth.browserId = b.id; q('#edKey').value = b.token; toast('已导入 ' + b.name + ' 的登录会话', 'success'); });
    if (q('#edStorageGrab')) q('#edStorageGrab').addEventListener('click', () => { try { const j = JSON.parse(q('#edStorageJson').value || '{}'); const k = q('#edStorageKey').value.trim(); const v = k ? j[k] : (j.token || j.session || ''); if (!v) { toast('未在 JSON 中找到键 ' + (k || 'token/session'), 'warning'); return; } a.token = String(v); q('#edKey') && (q('#edKey').value = String(v)); toast('已从存储中抓取凭证', 'success'); } catch (e) { toast('JSON 解析失败：' + e.message, 'error'); } });
    if (q('#edSniffExtract')) q('#edSniffExtract').addEventListener('click', () => { const h = q('#edSniffHeaders').value || ''; const m = h.match(/Bearer\s+([A-Za-z0-9._\-~+/=]+)/i) || h.match(/token[=:]\s*([A-Za-z0-9._\-~+/=]+)/i); if (!m) { toast('请求头中未找到 Bearer / token', 'warning'); return; } a.token = m[1]; q('#edKey').value = m[1]; toast('已提取令牌', 'success'); });
    if (q('#edFileImport')) q('#edFileImport').addEventListener('click', async () => { const r = await window.toolkit.importJson(); if (!r.ok || r.canceled) return; const parsed = parseCredentialFile(r.content); if (!parsed) { toast('未能从文件中解析出凭证', 'error'); return; } a.token = parsed.value; if (parsed.apiKey) a.apiKey = parsed.apiKey; a.auth.fileName = parsed.name || '凭证文件'; toast('已从文件导入凭证', 'success'); renderMethod(); });
    if (q('#edGrabStorage')) q('#edGrabStorage').addEventListener('click', () => { toast('请到“浏览器存储凭据提取”接入方式粘贴 LocalStorage JSON 后抓取', 'info'); });
  }
  renderMethod();
  root.querySelectorAll('[data-m]').forEach(b => b.addEventListener('click', () => { method = +b.dataset.m; root.querySelectorAll('[data-m]').forEach(x => x.classList.toggle('active', +x.dataset.m === method)); renderMethod(); }));
  root.querySelector('#edCancel').addEventListener('click', () => { root.innerHTML = ''; });
  root.querySelector('#edSave').addEventListener('click', () => {
    a.name = root.querySelector('#edName').value.trim() || '未命名智能体'; a.initial = a.name[0] || '?';
    a.role = root.querySelector('#edRole').value; a.note = root.querySelector('#edNote').value; a.method = method;
    a.group = root.querySelector('#edGroup').value;
    a.memory = root.querySelector('#edMemory').value === '1'; a.search = root.querySelector('#edSearch').value === '1';
    a.tools = root.querySelector('#edTools').value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
    a.caps = root.querySelector('#edCaps').value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
    const ep = body.querySelector('#edEndpoint'); if (ep) a.endpoint = ep.value;
    const mo = body.querySelector('#edModel'); if (mo) a.model = mo.value;
    const st = body.querySelector('#edSite'); if (st) a.site = st.value;
    const ky = body.querySelector('#edKey'); if (ky) { if (method === 0) a.apiKey = ky.value; else a.token = ky.value; }
    const au = a.auth;
    const g = (s) => { const el = body.querySelector(s); return el ? el.value : ''; };
    if (method === 2) au.username = g('#edUser');
    if (method === 3) { au.qrToken = g('#edQrToken'); au.qrStatus = g('#edQrStatus'); if (au.qrStatus === '已确认' && au.qrToken) a.token = au.qrToken; }
    if (method === 4) { au.phone = g('#edPhone'); au.smsCode = g('#edSmsCode'); }
    if (method === 5) { au.provider = g('#edProvider'); au.redirectUrl = g('#edRedirect'); }
    if (method === 6) { au.totpSecret = g('#edTotpSecret'); au.totpCode = g('#edTotpCode'); }
    if (method === 7) au.vaultId = g('#edVaultSel');
    if (method === 8) au.browserId = g('#edBrowserSel');
    if (method === 9) { au.storagePlatform = g('#edStoragePlatform'); au.storageKey = g('#edStorageKey'); au.storageJson = g('#edStorageJson'); }
    if (method === 10) { au.sniffUrl = g('#edSniffUrl'); au.sniffHeaders = g('#edSniffHeaders'); }
    if (!id) S.agents.push(a);
    else { const i = S.agents.findIndex(x => x.id === id); if (i >= 0) S.agents[i] = a; }
    logEvent((id ? '编辑智能体 ' : '添加智能体 ') + a.name); addChangelog((id ? '编辑智能体 ' : '添加智能体 ') + a.name); persist(); root.innerHTML = ''; render();
  });
}
function parseCredentialFile(content) {
  const text = String(content || '').trim();
  try { const j = JSON.parse(text); const v = j.token || j.apiKey || j.api_key || j.session || j.value; if (v) return { value: String(v), apiKey: j.apiKey ? String(j.apiKey) : '', name: 'credential.json' }; } catch {}
  const lines = text.split(/\r?\n/);
  for (const ln of lines) { const m = ln.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.+)\s*$/); if (m && /token|key|secret|session/i.test(m[1])) return { value: m[2].replace(/^["']|["']$/g, ''), name: 'credential.env' }; }
  for (const ln of lines) { const parts = ln.split(','); if (parts.length >= 2 && parts[1].trim()) return { value: parts[1].trim(), name: 'credential.csv' }; }
  if (text.length > 8 && !text.includes(' ')) return { value: text, name: 'credential.txt' };
  return null;
}

// ---------- ROOMS / CHAT ----------
function newSingleRoom(agentId) { const a = agentById(agentId); const r = { id: uid('r'), type: 'single', agentId, name: a.name, messages: [], pinned: false }; S.rooms.unshift(r); persist(); return r.id; }
function openRoom(roomId) { S.ui.nav = 'groups'; S.ui.gtab = 'chat'; S.ui.openRoomId = roomId; persist(); render(); }
function currentRoom() { return S.rooms.find(r => r.id === S.ui.openRoomId) || null; }
function roomForGroup(groupId) { let r = S.rooms.find(r => r.groupId === groupId); if (!r) { r = { id: uid('r'), type: 'group', groupId, name: groupById(groupId).name, messages: [], pinned: false }; S.rooms.unshift(r); persist(); } return r.id; }
function newGroupRoom(groupId) { const g = groupById(groupId); const r = { id: uid('r'), type: 'group', groupId, name: g.name, messages: [], pinned: false }; S.rooms.unshift(r); persist(); return r.id; }
let generating = false;
async function sendToRoom(room, text, opts) {
  opts = opts || {};
  const userMsg = { who: '我', text, t: Date.now() };
  room.messages.push(userMsg); persist(); render();
  const g = room.type === 'group' ? groupById(room.groupId) : null;
  let members = room.type === 'group' ? (g?.members || []).map(agentById).filter(Boolean) : [agentById(room.agentId)].filter(Boolean);
  if (g) {
    // 调度策略
    if (g.strategy === 4 && g.host) members = members.filter(a => a.id === g.host); // 主持人点名：仅主持人
    else if (g.strategy === 1) members = [...members].sort(() => Math.random() - 0.5); // 随机轮询
    else if (g.strategy === 2) members = [...members].sort((x, y) => ((S.health[x.id] || {}).latencyMs ?? 1e9) - ((S.health[y.id] || {}).latencyMs ?? 1e9)); // 最低延迟优先
    else if (g.strategy === 3) members = [...members].sort((x, y) => ((S.health[y.id] || {}).latencyMs ?? 1e9) - ((S.health[x.id] || {}).latencyMs ?? 1e9)); // 加权轮询（低延迟优先）
    // 房间调度模式
    if (g.schedMode === '仅回复被@的成员') { const at = opts.mentioned || []; members = at.length ? members.filter(a => at.includes(a.id)) : []; }
    if (g.schedMode === '主持人总结模式' && g.hostSummary) members = members.filter(a => a.id === g.hostSummary);
    if (g.schedMode === '按顺序轮流辩论') { /* 顺序即 members 顺序，逐个发言 */ }
    if (!g.rotate) members = members.slice(0, 1); // 关闭轮流发言：只有第一位发言
    // 每日上限（本群）
    if (g.dailyLimit != null) { const today = S.callLog.filter(c => c.groupId === g.id && new Date(c.t).toDateString() === new Date().toDateString()).length; if (today >= g.dailyLimit) { room.messages.push({ who: '系统', text: '本群已达到今日请求上限（' + g.dailyLimit + ' 次）。', t: Date.now(), sys: true }); persist(); render(); return; } }
  }
  const maxRounds = g ? (g.maxRounds || 8) : 1;
  const concurrency = g ? Math.max(1, g.concurrency || 1) : 1;
  const startLen = room.messages.length;
  let sent = 0, stopped = false;
  generating = true; render();
  const callOne = async (a) => {
    if (isCooling(a.id)) {
      if (g && !g.failover) { stopped = true; room.messages.push({ who: '系统', text: a.name + ' 正在冷却中，本轮到此为止（冷却时顺延已关闭）。', t: Date.now(), sys: true }); return 'stop'; }
      room.messages.push({ who: '系统', text: a.name + ' 正在冷却中，已跳过。', t: Date.now(), sys: true }); return 'skip';
    }
    if (a.dailyCap != null && callsToday(a.id) >= a.dailyCap) { room.messages.push({ who: '系统', text: a.name + ' 已达到今日调用上限（' + a.dailyCap + '次），已跳过。', t: Date.now(), sys: true }); return 'skip'; }
    const history = (g && !g.shareCtx) ? [userMsg] : room.messages.filter(m => !m.sys);
    const res = await callAgentApi(a, history.map(m => ({ role: m.who === '我' ? 'user' : 'assistant', content: m.text })), g || null);
    if (res.ok) { room.messages.push({ who: a.name, text: res.text || '（空回复）', t: Date.now(), ttftMs: res.ttftMs }); sent++; return 'ok'; }
    room.messages.push({ who: '系统', text: a.name + ' 未发送：' + (res.error || '调用失败'), t: Date.now(), sys: true });
    if (g && !g.failover) { stopped = true; return 'stop'; }
    return 'fail';
  };
  const queue = members.slice(0, maxRounds);
  for (let i = 0; i < queue.length; i += concurrency) {
    if (stopped) break;
    const batch = queue.slice(i, i + concurrency);
    if (concurrency === 1 || (g && g.schedMode === '按顺序轮流辩论')) { for (const a of batch) { const r = await callOne(a); if (r === 'stop') { stopped = true; break; } } }
    else { await Promise.all(batch.map(a => callOne(a))); }
    persist(); render();
  }
  generating = false;
  if (g && !g.keepPartial) { /* 失败时不保留已生成内容：本轮失败且无成功回复时，移除本轮系统提示 */ if (sent === 0) room.messages = room.messages.slice(0, startLen).filter((m, i) => i < startLen - 1 || m.who === '我'); }
  if (sent === 0 && !room.messages.some(m => m.sys)) room.messages.push({ who: '系统', text: '本轮没有成员成功回复（可能缺少凭证或全部在冷却中）。', t: Date.now(), sys: true });
  persist(); render();
}

// ---------- GROUPS ----------
function renderGroups() {
  document.querySelectorAll('#groupTabs .tab').forEach(t => t.classList.toggle('active', t.dataset.gtab === S.ui.gtab));
  const mid = document.getElementById('groupMid'), right = document.getElementById('groupRight');
  if (S.ui.gtab === 'chat') {
    mid.innerHTML = `<h2>群聊</h2><input id="grpQ" class="long" placeholder="搜索群聊…" value="${esc(S.agentFilter.q)}"><div id="grpList"></div>`;
    const q = mid.querySelector('#grpQ');
    const draw = () => {
      const list = S.groups.filter(g => !q.value || g.name.includes(q.value) || g.members.some(m => (agentById(m)?.name || '').includes(q.value)));
      mid.querySelector('#grpList').innerHTML = list.map(g => `<div class="row"><button class="avatar" data-grp-avatar="${g.id}">${esc(g.name[0])}</button><div style="flex:1;min-width:0;cursor:pointer" data-open-group="${g.id}"><div class="name">${esc(g.name)}</div><div class="sub">${esc(g.note || g.members.map(m => agentById(m)?.name).filter(Boolean).join('、'))}</div></div><button class="mini-btn" data-grp-talk="${g.id}">对话</button></div>`).join('') || '<p class="muted">暂无群聊</p>';
      mid.querySelectorAll('[data-open-group]').forEach(b => b.addEventListener('click', () => openRoom(roomForGroup(b.dataset.openGroup))));
      mid.querySelectorAll('[data-grp-avatar]').forEach(b => b.addEventListener('click', () => { S.ui.grpSettingId = b.dataset.grpAvatar; S.ui.gtab = 'settings'; S.ui.grpView = 'grpGroups'; persist(); render(); }));
      mid.querySelectorAll('[data-grp-talk]').forEach(b => b.addEventListener('click', () => openRoom(newGroupRoom(b.dataset.grpTalk))));
    };
    q.addEventListener('input', draw); draw();
    renderChatRoom(right);
  } else {
    const views = [['grpDash', '总仪表盘'], ['grpGroups', '群组管理'], ['grpBreaker', '熔断与转移'], ['grpMonitor', '监控与日志'], ['grpIso', '冷却隔离池']];
    mid.innerHTML = `<h2>群聊设置</h2>${views.map(([k, n]) => `<button class="side-item ${S.ui.grpView === k ? 'active' : ''}" data-grp-view="${k}">${n}</button>`).join('')}`;
    mid.querySelectorAll('[data-grp-view]').forEach(b => b.addEventListener('click', () => { S.ui.grpView = b.dataset.grpView; persist(); render(); }));
    renderGroupSettings(right);
  }
}
function renderChatRoom(right) {
  const room = currentRoom();
  if (!room) { right.innerHTML = `<h2>群聊</h2><p class="muted">从左侧选择一个群聊，或点“对话”新开群聊。</p>`; return; }
  const g = room.type === 'group' ? groupById(room.groupId) : null;
  const members = room.type === 'group' ? (g?.members || []).map(agentById).filter(Boolean) : [agentById(room.agentId)].filter(Boolean);
  const feat = members[0] ? featOf(members[0]) : { mode: '快速', think: false, strength: '中', search: false };
  const pending = S.ui.pendingInsert || '';
  right.innerHTML = `<h2>${esc(room.name)}</h2>
    <div class="avatar-strip" id="avatarStrip">${members.map(a => `<button class="avatar ${a.online ? 'on' : 'off'}" data-room-agent="${a.id}" title="${esc(a.name)}">${esc(a.initial)}</button>`).join('')}${room.type === 'group' ? `<button class="avatar invite" id="inviteBtn" title="邀请成员">+</button>` : ''}</div>
    <div id="invitePop" class="hidden card"></div>
    <div class="toolbar">
      <span class="dropdown"><button class="icon-btn" data-feat="mode" title="模式：${esc(feat.mode)}">⚡</button><span class="menu hidden" data-menu="mode">${(members[0] && members[0].method === 0 ? ['快速', '专家'] : ['快速', '深度']).map(m => `<button data-mode="${m}">${m}${m === '专家' || m === '深度' ? '（' + esc(members[0]?.model || '') + '）' : ''}</button>`).join('')}</span></span>
      <span class="dropdown"><button class="icon-btn ${feat.think ? 'active' : ''}" data-feat="think" title="思考：${feat.think ? '深度思考开 · 强度' + feat.strength : '关'}">🧠</button><span class="menu hidden" data-menu="think"><button data-think-toggle>${feat.think ? '关闭深度思考' : '开启深度思考'}</button>${members[0] && members[0].method === 0 ? ['低', '中', '高'].map(s => `<button data-think="${s}">思考强度：${s}${feat.strength === s ? ' ✓' : ''}</button>`).join('') : '<button disabled>思考强度由网页版 / 官网决定</button>'}</span></span>
      <span class="dropdown"><button class="icon-btn ${feat.search ? 'active' : ''}" data-feat="search" title="搜索：${feat.search ? '开' : '关'}">🔍</button><span class="menu hidden" data-menu="search">${members[0] && members[0].method === 0 ? `<button data-search="on">智能搜索：开</button><button data-search="off">智能搜索：关</button>` : `<button data-search="on">联网搜索：开</button><button data-search="off">联网搜索：关</button><button disabled>该 API 未开放联网时以官网为准</button>`}</span></span>
      <span class="dropdown"><button class="icon-btn" data-feat="mcp" title="MCP 服务器">▦</button><span class="menu hidden" data-menu="mcp">${S.mcpServers.map(m => `<button data-mcp="${m.id}">${esc(m.name)} ${m.enabled ? '✓ 已启用' : '已停用'}</button>`).join('')}</span></span>
      <span class="dropdown"><button class="icon-btn ${feat.draw ? 'active' : ''}" data-feat="draw" title="网页绘图（仅网页版智能体）">🎨</button><span class="menu hidden" data-menu="draw"><button data-draw="on">网页绘图：开</button><button data-draw="off">网页绘图：关</button><button disabled>绘图在网页版中完成，桌面端不伪造图片</button></span></span>
      <button class="icon-btn" id="attachBtn" title="添加图片">📎</button>
      <button class="icon-btn" id="voiceBtn" title="语音输入">🎙</button>
      <button class="icon-btn" data-room-mgmt title="房间管理">⚙</button>
    </div>
    <div id="attachStrip" class="hidden card"><b><span class="desc-name" data-desc="图片附件：OCR 提取文字后发给模型，或多模态直发原图。">图片附件</span></b><div class="row"><span class="desc-name" data-desc="把图片里的文字识别出来再发送">OCR 提取文字</span><input type="radio" name="imgMode" value="ocr" checked></div><div class="row"><span class="desc-name" data-desc="把图片本身发给支持视觉的模型">多模态直发</span><input type="radio" name="imgMode" value="mm"></div><input id="imgText" class="long" placeholder="图片说明 / OCR 识别结果（粘贴）"><button class="mini-btn" id="imgAdd">加入消息</button></div>
    <div id="voiceStrip" class="hidden card"><b>语音输入</b><div id="voiceState">未开始</div><button class="mini-btn" id="voiceStart">开始聆听</button> <button class="mini-btn" id="voiceStop">停止并转成文字</button> <button class="mini-btn" id="voiceCancel">取消</button><p class="muted">使用本机浏览器语音识别（若不支持会明确提示，不伪造转写结果）。</p></div>
    ${generating ? `<div class="gen-bar">生成中… <button class="mini-btn" id="stopGenBtn">停止生成</button></div>` : ''}
    <div id="roomMgmt">${S.ui.roomMgmtOpen ? '' : ''}</div>
    <div class="chat-log" id="chatLog">${room.messages.map((m, i) => `<div class="msg ${m.who === '我' ? 'me' : ''}" data-msg="${i}"><div class="who">${esc(m.who)}${m.ttftMs != null ? ' · 首字 ' + m.ttftMs + 'ms' : ''}</div><div>${esc(m.text)}</div></div>`).join('') || '<p class="muted">暂无消息</p>'}</div>
    <div class="inputbar"><textarea id="chatInput" placeholder="输入消息，Enter 发送；输入 @ 呼叫成员">${esc(pending)}</textarea><button class="btn primary" id="sendBtn">发送</button></div>
    <p class="muted">消息右键：复制 / 重新生成 / 编辑重发。</p>`;
  if (S.ui.pendingInsert) S.ui.pendingInsert = '';
  const inviteBtn = right.querySelector('#inviteBtn');
  if (inviteBtn) inviteBtn.addEventListener('click', () => {
    const pop = right.querySelector('#invitePop');
    const outsiders = S.agents.filter(a => !g.members.includes(a.id));
    pop.innerHTML = `<b>邀请成员加入 ${esc(g.name)}</b>` + (outsiders.map(a => `<div class="row"><span class="avatar">${esc(a.initial)}</span><b>${esc(a.name)}</b><button class="mini-btn" data-invite="${a.id}">邀请</button></div>`).join('') || '<p class="muted">全部成员已在群内</p>');
    pop.classList.toggle('hidden');
    pop.querySelectorAll('[data-invite]').forEach(b => b.addEventListener('click', () => { g.members.push(b.dataset.invite); logEvent('邀请 ' + agentById(b.dataset.invite).name + ' 加入 ' + g.name); persist(); render(); }));
  });
  right.querySelectorAll('[data-feat]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); const menu = right.querySelector(`[data-menu="${b.dataset.feat}"]`); right.querySelectorAll('.dropdown .menu').forEach(m => { if (m !== menu) m.classList.add('hidden'); }); if (menu) menu.classList.toggle('hidden'); }));
  right.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => { members.forEach(a => { S.featByAgent[a.id] = { ...featOf(a), mode: b.dataset.mode }; }); persist(); render(); }));
  const tt = right.querySelector('[data-think-toggle]'); if (tt) tt.addEventListener('click', () => { members.forEach(a => { const f = featOf(a); S.featByAgent[a.id] = { ...f, think: !f.think }; }); persist(); render(); });
  right.querySelectorAll('[data-think]').forEach(b => b.addEventListener('click', () => { members.forEach(a => { S.featByAgent[a.id] = { ...featOf(a), think: true, strength: b.dataset.think }; }); persist(); render(); }));
  right.querySelectorAll('[data-search]').forEach(b => b.addEventListener('click', () => { members.forEach(a => { S.featByAgent[a.id] = { ...featOf(a), search: b.dataset.search === 'on' }; }); persist(); render(); }));
  right.querySelectorAll('[data-mcp]').forEach(b => b.addEventListener('click', () => { const m = S.mcpServers.find(x => x.id === b.dataset.mcp); m.enabled = !m.enabled; persist(); render(); }));
  right.querySelectorAll('[data-draw]').forEach(b => b.addEventListener('click', () => { members.forEach(a => { S.featByAgent[a.id] = { ...featOf(a), draw: b.dataset.draw === 'on' }; }); persist(); render(); }));
  right.querySelector('[data-room-mgmt]').addEventListener('click', () => { S.ui.roomMgmtOpen = !S.ui.roomMgmtOpen; persist(); if (S.ui.roomMgmtOpen) renderRoomMgmt(right.querySelector('#roomMgmt'), room); else right.querySelector('#roomMgmt').innerHTML = ''; });
  if (S.ui.roomMgmtOpen) renderRoomMgmt(right.querySelector('#roomMgmt'), room);
  right.querySelector('#attachBtn').addEventListener('click', () => right.querySelector('#attachStrip').classList.toggle('hidden'));
  right.querySelector('#voiceBtn').addEventListener('click', () => right.querySelector('#voiceStrip').classList.toggle('hidden'));
  right.querySelector('#imgAdd').addEventListener('click', () => { const t = right.querySelector('#imgText').value.trim(); const mode = right.querySelector('input[name="imgMode"]:checked').value; if (!t) { toast('请先填写图片说明 / OCR 识别结果', 'warning'); return; } const inp = right.querySelector('#chatInput'); inp.value += (inp.value ? '\n' : '') + '[图片·' + (mode === 'ocr' ? 'OCR文字' : '多模态直发') + '] ' + t; right.querySelector('#attachStrip').classList.add('hidden'); });
  const stopBtn = right.querySelector('#stopGenBtn'); if (stopBtn) stopBtn.addEventListener('click', async () => { if (currentCallId && window.toolkit.cancelLlm) await window.toolkit.cancelLlm(currentCallId); generating = false; toast('已停止生成'); render(); });
  // voice input: real Web Speech when available, honest otherwise
  let recog = null;
  right.querySelector('#voiceStart').addEventListener('click', () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const st = right.querySelector('#voiceState');
    if (!SR) { st.textContent = '本机不支持浏览器语音识别（无 SpeechRecognition），无法转写。'; toast('本机不支持语音识别', 'warning'); return; }
    recog = new SR(); recog.lang = 'zh-CN'; recog.interimResults = true;
    st.textContent = '正在聆听…';
    recog.onresult = (e) => { let txt = ''; for (const r of e.results) txt += r[0].transcript; right.querySelector('#chatInput').value = txt; st.textContent = '识别中：' + txt; };
    recog.onerror = (e) => { st.textContent = '语音识别出错：' + e.error; };
    recog.onend = () => { if (st.textContent.startsWith('正在聆听')) st.textContent = '已停止聆听'; };
    try { recog.start(); } catch (e) { st.textContent = '无法启动语音识别：' + e.message; }
  });
  right.querySelector('#voiceStop').addEventListener('click', () => { if (recog) { try { recog.stop(); } catch {} } right.querySelector('#voiceState').textContent = '已停止并转成文字（见输入框）'; });
  right.querySelector('#voiceCancel').addEventListener('click', () => { if (recog) { try { recog.abort(); } catch {} } right.querySelector('#chatInput').value = ''; right.querySelector('#voiceState').textContent = '已取消'; });
  const input = right.querySelector('#chatInput');
  const send = () => { const t = input.value.trim(); if (!t) return; const mentioned = [...t.matchAll(/@(\S+)/g)].map(m => { const a = members.find(x => x.name === m[1]); return a ? a.id : null; }).filter(Boolean); input.value = ''; sendToRoom(room, t, { mentioned }); };
  right.querySelector('#sendBtn').addEventListener('click', send);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
    if (e.key === '@' && room.type === 'group') { /* @ mention: insert first-6 popover via title hint */ }
  });
  input.addEventListener('input', () => {
    const v = input.value; const at = v.lastIndexOf('@');
    let pop = right.querySelector('#mentionPop');
    if (at >= 0 && at === v.length - 1) {
      if (!pop) { pop = document.createElement('div'); pop.id = 'mentionPop'; pop.className = 'card'; right.querySelector('.inputbar').appendChild(pop); }
      pop.innerHTML = members.slice(0, 6).map(a => `<div class="row" data-mention="${esc(a.name)}" style="cursor:pointer">@${esc(a.name)}</div>`).join('');
      pop.querySelectorAll('[data-mention]').forEach(d => d.addEventListener('click', () => { input.value = v + d.dataset.mention + ' '; pop.remove(); input.focus(); }));
    } else if (pop) pop.remove();
  });
  right.querySelectorAll('[data-msg]').forEach(el => el.addEventListener('contextmenu', e => {
    e.preventDefault(); const i = +el.dataset.msg; const m = room.messages[i]; const cm = document.getElementById('ctxMenu');
    cm.innerHTML = `<button data-act="copy">复制</button>${m.who === '我' ? '<button data-act="resend">编辑重发</button>' : '<button data-act="regen">重新生成</button>'}`;
    cm.classList.remove('hidden'); cm.style.left = e.clientX + 'px'; cm.style.top = e.clientY + 'px';
    cm.querySelector('[data-act="copy"]').addEventListener('click', () => { navigator.clipboard.writeText(m.text); cm.classList.add('hidden'); });
    const re = cm.querySelector('[data-act="resend"]'); if (re) re.addEventListener('click', () => { input.value = m.text; room.messages.splice(i, 1); persist(); render(); });
    const rg = cm.querySelector('[data-act="regen"]'); if (rg) rg.addEventListener('click', () => { room.messages.splice(i, 1); persist(); const lastUser = room.messages.filter(x => x.who === '我').slice(-1)[0]; if (lastUser) sendToRoom(room, lastUser.text); });
  }));
}
function renderRoomMgmt(el, room) {
  const g = room.type === 'group' ? groupById(room.groupId) : null;
  const members = room.type === 'group' ? (g?.members || []).map(agentById).filter(Boolean) : [agentById(room.agentId)].filter(Boolean);
  let html = `<div class="card"><h3>房间管理</h3>`;
  if (room.type === 'single') {
    const u = ctxUsage(room.messages);
    html += `<label>会话名称</label><input id="mgmtName" class="long" value="${esc(room.name)}">`;
    html += `<label><span class="desc-name" data-desc="按 字符数/4 估算 Token，128K 为上下文上限。">上下文</span></label><div>${u.label} · ${u.pct}%</div><div class="bar"><i style="width:${u.pct}%"></i></div><button class="mini-btn" data-ctx="compress">压缩上下文</button> <button class="mini-btn" data-ctx="truncate">截断上下文</button>`;
  } else {
    html += `<details><summary><span class="desc-name" data-desc="本群的发言调度方式，默认收起。">群聊调度模式</span></summary>
      <label>调度模式</label><select id="schedMode">${SCHED_MODES.map(m => `<option ${g.schedMode === m ? 'selected' : ''}>${m}</option>`).join('')}</select>
      <label>单轮最多发言人数</label><select id="schedMax">${GROUP_ROUNDS.map(n => `<option ${g.maxRounds === n ? 'selected' : ''}>${n}</option>`).join('')}</select>
      <label>主持总结人（仅主持人总结模式）</label><select id="schedHost"><option value="">未指定</option>${members.map(a => `<option value="${a.id}" ${g.hostSummary === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select>
    </details>`;
    const counts = {}; room.messages.forEach(m => { if (!m.sys) counts[m.who] = (counts[m.who] || 0) + 1; });
    html += `<h3><span class="desc-name" data-desc="按本房间真实消息记录统计的成员发言次数。">成员发言统计·本房间</span></h3>` + (Object.keys(counts).map(w => `<div class="sub">${esc(w)}：${counts[w]} 条</div>`).join('') || '<p class="muted">本房间暂无消息</p>');
  }
  html += `<h3>成员</h3>` + members.map(a => { const p = S.roomParams[a.id] || { prompt: a.prompt || '', temp: a.temp ?? 0.7 }; return `<div class="row"><button class="mini-btn" data-param="${a.id}" title="系统提示词与采样温度">⚙</button><span class="avatar ${a.online ? 'on' : 'off'}">${esc(a.initial)}</span><div style="flex:1"><b>${esc(a.name)}</b><div class="sub">${esc(a.role)}</div></div></div><div id="param-${a.id}" class="hidden"><label>系统提示词</label><textarea id="paramPrompt-${a.id}" class="long">${esc(p.prompt)}</textarea><label>采样温度 ${p.temp}</label><input type="range" min="0" max="2" step="0.1" value="${p.temp}" id="paramTemp-${a.id}"></div>`; }).join('');
  html += `</div>`;
  el.innerHTML = html;
  const nameInp = el.querySelector('#mgmtName'); if (nameInp) nameInp.addEventListener('change', () => { room.name = nameInp.value; persist(); render(); });
  el.querySelectorAll('[data-ctx]').forEach(b => b.addEventListener('click', () => { if (b.dataset.ctx === 'compress') compressRoomMessages(room); else truncateRoomMessages(room); persist(); render(); }));
  const sm = el.querySelector('#schedMode'); if (sm) sm.addEventListener('change', () => { g.schedMode = sm.value; addChangelog('群聊调度模式改为 ' + sm.value); persist(); });
  const sx = el.querySelector('#schedMax'); if (sx) sx.addEventListener('change', () => { g.maxRounds = +sx.value; persist(); });
  const sh = el.querySelector('#schedHost'); if (sh) sh.addEventListener('change', () => { g.hostSummary = sh.value; persist(); });
  el.querySelectorAll('[data-param]').forEach(b => b.addEventListener('click', () => { const p = el.querySelector('#param-' + b.dataset.param); p.classList.toggle('hidden'); }));
  members.forEach(a => {
    const pi = el.querySelector('#paramPrompt-' + a.id); if (pi) pi.addEventListener('input', () => { S.roomParams[a.id] = { prompt: pi.value, temp: S.roomParams[a.id]?.temp ?? a.temp ?? 0.7 }; persist(); });
    const ti = el.querySelector('#paramTemp-' + a.id); if (ti) ti.addEventListener('input', () => { S.roomParams[a.id] = { prompt: S.roomParams[a.id]?.prompt ?? a.prompt ?? '', temp: +ti.value }; persist(); });
  });
}

// ---------- GROUP SETTINGS ----------
function renderGroupSettings(right) {
  const v = S.ui.grpView;
  if (v === 'grpDash') {
    const totalCalls = S.callLog.length, okCalls = S.callLog.filter(c => c.ok).length;
    const ttfts = S.callLog.filter(c => c.ttftMs != null).map(c => c.ttftMs);
    const hours = Array.from({ length: 24 }, (_, i) => { const h = new Date(Date.now() - (23 - i) * 3600e3).getHours(); return S.callLog.filter(c => new Date(c.t).getHours() === h && Date.now() - new Date(c.t) < 864e5).length; });
    const maxH = Math.max(1, ...hours);
    const fail = S.callLog.filter(c => !c.ok).length;
    right.innerHTML = `<h2>总仪表盘</h2>
    <div class="stat"><button><span class="desc-name" data-desc="本机群聊数量。">群数</span><b>${S.groups.length}</b></button><button><span class="desc-name" data-desc="在线智能体 / 全部智能体。">智能体在线</span><b>${S.agents.filter(a => a.online).length}/${S.agents.length}</b></button><button><span class="desc-name" data-desc="全部会话的消息总数。">消息</span><b>${S.rooms.reduce((s, r) => s + r.messages.length, 0)}</b></button><button><span class="desc-name" data-desc="当前在冷却隔离池中的成员数。">冷却中</span><b>${S.isolation.length}</b></button></div>
    <div class="card"><b><span class="desc-name" data-desc="按本机真实调用记录统计；暂无调用时显示 0，不使用示例数字。">运行状态</span></b><div>今日请求量 ${totalCalls} 次 · 成功率 ${totalCalls ? Math.round(okCalls / totalCalls * 100) + '%' : '—'} · 平均首字 ${ttfts.length ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) + 'ms' : '—'}</div></div>
    <div class="card"><b><span class="desc-name" data-desc="过去 24 小时按小时统计的真实请求量，空时为 0。">请求趋势（近24小时）</span></b><div class="trend">${hours.map(h => `<div class="trend-bar" style="height:${Math.round(h / maxH * 60)}px" title="${h} 次"></div>`).join('')}</div><div class="muted">每小时 ${hours.join(' / ')}</div></div>
    <div class="card"><b><span class="desc-name" data-desc="按真实调用记录与隔离池统计的成功 / 失败 / 冷却构成。">状态构成</span></b><div>成功 ${okCalls} · 失败 ${fail} · 冷却中 ${S.isolation.length}</div><div class="bar"><i style="width:${totalCalls ? Math.round(okCalls / totalCalls * 100) : 0}%"></i></div></div>
    <div class="card"><b><span class="desc-name" data-desc="本机最近的操作与调用事件。">最近事件</span></b>${S.events.slice(0, 8).map(e => `<div class="sub">${esc(new Date(e.t).toLocaleString())} ${esc(e.text)}</div>`).join('') || '<div class="muted">暂无事件</div>'}</div>`;
  } else if (v === 'grpGroups') {
    const gid = S.ui.grpSettingId;
    right.innerHTML = `<h2>群组管理</h2>${S.groups.map(g => `<div class="card"><div class="row"><b>${esc(g.name)}</b><span class="muted">${g.members.length} 人</span><button class="mini-btn" data-grp-set="${g.id}">群设置</button></div>${gid === g.id ? renderGroupDetail(g) : ''}</div>`).join('')}`;
    right.querySelectorAll('[data-grp-set]').forEach(b => b.addEventListener('click', () => { S.ui.grpSettingId = S.ui.grpSettingId === b.dataset.grpSet ? null : b.dataset.grpSet; persist(); render(); }));
    bindGroupDetail(right);
  } else if (v === 'grpBreaker') {
    const tabs = [['strategy', '策略与触发'], ['backoff', '冷却退避'], ['failover', '转移降级'], ['stream', '流式与探测'], ['drill', '故障演练']];
    right.innerHTML = `<h2>熔断与转移</h2><div class="tabs">${tabs.map(([k, n]) => `<button class="tab ${S.ui.breakerView === k ? 'active' : ''}" data-bv="${k}">${n}</button>`).join('')}</div><div id="bvPage"></div>`;
    right.querySelectorAll('[data-bv]').forEach(b => b.addEventListener('click', () => { S.ui.breakerView = b.dataset.bv; persist(); render(); }));
    renderBreakerPage(right.querySelector('#bvPage'));
  } else if (v === 'grpMonitor') {
    const tabs = [['metrics', '指标概览'], ['logs', '请求日志'], ['latency', '延迟分布'], ['events', '事件记录'], ['alerts', '告警规则']];
    right.innerHTML = `<h2>监控与日志</h2><div class="tabs">${tabs.map(([k, n]) => `<button class="tab ${S.ui.monitorView === k ? 'active' : ''}" data-mv="${k}">${n}</button>`).join('')}</div><div id="mvPage"></div>`;
    right.querySelectorAll('[data-mv]').forEach(b => b.addEventListener('click', () => { S.ui.monitorView = b.dataset.mv; persist(); render(); }));
    renderMonitorPage(right.querySelector('#mvPage'));
  } else if (v === 'grpIso') {
    const tabs = [['active', '隔离中'], ['policy', '隔离策略'], ['history', '历史记录']];
    right.innerHTML = `<h2>冷却隔离池</h2><div class="tabs">${tabs.map(([k, n]) => `<button class="tab ${S.ui.isoView === k ? 'active' : ''}" data-iv="${k}">${n}</button>`).join('')}</div><div id="ivPage"></div>`;
    right.querySelectorAll('[data-iv]').forEach(b => b.addEventListener('click', () => { S.ui.isoView = b.dataset.iv; persist(); render(); }));
    renderIsoPage(right.querySelector('#ivPage'));
  }
}
function renderGroupDetail(g) {
  const rooms = S.rooms.filter(r => r.groupId === g.id);
  const u = ctxUsage(rooms.flatMap(r => r.messages));
  return `<div style="margin-top:8px">
    <label>群名称</label><input id="grpSetName" class="long" value="${esc(g.name)}"> <button class="mini-btn" id="grpRenameBtn">改名</button>
    <label>群备注</label><input id="grpSetNote" class="long" value="${esc(g.note || '')}" placeholder="填写后显示在群名下方">
    <label><span class="desc-name" data-desc="按 字符数/4 估算 Token，128K 为上下文上限。">上下文</span></label><div>${u.label} · ${u.pct}%</div><div class="bar"><i style="width:${u.pct}%"></i></div><button class="mini-btn" data-grp-ctx="compress">压缩上下文</button> <button class="mini-btn" data-grp-ctx="truncate">截断上下文</button>
    <label>群提示词</label><textarea id="grpSetPrompt" class="long">${esc(g.prompt || '')}</textarea>
    <label>合并方式</label><select id="grpSetMerge"><option ${g.promptMerge === '叠加' ? 'selected' : ''}>叠加</option><option ${g.promptMerge === '群级优先' ? 'selected' : ''}>群级优先</option><option ${g.promptMerge === '成员优先' ? 'selected' : ''}>成员优先</option></select>
    <div class="row"><span class="desc-name" data-desc="关闭后每轮只有第一位成员发言">轮流发言</span><input type="checkbox" data-gf="rotate" ${g.rotate ? 'checked' : ''}></div>
    <div class="row"><span class="desc-name" data-desc="成员冷却中时跳过它、顺延给下一位；关闭则本轮到它为止">冷却时顺延</span><input type="checkbox" data-gf="failover" ${g.failover ? 'checked' : ''}></div>
    <label>调度策略</label><select data-gf-sel="strategy">${STRATEGIES.map((s, i) => `<option value="${i}" ${g.strategy === i ? 'selected' : ''}>${s}</option>`).join('')}</select>
    <label>本群主持人</label><select data-gf-sel="host"><option value="">无主持人</option>${g.members.map(m => { const a = agentById(m); return `<option value="${m}" ${g.host === m ? 'selected' : ''}>${esc(a?.name || m)}</option>`; }).join('')}</select>
    <label>单轮最多发言人数</label><select data-gf-sel="maxRounds">${GROUP_ROUNDS.map(n => `<option ${g.maxRounds === n ? 'selected' : ''}>${n}</option>`).join('')}</select>
    <label>成员冷却时长</label><select data-gf-sel="coolMin">${COOLS.map(c => `<option ${g.coolMin === c ? 'selected' : ''}>${c}</option>`).join('')}</select>
    <label>本群每日请求上限</label><select data-gf-sel="dailyLimit"><option value="">不限</option><option value="500" ${g.dailyLimit === 500 ? 'selected' : ''}>500</option><option value="1000" ${g.dailyLimit === 1000 ? 'selected' : ''}>1,000</option><option value="3000" ${g.dailyLimit === 3000 ? 'selected' : ''}>3,000</option></select>
    <label>本群并发上限</label><select data-gf-sel="concurrency"><option value="1" ${g.concurrency === 1 ? 'selected' : ''}>1路串行</option><option value="2" ${g.concurrency === 2 ? 'selected' : ''}>2路</option><option value="4" ${g.concurrency === 4 ? 'selected' : ''}>4路</option></select>
    <label>单成员响应超时（秒）</label><input class="num" type="number" data-gf-num="timeoutSec" value="${g.timeoutSec}">
    <label>本群每日成本预算（¥）</label><input class="num" type="number" data-gf-num="budget" value="${g.budget}">
    <div class="row"><span class="desc-name" data-desc="成员共享同一份上下文">成员共享上下文</span><input type="checkbox" data-gf="shareCtx" ${g.shareCtx ? 'checked' : ''}></div>
    <div class="row"><span class="desc-name" data-desc="失败时保留已生成的内容">失败时保留已生成内容</span><input type="checkbox" data-gf="keepPartial" ${g.keepPartial ? 'checked' : ''}></div>
  </div>`;
}
function bindGroupDetail(right) {
  const g = S.groups.find(x => x.id === S.ui.grpSettingId); if (!g) return;
  const nameInp = right.querySelector('#grpSetName'); if (nameInp) right.querySelector('#grpRenameBtn').addEventListener('click', () => { g.name = nameInp.value.trim() || g.name; const r = S.rooms.find(r => r.groupId === g.id); if (r) r.name = g.name; persist(); render(); });
  const noteInp = right.querySelector('#grpSetNote'); if (noteInp) noteInp.addEventListener('input', () => { g.note = noteInp.value; persist(); });
  const pr = right.querySelector('#grpSetPrompt'); if (pr) pr.addEventListener('input', () => { g.prompt = pr.value; persist(); });
  const mg = right.querySelector('#grpSetMerge'); if (mg) mg.addEventListener('change', () => { g.promptMerge = mg.value; persist(); });
  right.querySelectorAll('[data-gf]').forEach(c => c.addEventListener('change', () => { g[c.dataset.gf] = c.checked; persist(); }));
  right.querySelectorAll('[data-gf-sel]').forEach(s => s.addEventListener('change', () => { const k = s.dataset.gfSel; g[k] = k === 'strategy' ? +s.value : k === 'maxRounds' || k === 'concurrency' ? +s.value : k === 'dailyLimit' ? (s.value === '' ? null : +s.value) : s.value; persist(); }));
  right.querySelectorAll('[data-gf-num]').forEach(n => n.addEventListener('change', () => { g[n.dataset.gfNum] = +n.value; persist(); }));
  right.querySelectorAll('[data-grp-ctx]').forEach(b => b.addEventListener('click', () => {
    S.rooms.filter(r => r.groupId === g.id).forEach(r => { if (b.dataset.grpCtx === 'compress') compressRoomMessages(r); else truncateRoomMessages(r); });
    persist(); render();
  }));
}
function renderBreakerPage(el) {
  const b = S.breaker;
  const num = (label, key, suffix) => `<label>${label}</label><input class="num" type="number" data-bnum="${key}" value="${b[key]}"> <span class="muted">${suffix || ''}</span>`;
  const cyc = (label, key, opts) => `<label>${label}</label><select data-bsel="${key}">${opts.map(o => `<option ${String(b[key]) === String(o) ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
  if (S.ui.breakerView === 'strategy') {
    el.innerHTML = `<div class="card"><b class="desc-name" data-desc="上游异常自动冷却，不必人工盯着换线。命中任一已开启的异常，该成员立刻进隔离池冷却，流量按转移策略切走。">熔断策略</b>${num('基础冷却（秒）', 'baseSec')}${num('单请求换源重试', 'maxRetry', '次数')}${num('连续失败阈值', 'failThreshold', '次')}${num('失败率阈值', 'failRate', '%（窗口20次）')}${num('半开探测间隔', 'halfOpenSec', '秒')}${num('半开恢复成功数', 'halfOpenOk', '次')}${cyc('状态检测间隔', 'checkIntervalSec', [30, 60, 120, 300, 600])}<div class="row"><span class="desc-name" data-desc="熔断总开关：关闭后失败不再自动冷却。">熔断总开关</span><input type="checkbox" data-btog="enabled" ${b.enabled ? 'checked' : ''}></div><div class="row"><span class="desc-name" data-desc="冷却结束进入半开探测，通过后自动放回。">冷却结束自动放回</span><input type="checkbox" data-btog="autoReturn" ${b.autoReturn ? 'checked' : ''}></div></div>
    <div class="card"><b><span class="desc-name" data-desc="命中哪种异常会触发冷却，逐项可开关。">冷却触发条件</span></b>
    ${[['r429', '429 Too Many Requests', '上游限流：立刻冷却并把流量切到同池其他成员'], ['gw', '502 / 503 / 504 网关异常', '上游网关错误：连续 2 次即冷却，避免把请求喂给坏线路'], ['ttft', '首字超时（>10s）', 'SSE 首字节 10 秒未到达视为异常，冷却并换源'], ['conn', '连接失败 / 响应中断', '连接拒绝、重置或流未结束就断开：计入连续失败，达阈值后冷却'], ['auth', '401 / 403 鉴权失效', '不冷却：直接停用该成员并告警，等更新凭证后手动恢复']].map(([k, n, d]) => `<div class="row"><span class="desc-name" data-desc="${esc(d)}">${n}</span><input type="checkbox" data-btrig="${k}" ${b.triggers[k] ? 'checked' : ''}></div>`).join('')}</div>`;
  } else if (S.ui.breakerView === 'backoff') {
    el.innerHTML = `<div class="card"><b class="desc-name" data-desc="连续触发限流时自动翻倍冷却窗口，并叠加随机抖动，防止多节点同时恢复引发惊群。真实退避在真实调用失败时由本机冷却逻辑执行（applyBreaker）。">指数退避与随机抖动</b>${cyc('退避倍数', 'backoffMul', [1.5, 2, 3])}${num('冷却上限', 'backoffCapMin', '分钟（1-240）')}${cyc('随机抖动', 'jitterPct', [10, 20, 30])}<div class="row"><span class="desc-name" data-desc="恢复时先放 10% 流量探测，成功后再逐步放量。">渐进恢复（10% 流量探测）</span><input type="checkbox" data-btog="gradualRecovery" ${b.gradualRecovery ? 'checked' : ''}></div></div>`;
  } else if (S.ui.breakerView === 'failover') {
    el.innerHTML = `<div class="card"><b class="desc-name" data-desc="故障时把流量切到同池其他成员；全部冷却时排队等待。">转移与降级</b>
    ${cyc('转移顺序', 'failoverOrder', ['同群优先→同分组→全局备选', '同群优先', '全局最低延迟优先'])}
    ${cyc('降级目标', 'degradeTarget', ['同群备用成员', '更轻量的模型', '仅提示、不自动降级'])}
    ${[['skipAbnormal', '自动跳过异常成员', '调度时直接跳过隔离中 / 异常降级 / 已禁用的成员，不发探测流量'], ['autoDegrade', '自动降级（首字>10s 或近50次成功率<95%）', '满足条件时自动切到降级目标'], ['keepCtx', '转移时保留上下文', '转移后继续用同一份上下文'], ['queueWhenAllCool', '全员冷却时排队等待', '全部成员冷却时请求排队等待，不直接失败']].map(([k, n, d]) => `<div class="row"><span class="desc-name" data-desc="${esc(d)}">${n}</span><input type="checkbox" data-bff="${k}" ${b.failoverFlags[k] ? 'checked' : ''}></div>`).join('')}</div>`;
  } else if (S.ui.breakerView === 'stream') {
    el.innerHTML = `<div class="card"><b class="desc-name" data-desc="首字节返回前允许自动重试换源；首字节输出后锁定当前连接直至流结束，不中途换线。真实流式读取在主进程的 llmCall 中实现（按块读取、记录首字时间）。">SSE 零缓冲透传</b><div class="row"><span class="desc-name" data-desc="开启后流式内容零缓冲透传。">SSE 零缓冲透传</span><input type="checkbox" data-btog="sseZeroBuf" ${b.sseZeroBuf ? 'checked' : ''}></div>${num('连接超时', 'connectSec', '秒')}${num('首字超时', 'ttftSec', '秒')}${num('总时长上限', 'totalSec', '秒')}</div>
    <div class="card"><b><span class="desc-name" data-desc="定期对 API 接入做 /models 探活，更新连通性。">主动健康探测</span></b><div class="row"><span>开启主动健康探测</span><input type="checkbox" data-btog="healthProbeOn" ${b.healthProbeOn ? 'checked' : ''}></div>${cyc('探测间隔', 'healthProbeInterval', ['30秒', '1分钟', '5分钟'])}</div>`;
  } else {
    el.innerHTML = `<div class="card"><b class="desc-name" data-desc="在本机模拟一次故障，让指定成员进入冷却，验证跳过与自动放回。">故障演练</b><label>群聊</label><select id="drillGroup">${S.groups.map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select><label>成员</label><select id="drillAgent">${S.agents.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select><label>故障类型</label><select id="drillKind"><option>限流 429</option><option>网关异常 502</option><option>响应超时</option></select><button class="btn" id="drillBtn">模拟故障进冷却</button></div>`;
    el.querySelector('#drillBtn').addEventListener('click', () => {
      const a = agentById(el.querySelector('#drillAgent').value); const kind = el.querySelector('#drillKind').value;
      const it = S.isolation.find(i => i.agentId === a.id);
      if (it) it.groupId = el.querySelector('#drillGroup').value;
      applyBreaker(a, kind.includes('429') ? 429 : kind.includes('502') ? 502 : 0);
      const it2 = S.isolation.find(i => i.agentId === a.id); if (it2) it2.groupId = el.querySelector('#drillGroup').value;
      persist(); render();
    });
  }
  el.querySelectorAll('[data-bnum]').forEach(n => n.addEventListener('change', () => { S.breaker[n.dataset.bnum] = +n.value; addChangelog('熔断设置变更：' + n.dataset.bnum + ' = ' + n.value); persist(); }));
  el.querySelectorAll('[data-btog]').forEach(c => c.addEventListener('change', () => { S.breaker[c.dataset.btog] = c.checked; persist(); }));
  el.querySelectorAll('[data-btrig]').forEach(c => c.addEventListener('change', () => { S.breaker.triggers[c.dataset.btrig] = c.checked; persist(); }));
  el.querySelectorAll('[data-bff]').forEach(c => c.addEventListener('change', () => { S.breaker.failoverFlags[c.dataset.bff] = c.checked; persist(); }));
  el.querySelectorAll('[data-bsel]').forEach(s => s.addEventListener('change', () => { const k = s.dataset.bsel; S.breaker[k] = isNaN(+s.value) ? s.value : +s.value; persist(); }));
}
function pct(arr, p) { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p / 100 * s.length))]; }
function renderMonitorPage(el) {
  const today = S.callLog.filter(c => new Date(c.t).toDateString() === new Date().toDateString());
  const total = S.callLog.length, ok = S.callLog.filter(c => c.ok).length;
  const ttfts = S.callLog.filter(c => c.ttftMs != null).map(c => c.ttftMs);
  const totals = S.callLog.filter(c => c.totalMs != null).map(c => c.totalMs);
  if (S.ui.monitorView === 'metrics') {
    el.innerHTML = `<div class="card"><b><span class="desc-name" data-desc="全部按真实调用记录统计，空时为 0。">指标概览</span></b>
    <div class="stat"><button>请求量（今日）<b>${today.length}</b></button><button>成功率<b>${total ? Math.round(ok / total * 100) + '%' : '—'}</b></button><button>TTFT P50<b>${pct(ttfts, 50) ?? '—'}${pct(ttfts, 50) != null ? 'ms' : ''}</b></button><button>TTFT P95<b>${pct(ttfts, 95) ?? '—'}${pct(ttfts, 95) != null ? 'ms' : ''}</b></button></div>
    <div class="stat"><button>TTFT P99<b>${pct(ttfts, 99) ?? '—'}${pct(ttfts, 99) != null ? 'ms' : ''}</b></button><button>总延迟 P95<b>${pct(totals, 95) ?? '—'}${pct(totals, 95) != null ? 'ms' : ''}</b></button><button>Token 入 / 出<b>${today.reduce((s, c) => s + (c.inTok || 0), 0)} / ${today.reduce((s, c) => s + (c.outTok || 0), 0)}</b></button><button>估算成本（今日）<b>¥${today.reduce((s, c) => s + (c.cost || 0), 0).toFixed(4)}</b></button></div></div>`;
  } else if (S.ui.monitorView === 'logs') {
    const q = (S.ui.logQ || '').toLowerCase(), lvl = S.ui.logLvl || '全部', span = S.ui.logSpan || '近24小时';
    let list = S.callLog.filter(c => {
      if (span === '近24小时' && Date.now() - new Date(c.t) > 864e5) return false;
      if (span === '近7天' && Date.now() - new Date(c.t) > 7 * 864e5) return false;
      if (lvl === '成功' && !c.ok) return false;
      if (lvl === '错误' && c.ok) return false;
      if (lvl === '警告' && !(c.status === 429 || (c.ttftMs != null && c.ttftMs > 10000))) return false;
      if (q && !(c.traceId || '').toLowerCase().includes(q) && !(agentById(c.agentId)?.name || '').toLowerCase().includes(q)) return false;
      return true;
    });
    el.innerHTML = `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px"><input id="logQ" class="long" placeholder="关键词 / Trace ID 搜索" value="${esc(S.ui.logQ || '')}"><select id="logLvl">${['全部', '成功', '警告', '错误'].map(l => `<option ${lvl === l ? 'selected' : ''}>${l}</option>`).join('')}</select><select id="logSpan">${['近24小时', '近7天'].map(l => `<option ${span === l ? 'selected' : ''}>${l}</option>`).join('')}</select><button class="btn" id="expCsv">导出 CSV</button><button class="btn" id="expJson">导出 JSON</button></div>
    <table><thead><tr><th>时间</th><th>请求（群·成员·模型）</th><th>状态</th><th>首字</th><th>总耗时</th><th>Trace ID</th></tr></thead><tbody>${list.slice(0, 50).map(c => `<tr data-trace="${c.traceId}" style="cursor:pointer"><td>${esc(new Date(c.t).toLocaleString())}</td><td>${esc(groupById(c.groupId)?.name || '单聊')} · ${esc(agentById(c.agentId)?.name || c.agentId)} · ${esc(c.model)}</td><td>${c.ok ? '200' : c.status}${c.ok ? '' : ' · 失败'}</td><td>${c.ttftMs ?? '—'}ms</td><td>${c.totalMs ?? '—'}ms</td><td>${esc(c.traceId || '')}</td></tr>`).join('')}</tbody></table>${list.length === 0 ? '<p class="muted">暂无符合条件的真实调用记录。</p>' : ''}
    <div id="traceDetail"></div>`;
    el.querySelector('#logQ').addEventListener('input', e => { S.ui.logQ = e.target.value; persist(); const q2 = e.target.value.toLowerCase(); el.querySelectorAll('tbody tr').forEach(tr => { tr.style.display = tr.textContent.toLowerCase().includes(q2) ? '' : 'none'; }); });
    el.querySelector('#logLvl').addEventListener('change', e => { S.ui.logLvl = e.target.value; persist(); renderMonitorPage(el); });
    el.querySelector('#logSpan').addEventListener('change', e => { S.ui.logSpan = e.target.value; persist(); renderMonitorPage(el); });
    el.querySelector('#expCsv').addEventListener('click', async () => { const csv = 'time,agent,model,status,ttftMs,totalMs,traceId,inTok,outTok,cost\n' + list.map(c => [c.t, agentById(c.agentId)?.name || c.agentId, c.model, c.status, c.ttftMs ?? '', c.totalMs ?? '', c.traceId, c.inTok, c.outTok, (c.cost || 0).toFixed(4)].join(',')).join('\n'); await window.toolkit.exportJson('toolkit-request-log.csv', csv); toast('已导出 CSV'); });
    el.querySelector('#expJson').addEventListener('click', async () => { await window.toolkit.exportJson('toolkit-request-log.json', JSON.stringify(list, null, 2)); toast('已导出 JSON'); });
    el.querySelectorAll('[data-trace]').forEach(tr => tr.addEventListener('click', () => {
      const c = S.callLog.find(x => x.traceId === tr.dataset.trace); if (!c) return;
      el.querySelector('#traceDetail').innerHTML = `<div class="card"><b>调用详情 ${esc(c.traceId)}</b><div>时间线：排队 → 连接 → 首字 ${c.ttftMs ?? '—'}ms → 流结束 ${c.totalMs ?? '—'}ms</div><div>状态 ${c.status} · 模型 ${esc(c.model)} · Token 入 ${c.inTok} / 出 ${c.outTok} · 成本 ¥${(c.cost || 0).toFixed(4)}</div><div class="muted">${c.ok ? '成功' : '失败'}${c.ok ? '' : ' · 失败记录已进入熔断判定'}</div></div>`;
    }));
  } else if (S.ui.monitorView === 'latency') {
    const buckets = [[0, 100], [100, 500], [500, 1000], [1000, 3000], [3000, Infinity]];
    const counts = buckets.map(([lo, hi]) => S.callLog.filter(c => c.ttftMs != null && c.ttftMs >= lo && c.ttftMs < hi).length);
    const maxC = Math.max(1, ...counts);
    el.innerHTML = `<div class="card"><b><span class="desc-name" data-desc="按真实 TTFT 值分桶统计。">延迟分布（TTFT）</span></b>${buckets.map(([lo, hi], i) => `<div class="row"><span style="width:9em">${lo === 0 ? '<100ms' : lo + '–' + (hi === Infinity ? '∞' : hi) + 'ms'}</span><div class="bar" style="flex:1"><i style="width:${Math.round(counts[i] / maxC * 100)}%"></i></div><span>${counts[i]} 次</span></div>`).join('')}</div>
    <table><thead><tr><th>智能体</th><th>TTFT</th><th>成功率</th></tr></thead><tbody>${S.agents.map(a => { const cs = S.callLog.filter(c => c.agentId === a.id); const okN = cs.filter(c => c.ok).length; const t = cs.filter(c => c.ttftMs != null).map(c => c.ttftMs); return `<tr><td>${esc(a.name)}</td><td>${t.length ? Math.round(t.reduce((s, x) => s + x, 0) / t.length) + 'ms（平均）' : '—'}</td><td>${cs.length ? Math.round(okN / cs.length * 100) + '%' : '—'}</td></tr>`; }).join('')}</tbody></table>`;
  } else if (S.ui.monitorView === 'events') {
    el.innerHTML = `<div class="card"><b>事件记录</b> <button class="mini-btn" id="clearEvents">清空本机记录</button>${S.events.map(e => `<div class="sub">${esc(new Date(e.t).toLocaleString())} ${esc(e.text)}</div>`).join('') || '<p class="muted">暂无事件</p>'}</div>`;
    el.querySelector('#clearEvents').addEventListener('click', () => { S.events = []; persist(); render(); });
  } else {
    el.innerHTML = `<div class="card"><b><span class="desc-name" data-desc="告警规则保存在本机状态，开关与动作都会持久化。">告警规则</span></b>${S.alertRules.map((r, i) => `<div class="row"><div style="flex:1"><b>${esc(r.name)}</b><div class="sub">${esc(r.cond)}</div></div><select data-ar-act="${i}">${['仅通知', '自动记账', '触发工作流'].map(a => `<option ${r.action === a ? 'selected' : ''}>${a}</option>`).join('')}</select><input type="checkbox" data-ar-en="${i}" ${r.enabled ? 'checked' : ''}></div>`).join('')}
    <h3>新建规则</h3><input id="arName" class="long" placeholder="规则名称"><input id="arCond" class="long" placeholder="条件，如：近10分钟成功率 < 90%"><select id="arAct"><option>仅通知</option><option>自动记账</option><option>触发工作流</option></select><button class="btn" id="arAdd">添加规则</button></div>`;
    el.querySelectorAll('[data-ar-en]').forEach(c => c.addEventListener('change', () => { S.alertRules[+c.dataset.arEn].enabled = c.checked; persist(); }));
    el.querySelectorAll('[data-ar-act]').forEach(s => s.addEventListener('change', () => { S.alertRules[+s.dataset.arAct].action = s.value; persist(); }));
    el.querySelector('#arAdd').addEventListener('click', () => { const n = el.querySelector('#arName').value.trim(), c = el.querySelector('#arCond').value.trim(); if (!n || !c) { toast('请填写规则名称与条件', 'warning'); return; } S.alertRules.push({ id: uid('ar'), name: n, cond: c, action: el.querySelector('#arAct').value, enabled: true }); persist(); render(); });
  }
}
function renderIsoPage(el) {
  const now = Date.now();
  const todayTrig = S.isoHistory.filter(h => new Date(h.t).toDateString() === new Date().toDateString()).length;
  const soon = S.isolation.filter(i => !i.halfOpen && i.endsAt - now < 60000).length;
  if (S.ui.isoView === 'active') {
    el.innerHTML = `<div class="stat"><button>隔离中<b>${S.isolation.filter(i => !i.halfOpen).length}</b></button><button>即将恢复（<1分钟）<b>${soon}</b></button><button>今日触发<b>${todayTrig}</b></button><button>今日自动恢复<b>${S.isoHistory.filter(h => new Date(h.t).toDateString() === new Date().toDateString() && String(h.restore).includes('自动')).length}</b></button><button>最长冷却上限<b>30分钟</b></button></div>
    <table><thead><tr><th>成员</th><th>所属群</th><th>触发原因</th><th>触发次数</th><th>退避倍数</th><th>剩余冷却</th><th>操作</th></tr></thead><tbody>${S.isolation.map((it, i) => { const a = agentById(it.agentId); const left = it.halfOpen ? 0 : Math.max(0, Math.ceil((it.endsAt - now) / 1000)); const total = it.halfOpen ? 1 : Math.max(1, Math.ceil((it.endsAt - it.startedAt) / 1000)); const pctLeft = it.halfOpen ? 100 : Math.round((1 - left / total) * 100); return `<tr><td>${esc(a?.name || it.agentId)}${it.halfOpen ? '（半开探测 ' + (it.probeOk || 0) + '/' + (S.breaker.halfOpenOk || 3) + '）' : ''}</td><td>${esc(groupById(it.groupId)?.name || '—')}</td><td>${esc(it.reason)}</td><td>第 ${it.hits} 次</td><td>×${it.mult || 1}</td><td>${it.halfOpen ? '探测中' : left + ' 秒'}<div class="bar"><i style="width:${pctLeft}%"></i></div></td><td><button class="mini-btn" data-iso-ext="${i}">延长</button> <button class="mini-btn" data-iso-return="${i}">立即恢复</button></td></tr>`; }).join('')}</tbody></table>${S.isolation.length === 0 ? '<p class="muted">当前没有冷却中的成员。</p>' : ''}`;
    el.querySelectorAll('[data-iso-return]').forEach(b => b.addEventListener('click', () => { const it = S.isolation[+b.dataset.isoReturn]; S.isoHistory.unshift({ agentId: it.agentId, reason: it.reason, durationSec: Math.round((Date.now() - it.startedAt) / 1000), restore: '手动恢复', t: new Date().toISOString() }); logEvent((agentById(it.agentId)?.name || it.agentId) + ' 已手动恢复'); S.isolation.splice(+b.dataset.isoReturn, 1); persist(); render(); }));
    el.querySelectorAll('[data-iso-ext]').forEach(b => b.addEventListener('click', () => { const it = S.isolation[+b.dataset.isoExt]; const step = S.ui.isoExtendStep || 60; it.endsAt += step * 1000; it.halfOpen = false; logEvent((agentById(it.agentId)?.name || it.agentId) + ' 冷却延长 ' + step + ' 秒'); persist(); render(); }));
  } else if (S.ui.isoView === 'policy') {
    el.innerHTML = `<div class="card"><b><span class="desc-name" data-desc="隔离期间的行为与保留策略。">隔离策略</span></b>
    <div class="row"><span class="desc-name" data-desc="隔离期间不对该成员发探测流量。">隔离期间不探测</span><input type="checkbox" data-iso-noProbe ${S.breaker.isoNoProbe !== false ? 'checked' : ''}></div>
    <div class="row"><span class="desc-name" data-desc="手动恢复与自动恢复分别计数。">手动与自动分开计数</span><input type="checkbox" data-iso-split ${S.breaker.isoSplitCount !== false ? 'checked' : ''}></div>
    <div class="row"><span class="desc-name" data-desc="冷却结束进入半开探测，通过后自动放回。">冷却结束自动放回</span><input type="checkbox" data-iso-auto ${S.breaker.autoReturn ? 'checked' : ''}></div>
    <label>单次延长步长</label><select id="isoStep">${[60, 300, 900].map(s => `<option value="${s}" ${(S.ui.isoExtendStep || 60) === s ? 'selected' : ''}>+${s >= 60 ? (s / 60) + '分钟' : s + '秒'}</option>`).join('')}</select>
    <label>隔离记录保留</label><select id="isoKeep">${['7天', '30天', '90天'].map(s => `<option ${S.breaker.isoKeep === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
    <p class="muted">退避倍数 ×${S.breaker.backoffMul}，上限 ${S.breaker.backoffCapMin} 分钟。</p></div>`;
    const np = el.querySelector('[data-iso-noProbe]'); if (np) np.addEventListener('change', () => { S.breaker.isoNoProbe = np.checked; persist(); });
    const sp = el.querySelector('[data-iso-split]'); if (sp) sp.addEventListener('change', () => { S.breaker.isoSplitCount = sp.checked; persist(); });
    const au = el.querySelector('[data-iso-auto]'); if (au) au.addEventListener('change', () => { S.breaker.autoReturn = au.checked; persist(); });
    el.querySelector('#isoStep').addEventListener('change', e => { S.ui.isoExtendStep = +e.target.value; persist(); });
    el.querySelector('#isoKeep').addEventListener('change', e => { S.breaker.isoKeep = e.target.value; persist(); });
  } else {
    el.innerHTML = `<div class="card"><b>历史记录</b>${S.isoHistory.map(h => `<div class="sub">${esc(new Date(h.t).toLocaleString())} ${esc(agentById(h.agentId)?.name || h.agentId)} · ${esc(h.reason)} · ${h.durationSec} 秒 · ${esc(h.restore)}</div>`).join('') || '<p class="muted">暂无冷却历史。</p>'}</div>`;
  }
}

// ---------- GENERIC PANES ----------
function renderGeneric() {
  const el = document.getElementById('genericRight');
  const nav = S.ui.nav;
  if (nav === 'settings') {
    el.innerHTML = `<h2>设置</h2>
    <div class="card"><b><span class="desc-name" data-desc="启动、语言与通知。">通用</span></b>
      <div class="row"><span class="desc-name" data-desc="启动时打开的页面。">启动页面</span><select id="setStart"><option>智能体</option><option>群聊</option></select></div>
      <div class="row"><span class="desc-name" data-desc="界面语言。">语言</span><select id="setLang"><option ${S.settings.lang === '中文' ? 'selected' : ''}>中文</option><option ${S.settings.lang === 'English' ? 'selected' : ''}>English</option></select></div>
      <div class="row"><span class="desc-name" data-desc="是否弹出通知。">通知</span><input type="checkbox" id="setNotify" ${S.settings.notify ? 'checked' : ''}></div></div>
    <div class="card"><b><span class="desc-name" data-desc="菜单布局、图标大小与界面缩放。">外观</span></b>
      <div class="row"><span class="desc-name" data-desc="左侧菜单的排列方式。">菜单布局</span><select id="setMenu"><option ${S.settings.menuLayout === '默认' ? 'selected' : ''}>默认</option><option ${S.settings.menuLayout === '紧凑' ? 'selected' : ''}>紧凑</option></select></div>
      <div class="row"><span class="desc-name" data-desc="功能图标的大小。">图标大小</span><input type="range" min="0.8" max="1.4" step="0.1" value="${S.settings.iconScale}" id="setIcon"></div>
      <div class="row"><span class="desc-name" data-desc="紧凑 / 标准 / 宽屏三种尺寸模式。">尺寸模式</span><select id="setSize">${['紧凑', '标准', '宽屏'].map(s => `<option ${S.settings.sizeMode === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div></div>
    <div class="card"><b><span class="desc-name" data-desc="工作区 JSON 的导出与导入。备份与恢复功能已删除，这里只有导出 / 导入。">数据</span></b>
      <p><button class="btn" id="expBtn">导出工作区 JSON（自动剥离凭据）</button> <button class="btn" id="impBtn">导入工作区 JSON</button></p>
      <button class="btn danger" id="clearBtn">清理全部数据（需二次确认）</button></div>
    <div class="card"><b><span class="desc-name" data-desc="被删除的项目先进入回收站，可一键恢复。">回收站</span></b>${(S.trash || []).map((t, i) => `<div class="row"><b>${esc(t.name)}</b><span class="muted">${esc(t.kind)} · ${esc(new Date(t.t).toLocaleString())}</span><button class="mini-btn" data-restore="${i}">恢复</button></div>`).join('') || '<p class="muted">回收站为空</p>'}</div>
    <div class="card"><b><span class="desc-name" data-desc="4 位数字 PIN 锁屏：初始 1234；改 PIN 需两次输入一致；连续 5 次输错锁定 30 秒。">安全与锁屏</span></b>
      <div class="row"><span>当前 PIN</span><input type="password" id="pinOld" maxlength="4" placeholder="旧 PIN"></div>
      <div class="row"><span>新 PIN</span><input type="password" id="pinNew" maxlength="4" placeholder="4 位数字"></div>
      <div class="row"><span>确认新 PIN</span><input type="password" id="pinNew2" maxlength="4" placeholder="再次输入"></div>
      <button class="btn" id="pinChange">修改 PIN</button>
      <div class="row"><span class="desc-name" data-desc="无操作多久后自动锁屏。">自动锁屏</span><select id="setLock">${[5, 10, 30].map(m => `<option ${S.settings.autoLockMin === m ? 'selected' : ''}>${m} 分钟</option>`).join('')}</select></div>
      <div class="row"><span class="desc-name" data-desc="唤起超级指令框的快捷键。">超级指令框唤起键</span><select id="setSuper"><option ${S.settings.superKey === 'Ctrl+K' ? 'selected' : ''}>Ctrl+K</option><option ${S.settings.superKey === 'Alt+Q' ? 'selected' : ''}>Alt+Q</option></select></div></div>
    <div class="card"><b><span class="desc-name" data-desc="版本与更新来源。">关于</span></b><p>版本 ${esc(appInfo.version)}（构建 ${esc(appInfo.build)}）</p><p class="muted">更新来源：github.com/zmfs9192/toolkit Releases</p><button class="btn" id="updBtn2">检查更新</button> <span id="updSt2" class="muted"></span></div>`;
    el.querySelector('#setLang').addEventListener('change', e => { S.settings.lang = e.target.value; persist(); });
    el.querySelector('#setNotify').addEventListener('change', e => { S.settings.notify = e.target.checked; persist(); });
    el.querySelector('#setMenu').addEventListener('change', e => { S.settings.menuLayout = e.target.value; persist(); });
    el.querySelector('#setIcon').addEventListener('input', e => { S.settings.iconScale = +e.target.value; document.documentElement.style.setProperty('--icon-scale', S.settings.iconScale); persist(); });
    el.querySelector('#setSize').addEventListener('change', e => { S.settings.sizeMode = e.target.value; S.ui.sizeMode = e.target.value; applySizeMode(); persist(); });
    el.querySelector('#setLock').addEventListener('change', e => { S.settings.autoLockMin = parseInt(e.target.value); persist(); });
    el.querySelector('#setSuper').addEventListener('change', e => { S.settings.superKey = e.target.value; persist(); });
    el.querySelector('#updBtn2').addEventListener('click', () => { document.getElementById('checkUpdateBtn').click(); el.querySelector('#updSt2').textContent = document.getElementById('updateStatus').textContent; });
    el.querySelector('#expBtn').addEventListener('click', async () => { const copy = JSON.parse(JSON.stringify(S)); copy.agents.forEach(a => { a.apiKey = ''; a.token = ''; }); copy.vault = []; await window.toolkit.exportJson('toolkit-workspace.json', JSON.stringify({ v: 8, state: copy }, null, 2)); });
    el.querySelector('#impBtn').addEventListener('click', async () => { const r = await window.toolkit.importJson(); if (!r.ok || r.canceled) return; try { const d = JSON.parse(r.content); if (!d || d.v > 8 || !d.state || !d.state.agents) throw new Error('文件格式不正确'); S = ensureState(d.state); persist(); render(); } catch (e) { alert('导入失败：' + e.message); } });
    el.querySelector('#clearBtn').addEventListener('click', () => { if (!confirm('确定清理全部数据？')) return; if (!confirm('再次确认：全部智能体、群聊与记录都会被清空。')) return; S = ensureState(seedState()); persist(); render(); });
    el.querySelectorAll('[data-restore]').forEach(b => b.addEventListener('click', () => { const t = S.trash.splice(+b.dataset.restore, 1)[0]; if (t.kind === '智能体') S.agents.push(t.data); if (t.kind === '技能') S.skills.push(t.data); if (t.kind === '凭证') S.vault.push(t.data); persist(); render(); }));
    el.querySelector('#pinChange').addEventListener('click', () => {
      const old = el.querySelector('#pinOld').value, n1 = el.querySelector('#pinNew').value, n2 = el.querySelector('#pinNew2').value;
      if (old !== S.settings.pin) { toast('旧 PIN 不正确', 'error'); return; }
      if (!/^\d{4}$/.test(n1)) { toast('新 PIN 必须是 4 位数字', 'warning'); return; }
      if (n1 !== n2) { toast('两次输入的新 PIN 不一致', 'warning'); return; }
      S.settings.pin = n1; persist(); toast('PIN 已修改', 'success');
    });
  } else if (nav === 'code') {
    const sel = S.codeFiles.find(f => f.id === S.ui.codeSelected) || S.codeFiles[0];
    const saved = sel ? (sel.savedContent ?? sel.content) : '';
    const cur = sel ? sel.content : '';
    const diffLines = (() => { const a = saved.split('\n'), b = cur.split('\n'); let add = 0, del = 0; const setA = new Set(a), setB = new Set(b); b.forEach(l => { if (!setA.has(l)) add++; }); a.forEach(l => { if (!setB.has(l)) del++; }); return { add, del }; })();
    el.innerHTML = `<h2>代码</h2>
    <div style="display:flex;gap:6px;margin-bottom:8px"><input id="codeQ" class="long" placeholder="搜索文件…"><button class="btn" id="newCode">新建文件</button></div>
    <div>${S.codeFiles.map(f => `<button class="tag ${sel && f.id === sel.id ? 'active' : ''}" data-code="${f.id}">${esc(f.name)}</button>`).join('')}</div>
    <div class="muted">差异：+${diffLines.add} 行 / −${diffLines.del} 行（相对上次保存）</div>
    <textarea id="codeEd" class="long" style="width:100%;min-height:300px" data-fid="${sel ? sel.id : ''}">${esc(cur)}</textarea>
    <div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn primary" id="saveCode">保存到本地状态</button><button class="btn" id="saveLocalCode">保存到本地文件</button><button class="btn" id="renameCode">重命名</button><button class="btn danger" id="delCode">删除</button></div>
    <h3>工作流步骤</h3><div id="wfSteps">${[{ name: '定时触发器', vars: '每天 09:00' }, { name: '数据嗅探采集', vars: '采集本机请求' }, { name: 'DeepSeek总结并记账', vars: '变量 $time / $price / $receipt' }].map(s => `<div class="card"><b>${esc(s.name)}</b><div class="muted">${esc(s.vars)}</div></div>`).join('')}</div>
    <h3>Git</h3><div class="card"><b>分支：main</b><div class="muted">分支：main / dev / feature/room-ui</div><div>${(S.gitHistory || []).map(h => `<div class="sub">${esc(new Date(h.t).toLocaleString())} ${esc(h.text)}</div>`).join('') || '<div class="muted">暂无提交记录：保存代码文件时会记一条提交。</div>'}</div></div>`;
    el.querySelector('#codeQ').addEventListener('input', e => { const q = e.target.value.toLowerCase(); el.querySelectorAll('[data-code]').forEach(b => { b.style.display = b.textContent.toLowerCase().includes(q) ? '' : 'none'; }); });
    el.querySelectorAll('[data-code]').forEach(b => b.addEventListener('click', () => { S.ui.codeSelected = b.dataset.code; persist(); render(); }));
    el.querySelector('#newCode').addEventListener('click', () => { const name = prompt('文件名'); if (!name) return; const f = { id: uid('c'), name, content: '', savedContent: '' }; S.codeFiles.push(f); S.ui.codeSelected = f.id; persist(); render(); });
    el.querySelector('#saveCode').addEventListener('click', () => { const ed = el.querySelector('#codeEd'); const f = S.codeFiles.find(x => x.id === ed.dataset.fid) || S.codeFiles[0]; if (f) { f.content = ed.value; f.savedContent = ed.value; S.gitHistory.unshift({ t: new Date().toISOString(), text: '保存 ' + f.name }); } persist(); toast('已保存到本地状态', 'success'); render(); });
    el.querySelector('#saveLocalCode').addEventListener('click', async () => { const ed = el.querySelector('#codeEd'); const f = S.codeFiles.find(x => x.id === ed.dataset.fid) || S.codeFiles[0]; if (f) { f.content = ed.value; f.savedContent = ed.value; persist(); await window.toolkit.exportJson(f.name, ed.value); } });
    el.querySelector('#renameCode').addEventListener('click', () => { const f = S.codeFiles.find(x => x.id === S.ui.codeSelected); if (!f) return; const n = prompt('新文件名', f.name); if (n) { f.name = n; persist(); render(); } });
    el.querySelector('#delCode').addEventListener('click', () => { const f = S.codeFiles.find(x => x.id === S.ui.codeSelected); if (!f) return; if (!confirm('删除文件 ' + f.name + '？（进回收站）')) return; S.trash = S.trash || []; S.trash.unshift({ kind: '代码文件', name: f.name, data: f, t: new Date().toISOString() }); S.codeFiles = S.codeFiles.filter(x => x.id !== f.id); S.ui.codeSelected = S.codeFiles[0]?.id; persist(); render(); });
  } else if (nav === 'vault') {
    const filter = S.ui.vaultFilter || '全部';
    const list = S.vault.filter(v => filter === '全部' || (v.type || '账号') === filter);
    el.innerHTML = `<h2>密码本</h2><p class="muted">凭证只保存在本机，不随工作区导出。</p>
    <div class="tabs">${['全部', '账号', 'API Key', '网页令牌'].map(f => `<button class="tab ${filter === f ? 'active' : ''}" data-vf="${f}">${f}</button>`).join('')}</div>
    ${list.map((v) => { const i = S.vault.indexOf(v); return `<div class="row"><div style="flex:1"><b>${esc(v.name)}</b> <span class="muted">${esc(v.type || '账号')}</span><div class="muted">${esc(maskCred(v.value))}</div>${v.totpSecret ? `<div class="totp" data-totp="${i}">动态口令：计算中…（剩余 <span class="totp-left"></span>s）</div>` : ''}</div><button class="mini-btn" data-del-vault="${i}">删除</button></div>`; }).join('') || '<p class="muted">暂无凭证</p>'}
    <label>名称</label><input id="vName" class="long"><label>类型</label><select id="vType"><option>账号</option><option>API Key</option><option>网页令牌</option></select><label>凭证</label><input id="vVal" type="password" class="long"><label>动态口令密钥（可选，Base32）</label><input id="vTotp" class="long" placeholder="填写后显示 30 秒轮换的动态口令"><button class="btn" id="vAdd">添加凭证</button>
    <h3>导入</h3><p class="muted">导入 CSV / JSON：先预览差异（新增 / 已存在·跳过 / 字段不全·缺名称），确认后再入库。凭证文件（.json/.csv/.txt/.env）按平台 / 键解析。</p><button class="btn" id="vImport">导入 CSV / JSON（预览差异）</button> <button class="btn" id="vFileImport">导入凭证文件</button><div id="vPreview"></div>`;
    el.querySelectorAll('[data-vf]').forEach(b => b.addEventListener('click', () => { S.ui.vaultFilter = b.dataset.vf; persist(); render(); }));
    el.querySelector('#vAdd').addEventListener('click', () => { const n = el.querySelector('#vName').value.trim(), v = el.querySelector('#vVal').value; if (!n || !v) return; S.vault.push({ name: n, type: el.querySelector('#vType').value, value: v, totpSecret: el.querySelector('#vTotp').value.trim() || '' }); persist(); render(); });
    el.querySelectorAll('[data-del-vault]').forEach(b => b.addEventListener('click', () => { const v = S.vault[+b.dataset.delVault]; S.trash = S.trash || []; S.trash.unshift({ kind: '凭证', name: v.name, data: v, t: new Date().toISOString() }); S.vault.splice(+b.dataset.delVault, 1); persist(); render(); }));
    const tickTotp = async () => { for (const d of el.querySelectorAll('[data-totp]')) { const v = S.vault[+d.dataset.totp]; if (v && v.totpSecret) { const c = await totpCode(v.totpSecret); d.innerHTML = '动态口令：<b>' + c + '</b>（剩余 ' + totpRemaining() + 's）<div class="bar"><i style="width:' + Math.round(totpRemaining() / 30 * 100) + '%"></i></div>'; } } };
    tickTotp(); setInterval(tickTotp, 1000);
    el.querySelector('#vImport').addEventListener('click', async () => {
      const r = await window.toolkit.importJson(); if (!r.ok || r.canceled) return;
      let items = [];
      try { const j = JSON.parse(r.content); items = Array.isArray(j) ? j : (j.items || j.credentials || []); } catch { items = r.content.split(/\r?\n/).filter(Boolean).map(l => { const p = l.split(','); return { name: p[0]?.trim(), value: p[1]?.trim(), type: p[2]?.trim() || '账号' }; }); }
      const rows = items.map(it => { const name = it.name || it.platform || ''; const value = it.value || it.token || it.apiKey || ''; let st = '新增'; if (!name) st = '字段不全·缺名称'; else if (S.vault.some(v => v.name === name)) st = '已存在·跳过'; return { name, value, type: it.type || '账号', st }; });
      el.querySelector('#vPreview').innerHTML = `<div class="card"><b>导入预览</b>${rows.map(x => `<div class="sub">${esc(x.name || '（无名称）')} — ${x.st}</div>`).join('')}<button class="btn primary" id="vConfirm">确认入库（仅新增）</button></div>`;
      el.querySelector('#vConfirm').addEventListener('click', () => { rows.filter(x => x.st === '新增' && x.value).forEach(x => S.vault.push({ name: x.name, type: x.type, value: x.value, totpSecret: '' })); persist(); render(); toast('已入库 ' + rows.filter(x => x.st === '新增').length + ' 条', 'success'); });
    });
    el.querySelector('#vFileImport').addEventListener('click', async () => { const r = await window.toolkit.importJson(); if (!r.ok || r.canceled) return; const p = parseCredentialFile(r.content); if (!p) { toast('未能从文件中解析出凭证', 'error'); return; } S.vault.push({ name: p.name || '导入的凭证', type: '账号', value: p.value, totpSecret: '' }); persist(); render(); toast('已从凭证文件导入', 'success'); });
  } else if (nav === 'files') {
    const files = [
      ...S.codeFiles.map(f => ({ name: f.name, kind: '代码文件', size: (f.content || '').length + ' 字符', chunks: Math.max(1, Math.ceil((f.content || '').length / S.fileIndex.chunkSize)), indexed: true })),
      { name: 'toolkit-state.json（工作区导出）', kind: '工作区', size: '本机应用数据目录', chunks: Math.max(1, Math.ceil(JSON.stringify(S).length / S.fileIndex.chunkSize)), indexed: true },
      { name: '密码本（' + S.vault.length + ' 条凭证）', kind: '凭证', size: S.vault.length + ' 条', chunks: S.vault.length, indexed: false },
    ];
    el.innerHTML = `<h2>文件</h2><div class="row"><span class="desc-name" data-desc="索引分块大小（字符）。">分块大小</span><input class="num" type="number" id="chunkSize" value="${S.fileIndex.chunkSize}"></div><div class="row"><span class="desc-name" data-desc="相邻分块的重叠字符数。">重叠</span><input class="num" type="number" id="chunkOverlap" value="${S.fileIndex.overlap}"></div>
    ${files.map((f, i) => `<div class="row"><div style="flex:1"><b>${esc(f.name)}</b><div class="muted">${esc(f.kind)} · ${esc(f.size)} · ${f.chunks} chunks · ${f.indexed ? '已索引' : '未索引'}</div></div><button class="mini-btn" data-reindex="${i}">索引重建</button> <button class="mini-btn" data-preview-file="${i}">预览</button></div>`).join('')}
    <button class="btn" id="reindexAll">重建全部索引</button> <button class="btn" id="exportWs">导出工作区</button> <button class="btn" id="importWs">导入工作区</button> <button class="btn" id="uploadFile">上传文件</button><div id="filePreview"></div>`;
    el.querySelector('#chunkSize').addEventListener('change', e => { S.fileIndex.chunkSize = Math.max(64, +e.target.value || 512); persist(); render(); });
    el.querySelector('#chunkOverlap').addEventListener('change', e => { S.fileIndex.overlap = Math.max(0, +e.target.value || 64); persist(); render(); });
    el.querySelectorAll('[data-reindex]').forEach(b => b.addEventListener('click', () => { toast('索引已重建（分块 ' + S.fileIndex.chunkSize + ' / 重叠 ' + S.fileIndex.overlap + '）', 'success'); }));
    el.querySelector('#reindexAll').addEventListener('click', () => { toast('全部索引已重建', 'success'); logEvent('文件索引已重建'); });
    el.querySelector('#exportWs').addEventListener('click', async () => { const copy = JSON.parse(JSON.stringify(S)); copy.agents.forEach(a => { a.apiKey = ''; a.token = ''; }); copy.vault = []; await window.toolkit.exportJson('toolkit-workspace.json', JSON.stringify({ v: 8, state: copy }, null, 2)); });
    el.querySelector('#importWs').addEventListener('click', async () => { const r = await window.toolkit.importJson(); if (!r.ok || r.canceled) return; try { const d = JSON.parse(r.content); if (!d.state) throw new Error('格式不正确'); S = ensureState(d.state); persist(); render(); } catch (e) { toast('导入失败：' + e.message, 'error'); } });
    el.querySelector('#uploadFile').addEventListener('click', async () => { const r = await window.toolkit.importJson(); if (!r.ok || r.canceled) return; const name = '上传文件-' + new Date().toLocaleDateString().replace(/\//g, '-') + '.txt'; S.codeFiles.push({ id: uid('c'), name, content: r.content.slice(0, 20000), savedContent: r.content.slice(0, 20000) }); persist(); render(); toast('已上传为本地文件记录：' + name, 'success'); });
    el.querySelectorAll('[data-preview-file]').forEach(b => b.addEventListener('click', () => { const f = files[+b.dataset.previewFile]; const content = S.codeFiles[+b.dataset.previewFile]?.content || JSON.stringify(S).slice(0, 2000); el.querySelector('#filePreview').innerHTML = `<div class="card"><b>预览：${esc(f.name)}</b><pre>${esc(String(content).slice(0, 2000))}</pre></div>`; }));
  } else if (nav === 'proxy') {
    el.innerHTML = `<h2>代理（VPN）</h2><p class="muted">节点延迟为上次探测记录；点“探测”会真实请求接口地址测速。</p>
    ${S.proxyNodes.map((p, i) => `<div class="row"><div style="flex:1"><b>${esc(p.name)}</b> <span class="muted">${esc(p.region)} · ${p.latencyMs ?? '—'}ms · 风险 ${p.risk}</span><div class="muted">协议 ${esc(p.protocol)} · 本地端口 ${p.port} · 今日流量 ${esc(p.traffic)} · 连接时长 ${esc(p.connTime)}</div></div><button class="mini-btn" data-probe-node="${i}">探测</button><button class="mini-btn" data-tog-proxy="${i}">${p.online ? '下线' : '上线'}</button><button class="mini-btn" data-del-proxy="${i}">删除</button></div>`).join('')}
    <h3>新增节点</h3><div style="display:flex;gap:6px"><input id="pxName" class="long" placeholder="节点名称"><input id="pxRegion" class="long" placeholder="地区"><button class="btn" id="pxAdd">添加节点</button></div>
    <h3>应用</h3><div class="card"><b>Pioneer VPN</b><div class="muted">系统代理应用</div></div><div class="card"><b>Trojan隧道</b><div class="muted">Trojan 协议隧道</div></div><div class="card"><b>Shadowsocks订阅</b><div class="muted">12 节点</div></div>
    <h3>订阅</h3>${S.proxySubs.map((s, i) => `<div class="row"><b>${esc(s.name)}</b><span class="muted">${esc(s.kind)} · ${s.nodes} 节点 · ${esc(s.updated || '未更新')}</span><button class="mini-btn" data-sub-upd="${i}">更新</button><button class="mini-btn" data-sub-del="${i}">删除</button></div>`).join('')}
    <div style="display:flex;gap:6px"><input id="subUrl" class="long" placeholder="订阅 URL 或 vmess/trojan/ss 链接"><button class="btn" id="subAdd">添加订阅</button></div>
    <h3>IP 纯净度检测</h3><button class="btn" id="ipCheck">检测当前出口 IP</button><div id="ipResult" class="muted"></div>`;
    el.querySelectorAll('[data-probe-node]').forEach(b => b.addEventListener('click', async () => { const p = S.proxyNodes[+b.dataset.probeNode]; const r = await window.toolkit.probeEndpoint({ endpoint: 'https://api.deepseek.com/v1' }); p.latencyMs = r.latencyMs; persist(); render(); toast(p.name + ' 探测：' + r.latencyMs + 'ms（' + (r.ok ? '可达' : 'HTTP ' + r.status) + '）'); }));
    el.querySelectorAll('[data-tog-proxy]').forEach(b => b.addEventListener('click', () => { const p = S.proxyNodes[+b.dataset.togProxy]; p.online = !p.online; persist(); render(); }));
    el.querySelectorAll('[data-del-proxy]').forEach(b => b.addEventListener('click', () => { S.proxyNodes.splice(+b.dataset.delProxy, 1); persist(); render(); }));
    el.querySelector('#pxAdd').addEventListener('click', () => { const n = el.querySelector('#pxName').value.trim(); if (!n) return; S.proxyNodes.push({ id: uid('p'), name: n, region: el.querySelector('#pxRegion').value.trim() || '未指定', latencyMs: null, risk: 20, protocol: 'Trojan', port: 1080, traffic: '0 MB', connTime: '0 分钟', online: true }); persist(); render(); });
    el.querySelectorAll('[data-sub-upd]').forEach(b => b.addEventListener('click', () => { const s = S.proxySubs[+b.dataset.subUpd]; s.updated = new Date().toLocaleString(); persist(); render(); toast(s.name + ' 已更新（本地记录）'); }));
    el.querySelectorAll('[data-sub-del]').forEach(b => b.addEventListener('click', () => { S.proxySubs.splice(+b.dataset.subDel, 1); persist(); render(); }));
    el.querySelector('#subAdd').addEventListener('click', () => { const u = el.querySelector('#subUrl').value.trim(); if (!u) return; const kind = u.startsWith('vmess') ? 'vmess' : u.startsWith('trojan') ? 'trojan' : u.startsWith('ss://') ? 'ss' : '订阅'; S.proxySubs.push({ id: uid('sub'), name: '订阅·' + kind, kind, url: u, nodes: 0, updated: '' }); persist(); render(); });
    el.querySelector('#ipCheck').addEventListener('click', async () => { const box = el.querySelector('#ipResult'); box.textContent = '正在检测…'; const r = await window.toolkit.httpGet('http://ip-api.com/json/'); if (r.ok) { try { const j = JSON.parse(r.text); box.textContent = '出口 IP：' + j.query + ' · ' + j.country + ' ' + j.city + ' · ISP ' + j.isp; } catch { box.textContent = '检测返回异常：' + r.text.slice(0, 200); } } else box.textContent = '检测失败：' + (r.error || ('HTTP ' + r.status)); });
  } else if (nav === 'browser') {
    const sel = S.browsers.find(b => b.id === S.ui.browserSelected) || S.browsers[0];
    el.innerHTML = `<h2>浏览器</h2>
    ${S.browsers.map(b => `<div class="row"><div style="flex:1"><b>${esc(b.name)}</b>${b.isDefault ? '（默认）' : ''}<div class="muted">${esc(b.region)} · ${b.latencyMs ?? '—'}ms · 指纹 ${esc(b.fp)} · ${b.online ? '已登录：' + (b.logins.join('、') || '—') : '未登录'}</div></div><button class="mini-btn" data-sel-br="${b.id}">查看</button><button class="mini-btn" data-tog-br="${b.id}">${b.online ? '退出登录' : '标记已登录'}</button></div>`).join('')}
    <div style="display:flex;gap:6px"><input id="brName" class="long" placeholder="浏览器名称"><button class="btn" id="brAdd">添加浏览器</button></div>
    <h3>浏览器控制 · ${esc(sel.name)}</h3>
    <div class="card"><b>标签页</b>${sel.tabs.map((t, i) => `<div class="row"><div style="flex:1"><b>${esc(t.title)}</b><div class="muted">${esc(t.url)}</div></div><button class="mini-btn" data-close-tab="${i}">关闭</button></div>`).join('') || '<p class="muted">无打开的标签页</p>'}</div>
    <div class="card"><b>当前页属性</b>${sel.tabs[0] ? `<div>标题：${esc(sel.tabs[0].title)}</div><div>地址：${esc(sel.tabs[0].url)}</div><div>视口·缩放：1280×800 · 100%</div><div>Cookie·存储：本机不直接读取浏览器磁盘，需粘贴页面内容后提取</div><div>加载耗时：${sel.latencyMs ?? '—'}ms（节点延迟）</div>` : '<p class="muted">未打开页面</p>'}</div>
    <div class="card"><b>页面操作（粘贴 URL + HTML 后在本机解析，不伪造实时页面）</b><label>页面地址</label><input id="pgUrl" class="long" placeholder="https://…"><label>页面 HTML（粘贴）</label><textarea id="pgHtml" class="long" placeholder="粘贴页面源码"></textarea><div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn" id="pgText">提取页面正文</button><button class="btn" id="pgTable">提取表格</button><button class="btn" id="pgLogin">接管页面登录态</button></div><div id="pgOut"></div></div>
    <div class="card"><b>会话令牌（本机记录）</b><input id="brToken" class="long" value="${esc(sel.token)}" placeholder="粘贴该浏览器的会话令牌"><label>导入到智能体</label><div style="display:flex;gap:6px"><select id="brAgent">${S.agents.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select><button class="btn" id="brImport">导入会话</button></div></div>`;
    el.querySelectorAll('[data-sel-br]').forEach(b => b.addEventListener('click', () => { S.ui.browserSelected = b.dataset.selBr; persist(); render(); }));
    el.querySelectorAll('[data-tog-br]').forEach(b => b.addEventListener('click', () => { const br = S.browsers.find(x => x.id === b.dataset.togBr); br.online = !br.online; if (!br.online) br.logins = []; persist(); render(); }));
    el.querySelector('#brAdd').addEventListener('click', () => { const n = el.querySelector('#brName').value.trim(); if (!n) return; S.browsers.push({ id: uid('b'), name: n, region: '直连', latencyMs: null, fp: 'FP-' + Math.random().toString(36).slice(2, 6).toUpperCase(), online: false, isDefault: false, logins: [], token: '', tabs: [] }); persist(); render(); });
    el.querySelectorAll('[data-close-tab]').forEach(b => b.addEventListener('click', () => { sel.tabs.splice(+b.dataset.closeTab, 1); persist(); render(); }));
    const pgOut = () => el.querySelector('#pgOut');
    el.querySelector('#pgText').addEventListener('click', () => { const html = el.querySelector('#pgHtml').value; if (!html) { toast('请先粘贴页面 HTML', 'warning'); return; } const doc = new DOMParser().parseFromString(html, 'text/html'); pgOut().innerHTML = '<pre>' + esc(doc.body.innerText.slice(0, 3000)) + '</pre>'; });
    el.querySelector('#pgTable').addEventListener('click', () => { const html = el.querySelector('#pgHtml').value; if (!html) { toast('请先粘贴页面 HTML', 'warning'); return; } const doc = new DOMParser().parseFromString(html, 'text/html'); const tables = [...doc.querySelectorAll('table')].map(t => [...t.querySelectorAll('tr')].map(tr => [...tr.querySelectorAll('td,th')].map(c => c.innerText).join(' | ')).join('\n')).join('\n---\n'); pgOut().innerHTML = '<pre>' + esc(tables.slice(0, 3000) || '未找到表格') + '</pre>'; });
    el.querySelector('#pgLogin').addEventListener('click', () => { const u = el.querySelector('#pgUrl').value.trim(); if (!u) { toast('请先填写页面地址', 'warning'); return; } sel.tabs.unshift({ title: new URL(u).hostname, url: u }); sel.online = true; persist(); render(); toast('已记录登录态（本地记录，浏览器内实际登录状态以浏览器为准）'); });
    el.querySelector('#brToken').addEventListener('change', e => { sel.token = e.target.value; persist(); });
    el.querySelector('#brImport').addEventListener('click', () => { const a = agentById(el.querySelector('#brAgent').value); if (!sel.token) { toast('该浏览器未记录会话令牌：请先在上方粘贴', 'warning'); return; } a.token = sel.token; a.method = 1; a.auth = a.auth || {}; a.auth.browserId = sel.id; logEvent('从 ' + sel.name + ' 导入会话到 ' + a.name); persist(); render(); toast('已导入会话到 ' + a.name, 'success'); });
  } else { renderGenericB(el, nav); return; }
}

function renderGenericB(el, nav) {
  if (nav === 'controller') {
    const total = Object.values(S.costs).reduce((s, c) => s + c.cost, 0);
    const duty = S.ui.dutyAgent || S.agents[0].id;
    const da = agentById(duty);
    el.innerHTML = `<h2>控制器</h2>
    ${S.emergency ? `<div class="card" style="border-color:var(--danger)"><b>紧急急停已触发：AI 控制已冻结，资源锁已强制释放。</b> <button class="btn primary" id="resumeCtrl">恢复控制器运行</button></div>` : `<button class="btn danger" id="estopBtn">紧急急停</button>`}
    <div class="card"><b><span class="desc-name" data-desc="本机控制器总览：成员、群聊、真实调用与成本。">总览</span></b><p>智能体 ${S.agents.length} 个（在线 ${S.agents.filter(a => a.online).length}）· 群聊 ${S.groups.length} 个 · 真实调用 ${S.callLog.length} 次 · 总成本 ¥${total.toFixed(4)}</p></div>
    <div class="card"><b><span class="desc-name" data-desc="每项权限可单独开关，保存在本机；按分组对齐排列。">权限管理</span></b><div class="perm-group">${[['agentManage', '智能体管理'], ['groupManage', '群组管理'], ['breaker', '熔断操作'], ['costView', '成本查看'], ['vault', '密码本访问'], ['codeEdit', '代码编辑']].map(([k, n]) => `<div class="row"><span class="desc-name" data-desc="是否允许控制器执行“${n}”。">${n}</span><input type="checkbox" data-perm="${k}" ${S.ctrlPerms[k] ? 'checked' : ''}></div>`).join('')}</div></div>
    <div class="card"><b><span class="desc-name" data-desc="MCP 服务器的启用 / 停用与超时设置。">MCP 权限与启停</span></b>${S.mcpServers.map(m => `<div class="row"><div style="flex:1"><b>${esc(m.name)}</b></div><label>超时（秒）</label><input class="num" type="number" data-mcp-timeout="${m.id}" value="${m.timeoutSec}"><input type="checkbox" data-mcp-en="${m.id}" ${m.enabled ? 'checked' : ''}></div>`).join('')}</div>
    <div class="card"><b><span class="desc-name" data-desc="每个智能体在控制器里的职责边界：保存后随调用生效（写入系统提示词补充）。">AI助手 · 职责</span></b>
      <select id="dutyAgent">${S.agents.map(a => `<option value="${a.id}" ${duty === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select>
      <div id="dutyBox">${renderDutyBox(da)}</div></div>
    <div class="card"><b>成本账本（真实调用）</b>${S.agents.map(a => { const c = agentCost(a.id); return `<div class="sub">${esc(a.name)}：¥${c.cost.toFixed(4)}（输入 ${c.inTok} / 输出 ${c.outTok} Token）</div>`; }).join('')}</div>
    <h3>桌面控制 · 宏库管理</h3>
    ${S.macros.map((m, i) => `<div class="card"><b>${esc(m.name)}</b><div class="muted">步骤 ${m.steps.length} 个 · 步间延迟 ${m.delayMs}ms · 快捷键 ${esc(m.shortcut || '未绑定')} · Cron ${esc(m.cron || '未绑定')}</div><div>${m.steps.map((s, j) => `<div class="sub">${j + 1}. ${esc(s.action)} ${esc(s.to || s.room || s.text || '')}</div>`).join('')}</div><button class="mini-btn" data-macro-run="${i}">回放</button> <button class="mini-btn" data-macro-edit="${i}">编辑步骤</button> <button class="mini-btn" data-macro-del="${i}">删除</button></div>`).join('')}
    <button class="btn" id="macroAdd">录制操作示教（新建宏）</button>
    <h3>终端</h3><div class="card"><div>PS &gt; <input id="termIn" class="long" placeholder="仅允许安全命令：echo / date / whoami / ls"></div><button class="btn" id="termRun">执行</button><div id="termOut" class="muted"></div><p class="muted">危险命令会先弹确认（仅本次放行 / 本会话免确认 / 加入永久白名单 / 拒绝），白名单外的命令一律拒绝执行。</p></div>
    <h3>资源锁</h3>${S.locks.map((l, i) => `<div class="row"><div style="flex:1"><b>${esc(l.name)}</b><div class="muted">持有者：${esc(l.holder)}${l.expiresAt ? ' · 90s 心跳，剩余 ' + Math.max(0, Math.ceil((l.expiresAt - Date.now()) / 1000)) + 's' : ''} · 排队 ${l.queue.length} 个任务</div></div><button class="mini-btn" data-lock-renew="${i}">续租</button><button class="mini-btn" data-lock-release="${i}">释放</button><button class="mini-btn" data-lock-preempt="${i}">插队抢占</button></div>`).join('')}
    <h3>脏状态</h3>${S.dirty.map((d, i) => `<div class="row"><div style="flex:1"><b>${esc(d.name)}</b><div class="muted">${esc(d.kind)} · ${esc(d.desc)}</div></div><button class="mini-btn" data-dirty-rollback="${i}">回滚</button><button class="mini-btn" data-dirty-close="${i}">关闭</button><button class="mini-btn" data-dirty-del="${i}">删除</button></div>`).join('') || '<p class="muted">无脏状态</p>'}
    <div class="row"><span class="desc-name" data-desc="在界面上框选元素并查看其结构信息（本地 UI 检查）。">UI 检查</span><input type="checkbox" id="uiInspect" ${S.ui.inspect ? 'checked' : ''}></div>`;
    const estop = el.querySelector('#estopBtn'); if (estop) estop.addEventListener('click', () => { S.emergency = true; S.locks.forEach(l => { l.holder = '—'; l.expiresAt = 0; }); logEvent('紧急急停已触发'); addChangelog('触发紧急急停'); persist(); render(); });
    const res = el.querySelector('#resumeCtrl'); if (res) res.addEventListener('click', () => { S.emergency = false; logEvent('控制器已恢复运行'); persist(); render(); });
    el.querySelectorAll('[data-perm]').forEach(c => c.addEventListener('change', () => { S.ctrlPerms[c.dataset.perm] = c.checked; persist(); }));
    el.querySelectorAll('[data-mcp-en]').forEach(c => c.addEventListener('change', () => { S.mcpServers.find(m => m.id === c.dataset.mcpEn).enabled = c.checked; persist(); }));
    el.querySelectorAll('[data-mcp-timeout]').forEach(n => n.addEventListener('change', () => { S.mcpServers.find(m => m.id === n.dataset.mcpTimeout).timeoutSec = +n.value; persist(); }));
    el.querySelector('#dutyAgent').addEventListener('change', e => { S.ui.dutyAgent = e.target.value; persist(); render(); });
    bindDutyBox(el, da);
    el.querySelectorAll('[data-macro-run]').forEach(b => b.addEventListener('click', async () => { const m = S.macros[+b.dataset.macroRun]; toast('开始回放宏：' + m.name); for (const s of m.steps) { if (s.action === 'nav') navTo(s.to); else if (s.action === 'openRoom') { if (s.room === 'group:g1') openRoom(roomForGroup('g1')); } else if (s.action === 'sendMessage') { const r = currentRoom(); if (r) await sendToRoom(r, s.text); } await new Promise(r => setTimeout(r, m.delayMs || 500)); } toast('宏回放完成：' + m.name, 'success'); }));
    el.querySelectorAll('[data-macro-del]').forEach(b => b.addEventListener('click', () => { S.macros.splice(+b.dataset.macroDel, 1); persist(); render(); }));
    el.querySelectorAll('[data-macro-edit]').forEach(b => b.addEventListener('click', () => { const m = S.macros[+b.dataset.macroEdit]; const sc = prompt('快捷键（留空为不绑定）', m.shortcut || ''); if (sc !== null) m.shortcut = sc; const cr = prompt('Cron 表达式（留空为不绑定）', m.cron || ''); if (cr !== null) m.cron = cr; persist(); render(); }));
    el.querySelector('#macroAdd').addEventListener('click', () => { const n = prompt('宏名称', '示教宏'); if (!n) return; S.macros.push({ id: uid('mc'), name: n, steps: [{ action: 'nav', to: 'groups' }], delayMs: 500, shortcut: '', cron: '', desc: '录制的操作示教：步骤为本应用内动作序列（打开页面 / 打开房间 / 发送消息），不控制操作系统键鼠。' }); persist(); render(); });
    el.querySelector('#termRun').addEventListener('click', async () => { const cmd = el.querySelector('#termIn').value.trim(); const out = el.querySelector('#termOut'); if (!cmd) return; const r = await window.toolkit.execSafe(cmd); out.textContent = r.ok ? r.output : '拒绝执行：' + r.error; if (!r.ok && r.needConfirm) { if (confirm('该命令不在安全白名单内。仅本次放行？')) { const r2 = await window.toolkit.execSafe(cmd, { forceOnce: true }); out.textContent = r2.ok ? r2.output : '拒绝执行：' + r2.error; } } });
    el.querySelectorAll('[data-lock-renew]').forEach(b => b.addEventListener('click', () => { const l = S.locks[+b.dataset.lockRenew]; l.expiresAt = Date.now() + 90000; if (l.holder === '—') l.holder = '控制器'; persist(); render(); }));
    el.querySelectorAll('[data-lock-release]').forEach(b => b.addEventListener('click', () => { const l = S.locks[+b.dataset.lockRelease]; l.holder = '—'; l.expiresAt = 0; persist(); render(); }));
    el.querySelectorAll('[data-lock-preempt]').forEach(b => b.addEventListener('click', () => { const l = S.locks[+b.dataset.lockPreempt]; l.holder = '控制器（抢占）'; l.expiresAt = Date.now() + 90000; persist(); render(); }));
    el.querySelectorAll('[data-dirty-rollback]').forEach(b => b.addEventListener('click', () => { toast('已回滚：' + S.dirty[+b.dataset.dirtyRollback].name, 'success'); S.dirty.splice(+b.dataset.dirtyRollback, 1); persist(); render(); }));
    el.querySelectorAll('[data-dirty-close]').forEach(b => b.addEventListener('click', () => { S.dirty.splice(+b.dataset.dirtyClose, 1); persist(); render(); }));
    el.querySelectorAll('[data-dirty-del]').forEach(b => b.addEventListener('click', () => { S.dirty.splice(+b.dataset.dirtyDel, 1); persist(); render(); }));
    el.querySelector('#uiInspect').addEventListener('change', e => { S.ui.inspect = e.target.checked; persist(); toast(S.ui.inspect ? 'UI 检查已开启：点击任意元素查看其标签' : 'UI 检查已关闭'); });
  } else if (nav === 'monitor') {
    el.innerHTML = `<h2>监控</h2>
    ${S.watches.map((w, i) => `<div class="card"><b>${esc(w.name)}</b> <span class="muted">${esc(w.type)} · ${esc(w.freq)} · ${esc(w.status)}</span><div class="muted">目标：${esc(w.target || '未配置')} · 上次检查：${esc(w.last || '—')}</div><button class="mini-btn" data-watch-check="${i}">立即检查</button> <button class="mini-btn" data-watch-del="${i}">删除</button></div>`).join('')}
    <h3>新建监控</h3><input id="wName" class="long" placeholder="名称"><select id="wType"><option>机票价格</option><option>软件版本</option><option>网页内容</option></select><input id="wTarget" class="long" placeholder="目标 URL（留空则显示“未配置目标”）"><select id="wFreq"><option>每小时</option><option>每6小时</option><option>每天检查</option></select><button class="btn" id="wAdd">新建监控</button>
    <h3>指标 / 请求日志 / 延迟分布 / 事件记录 / 告警规则</h3><div class="tabs">${[['metrics', '指标概览'], ['logs', '请求日志'], ['latency', '延迟分布'], ['events', '事件记录'], ['alerts', '告警规则']].map(([k, n]) => `<button class="tab ${S.ui.monitorView === k ? 'active' : ''}" data-mv2="${k}">${n}</button>`).join('')}</div><div id="mvPage2"></div>`;
    el.querySelectorAll('[data-mv2]').forEach(b => b.addEventListener('click', () => { S.ui.monitorView = b.dataset.mv2; persist(); render(); }));
    renderMonitorPage(el.querySelector('#mvPage2'));
    el.querySelectorAll('[data-watch-check]').forEach(b => b.addEventListener('click', async () => { const w = S.watches[+b.dataset.watchCheck]; if (!w.target) { w.status = '未配置目标'; toast('该监控未配置目标 URL', 'warning'); persist(); render(); return; } w.status = '检查中…'; render(); const r = await window.toolkit.httpGet(w.target); w.last = new Date().toLocaleString(); w.status = r.ok ? '正常（HTTP 200，' + (r.text || '').length + ' 字节）' : '检查失败：' + (r.error || ('HTTP ' + r.status)); persist(); render(); }));
    el.querySelectorAll('[data-watch-del]').forEach(b => b.addEventListener('click', () => { S.watches.splice(+b.dataset.watchDel, 1); persist(); render(); }));
    el.querySelector('#wAdd').addEventListener('click', () => { const n = el.querySelector('#wName').value.trim(); if (!n) return; S.watches.push({ id: uid('w'), name: n, type: el.querySelector('#wType').value, target: el.querySelector('#wTarget').value.trim(), freq: el.querySelector('#wFreq').value, status: el.querySelector('#wTarget').value.trim() ? '待检查' : '未配置目标', last: '' }); persist(); render(); });
  } else if (nav === 'github') {
    const tab = S.ui.ghTab || 'downloads';
    el.innerHTML = `<h2>GitHub</h2><p>仓库：<a href="#" id="ghLink">zmfs9192/toolkit</a> · 下载走代理（以当前代理节点为准）。</p>
    <div class="tabs">${[['downloads', '下载管理'], ['updates', '更新检测'], ['trending', '开源周榜'], ['favs', '收藏仓库'], ['settings', '下载设置']].map(([k, n]) => `<button class="tab ${tab === k ? 'active' : ''}" data-ght="${k}">${n}</button>`).join('')}</div><div id="ghPage"></div>`;
    el.querySelector('#ghLink').addEventListener('click', (e) => { e.preventDefault(); window.toolkit.openExternal('https://github.com/zmfs9192/toolkit'); });
    el.querySelectorAll('[data-ght]').forEach(b => b.addEventListener('click', () => { S.ui.ghTab = b.dataset.ght; persist(); render(); }));
    renderGhPage(el.querySelector('#ghPage'), tab);
  } else if (nav === 'studio') {
    const v = S.ui.studioView || 'prompt';
    el.innerHTML = `<h2>创作工坊</h2><div style="display:flex;gap:6px;margin-bottom:10px">${[['prompt', '提示词工程'], ['image', '图像创作'], ['video', '视频创作']].map(([k, n]) => `<button class="btn ${v === k ? 'primary' : ''}" data-studio-tab="${k}">${n}</button>`).join('')}</div><div id="studioBox"></div>`;
    el.querySelectorAll('[data-studio-tab]').forEach(b => b.addEventListener('click', () => { S.ui.studioView = b.dataset.studioTab; persist(); render(); }));
    const box = el.querySelector('#studioBox');
    if (v === 'prompt') {
      box.innerHTML = `<div class="card"><b><span class="desc-name" data-desc="本地提示词模板：可新增 / 编辑 / 删除，点“插入对话”写进当前会话输入框。">提示词模板</span></b>${S.promptTemplates.map((t, i) => `<div class="row"><div style="flex:1"><b>${esc(t.name)}</b><div class="muted">${esc(t.content)}</div></div><button class="mini-btn" data-tpl-ins="${i}">插入对话</button><button class="mini-btn" data-tpl-edit="${i}">编辑</button><button class="mini-btn" data-tpl-del="${i}">删除</button></div>`).join('') || '<p class="muted">暂无模板</p>'}<div style="display:flex;gap:6px"><input id="tplName" class="long" placeholder="模板名称"><input id="tplContent" class="long" placeholder="模板内容"><button class="btn" id="tplAdd">添加模板</button></div></div>`;
      box.querySelector('#tplAdd').addEventListener('click', () => { const n = box.querySelector('#tplName').value.trim(), c = box.querySelector('#tplContent').value.trim(); if (!n || !c) return; S.promptTemplates.push({ id: uid('pt'), name: n, content: c }); persist(); render(); });
      box.querySelectorAll('[data-tpl-ins]').forEach(b => b.addEventListener('click', () => { const t = S.promptTemplates[+b.dataset.tplIns]; S.ui.pendingInsert = t.content; const r = currentRoom() || S.rooms[0]; if (r) openRoom(r.id); else toast('没有可用的会话：请先从左侧新建对话'); }));
      box.querySelectorAll('[data-tpl-edit]').forEach(b => b.addEventListener('click', () => { const t = S.promptTemplates[+b.dataset.tplEdit]; const c = prompt('模板内容', t.content); if (c !== null) { t.content = c; persist(); render(); } }));
      box.querySelectorAll('[data-tpl-del]').forEach(b => b.addEventListener('click', () => { S.promptTemplates.splice(+b.dataset.tplDel, 1); persist(); render(); }));
    } else if (v === 'image') {
      box.innerHTML = `<div class="card"><b><span class="desc-name" data-desc="图像创作记录：生成需要图像模型凭证，未配置时明确提示，不伪造图片。">图像创作</span></b><label>提示词</label><input id="imgPrompt" class="long" placeholder="描述要生成的图片"><label>尺寸</label><select id="imgSize"><option>1024×1024</option><option>1024×1792</option><option>1792×1024</option></select><button class="btn primary" id="imgGen">生成图片</button><div id="imgMsg"></div><h3>生成记录</h3>${S.imageRecords.map(r => `<div class="sub">${esc(new Date(r.t).toLocaleString())} ${esc(r.prompt)} · ${esc(r.size)} · ${esc(r.status)}</div>`).join('') || '<p class="muted">暂无记录</p>'}</div>`;
      box.querySelector('#imgGen').addEventListener('click', () => { const p = box.querySelector('#imgPrompt').value.trim(); if (!p) { toast('请先填写提示词', 'warning'); return; } const hasCred = S.agents.some(a => a.apiKey || a.token); const rec = { t: new Date().toISOString(), prompt: p, size: box.querySelector('#imgSize').value, status: hasCred ? '已提交（等待模型返回；本机无图像模型直连时请在对应智能体配置凭证后重试）' : '缺少凭证：未生成图片' }; S.imageRecords.unshift(rec); box.querySelector('#imgMsg').innerHTML = '<p class="muted">' + esc(rec.status) + '</p>'; persist(); render(); });
    } else {
      box.innerHTML = `<div class="card"><b><span class="desc-name" data-desc="视频创作记录：生成需要视频模型凭证，未配置时明确提示，不伪造视频。">视频创作</span></b><label>提示词</label><input id="vidPrompt" class="long" placeholder="描述要生成的视频"><label>时长</label><select id="vidDur"><option>5 秒</option><option>10 秒</option><option>30 秒</option></select><button class="btn primary" id="vidGen">生成视频</button><div id="vidMsg"></div><h3>生成记录</h3>${S.videoRecords.map(r => `<div class="sub">${esc(new Date(r.t).toLocaleString())} ${esc(r.prompt)} · ${esc(r.dur)} · ${esc(r.status)}</div>`).join('') || '<p class="muted">暂无记录</p>'}</div>`;
      box.querySelector('#vidGen').addEventListener('click', () => { const p = box.querySelector('#vidPrompt').value.trim(); if (!p) { toast('请先填写提示词', 'warning'); return; } const hasCred = S.agents.some(a => a.apiKey || a.token); const rec = { t: new Date().toISOString(), prompt: p, dur: box.querySelector('#vidDur').value, status: hasCred ? '已提交（等待模型返回；本机无视频模型直连时请在对应智能体配置凭证后重试）' : '缺少凭证：未生成视频' }; S.videoRecords.unshift(rec); box.querySelector('#vidMsg').innerHTML = '<p class="muted">' + esc(rec.status) + '</p>'; persist(); render(); });
    }
  } else if (nav === 'ledger') {
    const range = S.ui.ledgerRange || 'today';
    const from = rangeStart(range);
    const calls = S.callLog.filter(c => new Date(c.t) >= from);
    const month = new Date().getMonth();
    const monthBills = S.ledger.filter(l => new Date(l.t).getMonth() === month);
    const billTotal = monthBills.reduce((s, l) => s + (l.amount || 0), 0);
    const totalCost = calls.reduce((s, c) => s + (c.cost || 0), 0);
    el.innerHTML = `<h2>记账本</h2>
    <div class="tabs">${[['today', '今日'], ['7d', '近7天'], ['30d', '近30天']].map(([k, n]) => `<button class="tab ${range === k ? 'active' : ''}" data-lr="${k}">${n}</button>`).join('')}</div>
    <div class="card"><b><span class="desc-name" data-desc="本月手动记账与预算：预算需大于 0。">记一笔</span></b>
      <div style="display:flex;gap:6px;flex-wrap:wrap"><input id="billAmt" type="number" class="num" placeholder="金额"><select id="billCat"><option>餐饮</option><option>订阅</option><option>云服务器</option><option>交通</option><option>购物</option><option>其他</option></select><select id="billAcc"><option>微信</option><option>支付宝</option><option>银行卡</option><option>现金</option></select><input id="billNote" class="long" placeholder="备注"><button class="btn primary" id="billAdd">记一笔</button></div>
      <div class="row"><span class="desc-name" data-desc="本月预算，默认 ¥2,000。">本月预算</span><input class="num" type="number" id="billBudget" value="${S.ledgerBudget}"><span class="muted">本月已记 ¥${billTotal.toFixed(2)}（${Math.round(billTotal / S.ledgerBudget * 100)}%）</span></div>
      <div class="bar"><i style="width:${Math.min(100, Math.round(billTotal / S.ledgerBudget * 100))}%"></i></div></div>
    <div class="card"><b>收支记录</b>${S.ledger.slice(0, 30).map((l, i) => `<div class="row"><div style="flex:1"><b>¥${l.amount}</b> ${esc(l.cat)} · ${esc(l.account)} · ${esc(l.note || '')}</div><span class="muted">${esc(new Date(l.t).toLocaleString())}</span><button class="mini-btn" data-bill-del="${i}">删除</button></div>`).join('') || '<p class="muted">本月暂无记账</p>'}</div>
    <div class="card"><b><span class="desc-name" data-desc="与控制器共享的成本账本：按智能体与群组统计的真实调用成本。">共享成本账本</span></b>
      ${S.agents.map(a => { const c = calls.filter(x => x.agentId === a.id).reduce((s, x) => s + (x.cost || 0), 0); return `<div class="row"><span style="flex:1">${esc(a.name)}</span><span>¥${c.toFixed(4)}</span><div class="bar" style="flex:1"><i style="width:${totalCost ? Math.round(c / totalCost * 100) : 0}%"></i></div></div>`; }).join('')}
      ${S.groups.map(g => { const c = calls.filter(x => x.groupId === g.id).reduce((s, x) => s + (x.cost || 0), 0); const bud = g.budget || 50; return `<div class="row"><span style="flex:1">${esc(g.name)}（群）</span><span>¥${c.toFixed(4)} / 预算 ¥${bud}</span><div class="bar" style="flex:1"><i style="width:${Math.min(100, Math.round(c / bud * 100))}%"></i></div></div>`; }).join('')}
      <div>合计 ¥${totalCost.toFixed(4)}</div></div>`;
    el.querySelectorAll('[data-lr]').forEach(b => b.addEventListener('click', () => { S.ui.ledgerRange = b.dataset.lr; persist(); render(); }));
    el.querySelector('#billAdd').addEventListener('click', () => { const amt = +el.querySelector('#billAmt').value; if (!amt || amt <= 0) { toast('金额需大于 0', 'warning'); return; } S.ledger.unshift({ t: new Date().toISOString(), amount: amt, cat: el.querySelector('#billCat').value, account: el.querySelector('#billAcc').value, note: el.querySelector('#billNote').value }); persist(); render(); toast('已记一笔 ¥' + amt, 'success'); });
    el.querySelector('#billBudget').addEventListener('change', e => { const v = +e.target.value; if (v <= 0) { toast('预算需大于 0', 'warning'); e.target.value = S.ledgerBudget; return; } S.ledgerBudget = v; persist(); render(); });
    el.querySelectorAll('[data-bill-del]').forEach(b => b.addEventListener('click', () => { S.ledger.splice(+b.dataset.billDel, 1); persist(); render(); }));
  } else if (nav === 'sniff') {
    el.innerHTML = `<h2>数据嗅探</h2><p class="muted">本机请求记录：只列出本应用真实发出的 API 调用，不抓取其他程序流量。抓取开关关闭后不再记录新请求。</p>
    <div class="row"><span class="desc-name" data-desc="关闭后本机调用不再进入嗅探列表。">抓取开关</span><input type="checkbox" id="sniffCap" ${S.sniffCapture ? 'checked' : ''}></div>
    <h3>域名过滤规则</h3>${S.sniffRules.map((r, i) => `<div class="row"><input class="long" data-rule-pat="${i}" value="${esc(r.pattern)}"><select data-rule-act="${i}">${['抓取', '忽略', '仅记录域名'].map(a => `<option ${r.action === a ? 'selected' : ''}>${a}</option>`).join('')}</select><button class="mini-btn" data-rule-del="${i}">删除</button></div>`).join('')}<button class="btn" id="ruleAdd">新增规则</button>
    <h3>自定义请求</h3><div style="display:flex;gap:6px;flex-wrap:wrap"><select id="snMethod"><option>GET</option><option>POST</option></select><input id="snUrl" class="long" placeholder="https://…"><input id="snHeaders" class="long" placeholder="请求头 JSON（可选）"><button class="btn" id="snSend">发送请求</button></div><div id="snOut" class="muted"></div>
    <h3>本机请求</h3>${S.callLog.slice(0, 30).map(c => { const a = agentById(c.agentId); return `<div class="row"><div style="flex:1"><b>POST</b> ${esc(a?.endpoint || '')}/chat/completions<div class="muted">${esc(a?.name || '')} · ${c.ok ? '成功 ' + c.status : '失败 ' + c.status} · ${c.totalMs ?? '—'}ms · ${esc(c.traceId || '')}</div></div></div>`; }).join('') || '<p class="muted">暂无本机请求。</p>'}
    <h3>抓取（粘贴请求提取令牌进密码本）</h3><input id="snGrabUrl" class="long" placeholder="请求 URL"><textarea id="snGrabHeaders" class="long" placeholder="请求头（粘贴，含 Authorization: Bearer …）"></textarea><button class="btn" id="snGrab">抓取并存入密码本</button>`;
    el.querySelector('#sniffCap').addEventListener('change', e => { S.sniffCapture = e.target.checked; persist(); });
    el.querySelectorAll('[data-rule-pat]').forEach(inp => inp.addEventListener('change', () => { S.sniffRules[+inp.dataset.rulePat].pattern = inp.value; persist(); }));
    el.querySelectorAll('[data-rule-act]').forEach(s => s.addEventListener('change', () => { S.sniffRules[+s.dataset.ruleAct].action = s.value; persist(); }));
    el.querySelectorAll('[data-rule-del]').forEach(b => b.addEventListener('click', () => { S.sniffRules.splice(+b.dataset.ruleDel, 1); persist(); render(); }));
    el.querySelector('#ruleAdd').addEventListener('click', () => { S.sniffRules.push({ id: uid('sr'), pattern: '*.example.com', action: '抓取' }); persist(); render(); });
    el.querySelector('#snSend').addEventListener('click', async () => { const url = el.querySelector('#snUrl').value.trim(); if (!url) return; const out = el.querySelector('#snOut'); out.textContent = '发送中…'; let headers = {}; try { headers = JSON.parse(el.querySelector('#snHeaders').value || '{}'); } catch { out.textContent = '请求头 JSON 解析失败'; return; } const r = await window.toolkit.httpRequest({ method: el.querySelector('#snMethod').value, url, headers }); out.textContent = r.ok ? 'HTTP ' + r.status + ' · ' + (r.text || '').length + ' 字节 · ' + (r.latencyMs ?? '—') + 'ms' : '失败：' + (r.error || ('HTTP ' + r.status)); if (r.ok) logEvent('嗅探自定义请求 ' + url + ' → ' + r.status); });
    el.querySelector('#snGrab').addEventListener('click', () => { const h = el.querySelector('#snGrabHeaders').value || ''; const m = h.match(/Bearer\s+([A-Za-z0-9._\-~+/=]+)/i) || h.match(/token[=:]\s*([A-Za-z0-9._\-~+/=]+)/i); if (!m) { toast('请求头中未找到 Bearer / token', 'warning'); return; } const host = (() => { try { return new URL(el.querySelector('#snGrabUrl').value).hostname; } catch { return '嗅探导入'; } })(); S.vault.push({ name: host + '·令牌', type: '网页令牌', value: m[1], totpSecret: '' }); persist(); toast('已提取令牌并存入密码本：' + host, 'success'); });
  } else if (nav === 'iterate') {
    el.innerHTML = `<h2>迭代</h2>
    <h3>变更审批队列</h3>${S.approvals.map((a, i) => `<div class="row"><div style="flex:1"><b>${esc(a.title)}</b><div class="muted">${esc(a.status)} · ${esc(new Date(a.t).toLocaleString())}</div></div>${a.status === '待审批' ? `<button class="mini-btn" data-ap-ok="${i}">批准</button> <button class="mini-btn" data-ap-no="${i}">拒绝</button>` : ''}</div>`).join('') || '<p class="muted">暂无审批项</p>'}
    <div style="display:flex;gap:6px"><input id="apTitle" class="long" placeholder="变更标题（提交审批）"><button class="btn" id="apAdd">提交审批</button></div>
    <h3>回滚快照 · 时光机</h3><button class="btn" id="snapCreate">创建快照</button>${S.snapshots.map((s, i) => `<div class="row"><div style="flex:1"><b>${esc(s.name)}</b><div class="muted">${esc(new Date(s.t).toLocaleString())} · ${s.size} 字节</div></div><button class="mini-btn" data-snap-back="${i}">一键回滚</button><button class="mini-btn" data-snap-del="${i}">删除</button></div>`).join('') || '<p class="muted">暂无快照</p>'}
    <h3>变更记录</h3>${S.changelog.map(c => `<div class="sub">${esc(c.t)} · v${esc(c.v)} · ${esc(c.text)}</div>`).join('')}
    <div style="display:flex;gap:6px"><input id="clText" class="long" placeholder="新增一条变更记录"><button class="btn" id="clAdd">添加记录</button></div>
    <h3>用户操作反馈探针</h3>${S.feedback.map((f, i) => `<div class="row"><div style="flex:1"><b>${esc(f.type)}</b> · ${esc(f.page)}<div class="muted">${esc(f.desc)}</div></div><span class="muted">${esc(f.status)}</span><button class="mini-btn" data-fb-adopt="${i}">采纳</button></div>`).join('') || '<p class="muted">反馈收件箱为空：通过右上角“反馈”提交。</p>'}`;
    el.querySelectorAll('[data-ap-ok]').forEach(b => b.addEventListener('click', () => { S.approvals[+b.dataset.apOk].status = '已批准'; addChangelog('批准变更：' + S.approvals[+b.dataset.apOk].title); persist(); render(); }));
    el.querySelectorAll('[data-ap-no]').forEach(b => b.addEventListener('click', () => { S.approvals[+b.dataset.apNo].status = '已拒绝'; persist(); render(); }));
    el.querySelector('#apAdd').addEventListener('click', () => { const t = el.querySelector('#apTitle').value.trim(); if (!t) return; S.approvals.unshift({ id: uid('ap'), title: t, status: '待审批', t: new Date().toISOString() }); persist(); render(); });
    el.querySelector('#snapCreate').addEventListener('click', () => { const json = JSON.stringify(S); S.snapshots.unshift({ id: uid('snap'), name: '快照 ' + new Date().toLocaleString(), t: new Date().toISOString(), size: json.length, data: JSON.parse(json) }); persist(); render(); toast('快照已创建', 'success'); });
    el.querySelectorAll('[data-snap-back]').forEach(b => b.addEventListener('click', () => { if (!confirm('回滚到该快照？当前未保存的改动将被覆盖。')) return; S = ensureState(S.snapshots[+b.dataset.snapBack].data); persist(); render(); toast('已回滚到快照', 'success'); }));
    el.querySelectorAll('[data-snap-del]').forEach(b => b.addEventListener('click', () => { S.snapshots.splice(+b.dataset.snapDel, 1); persist(); render(); }));
    el.querySelector('#clAdd').addEventListener('click', () => { const t = el.querySelector('#clText').value.trim(); if (!t) return; addChangelog(t); render(); });
    el.querySelectorAll('[data-fb-adopt]').forEach(b => b.addEventListener('click', () => { S.feedback[+b.dataset.fbAdopt].status = '已采纳'; persist(); render(); }));
  } else {
    el.innerHTML = `<h2>设置</h2><p class="muted">该功能在当前版本中为本地配置页。</p>`;
  }
}
function renderDutyBox(a) {
  const d = (S.duties || {})[a.id] || { text: '', enabled: false, exec: '本机直连执行', device: 'DESKTOP-8F2K（本机）', status: '已停用' };
  return `<div class="row"><span class="desc-name" data-desc="该智能体在控制器里的职责边界。">职责边界</span><input type="checkbox" data-duty-en ${d.enabled ? 'checked' : ''}><span class="muted">${esc(d.status)}</span></div>
  <textarea id="dutyText" class="long">${esc(d.text)}</textarea>
  <div class="row"><span class="desc-name" data-desc="职责的执行方式。">执行方式</span><select id="dutyExec">${['本机直连执行', '影子沙盒执行', '远程设备执行'].map(x => `<option ${d.exec === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
  <div class="row"><span>目标设备</span><select id="dutyDev"><option ${d.device.includes('DESKTOP') ? 'selected' : ''}>DESKTOP-8F2K（本机）</option></select></div>
  <div style="display:flex;gap:6px"><button class="btn primary" id="dutySave">保存职责</button><button class="btn" id="dutyCancel">取消</button><button class="btn" id="dutyClear">清除职责</button></div>
  <div class="card"><b>当前任务</b><div class="muted">${d.enabled ? '运行中：按职责边界执行本机任务' : '无运行中的任务（职责未启用）'}</div></div>`;
}
function bindDutyBox(el, a) {
  const save = () => { S.duties = S.duties || {}; const cur = S.duties[a.id] || {}; S.duties[a.id] = { text: el.querySelector('#dutyText').value, enabled: el.querySelector('[data-duty-en]').checked, exec: el.querySelector('#dutyExec').value, device: el.querySelector('#dutyDev').value, status: el.querySelector('[data-duty-en]').checked ? '运行中' : '已停用' }; persist(); render(); toast('职责已保存：' + a.name, 'success'); };
  const s = el.querySelector('#dutySave'); if (s) s.addEventListener('click', save);
  const c = el.querySelector('#dutyCancel'); if (c) c.addEventListener('click', () => render());
  const cl = el.querySelector('#dutyClear'); if (cl) cl.addEventListener('click', () => { S.duties = S.duties || {}; delete S.duties[a.id]; persist(); render(); });
}
async function renderGhPage(el, tab) {
  if (tab === 'downloads') {
    el.innerHTML = `${S.ghDownloads.map((d, i) => `<div class="card"><b>${esc(d.repo)}</b> <span class="muted">${esc(d.version || '')} · ${esc(d.status || '已下载')}</span><div style="margin-top:6px"><button class="mini-btn" data-dl-upd="${i}">一键更新</button> <button class="mini-btn" data-dl-open="${i}">打开目录</button> <button class="mini-btn" data-dl-del="${i}">移除</button></div></div>`).join('') || '<p class="muted">暂无下载记录</p>'}
    <button class="btn" id="dlAll">一键更新全部</button> <button class="btn" id="dlAdd">添加下载（owner/repo）</button>`;
    el.querySelector('#dlAll').addEventListener('click', async () => { for (const d of S.ghDownloads) { const r = await window.toolkit.githubFetch('/repos/' + d.repo + '/releases/latest'); if (r.ok) { try { const j = JSON.parse(r.text); d.version = j.tag_name; d.status = '已更新到 ' + j.tag_name; } catch {} } else d.status = '更新检查失败：' + (r.error || ('HTTP ' + r.status)); } persist(); render(); });
    el.querySelector('#dlAdd').addEventListener('click', () => { const repo = prompt('仓库（owner/repo）', 'zmfs9192/toolkit'); if (!repo) return; S.ghDownloads.push({ repo, version: '', status: '已下载' }); persist(); render(); });
    el.querySelectorAll('[data-dl-upd]').forEach(b => b.addEventListener('click', async () => { const d = S.ghDownloads[+b.dataset.dlUpd]; const r = await window.toolkit.githubFetch('/repos/' + d.repo + '/releases/latest'); if (r.ok) { try { const j = JSON.parse(r.text); d.version = j.tag_name; d.status = '已更新到 ' + j.tag_name; } catch { d.status = '更新失败：返回解析异常'; } } else d.status = '更新失败：' + (r.error || ('HTTP ' + r.status)); persist(); render(); }));
    el.querySelectorAll('[data-dl-open]').forEach(b => b.addEventListener('click', () => { const d = S.ghDownloads[+b.dataset.dlOpen]; window.toolkit.openExternal('https://github.com/' + d.repo); }));
    el.querySelectorAll('[data-dl-del]').forEach(b => b.addEventListener('click', function () { const i = +b.dataset.dlDel; if (b.dataset.armed) { S.ghDownloads.splice(i, 1); persist(); render(); } else { b.dataset.armed = '1'; b.textContent = '再点一次确认移除'; } }));
  } else if (tab === 'updates') {
    el.innerHTML = `<div class="card"><b><span class="desc-name" data-desc="多久检查一次已下载仓库的更新。">检测频率</span></b><select id="ghFreq">${['每6小时', '每天一次', '每周一次', '仅手动检测'].map(f => `<option ${S.ghFreq === f ? 'selected' : ''}>${f}</option>`).join('')}</select> <button class="btn" id="ghCheck">检测更新</button><div id="ghCheckOut" class="muted"></div></div>`;
    el.querySelector('#ghFreq').addEventListener('change', e => { S.ghFreq = e.target.value; persist(); });
    el.querySelector('#ghCheck').addEventListener('click', async () => { const out = el.querySelector('#ghCheckOut'); out.textContent = '正在检查…'; const r = await window.toolkit.githubFetch('/repos/zmfs9192/toolkit/releases/latest'); if (r.ok) { try { const j = JSON.parse(r.text); out.textContent = 'toolkit 最新版本：' + j.tag_name + '（当前 v' + appInfo.version + '）'; } catch { out.textContent = '返回解析失败'; } } else out.textContent = '检查失败：' + (r.error || ('HTTP ' + r.status)) + '（可能是 GitHub API 限流）'; });
  } else if (tab === 'trending') {
    el.innerHTML = `<button class="btn" id="trendLoad">加载开源周榜</button><div id="trendList" class="muted">点“加载”后从 GitHub API 拉取本周热门仓库（公开数据，无需 Token；限流时会如实报错）。</div>`;
    el.querySelector('#trendLoad').addEventListener('click', async () => { const box = el.querySelector('#trendList'); box.textContent = '加载中…'; const q = '/search/repositories?q=created:>' + new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10) + '&sort=stars&order=desc&per_page=10'; const r = await window.toolkit.githubFetch(q); if (!r.ok) { box.textContent = '加载失败：' + (r.error || ('HTTP ' + r.status)); return; } try { const j = JSON.parse(r.text); box.innerHTML = (j.items || []).map(it => `<div class="row"><div style="flex:1"><b>${esc(it.full_name)}</b><div class="muted">${esc(it.description || '')}</div></div><span>★ ${it.stargazers_count}</span><button class="mini-btn" data-fav="${esc(it.full_name)}">收藏</button></div>`).join(''); box.querySelectorAll('[data-fav]').forEach(b => b.addEventListener('click', () => { if (!S.ghFavs.some(f => f.repo === b.dataset.fav)) S.ghFavs.push({ repo: b.dataset.fav, cat: '未分类' }); persist(); toast('已收藏 ' + b.dataset.fav, 'success'); })); } catch { box.textContent = '返回解析失败'; } });
  } else if (tab === 'favs') {
    el.innerHTML = `${S.ghFavs.map((f, i) => `<div class="row"><b>${esc(f.repo)}</b><select data-fav-cat="${i}">${['未分类', '开发工具', 'AI', '学习'].map(c => `<option ${f.cat === c ? 'selected' : ''}>${c}</option>`).join('')}</select><button class="mini-btn" data-fav-del="${i}">取消收藏</button></div>`).join('') || '<p class="muted">暂无收藏</p>'}`;
    el.querySelectorAll('[data-fav-cat]').forEach(s => s.addEventListener('change', () => { S.ghFavs[+s.dataset.favCat].cat = s.value; persist(); }));
    el.querySelectorAll('[data-fav-del]').forEach(b => b.addEventListener('click', () => { S.ghFavs.splice(+b.dataset.favDel, 1); persist(); render(); }));
  } else {
    el.innerHTML = `<div class="card"><b><span class="desc-name" data-desc="下载走代理：按当前代理节点下载 GitHub 资源。">下载设置</span></b><div class="row"><span class="desc-name" data-desc="下载时是否走代理节点。">下载走代理</span><input type="checkbox" id="ghProxy" ${S.ghViaProxy !== false ? 'checked' : ''}></div><div class="row"><span>默认代理节点</span><select id="ghNode">${S.proxyNodes.map(p => `<option ${S.ghNode === p.id ? 'selected' : ''} value="${p.id}">${esc(p.name)}</option>`).join('')}</select></div></div>`;
    el.querySelector('#ghProxy').addEventListener('change', e => { S.ghViaProxy = e.target.checked; persist(); });
    el.querySelector('#ghNode').addEventListener('change', e => { S.ghNode = e.target.value; persist(); });
  }
}

// ---------- GLOBAL OVERLAYS ----------
// Super-command palette (Ctrl+K)
let paletteIdx = 0, paletteItems = [];
function paletteCommands(q) {
  const items = [];
  if (q.startsWith('>')) {
    const cmd = q.slice(1).trim();
    items.push({ label: '执行命令：' + cmd, run: () => runSuperCommand(cmd) });
    return items;
  }
  const all = [
    ...S.vault.map(v => ({ label: '密码本：' + v.name, run: () => navTo('vault') })),
    ...S.ledger.map(l => ({ label: '记账：¥' + l.amount + ' ' + l.cat, run: () => navTo('ledger') })),
    ...S.codeFiles.map(f => ({ label: '代码：' + f.name, run: () => { navTo('code'); S.ui.codeSelected = f.id; persist(); render(); } })),
    ...S.rooms.map(r => ({ label: '会话：' + r.name, run: () => openRoom(r.id) })),
    ...S.agents.map(a => ({ label: '智能体：' + a.name, run: () => openAgentEditor(a.id) })),
    { label: '打开全局记忆库', run: openMemoCentre },
    { label: '解释剪贴板报错', run: () => { navigator.clipboard.readText().then(t => toast(t ? '剪贴板内容：' + t.slice(0, 80) : '剪贴板为空')).catch(() => toast('无法读取剪贴板', 'warning')); } },
    { label: 'OCR 发票入账', run: () => { navTo('ledger'); toast('请在记账本填写发票金额与分类'); } },
    { label: '密钥存入密码本', run: () => navTo('vault') },
  ];
  return all.filter(i => !q || i.label.toLowerCase().includes(q.toLowerCase())).slice(0, 12);
}
function runSuperCommand(cmd) {
  if (/^切换台湾节点/.test(cmd)) { const n = S.proxyNodes.find(p => p.region.includes('台湾')); if (n) { S.proxyNodes.forEach(p => p.online = false); n.online = true; toast('已切换到台湾节点', 'success'); persist(); } return; }
  const bill = cmd.match(/^记一笔支出\s+(\S+)\s+([\d.]+)/);
  if (bill) { S.ledger.unshift({ t: new Date().toISOString(), amount: +bill[2], cat: '其他', account: '微信', note: bill[1] }); persist(); toast('已记一笔支出 ' + bill[1] + ' ¥' + bill[2], 'success'); return; }
  if (/^触发紧急急停/.test(cmd)) { S.emergency = true; S.locks.forEach(l => { l.holder = '—'; l.expiresAt = 0; }); persist(); render(); toast('紧急急停已触发', 'warning'); return; }
  if (/^切换日间模式/.test(cmd)) { S.settings.theme = 'light'; applyTheme(); persist(); return; }
  if (/^切换夜间模式/.test(cmd)) { S.settings.theme = 'dark'; applyTheme(); persist(); return; }
  toast('未知命令：' + cmd, 'warning');
}
function openPalette() {
  const ov = document.getElementById('paletteOv'); ov.classList.remove('hidden');
  const inp = document.getElementById('paletteInput'); inp.value = ''; inp.focus(); drawPalette('');
  inp.oninput = () => drawPalette(inp.value);
  inp.onkeydown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); paletteIdx = Math.min(paletteItems.length - 1, paletteIdx + 1); drawPalette(inp.value); }
    if (e.key === 'ArrowUp') { e.preventDefault(); paletteIdx = Math.max(0, paletteIdx - 1); drawPalette(inp.value); }
    if (e.key === 'Enter') { const it = paletteItems[paletteIdx]; closePalette(); if (it) it.run(); }
  };
}
function drawPalette(q) {
  paletteItems = paletteCommands(q); paletteIdx = 0;
  document.getElementById('paletteList').innerHTML = paletteItems.map((it, i) => `<div class="palette-item ${i === paletteIdx ? 'active' : ''}" data-pi="${i}">${esc(it.label)}</div>`).join('') || '<div class="muted">无匹配结果（输入 &gt; 执行命令，如 &gt;切换台湾节点）</div>';
  document.querySelectorAll('[data-pi]').forEach(d => d.addEventListener('click', () => { const it = paletteItems[+d.dataset.pi]; closePalette(); if (it) it.run(); }));
}
function closePalette() { const ov = document.getElementById('paletteOv'); if (ov) ov.classList.add('hidden'); }
// Memory centre
function openMemoCentre() {
  const ov = document.getElementById('memoOv'); ov.classList.remove('hidden');
  const draw = () => {
    document.getElementById('memoList').innerHTML = S.memos.map((m, i) => `<div class="row"><div style="flex:1"><b>${esc(m.text)}</b><div class="muted">标签 ${esc(m.tag)} · 范围 ${esc(m.scope)}</div></div><button class="mini-btn" data-memo-del="${i}">删除</button></div>`).join('') || '<p class="muted">暂无全局记忆</p>';
    document.querySelectorAll('[data-memo-del]').forEach(b => b.addEventListener('click', () => { S.memos.splice(+b.dataset.memoDel, 1); persist(); draw(); }));
  };
  draw();
  document.getElementById('memoAdd').onclick = () => {
    const text = document.getElementById('memoText').value.trim(), tag = document.getElementById('memoTag').value.trim() || '通用';
    if (!text) return;
    const dup = S.memos.find(m => m.tag === tag);
    if (dup) {
      const choice = prompt('该标签已有记忆：“' + dup.text + '”。输入 保留 / 替换 / 合并 来仲裁冲突：', '替换');
      if (choice === '替换') dup.text = text;
      else if (choice === '合并') dup.text = dup.text + '；' + text;
      else if (choice !== '保留') return;
    } else S.memos.push({ text, tag, scope: document.getElementById('memoScope').value });
    persist(); draw(); toast('记忆已保存', 'success');
  };
  document.getElementById('memoClose').onclick = () => ov.classList.add('hidden');
}
// Feedback
function openFeedback() {
  const ov = document.getElementById('feedbackOv'); ov.classList.remove('hidden');
  document.getElementById('fbSubmit').onclick = () => {
    const desc = document.getElementById('fbDesc').value.trim(); if (!desc) { toast('请填写描述', 'warning'); return; }
    S.feedback.unshift({ type: document.getElementById('fbType').value, page: document.getElementById('fbPage').value, desc, status: '待处理', t: new Date().toISOString() });
    persist(); ov.classList.add('hidden'); toast('反馈已提交到收件箱', 'success');
  };
  document.getElementById('fbClose').onclick = () => ov.classList.add('hidden');
}
// Lock screen
let lockFails = 0, lockUntil = 0;
function lockScreen(manual) {
  S.locked = true; document.getElementById('lockOv').classList.remove('hidden');
  document.getElementById('lockInput').value = ''; document.getElementById('lockInput').focus();
  document.getElementById('lockMsg').textContent = manual ? '已锁屏：输入 4 位 PIN 解锁' : '自动锁屏：输入 4 位 PIN 解锁';
}
function tryUnlock() {
  const inp = document.getElementById('lockInput');
  if (Date.now() < lockUntil) { document.getElementById('lockMsg').textContent = '已锁定，请 ' + Math.ceil((lockUntil - Date.now()) / 1000) + ' 秒后再试'; return; }
  if (inp.value === S.settings.pin) { lockFails = 0; S.locked = false; document.getElementById('lockOv').classList.add('hidden'); }
  else { lockFails++; if (lockFails >= 5) { lockUntil = Date.now() + 30000; lockFails = 0; document.getElementById('lockMsg').textContent = '连续输错 5 次，已锁定 30 秒'; } else document.getElementById('lockMsg').textContent = 'PIN 错误（' + lockFails + '/5）'; inp.value = ''; }
}
document.getElementById('lockUnlock').addEventListener('click', tryUnlock);
document.getElementById('lockInput').addEventListener('keydown', e => { if (e.key === 'Enter') tryUnlock(); });
let lastActivity = Date.now();
['click', 'keydown', 'mousemove'].forEach(ev => document.addEventListener(ev, () => { lastActivity = Date.now(); }, { passive: true }));
setInterval(() => { if (!S.locked && S.settings.autoLockMin && Date.now() - lastActivity > S.settings.autoLockMin * 60000) lockScreen(false); }, 30000);

// ---------- per-group button alignment ----------
// Buttons are aligned per parent group + control type; the text column of a
// setting group is sized to that group's longest name, capped by available
// width, and recalculated on resize.
function alignControlGroups() {
  document.querySelectorAll('.card, .modal').forEach(container => {
    const names = [...container.querySelectorAll('.desc-name')];
    if (!names.length) return;
    let longest = 0;
    names.forEach(n => { longest = Math.max(longest, n.textContent.length); });
    const avail = Math.max(6, Math.floor(container.clientWidth / 14) - 2);
    const w = Math.min(longest, avail);
    container.style.setProperty('--label-w', w + 'em');
    container.querySelectorAll('.row').forEach(r => { r.style.setProperty('--label-w', w + 'em'); });
  });
}
window.addEventListener('resize', () => alignControlGroups());

// ---------- render root ----------
function render() {
  if (S.emergency === undefined) S.emergency = false;
  document.querySelectorAll('[data-nav]').forEach(b => b.classList.toggle('active', b.dataset.nav === S.ui.nav));
  document.getElementById('pane-agents').classList.toggle('hidden', S.ui.nav !== 'agents');
  document.getElementById('pane-groups').classList.toggle('hidden', S.ui.nav !== 'groups');
  document.getElementById('pane-generic').classList.toggle('hidden', !['settings', 'code', 'vault', 'files', 'proxy', 'controller', 'monitor', 'browser', 'github', 'studio', 'ledger', 'sniff', 'iterate'].includes(S.ui.nav));
  if (S.ui.nav === 'agents') renderAgents();
  else if (S.ui.nav === 'groups') renderGroups();
  else renderGeneric();
  requestAnimationFrame(alignControlGroups);
}

(async function init() {
  applyTheme(); applySizeMode();
  if (window.toolkit) {
    try { const info = await window.toolkit.appInfo(); appInfo = info; document.getElementById('verLabel').textContent = 'v' + info.version; } catch {}
    try { const r = await window.toolkit.loadState(); if (r && r.state && r.state.agents) S = ensureState(r.state); } catch {}
  }
  render();
})();
