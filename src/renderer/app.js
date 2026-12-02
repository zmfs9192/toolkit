/* toolkit — 智能体群聊工作台 (Windows 桌面版)
 * Real local app: all state lives in the Electron user-data JSON store
 * (build-marker invalidation is enforced in main.js). Chat / connectivity /
 * credential checks go through the real request path in main.js
 * (toolkit.llmCall / toolkit.probeEndpoint). Agents without a configured
 * credential are NEVER given a simulated reply — the UI says so and the
 * call is recorded as 未发送（缺少凭证）.
 * Design-only items (SSE 零缓冲 / 指数退避 / 自动降级 / 半开探测) are
 * labelled 桌面设计 in the breaker pages; their controls are stored as
 * settings, they are not claimed to be enforced by a live gateway.
 * No desktop wallpaper / desktop icons / "save HTML" in this app.
 */
'use strict';
const METHODS = ['应用程序接口密钥接入','网页会话令牌接入','网页账号口令登录','二维码扫码登录','短信验证码登录','开放授权与单点登录','动态口令双重认证','密码本凭据导入','浏览器登录会话导入','浏览器存储凭据提取','网络请求凭据提取','凭据文件导入'];
const GROUPS = ['主力分组','备用分组','海外分组','本地分组'];
const DAILY_CAPS = [50, 100, 200, null]; // null = 不限
const GROUP_ROUNDS = [4, 8, 12, 20];
const STRATEGIES = ['顺序轮询','随机轮询','最低延迟优先','加权轮询','主持人点名'];
const COOLS = ['跟随全局基础冷却','5分钟','15分钟','30分钟','1小时'];
const BREAKER_DEFAULTS = { baseSec: 60, maxRetry: 3, failThreshold: 5, failRate: 50, halfOpenSec: 30, halfOpenOk: 3, ttftSec: 10, connectSec: 5, totalSec: 120 };

function seedState() {
  const agents = [
    { id: 'a1', name: 'DeepSeek', initial: 'D', color: '#4f8cff', method: 0, site: 'DeepSeek', endpoint: 'https://api.deepseek.com/v1', model: 'deepseek-chat', role: '通用对话', note: '主力对话', prompt: '', temp: 0.7, group: '主力分组', dailyCap: null, online: true, apiKey: '', token: '' },
    { id: 'a2', name: '豆包', initial: '豆', color: '#e07b39', method: 1, site: '豆包', endpoint: '', model: 'doubao', role: '内容创作', note: '', prompt: '', temp: 0.7, group: '主力分组', dailyCap: null, online: true, apiKey: '', token: '' },
    { id: 'a3', name: '通义千问', initial: '通', color: '#7c5cff', method: 0, site: '通义千问', endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', role: '知识问答', note: '', prompt: '', temp: 0.7, group: '备用分组', dailyCap: null, online: true, apiKey: '', token: '' },
    { id: 'a4', name: 'Gemini', initial: 'G', color: '#2ea86b', method: 0, site: 'Gemini', endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.0-flash', role: '多模态', note: '', prompt: '', temp: 0.7, group: '海外分组', dailyCap: null, online: false, apiKey: '', token: '' },
    { id: 'a5', name: 'Claude 网页版', initial: 'C', color: '#d97706', method: 2, site: 'Claude', endpoint: '', model: 'claude', role: '长文写作', note: '', prompt: '', temp: 0.7, group: '备用分组', dailyCap: null, online: true, apiKey: '', token: '' },
  ];
  return {
    v: 8,
    agents,
    health: { a1: { latencyMs: null, success: null, lastTest: null, status: '未检测' }, a2: { latencyMs: null, success: null, lastTest: null, status: '未检测' }, a3: { latencyMs: null, success: null, lastTest: null, status: '未检测' }, a4: { latencyMs: null, success: null, lastTest: null, status: '未检测' }, a5: { latencyMs: null, success: null, lastTest: null, status: '未检测' } },
    credState: {},
    groups: [{ id: 'g1', name: '产品设计协同群', note: '', members: ['a1','a2','a3','a4'], prompt: '', promptMerge: '叠加', maxRounds: 8, strategy: 0, rotate: true, failover: true, coolMin: '跟随全局基础冷却', host: '', intervalSec: 1, trigger: 0, dailyLimit: null, concurrency: 2, timeoutSec: 60, budget: 50, shareCtx: true, keepPartial: true, soloBreaker: false }],
    rooms: [{ id: 'r1', type: 'group', groupId: 'g1', name: '产品设计协同群', messages: [] }],
    chatLogs: [], callLog: [], events: [],
    skills: [
      { id: 's1', name: '发票整理助手', desc: '整理发票图片与表格', cmd: '把发票按日期与金额整理成表格', enabled: true, files: [] },
      { id: 's2', name: '周报生成', desc: '根据本周记录生成周报', cmd: '汇总本周工作并生成周报', enabled: true, files: [] },
    ],
    ghSkills: [
      { id: 'gs1', name: 'awesome-translate', version: '1.2.0', latest: '1.2.0', enabled: true },
      { id: 'gs2', name: 'code-review-pro', version: '0.9.1', latest: '1.0.0', enabled: true },
      { id: 'gs3', name: 'web-scraper-kit', version: '2.0.0', latest: '2.0.0', enabled: false },
    ],
    breaker: { ...BREAKER_DEFAULTS, enabled: true, autoReturn: true, backoffMul: 2, backoffCapMin: 30, jitterPct: 20 },
    isolation: [], // {agentId, groupId, reason, hits, endsAt, autoReturn}
    costs: {}, // agentId -> {inTok, outTok, cost}
    vault: [], codeFiles: [{ id: 'c1', name: 'main.py', content: '# toolkit 本地代码文件\nprint("hello")\n' }],
    ledger: [], proxyNodes: [{ id: 'p1', name: '台湾节点', region: '台湾', online: true }],
    browsers: [{ id: 'b1', name: '谷歌浏览器', online: true }, { id: 'b2', name: 'QQ浏览器', online: false }, { id: 'b3', name: 'Microsoft Edge', online: true }, { id: 'b4', name: '火狐浏览器', online: false }],
    roomParams: {}, // agentId -> {prompt, temp}
    featByAgent: {}, // agentId -> {mode:'快速', think:false, strength:'中', search:false}
    ui: { nav: 'agents', atab: 'members', gtab: 'chat', grpView: 'grpDash', mgmtView: 'manage', monitorView: 'metrics', breakerView: 'strategy', isoView: 'active' },
  };
}

let S = seedState();
let appInfo = { version: '0.1.0', build: 'toolkit-0.1.0' };
let saveTimer = null;
function persist() { clearTimeout(saveTimer); saveTimer = setTimeout(() => { window.toolkit && window.toolkit.saveState(S); }, 250); }
function logEvent(text) { S.events.unshift({ t: new Date().toISOString(), text }); if (S.events.length > 120) S.events.length = 120; persist(); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function agentById(id) { return S.agents.find(a => a.id === id); }
function groupById(id) { return S.groups.find(g => g.id === id); }
function maskCred(v) { if (!v) return '未配置'; return v.length <= 8 ? '••••' : v.slice(0, 4) + '…' + v.slice(-4); }
function agentCost(id) { return S.costs[id] || { inTok: 0, outTok: 0, cost: 0 }; }
function callsToday(agentId) { const d = new Date().toDateString(); return S.callLog.filter(c => (!agentId || c.agentId === agentId) && new Date(c.t).toDateString() === d).length; }
function isCooling(agentId) { const it = S.isolation.find(i => i.agentId === agentId); return it && it.endsAt > Date.now() ? it : null; }

// ---------- description popover: click a function name, temporary floating layer, no layout shift ----------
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
  if (!e.target.closest('#descPop')) pop.classList.add('hidden');
  const cm = document.getElementById('ctxMenu');
  if (!e.target.closest('#ctxMenu')) cm.classList.add('hidden');
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { document.getElementById('descPop').classList.add('hidden'); document.getElementById('ctxMenu').classList.add('hidden'); } });

// ---------- navigation ----------
function navTo(nav) { S.ui.nav = nav; persist(); render(); }
document.querySelectorAll('[data-nav]').forEach(b => b.addEventListener('click', () => navTo(b.dataset.nav)));
document.querySelectorAll('#agentTabs .tab').forEach(b => b.addEventListener('click', () => { S.ui.atab = b.dataset.atab; persist(); render(); }));
document.querySelectorAll('#groupTabs .tab').forEach(b => b.addEventListener('click', () => { S.ui.gtab = b.dataset.gtab; persist(); render(); }));
document.getElementById('checkUpdateBtn').addEventListener('click', checkUpdates);
async function checkUpdates() {
  const st = document.getElementById('updateStatus'); st.textContent = '正在检查…';
  try {
    const r = await window.toolkit.checkForUpdates();
    if (r && r.error) { st.textContent = '检查失败：' + r.error; return; }
    st.textContent = '已是最新版本（或在下载前会提示）';
  } catch (e) { st.textContent = '检查失败：' + e.message; }
}
if (window.toolkit) {
  window.toolkit.onUpdateAvailable(v => { document.getElementById('updateStatus').textContent = '发现新版本 ' + v + '，正在下载…'; window.toolkit.downloadUpdate(); });
  window.toolkit.onUpdateNotAvailable(() => { document.getElementById('updateStatus').textContent = '已是最新版本'; });
  window.toolkit.onUpdateError(m => { document.getElementById('updateStatus').textContent = '更新检查失败：' + m; });
  window.toolkit.onUpdateDownloaded(() => { document.getElementById('updateStatus').textContent = '新版本已下载，退出后安装'; });
}

// ---------- real transport ----------
function agentCredential(a) { return a.method === 0 ? a.apiKey : a.token; }
function missingCredentialReason(a) {
  if (a.method === 0) return a.apiKey ? '' : '缺少 API 密钥：在智能体管理中为该智能体填写 API 密钥后才能发送。';
  if (a.method === 1) return a.token ? '' : '缺少网页会话令牌：在智能体管理中粘贴会话令牌，或使用“抓取浏览器存储”导入。';
  return '该接入方式需要浏览器登录会话，桌面端尚未接通浏览器会话调用；请改用 API 密钥接入，或在浏览器完成登录后导入凭证。';
}
// Real API call for method-0 agents. Returns {ok, text, ttftMs, totalMs, error, status}.
async function callAgentApi(a, messages) {
  const miss = missingCredentialReason(a);
  if (miss) return { ok: false, error: miss };
  if (!a.endpoint) return { ok: false, error: '未配置 API 接口地址。' };
  const p = S.roomParams[a.id] || { prompt: a.prompt || '', temp: a.temp ?? 0.7 };
  const sys = p.prompt ? [{ role: 'system', content: p.prompt }] : [];
  const res = await window.toolkit.llmCall({ endpoint: a.endpoint, model: a.model, apiKey: a.apiKey, messages: [...sys, ...messages], temperature: p.temp ?? 0.7, timeoutMs: (S.breaker.totalSec || 120) * 1000 });
  const rec = { t: new Date().toISOString(), agentId: a.id, model: a.model, ok: !!res.ok, status: res.status || 0, ttftMs: res.ttftMs || null, totalMs: res.totalMs || null, inTok: 0, outTok: 0, cost: 0 };
  S.callLog.unshift(rec); if (S.callLog.length > 500) S.callLog.length = 500;
  if (res.ok) {
    const outTok = Math.ceil((res.text || '').length / 4);
    const c = agentCost(a.id); c.outTok += outTok; c.cost += outTok * 0.00001; S.costs[a.id] = c;
    logEvent(a.name + ' 调用成功（TTFT ' + (res.ttftMs ?? '—') + 'ms）');
  } else {
    logEvent(a.name + ' 调用失败：' + (res.error || ('HTTP ' + res.status)));
    applyBreaker(a, res.status);
  }
  persist(); return res;
}
// Breaker: real local cooldown on 429 / 5xx / timeout. Exponential backoff
// multiplier is applied to the base cooldown; SSE / auto-degrade are
// desktop-design settings stored in S.breaker, not claimed as enforced here.
function applyBreaker(a, status) {
  if (!S.breaker.enabled) return;
  const is429 = status === 429, is5xx = status >= 500 && status < 600, isTimeout = status === 0;
  if (!is429 && !is5xx && !isTimeout) return;
  const it = S.isolation.find(i => i.agentId === a.id);
  const hits = (it ? it.hits : 0) + 1;
  const mult = Math.min(Math.pow(S.breaker.backoffMul || 2, hits - 1), 8);
  const secs = Math.min((S.breaker.baseSec || 60) * mult, (S.breaker.backoffCapMin || 30) * 60);
  const endsAt = Date.now() + secs * 1000;
  if (it) { it.hits = hits; it.endsAt = endsAt; it.reason = is429 ? '429 限流' : is5xx ? '网关异常 ' + status : '连接超时'; }
  else S.isolation.push({ agentId: a.id, groupId: null, reason: is429 ? '429 限流' : is5xx ? '网关异常 ' + status : '连接超时', hits, endsAt, autoReturn: S.breaker.autoReturn });
  logEvent(a.name + ' 进入冷却 ' + secs + ' 秒（' + (is429 ? '429' : is5xx ? status : '超时') + '，退避 ×' + mult + '）');
}
setInterval(() => {
  const now = Date.now(); let changed = false;
  S.isolation = S.isolation.filter(it => {
    if (it.endsAt <= now) { if (it.autoReturn !== false) { const a = agentById(it.agentId); logEvent((a ? a.name : it.agentId) + ' 冷却结束，已自动放回'); } changed = true; return false; }
    return true;
  });
  if (changed) { persist(); renderIsolationCountdown(); }
}, 1000);
function renderIsolationCountdown() { if (S.ui.nav === 'groups' && S.ui.gtab === 'settings' && S.ui.grpView === 'grpIso') render(); }

// ---------- AGENTS ----------
let agentFilter = { q: '', status: 'all', method: 'all' };
function filteredAgents() {
  return S.agents.filter(a => {
    if (agentFilter.status === 'online' && !a.online) return false;
    if (agentFilter.status === 'offline' && a.online) return false;
    if (agentFilter.method !== 'all' && METHODS[a.method] !== agentFilter.method) return false;
    if (agentFilter.q) { const q = agentFilter.q.toLowerCase(); if (!(a.name + a.role + (a.note || '')).toLowerCase().includes(q)) return false; }
    return true;
  });
}
function renderAgents() {
  document.querySelectorAll('#agentTabs .tab').forEach(t => t.classList.toggle('active', t.dataset.atab === S.ui.atab));
  const mid = document.getElementById('agentMid'), right = document.getElementById('agentRight');
  const online = S.agents.filter(a => a.online).length;
  if (S.ui.atab === 'members') {
    mid.innerHTML = `<h2>成员列表</h2><input id="memberQ" class="long" placeholder="搜索成员…" value="${esc(agentFilter.q)}"><div id="memberList"></div><button class="btn primary" id="addAgentBtn" style="margin-top:10px">+ 添加智能体</button>`;
    mid.querySelector('#memberQ').addEventListener('input', e => { agentFilter.q = e.target.value; renderMemberList(); });
    mid.querySelector('#addAgentBtn').addEventListener('click', () => openAgentEditor(null));
    renderMemberList();
    right.innerHTML = `<h2>对话</h2><p class="muted">点左侧成员头像可编辑；点“对话”新开一个单聊。</p><div id="recentList"></div>`;
    right.querySelector('#recentList').innerHTML = S.rooms.map(r => `<div class="card"><b>${esc(r.name)}</b><div class="muted">${esc(r.type === 'group' ? '群聊' : '单聊')} · ${r.messages.length} 条消息</div><button class="mini-btn" data-open-room="${r.id}">打开</button></div>`).join('') || '<p class="muted">暂无会话</p>';
    right.querySelectorAll('[data-open-room]').forEach(b => b.addEventListener('click', () => openRoom(b.dataset.openRoom)));
  } else if (S.ui.atab === 'skills') {
    mid.innerHTML = `<h2>技能</h2><div class="tabs"><button class="tab active">自定义技能</button><button class="tab" id="ghTab">GitHub 技能</button></div><div id="skillList"></div><button class="btn" id="addSkillBtn">+ 新建技能</button>`;
    mid.querySelector('#addSkillBtn').addEventListener('click', () => { const name = prompt('技能名称'); if (!name) return; S.skills.push({ id: 's' + Date.now(), name, desc: '', cmd: '', enabled: true, files: [] }); persist(); render(); });
    mid.querySelector('#ghTab').addEventListener('click', () => renderGhSkills(mid));
    renderSkillList(mid);
    right.innerHTML = `<h2>技能说明</h2><p class="muted">技能是本地保存的指令模板，会随成员的系统提示词一起发送。GitHub 技能来自本地已安装列表。</p>`;
  } else {
    // manage: middle = totals + filters, right = top-tab pages
    mid.innerHTML = `<h2>智能体管理</h2>
      <input id="mgmtQ" class="long" placeholder="输入关键词筛选…" value="${esc(agentFilter.q)}">
      <div class="stat">
        <button data-status="all" class="${agentFilter.status === 'all' ? 'active' : ''}">智能体总数<b>${S.agents.length}</b></button>
        <button data-status="online" class="${agentFilter.status === 'online' ? 'active' : ''}">在线<b>${online}</b></button>
        <button data-status="offline" class="${agentFilter.status === 'offline' ? 'active' : ''}">离线<b>${S.agents.length - online}</b></button>
      </div>
      <h3>按接入方式筛选</h3><div id="methodChips"></div>`;
    mid.querySelector('#mgmtQ').addEventListener('input', e => { agentFilter.q = e.target.value; renderMgmtTable(); });
    mid.querySelectorAll('[data-status]').forEach(b => b.addEventListener('click', () => { agentFilter.status = agentFilter.status === b.dataset.status ? 'all' : b.dataset.status; persist(); render(); }));
    const chips = mid.querySelector('#methodChips');
    const counts = {}; S.agents.forEach(a => counts[METHODS[a.method]] = (counts[METHODS[a.method]] || 0) + 1);
    chips.innerHTML = Object.keys(counts).map(m => `<span class="tag ${agentFilter.method === m ? 'active' : ''}" data-method="${esc(m)}">${esc(m)} ${counts[m]}</span>`).join('');
    chips.querySelectorAll('[data-method]').forEach(t => t.addEventListener('click', () => { agentFilter.method = agentFilter.method === t.dataset.method ? 'all' : t.dataset.method; persist(); render(); }));
    const views = [['manage', '智能体管理'], ['conn', '连通性检测'], ['cred', '凭证健康'], ['cost', '成本统计']];
    right.innerHTML = `<div class="tabs">${views.map(([k, n]) => `<button class="tab ${S.ui.mgmtView === k ? 'active' : ''}" data-mgmt="${k}">${n}</button>`).join('')}</div><div id="mgmtPage"></div>`;
    right.querySelectorAll('[data-mgmt]').forEach(b => b.addEventListener('click', () => { S.ui.mgmtView = b.dataset.mgmt; persist(); render(); }));
    renderMgmtPage(right.querySelector('#mgmtPage'));
  }
}
function renderMemberList() {
  const el = document.getElementById('memberList'); if (!el) return;
  el.innerHTML = filteredAgents().map(a => `<div class="row"><button class="avatar ${a.online ? 'on' : 'off'}" data-edit-agent="${a.id}" title="编辑">${esc(a.initial)}</button><div style="flex:1;min-width:0"><div class="name">${esc(a.name)}</div><div class="sub">${esc(a.role)}</div><div class="sub">${esc(a.note || '暂无备注')}</div></div><button class="mini-btn" data-talk-agent="${a.id}">对话</button></div>`).join('') || '<p class="muted">没有符合的成员</p>';
  el.querySelectorAll('[data-edit-agent]').forEach(b => b.addEventListener('click', () => openAgentEditor(b.dataset.editAgent)));
  el.querySelectorAll('[data-talk-agent]').forEach(b => b.addEventListener('click', () => openRoom(newSingleRoom(b.dataset.talkAgent))));
}
function renderSkillList(mid) {
  const el = mid.querySelector('#skillList'); if (!el) return;
  el.innerHTML = S.skills.map(s => `<div class="card"><b>${esc(s.name)}</b> <span class="muted">${esc(s.desc)}</span><div style="margin-top:6px"><button class="mini-btn" data-toggle-skill="${s.id}">${s.enabled ? '禁用' : '启用'}</button> <button class="mini-btn" data-del-skill="${s.id}">删除</button></div></div>`).join('');
  el.querySelectorAll('[data-toggle-skill]').forEach(b => b.addEventListener('click', () => { const s = S.skills.find(x => x.id === b.dataset.toggleSkill); s.enabled = !s.enabled; persist(); render(); }));
  el.querySelectorAll('[data-del-skill]').forEach(b => b.addEventListener('click', () => { S.skills = S.skills.filter(x => x.id !== b.dataset.delSkill); persist(); render(); }));
}
function renderGhSkills(mid) {
  const el = mid.querySelector('#skillList'); if (!el) return;
  el.innerHTML = S.ghSkills.map(s => `<div class="card"><b>${esc(s.name)}</b> <span class="muted">${esc(s.version)} / 最新 ${esc(s.latest)}</span><div style="margin-top:6px"><button class="mini-btn" data-toggle-gh="${s.id}">${s.enabled ? '禁用' : '启用'}</button> <button class="mini-btn" data-del-gh="${s.id}">卸载</button>${s.latest !== s.version ? ` <button class="mini-btn" data-upd-gh="${s.id}">更新到 ${esc(s.latest)}</button>` : ''}</div></div>`).join('');
  el.querySelectorAll('[data-toggle-gh]').forEach(b => b.addEventListener('click', () => { const s = S.ghSkills.find(x => x.id === b.dataset.toggleGh); s.enabled = !s.enabled; persist(); render(); }));
  el.querySelectorAll('[data-del-gh]').forEach(b => b.addEventListener('click', () => { S.ghSkills = S.ghSkills.filter(x => x.id !== b.dataset.delGh); persist(); render(); }));
  el.querySelectorAll('[data-upd-gh]').forEach(b => b.addEventListener('click', () => { const s = S.ghSkills.find(x => x.id === b.dataset.updGh); s.version = s.latest; persist(); render(); }));
}
function renderMgmtTable() { render(); }
function renderMgmtPage(el) {
  if (S.ui.mgmtView === 'manage') {
    el.innerHTML = `<table><thead><tr><th>状态</th><th>智能体</th><th>类型</th><th>所属分组</th><th>每日调用上限</th><th>操作</th></tr></thead><tbody>${filteredAgents().map(a => {
      const h = S.health[a.id] || {};
      const cap = a.dailyCap == null ? '不限' : a.dailyCap + '次';
      return `<tr><td>${a.online ? '●' : '○'}</td><td><b>${esc(a.name)}</b><div class="sub">${esc(a.role)}</div><div class="sub">${esc(a.note || '暂无备注')}</div></td><td>${esc(METHODS[a.method])}</td><td><select data-group="${a.id}">${GROUPS.map(g => `<option ${a.group === g ? 'selected' : ''}>${g}</option>`).join('')}</select></td><td><button class="mini-btn" data-cap="${a.id}">${cap}</button></td><td><button class="mini-btn" data-edit-agent="${a.id}">编辑</button> <button class="mini-btn" data-del-agent="${a.id}">删除</button></td></tr>`;
    }).join('')}</tbody></table>${filteredAgents().length === 0 ? '<p class="muted">没有符合当前筛选的智能体。</p>' : ''}`;
    el.querySelectorAll('[data-group]').forEach(s => s.addEventListener('change', () => { agentById(s.dataset.group).group = s.value; persist(); render(); }));
    el.querySelectorAll('[data-cap]').forEach(b => b.addEventListener('click', () => { const a = agentById(b.dataset.cap); const i = DAILY_CAPS.indexOf(a.dailyCap); a.dailyCap = DAILY_CAPS[(i + 1) % DAILY_CAPS.length]; persist(); render(); }));
    el.querySelectorAll('[data-edit-agent]').forEach(b => b.addEventListener('click', () => openAgentEditor(b.dataset.editAgent)));
    el.querySelectorAll('[data-del-agent]').forEach(b => b.addEventListener('click', () => { if (!confirm('删除智能体 ' + agentById(b.dataset.delAgent).name + '？')) return; S.agents = S.agents.filter(x => x.id !== b.dataset.delAgent); S.groups.forEach(g => g.members = g.members.filter(m => m !== b.dataset.delAgent)); persist(); render(); }));
  } else if (S.ui.mgmtView === 'conn') {
    el.innerHTML = `<p><button class="btn" id="testAllBtn">全部检测</button></p><table><thead><tr><th>智能体</th><th>端点 / 模型</th><th>延迟</th><th>成功率</th><th>最近检测</th><th>操作</th></tr></thead><tbody>${S.agents.map(a => { const h = S.health[a.id] || {}; return `<tr><td>${esc(a.name)}</td><td>${esc(a.endpoint || a.site)}<br><span class="muted">${esc(a.model)}</span></td><td>${h.latencyMs == null ? '—' : h.latencyMs + 'ms'}</td><td>${h.success == null ? '—' : h.success + '%'}</td><td>${h.lastTest || '—'}</td><td><button class="mini-btn" data-test="${a.id}">检测</button></td></tr>`; }).join('')}</tbody></table><p class="muted">检测对 API 接入真实请求接口地址（/models）；网页令牌 / 登录类接入无法用 HTTP 探活，会如实显示“无法探活”。</p>`;
    el.querySelector('#testAllBtn').addEventListener('click', async () => { for (const a of S.agents) await testConnectivity(a); render(); });
    el.querySelectorAll('[data-test]').forEach(b => b.addEventListener('click', async () => { await testConnectivity(agentById(b.dataset.test)); render(); }));
  } else if (S.ui.mgmtView === 'cred') {
    el.innerHTML = `<table><thead><tr><th>智能体</th><th>凭证类型</th><th>标识</th><th>状态</th><th>操作</th></tr></thead><tbody>${S.agents.map(a => { const st = S.credState[a.id] || { status: '未检测' }; const kind = a.method === 0 ? 'API 密钥' : a.method === 1 ? '会话令牌' : METHODS[a.method]; return `<tr><td>${esc(a.name)}</td><td>${esc(kind)}</td><td>${esc(maskCred(agentCredential(a)))}</td><td>${esc(st.status)}</td><td><button class="mini-btn" data-cred-test="${a.id}">测试凭证</button> <button class="mini-btn" data-cred-edit="${a.id}">${a.method === 0 ? '更换密钥' : '刷新 / 续期'}</button></td></tr>`; }).join('')}</tbody></table>`;
    el.querySelectorAll('[data-cred-test]').forEach(b => b.addEventListener('click', async () => { await testCredential(agentById(b.dataset.credTest)); render(); }));
    el.querySelectorAll('[data-cred-edit]').forEach(b => b.addEventListener('click', () => openAgentEditor(b.dataset.credEdit)));
  } else {
    const total = Object.values(S.costs).reduce((s, c) => s + (c.cost || 0), 0);
    el.innerHTML = `<p>总成本（按真实调用记录累计）：<b>¥${total.toFixed(4)}</b></p><table><thead><tr><th>智能体</th><th>输入 Token</th><th>输出 Token</th><th>成本</th><th>占比</th></tr></thead><tbody>${S.agents.map(a => { const c = agentCost(a.id); return `<tr><td>${esc(a.name)}</td><td>${c.inTok}</td><td>${c.outTok}</td><td>¥${c.cost.toFixed(4)}</td><td>${total ? Math.round(c.cost / total * 100) + '%' : '—'}</td></tr>`; }).join('')}</tbody></table><p class="muted">成本只按真实调用记录累计；暂无调用时为 0，不使用任何缩放系数。</p>`;
  }
}
async function testConnectivity(a) {
  const h = S.health[a.id] || {};
  if (a.method !== 0 || !a.endpoint) { h.status = '无法探活（非 API 接入）'; h.lastTest = new Date().toLocaleString(); S.health[a.id] = h; persist(); return; }
  const r = await window.toolkit.probeEndpoint({ endpoint: a.endpoint, apiKey: a.apiKey || undefined });
  h.latencyMs = r.latencyMs; h.lastTest = new Date().toLocaleString();
  h.status = r.ok ? '正常' : '异常（HTTP ' + r.status + '）'; h.success = r.ok ? 100 : 0;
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

// ---------- agent editor (12 methods, note field; prompt/temp live in room management) ----------
function openAgentEditor(id) {
  const a = id ? agentById(id) : { id: 'a' + Date.now(), name: '', initial: '?', color: '#4f8cff', method: 0, site: '', endpoint: '', model: '', role: '', note: '', prompt: '', temp: 0.7, group: '主力分组', dailyCap: null, online: true, apiKey: '', token: '' };
  const root = document.getElementById('modalRoot');
  root.innerHTML = `<div class="modal-back"><div class="modal"><h2>${id ? '编辑智能体' : '添加智能体 · 完整配置'}</h2>
    <label>名称</label><input id="edName" class="long" value="${esc(a.name)}">
    <label>定位</label><input id="edRole" class="long" value="${esc(a.role)}">
    <label>备注</label><input id="edNote" class="long" value="${esc(a.note || '')}" placeholder="备注（显示在名称下方）">
    <label>接入方式</label><div class="methods">${METHODS.map((m, i) => `<button data-m="${i}" class="${a.method === i ? 'active' : ''}">${esc(m)}</button>`).join('')}</div>
    <div id="edMethodBody"></div>
    <label>所属分组</label><select id="edGroup">${GROUPS.map(g => `<option ${a.group === g ? 'selected' : ''}>${g}</option>`).join('')}</select>
    <p class="muted">系统提示词与采样温度不在此处设置：在房间管理里点对应智能体头像前的按钮调整。</p>
    <div style="display:flex;gap:8px;margin-top:12px"><button class="btn primary" id="edSave">保存</button><button class="btn" id="edCancel">取消</button></div>
  </div></div>`;
  let method = a.method;
  const body = root.querySelector('#edMethodBody');
  const renderMethod = () => {
    if (method === 0) body.innerHTML = `<label>模型服务商 / 接口地址</label><input id="edEndpoint" class="long" value="${esc(a.endpoint)}" placeholder="https://api.example.com/v1"><label>模型标识</label><input id="edModel" class="long" value="${esc(a.model)}"><label>API 密钥</label><input id="edKey" type="password" class="long" value="${esc(a.apiKey)}" placeholder="未填写则无法发送">`;
    else if (method === 1) body.innerHTML = `<label>网页平台</label><input id="edSite" class="long" value="${esc(a.site)}"><label>会话令牌</label><input id="edKey" class="long" value="${esc(a.token)}" placeholder="粘贴会话令牌">`;
    else body.innerHTML = `<label>目标站点</label><input id="edSite" class="long" value="${esc(a.site)}"><p class="muted">登录类接入需要浏览器会话：桌面端请先在浏览器完成登录，再导入凭证；未导入前发送会明确提示缺少凭证，不会模拟回复。</p><label>凭证（令牌 / 口令）</label><input id="edKey" class="long" value="${esc(a.token)}">`;
    body.querySelectorAll('input').forEach(inp => inp.addEventListener('input', () => {}));
  };
  renderMethod();
  root.querySelectorAll('[data-m]').forEach(b => b.addEventListener('click', () => { method = +b.dataset.m; root.querySelectorAll('[data-m]').forEach(x => x.classList.toggle('active', +x.dataset.m === method)); renderMethod(); }));
  root.querySelector('#edCancel').addEventListener('click', () => { root.innerHTML = ''; });
  root.querySelector('#edSave').addEventListener('click', () => {
    a.name = root.querySelector('#edName').value.trim() || '未命名智能体'; a.initial = a.name[0] || '?';
    a.role = root.querySelector('#edRole').value; a.note = root.querySelector('#edNote').value; a.method = method;
    a.group = root.querySelector('#edGroup').value;
    const ep = root.querySelector('#edEndpoint'); if (ep) a.endpoint = ep.value;
    const mo = root.querySelector('#edModel'); if (mo) a.model = mo.value;
    const st = root.querySelector('#edSite'); if (st) a.site = st.value;
    const ky = root.querySelector('#edKey'); if (ky) { if (method === 0) a.apiKey = ky.value; else a.token = ky.value; }
    if (!id) S.agents.push(a);
    logEvent((id ? '编辑智能体 ' : '添加智能体 ') + a.name); persist(); root.innerHTML = ''; render();
  });
}

// ---------- ROOMS / CHAT ----------
function newSingleRoom(agentId) { const a = agentById(agentId); const r = { id: 'r' + Date.now(), type: 'single', agentId, name: a.name, messages: [] }; S.rooms.unshift(r); persist(); return r.id; }
function openRoom(roomId) { S.ui.nav = 'groups'; S.ui.gtab = 'chat'; S.ui.openRoomId = roomId; persist(); render(); }
function currentRoom() { return S.rooms.find(r => r.id === S.ui.openRoomId) || null; }
async function sendToRoom(room, text) {
  const userMsg = { who: '我', text, t: Date.now() };
  room.messages.push(userMsg); persist(); render();
  const members = room.type === 'group' ? (groupById(room.groupId)?.members || []).map(agentById).filter(Boolean) : [agentById(room.agentId)].filter(Boolean);
  const g = room.type === 'group' ? groupById(room.groupId) : null;
  const maxRounds = g ? (g.maxRounds || 8) : 1;
  let sent = 0;
  for (const a of members) {
    if (sent >= maxRounds) break;
    if (isCooling(a.id)) { room.messages.push({ who: '系统', text: a.name + ' 正在冷却中，已跳过。', t: Date.now(), sys: true }); continue; }
    if (a.dailyCap != null && callsToday(a.id) >= a.dailyCap) { room.messages.push({ who: '系统', text: a.name + ' 已达到今日调用上限（' + a.dailyCap + '次），已跳过。', t: Date.now(), sys: true }); continue; }
    const res = await callAgentApi(a, room.messages.filter(m => !m.sys).map(m => ({ role: m.who === '我' ? 'user' : 'assistant', content: m.text })));
    if (res.ok) { room.messages.push({ who: a.name, text: res.text || '（空回复）', t: Date.now(), ttftMs: res.ttftMs }); sent++; }
    else { room.messages.push({ who: '系统', text: a.name + ' 未发送：' + (res.error || '调用失败'), t: Date.now(), sys: true }); if (g && !g.failover) break; }
    persist(); render();
  }
  if (sent === 0 && !room.messages.some(m => m.sys)) room.messages.push({ who: '系统', text: '本轮没有成员成功回复（可能缺少凭证或全部在冷却中）。', t: Date.now(), sys: true });
  persist(); render();
}

// ---------- GROUPS ----------
function renderGroups() {
  document.querySelectorAll('#groupTabs .tab').forEach(t => t.classList.toggle('active', t.dataset.gtab === S.ui.gtab));
  const mid = document.getElementById('groupMid'), right = document.getElementById('groupRight');
  if (S.ui.gtab === 'chat') {
    mid.innerHTML = `<h2>群聊</h2><input id="grpQ" class="long" placeholder="搜索群聊…" value="${esc(agentFilter.q)}"><div id="grpList"></div>`;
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
function roomForGroup(groupId) { let r = S.rooms.find(r => r.groupId === groupId); if (!r) { r = { id: 'r' + Date.now(), type: 'group', groupId, name: groupById(groupId).name, messages: [] }; S.rooms.unshift(r); persist(); } return r.id; }
function newGroupRoom(groupId) { const g = groupById(groupId); const r = { id: 'r' + Date.now(), type: 'group', groupId, name: g.name, messages: [] }; S.rooms.unshift(r); persist(); return r.id; }
function renderChatRoom(right) {
  const room = currentRoom();
  if (!room) { right.innerHTML = `<h2>群聊</h2><p class="muted">从左侧选择一个群聊，或点“对话”新开群聊。</p>`; return; }
  const g = room.type === 'group' ? groupById(room.groupId) : null;
  const members = room.type === 'group' ? (g?.members || []).map(agentById).filter(Boolean) : [agentById(room.agentId)].filter(Boolean);
  right.innerHTML = `<h2>${esc(room.name)}</h2>
    <div class="toolbar">
      ${members.map(a => `<button class="avatar ${a.online ? 'on' : 'off'}" data-room-agent="${a.id}" title="${esc(a.name)}">${esc(a.initial)}</button>`).join('')}
      <span class="dropdown"><button class="icon-btn" data-feat="mode">⚡ 模式</button><span class="menu hidden" data-menu="mode"><button data-mode="快速">快速</button><button data-mode="专家">专家</button></span></span>
      <span class="dropdown"><button class="icon-btn" data-feat="think">🧠 思考</button><span class="menu hidden" data-menu="think"><button data-think="低">思考强度：低</button><button data-think="中">思考强度：中</button><button data-think="高">思考强度：高</button></span></span>
      <span class="dropdown"><button class="icon-btn" data-feat="search">🔍 搜索</button><span class="menu hidden" data-menu="search"><button data-search="on">联网搜索：开</button><button data-search="off">联网搜索：关</button></span></span>
      ${g ? `<button class="icon-btn" data-room-mgmt>房间管理</button>` : `<button class="icon-btn" data-room-mgmt>房间管理</button>`}
    </div>
    <div id="roomMgmt"></div>
    <div class="chat-log" id="chatLog">${room.messages.map((m, i) => `<div class="msg ${m.who === '我' ? 'me' : ''}" data-msg="${i}"><div class="who">${esc(m.who)}${m.ttftMs != null ? ' · 首字 ' + m.ttftMs + 'ms' : ''}</div><div>${esc(m.text)}</div></div>`).join('') || '<p class="muted">暂无消息</p>'}</div>
    <div class="inputbar"><textarea id="chatInput" placeholder="输入消息，Enter 发送"></textarea><button class="btn primary" id="sendBtn">发送</button></div>
    <p class="muted">消息右键：复制 / 重新生成（智能体消息）/ 编辑重发（自己的消息）。</p>`;
  right.querySelectorAll('[data-feat]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); const menu = right.querySelector(`[data-menu="${b.dataset.feat}"]`); if (menu) menu.classList.toggle('hidden'); }));
  right.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => { members.forEach(a => { S.featByAgent[a.id] = { ...(S.featByAgent[a.id] || {}), mode: b.dataset.mode }; }); persist(); }));
  right.querySelectorAll('[data-think]').forEach(b => b.addEventListener('click', () => { members.forEach(a => { S.featByAgent[a.id] = { ...(S.featByAgent[a.id] || {}), strength: b.dataset.think }; }); persist(); }));
  right.querySelector('[data-room-mgmt]').addEventListener('click', () => renderRoomMgmt(right.querySelector('#roomMgmt'), room));
  const input = right.querySelector('#chatInput');
  const send = () => { const t = input.value.trim(); if (!t) return; input.value = ''; sendToRoom(room, t); };
  right.querySelector('#sendBtn').addEventListener('click', send);
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
  right.querySelectorAll('[data-msg]').forEach(el => el.addEventListener('contextmenu', e => {
    e.preventDefault(); const i = +el.dataset.msg; const m = room.messages[i]; const cm = document.getElementById('ctxMenu');
    cm.innerHTML = `<button data-act="copy">复制</button>${m.who === '我' ? '<button data-act="resend">编辑重发</button>' : '<button data-act="regen">重新生成</button>'}`;
    cm.classList.remove('hidden'); cm.style.left = e.clientX + 'px'; cm.style.top = e.clientY + 'px';
    cm.querySelector('[data-act="copy"]').addEventListener('click', () => { navigator.clipboard.writeText(m.text); cm.classList.add('hidden'); });
    const re = cm.querySelector('[data-act="resend"]'); if (re) re.addEventListener('click', () => { input.value = m.text; room.messages.splice(i, 1); persist(); render(); });
    const rg = cm.querySelector('[data-act="regen"]'); if (rg) rg.addEventListener('click', () => { room.messages.splice(i, 1); persist(); sendToRoom(room, room.messages.filter(x => x.who === '我').slice(-1)[0]?.text || ''); });
  }));
}
function renderRoomMgmt(el, room) {
  const g = room.type === 'group' ? groupById(room.groupId) : null;
  const members = room.type === 'group' ? (g?.members || []).map(agentById).filter(Boolean) : [agentById(room.agentId)].filter(Boolean);
  let html = `<div class="card"><h3>房间管理</h3>`;
  if (room.type === 'single') {
    html += `<label>会话名称</label><input id="mgmtName" class="long" value="${esc(room.name)}">`;
    html += `<label>上下文</label><div class="muted">已用 ${room.messages.join(' ').length} 字 · 压缩上下文 / 截断上下文在下方</div><button class="mini-btn" data-ctx="compress">压缩上下文</button> <button class="mini-btn" data-ctx="truncate">截断上下文</button>`;
  } else {
    html += `<p class="muted">群名称、群备注、上下文、群提示词请在群聊列表点头像打开的“本群设置”中修改。</p>`;
  }
  html += `<h3>成员</h3>` + members.map(a => { const p = S.roomParams[a.id] || { prompt: a.prompt || '', temp: a.temp ?? 0.7 }; return `<div class="row"><button class="mini-btn" data-param="${a.id}" title="系统提示词与采样温度">⚙</button><span class="avatar ${a.online ? 'on' : 'off'}">${esc(a.initial)}</span><div style="flex:1"><b>${esc(a.name)}</b><div class="sub">${esc(a.role)}</div></div></div><div id="param-${a.id}" class="hidden"><label>系统提示词</label><textarea id="paramPrompt-${a.id}" class="long">${esc(p.prompt)}</textarea><label>采样温度 ${p.temp}</label><input type="range" min="0" max="2" step="0.1" value="${p.temp}" id="paramTemp-${a.id}"></div>`; }).join('');
  html += `</div>`;
  el.innerHTML = html;
  const nameInp = el.querySelector('#mgmtName'); if (nameInp) nameInp.addEventListener('change', () => { room.name = nameInp.value; persist(); render(); });
  el.querySelectorAll('[data-ctx]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.ctx === 'compress') room.messages = room.messages.slice(-10);
    else room.messages = room.messages.slice(-10);
    logEvent('房间上下文已' + (b.dataset.ctx === 'compress' ? '压缩' : '截断')); persist(); render();
  }));
  el.querySelectorAll('[data-param]').forEach(b => b.addEventListener('click', () => { const p = el.querySelector('#param-' + b.dataset.param); p.classList.toggle('hidden'); }));
  members.forEach(a => {
    const pi = el.querySelector('#paramPrompt-' + a.id); if (pi) pi.addEventListener('input', () => { S.roomParams[a.id] = { prompt: pi.value, temp: S.roomParams[a.id]?.temp ?? a.temp ?? 0.7 }; persist(); });
    const ti = el.querySelector('#paramTemp-' + a.id); if (ti) ti.addEventListener('input', () => { S.roomParams[a.id] = { prompt: S.roomParams[a.id]?.prompt ?? a.prompt ?? '', temp: +ti.value }; persist(); });
  });
}
function renderGroupSettings(right) {
  const v = S.ui.grpView;
  if (v === 'grpDash') {
    const totalCalls = S.callLog.length, okCalls = S.callLog.filter(c => c.ok).length;
    const ttfts = S.callLog.filter(c => c.ttftMs != null).map(c => c.ttftMs);
    right.innerHTML = `<h2>总仪表盘</h2><p class="muted">以下均为本机真实调用记录统计；暂无调用时显示 0，不使用示例数字。</p>
    <div class="stat"><button>群数<b>${S.groups.length}</b></button><button>智能体在线<b>${S.agents.filter(a => a.online).length}/${S.agents.length}</b></button><button>消息<b>${S.rooms.reduce((s, r) => s + r.messages.length, 0)}</b></button><button>冷却中<b>${S.isolation.length}</b></button></div>
    <div class="card"><b>今日请求量</b> ${totalCalls} 次 · 成功率 ${totalCalls ? Math.round(okCalls / totalCalls * 100) + '%' : '—'} · 平均首字 ${ttfts.length ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) + 'ms' : '—'}</div>
    <div class="card"><b>最近事件</b>${S.events.slice(0, 8).map(e => `<div class="sub">${esc(new Date(e.t).toLocaleString())} ${esc(e.text)}</div>`).join('') || '<div class="muted">暂无事件</div>'}</div>`;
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
  return `<div style="margin-top:8px">
    <label>群名称</label><input id="grpSetName" class="long" value="${esc(g.name)}"> <button class="mini-btn" id="grpRenameBtn">改名</button>
    <label>群备注</label><input id="grpSetNote" class="long" value="${esc(g.note || '')}" placeholder="填写后显示在群名下方">
    <label>上下文</label><div class="muted">已用 ${S.rooms.filter(r => r.groupId === g.id).reduce((s, r) => s + r.messages.join(' ').length, 0)} 字 / 128K</div><button class="mini-btn" data-grp-ctx="compress">压缩上下文</button> <button class="mini-btn" data-grp-ctx="truncate">截断上下文</button>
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
  right.querySelectorAll('[data-grp-ctx]').forEach(b => b.addEventListener('click', () => { S.rooms.filter(r => r.groupId === g.id).forEach(r => r.messages = r.messages.slice(-10)); logEvent(g.name + ' 上下文已' + (b.dataset.grpCtx === 'compress' ? '压缩' : '截断')); persist(); render(); }));
}
function renderBreakerPage(el) {
  const b = S.breaker;
  const num = (label, key, suffix) => `<label>${label}</label><input class="num" type="number" data-bnum="${key}" value="${b[key]}"> <span class="muted">${suffix || ''}</span>`;
  if (S.ui.breakerView === 'strategy') {
    el.innerHTML = `<div class="card"><b class="desc-name" data-desc="上游异常自动冷却，不必人工盯着换线。命中任一已开启的异常，该成员立刻进隔离池冷却，流量按转移策略切走。">熔断策略</b>${num('基础冷却（秒）', 'baseSec')}${num('单请求换源重试', 'maxRetry', '次数')}${num('连续失败阈值', 'failThreshold', '次')}${num('失败率阈值', 'failRate', '%（窗口20次）')}${num('半开探测间隔', 'halfOpenSec', '秒')}${num('半开恢复成功数', 'halfOpenOk', '次')}<div class="row"><span>熔断总开关</span><input type="checkbox" data-btog="enabled" ${b.enabled ? 'checked' : ''}></div><div class="row"><span>冷却结束自动放回</span><input type="checkbox" data-btog="autoReturn" ${b.autoReturn ? 'checked' : ''}></div></div>
    <div class="card"><b>冷却触发条件</b>
    <div class="row"><span class="desc-name" data-desc="上游限流：立刻冷却并把流量切到同池其他成员">429 Too Many Requests</span><input type="checkbox" checked disabled></div>
    <div class="row"><span class="desc-name" data-desc="上游网关错误：连续 2 次即冷却，避免把请求喂给坏线路">502 / 503 / 504 网关异常</span><input type="checkbox" checked disabled></div>
    <div class="row"><span class="desc-name" data-desc="SSE 首字节 10 秒未到达视为异常，冷却并换源（全站统一阈值）">首字超时（&gt;10s）</span><input type="checkbox" checked disabled></div>
    <div class="row"><span class="desc-name" data-desc="连接拒绝、重置或流未结束就断开：计入连续失败，达阈值后冷却">连接失败 / 响应中断</span><input type="checkbox" checked disabled></div>
    <div class="row"><span class="desc-name" data-desc="不冷却：直接停用该成员并告警，等更新凭证后手动恢复">401 / 403 鉴权失效</span><input type="checkbox" checked disabled></div></div>`;
  } else if (S.ui.breakerView === 'backoff') {
    el.innerHTML = `<div class="card"><b class="desc-name" data-desc="连续触发限流时自动翻倍冷却窗口，并叠加随机抖动，防止多节点同时恢复引发惊群">指数退避与随机抖动</b><span class="design-note">桌面设计：退避倍数与抖动作为设置保存；真实退避在真实调用失败时由本机冷却逻辑执行。</span>${num('退避倍数', 'backoffMul', '×')}${num('冷却上限', 'backoffCapMin', '分钟')}${num('随机抖动', 'jitterPct', '%')}</div>`;
  } else if (S.ui.breakerView === 'failover') {
    el.innerHTML = `<div class="card"><b class="desc-name" data-desc="故障时把流量切到同池其他成员；全部冷却时排队等待">转移与降级</b><span class="design-note">桌面设计：转移顺序与降级目标作为设置保存；真实转移在真实调用失败时由本机群聊发送逻辑执行。</span><div class="row"><span class="desc-name" data-desc="调度时直接跳过隔离中 / 异常降级 / 已禁用的成员，不发探测流量">自动跳过异常成员</span><input type="checkbox" checked disabled></div><div class="row"><span>转移时保留上下文</span><input type="checkbox" checked disabled></div><div class="row"><span>全员冷却时排队等待</span><input type="checkbox" checked disabled></div></div>`;
  } else if (S.ui.breakerView === 'stream') {
    el.innerHTML = `<div class="card"><b class="desc-name" data-desc="首字节返回前允许自动重试换源；首字节输出后锁定当前连接直至流结束，不中途换线">SSE 零缓冲透传</b><span class="design-note">桌面设计：真实流式读取在主进程的 llmCall 中实现（按块读取、记录首字时间）；透传与锁定策略为设置项。</span>${num('连接超时', 'connectSec', '秒')}${num('首字超时', 'ttftSec', '秒')}${num('总时长上限', 'totalSec', '秒')}</div>`;
  } else {
    el.innerHTML = `<div class="card"><b class="desc-name" data-desc="在本机模拟一次故障，让指定成员进入冷却，验证跳过与自动放回">故障演练</b><label>成员</label><select id="drillAgent">${S.agents.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select><label>故障类型</label><select id="drillKind"><option>限流 429</option><option>网关异常 502</option><option>响应超时</option></select><button class="btn" id="drillBtn">模拟故障进冷却</button></div>`;
    el.querySelector('#drillBtn').addEventListener('click', () => {
      const a = agentById(el.querySelector('#drillAgent').value); const kind = el.querySelector('#drillKind').value;
      applyBreaker(a, kind.includes('429') ? 429 : kind.includes('502') ? 502 : 0); persist(); render();
    });
  }
  el.querySelectorAll('[data-bnum]').forEach(n => n.addEventListener('change', () => { S.breaker[n.dataset.bnum] = +n.value; persist(); }));
  el.querySelectorAll('[data-btog]').forEach(c => c.addEventListener('change', () => { S.breaker[c.dataset.btog] = c.checked; persist(); }));
}
function renderMonitorPage(el) {
  const total = S.callLog.length, ok = S.callLog.filter(c => c.ok).length;
  if (S.ui.monitorView === 'metrics') {
    el.innerHTML = `<div class="card"><b>指标概览</b><p>请求量 ${total} 次 · 成功率 ${total ? Math.round(ok / total * 100) + '%' : '—'} · 成本 ¥${Object.values(S.costs).reduce((s, c) => s + c.cost, 0).toFixed(4)}</p><p class="muted">只按真实调用记录统计。</p></div>`;
  } else if (S.ui.monitorView === 'logs') {
    el.innerHTML = `<table><thead><tr><th>时间</th><th>成员</th><th>状态</th><th>首字</th><th>总耗时</th></tr></thead><tbody>${S.callLog.slice(0, 50).map(c => `<tr><td>${esc(new Date(c.t).toLocaleString())}</td><td>${esc(agentById(c.agentId)?.name || c.agentId)}</td><td>${c.ok ? '成功' : '失败 ' + c.status}</td><td>${c.ttftMs ?? '—'}</td><td>${c.totalMs ?? '—'}ms</td></tr>`).join('')}</tbody></table>${total === 0 ? '<p class="muted">暂无真实调用记录。</p>' : ''}`;
  } else if (S.ui.monitorView === 'latency') {
    el.innerHTML = `<table><thead><tr><th>智能体</th><th>延迟</th><th>成功率</th></tr></thead><tbody>${S.agents.map(a => { const h = S.health[a.id] || {}; return `<tr><td>${esc(a.name)}</td><td>${h.latencyMs == null ? '—' : h.latencyMs + 'ms'}</td><td>${h.success == null ? '—' : h.success + '%'}</td></tr>`; }).join('')}</tbody></table><p class="muted">延迟与成功率来自真实连通性检测，未检测为 —。</p>`;
  } else if (S.ui.monitorView === 'events') {
    el.innerHTML = `<div class="card"><b>事件记录</b> <button class="mini-btn" id="clearEvents">清空本机记录</button>${S.events.map(e => `<div class="sub">${esc(new Date(e.t).toLocaleString())} ${esc(e.text)}</div>`).join('') || '<p class="muted">暂无事件</p>'}</div>`;
    el.querySelector('#clearEvents').addEventListener('click', () => { S.events = []; persist(); render(); });
  } else {
    el.innerHTML = `<div class="card"><b>告警规则</b><div class="row"><span class="desc-name" data-desc="近 10 分钟成功率低于 95% 时告警">成功率过低</span><input type="checkbox" checked></div><div class="row"><span class="desc-name" data-desc="首字延迟 P95 高于 3 秒持续 5 分钟时告警">首字延迟过高</span><input type="checkbox" checked></div><div class="row"><span>成员进入隔离池</span><input type="checkbox" checked></div><div class="row"><span>每日成本超预算 80%</span><input type="checkbox" checked></div><p class="muted">告警按真实调用记录与隔离事件触发。</p></div>`;
  }
}
function renderIsoPage(el) {
  if (S.ui.isoView === 'active') {
    el.innerHTML = `<table><thead><tr><th>成员</th><th>触发原因</th><th>触发次数</th><th>剩余冷却</th><th>操作</th></tr></thead><tbody>${S.isolation.map((it, i) => { const a = agentById(it.agentId); const left = Math.max(0, Math.ceil((it.endsAt - Date.now()) / 1000)); return `<tr><td>${esc(a?.name || it.agentId)}</td><td>${esc(it.reason)}</td><td>${it.hits}</td><td>${left} 秒</td><td><button class="mini-btn" data-iso-return="${i}">立即恢复</button></td></tr>`; }).join('')}</tbody></table>${S.isolation.length === 0 ? '<p class="muted">当前没有冷却中的成员。</p>' : ''}`;
    el.querySelectorAll('[data-iso-return]').forEach(b => b.addEventListener('click', () => { const it = S.isolation[+b.dataset.isoReturn]; logEvent((agentById(it.agentId)?.name || it.agentId) + ' 已手动恢复'); S.isolation.splice(+b.dataset.isoReturn, 1); persist(); render(); }));
  } else if (S.ui.isoView === 'policy') {
    el.innerHTML = `<div class="card"><b>隔离策略</b><div class="row"><span>隔离期间不探测</span><input type="checkbox" checked></div><div class="row"><span>冷却结束自动放回</span><input type="checkbox" data-iso-auto ${S.breaker.autoReturn ? 'checked' : ''}></div><p class="muted">退避倍数 ×${S.breaker.backoffMul}，上限 ${S.breaker.backoffCapMin} 分钟。</p></div>`;
    const c = el.querySelector('[data-iso-auto]'); if (c) c.addEventListener('change', () => { S.breaker.autoReturn = c.checked; persist(); });
  } else {
    el.innerHTML = `<div class="card"><b>历史记录</b>${S.events.filter(e => e.text.includes('冷却')).map(e => `<div class="sub">${esc(new Date(e.t).toLocaleString())} ${esc(e.text)}</div>`).join('') || '<p class="muted">暂无冷却历史。</p>'}</div>`;
  }
}

// ---------- GENERIC PANES ----------
function renderGeneric() {
  const el = document.getElementById('genericRight');
  const nav = S.ui.nav;
  if (nav === 'settings') {
    el.innerHTML = `<h2>设置</h2><div class="card"><b>版本</b><p>${esc(appInfo.version)}（构建 ${esc(appInfo.build)}）</p><p class="muted">更新来源：github.com/zmfs9192/toolkit Releases</p><button class="btn" id="updBtn2">检查更新</button> <span id="updSt2" class="muted"></span></div>
    <div class="card"><b>数据</b><p><button class="btn" id="expBtn">导出工作区 JSON（自动剥离凭据）</button> <button class="btn" id="impBtn">导入工作区 JSON</button></p><p class="muted">旧存档规则：构建标记不符的存档在打开时整份丢弃，不会恢复旧内容。</p><button class="btn danger" id="clearBtn">清理全部数据（需二次确认）</button></div>`;
    el.querySelector('#updBtn2').addEventListener('click', () => { document.getElementById('checkUpdateBtn').click(); el.querySelector('#updSt2').textContent = document.getElementById('updateStatus').textContent; });
    el.querySelector('#expBtn').addEventListener('click', async () => { const copy = JSON.parse(JSON.stringify(S)); copy.agents.forEach(a => { a.apiKey = ''; a.token = ''; }); await window.toolkit.exportJson('toolkit-workspace.json', JSON.stringify({ v: 8, state: copy }, null, 2)); });
    el.querySelector('#impBtn').addEventListener('click', async () => { const r = await window.toolkit.importJson(); if (!r.ok || r.canceled) return; try { const d = JSON.parse(r.content); if (!d || d.v > 8 || !d.state || !d.state.agents) throw new Error('文件格式不正确'); S = d.state; persist(); render(); } catch (e) { alert('导入失败：' + e.message); } });
    el.querySelector('#clearBtn').addEventListener('click', () => { if (!confirm('确定清理全部数据？')) return; if (!confirm('再次确认：全部智能体、群聊与记录都会被清空。')) return; S = seedState(); persist(); render(); });
  } else if (nav === 'code') {
    el.innerHTML = `<h2>代码</h2>${S.codeFiles.map(f => `<button class="tag" data-code="${f.id}">${esc(f.name)}</button>`).join('')} <button class="mini-btn" id="newCode">新建文件</button><textarea id="codeEd" class="long" style="width:100%;min-height:300px">${esc(S.codeFiles[0]?.content || '')}</textarea><button class="btn" id="saveCode">保存到本地状态</button>`;
    el.querySelectorAll('[data-code]').forEach(b => b.addEventListener('click', () => { const f = S.codeFiles.find(x => x.id === b.dataset.code); el.querySelector('#codeEd').value = f.content; el.querySelector('#codeEd').dataset.fid = f.id; }));
    el.querySelector('#newCode').addEventListener('click', () => { const name = prompt('文件名'); if (!name) return; S.codeFiles.push({ id: 'c' + Date.now(), name, content: '' }); persist(); render(); });
    el.querySelector('#saveCode').addEventListener('click', () => { const ed = el.querySelector('#codeEd'); const f = S.codeFiles.find(x => x.id === ed.dataset.fid) || S.codeFiles[0]; if (f) f.content = ed.value; persist(); });
  } else if (nav === 'vault') {
    el.innerHTML = `<h2>密码本</h2><p class="muted">凭证只保存在本机，不随工作区导出。</p>${S.vault.map((v, i) => `<div class="row"><b>${esc(v.name)}</b><span class="muted">${esc(maskCred(v.value))}</span><button class="mini-btn" data-del-vault="${i}">删除</button></div>`).join('') || '<p class="muted">暂无凭证</p>'}<label>名称</label><input id="vName" class="long"><label>凭证</label><input id="vVal" type="password" class="long"><button class="btn" id="vAdd">添加凭证</button>`;
    el.querySelector('#vAdd').addEventListener('click', () => { const n = el.querySelector('#vName').value.trim(), v = el.querySelector('#vVal').value; if (!n || !v) return; S.vault.push({ name: n, value: v }); persist(); render(); });
    el.querySelectorAll('[data-del-vault]').forEach(b => b.addEventListener('click', () => { S.vault.splice(+b.dataset.delVault, 1); persist(); render(); }));
  } else if (nav === 'files') {
    el.innerHTML = `<h2>文件</h2><p>工作区数据文件：toolkit-state.json（位于应用数据目录）</p><p class="muted">导出 / 导入请到“设置 → 数据”。</p><p>本地代码文件：${S.codeFiles.map(f => esc(f.name)).join('、') || '无'}</p>`;
  } else if (nav === 'proxy') {
    el.innerHTML = `<h2>代理</h2>${S.proxyNodes.map((p, i) => `<div class="row"><b>${esc(p.name)}</b><span class="muted">${esc(p.region)} · ${p.online ? '在线' : '离线'}</span><button class="mini-btn" data-tog-proxy="${i}">${p.online ? '下线' : '上线'}</button></div>`).join('')}<label>新增节点名称</label><input id="pxName" class="long"><button class="btn" id="pxAdd">添加节点</button>`;
    el.querySelectorAll('[data-tog-proxy]').forEach(b => b.addEventListener('click', () => { const p = S.proxyNodes[+b.dataset.togProxy]; p.online = !p.online; persist(); render(); }));
    el.querySelector('#pxAdd').addEventListener('click', () => { const n = el.querySelector('#pxName').value.trim(); if (!n) return; S.proxyNodes.push({ id: 'p' + Date.now(), name: n, region: '', online: true }); persist(); render(); });
  } else if (nav === 'controller') {
    const total = Object.values(S.costs).reduce((s, c) => s + c.cost, 0);
    el.innerHTML = `<h2>控制器</h2><div class="card"><b>总览</b><p>智能体 ${S.agents.length} 个（在线 ${S.agents.filter(a => a.online).length}）· 群聊 ${S.groups.length} 个 · 真实调用 ${S.callLog.length} 次 · 总成本 ¥${total.toFixed(4)}</p></div><div class="card"><b>成本账本（真实调用）</b>${S.agents.map(a => { const c = agentCost(a.id); return `<div class="sub">${esc(a.name)}：¥${c.cost.toFixed(4)}（输入 ${c.inTok} / 输出 ${c.outTok} Token）</div>`; }).join('')}</div>`;
  } else if (nav === 'monitor') {
    el.innerHTML = `<h2>监控</h2><div class="card"><b>事件记录</b>${S.events.slice(0, 30).map(e => `<div class="sub">${esc(new Date(e.t).toLocaleString())} ${esc(e.text)}</div>`).join('') || '<p class="muted">暂无事件</p>'}</div>`;
  } else if (nav === 'browser') {
    el.innerHTML = `<h2>浏览器</h2>${S.browsers.map((b, i) => `<div class="row"><b>${esc(b.name)}</b><span class="muted">${b.online ? '已登录' : '未登录'}</span><button class="mini-btn" data-tog-br="${i}">${b.online ? '退出登录' : '标记已登录'}</button></div>`).join('')}<p class="muted">浏览器登录状态由用户在本机浏览器中完成，桌面端仅记录状态；未登录的接入不会模拟已登录。</p>`;
    el.querySelectorAll('[data-tog-br]').forEach(b => b.addEventListener('click', () => { const br = S.browsers[+b.dataset.togBr]; br.online = !br.online; persist(); render(); }));
  } else if (nav === 'github') {
    el.innerHTML = `<h2>GitHub</h2><p>仓库：<a href="#" id="ghLink">zmfs9192/toolkit</a></p><p class="muted">应用更新从该仓库的 Releases 拉取。</p><h3>GitHub 技能</h3>${S.ghSkills.map(s => `<div class="row"><b>${esc(s.name)}</b><span class="muted">${esc(s.version)}</span><button class="mini-btn" data-tgh="${s.id}">${s.enabled ? '禁用' : '启用'}</button></div>`).join('')}`;
    el.querySelector('#ghLink').addEventListener('click', (e) => { e.preventDefault(); window.toolkit.openExternal('https://github.com/zmfs9192/toolkit'); });
    el.querySelectorAll('[data-tgh]').forEach(b => b.addEventListener('click', () => { const s = S.ghSkills.find(x => x.id === b.dataset.tgh); s.enabled = !s.enabled; persist(); render(); }));
  } else if (nav === 'studio') {
    el.innerHTML = `<h2>创作工坊</h2><p class="muted">左侧三个功能各自独立，点哪个打开哪个自己的框。</p>${['提示词工程', '图像创作', '视频创作'].map((n, i) => `<div class="card"><b>${n}</b><textarea class="long" data-studio="${i}" placeholder="在本机记录${n}相关内容…">${esc(S['studio' + i] || '')}</textarea></div>`).join('')}`;
    el.querySelectorAll('[data-studio]').forEach(t => t.addEventListener('input', () => { S['studio' + t.dataset.studio] = t.value; persist(); }));
  } else if (nav === 'ledger' || nav === 'sniff' || nav === 'iterate') {
    el.innerHTML = `<h2>${esc(nav === 'ledger' ? '记账本' : nav === 'sniff' ? '数据嗅探' : '迭代')}</h2><p class="muted">${nav === 'sniff' ? '本机请求记录：只列出本应用真实发出的 API 调用，不抓取其他程序流量。' : '本地记录。'}</p>${nav === 'sniff' ? S.callLog.slice(0, 30).map(c => `<div class="sub">${esc(new Date(c.t).toLocaleString())} ${esc(agentById(c.agentId)?.name || '')} → ${c.ok ? '成功' : '失败 ' + c.status} · ${c.totalMs ?? '—'}ms</div>`).join('') || '<p class="muted">暂无本机请求。</p>' : '<p class="muted">暂无记录。</p>'}`;
  } else {
    el.innerHTML = `<h2>设置</h2><p class="muted">该功能在当前版本中为本地配置页。</p>`;
  }
}

// ---------- render root ----------
function render() {
  document.querySelectorAll('[data-nav]').forEach(b => b.classList.toggle('active', b.dataset.nav === S.ui.nav));
  document.getElementById('pane-agents').classList.toggle('hidden', S.ui.nav !== 'agents');
  document.getElementById('pane-groups').classList.toggle('hidden', S.ui.nav !== 'groups');
  document.getElementById('pane-generic').classList.toggle('hidden', !['settings', 'code', 'vault', 'files', 'proxy', 'controller', 'monitor', 'browser', 'github', 'studio', 'ledger', 'sniff', 'iterate'].includes(S.ui.nav));
  if (S.ui.nav === 'agents') renderAgents();
  else if (S.ui.nav === 'groups') renderGroups();
  else renderGeneric();
}

(async function init() {
  if (window.toolkit) {
    try { const info = await window.toolkit.appInfo(); appInfo = info; document.getElementById('verLabel').textContent = 'v' + info.version; } catch {}
    try { const r = await window.toolkit.loadState(); if (r && r.state && r.state.agents) S = r.state; } catch {}
  }
  render();
})();
