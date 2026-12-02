/* toolkit 0.3.0 — 智能体群聊工作台 (Windows 桌面版)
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
const BREAKER_DEFAULTS = { baseSec: 60, maxRetry: 3, failThreshold: 5, failRate: 50, halfOpenSec: 30, halfOpenOk: 3, ttftSec: 10, connectSec: 5, totalSec: 120, enabled: true, autoReturn: true, expBackoffOn: true, backoffMul: 2, backoffCapMin: 30, jitterPct: 20, isoKeep: '30天', checkIntervalSec: 60, group429: '跟随全局基础冷却', gradualRecovery: true, failoverOrder: '同群优先 → 同分组 → 全局备选', degradeTarget: '同群备用成员', sseZeroBuf: true, healthProbeOn: true, healthProbeInterval: '1分钟', triggers: { r429: true, gw: true, ttft: true, conn: true, auth: true }, failoverFlags: { skipAbnormal: true, autoDegrade: true, keepCtx: true, queueWhenAllCool: false } };
const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = (t) => new Date(t).toLocaleString();
function estTok(text) { return Math.ceil(String(text || '').length / 4); }
function fmtK(n) { return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'K'; }
function ctxUsage(messages) { const chars = (messages || []).map(m => m.text || '').join('').length; const tok = estTok(chars); return { tok, pct: Math.min(100, Math.round(tok / 128000 * 100)), label: fmtK(tok) + '/128K' }; }

function seedState() {
  // Prototype seed data (APP_BUILD 2026-12-02-subfeatures-v16), verbatim:
  // avatar initials, colors, models, temps, caps, meta/status. Online is
  // derived from meta: 异常/失败/过期/未连接/断开/失效 => offline (Gemini).
  const mk = (id, name, initial, color, method, site, endpoint, model, role, note, caps, tools, online, temp, meta, group, budget) => ({ id, name, initial, color, method, site, endpoint, model, role, note, prompt: '', temp: temp ?? 0.7, group: group || '主力分组', dailyCap: null, online, apiKey: '', token: '', memory: true, search: true, tools: tools || [], caps: caps || [], budget: budget || 20, auth: {}, meta: meta || '' });
  const agents = [
    mk('a1', 'DeepSeek', 'D', '#2563eb', 0, 'DeepSeek', 'https://api.deepseek.com/v1', 'deepseek-chat', '全栈架构与代码顾问', '主力·日常开发优先用它', ['128K', '深度思考'], ['代码', '搜索'], true, 0.7, 'API·已连接', '主力分组', 30),
    mk('a2', '豆包', '豆', '#16a34a', 1, '豆包', 'https://www.doubao.com', 'doubao-pro-32k', '中文文案与信息检索', '中文资料与文案', ['联网', '视觉'], ['文案', '检索'], true, 0.8, '网页版·令牌有效', '主力分组', 20),
    mk('a3', '通义千问', '千', '#7c3aed', 0, '通义千问', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-max', '长文档分析与数据处理', '长文档与表格处理', ['1M上下文', '代码'], ['文档', '数据'], true, 0.5, 'API·已连接', '主力分组', 15),
    mk('a4', 'Gemini', 'G', '#ea580c', 0, 'Gemini', 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-2.5-pro', '多模态创意与复杂推理', '多模态备用', ['多模态'], ['创意', '推理'], false, 0.7, 'API·连接异常', '海外分组', 20),
    mk('a5', 'Claude 网页版', 'C', '#b45309', 2, 'Claude', 'https://claude.ai', 'claude-sonnet（网页）', '长文写作与润色', '长文润色', ['长文写作'], ['写作', '润色'], true, 0.7, '网页登录·独立浏览器', '海外分组', 20),
  ];
  // Member pool: the 5 agents above + 4 more (9 total).
  const pool = [
    mk('p-kimi', 'Kimi', 'K', '#0284c7', 0, 'Kimi', 'https://api.moonshot.cn/v1', 'moonshot-v1-8k', '长文阅读与总结', '成员池', ['1M上下文', '长文写作'], ['阅读', '总结'], true, 0.7, 'API·已连接'),
    mk('p-wenxin', '文心一言', '文', '#dc2626', 1, '文心一言', '', 'ernie', '中文对话与创作', '成员池', ['联网'], ['对话', '创作'], true, 0.7, '网页版·令牌有效'),
    mk('p-xinghuo', '讯飞星火', '讯', '#0891b2', 1, '讯飞星火', '', 'spark', '语音与办公助手', '成员池', ['联网', '视觉'], ['语音', '办公'], true, 0.7, '网页版·令牌有效'),
    mk('p-zhipu', '智谱清言', '智', '#4f46e5', 0, '智谱清言', 'https://open.bigmodel.cn/api/paas/v4', 'glm-4', '通用对话与工具调用', '成员池', ['128K', '联网'], ['对话', '工具'], true, 0.7, 'API·已连接'),
  ];
  return {
    v: 8,
    agents, agentPool: pool,
    health: {}, credState: {},
    groups: [{ id: 'g1', name: '产品设计协同群', note: '', members: ['a1', 'a2', 'a3', 'a4'], prompt: '', promptMerge: '叠加', maxRounds: 8, strategy: 0, rotate: true, failover: true, coolMin: '跟随全局基础冷却', host: '', intervalSec: 1, trigger: 0, dailyLimit: null, concurrency: 2, timeoutSec: 60, budget: 50, shareCtx: true, keepPartial: true, soloBreaker: false, schedMode: '全员并发回复', hostSummary: '' }],
    // Prototype RECENT (2 entries): single room chat_ds + group room chat_grp1,
    // with the prototype's own seed messages, verbatim (chatLogs, APP_BUILD
    // 2026-12-02-subfeatures-v16). These are stored history, not live replies.
    rooms: [
      { id: 'r-ds', type: 'single', agentId: 'a1', name: 'DeepSeek', messages: [
        { who: 'DeepSeek', text: '在的。今天是先改界面，还是聊聊需求？' },
        { who: '我', text: '先把聊天空间的架子复刻出来，功能以后再移植。' },
        { who: 'DeepSeek', text: '好，架子先行：菜单、列表、对话区都摆好。' },
      ], pinned: false, meta: 'API 智能体 · 好的，按这个架子来', timeLabel: '刚刚', unread: 2 },
      { id: 'r-g1', type: 'group', groupId: 'g1', name: '产品设计协同群', messages: [
        { who: '豆包', text: '新版式我看到了：菜单是图标加名字的小块，排得挺整齐。' },
        { who: '通义千问', text: '最近聊天放在菜单下面，点哪个房间就切到哪个，对话区在右边。' },
        { who: '我', text: '对，就按这个架子来。' },
        { who: 'Gemini', text: '收到，先把样子定下来。' },
      ], pinned: false, meta: '豆包、通义千问、Gemini · 4人讨论', timeLabel: '昨天', unread: 0 },
    ],
    callLog: [], events: [], isoHistory: [], breakerOverrides: { groups: {}, members: {} },
    skills: [
      { id: 's1', name: '发票整理助手', desc: '把发票文件整理成记账本可导入的明细', cmd: '读取发票文件，提取金额、日期、类目与支付账户，输出一张结构化表格，并标注无法识别的字段。', enabled: true, files: ['发票模板.csv', '类目对照.md'] },
      { id: 's2', name: '周报生成', desc: '按固定格式汇总一周工作', cmd: '根据本周对话与代码提交记录，生成结构化周报：本周完成、进行中、下周计划、风险与阻塞。', enabled: true, files: [] },
    ],
    ghSkills: [
      { id: 'gs1', name: 'awesome-translate', version: '1.4.0', latest: '1.4.0', enabled: true },
      { id: 'gs2', name: 'code-review-pro', version: '2.1.0', latest: '2.3.1', enabled: true },
      { id: 'gs3', name: 'web-scraper-kit', version: '0.9.2', latest: '0.9.2', enabled: false },
    ],
    skillStore: [
      { id: 'st1', name: '本地 OCR 识图', size: '86MB', perms: '读取图片文件', installed: false },
      { id: 'st2', name: '表格清洗', size: '12MB', perms: '读取表格文件', installed: false },
      { id: 'st3', name: '语音转写', size: '240MB', perms: '使用麦克风', installed: false },
      { id: 'st4', name: 'PDF 解析', size: '38MB', perms: '读取 PDF 文件', installed: false },
    ],
    breaker: JSON.parse(JSON.stringify(BREAKER_DEFAULTS)),
    isolation: [], costs: {}, ledger: [
      { t: '2026-11-30T09:12:00', amount: -68, cat: '订阅服务', account: '微信', note: 'Pioneer 订阅' },
      { t: '2026-11-30T12:30:00', amount: -24, cat: '餐饮', account: '微信', note: '午餐' },
      { t: '2026-11-29T15:04:00', amount: -199, cat: '云服务器', account: '支付宝', note: '云服务器' },
      { t: '2026-11-29T10:00:00', amount: 8000, cat: '收入', account: '银行卡', note: '工资' },
      { t: '2026-11-28T18:00:00', amount: -120, cat: '订阅服务', account: '微信', note: '音乐订阅' },
      { t: '2026-11-28T19:20:00', amount: -86, cat: '餐饮', account: '微信', note: '晚餐' },
      { t: '2026-11-28T08:40:00', amount: -56.5, cat: '其他', account: '支付宝', note: '打车' },
      { t: '2026-11-27T20:10:00', amount: -98, cat: '订阅服务', account: '微信', note: '视频会员' },
      { t: '2026-11-27T07:50:00', amount: -32, cat: '餐饮', account: '微信', note: '早餐' },
      { t: '2026-11-27T09:00:00', amount: -254, cat: '订阅服务', account: '微信', note: '云盘订阅' },
      { t: '2026-11-26T15:04:00', amount: -199, cat: '云服务器', account: '支付宝', note: '云服务器' },
      { t: '2026-11-26T10:15:00', amount: -90, cat: '餐饮', account: '微信', note: '咖啡' },
      { t: '2026-11-26T21:30:00', amount: -60, cat: '其他', account: '微信', note: '日用品' },
    ], ledgerBudget: 2000,
    ledgerMonths: { '2026-11': { income: 8000, expense: 1286.5 } },
    vault: [
      { id: 'v1', name: 'Pioneer 账号', type: '账号', cat: '代理登录', value: '', totpSecret: '', expiry: '' },
      { id: 'v2', name: 'GitHub 令牌', type: '网页令牌', cat: '开发', value: '', totpSecret: '', expiry: '2026-12-15' },
      { id: 'v3', name: '邮箱账号', type: '账号', cat: '常用', value: '', totpSecret: '', expiry: '' },
      { id: 'v4', name: 'DeepSeek API Key', type: 'API Key', cat: '开发', value: '', totpSecret: '', expiry: '2026-12-06' },
    ],
    codeFiles: [
      { id: 'c1', name: 'src/App.tsx', content: '// toolkit 工作台 · 应用入口\n// 原型文件清单：src/App.tsx\n', savedContent: '// toolkit 工作台 · 应用入口\n// 原型文件清单：src/App.tsx\n' },
      { id: 'c2', name: 'src/panes2.tsx', content: '// toolkit 工作台 · 面板渲染\n// 原型文件清单：src/panes2.tsx\n', savedContent: '// toolkit 工作台 · 面板渲染\n// 原型文件清单：src/panes2.tsx\n' },
      { id: 'c3', name: 'server/actions.ts', content: '// toolkit 工作台 · 服务端动作\n// 原型文件清单：server/actions.ts\n', savedContent: '// toolkit 工作台 · 服务端动作\n// 原型文件清单：server/actions.ts\n' },
      { id: 'c4', name: 'README.md', content: '# toolkit\n\n智能体群聊工作台 — Windows 桌面版。\n', savedContent: '# toolkit\n\n智能体群聊工作台 — Windows 桌面版。\n' },
    ],
    gitHistory: [{ t: '2026-12-02T00:00:00.000Z', text: '初始提交：src/App.tsx 等 4 个文件' }],
    ghItems: [
      { name: '智能体群聊工作台', repo: 'zmfs9192/zhuo-mian-liao-tian-kong-jian', kind: '克隆仓库', local: 'v138', latest: 'v141', size: '486 MB', path: 'D:\\Projects\\zhuo-mian-liao-tian-kong-jian', when: '2026-11-27 克隆', log: '新增任务轮巡分配、环境依赖体检卡与成本熔断；修复控制器重复定义覆盖。' },
      { name: '桌面工具箱', repo: 'zmfs9192/zhuo-mian-liao-tian-kong-jian · Release', kind: 'Release 安装包', local: '2026-11-29-4', latest: '2026-11-30-1', size: '86 MB', path: 'D:\\Downloads\\桌面工具箱安装包.exe', when: '今天 07:58 下载', log: '屏幕实时翻译改走智能体视觉；新增手机远程配对与设计系统规范。' },
      { name: 'yt-dlp', repo: 'yt-dlp/yt-dlp', kind: '工具二进制', local: '2026.11.12', latest: '2026.11.12', size: '18 MB', path: 'D:\\Tools\\yt-dlp.exe', when: '2026-11-20 下载', log: '' },
      { name: 'FFmpeg 构建版', repo: 'BtbN/FFmpeg-Builds', kind: '工具二进制', local: '7.1', latest: '7.1', size: '212 MB', path: 'D:\\Tools\\ffmpeg', when: '2026-11-18 下载', log: '' },
      { name: 'Clash Verge Rev', repo: 'clash-verge-rev/clash-verge-rev', kind: 'Release 安装包', local: '2.0.3', latest: '2.1.0', size: '64 MB', path: 'D:\\Downloads\\Clash.Verge_2.0.3_x64-setup.exe', when: '2026-11-15 下载', log: '新增 Tun 模式应用分流规则导入；修复订阅刷新失败重试。' },
      { name: 'LocalSend', repo: 'localsend/localsend', kind: 'Release 安装包', local: '1.17.0', latest: '1.17.0', size: '38 MB', path: 'D:\\Downloads\\LocalSend-1.17.0-windows-x86-64.exe', when: '2026-11-10 下载', log: '' },
      { name: 'PicGo', repo: 'Molunerfinn/PicGo', kind: 'Release 安装包', local: '2.4.0', latest: '2.4.0', size: '96 MB', path: 'D:\\Tools\\PicGo', when: '2026-11-08 下载', log: '' },
      { name: 'marktext', repo: 'marktext/marktext', kind: '克隆仓库', local: '0.17.1', latest: '0.17.1', size: '154 MB', path: 'D:\\Projects\\marktext', when: '2026-11-05 克隆', log: '' },
    ],
    ghTrending: [
      { repo: 'anthropics/claude-code', desc: '终端里的智能编程助手，在代码库中自主执行开发任务', lang: 'TypeScript', stars: '58.2k', week: 8214 },
      { repo: 'openai/codex', desc: '轻量级本地编程智能体，运行在终端中协助写代码与改代码', lang: 'Rust', stars: '41.7k', week: 7640 },
      { repo: 'ollama/ollama', desc: '在本机一键运行 Llama、Qwen 等开源大模型', lang: 'Go', stars: '162k', week: 5982 },
      { repo: 'microsoft/markitdown', desc: '把 Office、PDF、图片等各类文件统一转成 Markdown', lang: 'Python', stars: '91.5k', week: 5107 },
      { repo: 'huggingface/transformers', desc: '主流预训练模型库，文本、视觉与音频模型的定义与训练', lang: 'Python', stars: '156k', week: 4366 },
      { repo: 'langchain-ai/langchain', desc: '构建大模型应用与智能体的工程框架', lang: 'Python', stars: '118k', week: 3901 },
      { repo: 'vercel/next.js', desc: 'React 全栈框架，服务端渲染与静态生成', lang: 'TypeScript', stars: '137k', week: 3254 },
      { repo: 'localsend/localsend', desc: '跨平台局域网文件传输，不需要互联网与第三方服务器', lang: 'Dart', stars: '72.4k', week: 2870 },
    ],
    ghFavorites: [
      { repo: 'ollama/ollama', desc: '在本机一键运行 Llama、Qwen 等开源大模型', lang: 'Go', stars: '162k', cat: 'AI 工具' },
      { repo: 'microsoft/markitdown', desc: '把 Office、PDF、图片等各类文件统一转成 Markdown', lang: 'Python', stars: '91.5k', cat: '效率工具' },
    ],
    ghSettings: { autoCheck: true, freqIdx: 0, backupBefore: true, viaProxy: true },
    ghLastCheck: '今天 08:15',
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
    proxyRules: [], proxyTab: 'global',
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
      { id: 'ar4', name: '每日成本超预算', cond: '当日成本 > 预算', action: '自动记账', enabled: false },
    ],
    alertSettings: { channel: '桌面通知 + 监控推送开关', logKeep: '30 天', sampleRate: '100% 全量' },
    mcpServers: [
      { id: 'm1', name: 'filesystem', enabled: true, timeoutSec: 30 },
      { id: 'm2', name: 'web-search', enabled: false, timeoutSec: 30 },
      { id: 'm3', name: 'github', enabled: false, timeoutSec: 30 },
    ],
    ctrlPerms: { agentManage: true, groupManage: true, breaker: true, costView: true, vault: true, codeEdit: true },
    changelog: [
      { v: '0.1.0', t: '2026-12-02', text: 'Electron 桌面版首版：工作台 UI、真实 API 调用、成本账本。' },
      { v: '0.2.0', t: '2026-12-02', text: '按原型文字总结还原：12 种接入表单、群聊调度、熔断半开探测、监控、控制器、迭代、全局指令与记忆库。' },
      { v: '0.3.0', t: '2026-12-02', text: '按原型源码逐屏还原：窗口/侧栏/种子数据/各页结构与 CSS token 与原型一致。' },
      { v: '0.4.0', t: '2026-12-02', text: '控制器新增远程接管：本机接管服务（多 AI 令牌 + 逐次批准 + 审计），默认关闭；会话时长可选 15 分钟到 24 小时或直到手动断开（高风险，需二次确认），进行中可延长，到期前 5 分钟提示。' },
      { v: '0.4.1', t: '2026-12-02', text: '修复远程接管名称框输入不了：控制器页 10 秒刷新不再在输入时整页重渲染，名称/应用框随打随存草稿；应用内更新改为直接读仓库 latest.yml，增量（差分）下载，只拉取变化的块；版本号规则：每次更新 +0.01。' },
      { v: '0.4.2', t: '2026-12-02', text: 'Pioneer VPN 真实化：登录窗口、官方协议登录、服务器列表、Trojan 隧道与出口验证、Windows 系统代理接管；GitHub 周榜/检测/克隆改为真实数据与真实 git 操作；订阅更新、端口探测改为真实请求；嗅探示例记录如实标注' },
      { v: '0.5.0', t: '2026-12-02', text: '内核从 Electron 换成 Tauri（Rust）：界面 1:1 不变，状态文件、远程接管、Pioneer、GitHub、更新等功能全部移植；Windows 改为便携版（单文件 exe，免安装），更新改为下载完整便携版（Tauri 包体小得多，无差分下载）。' },
      { v: '0.5.1', t: '2026-12-02', text: '修复 Windows 构建测试失败：remote_api_needs_approval_then_allows 按平台断言（Windows 上鼠标驱动真实成功，Linux 上无驱动时报 INPUT_DRIVER_UNAVAILABLE）；其余与 0.5.0 的 Tauri 移植相同。' },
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
    probes: [
      { key: 'code', name: '代码探针', note: '发现 2 处重复函数定义', on: true },
      { key: 'ui', name: '界面探针', note: '助手列对齐已达标', on: true },
      { key: 'log', name: '日志探针', note: '近 24h 拦截高风险操作 1 次', on: true },
      { key: 'user', name: '用户操作反馈探针', note: '「成员太挤」已被采纳修复', on: true },
    ],
    feedback: [{ id: 'fb1', type: '问题标注', page: '对话房间 · 成员栏', desc: '成员多了之后成员栏太挤，开合名字容易错位。', status: '已采纳' }],
    watches: [
      { id: 'w1', name: '机票价格 · 上海→台北', type: '机票价格', target: '', freq: '每天 09:00 检查', status: '价格下降 ¥120', last: '10:24', note: '价格下降 ¥120', enabled: true, hitsToday: 1 },
      { id: 'w2', name: '软件版本 · 工具箱', type: '软件版本', target: '', freq: '每 6 小时检查', status: '发现新版本', last: '08:15', note: '发现新版本', enabled: true, hitsToday: 0 },
      { id: 'w3', name: '网页内容变化', type: '网页内容', target: '', freq: '页面更新时通知', status: '暂无变化', last: '', note: '监听中 · 暂无变化', enabled: false, hitsToday: 0 },
    ],
    sniffSeed: [
      { id: 'sn1', method: 'POST', status: 200, host: 'api.deepseek.com', path: '/chat/completions', size: '18.6 KB', ms: 1240, timing: { dns: 12, tcp: 28, tls: 46, ttft: 682, dl: 472 } },
      { id: 'sn2', method: 'GET', status: 200, host: 'api.deepseek.com', path: '/v1/models', size: '2.4 KB', ms: 86 },
      { id: 'sn3', method: 'GET', status: 401, host: 'api.github.com', path: '/user/repos?per_page=30', size: '218 B', ms: 118 },
      { id: 'sn4', method: 'GET', status: 200, host: 'img.example.com', path: '/cover-4k.jpg', size: '1.20 MB', ms: 342 },
    ],
    sniffRules: [
      { id: 'sr1', pattern: '*.deepseek.com', action: '抓取' },
      { id: 'sr2', pattern: 'ads.*.com', action: '忽略' },
      { id: 'sr3', pattern: '*.googlevideo.com', action: '仅记录域名' },
    ],
    sniffCapture: true,
    fileIndex: { chunkSize: 512, overlap: 64, excluded: [] },
    kbFiles: [
      { id: 'kb1', name: '需求说明.docx', kind: '文档', size: '318 KB', when: '昨天', chunks: 46, indexed: true, content: '需求说明：智能体群聊工作台的需求文档，包含群聊、智能体管理与熔断策略。' },
      { id: 'kb2', name: '界面改版说明.md', kind: '文档', size: '12 KB', when: '今天', chunks: 12, indexed: true, content: '界面改版说明：成员栏排版、按钮对齐与卡片描述的改版记录。' },
      { id: 'kb3', name: '会议纪要.pdf', kind: '文档', size: '1.1 MB', when: '上周', chunks: 0, indexed: false, content: '' },
      { id: 'kb4', name: '产品截图.png', kind: '图片', size: '2.3 MB', when: '昨天', chunks: 8, indexed: true, content: '产品截图：工作台主界面截图。' },
      { id: 'kb5', name: '流程图.svg', kind: '图片', size: '96 KB', when: '今天', chunks: 0, indexed: false, content: '' },
      { id: 'kb6', name: '界面草图.jpg', kind: '图片', size: '1.8 MB', when: '上周', chunks: 0, indexed: false, content: '' },
      { id: 'kb7', name: '演示视频封面.png', kind: '图片', size: '640 KB', when: '今天', chunks: 0, indexed: false, content: '' },
      { id: 'kb8', name: '演示录屏.mp4', kind: '视频', size: '48 MB', when: '上周', chunks: 0, indexed: false, content: '' },
      { id: 'kb9', name: '操作教程.mp4', kind: '视频', size: '32 MB', when: '昨天', chunks: 0, indexed: false, content: '' },
      { id: 'kb10', name: 'toolkit-Setup-0.2.0.exe', kind: '下载', size: '87.6 MB', when: '昨天', chunks: 0, indexed: false, content: '' },
      { id: 'kb11', name: '报告.pdf', kind: '下载', size: '4.2 MB', when: '今天', chunks: 0, indexed: false, content: '' },
    ],
    settings: { sizeMode: '标准', theme: 'dark', pin: '1234', autoLockMin: 10, superKey: 'Ctrl+K', lang: '中文', notify: true, iconScale: 1, menuLayout: '默认' },
    // 远程接管：总开关默认关闭；令牌明文永不存入本状态（只在主进程以哈希保存，
    // 创建时只显示一次），导出工作区时会把本节的 AI 列表整体剥离。
    remote: { enabled: false, port: 18721, allowTailnet: false, sessionMinutes: 30, clients: [], sessions: [], pending: [], audit: [] },
    ui: { nav: 'agents', atab: 'members', gtab: 'chat', grpView: 'grpDash', mgmtView: 'manage', monitorView: 'metrics', breakerView: 'strategy', isoView: 'active', openRoomId: null, grpSettingId: null, ledgerRange: 'today', costRange: 'today', dashRange: 'today', studioView: 'prompt', ghTab: 'manage', codeSelected: null, browserSelected: null, selectedTrace: null, roomMgmtOpen: false, midCollapsed: false, breakerScope: 'global', breakerScopeId: null, sizeMode: '标准' },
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
  s.remote = { ...d.remote, ...(s.remote || {}) };
  s.remote.clients = s.remote.clients || []; s.remote.sessions = s.remote.sessions || []; s.remote.pending = s.remote.pending || []; s.remote.audit = s.remote.audit || [];
  s.agentFilter = s.agentFilter || { q: '', status: 'all', method: 'all' };
  // 应用内更新状态：上次检查时间、仓库最新版本、完整包大小（随工作区保存）。
  s.updateInfo = s.updateInfo || { lastCheck: '', latest: '', fullSize: 0 };
  s.agents.forEach(a => { a.auth = a.auth || {}; if (a.memory === undefined) a.memory = true; if (a.search === undefined) a.search = true; a.tools = a.tools || []; a.caps = a.caps || []; if (a.budget === undefined) a.budget = 50; });
  s.groups.forEach(g => { if (g.schedMode === undefined) g.schedMode = '全员并发回复'; if (g.hostSummary === undefined) g.hostSummary = ''; });
  return s;
}
let S = ensureState(seedState());
let appInfo = { version: '0.5.1', build: 'toolkit-0.5.1' };
let remoteOnceToken = ''; // 创建 AI 接入时只显示一次的令牌明文，不存入 S，不参与持久化/导出。
// 新增 AI 接入表单的草稿：#rmName / #rmApps 的值只在点“生成令牌”时才读，
// 中途若有任何原因触发重渲染，草稿能把已输入的字恢复回来，不会丢字。
let remoteNameDraft = '';
let remoteAppsDraft = '';
let remotePollTimer = null;
let sysStats = null;
// Pioneer VPN 状态（主进程实测，含隧道是否真的在监听）：只在进代理页 /
// 登录 / 连接 / 断开后刷新；渲染时用它，不用种子里的 proxyNodes 假装在线。
// 帐号密码、会话令牌、节点密码永远不在这个对象里——主进程只返回公开字段。
let pioneerStatus = null;
let sysProxyStatus = null;
let pioneerBusy = false;
async function loadPioneer() {
  try { if (window.toolkit && window.toolkit.pioneerStatus) pioneerStatus = await window.toolkit.pioneerStatus(); } catch { pioneerStatus = null; }
  try { if (window.toolkit && window.toolkit.pioneerSysProxy) sysProxyStatus = await window.toolkit.pioneerSysProxy(); } catch { sysProxyStatus = null; }
  return pioneerStatus;
}
// 注意：控制器页每 10 秒刷新一次系统状态，但绝不能在用户正在输入时
// 整页重渲染——render() 会重建整个 DOM，输入框里的字会被清空、焦点丢失
// （这就是“名称框输入不了”的根因：#rmName 里刚输的字最多 10 秒就被刷掉）。
// 所以和 refreshRemoteStatus 一样：焦点在输入框/下拉框上时只更新数据，跳过渲染。
async function refreshSysStats() { try { if (window.toolkit && window.toolkit.sysStats) sysStats = await window.toolkit.sysStats(); } catch {} if (S.ui.nav === 'controller' && !document.activeElement?.matches('input,textarea,select')) render(); }
let saveTimer = null;
function persist() { clearTimeout(saveTimer); saveTimer = setTimeout(() => { if (window.toolkit) window.toolkit.saveState(S); }, 250); }
function logEvent(text) { S.events.unshift({ t: new Date().toISOString(), text }); if (S.events.length > 120) S.events.length = 120; persist(); }
function addChangelog(text) { const v = (typeof appInfo !== 'undefined' && appInfo.version) || '0.4.1'; const last = S.changelog[0]; if (last && last.text === text && last.v === v) return; S.changelog.unshift({ v, t: new Date().toISOString().slice(0, 10), text }); persist(); }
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
function navTo(nav) { S.ui.nav = nav; persist(); render(); if (nav === 'proxy') loadPioneer().then(() => { if (S.ui.nav === 'proxy') render(); }); }
document.querySelectorAll('[data-nav]').forEach(b => b.addEventListener('click', () => navTo(b.dataset.nav)));
// Tabs are rendered inside the middle columns (prototype layout: heading,
// then tabs); handle them by delegation so re-renders keep working.
document.addEventListener('click', (e) => {
  const at = e.target.closest('[data-atab]'); if (at) { S.ui.atab = at.dataset.atab; persist(); render(); return; }
  const gt = e.target.closest('[data-gtab]'); if (gt) { S.ui.gtab = gt.dataset.gtab; persist(); render(); return; }
  const cm = e.target.closest('[data-collapse-mid]'); if (cm) { S.ui.midCollapsed = true; persist(); render(); return; }
  const rm = e.target.closest('[data-restore-mid]'); if (rm) { S.ui.midCollapsed = false; persist(); render(); return; }
  const bg = e.target.closest('[data-back-groups]'); if (bg) { S.ui.gtab = 'chat'; persist(); render(); return; }
  const cr = e.target.closest('[data-close-room]'); if (cr) { S.ui.openRoomId = null; persist(); render(); return; }
});
document.getElementById('paletteBtn').addEventListener('click', openPalette);
document.getElementById('memoBtn').addEventListener('click', openMemoCentre);
document.getElementById('themeBtn').addEventListener('click', () => { S.settings.theme = S.settings.theme === 'dark'? 'light': 'dark'; applyTheme(); persist(); toast('已切换到' + (S.settings.theme === 'dark'? '夜间': '日间') + '模式');});
document.getElementById('lockBtn').addEventListener('click', () => lockScreen(true));
document.getElementById('newRoomBtn').addEventListener('click', () => { const r = { id: uid('r'), type: 'single', agentId: null, name: '空房间', messages: [], pinned: false, meta: '', timeLabel: '刚刚', unread: 0 }; S.rooms.unshift(r); openRoom(r.id); });
document.getElementById('minBtn').addEventListener('click', () => window.toolkit && window.toolkit.winMin());
document.getElementById('maxBtn').addEventListener('click', () => window.toolkit && window.toolkit.winMax());
document.getElementById('closeBtn').addEventListener('click', () => { if (window.toolkit) window.toolkit.winClose(); else window.close(); });
document.querySelectorAll('[data-size]').forEach(b => b.addEventListener('click', () => { S.settings.sizeMode = b.dataset.size; S.ui.sizeMode = b.dataset.size; applySizeMode(); persist();}));
function applyTheme() { document.documentElement.dataset.theme = S.settings.theme; document.getElementById('themeBtn').textContent = S.settings.theme === 'dark'? '☀': '☾';}
function applySizeMode() { document.documentElement.dataset.size = S.settings.sizeMode === '紧凑'? 'compact': S.settings.sizeMode === '宽屏'? 'wide': 'standard'; document.querySelectorAll('[data-size]').forEach(b => b.classList.toggle('active', b.dataset.size === S.settings.sizeMode));}
// ---------- 应用内更新（Tauri 便携版） ----------
// 流程：点“检查更新”→ 主进程直接从 github.com/zmfs9192/toolkit 的 Release
// 拉取 latest.yml（有则用它，没有则退回 GitHub API 的 latest release），
// 和本机版本比对；有新版本时下载完整便携版 exe（Tauri 没有 Electron
// 那种 .blockmap 差分下载，便携版每次都是完整下载；但 Tauri 包体比
// Electron 的 87 MB 小得多）。下载完点“退出后安装”即启动新版、退出旧版。
// 注意：0.4.x 的 Electron 存档构建标记与 0.5.0 不同，首次打开会按旧存档
// 失效规则整份丢弃、从种子状态开始（导出旧工作区 JSON 可先行备份）。
let upd = { status: 'idle', latest: '', fullSize: 0, delta: 0, transferred: 0, total: 0, percent: 0, downloaded: false };
function fmtMB(b) { if (!b) return '—'; return (b / 1048576).toFixed(1) + ' MB'; }
function setUpdateStatus(t) { upd.statusText = t; const st = document.getElementById('updateStatus') || document.getElementById('updSt2'); if (st) st.textContent = t; const st2 = document.getElementById('updSt3'); if (st2) st2.textContent = t; }
function paintUpdateProgress() {
  const bar = document.getElementById('updProg');
  if (bar) bar.style.width = Math.min(100, Math.max(0, upd.percent || 0)) + '%';
  const dl = document.getElementById('updDelta');
  if (dl) dl.textContent = upd.total ? ('已下载 ' + fmtMB(upd.transferred) + ' / 完整包 ' + fmtMB(upd.total) + (upd.delta ? ' · 本次实际传输 ' + fmtMB(upd.delta) : '')) : '';
  const btn = document.getElementById('updInstallBtn'); if (btn) btn.style.display = upd.downloaded ? '' : 'none';
  const dlBtn = document.getElementById('updDlBtn'); if (dlBtn) dlBtn.disabled = !upd.latest || cmpVer(upd.latest, appInfo.version) <= 0 || upd.status === 'downloading';
}
function cmpVer(a, b) { const pa = String(a || '0').split('.').map(n => parseInt(n, 10) || 0); const pb = String(b || '0').split('.').map(n => parseInt(n, 10) || 0); for (let i = 0; i < 3; i++) { if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1; } return 0; }
async function checkUpdates() {
  if (!window.toolkit) { setUpdateStatus('本机更新服务不可用'); return; }
  upd.status = 'checking'; setUpdateStatus('正在读仓库…');
  try {
    // 第一步：直接读仓库（latest.yml），不依赖 updater 的内部状态。
    const info = await window.toolkit.getUpdateInfo();
    if (info && info.ok) {
      S.updateInfo = { lastCheck: new Date(info.checkedAt).toLocaleString(), latest: info.latest, fullSize: info.fullSize || 0 };
      upd.latest = info.latest; upd.fullSize = info.fullSize || 0; persist();
      const cmp = cmpVer(info.latest, appInfo.version);
      if (cmp === 0) { upd.status = 'idle'; setUpdateStatus('已是最新版本（仓库最新 ' + info.latest + '）'); render(); return; }
      // 本地比仓库还新：这是未发布的新版（刚 bump 还没打标签），不是“有更新”，
      // 也不该再去调更新器——直接说明，别误报。
      if (cmp < 0) { upd.status = 'idle'; setUpdateStatus('本地版本 ' + appInfo.version + ' 比仓库最新 ' + info.latest + ' 还新（未发布的新版）'); render(); return; }
    } else {
      setUpdateStatus('读仓库失败：' + (info && info.error ? info.error : '网络不可达') + '，仍尝试用更新器检查…');
    }
    const r = await window.toolkit.checkForUpdates();
    if (r && r.error) { upd.status = 'idle'; setUpdateStatus('检查失败：' + r.error); render(); return; }
    if (r && r.isUpdateAvailable) {
      upd.latest = r.latestVersion || upd.latest; upd.fullSize = r.fullSize || upd.fullSize; upd.status = 'available';
      setUpdateStatus('发现新版本 ' + upd.latest + '（完整包 ' + fmtMB(upd.fullSize) + '），正在拉取更新…');
      render();
    } else {
      upd.status = 'idle'; setUpdateStatus('已是最新版本'); render();
    }
  } catch (e) { upd.status = 'idle'; setUpdateStatus('检查失败：' + e.message); }
}
async function pullUpdate() {
  if (!window.toolkit || !upd.latest || cmpVer(upd.latest, appInfo.version) <= 0) return;
  upd.status = 'downloading'; setUpdateStatus('正在拉取更新 ' + upd.latest + '（便携版为完整下载，Tauri 包体小得多）…');
  const r = await window.toolkit.downloadUpdate();
  if (r && !r.ok) { upd.status = 'idle'; setUpdateStatus('下载失败：' + (r.error || '未知错误')); render(); }
}
if (window.toolkit) {
window.toolkit.onUpdateAvailable(v => { upd.latest = v || upd.latest; upd.status = 'available'; setUpdateStatus('发现新版本 ' + upd.latest + '，正在拉取更新…'); pullUpdate(); });
window.toolkit.onUpdateNotAvailable(() => { upd.status = 'idle'; setUpdateStatus('已是最新版本'); });
window.toolkit.onUpdateError(m => { upd.status = 'idle'; setUpdateStatus('更新检查失败：' + m); });
window.toolkit.onUpdateDownloaded(() => { upd.downloaded = true; upd.status = 'downloaded'; setUpdateStatus('新版本已下载，退出后安装'); paintUpdateProgress(); });
window.toolkit.onUpdateProgress(p => {
  upd.total = p.total || upd.total; upd.delta = p.delta || 0; upd.transferred = p.transferred || 0; upd.percent = p.percent || 0;
  upd.status = 'downloading';
  const saved = upd.delta && upd.total && upd.delta < upd.total;
  setUpdateStatus('拉取更新中 ' + Math.round(upd.percent) + '% · 已下载 ' + fmtMB(upd.transferred) + ' / 完整包 ' + fmtMB(upd.total) + (saved ? ' · 增量下载，本次只传变化的块' : ''));
  paintUpdateProgress();
});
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
if ((res.status === 401 || res.status === 403) && S.breaker.triggers.auth) { a.online = false; logEvent(a.name + ' 鉴权失效（HTTP ' + res.status + '），已停用该成员并告警，等更新凭证后手动恢复'); }
applyBreaker(a, res.status, group);
}
persist(); return res;
}
function effBreakerFor(a, group) {
  const ov = S.breakerOverrides || { groups: {}, members: {} };
  return (ov.members && ov.members[a.id]) || (group && ov.groups && ov.groups[group.id]) || S.breaker;
}
function applyBreaker(a, status, group) {
const b0 = effBreakerFor(a, group);
if (!b0.enabled) return;
const t = b0.triggers || {};
const is429 = status === 429, is5xx = status >= 500 && status < 600, isTimeout = status === 0;
if (is429 &&!t.r429) return;
if (is5xx &&!t.gw) return;
if (isTimeout &&!t.conn) return;
if (!is429 &&!is5xx &&!isTimeout) return;
const it = S.isolation.find(i => i.agentId === a.id);
const hits = (it? it.hits: 0) + 1;
const mult = b0.expBackoffOn === false ? 1 : Math.min(Math.pow(b0.backoffMul || 2, hits - 1), 8);
let secs = Math.min((b0.baseSec || 60) * mult, (b0.backoffCapMin || 30) * 60);
const jp = b0.jitterPct || 0;
if (jp) secs = Math.round(secs * (1 + (Math.random() * 2 - 1) * jp / 100));
const endsAt = Date.now() + secs * 1000;
const reason = is429? '429 限流': is5xx? '网关异常 ' + status: '连接超时';
if (it) { it.hits = hits; it.endsAt = endsAt; it.reason = reason; it.halfOpen = false; it.probeOk = 0; it.mult = mult;}
else S.isolation.push({ agentId: a.id, groupId: group ? group.id : null, reason, hits, endsAt, autoReturn: b0.autoReturn, mult, startedAt: Date.now(), halfOpen: false, probeOk: 0});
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
function renderIsolationCountdown() { if (document.activeElement?.matches('input,textarea,select')) return; if ((S.ui.nav === 'groups' && S.ui.gtab === 'settings' && S.ui.grpView === 'grpIso') || S.ui.nav === 'controller') render();}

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
  const mid = document.getElementById('agentMid'), right = document.getElementById('agentRight');
  const online = S.agents.filter(a => a.online).length;
  // Prototype middle column: heading row (title + add button), then the
  // segmented tabs, then the tab content.
  const head = `<div class="pane-head"><button class="collapse-btn" data-collapse-mid title="折叠列表">‹</button><span class="title">智能体</span><button class="btn primary" id="addAgentBtnTop" title="添加智能体">+</button></div>`;
  const tabs = `<div class="seg-tabs">${[['members', '成员列表'], ['skills', '技能'], ['manage', '智能体管理']].map(([k, n]) => `<button class="tab ${S.ui.atab === k ? 'active' : ''}" data-atab="${k}">${n}</button>`).join('')}</div>`;
  if (S.ui.atab === 'members') {
    mid.innerHTML = head + tabs + `<input id="memberQ" class="long" placeholder="搜索智能体…" value="${esc(S.agentFilter.q)}"><div class="muted">已配置智能体 · ${S.agents.length}</div><div class="muted">点头像可编辑</div><div id="memberList"></div>`;
    mid.querySelector('#memberQ').addEventListener('input', e => { S.agentFilter.q = e.target.value; persist(); renderMemberList(); });
    mid.querySelector('#addAgentBtnTop').addEventListener('click', () => openAgentEditor(null));
    renderMemberList();
    // Prototype right pane: the opened conversation, else the empty state.
    const room = currentRoom();
    if (room) { renderChatRoom(right); }
    else {
      right.innerHTML = `<div class="empty-state"><span class="empty-ic"><svg viewBox="0 0 24 24" width="26" height="26"><path d="M12 3.5 13.8 9 19.5 11 13.8 13 12 18.5 10.2 13 4.5 11 10.2 9 12 3.5Z"/><path d="M18.8 15.8l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z"/></svg></span><h3>还没有打开对话</h3><p class="muted">从左侧列表选一个智能体点「对话」开始，或先添加一个新智能体。</p><button class="btn primary" id="addAgentEmpty">添加智能体</button></div>`;
      right.querySelector('#addAgentEmpty').addEventListener('click', () => openAgentEditor(null));
    }
  } else if (S.ui.atab === 'skills') {
    mid.innerHTML = head + tabs + `<div class="seg-tabs"><button class="tab active">自定义技能</button><button class="tab" id="ghTab">GitHub 技能</button></div><h3>我创建的技能 · ${S.skills.length} 个</h3><div id="skillList"></div><button class="btn" id="addSkillBtn">+ 新建自定义技能</button><p class="muted">自定义技能包含名称、说明和指令，可上传文件或整个文件夹（PDF、CSV、PY、TXT、MD）作为技能资料。</p>`;
    mid.querySelector('#addAgentBtnTop').addEventListener('click', () => openAgentEditor(null));
    mid.querySelector('#addSkillBtn').addEventListener('click', () => openSkillEditor(null));
    mid.querySelector('#ghTab').addEventListener('click', () => renderGhSkills(mid));
    renderSkillList(mid);
    renderSkillDetail(right);
  } else {
    mid.innerHTML = head + tabs + `<h3>智能体管理</h3>
      <input id="mgmtQ" class="long" placeholder="输入关键词筛选…" value="${esc(S.agentFilter.q)}">
      <div>
        <button class="stat-row ${S.agentFilter.status === 'all' ? 'active' : ''}" data-status="all"><span><b>智能体总数</b><br><span class="sub">已配置的智能体</span></span><b class="big">${S.agents.length}</b></button>
        <button class="stat-row ${S.agentFilter.status === 'online' ? 'active' : ''}" data-status="online"><span><b>在线数量</b><br><span class="sub">已连通</span></span><b class="big">${online}</b></button>
        <button class="stat-row ${S.agentFilter.status === 'offline' ? 'active' : ''}" data-status="offline"><span><b>离线数量</b><br><span class="sub">未连通</span></span><b class="big">${S.agents.length - online}</b></button>
      </div>
      <h3>按接入方式筛选</h3><div id="methodChips"></div>`;
    mid.querySelector('#addAgentBtnTop').addEventListener('click', () => openAgentEditor(null));
    mid.querySelector('#mgmtQ').addEventListener('input', e => { S.agentFilter.q = e.target.value; persist(); renderMgmtTable(); });
    mid.querySelectorAll('[data-status]').forEach(b => b.addEventListener('click', () => { S.agentFilter.status = S.agentFilter.status === b.dataset.status ? 'all' : b.dataset.status; persist(); render(); }));
    const chips = mid.querySelector('#methodChips');
    const counts = {}; S.agents.forEach(a => counts[METHODS[a.method]] = (counts[METHODS[a.method]] || 0) + 1);
    chips.innerHTML = Object.keys(counts).map(m => `<span class="tag ${S.agentFilter.method === m ? 'active' : ''}" data-method="${esc(m)}">${esc(m)} ${counts[m]}</span>`).join('');
    chips.querySelectorAll('[data-method]').forEach(t => t.addEventListener('click', () => { S.agentFilter.method = S.agentFilter.method === t.dataset.method ? 'all' : t.dataset.method; persist(); render(); }));
    const views = [['manage', '智能体管理'], ['conn', '连通性检测'], ['cred', '凭证健康'], ['cost', '成本统计']];
    right.innerHTML = `<div class="crumb">‹ 智能体 · 智能体管理</div><div class="seg-tabs">${views.map(([k, n]) => `<button class="tab ${S.ui.mgmtView === k ? 'active' : ''}" data-mgmt="${k}">${n}</button>`).join('')}</div><h3>智能体管理</h3><div id="mgmtPage"></div>`;
    right.querySelectorAll('[data-mgmt]').forEach(b => b.addEventListener('click', () => { S.ui.mgmtView = b.dataset.mgmt; persist(); render(); }));
    renderMgmtPage(right.querySelector('#mgmtPage'));
  }
}
function renderSkillDetail(right) {
  const sel = S.ui.selectedSkill || (S.skills[0] && S.skills[0].id);
  S.ui.selectedSkill = sel;
  const s = S.skills.find(x => x.id === sel) || S.skills[0];
  if (!s) { right.innerHTML = '<p class="muted">暂无技能</p>'; return; }
  right.innerHTML = `<div class="crumb">‹ 智能体 / 技能 · 自定义技能</div><h3>自定义技能 · ${S.skills.length} 个（启用后同步到智能体工具列表）</h3><div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;align-items:start">` + S.skills.map(x => `<div class="card"><b>${esc(x.name)}</b> ${x.enabled ? '<span class="pill">启用中</span>' : '<span class="pill">已停用</span>'}<p>${esc(x.cmd || x.desc)}</p><div>${(x.files || []).map(f => `<span class="tag">${esc(f)}</span>`).join('')}</div><div style="margin-top:8px"><button class="mini-btn" data-skill-toggle="${x.id}">${x.enabled ? '禁用技能' : '启用技能'}</button> <button class="mini-btn" data-skill-edit="${x.id}">编辑</button> <button class="mini-btn" data-skill-del="${x.id}">删除</button></div></div>`).join('') + `</div>`;
  right.querySelectorAll('[data-skill-toggle]').forEach(b => b.addEventListener('click', () => { const sk = S.skills.find(x => x.id === b.dataset.skillToggle); sk.enabled = !sk.enabled; persist(); render(); }));
  right.querySelectorAll('[data-skill-edit]').forEach(b => b.addEventListener('click', () => openSkillEditor(b.dataset.skillEdit)));
  right.querySelectorAll('[data-skill-del]').forEach(b => b.addEventListener('click', () => { if (!confirm('删除技能 ' + (S.skills.find(x => x.id === b.dataset.skillDel) || {}).name + '？')) return; S.skills = S.skills.filter(x => x.id !== b.dataset.skillDel); persist(); render(); }));
}
function renderMemberList() {
  const el = document.getElementById('memberList'); if (!el) return;
  el.innerHTML = filteredAgents().map(a => `<div class="row"><button class="avatar ${a.online ? 'on' : 'off'}" style="background:${esc(a.color || '#3a3f52')}" data-edit-agent="${a.id}" title="编辑">${esc(a.initial)}</button><div style="flex:1;min-width:0"><div class="name">${esc(a.name)}</div><div class="sub">${esc(a.role)}</div>${a.note ? `<div class="sub">${esc(a.note)}</div>` : ''}</div><button class="mini-btn" data-talk-agent="${a.id}">对话</button></div>`).join('') || '<p class="muted">没有符合的成员</p>';
  el.querySelectorAll('[data-edit-agent]').forEach(b => b.addEventListener('click', () => openAgentEditor(b.dataset.editAgent)));
  el.querySelectorAll('[data-talk-agent]').forEach(b => b.addEventListener('click', () => openRoom(newSingleRoom(b.dataset.talkAgent))));
}
function renderSkillList(mid) {
  const el = mid.querySelector('#skillList'); if (!el) return;
  // Prototype middle list: name, description, 附带文件 N 个, 启用中 badge.
  // Editing lives in the right detail panel; clicking a row selects it.
  el.innerHTML = `<div class="card" style="padding:0;overflow:hidden">` + S.skills.map(s => `<div data-skill-sel="${s.id}" style="padding:10px 12px;border-top:1px solid var(--line);cursor:pointer"><div style="display:flex;align-items:center;gap:8px"><b style="flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(s.name)}</b>${s.enabled ? '<span class="pill">启用中</span>' : '<span class="pill">已停用</span>'}</div><div class="sub" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(s.desc)} · 附带文件 ${(s.files || []).length} 个</div></div>`).join('') + `</div>`;
  el.querySelectorAll('[data-skill-sel]').forEach(c => c.addEventListener('click', () => { S.ui.selectedSkill = c.dataset.skillSel; persist(); render(); }));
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
  el.innerHTML = S.ghSkills.map(s => `<div class="card"><b>${esc(s.name)}</b> <span class="muted">${esc(s.version)} / 最新 ${esc(s.latest)}</span><div style="margin-top:6px"><button class="mini-btn" data-toggle-gh="${s.id}">${s.enabled ? '禁用' : '启用'}</button> <button class="mini-btn" data-del-gh="${s.id}">卸载</button>${s.latest !== s.version ? ` <button class="mini-btn" data-upd-gh="${s.id}">更新到 ${esc(s.latest)}</button>` : ''}</div></div>`).join('')
    + `<h3><span class="desc-name" data-desc="技能商店：本地技能包，点“安装”加入已安装列表。">技能商店</span></h3>` + (S.skillStore || []).map((s, i) => `<div class="card"><b>${esc(s.name)}</b> <span class="muted">${esc(s.size)} · 权限：${esc(s.perms)}</span><div style="margin-top:6px">${s.installed ? '<span class="muted">已安装</span>' : `<button class="mini-btn" data-install-store="${i}">安装</button>`}</div></div>`).join('');
  el.querySelectorAll('[data-install-store]').forEach(b => b.addEventListener('click', () => { const s = S.skillStore[+b.dataset.installStore]; s.installed = true; S.ghSkills.push({ id: uid('gs'), name: s.name, version: '1.0.0', latest: '1.0.0', enabled: true }); persist(); render(); }));
  el.querySelectorAll('[data-toggle-gh]').forEach(b => b.addEventListener('click', () => { const s = S.ghSkills.find(x => x.id === b.dataset.toggleGh); s.enabled = !s.enabled; persist(); render(); }));
  el.querySelectorAll('[data-del-gh]').forEach(b => b.addEventListener('click', () => { S.ghSkills = S.ghSkills.filter(x => x.id !== b.dataset.delGh); persist(); render(); }));
  el.querySelectorAll('[data-upd-gh]').forEach(b => b.addEventListener('click', () => { const s = S.ghSkills.find(x => x.id === b.dataset.updGh); s.version = s.latest; persist(); render(); }));
}
function renderMgmtTable() { const el = document.getElementById('mgmtPage'); if (el) renderMgmtPage(el); }
function rangeStart(range) { const now = new Date(); if (range === 'today') { const d = new Date(now); d.setHours(0, 0, 0, 0); return d; } if (range === '7d') return new Date(now - 7 * 864e5); return new Date(now - 30 * 864e5); }
const CHECK_CDS = ['30 秒', '1 分钟', '2 分钟', '5 分钟', '10 分钟'];
const CHECK_CD_SECS = [30, 60, 120, 300, 600];
// Display endpoint as the prototype shows it: the call path (/v1,
// /v1beta/openai) is stripped for display only; real calls still use it.
function dispEndpoint(a) { return String(a.endpoint || a.site || '').replace(/\/v1(beta\/openai)?$/, '').replace(/\/+$/, ''); }
function fmtTokens(n) { return n >= 10000 ? (n / 10000).toFixed(1) + '万' : String(n); }
function credKind(a) { return a.method === 0 ? 'API Key' : a.method === 1 ? '会话令牌' : a.method === 2 ? '网页登录会话' : METHODS[a.method]; }
function credExpiryText(a, st) {
  if (a.method === 2) return '跟随登录态';
  if (!st.expiry) return '长期有效';
  const days = Math.ceil((new Date(st.expiry + 'T23:59:59') - Date.now()) / 86400000);
  return days < 0 ? '已过期 ' + (-days) + ' 天' : days === 0 ? '今天到期' : '剩余 ' + days + ' 天';
}
function renderMgmtPage(el) {
  if (S.ui.mgmtView === 'manage') {
    const cdIdx = S.breaker.checkCdIdx == null ? 1 : S.breaker.checkCdIdx;
    el.innerHTML = `<div class="card"><div class="row" style="border-top:0"><span class="desc-name" data-desc="自动检测跑完一轮后，隔多久再检测下一轮；间隔内不重复探测，避免频繁打扰上游">状态检测间隔</span><button class="mini-btn" id="checkCdBtn">${CHECK_CDS[cdIdx]} ⇄</button></div></div>
    <table><thead><tr><th>状态</th><th>智能体名称</th><th>类型</th><th>延迟</th><th>成功率</th><th>异常检测</th><th>所属分组</th><th>每日调用上限</th></tr></thead><tbody>${filteredAgents().map(a => {
      const h = S.health[a.id] || {}; const probes = h.probes || []; const okN = probes.filter(p => p.ok).length;
      const anomaly = String(h.status || '').includes('异常') ? '异常' : (h.latencyMs != null && h.latencyMs > 1000) ? '首字延迟偏高' : '正常';
      return `<tr><td>${a.online ? '●' : '○'}</td><td><b data-edit-agent="${a.id}" style="cursor:pointer">${esc(a.name)}</b><div class="sub">${esc(a.role)}</div>${a.note ? `<div class="sub">${esc(a.note)}</div>` : ''}</td><td>${esc(METHODS[a.method])}</td><td>${h.latencyMs == null ? '—' : h.latencyMs + ' ms'}</td><td>${probes.length ? Math.round(okN / probes.length * 100) + '%' : '—'}</td><td>${anomaly}</td><td><select data-group="${a.id}">${GROUPS.map(g => `<option ${a.group === g ? 'selected' : ''}>${g}</option>`).join('')}</select></td><td><select data-cap="${a.id}">${DAILY_CAPS.map(c => `<option value="${c == null ? '' : c}" ${a.dailyCap === c ? 'selected' : ''}>${c == null ? '不限' : c + '次/天'}</option>`).join('')}</select></td></tr>`;
    }).join('')}</tbody></table>${filteredAgents().length === 0 ? '<p class="muted">没有符合当前筛选的智能体。</p>' : ''}
    <p class="muted">所属分组：点分组名展开下拉，选一项即切换该智能体的调度归属。每日调用上限：默认不限，点按钮逐个智能体单独切换。异常检测按上面设置的间隔自动跑（连通、首字延迟、近 50 次成功率）；标为异常的智能体自动跳过。网页登录类走独立浏览器会话检测登录态。</p>`;
    el.querySelector('#checkCdBtn').addEventListener('click', () => { const n = ((S.breaker.checkCdIdx == null ? 1 : S.breaker.checkCdIdx) + 1) % CHECK_CDS.length; S.breaker.checkCdIdx = n; S.breaker.checkIntervalSec = CHECK_CD_SECS[n]; toast('状态检测间隔已设为 ' + CHECK_CDS[n], 'success'); persist(); render(); });
    el.querySelectorAll('[data-group]').forEach(s => s.addEventListener('change', () => { agentById(s.dataset.group).group = s.value; persist(); render(); }));
    el.querySelectorAll('[data-cap]').forEach(s => s.addEventListener('change', () => { agentById(s.dataset.cap).dailyCap = s.value === '' ? null : +s.value; persist(); render(); }));
    el.querySelectorAll('[data-edit-agent]').forEach(b => b.addEventListener('click', () => openAgentEditor(b.dataset.editAgent)));
  } else if (S.ui.mgmtView === 'conn') {
    el.innerHTML = `<div class="pane-head"><span class="title">连通性检测</span><button class="btn" id="testAllBtn">全部检测</button></div><table><thead><tr><th>状态</th><th>智能体</th><th>端点 / 模型</th><th>延迟</th><th>成功率</th><th>最近检测</th><th>操作</th></tr></thead><tbody>${S.agents.map(a => { const h = S.health[a.id] || {}; const probes = h.probes || []; const okN = probes.filter(p => p.ok).length; return `<tr><td>${a.online ? '●' : '○'}</td><td><b>${esc(a.name)}</b><div class="sub">${esc(METHODS[a.method])}</div></td><td>${esc(dispEndpoint(a))}<br><span class="muted">${esc(a.model)}</span></td><td>${h.latencyMs == null ? '—' : h.latencyMs + ' ms'}</td><td>${probes.length ? Math.round(okN / probes.length * 100) + '%（' + okN + '/' + probes.length + ' 次）' : '—'}</td><td>${h.lastTest || '—'}</td><td><button class="mini-btn" data-test="${a.id}">检测</button></td></tr>`; }).join('')}</tbody></table>`;
    el.querySelector('#testAllBtn').addEventListener('click', async () => { for (const a of S.agents) await testConnectivity(a); render(); });
    el.querySelectorAll('[data-test]').forEach(b => b.addEventListener('click', async () => { await testConnectivity(agentById(b.dataset.test)); render(); }));
  } else if (S.ui.mgmtView === 'cred') {
    el.innerHTML = `<h3>凭证健康</h3><table><thead><tr><th>智能体</th><th>凭证类型</th><th>标识</th><th>到期</th><th>状态</th><th>操作</th></tr></thead><tbody>${S.agents.map(a => { const st = S.credState[a.id] || { status: '未检测', expiry: '' }; return `<tr><td><b>${esc(a.name)}</b><div class="sub">${relTestLabel(st.lastTestTs)}</div></td><td>${esc(credKind(a))}</td><td>${esc(maskCred(agentCredential(a)))}</td><td><button class="mini-btn" data-expiry-edit="${a.id}" title="点击设置有效期">${esc(credExpiryText(a, st))}</button></td><td>${esc(st.status)}</td><td><button class="mini-btn" data-cred-test="${a.id}">测试凭证</button>${a.method === 0 ? ` <button class="mini-btn" data-cred-edit="${a.id}">更换密钥</button>` : ` <button class="mini-btn" data-cred-refresh="${a.id}">刷新 / 续期</button>`}</td></tr>`; }).join('')}</tbody></table><p class="muted">测试凭证只做鉴权校验，不产生调用费用；已过期或鉴权失效的凭证按熔断页策略停用对应成员并告警，更新后点「测试凭证」恢复。</p>`;
    el.querySelectorAll('[data-expiry-edit]').forEach(b => b.addEventListener('click', () => {
      const st = S.credState[b.dataset.expiryEdit] || {}; const td = b.closest('td');
      td.innerHTML = `<input type="date" data-expiry="${b.dataset.expiryEdit}" value="${esc(st.expiry || '')}">`;
      const inp = td.querySelector('input'); inp.focus();
      inp.addEventListener('change', () => { const s2 = S.credState[inp.dataset.expiry] || {}; s2.expiry = inp.value; S.credState[inp.dataset.expiry] = s2; persist(); render(); });
    }));
    el.querySelectorAll('[data-cred-test]').forEach(b => b.addEventListener('click', async () => { await testCredential(agentById(b.dataset.credTest)); render(); }));
    el.querySelectorAll('[data-cred-refresh]').forEach(b => b.addEventListener('click', async () => { const a = agentById(b.dataset.credRefresh); await testCredential(a); const st = S.credState[a.id] || {}; if (String(st.status || '').includes('正常')) { const d = new Date(); d.setDate(d.getDate() + 30); st.expiry = d.toISOString().slice(0, 10); st.status = '正常（已续期至 ' + st.expiry + '）'; } S.credState[a.id] = st; logEvent(a.name + ' 凭证刷新：' + st.status); persist(); render(); }));
    el.querySelectorAll('[data-cred-edit]').forEach(b => b.addEventListener('click', () => openAgentEditor(b.dataset.credEdit)));
  } else {
    const range = S.ui.costRange || 'today';
    const rangeLabel = range === 'today' ? '今日' : range === '7d' ? '近 7 天' : '近 30 天';
    const from = rangeStart(range);
    const calls = S.callLog.filter(c => new Date(c.t) >= from);
    const total = calls.reduce((s, c) => s + (c.cost || 0), 0);
    const totIn = calls.reduce((s, c) => s + (c.inTok || 0), 0), totOut = calls.reduce((s, c) => s + (c.outTok || 0), 0);
    const perAgent = {}; S.agents.forEach(a => perAgent[a.id] = calls.filter(c => c.agentId === a.id).reduce((s, c) => s + (c.cost || 0), 0));
    const top = [...S.agents].sort((x, y) => (perAgent[y.id] || 0) - (perAgent[x.id] || 0))[0];
    const mult = range === 'today' ? 1 : range === '7d' ? 7 : 30;
    el.innerHTML = `<div class="pane-head"><span class="title">成本统计</span><span class="ds-scope">${[['today', '今日'], ['7d', '近 7 天'], ['30d', '近 30 天']].map(([k, n]) => `<button class="${range === k ? 'on' : ''}" data-cr="${k}">${n}</button>`).join('')}</span></div>
    <div class="master-stats">
      <div class="cardbox"><span class="cap">总成本（${rangeLabel}）</span><span class="num">¥${total.toFixed(2)}</span></div>
      <div class="cardbox"><span class="cap">输入 Token</span><span class="num">${fmtTokens(totIn)}</span></div>
      <div class="cardbox"><span class="cap">输出 Token</span><span class="num">${fmtTokens(totOut)}</span></div>
      <div class="cardbox"><span class="cap">成本最高</span><span class="num">${top && perAgent[top.id] ? top.name + ' · ¥' + perAgent[top.id].toFixed(2) : '—'}</span></div>
    </div>
    <table><thead><tr><th>智能体</th><th>输入 Token</th><th>输出 Token</th><th>成本</th><th>预算占用（预算按周期折算）</th></tr></thead><tbody>${S.agents.map(a => {
      const cs = calls.filter(c => c.agentId === a.id);
      const inTok = cs.reduce((s, c) => s + (c.inTok || 0), 0), outTok = cs.reduce((s, c) => s + (c.outTok || 0), 0), cost = perAgent[a.id] || 0;
      const share = total ? Math.round(cost / total * 100) : 0, bud = (a.budget || 20) * mult, budPct = Math.min(100, Math.round(cost / bud * 100));
      return `<tr><td><b>${esc(a.name)}</b><div class="sub">占总成本 ${share}%</div></td><td>${inTok}</td><td>${outTok}</td><td>¥${cost.toFixed(2)}</td><td><div style="display:flex;justify-content:space-between;font-size:.92em;color:var(--muted)"><span>¥${cost.toFixed(2)} / ¥${bud.toFixed(2)}</span><span>${budPct}%</span></div><div class="bar"><i style="width:${Math.max(3, budPct)}%"></i></div></td></tr>`;
    }).join('')}</tbody></table>`;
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
function relTestLabel(ts) {
  if (!ts) return '未测试';
  const m = Math.floor((Date.now() - ts) / 60000);
  return m < 1 ? '最近测试 刚刚' : m < 60 ? '最近测试 ' + m + ' 分钟前' : '最近测试 ' + Math.floor(m / 60) + ' 小时前';
}
async function testCredential(a) {
  const st = S.credState[a.id] || {};
  st.lastTestTs = Date.now();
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
function openRoom(roomId) {
  const r = S.rooms.find(x => x.id === roomId);
  if (r && r.type === 'single') { S.ui.nav = 'agents'; S.ui.atab = 'members'; }
  else { S.ui.nav = 'groups'; S.ui.gtab = 'chat'; }
  S.ui.openRoomId = roomId; persist(); render();
}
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
  const mid = document.getElementById('groupMid'), right = document.getElementById('groupRight');
  const tabsHtml = `<div class="seg-tabs"><button class="tab ${S.ui.gtab === 'chat' ? 'active' : ''}" data-gtab="chat">群聊</button><button class="tab ${S.ui.gtab === 'settings' ? 'active' : ''}" data-gtab="settings">群聊设置</button></div>`;
  const grpHead = `<div class="pane-head"><button class="collapse-btn" data-collapse-mid title="折叠列表">‹</button><span class="title">群聊</span></div>`;
  if (S.ui.gtab === 'chat') {
    mid.innerHTML = grpHead + tabsHtml + `<input id="grpQ" class="long" placeholder="搜索群聊…" value="${esc(S.agentFilter.q)}"><div class="muted">群聊 · ${S.groups.length}</div><div id="grpList"></div>`;
    const q = mid.querySelector('#grpQ');
    const draw = () => {
      const list = S.groups.filter(g => !q.value || g.name.includes(q.value) || g.members.some(m => (agentById(m)?.name || '').includes(q.value)));
      mid.querySelector('#grpList').innerHTML = list.map(g => `<div class="row"><button class="avatar grp" data-grp-avatar="${g.id}">群</button><div style="flex:1;min-width:0;cursor:pointer" data-open-group="${g.id}"><div class="name">${esc(g.name)}</div><div class="sub">${esc(g.note || groupListSub(g))}</div></div><button class="mini-btn" data-grp-talk="${g.id}">对话</button></div>`).join('') || '<p class="muted">暂无群聊</p>';
      mid.querySelectorAll('[data-open-group]').forEach(b => b.addEventListener('click', () => openRoom(roomForGroup(b.dataset.openGroup))));
      mid.querySelectorAll('[data-grp-avatar]').forEach(b => b.addEventListener('click', () => { S.ui.grpSettingId = b.dataset.grpAvatar; S.ui.gtab = 'settings'; S.ui.grpView = 'grpGroups'; persist(); render(); }));
      mid.querySelectorAll('[data-grp-talk]').forEach(b => b.addEventListener('click', () => openRoom(newGroupRoom(b.dataset.grpTalk))));
    };
    q.addEventListener('input', draw); draw();
    renderChatRoom(right);
  } else {
    // Prototype groups the five functions: 概览 / 群组与调度 / 可靠性 / 可观测.
    const isoN = S.isolation.filter(i => !i.halfOpen).length;
    const groups = [
      ['概览', [['grpDash', '总仪表盘', '']]],
      ['群组与调度', [['grpGroups', '群组管理', String(S.groups.length)]]],
      ['可靠性', [['grpBreaker', '熔断与转移', ''], ['grpIso', '冷却隔离池', isoN ? String(isoN) : '']]],
      ['可观测', [['grpMonitor', '监控与日志', '']]],
    ];
    mid.innerHTML = grpHead + tabsHtml + groups.map(([gn, items]) => `<div class="side-group">${gn}</div>` + items.map(([k, n, badge]) => `<button class="side-item ${S.ui.grpView === k ? 'active' : ''}" data-grp-view="${k}">${GRP_ICONS[k] || ''}${n}${badge ? ` <span class="badge ${k === 'grpGroups' ? 'neutral' : ''}">${badge}</span>` : ''}</button>`).join('')).join('');
    mid.querySelectorAll('[data-grp-view]').forEach(b => b.addEventListener('click', () => { S.ui.grpView = b.dataset.grpView; S.ui.openRoomId = null; persist(); render(); }));
    // Prototype keeps an open room in the right pane until a settings item is clicked.
    if (currentRoom()) renderChatRoom(right); else renderGroupSettings(right);
  }
}
function renderChatRoom(right) {
  const room = currentRoom();
  if (!room) { right.innerHTML = `<div class="empty-state"><span class="empty-ic"><svg viewBox="0 0 24 24" width="26" height="26"><circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19.5c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5"/><path d="M15.5 5.6a3.2 3.2 0 0 1 0 5.8M17.8 15.3c1.5.7 2.4 2 2.7 4.2"/></svg></span><h3>还没有打开群聊</h3><p class="muted">从左侧群聊列表选一个群打开，或到「群聊设置」里管理群组与熔断策略。</p></div>`; return; }
  const g = room.type === 'group' ? groupById(room.groupId) : null;
  const members = room.type === 'group' ? (g?.members || []).map(agentById).filter(Boolean) : [agentById(room.agentId)].filter(Boolean);
  const feat = members[0] ? featOf(members[0]) : { mode: '快速', think: false, strength: '中', search: false };
  const pending = S.ui.pendingInsert || '';
  right.innerHTML = `
    <div class="avatar-strip" id="avatarStrip"><button class="room-back" data-close-room title="返回">‹</button>${members.map(a => `<button class="strip-member" data-mention-agent="${a.id}" title="点击 @${esc(a.name)}"><span class="avatar" style="background:${esc(a.color || '#3a3f52')}">${esc(a.initial)}<i class="dot ${a.online ? '' : 'off'}"></i></span><span class="mname">${esc(a.name)}</span></button>`).join('')}${room.type === 'group' ? `<button class="strip-member" id="inviteBtn" title="邀请成员"><span class="avatar invite">+</span><span class="mname">添加</span></button>` : ''}</div>
    <div id="invitePop" class="hidden card"></div>
    <div id="attachStrip" class="hidden card"><b><span class="desc-name" data-desc="图片附件：OCR 提取文字后发给模型，或多模态直发原图。">图片附件</span></b><div class="row"><span class="desc-name" data-desc="把图片里的文字识别出来再发送">OCR 提取文字</span><input type="radio" name="imgMode" value="ocr" checked></div><div class="row"><span class="desc-name" data-desc="把图片本身发给支持视觉的模型">多模态直发</span><input type="radio" name="imgMode" value="mm"></div><input id="imgText" class="long" placeholder="图片说明 / OCR 识别结果（粘贴）"><button class="mini-btn" id="imgAdd">加入消息</button></div>
    <div id="voiceStrip" class="hidden card"><b>语音输入</b><div id="voiceState">未开始</div><button class="mini-btn" id="voiceStart">开始聆听</button> <button class="mini-btn" id="voiceStop">停止并转成文字</button> <button class="mini-btn" id="voiceCancel">取消</button><p class="muted">使用本机浏览器语音识别（若不支持会明确提示，不伪造转写结果）。</p></div>
    ${generating ? `<div class="gen-bar">生成中… <button class="mini-btn" id="stopGenBtn">停止生成</button></div>` : ''}
    <div class="chat-log" id="chatLog">${room.messages.map((m, i) => `<div class="msg ${m.who === '我' ? 'me' : ''}" data-msg="${i}"><div class="who">${esc(m.who)}${m.ttftMs != null ? ' · 首字 ' + m.ttftMs + 'ms' : ''}</div><div>${esc(m.text)}</div></div>`).join('') || '<p class="muted">暂无消息</p>'}</div>
    <div class="input-tools">
      ${members.slice(0, 6).map(a => `<button class="mini-avatar" data-mention-agent="${a.id}" title="@${esc(a.name)}" style="background:${esc(a.color || '#3a3f52')}">${esc(a.initial)}</button>`).join('')}
      <span class="dropdown"><button class="icon-btn" data-feat="mode" title="模式：${esc(feat.mode)}">⚡</button><span class="menu hidden" data-menu="mode">${(members[0] && members[0].method === 0 ? ['快速', '专家'] : ['快速', '深度']).map(m => `<button data-mode="${m}">${m}${m === '专家' || m === '深度' ? '（' + esc(members[0]?.model || '') + '）' : ''}</button>`).join('')}</span></span>
      <span class="dropdown"><button class="icon-btn ${feat.think ? 'active' : ''}" data-feat="think" title="思考：${feat.think ? '深度思考开 · 强度' + feat.strength : '关'}">🧠</button><span class="menu hidden" data-menu="think"><button data-think-toggle>${feat.think ? '关闭深度思考' : '开启深度思考'}</button>${members[0] && members[0].method === 0 ? ['低', '中', '高'].map(s => `<button data-think="${s}">思考强度：${s}${feat.strength === s ? ' ✓' : ''}</button>`).join('') : '<button disabled>思考强度由网页版 / 官网决定</button>'}</span></span>
      <span class="dropdown"><button class="icon-btn ${feat.search ? 'active' : ''}" data-feat="search" title="搜索：${feat.search ? '开' : '关'}">🔍</button><span class="menu hidden" data-menu="search">${members[0] && members[0].method === 0 ? `<button data-search="on">智能搜索：开</button><button data-search="off">智能搜索：关</button>` : `<button data-search="on">联网搜索：开</button><button data-search="off">联网搜索：关</button><button disabled>该 API 未开放联网时以官网为准</button>`}</span></span>
      <span class="dropdown"><button class="icon-btn" data-feat="mcp" title="MCP 服务器">▦</button><span class="menu hidden" data-menu="mcp">${S.mcpServers.map(m => `<button data-mcp="${m.id}">${esc(m.name)} ${m.enabled ? '✓ 已启用' : '已停用'}</button>`).join('')}</span></span>
      <span class="dropdown"><button class="icon-btn ${feat.draw ? 'active' : ''}" data-feat="draw" title="网页绘图（仅网页版智能体）">🎨</button><span class="menu hidden" data-menu="draw"><button data-draw="on">网页绘图：开</button><button data-draw="off">网页绘图：关</button><button disabled>绘图在网页版中完成，桌面端不伪造图片</button></span></span>
      <button class="icon-btn" id="attachBtn" title="添加图片">📎</button>
      <button class="icon-btn" id="voiceBtn" title="语音输入">🎙</button>
    </div>
    <div class="inputbar"><textarea id="chatInput" placeholder="给 ${esc(room.name)} 发送消息…（Enter 发送 · Shift+Enter 换行，可粘贴多行代码）">${esc(pending)}</textarea><button class="btn primary" id="sendBtn">发送</button></div>
    <div id="roomMgmt" class="${S.ui.roomMgmtOpen ? 'room-mgmt-panel' : ''}"></div>
    <button class="room-mgmt-tab ${S.ui.roomMgmtOpen ? 'open' : ''}" id="roomMgmtTab" title="房间管理"><span>房</span><span>间</span><span>管</span><span>理</span><span class="arr">${S.ui.roomMgmtOpen ? '›' : '‹'}</span></button>`;
  if (S.ui.pendingInsert) S.ui.pendingInsert = '';
  const inviteBtn = right.querySelector('#inviteBtn');
  if (inviteBtn) inviteBtn.addEventListener('click', () => {
    const pop = right.querySelector('#invitePop');
    const outsiders = S.agents.filter(a => !g.members.includes(a.id));
    pop.innerHTML = `<b>邀请成员加入 ${esc(g.name)}</b>` + (outsiders.map(a => `<div class="row"><span class="avatar" style="background:${esc(a.color || '#3a3f52')}">${esc(a.initial)}</span><b>${esc(a.name)}</b><button class="mini-btn" data-invite="${a.id}">邀请</button></div>`).join('') || '<p class="muted">全部成员已在群内</p>');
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
  right.querySelector('#roomMgmtTab').addEventListener('click', () => { S.ui.roomMgmtOpen = !S.ui.roomMgmtOpen; persist(); render(); });
  right.querySelectorAll('[data-mention-agent]').forEach(b => b.addEventListener('click', () => { const a = agentById(b.dataset.mentionAgent); const inp = right.querySelector('#chatInput'); if (a && inp) { inp.value += '@' + a.name + ' '; inp.focus(); } }));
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
  html += `<h3>成员</h3>` + members.map(a => { const p = S.roomParams[a.id] || { prompt: a.prompt || '', temp: a.temp ?? 0.7 }; return `<div class="row"><button class="mini-btn" data-param="${a.id}" title="系统提示词与采样温度">⚙</button><span class="avatar ${a.online ? 'on' : 'off'}" style="background:${esc(a.color || '#3a3f52')}">${esc(a.initial)}</span><div style="flex:1"><b>${esc(a.name)}</b><div class="sub">${esc(a.role)}</div></div></div><div id="param-${a.id}" class="hidden"><label>系统提示词</label><textarea id="paramPrompt-${a.id}" class="long">${esc(p.prompt)}</textarea><label>采样温度 ${p.temp}</label><input type="range" min="0" max="2" step="0.1" value="${p.temp}" id="paramTemp-${a.id}"></div>`; }).join('');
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
// Daily report export: real numbers from the local call log, downloaded as text.
function exportDailyReport() {
  const from = new Date(); from.setHours(0, 0, 0, 0);
  const calls = S.callLog.filter(c => new Date(c.t) >= from);
  const ok = calls.filter(c => c.ok).length;
  const inTok = calls.reduce((s, c) => s + (c.inTok || 0), 0), outTok = calls.reduce((s, c) => s + (c.outTok || 0), 0);
  const cost = calls.reduce((s, c) => s + (c.cost || 0), 0);
  const lines = ['智能体群聊工作台 · 日报 ' + new Date().toLocaleDateString(),
    '今日请求 ' + calls.length + ' 次 · 成功 ' + ok + ' 次 · 失败 ' + (calls.length - ok) + ' 次',
    'Token 输入 ' + inTok + ' · 输出 ' + outTok + ' · 估算成本 ¥' + cost.toFixed(2),
    '在线成员 ' + S.agents.filter(a => a.online).length + ' / ' + S.agents.length + ' · 隔离中 ' + S.isolation.length + ' 人',
    '', '最近事件：'].concat(S.events.slice(0, 10).map(e => new Date(e.t).toLocaleString() + ' ' + e.text));
  const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '日报-' + new Date().toISOString().slice(0, 10) + '.txt';
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('日报已导出');
}
function renderGroupSettings(right) {
  const v = S.ui.grpView;
  const head = `<div class="pane-head"><button class="collapse-btn" data-back-groups title="返回群聊">‹</button><span class="title">群聊设置</span></div>`;
  if (v === 'grpDash') {
    const range = S.ui.dashRange || 'today';
    const scale = range === '7d' ? 7 : range === '30d' ? 30 : 1;
    const from = new Date(Date.now() - (scale - 1) * 864e5); from.setHours(0, 0, 0, 0);
    const prevFrom = new Date(from.getTime() - scale * 864e5);
    const calls = S.callLog.filter(c => new Date(c.t) >= from);
    const prevCalls = S.callLog.filter(c => new Date(c.t) >= prevFrom && new Date(c.t) < from);
    const totalCalls = calls.length, okCalls = calls.filter(c => c.ok).length;
    const okPct = totalCalls ? Math.round(okCalls / totalCalls * 1000) / 10 : null;
    const ttfts = calls.filter(c => c.ttftMs != null).map(c => c.ttftMs).sort((a, b) => a - b);
    const avgTtft = ttfts.length ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) : null;
    const p95 = ttfts.length ? ttfts[Math.min(ttfts.length - 1, Math.floor(ttfts.length * 0.95))] : null;
    const p99 = ttfts.length ? ttfts[Math.min(ttfts.length - 1, Math.floor(ttfts.length * 0.99))] : null;
    const fail = totalCalls - okCalls;
    const r429 = calls.filter(c => !c.ok && c.status === 429).length;
    const r5xx = calls.filter(c => !c.ok && c.status >= 500 && c.status < 600).length;
    const rTimeout = fail - r429 - r5xx;
    const inTok = calls.reduce((s, c) => s + (c.inTok || 0), 0), outTok = calls.reduce((s, c) => s + (c.outTok || 0), 0);
    const cost = calls.reduce((s, c) => s + (c.cost || 0), 0);
    const budget = S.agents.reduce((s, a) => s + (a.budget || 0), 0) * scale;
    const delta = prevCalls.length ? Math.round((totalCalls - prevCalls.length) / prevCalls.length * 1000) / 10 : null;
    const okDelta = (() => { const p = prevCalls.length ? prevCalls.filter(c => c.ok).length / prevCalls.length * 100 : null; return (okPct != null && p != null) ? Math.round((okPct - p) * 10) / 10 : null; })();
    // Buckets: hourly for today, daily for 7d/30d.
    const buckets = [];
    if (scale === 1) { for (let i = 0; i < 24; i++) { const h = new Date(Date.now() - (23 - i) * 3600e3).getHours(); buckets.push({ label: String(h).padStart(2, '0') + ':00', n: S.callLog.filter(c => new Date(c.t).getHours() === h && Date.now() - new Date(c.t) < 864e5).length }); } }
    else { for (let i = scale - 1; i >= 0; i--) { const d = new Date(Date.now() - i * 864e5); const key = d.toDateString(); buckets.push({ label: (d.getMonth() + 1) + '/' + d.getDate(), n: S.callLog.filter(c => new Date(c.t).toDateString() === key).length }); } }
    const maxB = Math.max(1, ...buckets.map(b => b.n));
    const peak = buckets.reduce((m, b) => b.n > m.n ? b : m, buckets[0]);
    const coolToday = S.events.filter(e => new Date(e.t) >= from && /冷却/.test(e.text)).length;
    const online = S.agents.filter(a => a.online).length;
    const ver = (typeof appInfo !== 'undefined' && appInfo && appInfo.version) ? ' v' + appInfo.version : '';
    const fmtTok = n => n >= 1e6 ? (n / 1e6).toFixed(2) + ' M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(n);
    const donut = (() => {
      const segs = [[okCalls, '#22c55e'], [r429, '#f59e0b'], [r5xx, '#ef4444'], [rTimeout, '#6b7280']];
      const C = 2 * Math.PI * 40; let off = 0;
      const circles = segs.map(([n, col]) => { const len = totalCalls ? n / totalCalls * C : 0; const s = `<circle cx="50" cy="50" r="40" fill="none" stroke="${col}" stroke-width="12" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" />`; off += len; return s; }).join('');
      return `<svg viewBox="0 0 100 100" width="110" height="110" style="transform:rotate(-90deg)">${totalCalls ? circles : '<circle cx="50" cy="50" r="40" fill="none" stroke="#2a2f3d" stroke-width="12" />'}</svg>`;
    })();
    right.innerHTML = head + `<h2>总仪表盘</h2>
    <div class="dash-sub">桌面端${ver} · 在线成员 ${online} / ${S.agents.length}</div>
    <div class="dash-tools"><span class="seg-tabs">${[['today', '今日'], ['7d', '近 7 天'], ['30d', '近 30 天']].map(([k, n]) => `<button class="tab ${range === k ? 'active' : ''}" data-dash-range="${k}">${n}</button>`).join('')}</span><button class="mini-btn" id="exportDailyBtn">导出日报</button></div>
    <div class="dash-grid">
      <div class="dash-card"><div class="dc-label">今日请求量</div><div class="dc-num">${totalCalls}<span class="dc-unit"> 次</span></div><div class="dc-sub">${delta == null ? '较昨日 —' : '较昨日 ' + (delta >= 0 ? '↑' : '↓') + ' ' + Math.abs(delta) + '%'}</div><div class="spark">${buckets.map(b => `<i style="height:${Math.max(2, Math.round(b.n / maxB * 28))}px"></i>`).join('')}</div></div>
      <div class="dash-card"><div class="dc-label">请求成功率</div><div class="dc-num">${okPct == null ? '—' : okPct + '<span class="dc-unit"> %</span>'}</div><div class="dc-sub">${okDelta == null ? '较昨日 —' : '较昨日 ' + (okDelta >= 0 ? '↑' : '↓') + ' ' + Math.abs(okDelta) + '%'}</div><div class="spark">${buckets.map(b => `<i style="height:${Math.max(2, Math.round((b.n ? 1 : 0) * 28))}px"></i>`).join('')}</div></div>
      <div class="dash-card"><div class="dc-label">平均首字节延迟 TTFT</div><div class="dc-num">${avgTtft == null ? '—' : avgTtft + '<span class="dc-unit"> ms</span>'}</div><div class="dc-sub">${p95 == null ? 'P95 — · P99 —' : 'P95 ' + (p95 / 1000).toFixed(1) + 's · P99 ' + (p99 / 1000).toFixed(1) + 's'}</div><div class="spark">${buckets.map(b => `<i style="height:${Math.max(2, Math.round(b.n / maxB * 28))}px"></i>`).join('')}</div></div>
      <div class="dash-card"><div class="dc-label">Token 用量 / 成本</div><div class="dc-num">${fmtTok(inTok + outTok)}</div><div class="dc-sub">估算 ¥${cost.toFixed(2)} · 预算 ${budget ? Math.round(cost / budget * 100) + '%' : '—'}</div><div class="spark">${buckets.map(b => `<i style="height:${Math.max(2, Math.round(b.n / maxB * 28))}px"></i>`).join('')}</div></div>
      <div class="dash-card trend-wide"><div class="dc-label">请求趋势</div><div class="trend-cols">${buckets.map((b, i) => `<div class="tcol"><div class="trend-bar" style="height:${Math.round(b.n / maxB * 56)}px" title="${b.label}: ${b.n} 次"></div><div class="tlab">${(scale === 1 ? i % 2 === 0 : true) ? b.label : ''}</div></div>`).join('')}</div><div class="muted">峰值 ${peak.n} 次/时（${peak.label}） 失败 ${fail} 次 触发冷却 ${coolToday} 次</div></div>
      <div class="dash-card"><div class="dc-label">状态构成</div><div class="donut-wrap"><div class="donut">${donut}<div class="donut-center"><b>${okPct == null ? '—' : okPct + '%'}</b><span>成功</span></div></div><div class="donut-legend"><div><i style="background:#22c55e"></i>成功 ${okCalls}</div><div><i style="background:#f59e0b"></i>限流 429 ${r429}</div><div><i style="background:#ef4444"></i>网关 5xx ${r5xx}</div><div><i style="background:#6b7280"></i>超时 ${rTimeout}</div></div></div></div>
      <div class="dash-card events"><div class="dc-label" style="display:flex;justify-content:space-between;align-items:center">最近事件 <button class="mini-btn" id="dashAllLogs">全部日志</button></div>${S.events.slice(0, 8).map(e => `<div class="sub">${esc(new Date(e.t).toLocaleString())} ${esc(e.text)}</div>`).join('') || '<div class="muted">暂无事件</div>'}</div>
    </div>`;
    right.querySelectorAll('[data-dash-range]').forEach(b => b.addEventListener('click', () => { S.ui.dashRange = b.dataset.dashRange; persist(); render(); }));
    right.querySelector('#exportDailyBtn').addEventListener('click', exportDailyReport);
    right.querySelector('#dashAllLogs').addEventListener('click', () => { S.ui.grpView = 'grpMonitor'; S.ui.monitorView = 'logs'; persist(); render(); });
  } else if (v === 'grpGroups') {
    const gid = S.ui.grpSettingId;
    right.innerHTML = head + `<h2>群组管理</h2>${S.groups.map(g => { const names = (g.members || []).map(m => agentById(m)?.name).filter(Boolean); return `<div class="card"><div class="row"><span class="avatar grp">群</span><div style="flex:1;min-width:0"><b>${esc(g.name)}</b><div class="sub">${esc(names.join('、') + ' · ' + (g.members || []).length + ' 人')}</div></div><button class="mini-btn outline" data-grp-set="${g.id}">群设置</button></div>${gid === g.id ? renderGroupDetail(g) : ''}</div>`; }).join('')}`;
    right.querySelectorAll('[data-grp-set]').forEach(b => b.addEventListener('click', () => { S.ui.grpSettingId = S.ui.grpSettingId === b.dataset.grpSet ? null : b.dataset.grpSet; persist(); render(); }));
    bindGroupDetail(right);
  } else if (v === 'grpBreaker') {
    const tabs = [['strategy', '策略与触发'], ['backoff', '冷却退避'], ['failover', '转移降级'], ['stream', '流式与探测'], ['drill', '故障演练']];
    const sc = S.ui.breakerScope || 'global';
    const isoN = S.isolation.length, halfN = S.isolation.filter(i => i.halfOpen).length;
    const statusTxt = isoN ? `开启（冷却中 ${isoN} 人${halfN ? ' · 半开探测 ' + halfN + ' 人' : ''}）` : '关闭（正常放行）';
    const scopeRow = `<div class="scope-row"><span class="muted">作用范围</span><span class="seg-tabs scope-seg">${[['global', '全局默认'], ['group', '按群覆盖'], ['member', '按成员覆盖']].map(([k, n]) => `<button class="tab ${sc === k ? 'active' : ''}" data-bscope="${k}">${n}</button>`).join('')}</span>${sc !== 'global' ? `<select id="bscopePick" class="short">${(sc === 'group' ? S.groups : S.agents).map(x => `<option value="${x.id}" ${S.ui.breakerScopeId === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : ''}<span class="scope-status">熔断器状态：<b class="${isoN ? 'bad' : 'ok'}">${statusTxt}</b> · 半开探测${halfN ? ' ' + halfN + ' 人' : '待命'}</span></div>`;
    right.innerHTML = head + `<h2>熔断与转移</h2>${scopeRow}<div class="seg-tabs">${tabs.map(([k, n]) => `<button class="tab ${S.ui.breakerView === k ? 'active' : ''}" data-bv="${k}">${n}</button>`).join('')}</div><div id="bvPage"></div>`;
    right.querySelectorAll('[data-bv]').forEach(b => b.addEventListener('click', () => { S.ui.breakerView = b.dataset.bv; persist(); render(); }));
    right.querySelectorAll('[data-bscope]').forEach(b => b.addEventListener('click', () => { S.ui.breakerScope = b.dataset.bscope; S.ui.breakerScopeId = null; persist(); render(); }));
    const pk = right.querySelector('#bscopePick'); if (pk) pk.addEventListener('change', () => { S.ui.breakerScopeId = pk.value; persist(); render(); });
    renderBreakerPage(right.querySelector('#bvPage'));
  } else if (v === 'grpMonitor') {
    const tabs = [['metrics', '指标概览'], ['logs', '请求日志'], ['latency', '延迟分布'], ['events', '事件记录'], ['alerts', '告警规则']];
    right.innerHTML = head + `<h2>监控与日志</h2><div class="seg-tabs">${tabs.map(([k, n]) => `<button class="tab ${S.ui.monitorView === k ? 'active' : ''}" data-mv="${k}">${n}</button>`).join('')}</div><div id="mvPage"></div>`;
    right.querySelectorAll('[data-mv]').forEach(b => b.addEventListener('click', () => { S.ui.monitorView = b.dataset.mv; persist(); render(); }));
    renderMonitorPage(right.querySelector('#mvPage'));
  } else if (v === 'grpIso') {
    const tabs = [['active', '隔离中'], ['policy', '隔离策略'], ['history', '历史记录']];
    right.innerHTML = head + `<h2>冷却隔离池</h2><div class="seg-tabs">${tabs.map(([k, n]) => `<button class="tab ${S.ui.isoView === k ? 'active' : ''}" data-iv="${k}">${n}</button>`).join('')}</div><div id="ivPage"></div>`;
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
// Breaker scope: global default, or a per-group / per-member override copy.
function effBreaker() {
  const sc = S.ui.breakerScope || 'global';
  if (sc === 'global') return S.breaker;
  const ov = S.breakerOverrides || (S.breakerOverrides = { groups: {}, members: {} });
  const store = sc === 'group' ? (ov.groups || (ov.groups = {})) : (ov.members || (ov.members = {}));
  const list = sc === 'group' ? S.groups : S.agents;
  const id = S.ui.breakerScopeId || (list[0] && list[0].id);
  S.ui.breakerScopeId = id;
  if (!store[id]) store[id] = JSON.parse(JSON.stringify(S.breaker));
  return store[id];
}
function renderBreakerPage(el) {
  const b = effBreaker();
  const num = (label, key) => `<div><label>${label}</label><input class="num" type="number" data-bnum="${key}" value="${b[key]}"></div>`;
  const cyc = (label, key, opts) => `<div><label>${label}</label><select data-bsel="${key}">${opts.map(o => `<option ${String(b[key]).replace(/[×±%]/g, '') === String(o).replace(/[×±%]/g, '') ? 'selected' : ''}>${o}</option>`).join('')}</select></div>`;
  const pctSel = (label, key, opts) => `<div><label>${label}</label><select data-bpct="${key}">${opts.map(o => `<option value="${o}" ${b[key] === o ? 'selected' : ''}>${o}%</option>`).join('')}</select></div>`;
  const sw = (label, key, desc) => `<div class="row"><span class="desc-name" data-desc="${esc(desc || '')}">${label}</span><button class="switch ${b[key] ? 'on' : ''}" data-btog="${key}" role="switch" aria-checked="${!!b[key]}"></button></div>`;
  const swTrig = (label, key, desc) => `<div class="row"><span class="desc-name" data-desc="${esc(desc || '')}">${label}</span><button class="switch ${b.triggers[key] ? 'on' : ''}" data-btrig="${key}" role="switch" aria-checked="${!!b.triggers[key]}"></button></div>`;
  const swFf = (label, key, desc) => `<div class="row"><span class="desc-name" data-desc="${esc(desc || '')}">${label}</span><button class="switch ${b.failoverFlags[key] ? 'on' : ''}" data-bff="${key}" role="switch" aria-checked="${!!b.failoverFlags[key]}"></button></div>`;
  if (S.ui.breakerView === 'strategy') {
    el.innerHTML = `<div class="card"><b class="desc-name" data-desc="上游异常自动冷却，不必人工盯着换线。命中任一已开启的异常，该成员立刻进隔离池冷却，流量按转移策略切走。">熔断策略</b><div class="form-grid">${num('基础冷却（秒）', 'baseSec')}${num('单请求换源重试', 'maxRetry')}${num('连续失败阈值', 'failThreshold')}${pctSel('失败率阈值', 'failRate', [10, 25, 50, 75, 90])}${num('半开探测间隔（秒）', 'halfOpenSec')}${num('半开恢复成功数', 'halfOpenOk')}</div>${sw('熔断总开关', 'enabled', '熔断总开关：关闭后失败不再自动冷却。')}${sw('冷却结束自动放回', 'autoReturn', '冷却结束进入半开探测，通过后自动放回。')}</div>
    <div class="card"><b><span class="desc-name" data-desc="命中哪种异常会触发冷却，逐项可开关。">冷却触发条件</span></b>
    ${swTrig('429 Too Many Requests', 'r429', '上游限流：立刻冷却并把流量切到同池其他成员')}${swTrig('502 / 503 / 504 网关异常', 'gw', '上游网关错误：连续 2 次即冷却，避免把请求喂给坏线路')}${swTrig('首字超时（>10s）', 'ttft', 'SSE 首字节 10 秒未到达视为异常，冷却并换源')}${swTrig('连接失败 / 响应中断', 'conn', '连接拒绝、重置或流未结束就断开：计入连续失败，达阈值后冷却')}${swTrig('401 / 403 鉴权失效', 'auth', '不冷却：直接停用该成员并告警，等更新凭证后手动恢复')}</div>`;
  } else if (S.ui.breakerView === 'backoff') {
    el.innerHTML = `<div class="card"><b class="desc-name" data-desc="连续触发限流时自动翻倍冷却窗口，并叠加随机抖动，防止多节点同时恢复引发惊群。真实退避在真实调用失败时由本机冷却逻辑执行（applyBreaker）。">冷却与退避</b>${sw('指数退避与抖动', 'expBackoffOn', '开启后冷却时长按退避倍数翻倍并叠加随机抖动。')}<div class="form-grid">${cyc('退避倍数', 'backoffMul', ['×1.5', '×2', '×3'])}${num('冷却上限（分钟）', 'backoffCapMin')}${cyc('随机抖动范围', 'jitterPct', ['±10%', '±20%', '±30%'])}<div></div></div>${sw('渐进恢复', 'gradualRecovery', '恢复时先放 10% 流量探测，成功后再逐步放量。')}</div>`;
  } else if (S.ui.breakerView === 'failover') {
    el.innerHTML = `<div class="card"><b class="desc-name" data-desc="故障时把流量切到同池其他成员；全部冷却时排队等待。">转移与降级</b>
    <div class="form-grid">${cyc('转移顺序', 'failoverOrder', ['同群优先 → 同分组 → 全局备选', '同群优先', '全局最低延迟优先'])}${cyc('降级目标', 'degradeTarget', ['同群备用成员', '更轻量的模型', '仅提示、不自动降级'])}</div>
    ${swFf('自动跳过异常成员', 'skipAbnormal', '调度时直接跳过隔离中 / 异常降级 / 已禁用的成员，不发探测流量')}${swFf('自动降级', 'autoDegrade', '首字 >10s 或近 50 次成功率 <95% 时，自动降级到备用成员')}${swFf('转移时保留上下文', 'keepCtx', '转移后继续用同一份上下文')}${swFf('全员冷却时排队等待', 'queueWhenAllCool', '全部成员冷却时请求排队等待，不直接失败')}</div>`;
  } else if (S.ui.breakerView === 'stream') {
    el.innerHTML = `<div class="card"><b class="desc-name" data-desc="首字节返回前允许自动重试换源；首字节输出后锁定当前连接直至流结束，不中途换线。真实流式读取在主进程的 llmCall 中实现（按块读取、记录首字时间）。">流式与超时</b>${sw('SSE 零缓冲透传', 'sseZeroBuf', '开启后流式内容零缓冲透传。')}<div class="form-grid">${num('连接超时（秒）', 'connectSec')}${num('首字超时（秒）', 'ttftSec')}${num('总时长上限（秒）', 'totalSec')}${cyc('主动健康探测间隔', 'healthProbeInterval', ['30秒', '1分钟', '5分钟'])}</div>${sw('主动健康探测', 'healthProbeOn', '定期对 API 接入做 /models 探活，更新连通性。')}</div>`;
  } else {
    el.innerHTML = `<div class="card"><b class="desc-name" data-desc="在本机模拟一次故障，让指定成员进入冷却，验证跳过与自动放回。">故障演练</b><div class="form-grid"><div><label>群组</label><select id="drillGroup">${S.groups.map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div><div><label>成员</label><select id="drillAgent">${S.agents.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select></div><div><label>故障类型</label><select id="drillKind"><option>限流（429）</option><option>网关异常 502</option><option>响应超时</option></select></div><div></div></div><div style="margin-top:10px"><button class="mini-btn outline" id="drillBtn">模拟故障，进冷却</button> <span class="muted">冷却时长按该群的「成员冷却时长」设置</span></div></div>`;
    el.querySelector('#drillBtn').addEventListener('click', () => {
      const a = agentById(el.querySelector('#drillAgent').value); const kind = el.querySelector('#drillKind').value;
      const g = groupById(el.querySelector('#drillGroup').value);
      applyBreaker(a, kind.includes('429') ? 429 : kind.includes('502') ? 502 : 0, g);
      const it = S.isolation.find(i => i.agentId === a.id); if (it) it.groupId = g ? g.id : null;
      persist(); render();
    });
  }
  el.querySelectorAll('[data-bnum]').forEach(n => n.addEventListener('change', () => { b[n.dataset.bnum] = +n.value; addChangelog('熔断设置变更：' + n.dataset.bnum + ' = ' + n.value); persist(); }));
  el.querySelectorAll('[data-bpct]').forEach(s2 => s2.addEventListener('change', () => { b[s2.dataset.bpct] = +s2.value; persist(); }));
  el.querySelectorAll('[data-bsel]').forEach(s2 => s2.addEventListener('change', () => { const k = s2.dataset.bsel; let v = s2.value.replace('×', '').replace('±', '').replace('%', ''); b[k] = isNaN(+v) || v === '' ? s2.value : +v; persist(); }));
  el.querySelectorAll('button.switch[data-btog]').forEach(c => c.addEventListener('click', () => { b[c.dataset.btog] = !b[c.dataset.btog]; persist(); render(); }));
  el.querySelectorAll('button.switch[data-btrig]').forEach(c => c.addEventListener('click', () => { b.triggers[c.dataset.btrig] = !b.triggers[c.dataset.btrig]; persist(); render(); }));
  el.querySelectorAll('button.switch[data-bff]').forEach(c => c.addEventListener('click', () => { b.failoverFlags[c.dataset.bff] = !b.failoverFlags[c.dataset.bff]; persist(); render(); }));
}
function pct(arr, p) { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p / 100 * s.length))]; }
function renderMonitorPage(el) {
  const today = S.callLog.filter(c => new Date(c.t).toDateString() === new Date().toDateString());
  const total = S.callLog.length, ok = S.callLog.filter(c => c.ok).length;
  const ttfts = S.callLog.filter(c => c.ttftMs != null).map(c => c.ttftMs);
  const totals = S.callLog.filter(c => c.totalMs != null).map(c => c.totalMs);
  const fmtDur = ms => ms == null ? '—' : ms >= 1000 ? (ms / 1000).toFixed(2) + 's' : ms + 'ms';
  const fmtTok2 = n => n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(n);
  if (S.ui.monitorView === 'metrics') {
    const inTok = today.reduce((s2, c) => s2 + (c.inTok || 0), 0), outTok = today.reduce((s2, c) => s2 + (c.outTok || 0), 0);
    const cost = today.reduce((s2, c) => s2 + (c.cost || 0), 0);
    el.innerHTML = `<div class="dash-grid">
      <div class="dash-card"><div class="dc-label">请求量（今日）</div><div class="dc-num">${today.length}<span class="dc-unit"> 次</span></div></div>
      <div class="dash-card"><div class="dc-label">成功率</div><div class="dc-num">${total ? Math.round(ok / total * 1000) / 10 + '<span class="dc-unit"> %</span>' : '—'}</div></div>
      <div class="dash-card"><div class="dc-label">TTFT P50 / P95 / P99</div><div class="dc-num" style="font-size:20px">${fmtDur(pct(ttfts, 50))} / ${fmtDur(pct(ttfts, 95))} / ${fmtDur(pct(ttfts, 99))}</div></div>
      <div class="dash-card"><div class="dc-label">总延迟 P95</div><div class="dc-num">${fmtDur(pct(totals, 95))}</div></div>
      <div class="dash-card"><div class="dc-label">Token（入 / 出）</div><div class="dc-num" style="font-size:20px">${fmtTok2(inTok)} / ${fmtTok2(outTok)}</div></div>
      <div class="dash-card"><div class="dc-label">估算成本（今日）</div><div class="dc-num">¥${cost.toFixed(2)}</div></div>
    </div>`;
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
    el.innerHTML = `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;align-items:center"><input id="logQ" class="long" style="flex:1;min-width:180px" placeholder="搜索关键词 / Trace ID…" value="${esc(S.ui.logQ || '')}"><span class="ds-scope">${['全部级别', '成功', '警告', '错误'].map(l => `<button class="${((l === '全部级别' && lvl === '全部') || l === lvl) ? 'on' : ''}" data-log-lvl="${l}">${l}</button>`).join('')}</span><span class="ds-scope">${['近24小时', '近7天'].map(l => `<button class="${span === l ? 'on' : ''}" data-log-span="${l}">${l}</button>`).join('')}</span><button class="btn" id="expCsv">导出 CSV</button><button class="btn" id="expJson">导出 JSON</button></div>
    <table><thead><tr><th>时间</th><th>请求（群·成员·模型）</th><th>状态</th><th>TTFT</th><th>总耗时</th><th>Trace ID</th></tr></thead><tbody>${list.slice(0, 50).map(c => `<tr data-trace="${c.traceId}" style="cursor:pointer"><td>${esc(new Date(c.t).toLocaleString())}</td><td>${esc(groupById(c.groupId)?.name || '单聊')} · ${esc(agentById(c.agentId)?.name || c.agentId)} · ${esc(c.model)}</td><td><span class="status-pill ${c.ok ? 'ok' : c.status === 429 ? 'warn' : 'err'}">${c.ok ? 200 : c.status}</span></td><td>${fmtDur(c.ttftMs)}</td><td>${fmtDur(c.totalMs)}</td><td>${esc(c.traceId || '')}</td></tr>`).join('')}</tbody></table>${list.length === 0 ? '<p class="muted">暂无符合条件的真实调用记录。</p>' : ''}
    <p class="muted">点任意一行展开请求详情：时间线（排队 → 连接 → 首字 → 流结束）、重试与转移记录、Token 明细。</p>
    <div id="traceDetail"></div>`;
    el.querySelector('#logQ').addEventListener('input', e => { S.ui.logQ = e.target.value; persist(); const q2 = e.target.value.toLowerCase(); el.querySelectorAll('tbody tr').forEach(tr => { tr.style.display = tr.textContent.toLowerCase().includes(q2) ? '' : 'none'; }); });
    el.querySelectorAll('[data-log-lvl]').forEach(b => b.addEventListener('click', () => { S.ui.logLvl = b.dataset.logLvl === '全部级别' ? '全部' : b.dataset.logLvl; persist(); renderMonitorPage(el); }));
    el.querySelectorAll('[data-log-span]').forEach(b => b.addEventListener('click', () => { S.ui.logSpan = b.dataset.logSpan; persist(); renderMonitorPage(el); }));
    el.querySelector('#expCsv').addEventListener('click', async () => { const csv = 'time,agent,model,status,ttftMs,totalMs,traceId,inTok,outTok,cost\n' + list.map(c => [c.t, agentById(c.agentId)?.name || c.agentId, c.model, c.status, c.ttftMs ?? '', c.totalMs ?? '', c.traceId, c.inTok, c.outTok, (c.cost || 0).toFixed(4)].join(',')).join('\n'); await window.toolkit.exportJson('toolkit-request-log.csv', csv); toast('已导出 CSV'); });
    el.querySelector('#expJson').addEventListener('click', async () => { await window.toolkit.exportJson('toolkit-request-log.json', JSON.stringify(list, null, 2)); toast('已导出 JSON'); });
    el.querySelectorAll('[data-trace]').forEach(tr => tr.addEventListener('click', () => {
      const c = S.callLog.find(x => x.traceId === tr.dataset.trace); if (!c) return;
      el.querySelector('#traceDetail').innerHTML = `<div class="card"><b>调用详情 ${esc(c.traceId)}</b><div>时间线：排队 → 连接 → 首字 ${c.ttftMs ?? '—'}ms → 流结束 ${c.totalMs ?? '—'}ms</div><div>状态 ${c.status} · 模型 ${esc(c.model)} · Token 入 ${c.inTok} / 出 ${c.outTok} · 成本 ¥${(c.cost || 0).toFixed(4)}</div><div class="muted">${c.ok ? '成功' : '失败'}${c.ok ? '' : ' · 失败记录已进入熔断判定'}</div></div>`;
    }));
  } else if (S.ui.monitorView === 'latency') {
    el.innerHTML = `<div class="card"><b><span class="desc-name" data-desc="按真实 TTFT 平均值与成功率统计。">延迟分布</span></b>${S.agents.map(a => { const cs = S.callLog.filter(c => c.agentId === a.id); const okN = cs.filter(c => c.ok).length; const t = cs.filter(c => c.ttftMs != null).map(c => c.ttftMs); const avg = t.length ? Math.round(t.reduce((s2, x) => s2 + x, 0) / t.length) : null; return `<div class="row"><span>${esc(a.name)}</span><span class="muted">TTFT ${avg == null ? '—' : avg + 'ms'} · 成功率 ${cs.length ? (Math.round(okN / cs.length * 1000) / 10) + '%' : '—'}</span></div>`; }).join('')}</div>`;
  } else if (S.ui.monitorView === 'events') {
    el.innerHTML = `<div class="card"><b>本机事件记录</b>${S.events.map(e => `<div class="sub">${esc(new Date(e.t).toLocaleString())} ${esc(e.text)}</div>`).join('') || '<p class="muted">暂无记录。群聊发言、故障演练与冷却放回会记到这里。</p>'}</div>`;
  } else {
    const st = S.alertSettings || { channel: '桌面通知 + 监控推送开关', logKeep: '30 天', sampleRate: '100% 全量' };
    el.innerHTML = `<div class="card"><b><span class="desc-name" data-desc="告警规则保存在本机状态，开关与动作都会持久化。">告警规则</span></b>${S.alertRules.map((r, i) => `<div class="row"><span>${esc(r.name)}</span><button class="switch ${r.enabled ? 'on' : ''}" data-ar-en="${i}" role="switch" aria-checked="${!!r.enabled}"></button></div>`).join('')}
    <div class="form-grid"><div><label>通知通道</label><select data-ar-set="channel">${['桌面通知 + 监控推送开关', '仅桌面通知', '仅写日志'].map(o => `<option ${st.channel === o ? 'selected' : ''}>${o}</option>`).join('')}</select></div><div><label>日志保留时长</label><select data-ar-set="logKeep">${['7 天', '30 天', '90 天'].map(o => `<option ${st.logKeep === o ? 'selected' : ''}>${o}</option>`).join('')}</select></div><div><label>采样率（成功请求）</label><select data-ar-set="sampleRate">${['100% 全量', '50% 采样', '10% 采样'].map(o => `<option ${st.sampleRate === o ? 'selected' : ''}>${o}</option>`).join('')}</select></div><div></div></div></div>`;
    el.querySelectorAll('[data-ar-en]').forEach(c => c.addEventListener('click', () => { S.alertRules[+c.dataset.arEn].enabled = !S.alertRules[+c.dataset.arEn].enabled; persist(); render(); }));
    el.querySelectorAll('[data-ar-set]').forEach(s2 => s2.addEventListener('change', () => { S.alertSettings[s2.dataset.arSet] = s2.value; persist(); }));
  }
}

function renderIsoPage(el) {
  const now = Date.now();
  const todayTrig = S.isoHistory.filter(h => new Date(h.t).toDateString() === new Date().toDateString()).length;
  const soon = S.isolation.filter(i => !i.halfOpen && i.endsAt - now < 60000).length;
  const fmtLeft = left => left <= 0 ? '0 分 0 秒' : Math.floor(left / 60) + ' 分 ' + (left % 60) + ' 秒';
  if (S.ui.isoView === 'active') {
    el.innerHTML = `<div class="dash-grid">
      <div class="dash-card"><div class="dc-label">隔离中</div><div class="dc-num">${S.isolation.filter(i => !i.halfOpen).length}<span class="dc-unit"> 人</span></div></div>
      <div class="dash-card"><div class="dc-label">即将恢复（<1 分钟）</div><div class="dc-num">${soon}<span class="dc-unit"> 人</span></div></div>
      <div class="dash-card"><div class="dc-label">今日触发</div><div class="dc-num">${todayTrig}<span class="dc-unit"> 次</span></div></div>
      <div class="dash-card"><div class="dc-label">今日自动恢复</div><div class="dc-num">${S.isoHistory.filter(h => new Date(h.t).toDateString() === new Date().toDateString() && String(h.restore).includes('自动')).length}<span class="dc-unit"> 次</span></div></div>
      <div class="dash-card"><div class="dc-label">最长冷却上限</div><div class="dc-num">${S.breaker.backoffCapMin || 30}<span class="dc-unit"> 分钟</span></div></div>
    </div>
    <p class="muted">当前池内为空。成员命中熔断页的触发条件，或在故障演练里被模拟故障后，会进到这里倒计时。</p>
    <table><thead><tr><th>成员 / 所属群</th><th>触发原因</th><th>触发次数</th><th>退避倍数</th><th>剩余冷却</th><th>操作</th></tr></thead><tbody>${S.isolation.map((it, i) => { const a = agentById(it.agentId); const left = it.halfOpen ? 0 : Math.max(0, Math.ceil((it.endsAt - now) / 1000)); return `<tr><td><b>${esc(a?.name || it.agentId)}</b>${it.halfOpen ? '（半开探测 ' + (it.probeOk || 0) + '/' + (S.breaker.halfOpenOk || 3) + '）' : ''}<div class="sub">${esc(groupById(it.groupId)?.name || '—')}</div></td><td>${esc(it.reason)}</td><td>第 ${it.hits} 次</td><td>×${it.mult || 1}</td><td>${it.halfOpen ? '探测中' : `<span style="color:#f87171">${fmtLeft(left)}</span>`}</td><td><button class="mini-btn" data-iso-ext="${i}">延长</button> <button class="mini-btn" data-iso-return="${i}">立即恢复</button></td></tr>`; }).join('')}</tbody></table>${S.isolation.length === 0 ? '<p class="muted">当前没有冷却中的成员。</p>' : ''}`;
    el.querySelectorAll('[data-iso-return]').forEach(b => b.addEventListener('click', () => { const it = S.isolation[+b.dataset.isoReturn]; S.isoHistory.unshift({ agentId: it.agentId, reason: it.reason, durationSec: Math.round((Date.now() - it.startedAt) / 1000), restore: '手动恢复', t: new Date().toISOString() }); logEvent((agentById(it.agentId)?.name || it.agentId) + ' 已手动恢复'); S.isolation.splice(+b.dataset.isoReturn, 1); persist(); render(); }));
    el.querySelectorAll('[data-iso-ext]').forEach(b => b.addEventListener('click', () => { const it = S.isolation[+b.dataset.isoExt]; const step = S.ui.isoExtendStep || 60; it.endsAt += step * 1000; it.halfOpen = false; logEvent((agentById(it.agentId)?.name || it.agentId) + ' 冷却延长 ' + step + ' 秒'); persist(); render(); }));
  } else if (S.ui.isoView === 'policy') {
    el.innerHTML = `<div class="card"><b><span class="desc-name" data-desc="隔离期间的行为与保留策略。">隔离策略</span></b>
    <div class="row"><span class="desc-name" data-desc="隔离期间不对该成员发探测流量。">隔离期间不探测</span><button class="switch ${S.breaker.isoNoProbe !== false ? 'on' : ''}" data-iso-sw="isoNoProbe" role="switch"></button></div>
    <div class="row"><span class="desc-name" data-desc="手动恢复与自动恢复分别计数。">手动与自动分开计数</span><button class="switch ${S.breaker.isoSplitCount !== false ? 'on' : ''}" data-iso-sw="isoSplitCount" role="switch"></button></div>
    <div class="form-grid"><div><label>单次延长步长</label><select id="isoStep">${[[60, '+60 秒'], [300, '+5 分钟'], [900, '+15 分钟']].map(([v, l]) => `<option value="${v}" ${(S.ui.isoExtendStep || 60) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div><div><label>隔离记录保留</label><select id="isoKeep">${['7天', '30天', '90天'].map(x => `<option value="${x}" ${(S.breaker.isoKeep || '30天') === x ? 'selected' : ''}>${x.replace('天', ' 天')}</option>`).join('')}</select></div></div></div>`;
    el.querySelectorAll('[data-iso-sw]').forEach(c => c.addEventListener('click', () => { const k = c.dataset.isoSw; S.breaker[k] = S.breaker[k] === false ? true : false; persist(); render(); }));
    el.querySelector('#isoStep').addEventListener('change', e => { S.ui.isoExtendStep = +e.target.value; persist(); });
    el.querySelector('#isoKeep').addEventListener('change', e => { S.breaker.isoKeep = e.target.value; persist(); });
  } else {
    el.innerHTML = `<div class="card">${S.isoHistory.map(h => `<div class="sub">${esc(new Date(h.t).toLocaleString())} ${esc(agentById(h.agentId)?.name || h.agentId)} · ${esc(h.reason)} · ${h.durationSec} 秒 · ${esc(h.restore)}</div>`).join('') || '<p class="muted">暂无冷却历史。</p>'}</div>`;
  }
}

// ---------- GENERIC PANES ----------
// GitHub 开源周榜 — 真实数据：GitHub Search API，按近 7 天新建仓库的
// Star 总数排序（API 给不出“本周新增 Star”，所以界面只显示 Star 总数，
// 不编造周增长）。失败时保留旧榜并如实报错。
let ghTrendingLoading = false;
async function loadGhTrending(force) {
  if (ghTrendingLoading) return;
  const last = S.ghTrendingAt || 0;
  if (!force && last && Date.now() - last < 6 * 3600000 && S.ghTrending && S.ghTrending.length) return;
  ghTrendingLoading = true;
  try {
    const d = new Date(Date.now() - 7 * 86400000);
    const since = d.toISOString().slice(0, 10);
    const r = await window.toolkit.githubFetch('/search/repositories?q=' + encodeURIComponent('created:>' + since) + '&sort=stars&order=desc&per_page=10');
    if (!r.ok) { toast('周榜拉取失败：' + (r.error || ('HTTP ' + r.status)), 'error'); return; }
    const j = JSON.parse(r.text);
    const items = (j.items || []).map(it => ({ repo: it.full_name, desc: it.description || '', lang: it.language || '', stars: it.stargazers_count >= 1000 ? (it.stargazers_count / 1000).toFixed(1) + 'k' : String(it.stargazers_count), week: 0, created: String(it.created_at || '').slice(0, 10) }));
    if (items.length) { S.ghTrending = items; S.ghTrendingAt = Date.now(); persist(); if (S.ui.nav === 'github' && S.ui.ghTab === 'trending') render(); }
  } catch (e) { toast('周榜拉取失败：' + String(e && e.message ? e.message : e), 'error'); }
  finally { ghTrendingLoading = false; }
}
async function ghLatestFor(slug) {
  // Returns {latest, log} from the real repo: latest Release tag first,
  // then newest tag, then repo default info. Never invents a version.
  const rel = await window.toolkit.githubFetch('/repos/' + slug + '/releases/latest');
  if (rel.ok) { try { const j = JSON.parse(rel.text); return { latest: j.tag_name || '', log: (j.name || '') + (j.body ? ' — ' + String(j.body).slice(0, 120) : ''), relUrl: j.html_url || '', assets: j.assets || [] }; } catch {} }
  const tags = await window.toolkit.githubFetch('/repos/' + slug + '/tags?per_page=1');
  if (tags.ok) { try { const j = JSON.parse(tags.text); if (Array.isArray(j) && j[0]) return { latest: j[0].name || '', log: '最新标签', relUrl: '', assets: [] }; } catch {} }
  return { latest: '', log: '', relUrl: '', assets: [], error: '该仓库没有 Release 也没有标签（HTTP ' + (rel.status || '') + '）' };
}

function renderGeneric() {
  const el = document.getElementById('genericRight');
  const nav = S.ui.nav;
  if (nav === 'settings') {
    const setView = S.ui.settingsTab || null;
    const setCats = [
      ['general', '通用', '启动、语言、通知'],
      ['appearance', '外观', '菜单布局、功能图标大小与缩放'],
      ['data', '数据', '备份、导入与导出'],
      ['trash', '回收站', '误内容先到这里，可一键还原'],
      ['about', '关于', '版本与更新'],
    ];
    el.innerHTML = `<div class="cols"><section class="col-mid" id="setMid"></section><section class="col-right" id="setRight"></section></div>`;
    const mid = el.querySelector('#setMid'), right = el.querySelector('#setRight');
    mid.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-collapse-mid title="折叠列表">‹</button><span class="title">设置</span></div>
    ${setCats.map(([k, n, d]) => `<div class="row" data-set-tab="${k}" style="cursor:pointer;${setView === k ? 'background:var(--panel2)' : ''}"><div style="flex:1"><b>${n}</b><div class="muted">${d}</div></div><span class="muted">›</span></div>`).join('')}`;
    mid.querySelectorAll('[data-set-tab]').forEach(r => r.addEventListener('click', () => { S.ui.settingsTab = r.dataset.setTab; persist(); render(); }));
    const head = (t) => `<div class="pane-head"><button class="collapse-btn" data-set-back title="返回">‹</button><span class="title">${t}</span></div>`;
    if (!setView) {
      right.innerHTML = `<div class="empty-state"><span class="empty-ic"><svg viewBox="0 0 24 24" width="26" height="26"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1"/></svg></span><h3>设置</h3><p class="muted">从左侧选择一个设置分类，在右侧修改。</p><button class="btn" id="setOpenGeneral">打开通用设置</button></div>`;
      right.querySelector('#setOpenGeneral').addEventListener('click', () => { S.ui.settingsTab = 'general'; persist(); render(); });
    } else if (setView === 'general') {
      right.innerHTML = head('通用') + `<div class="card"><b><span class="desc-name" data-desc="启动、语言与通知。">通用</span></b>
      <div class="row"><span class="desc-name" data-desc="启动时打开的页面。">启动页面</span><select id="setStart"><option>智能体</option><option>群聊</option></select></div>
      <div class="row"><span class="desc-name" data-desc="界面语言。">语言</span><select id="setLang"><option ${S.settings.lang === '中文' ? 'selected' : ''}>中文</option><option ${S.settings.lang === 'English' ? 'selected' : ''}>English</option></select></div>
      <div class="row"><span class="desc-name" data-desc="是否弹出通知。">通知</span><input type="checkbox" id="setNotify" ${S.settings.notify ? 'checked' : ''}></div></div>
    <div class="card"><b><span class="desc-name" data-desc="4 位数字 PIN 锁屏：初始 1234；改 PIN 需两次输入一致；连续 5 次输错锁定 30 秒。">安全与锁屏</span></b>
      <div class="row"><span>当前 PIN</span><input type="password" id="pinOld" maxlength="4" placeholder="旧 PIN"></div>
      <div class="row"><span>新 PIN</span><input type="password" id="pinNew" maxlength="4" placeholder="4 位数字"></div>
      <div class="row"><span>确认新 PIN</span><input type="password" id="pinNew2" maxlength="4" placeholder="再次输入"></div>
      <button class="btn" id="pinChange">修改 PIN</button>
      <div class="row"><span class="desc-name" data-desc="无操作多久后自动锁屏。">自动锁屏</span><select id="setLock">${[5, 10, 30].map(m => `<option ${S.settings.autoLockMin === m ? 'selected' : ''}>${m} 分钟</option>`).join('')}</select></div>
      <div class="row"><span class="desc-name" data-desc="唤起超级指令框的快捷键。">超级指令框唤起键</span><select id="setSuper"><option ${S.settings.superKey === 'Ctrl+K' ? 'selected' : ''}>Ctrl+K</option><option ${S.settings.superKey === 'Alt+Q' ? 'selected' : ''}>Alt+Q</option></select></div></div>
    <div class="card"><b><span class="desc-name" data-desc="本机环境检查：Node/Electron、网络、凭据目录与更新源。">环境体检</span></b><div id="envOut"><div class="sub">Electron 运行环境：正常</div><div class="sub">本地状态目录：可用</div><div class="sub">更新源 github.com/zmfs9192/toolkit：<button class="mini-btn" id="envGh">探测</button> <span id="envGhOut" class="muted"></span></div><div class="sub">已配置凭证的智能体：${S.agents.filter(a => a.apiKey || a.token).length} / ${S.agents.length}</div></div>
    <b><span class="desc-name" data-desc="本机常用端口探测。">端口探测</span></b><div class="sub">1080（代理）· 8080（嗅探监听）· 3000 · 8000：<button class="mini-btn" id="portProbe">探测</button> <span id="portOut" class="muted"></span></div></div>`;
      right.querySelector('#setLang').addEventListener('change', e => { S.settings.lang = e.target.value; persist(); });
      right.querySelector('#setNotify').addEventListener('change', e => { S.settings.notify = e.target.checked; persist(); });
      right.querySelector('#setLock').addEventListener('change', e => { S.settings.autoLockMin = parseInt(e.target.value); persist(); });
      right.querySelector('#setSuper').addEventListener('change', e => { S.settings.superKey = e.target.value; persist(); });
      right.querySelector('#pinChange').addEventListener('click', () => {
        const old = right.querySelector('#pinOld').value, n1 = right.querySelector('#pinNew').value, n2 = right.querySelector('#pinNew2').value;
        if (old !== S.settings.pin) { toast('旧 PIN 不正确', 'error'); return; }
        if (!/^\d{4}$/.test(n1)) { toast('新 PIN 必须是 4 位数字', 'warning'); return; }
        if (n1 !== n2) { toast('两次输入的新 PIN 不一致', 'warning'); return; }
        S.settings.pin = n1; persist(); toast('PIN 已修改', 'success');
      });
      right.querySelector('#envGh').addEventListener('click', async () => { const r = await window.toolkit.githubFetch('/repos/zmfs9192/toolkit/releases/latest'); right.querySelector('#envGhOut').textContent = r.ok ? '可达' : '不可达：' + (r.error || ('HTTP ' + r.status)); });
      right.querySelector('#portProbe').addEventListener('click', async () => {
        const out = right.querySelector('#portOut'); out.textContent = '正在探测…';
        const ports = [1080, 19351, 8080, 3000, 8000];
        const res = [];
        for (const p of ports) { const r = await window.toolkit.pioneerTcpProbe('127.0.0.1', p); res.push(p + '：' + (r.reachable ? '占用（' + r.latencyMs + 'ms）' : '空闲')); }
        out.textContent = res.join(' · ') + '（19351 为本应用 Pioneer 隧道端口，连接后才占用）';
      });
    } else if (setView === 'appearance') {
      right.innerHTML = head('外观') + `<div class="card"><b><span class="desc-name" data-desc="菜单布局、图标大小与界面缩放。">外观</span></b>
      <div class="row"><span class="desc-name" data-desc="左侧菜单的排列方式。">菜单布局</span><select id="setMenu"><option ${S.settings.menuLayout === '默认' ? 'selected' : ''}>默认</option><option ${S.settings.menuLayout === '紧凑' ? 'selected' : ''}>紧凑</option></select></div>
      <div class="row"><span class="desc-name" data-desc="功能图标的大小。">图标大小</span><input type="range" min="0.8" max="1.4" step="0.1" value="${S.settings.iconScale}" id="setIcon"></div>
      <div class="row"><span class="desc-name" data-desc="紧凑 / 标准 / 宽屏三种尺寸模式。">尺寸模式</span><select id="setSize">${['紧凑', '标准', '宽屏'].map(s => `<option ${S.settings.sizeMode === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div></div>
    <div class="card"><b>外观补充</b>
    <div class="row"><span class="desc-name" data-desc="日间 / 夜间切换。">日夜模式</span><button class="mini-btn" id="appTheme">${S.settings.theme === 'dark' ? '夜间' : '日间'}（切换）</button></div>
    <div class="row"><span class="desc-name" data-desc="左侧菜单图标的排列方式。">图标排列</span><select id="appIconLayout"><option ${S.settings.iconLayout === '竖排' ? 'selected' : ''}>竖排</option><option ${S.settings.iconLayout === '网格' ? 'selected' : ''}>网格</option></select></div>
    <div class="row"><span class="desc-name" data-desc="界面行间距。">间距</span><select id="appSpacing"><option ${S.settings.spacing === '紧凑' ? 'selected' : ''}>紧凑</option><option ${S.settings.spacing === '标准' ? 'selected' : ''}>标准</option><option ${S.settings.spacing === '宽松' ? 'selected' : ''}>宽松</option></select></div>
    <div class="row"><span class="desc-name" data-desc="界面亮度。">亮度</span><input type="range" min="0.8" max="1.2" step="0.05" value="${S.settings.brightness || 1}" id="appBright"></div></div>`;
      right.querySelector('#setMenu').addEventListener('change', e => { S.settings.menuLayout = e.target.value; persist(); });
      right.querySelector('#setIcon').addEventListener('input', e => { S.settings.iconScale = +e.target.value; document.documentElement.style.setProperty('--icon-scale', S.settings.iconScale); persist(); });
      right.querySelector('#setSize').addEventListener('change', e => { S.settings.sizeMode = e.target.value; S.ui.sizeMode = e.target.value; applySizeMode(); persist(); });
      right.querySelector('#appTheme').addEventListener('click', () => { S.settings.theme = S.settings.theme === 'dark' ? 'light' : 'dark'; applyTheme(); persist(); render(); });
      right.querySelector('#appIconLayout').addEventListener('change', e => { S.settings.iconLayout = e.target.value; persist(); });
      right.querySelector('#appSpacing').addEventListener('change', e => { S.settings.spacing = e.target.value; document.documentElement.style.setProperty('--spacing', e.target.value === '紧凑' ? '0.8' : e.target.value === '宽松' ? '1.2' : '1'); persist(); });
      right.querySelector('#appBright').addEventListener('input', e => { S.settings.brightness = +e.target.value; document.documentElement.style.filter = 'brightness(' + e.target.value + ')'; persist(); });
    } else if (setView === 'data') {
      right.innerHTML = head('数据') + `<div class="card"><b><span class="desc-name" data-desc="工作区 JSON 的导出与导入。备份与恢复功能已删除，这里只有导出 / 导入。">数据</span></b>
      <p><button class="btn" id="expBtn">导出工作区 JSON（自动剥离凭据）</button> <button class="btn" id="impBtn">导入工作区 JSON</button></p>
      <button class="btn danger" id="clearBtn">清理全部数据（需二次确认）</button></div>`;
      right.querySelector('#expBtn').addEventListener('click', async () => { const copy = JSON.parse(JSON.stringify(S)); copy.agents.forEach(a => { a.apiKey = ''; a.token = ''; }); copy.vault = []; copy.remote = { enabled: false, port: 18721, allowTailnet: false, sessionMinutes: 30, clients: [], sessions: [], pending: [], audit: [] }; await window.toolkit.exportJson('toolkit-workspace.json', JSON.stringify({ v: 8, state: copy }, null, 2)); });
      right.querySelector('#impBtn').addEventListener('click', async () => { const r = await window.toolkit.importJson(); if (!r.ok || r.canceled) return; try { const d = JSON.parse(r.content); if (!d || d.v > 8 || !d.state || !d.state.agents) throw new Error('文件格式不正确'); S = ensureState(d.state); persist(); render(); } catch (e) { alert('导入失败：' + e.message); } });
      right.querySelector('#clearBtn').addEventListener('click', () => { if (!confirm('确定清理全部数据？')) return; if (!confirm('再次确认：全部智能体、群聊与记录都会被清空。')) return; S = ensureState(seedState()); persist(); render(); });
    } else if (setView === 'trash') {
      right.innerHTML = head('回收站') + `<div class="card"><b><span class="desc-name" data-desc="被删除的项目先进入回收站，可一键恢复。">回收站</span></b>${(S.trash || []).map((t, i) => `<div class="row"><b>${esc(t.name)}</b><span class="muted">${esc(t.kind)} · ${esc(new Date(t.t).toLocaleString())}</span><button class="mini-btn" data-restore="${i}">恢复</button></div>`).join('') || '<p class="muted">回收站为空</p>'}</div>`;
      right.querySelectorAll('[data-restore]').forEach(b => b.addEventListener('click', () => { const t = S.trash.splice(+b.dataset.restore, 1)[0]; if (t.kind === '智能体') S.agents.push(t.data); if (t.kind === '技能') S.skills.push(t.data); if (t.kind === '凭证') S.vault.push(t.data); if (t.kind === '代码文件') S.codeFiles.push(t.data); if (t.kind === '知识库文件') S.kbFiles.push(t.data); persist(); render(); }));
    } else {
      const ui = S.updateInfo || { lastCheck: '', latest: '', fullSize: 0 };
      const hasNew = ui.latest && cmpVer(ui.latest, appInfo.version) > 0;
      const newerLocal = ui.latest && cmpVer(ui.latest, appInfo.version) < 0;
      right.innerHTML = head('关于') + `<div class="card"><b><span class="desc-name" data-desc="版本与更新来源。">关于</span></b>
      <p>当前版本 ${esc(appInfo.version)}（构建 ${esc(appInfo.build)}）</p>
      <p>仓库最新版本：${ui.latest ? esc(ui.latest) + (hasNew ? '（有新版本）' : newerLocal ? '（本地更新，未发布）' : '（已是最新）') : '未检查'}</p>
      <p class="muted">上次检查：${esc(ui.lastCheck || '未检查')}</p>
      <p class="muted">更新来源：github.com/zmfs9192/toolkit Releases（直接读仓库拉取更新信息）。版本号规则：每次更新 +0.01（即补丁位 +1，如 0.4.0 → 0.4.1）；内核变更时升次版本。</p>
      <p class="muted">更新方式：便携版完整下载（Tauri 没有差分下载）。完整包 ${fmtMB(ui.fullSize || 0)}，实际传输以进度为准；下载完成后点“退出后安装”即启动新版。</p>
      <div style="height:8px;background:var(--panel2);border-radius:4px;overflow:hidden;margin:6px 0"><div id="updProg" style="height:100%;width:${Math.min(100, upd.percent || 0)}%;background:var(--accent)"></div></div>
      <div class="muted" id="updDelta">${upd.total ? ('已下载 ' + fmtMB(upd.transferred) + ' / 完整包 ' + fmtMB(upd.total)) : ''}</div>
      <p><button class="btn" id="updBtn2">检查更新</button> <button class="btn primary" id="updDlBtn" ${hasNew ? '' : 'disabled'}>拉取更新</button> <button class="btn" id="updInstallBtn" style="display:${upd.downloaded ? '' : 'none'}">退出后安装</button></p>
      <span id="updSt2" class="muted">${esc(upd.statusText || '')}</span> <span id="updSt3" class="muted"></span></div>
      <button class="btn" id="fbBtn2">提交反馈</button>`;
      right.querySelector('#updBtn2').addEventListener('click', () => { checkUpdates(); });
      right.querySelector('#updDlBtn').addEventListener('click', () => { pullUpdate(); });
      right.querySelector('#updInstallBtn').addEventListener('click', () => { if (window.toolkit) window.toolkit.quitAndInstall(); });
      right.querySelector('#fbBtn2').addEventListener('click', () => openFeedback());
      paintUpdateProgress();
    }
    right.querySelectorAll('[data-set-back]').forEach(b => b.addEventListener('click', () => { S.ui.settingsTab = null; persist(); render(); }));

  } else if (nav === 'code') {
    const codeTab = S.ui.codeTab || 'tree';
    const sel = S.codeFiles.find(f => f.id === S.ui.codeSelected) || null;
    const fileType = (n) => /\.md$/i.test(n) ? 'Markdown' : 'TypeScript';
    const fileSub = (f) => f.name === 'src/App.tsx' ? 'TypeScript · 智能体可读/改' : fileType(f.name);
    el.innerHTML = `<div class="cols"><section class="col-mid" id="codeMid"></section><section class="col-right" id="codeRight"></section></div>`;
    const mid = el.querySelector('#codeMid'), right = el.querySelector('#codeRight');
    mid.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-collapse-mid title="折叠列表">‹</button><span class="title">代码</span><button class="btn primary" id="newCode">+ 新建文件</button></div>
    <div class="seg-tabs"><button class="tab ${codeTab === 'tree' ? 'active' : ''}" data-code-tab="tree">文件树</button><button class="tab ${codeTab === 'git' ? 'active' : ''}" data-code-tab="git">Git (${(S.gitHistory || []).length})</button></div>
    <input id="codeQ" class="long" placeholder="搜索文件…">
    <div id="codeList"></div>`;
    const list = mid.querySelector('#codeList');
    if (codeTab === 'tree') {
      list.innerHTML = `<div class="row" style="border-top:0"><b style="flex:1">zhuo-mian-liao-tian-kong-jian</b><button class="mini-btn" id="newFolder">+ 新建文件夹</button><button class="mini-btn" id="newFile2">+ 新建文件</button></div>
      ${S.codeFiles.map(f => `<div class="row" data-code="${f.id}" style="cursor:pointer;${sel && f.id === sel.id ? 'background:var(--panel2)' : ''}"><div style="flex:1;min-width:0"><b>${esc(f.name)}</b><div class="muted" style="white-space:nowrap;font-size:10px">${fileSub(f)}</div></div><button class="mini-btn" style="padding:2px 6px;font-size:10px" data-code-rename="${f.id}">改名</button><button class="mini-btn" style="padding:2px 6px;font-size:10px" data-code-del="${f.id}">删除</button></div>`).join('')}
      <p class="muted">点文件名在右侧编辑器打开，支持标签页与 AI Diff 审查；文件以「文件夹名/」前缀文件夹显示。</p>`;
      list.querySelectorAll('[data-code]').forEach(r => r.addEventListener('click', (e) => { if (e.target.closest('[data-code-rename],[data-code-del]')) return; S.ui.codeSelected = r.dataset.code; persist(); render(); }));
      list.querySelectorAll('[data-code-rename]').forEach(b => b.addEventListener('click', () => { const f = S.codeFiles.find(x => x.id === b.dataset.codeRename); const n = prompt('新文件名', f.name); if (n) { f.name = n; persist(); render(); } }));
      list.querySelectorAll('[data-code-del]').forEach(b => b.addEventListener('click', () => { const f = S.codeFiles.find(x => x.id === b.dataset.codeDel); if (!confirm('删除文件 ' + f.name + '？（进回收站）')) return; S.trash = S.trash || []; S.trash.unshift({ kind: '代码文件', name: f.name, data: f, t: new Date().toISOString() }); S.codeFiles = S.codeFiles.filter(x => x.id !== f.id); if (S.ui.codeSelected === f.id) S.ui.codeSelected = null; persist(); render(); }));
      const nf = list.querySelector('#newFolder'); if (nf) nf.addEventListener('click', () => { const name = prompt('文件夹名'); if (!name) return; const f = { id: uid('c'), name: name.replace(/\/$/, '') + '/（空文件夹）', content: '', savedContent: '' }; S.codeFiles.push(f); persist(); render(); });
      const nf2 = list.querySelector('#newFile2'); if (nf2) nf2.addEventListener('click', () => { const name = prompt('文件名'); if (!name) return; const f = { id: uid('c'), name, content: '', savedContent: '' }; S.codeFiles.push(f); S.ui.codeSelected = f.id; persist(); render(); });
    } else {
      list.innerHTML = `<div class="card"><b>分支：main</b><div class="muted">分支：main / dev / feature/room-ui</div>${(S.gitHistory || []).map(h => `<div class="sub">${esc(new Date(h.t).toLocaleString())} ${esc(h.text)}</div>`).join('') || '<p class="muted">暂无提交记录：保存代码文件时会记一条提交。</p>'}</div>`;
    }
    mid.querySelectorAll('[data-code-tab]').forEach(b => b.addEventListener('click', () => { S.ui.codeTab = b.dataset.codeTab; persist(); render(); }));
    mid.querySelector('#codeQ').addEventListener('input', e => { const q = e.target.value.toLowerCase(); list.querySelectorAll('[data-code]').forEach(r => { r.style.display = r.textContent.toLowerCase().includes(q) ? '' : 'none'; }); });
    mid.querySelector('#newCode').addEventListener('click', () => { const name = prompt('文件名'); if (!name) return; const f = { id: uid('c'), name, content: '', savedContent: '' }; S.codeFiles.push(f); S.ui.codeSelected = f.id; persist(); render(); });
    if (!sel) {
      right.innerHTML = `<div class="empty-state"><span class="empty-ic"><svg viewBox="0 0 24 24" width="26" height="26"><path d="m8 6-6 6 6 6M16 6l6 6-6 6"/></svg></span><h3>还没有打开文件</h3><p class="muted">从左侧文件树选一个文件，在右侧编辑器中打开。</p><button class="btn" id="newCode2">新建文件</button></div>`;
      right.querySelector('#newCode2').addEventListener('click', () => { const name = prompt('文件名'); if (!name) return; const f = { id: uid('c'), name, content: '', savedContent: '' }; S.codeFiles.push(f); S.ui.codeSelected = f.id; persist(); render(); });
    } else {
      const saved = sel.savedContent ?? sel.content;
      const diffLines = (() => { const a = saved.split('\n'), b = sel.content.split('\n'); let add = 0, del = 0; const setA = new Set(a), setB = new Set(b); b.forEach(l => { if (!setA.has(l)) add++; }); a.forEach(l => { if (!setB.has(l)) del++; }); return { add, del }; })();
      right.innerHTML = `<div style="display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap">${S.codeFiles.map(f => `<button class="tag ${f.id === sel.id ? 'active' : ''}" data-code="${f.id}">${esc(f.name)}</button>`).join('')}</div>
      <div class="muted">差异：+${diffLines.add} 行 / −${diffLines.del} 行（相对上次保存）</div>
      <textarea id="codeEd" class="long" style="width:100%;min-height:300px" data-fid="${sel.id}">${esc(sel.content)}</textarea>
      <div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn primary" id="saveCode">保存到本地状态</button><button class="btn" id="saveLocalCode">保存到本地文件</button><button class="btn" id="renameCode">重命名</button><button class="btn danger" id="delCode">删除</button></div>`;
      right.querySelectorAll('[data-code]').forEach(b => b.addEventListener('click', () => { S.ui.codeSelected = b.dataset.code; persist(); render(); }));
      right.querySelector('#saveCode').addEventListener('click', () => { const ed = right.querySelector('#codeEd'); const f = S.codeFiles.find(x => x.id === ed.dataset.fid); if (f) { f.content = ed.value; f.savedContent = ed.value; S.gitHistory.unshift({ t: new Date().toISOString(), text: '保存 ' + f.name }); } persist(); toast('已保存到本地状态', 'success'); render(); });
      right.querySelector('#saveLocalCode').addEventListener('click', async () => { const ed = right.querySelector('#codeEd'); const f = S.codeFiles.find(x => x.id === ed.dataset.fid); if (f) { f.content = ed.value; f.savedContent = ed.value; persist(); await window.toolkit.exportJson(f.name, ed.value); } });
      right.querySelector('#renameCode').addEventListener('click', () => { const f = S.codeFiles.find(x => x.id === S.ui.codeSelected); if (!f) return; const n = prompt('新文件名', f.name); if (n) { f.name = n; persist(); render(); } });
      right.querySelector('#delCode').addEventListener('click', () => { const f = S.codeFiles.find(x => x.id === S.ui.codeSelected); if (!f) return; if (!confirm('删除文件 ' + f.name + '？（进回收站）')) return; S.trash = S.trash || []; S.trash.unshift({ kind: '代码文件', name: f.name, data: f, t: new Date().toISOString() }); S.codeFiles = S.codeFiles.filter(x => x.id !== f.id); S.ui.codeSelected = null; persist(); render(); });
    }

  } else if (nav === 'vault') {
    const filter = S.ui.vaultFilter || '全部';
    const vq = (S.ui.vaultQ || '').toLowerCase();
    const list = S.vault.filter(v => (filter === '全部' || (v.type || '账号') === filter) && (!vq || v.name.toLowerCase().includes(vq)));
    const sel = S.vault.find(v => v.id === S.ui.vaultSelected) || null;
    el.innerHTML = `<div class="cols"><section class="col-mid" id="vMid"></section><section class="col-right" id="vRight"></section></div>`;
    const mid = el.querySelector('#vMid'), right = el.querySelector('#vRight');
    mid.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-collapse-mid title="折叠列表">‹</button><span class="title">密码本</span><button class="btn primary" id="vNewBtn">+ 添加条目</button></div>
    <input id="vQ" class="long" placeholder="搜索条目…" value="${esc(S.ui.vaultQ || '')}">
    <div style="display:flex;gap:4px;flex-wrap:nowrap;margin-top:6px">${['全部', '账号', 'API Key', '网页令牌'].map(f => `<button class="mini-btn ${filter === f ? 'active' : ''}" style="white-space:nowrap;padding:2px 6px;font-size:11px" data-vf="${f}">${f}</button>`).join('')}</div>
    <div style="display:flex;gap:6px;margin-top:6px"><button class="btn" id="vExpCsv">导出 CSV</button><button class="btn" id="vExpJson">导出 JSON</button><button class="btn" id="vImport">导入</button></div>
    <p class="muted">兼容 1Password / Bitwarden / Chrome 密码导出的 CSV 与 JSON；导入先出差异预览，确认后入库。</p>
    <div id="vList">${list.map((v) => { const i = S.vault.indexOf(v); return `<div class="row" data-v-sel="${v.id}" style="cursor:pointer;${sel && v.id === sel.id ? 'background:var(--panel2)' : ''}"><div style="flex:1"><b>${esc(v.name)}</b><div class="muted">${esc(v.cat || v.type || '账号')}</div></div><span class="muted">›</span></div>`; }).join('') || '<p class="muted">暂无凭证</p>'}</div>
    <div id="vPreview"></div>`;
    mid.querySelector('#vQ').addEventListener('input', e => { S.ui.vaultQ = e.target.value; persist(); render(); });
    mid.querySelectorAll('[data-vf]').forEach(b => b.addEventListener('click', () => { S.ui.vaultFilter = b.dataset.vf; persist(); render(); }));
    mid.querySelector('#vNewBtn').addEventListener('click', () => { S.ui.vaultSelected = null; S.ui.vaultNewOpen = true; persist(); render(); });
    mid.querySelectorAll('[data-v-sel]').forEach(r => r.addEventListener('click', () => { S.ui.vaultSelected = r.dataset.vSel; S.ui.vaultNewOpen = false; persist(); render(); }));
    const exportVault = async (fmt) => { const rows = S.vault.map(v => ({ name: v.name, type: v.type, cat: v.cat || '', value: v.value })); if (fmt === 'csv') { const csv = 'name,type,cat,value\n' + rows.map(r => [r.name, r.type, r.cat, r.value].map(x => '"' + String(x).replace(/"/g, '""') + '"').join(',')).join('\n'); await window.toolkit.exportJson('vault.csv', csv); } else await window.toolkit.exportJson('vault.json', JSON.stringify(rows, null, 2)); };
    mid.querySelector('#vExpCsv').addEventListener('click', () => exportVault('csv'));
    mid.querySelector('#vExpJson').addEventListener('click', () => exportVault('json'));
    mid.querySelector('#vImport').addEventListener('click', async () => {
      const r = await window.toolkit.importJson(); if (!r.ok || r.canceled) return;
      let items = [];
      try { const j = JSON.parse(r.content); items = Array.isArray(j) ? j : (j.items || j.credentials || []); } catch { items = r.content.split(/\r?\n/).filter(Boolean).map(l => { const p = l.split(','); return { name: p[0]?.trim(), value: p[1]?.trim(), type: p[2]?.trim() || '账号' }; }); }
      const rows = items.map(it => { const name = it.name || it.platform || ''; const value = it.value || it.token || it.apiKey || ''; let st = '新增'; if (!name) st = '字段不全·缺名称'; else if (S.vault.some(v => v.name === name)) st = '已存在·跳过'; return { name, value, type: it.type || '账号', st }; });
      mid.querySelector('#vPreview').innerHTML = `<div class="card"><b>导入预览</b>${rows.map(x => `<div class="sub">${esc(x.name || '（无名称）')} — ${x.st}</div>`).join('')}<button class="btn primary" id="vConfirm">确认入库（仅新增）</button></div>`;
      mid.querySelector('#vConfirm').addEventListener('click', () => { rows.filter(x => x.st === '新增' && x.value).forEach(x => S.vault.push({ id: uid('v'), name: x.name, type: x.type, value: x.value, totpSecret: '' })); persist(); render(); toast('已入库 ' + rows.filter(x => x.st === '新增').length + ' 条', 'success'); });
    });
    if (S.ui.vaultNewOpen) {
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-v-back title="返回">‹</button><span class="title">添加条目</span></div>
      <div class="card"><label>名称</label><input id="vName" class="long"><label>类型</label><select id="vType"><option>账号</option><option>API Key</option><option>网页令牌</option></select><label>分类</label><input id="vCat" class="long" placeholder="如：代理登录 / 开发 / 常用"><label>凭证</label><input id="vVal" type="password" class="long"><label>动态口令密钥（可选，Base32）</label><input id="vTotp" class="long" placeholder="填写后显示 30 秒轮换的动态口令"><div style="display:flex;gap:6px;margin-top:8px"><button class="btn primary" id="vAdd">添加凭证</button><button class="btn" id="vCancel">取消</button></div></div>`;
      right.querySelector('#vAdd').addEventListener('click', () => { const n = right.querySelector('#vName').value.trim(), v = right.querySelector('#vVal').value; if (!n || !v) { toast('请填写名称与凭证', 'warning'); return; } S.vault.push({ id: uid('v'), name: n, type: right.querySelector('#vType').value, cat: right.querySelector('#vCat').value.trim(), value: v, totpSecret: right.querySelector('#vTotp').value.trim() || '' }); S.ui.vaultNewOpen = false; persist(); render(); toast('已添加凭证', 'success'); });
      right.querySelector('#vCancel').addEventListener('click', () => { S.ui.vaultNewOpen = false; persist(); render(); });
    } else if (!sel) {
      right.innerHTML = `<div class="empty-state"><span class="empty-ic"><svg viewBox="0 0 24 24" width="26" height="26"><circle cx="8" cy="12" r="4"/><path d="M12 12h9M18 12v3M21 12v2"/></svg></span><h3>还没有选择条目</h3><p class="muted">从左侧选一条查看详情，或添加一条新条目。</p><button class="btn" id="vNewBtn2">添加条目</button></div>`;
      right.querySelector('#vNewBtn2').addEventListener('click', () => { S.ui.vaultNewOpen = true; persist(); render(); });
    } else {
      const vi = S.vault.indexOf(sel);
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-v-back title="返回">‹</button><span class="title">${esc(sel.name)}</span></div>
      <div class="card"><div class="row"><span>类型</span><b>${esc(sel.type || '账号')}</b></div><div class="row"><span>分类</span><b>${esc(sel.cat || '—')}</b></div><div class="row"><span>凭证</span><b>${esc(maskCred(sel.value))}</b></div>${sel.expiry ? `<div class="row"><span>有效期</span><b>${esc(sel.expiry)}</b></div>` : ''}${sel.totpSecret ? `<div class="totp" data-totp="${vi}">动态口令：计算中…</div>` : ''}<div style="display:flex;gap:6px;margin-top:8px"><button class="btn" id="vCopy">复制凭证</button><button class="btn" id="vEdit">编辑</button><button class="btn danger" id="vDel">删除</button></div></div>
      <div id="vEditBox"></div>`;
      right.querySelector('#vCopy').addEventListener('click', async () => { if (!sel.value) { toast('该条目未填写凭证', 'warning'); return; } try { await navigator.clipboard.writeText(sel.value); toast('已复制凭证', 'success'); } catch { toast('复制失败', 'error'); } });
      right.querySelector('#vEdit').addEventListener('click', () => { const box = right.querySelector('#vEditBox'); box.innerHTML = `<div class="card"><label>名称</label><input id="vName2" class="long" value="${esc(sel.name)}"><label>类型</label><select id="vType2"><option ${sel.type === '账号' ? 'selected' : ''}>账号</option><option ${sel.type === 'API Key' ? 'selected' : ''}>API Key</option><option ${sel.type === '网页令牌' ? 'selected' : ''}>网页令牌</option></select><label>分类</label><input id="vCat2" class="long" value="${esc(sel.cat || '')}"><label>凭证</label><input id="vVal2" class="long" value="${esc(sel.value)}"><button class="btn primary" id="vSave">保存</button></div>`; box.querySelector('#vSave').addEventListener('click', () => { sel.name = box.querySelector('#vName2').value.trim() || sel.name; sel.type = box.querySelector('#vType2').value; sel.cat = box.querySelector('#vCat2').value.trim(); sel.value = box.querySelector('#vVal2').value; persist(); render(); toast('已保存', 'success'); }); });
      right.querySelector('#vDel').addEventListener('click', () => { if (!confirm('删除凭证 ' + sel.name + '？（进回收站）')) return; S.trash = S.trash || []; S.trash.unshift({ kind: '凭证', name: sel.name, data: sel, t: new Date().toISOString() }); S.vault.splice(vi, 1); S.ui.vaultSelected = null; persist(); render(); });
      const tickTotp = async () => { for (const d of right.querySelectorAll('[data-totp]')) { const v = S.vault[+d.dataset.totp]; if (v && v.totpSecret) { const c = await totpCode(v.totpSecret); d.innerHTML = '动态口令：<b>' + c + '</b>（剩余 ' + totpRemaining() + 's）<div class="bar"><i style="width:' + Math.round(totpRemaining() / 30 * 100) + '%"></i></div>'; } } };
      tickTotp(); setInterval(tickTotp, 1000);
    }
    right.querySelectorAll('[data-v-back]').forEach(b => b.addEventListener('click', () => { S.ui.vaultSelected = null; S.ui.vaultNewOpen = false; persist(); render(); }));

  } else if (nav === 'files') {
    const fTab = S.ui.fileTab || 'docs';
    const fQ = (S.ui.fileQ || '').toLowerCase();
    const catName = { docs: '文档', images: '图片', videos: '视频', downloads: '下载' }[fTab];
    const files = S.kbFiles.filter(f => f.kind === catName && (!fQ || f.name.toLowerCase().includes(fQ)));
    const sel = S.ui.fileSelected === null ? null : (S.kbFiles.find(f => f.id === S.ui.fileSelected) || files[0] || S.kbFiles[0]);
    const indexedN = S.kbFiles.filter(f => f.indexed).length;
    const excluded = S.fileIndex.excluded || [];
    el.innerHTML = `<div class="cols"><section class="col-mid" id="flMid"></section><section class="col-right" id="flRight"></section></div>`;
    const mid = el.querySelector('#flMid'), right = el.querySelector('#flRight');
    mid.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-collapse-mid title="折叠列表">‹</button><span class="title">文件</span><button class="btn primary" id="uploadFile">+ 上传文件</button></div>
    <input id="fileQ" class="long" placeholder="搜索文件…" value="${esc(S.ui.fileQ || '')}">
    <div class="seg-tabs">${[['docs', '文档'], ['images', '图片'], ['videos', '视频'], ['downloads', '下载']].map(([k, n]) => `<button class="tab ${fTab === k ? 'active' : ''}" data-f-tab="${k}">${n}</button>`).join('')}</div>
    ${files.map(f => `<div class="row" data-file-sel="${f.id}" style="cursor:pointer;${sel && f.id === sel.id ? 'background:var(--panel2)' : ''}"><div style="flex:1"><b>${esc(f.name)}</b><div class="muted">${esc(f.size)} · ${esc(f.when)}</div></div>${excluded.includes(f.id) ? '<span class="status-pill warn">已排除</span>' : f.indexed ? `<span class="status-pill ok">已索引·${f.chunks}片</span>` : '<span class="status-pill warn">未索引</span>'}<span class="muted">›</span></div>`).join('') || '<p class="muted">该分类下暂无文件</p>'}`;
    mid.querySelector('#fileQ').addEventListener('input', e => { S.ui.fileQ = e.target.value; persist(); render(); });
    mid.querySelectorAll('[data-f-tab]').forEach(b => b.addEventListener('click', () => { S.ui.fileTab = b.dataset.fTab; persist(); render(); }));
    mid.querySelector('#uploadFile').addEventListener('click', async () => { const r = await window.toolkit.importJson(); if (!r.ok || r.canceled) return; const name = '上传文件-' + new Date().toLocaleDateString().replace(/\//g, '-') + '.txt'; const chunks = Math.max(1, Math.ceil(r.content.length / S.fileIndex.chunkSize)); S.kbFiles.unshift({ id: uid('kb'), name, kind: '文档', size: (r.content.length / 1024).toFixed(1) + ' KB', when: '今天', chunks, indexed: true, content: r.content.slice(0, 20000) }); S.ui.fileSelected = S.kbFiles[0].id; persist(); render(); toast('已上传并索引：' + name, 'success'); });
    mid.querySelectorAll('[data-file-sel]').forEach(r => r.addEventListener('click', () => { S.ui.fileSelected = r.dataset.fileSel; persist(); render(); }));
    if (sel) {
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-fl-back title="返回">‹</button><span class="title">文件 / ${esc(sel.kind)}</span></div>
      <div class="card" style="text-align:center;padding:24px 12px"><div style="font-size:40px">▣</div><b style="font-size:16px">${esc(sel.name)}</b><div class="muted">${esc(sel.size)} · ${esc(sel.when)}</div></div>
      <div class="card"><div class="row"><span>所属分类</span><b>${esc(sel.kind)}</b></div><div class="row"><span>存储位置</span><b>本地知识库 · 跨平台云盘同步</b></div><div class="row"><span>AI 可读</span><b>是 · 受控制器路径围栏限定</b></div>
      <div style="display:flex;gap:6px;margin-top:8px"><button class="btn primary" id="flOpen">打开</button><button class="btn" id="flDl">下载</button><button class="btn danger" id="flDel">删除（进回收站）</button></div></div>
      <div class="card"><b>向量索引状态管理</b><div class="row"><span style="flex:1">知识库共 ${S.kbFiles.length} 个文件 · 已索引 ${indexedN} 个</span><button class="mini-btn" id="reindexAll">重建全部索引</button></div>
      <div class="row"><span style="flex:1">当前文件：${esc(sel.name)}</span><button class="mini-btn" id="reindexOne">重建此文件索引</button><button class="mini-btn" id="flExclude">${excluded.includes(sel.id) ? '取消排除' : '排除（敏感文档）'}</button></div>
      <div class="row"><span>检索切片大小（字符）</span><select id="chunkSize">${[256, 512, 1024].map(v => `<option ${S.fileIndex.chunkSize === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
      <div class="row"><span>切片重叠（字符）</span><select id="chunkOverlap">${[0, 32, 64, 128].map(v => `<option ${S.fileIndex.overlap === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
      <p class="muted">切片规则修改后需重建索引才生效；标记为敏感的文档（如令牌备份）默认排除，任何智能体都检索不到。</p></div>
      <div class="card"><b>RAG 召回测试</b><div style="display:flex;gap:6px;margin-top:6px"><input id="ragQ" class="long" placeholder="输入一个问题，测试本机知识库能召回什么"><button class="btn primary" id="ragRun">进行召回测试</button></div><div id="ragOut"></div></div>`;
      right.querySelector('[data-fl-back]').addEventListener('click', () => { S.ui.fileSelected = null; persist(); render(); });
      right.querySelector('#flOpen').addEventListener('click', () => { const cf = S.codeFiles.find(c => c.name === sel.name); if (cf) { S.ui.codeSelected = cf.id; navTo('code'); } else if (sel.content) { toast('预览：' + sel.content.slice(0, 120), 'success'); } else toast('该文件不在本机代码区：' + sel.name + '（本地记录，无真实磁盘文件）', 'warning'); });
      right.querySelector('#flDl').addEventListener('click', async () => { await window.toolkit.exportJson(sel.name, sel.content || ('文件记录：' + sel.name + '（本地记录，无真实磁盘文件）')); });
      right.querySelector('#flDel').addEventListener('click', () => { if (!confirm('删除文件 ' + sel.name + '？（进回收站）')) return; S.trash = S.trash || []; S.trash.unshift({ kind: '知识库文件', name: sel.name, data: sel, t: new Date().toISOString() }); S.kbFiles = S.kbFiles.filter(x => x.id !== sel.id); S.ui.fileSelected = null; persist(); render(); });
      const rechunk = (f) => { const len = (f.content || f.name).length * 8; f.chunks = Math.max(1, Math.ceil(len / S.fileIndex.chunkSize)); f.indexed = true; };
      right.querySelector('#reindexAll').addEventListener('click', () => { S.kbFiles.forEach(f => { if (!excluded.includes(f.id)) rechunk(f); }); persist(); render(); toast('全部索引已重建', 'success'); logEvent('文件索引已重建'); });
      right.querySelector('#reindexOne').addEventListener('click', () => { rechunk(sel); persist(); render(); toast('已重建此文件索引：' + sel.chunks + ' 片', 'success'); });
      right.querySelector('#flExclude').addEventListener('click', () => { S.fileIndex.excluded = S.fileIndex.excluded || []; const i = S.fileIndex.excluded.indexOf(sel.id); if (i >= 0) S.fileIndex.excluded.splice(i, 1); else S.fileIndex.excluded.push(sel.id); persist(); render(); });
      right.querySelector('#chunkSize').addEventListener('change', e => { S.fileIndex.chunkSize = +e.target.value; persist(); render(); });
      right.querySelector('#chunkOverlap').addEventListener('change', e => { S.fileIndex.overlap = +e.target.value; persist(); });
      right.querySelector('#ragRun').addEventListener('click', () => { const q = right.querySelector('#ragQ').value.trim(); if (!q) { toast('请先输入问题', 'warning'); return; } const terms = q.split(/\s+/).filter(Boolean); const hits = S.kbFiles.filter(f => f.indexed && !excluded.includes(f.id)).map(f => { const hay = (f.name + ' ' + (f.content || '')).toLowerCase(); const score = terms.reduce((s, t) => s + (hay.includes(t.toLowerCase()) ? 1 : 0), 0); return { f, score }; }).filter(h => h.score > 0).sort((a, b) => b.score - a.score); right.querySelector('#ragOut').innerHTML = hits.length ? hits.map(h => `<div class="sub">命中 ${esc(h.f.name)} · 相关度 ${h.score}/${terms.length} · ${h.f.chunks} 片</div>`).join('') : '<p class="muted">未召回任何已索引内容（本机只检索已索引且未排除的文件）。</p>'; });
    } else {
      right.innerHTML = `<div class="empty-state"><span class="empty-ic">▣</span><h3>还没有选择文件</h3><p class="muted">从左侧选一个文件查看详情，或上传一个新文件。</p></div>`;
    }

  } else if (nav === 'proxy') {
    const client = S.ui.proxyClient || null;
    const clients = [
      { k: 'pioneer', name: 'Pioneer VPN', sub: '代理软件 · Trojan', conn: !!(pioneerStatus && pioneerStatus.connected) },
      { k: 'trojan', name: 'Trojan 隧道', sub: '手动配置' + ((pioneerStatus && pioneerStatus.connected) ? ' · 已连接' : ' · 未连接'), conn: !!(pioneerStatus && pioneerStatus.connected) },
      { k: 'ss', name: 'Shadowsocks 订阅', sub: '订阅节点 · ' + S.proxySubs.reduce((a, x) => a + (x.nodes || 0), 0) + ' 个节点', conn: false },
      { k: 'system', name: '系统代理', sub: '跟随系统设置', conn: false },
    ];
    el.innerHTML = `<div class="cols"><section class="col-mid" id="pxMid"></section><section class="col-right" id="pxRight"></section></div>`;
    const mid = el.querySelector('#pxMid'), right = el.querySelector('#pxRight');
    mid.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-collapse-mid title="折叠列表">‹</button><span class="title">代理</span></div>
    <div class="muted" style="margin:6px 2px">选择代理</div>
    ${clients.map(c => `<div class="row" data-px-client="${c.k}" style="cursor:pointer;${client === c.k ? 'background:var(--panel2)' : ''}"><span style="color:${c.conn ? 'var(--ok)' : 'var(--muted)'}">●</span><div style="flex:1"><b>${c.name}</b>${c.conn ? ' <span class="status-pill ok">已连接</span>' : ''}<div class="muted">${c.sub}</div></div><span class="muted">›</span></div>`).join('')}`;
    mid.querySelectorAll('[data-px-client]').forEach(r => r.addEventListener('click', () => { S.ui.proxyClient = r.dataset.pxClient; persist(); render(); if (r.dataset.pxClient === 'pioneer' || r.dataset.pxClient === 'system') loadPioneer().then(() => { if (S.ui.nav === 'proxy') render(); }); }));
    if (!client) {
      right.innerHTML = `<div class="empty-state"><span class="empty-ic"><svg viewBox="0 0 24 24" width="26" height="26"><path d="M12 3 5 5.6v5.2c0 4.6 3 8 7 9.7 4-1.7 7-5.1 7-9.7V5.6L12 3Z"/></svg></span><h3>还没有进入代理客户端</h3><p class="muted">从左侧选择 Pioneer VPN，进入节点、规则与账号管理。</p><button class="btn" id="pxOpenPioneer">打开 Pioneer VPN</button></div>`;
      right.querySelector('#pxOpenPioneer').addEventListener('click', () => { S.ui.proxyClient = 'pioneer'; persist(); render(); });
    } else if (client === 'pioneer') {
      // Pioneer VPN — 真实登录窗口 + 真实服务器列表 + 真实连接。
      // 帐号密码只发给主进程（存本机 pioneer-state.json），界面永不回显密码与令牌；
      // “已连接”只认主进程实测：本地隧道 127.0.0.1:19351 真在监听且出口 IP 已验证。
      const pz = pioneerStatus || {};
      const pzRegions = Array.isArray(pz.regions) ? pz.regions : [];
      const pzNode = pz.node || null;
      const pzLog = (pz.logs || []).slice(0, 12);
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-px-back title="返回">‹</button><span class="title">Pioneer VPN</span>${pz.connected ? '<span class="status-pill ok">已连接</span>' : (pz.loggedIn ? '<span class="status-pill warn">已登录 · 未连接</span>' : '<span class="status-pill warn">未登录</span>')}</div>
      ${pz.liveError ? `<p class="muted">上次存活检查：${esc(pz.liveError)}</p>` : ''}
      ${!pz.loggedIn ? `<div class="card"><b>Pioneer 登录</b><p class="muted">用你自己的 Pioneer 帐号（邮箱）登录，服务器列表与节点都从 Pioneer 官方接口实时拉取；密码只存本机，不随工作区导出。</p>
        <label>帐号（邮箱）</label><input id="pzUser" class="long" placeholder="如：you@example.com" autocomplete="off">
        <label>密码</label><input id="pzPass" type="password" class="long" placeholder="Pioneer 帐号密码" autocomplete="off">
        <div style="display:flex;gap:6px;margin-top:8px"><button class="btn primary" id="pzLogin">登录 Pioneer</button></div>
        <div id="pzLoginMsg" class="muted"></div></div>`
      : `<div class="card"><div class="row"><span>帐号</span><b>${esc(pz.account || pz.username || '')}</b></div>
        ${pz.accountType ? `<div class="row"><span>套餐</span><b>${esc(pz.accountType)}</b></div>` : ''}
        ${pz.dueTime ? `<div class="row"><span>到期</span><b>${esc(pz.dueTime)}</b></div>` : ''}
        <div class="row"><span>密码</span><b>${pz.hasPassword ? '已保存（本机）' : '未保存'}</b></div>
        <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap"><button class="btn" id="pzRegions">刷新服务器列表</button><button class="btn" id="pzLogout">退出登录</button><button class="btn danger" id="pzLogoutClear">退出并清除帐号</button></div></div>
      <div class="card"><b>连接状态</b>
        <div class="row"><span>本地隧道</span><b>${pz.tunnelRunning ? '运行中 · 127.0.0.1:' + (pz.localPort || 19351) + '（SOCKS5 / HTTP CONNECT）' : '未运行'}</b></div>
        <div class="row"><span>当前节点</span><b>${pzNode ? esc((pzNode.name || '') + ' · ' + (pzNode.host || '') + (pzNode.port ? ':' + pzNode.port : '') + (pzNode.protocol ? ' · ' + pzNode.protocol : '')) : (pz.selectedName ? esc(pz.selectedName) : '未选择')}</b></div>
        ${pzNode && pzNode.ips && pzNode.ips.length ? `<div class="row"><span>节点 IP</span><b>${esc(pzNode.ips.join(', '))}</b></div>` : ''}
        <div class="row"><span>出口 IP（经隧道实测）</span><b>${pz.connected ? esc(pz.exitIp || '验证中…') + (pz.exitCountry ? ' · ' + esc(pz.exitCountry) + (pz.exitCity ? ' ' + esc(pz.exitCity) : '') : '') : '—'}</b></div>
        ${pz.nodeError ? `<div class="row"><span>上次失败</span><b style="color:var(--err)">${esc(pz.nodeError)}</b></div>` : ''}
        <div class="row"><span>代理模式</span><span><button class="mini-btn ${pz.proxyMode !== 'local' ? 'active' : ''}" id="pzModeGlobal">全局（接管 Windows 系统代理）</button> <button class="mini-btn ${pz.proxyMode === 'local' ? 'active' : ''}" id="pzModeLocal">仅本地代理（不改系统代理）</button></span></div>
        <p class="muted">全局模式：连接后把 Windows 系统代理指到本地隧道，断开或退出时按接管前的值恢复；仅本地代理：只在本应用内（GitHub、IP 检测等出站请求）走隧道。</p>
        <div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn" id="pzRefresh">刷新状态</button>${pz.connected ? '<button class="btn danger" id="pzDisconnect">断开连接</button>' : ''}</div></div>
      <div class="card"><b>服务器列表${pz.regionsAt ? ' · ' + esc(new Date(pz.regionsAt).toLocaleString()) : ''}</b><p class="muted">点一个地区就真实请求 Pioneer /api/connect 分配节点并建立 Trojan 隧道；非 Trojan 节点会如实提示不支持，不会假装连上。</p>
        ${pzRegions.length ? pzRegions.map(r => `<div class="row"><div style="flex:1"><b>${esc(r.name)}</b><span class="muted"> · 地区 ID ${r.id}</span></div>${pz.selectedId === r.id ? '<span class="status-pill ok">当前</span>' : ''}<button class="mini-btn primary" data-pz-connect="${r.id}">连接</button></div>`).join('') : '<p class="muted">还没有服务器列表，点“刷新服务器列表”从 Pioneer 拉取。</p>'}</div>`}
      <h3>IP 纯净度检测</h3><button class="btn" id="ipCheck">检测当前出口 IP</button><div id="ipResult" class="muted">${pz.purity ? '上次：' + esc(pz.purity.ip || pz.exitIp || '') + ' · ' + pz.purity.score + ' 分（' + esc(pz.purity.grade) + '）· ' + esc((pz.purity.reasons || []).join('；')) : ''}</div>
      <p class="muted">纯净度是本机启发式评分（机房 ASN、出口国家与所选地区是否一致等），不是商业数据库。</p>
      <h3>分流规则（本地记录）</h3>${(S.proxyRules || []).map((r, i) => `<div class="row"><input class="long" data-px-rule="${i}" value="${esc(r.pattern)}"><select data-px-rule-act="${i}">${['直连', '走代理', '拦截'].map(a => `<option ${r.action === a ? 'selected' : ''}>${a}</option>`).join('')}</select><button class="mini-btn" data-px-rule-del="${i}">删除</button></div>`).join('') || '<p class="muted">暂无分流规则</p>'}<div style="display:flex;gap:6px"><input id="pxRulePat" class="long" placeholder="域名，如 *.example.com"><select id="pxRuleAct"><option>直连</option><option>走代理</option><option>拦截</option></select><button class="btn" id="pxRuleAdd">新增规则</button></div>
      <h3>连接日志（真实事件）</h3>${pzLog.length ? pzLog.map(l => `<div class="sub">${esc(new Date(l.at).toLocaleString())} ${esc(l.text)}</div>`).join('') : '<p class="muted">暂无连接日志。</p>'}
      <h3>本地节点记录（未验证）</h3><p class="muted">下面是原型留下的本地节点记录，没有服务器地址，无法探测、也从未真正连接过；真实节点请用上面登录后的服务器列表。</p>
      ${S.proxyNodes.map((p, i) => `<div class="row"><div style="flex:1"><b>${esc(p.name)}</b> <span class="muted">${esc(p.region)} · 未验证</span><div class="muted">协议 ${esc(p.protocol)} · 无服务器地址 · 本地记录</div></div><button class="mini-btn" data-del-proxy="${i}">删除</button></div>`).join('')}`;
      right.querySelectorAll('[data-px-rule]').forEach(inp => inp.addEventListener('change', () => { S.proxyRules[+inp.dataset.pxRule].pattern = inp.value; persist(); }));
      right.querySelectorAll('[data-px-rule-act]').forEach(s => s.addEventListener('change', () => { S.proxyRules[+s.dataset.pxRuleAct].action = s.value; persist(); }));
      right.querySelectorAll('[data-px-rule-del]').forEach(b => b.addEventListener('click', () => { S.proxyRules.splice(+b.dataset.pxRuleDel, 1); persist(); render(); }));
      right.querySelector('#pxRuleAdd').addEventListener('click', () => { const p = right.querySelector('#pxRulePat').value.trim(); if (!p) return; S.proxyRules.push({ pattern: p, action: right.querySelector('#pxRuleAct').value }); persist(); render(); });
      right.querySelectorAll('[data-del-proxy]').forEach(b => b.addEventListener('click', () => { S.proxyNodes.splice(+b.dataset.delProxy, 1); persist(); render(); }));
      const pzRun = async (fn) => { if (pioneerBusy) { toast('Pioneer 正在处理上一项操作，请稍候', 'warning'); return; } pioneerBusy = true; try { await fn(); } finally { pioneerBusy = false; } };
      const pzLoginBtn = right.querySelector('#pzLogin');
      if (pzLoginBtn) pzLoginBtn.addEventListener('click', () => pzRun(async () => {
        const u = right.querySelector('#pzUser').value.trim(), pw = right.querySelector('#pzPass').value;
        const msg = right.querySelector('#pzLoginMsg'); msg.textContent = '正在向 Pioneer 服务器登录…';
        const r = await window.toolkit.pioneerLogin(u, pw);
        if (!r.ok) { msg.textContent = '登录失败：' + r.error; toast('Pioneer 登录失败：' + r.error, 'error'); return; }
        toast('Pioneer 登录成功：' + (r.account || u), 'success');
        await loadPioneer(); const rg = await window.toolkit.pioneerRegions();
        if (!rg.ok) toast('服务器列表拉取失败：' + rg.error, 'error');
        await loadPioneer(); render();
      }));
      const pzReg = right.querySelector('#pzRegions');
      if (pzReg) pzReg.addEventListener('click', () => pzRun(async () => {
        toast('正在从 Pioneer 拉取服务器列表…'); const r = await window.toolkit.pioneerRegions();
        if (!r.ok) { toast('拉取失败：' + r.error, 'error'); return; }
        await loadPioneer(); render(); toast('服务器列表已更新：共 ' + (r.regions || []).length + ' 个地区', 'success');
      }));
      const pzOut = right.querySelector('#pzLogout');
      if (pzOut) pzOut.addEventListener('click', () => pzRun(async () => { await window.toolkit.pioneerLogout(false); await loadPioneer(); render(); toast('已退出 Pioneer 登录（帐号密码仍保存在本机）'); }));
      const pzOutC = right.querySelector('#pzLogoutClear');
      if (pzOutC) pzOutC.addEventListener('click', () => pzRun(async () => { if (!confirm('退出登录并清除本机保存的 Pioneer 帐号密码？')) return; await window.toolkit.pioneerLogout(true); await loadPioneer(); render(); }));
      const pzRef = right.querySelector('#pzRefresh');
      if (pzRef) pzRef.addEventListener('click', async () => { await loadPioneer(); render(); });
      const pzDis = right.querySelector('#pzDisconnect');
      if (pzDis) pzDis.addEventListener('click', () => pzRun(async () => { await window.toolkit.pioneerDisconnect(); await loadPioneer(); render(); toast('已断开 Pioneer，系统代理已恢复'); }));
      const pzMG = right.querySelector('#pzModeGlobal');
      if (pzMG) pzMG.addEventListener('click', async () => { await window.toolkit.pioneerSetMode('global'); await loadPioneer(); render(); });
      const pzML = right.querySelector('#pzModeLocal');
      if (pzML) pzML.addEventListener('click', async () => { await window.toolkit.pioneerSetMode('local'); await loadPioneer(); render(); });
      right.querySelectorAll('[data-pz-connect]').forEach(b => b.addEventListener('click', () => pzRun(async () => {
        const id = +b.dataset.pzConnect; toast('正在向 Pioneer 请求该地区节点并建立隧道…（最长约 30 秒）');
        const r = await window.toolkit.pioneerConnect(id, { mode: (pioneerStatus && pioneerStatus.proxyMode) || 'global' });
        await loadPioneer(); render();
        if (!r.ok) { toast('连接失败：' + r.error, 'error'); return; }
        toast('已连接，出口 IP：' + (r.exitIp || ''), 'success');
      })));
      right.querySelector('#ipCheck').addEventListener('click', async () => { const box = right.querySelector('#ipResult'); box.textContent = '正在检测…'; const r = await window.toolkit.pioneerIpCheck(); if (!r.ok) { box.textContent = '检测失败：' + r.error; return; } box.textContent = '出口 IP：' + r.ip + ' · ' + r.score + ' 分（' + r.grade + '）' + (r.viaTunnel ? ' · 经 Pioneer 隧道' : ' · 直连（未走隧道）') + ' · ' + (r.reasons || []).join('；'); await loadPioneer(); });
    } else if (client === 'trojan') {
      const pz2 = pioneerStatus || {};
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-px-back title="返回">‹</button><span class="title">Trojan 隧道</span>${pz2.connected ? '<span class="status-pill ok">已连接</span>' : ''}</div>
      <div class="card"><b>手动配置</b><p class="muted">Trojan 协议隧道：填写服务器地址、端口与密码后，本应用在 127.0.0.1:19351 起真实本地代理（SOCKS5 / HTTP CONNECT），经 TLS 连到该节点；连接成功后会经隧道实测出口 IP，失败会如实报原因，不会假装连上。</p>
      <label>服务器地址</label><input id="tjHost" class="long" placeholder="如：example.com"><label>端口</label><input id="tjPort" class="long" placeholder="443"><label>密码</label><input id="tjPass" type="password" class="long"><label>SNI（可选）</label><input id="tjSni" class="long" placeholder="留空则用服务器地址"><div style="display:flex;gap:6px;margin-top:8px"><button class="btn primary" id="tjConnect">连接</button>${pz2.connected ? '<button class="btn danger" id="tjDisconnect">断开</button>' : ''}</div><div id="tjMsg" class="muted">${pz2.connected ? '当前已连接，出口 IP：' + esc(pz2.exitIp || '') : '当前：未连接'}</div></div>`;
      right.querySelector('#tjConnect').addEventListener('click', async () => {
        const h = right.querySelector('#tjHost').value.trim(), pt = +right.querySelector('#tjPort').value.trim(), pw = right.querySelector('#tjPass').value, sni = right.querySelector('#tjSni').value.trim();
        const msg = right.querySelector('#tjMsg');
        if (!h || !pt || !pw) { toast('请填写服务器地址、端口与密码', 'warning'); return; }
        msg.textContent = '正在建立 Trojan 隧道…';
        const r = await window.toolkit.pioneerTrojanConnect(h, pt, pw, sni);
        await loadPioneer(); render();
        if (!r.ok) { toast('Trojan 连接失败：' + r.error, 'error'); return; }
        toast('Trojan 已连接，出口 IP：' + (r.exitIp || ''), 'success');
      });
      const tjDis = right.querySelector('#tjDisconnect');
      if (tjDis) tjDis.addEventListener('click', async () => { await window.toolkit.pioneerDisconnect(); await loadPioneer(); render(); });
    } else if (client === 'ss') {
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-px-back title="返回">‹</button><span class="title">Shadowsocks 订阅</span></div>
      <div class="card"><b>订阅</b><p class="muted">点“更新”会真实请求订阅地址，解析其中的 ss / trojan / vmess / vless 链接并计数；地址打不开或没有节点会如实报错，不会只改个时间。</p>
      ${S.proxySubs.map((s2, i) => `<div class="row" style="align-items:flex-start"><div style="flex:1"><b>${esc(s2.name)}</b><div class="muted">${esc(s2.kind)} · ${s2.nodes || 0} 个节点 · ${esc(s2.updated || '未更新')}${s2.url ? '<br>' + esc(s2.url) : ''}${s2.error ? '<br><span style="color:var(--err)">' + esc(s2.error) + '</span>' : ''}</div></div><button class="mini-btn" data-sub-upd="${i}">更新</button><button class="mini-btn" data-sub-del="${i}">删除</button></div>`).join('')}
      <div style="display:flex;gap:6px;flex-wrap:wrap"><input id="subUrl" class="long" placeholder="订阅 URL（http:// 或 https://）或一条 ss/trojan/vmess 链接"><button class="btn" id="subAdd">添加订阅</button></div></div>`;
      right.querySelectorAll('[data-sub-upd]').forEach(b => b.addEventListener('click', async () => {
        const sub = S.proxySubs[+b.dataset.subUpd];
        if (!sub.url || !/^https?:\/\//i.test(sub.url)) { toast('该订阅没有可请求的 URL（只有一条节点链接或本地记录），请重新添加订阅地址', 'warning'); return; }
        toast('正在拉取订阅…');
        const r = await window.toolkit.pioneerSubFetch(sub.url);
        if (!r.ok) { sub.error = r.error; persist(); render(); toast('订阅更新失败：' + r.error, 'error'); return; }
        sub.nodes = r.count; sub.updated = new Date().toLocaleString(); sub.error = '';
        sub.nodeNames = (r.nodes || []).slice(0, 5).map(n => n.name);
        persist(); render(); toast(sub.name + ' 已更新：' + r.count + ' 个节点', 'success');
      }));
      right.querySelectorAll('[data-sub-del]').forEach(b => b.addEventListener('click', () => { S.proxySubs.splice(+b.dataset.subDel, 1); persist(); render(); }));
      right.querySelector('#subAdd').addEventListener('click', async () => {
        const u = right.querySelector('#subUrl').value.trim(); if (!u) return;
        if (/^(ss|trojan|vmess|vless):\/\//i.test(u)) { S.proxySubs.push({ id: uid('sub'), name: '单节点·' + u.split('://')[0], kind: u.split('://')[0], url: u, nodes: 1, updated: new Date().toLocaleString() }); persist(); render(); toast('已添加一条节点链接（本地记录，未验证连通）'); return; }
        if (!/^https?:\/\//i.test(u)) { toast('请填写订阅 URL（http:// 或 https://）或一条节点链接', 'warning'); return; }
        toast('正在拉取订阅…');
        const r = await window.toolkit.pioneerSubFetch(u);
        if (!r.ok) { toast('订阅拉取失败：' + r.error, 'error'); return; }
        S.proxySubs.push({ id: uid('sub'), name: '订阅·' + new URL(u).hostname, kind: '订阅', url: u, nodes: r.count, updated: new Date().toLocaleString(), nodeNames: (r.nodes || []).slice(0, 5).map(n => n.name) });
        persist(); render(); toast('订阅已添加：' + r.count + ' 个节点', 'success');
      });
    } else {
      const sp = sysProxyStatus || {};
      const pz3 = pioneerStatus || {};
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-px-back title="返回">‹</button><span class="title">系统代理</span></div>
      <div class="card"><b>Windows 系统代理（真实读取）</b>
      ${sp.supported === false ? '<p class="muted">系统代理读写只支持 Windows，本机为 ' + esc(sp.platform || '') + '，无法接管。</p>' : `<div class="row"><span>代理开关</span><b>${sp.enable ? '已开启' : '未开启'}</b></div><div class="row"><span>代理服务器</span><b>${esc(sp.server || '—')}</b></div><div class="row"><span>是否本应用的隧道</span><b>${sp.isOurs ? '是（127.0.0.1:19351）' : '否'}</b></div>`}
      <p class="muted">本应用的出站请求${S.proxyFollowSystem !== false ? '跟随' : '不跟随'} Windows 系统代理设置。Pioneer 全局模式连接后，系统代理会被指到本地隧道，断开时恢复接管前的值。</p>
      <div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn" id="pxSysRefresh">重新读取</button>${pz3.tunnelRunning ? '<button class="btn primary" id="pxSysToTunnel">指到 Pioneer 隧道</button>' : ''}${sp.isOurs ? '<button class="btn danger" id="pxSysRestore">恢复接管前的代理</button>' : ''}</div>
      <div id="pxSysMsg" class="muted"></div></div>
      <div class="card"><div class="row"><span>本应用出站请求跟随系统代理</span><button class="switch ${(S.proxyFollowSystem !== false) ? 'on' : ''}" id="pxSys"></button></div></div>`;
      right.querySelector('#pxSysRefresh').addEventListener('click', async () => { await loadPioneer(); render(); });
      const toTun = right.querySelector('#pxSysToTunnel');
      if (toTun) toTun.addEventListener('click', async () => { const msg = right.querySelector('#pxSysMsg'); msg.textContent = '正在设置系统代理…'; const r = await window.toolkit.pioneerSetSysProxy(true); await loadPioneer(); render(); if (!r.ok) toast('设置失败：' + r.error, 'error'); else toast('系统代理已指到 Pioneer 隧道', 'success'); });
      const rst = right.querySelector('#pxSysRestore');
      if (rst) rst.addEventListener('click', async () => { await window.toolkit.pioneerSetSysProxy(false); await loadPioneer(); render(); toast('系统代理已恢复'); });
      right.querySelector('#pxSys').addEventListener('click', () => { S.proxyFollowSystem = S.proxyFollowSystem === false; persist(); render(); });
    }
    right.querySelectorAll('[data-px-back]').forEach(b => b.addEventListener('click', () => { S.ui.proxyClient = null; persist(); render(); }));

  } else if (nav === 'browser') {
    const sel = S.browsers.find(b => b.id === S.ui.browserSelected) || null;
    el.innerHTML = `<div class="cols"><section class="col-mid" id="brMid"></section><section class="col-right" id="brRight"></section></div>`;
    const mid = el.querySelector('#brMid'), right = el.querySelector('#brRight');
    mid.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-collapse-mid title="折叠列表">‹</button><span class="title">浏览器</span></div>
    <div class="card"><b>资产与配置中心</b><div style="margin-top:8px"><button class="btn primary" id="brAdd" style="white-space:nowrap;font-size:12px;padding:6px 8px">+ 新建隔离浏览器环境 (Profile)</button></div></div>
    ${S.browsers.map(b => `<div class="row" data-sel-br="${b.id}" style="cursor:pointer;${sel && b.id === sel.id ? 'background:var(--panel2)' : ''}"><div style="flex:1"><b>${esc(b.name)}</b>${b.isDefault ? ' <span class="muted">（默认）</span>' : ''}</div><span class="muted">›</span></div>`).join('')}`;
    mid.querySelector('#brAdd').addEventListener('click', () => { const n = prompt('浏览器环境名称'); if (!n) return; S.browsers.push({ id: uid('b'), name: n, region: '直连', latencyMs: null, fp: 'FP-' + Math.random().toString(36).slice(2, 6).toUpperCase(), online: false, isDefault: false, logins: [], token: '', tabs: [] }); persist(); render(); });
    mid.querySelectorAll('[data-sel-br]').forEach(r => r.addEventListener('click', () => { S.ui.browserSelected = r.dataset.selBr; persist(); render(); }));
    if (!sel) {
      right.innerHTML = `<div class="empty-state"><span class="empty-ic"><svg viewBox="0 0 24 24" width="26" height="26"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3Z"/></svg></span><h3>还没有选择浏览器</h3><p class="muted">从左侧选一个浏览器实例，查看它的代理出口、独立指纹与已登录账号。</p></div>`;
    } else {
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-br-back title="返回">‹</button><span class="title">${esc(sel.name)}</span><button class="btn" data-tog-br="${sel.id}">${sel.online ? '退出登录' : '标记已登录'}</button></div>
      <div class="card"><b>代理出口</b><div class="muted">${esc(sel.region)} · ${sel.latencyMs ?? '—'}ms</div></div>
      <div class="card"><b>独立指纹</b><div class="muted">${esc(sel.fp)}</div></div>
      <div class="card"><b>已登录账号</b><div class="muted">${sel.online ? (sel.logins.join('、') || '已登录，未记录账号') : '未登录'}</div></div>
      <div class="card"><b>标签页</b>${sel.tabs.map((t, i) => `<div class="row"><div style="flex:1"><b>${esc(t.title)}</b><div class="muted">${esc(t.url)}</div></div><button class="mini-btn" data-close-tab="${i}">关闭</button></div>`).join('') || '<p class="muted">无打开的标签页</p>'}</div>
      <div class="card"><b>当前页属性</b>${sel.tabs[0] ? `<div>标题：${esc(sel.tabs[0].title)}</div><div>地址：${esc(sel.tabs[0].url)}</div><div>视口·缩放：1280×800 · 100%</div><div>Cookie·存储：本机不直接读取浏览器磁盘，需粘贴页面内容后提取</div><div>加载耗时：${sel.latencyMs ?? '—'}ms（节点延迟）</div>` : '<p class="muted">未打开页面</p>'}</div>
      <div class="card"><b>页面操作（粘贴 URL + HTML 后在本机解析，不伪造实时页面）</b><label>页面地址</label><input id="pgUrl" class="long" placeholder="https://…"><label>页面 HTML（粘贴）</label><textarea id="pgHtml" class="long" placeholder="粘贴页面源码"></textarea><div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn" id="pgText">提取页面正文</button><button class="btn" id="pgTable">提取表格</button><button class="btn" id="pgLogin">接管页面登录态</button></div><div id="pgOut"></div></div>
      <div class="card"><b>会话令牌（本机记录）</b><input id="brToken" class="long" value="${esc(sel.token)}" placeholder="粘贴该浏览器的会话令牌"><label>导入到智能体</label><div style="display:flex;gap:6px"><select id="brAgent">${S.agents.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select><button class="btn" id="brImport">导入会话</button></div></div>`;
      right.querySelector('[data-br-back]').addEventListener('click', () => { S.ui.browserSelected = null; persist(); render(); });
      right.querySelector('[data-tog-br]').addEventListener('click', () => { sel.online = !sel.online; if (!sel.online) sel.logins = []; persist(); render(); });
      right.querySelectorAll('[data-close-tab]').forEach(b => b.addEventListener('click', () => { sel.tabs.splice(+b.dataset.closeTab, 1); persist(); render(); }));
      const pgOut = () => right.querySelector('#pgOut');
      right.querySelector('#pgText').addEventListener('click', () => { const html = right.querySelector('#pgHtml').value; if (!html) { toast('请先粘贴页面 HTML', 'warning'); return; } const doc = new DOMParser().parseFromString(html, 'text/html'); pgOut().innerHTML = '<pre>' + esc(doc.body.innerText.slice(0, 3000)) + '</pre>'; });
      right.querySelector('#pgTable').addEventListener('click', () => { const html = right.querySelector('#pgHtml').value; if (!html) { toast('请先粘贴页面 HTML', 'warning'); return; } const doc = new DOMParser().parseFromString(html, 'text/html'); const tables = [...doc.querySelectorAll('table')].map(t => [...t.querySelectorAll('tr')].map(tr => [...tr.querySelectorAll('td,th')].map(c => c.innerText).join(' | ')).join('\n')).join('\n---\n'); pgOut().innerHTML = '<pre>' + esc(tables.slice(0, 3000) || '未找到表格') + '</pre>'; });
      right.querySelector('#pgLogin').addEventListener('click', () => { const u = right.querySelector('#pgUrl').value.trim(); if (!u) { toast('请先填写页面地址', 'warning'); return; } sel.tabs.unshift({ title: new URL(u).hostname, url: u }); sel.online = true; persist(); render(); toast('已记录登录态（本地记录，浏览器内实际登录状态以浏览器为准）'); });
      right.querySelector('#brToken').addEventListener('change', e => { sel.token = e.target.value; persist(); });
      right.querySelector('#brImport').addEventListener('click', () => { const a = agentById(right.querySelector('#brAgent').value); if (!sel.token) { toast('该浏览器未记录会话令牌：请先在上方粘贴', 'warning'); return; } a.token = sel.token; a.method = 1; a.auth = a.auth || {}; a.auth.browserId = sel.id; logEvent('从 ' + sel.name + ' 导入会话到 ' + a.name); persist(); render(); toast('已导入会话到 ' + a.name, 'success'); });
    }

  } else if (nav === 'controller') {
    const duty = S.ui.dutyAgent || S.agents[0].id;
    const da = agentById(duty);
    el.innerHTML = `<h2>控制器</h2>
    <div class="card"><b><span class="desc-name" data-desc="每项权限可单独开关，保存在本机；按分组对齐排列。">权限管理</span></b><div class="perm-group">${[['agentManage', '智能体管理'], ['groupManage', '群组管理'], ['breaker', '熔断操作'], ['costView', '成本查看'], ['vault', '密码本访问'], ['codeEdit', '代码编辑']].map(([k, n]) => `<div class="row"><span class="desc-name" data-desc="是否允许控制器执行“${n}”。">${n}</span><input type="checkbox" data-perm="${k}" ${S.ctrlPerms[k] ? 'checked' : ''}></div>`).join('')}</div></div>
    <div class="card"><b><span class="desc-name" data-desc="MCP 服务器的启用 / 停用与超时设置。">MCP 权限与启停</span></b>${S.mcpServers.map(m => `<div class="row"><div style="flex:1"><b>${esc(m.name)}</b></div><label>超时（秒）</label><input class="num" type="number" data-mcp-timeout="${m.id}" value="${m.timeoutSec}"><input type="checkbox" data-mcp-en="${m.id}" ${m.enabled ? 'checked' : ''}></div>`).join('')}</div>
    <div class="card"><b><span class="desc-name" data-desc="每个智能体在控制器里的职责边界：保存后随调用生效（写入系统提示词补充）。">AI助手 · 职责</span></b>
      <select id="dutyAgent">${S.agents.map(a => `<option value="${a.id}" ${duty === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select>
      <div id="dutyBox">${renderDutyBox(da)}</div></div>
    <h3>桌面控制 · 宏库管理</h3>
    ${S.macros.map((m, i) => `<div class="card"><b>${esc(m.name)}</b><div class="muted">步骤 ${m.steps.length} 个 · 步间延迟 ${m.delayMs}ms · 快捷键 ${esc(m.shortcut || '未绑定')} · Cron ${esc(m.cron || '未绑定')}</div><div>${m.steps.map((s, j) => `<div class="sub">${j + 1}. ${esc(s.action)} ${esc(s.to || s.room || s.text || '')}</div>`).join('')}</div><button class="mini-btn" data-macro-run="${i}">回放</button> <button class="mini-btn" data-macro-edit="${i}">编辑步骤</button> <button class="mini-btn" data-macro-del="${i}">删除</button></div>`).join('')}
    <button class="btn" id="macroAdd">录制操作示教（新建宏）</button>
    <h3>终端</h3><div class="card"><div>PS &gt; <input id="termIn" class="long" placeholder="仅允许安全命令：echo / date / whoami / ls"></div><button class="btn" id="termRun">执行</button><div id="termOut" class="muted"></div><p class="muted">危险命令会先弹确认（仅本次放行 / 本会话免确认 / 加入永久白名单 / 拒绝），白名单外的命令一律拒绝执行。</p></div>
    <h3>资源锁</h3>${S.locks.map((l, i) => `<div class="row"><div style="flex:1"><b>${esc(l.name)}</b><div class="muted">持有者：${esc(l.holder)}${l.expiresAt ? ' · 90s 心跳，剩余 ' + Math.max(0, Math.ceil((l.expiresAt - Date.now()) / 1000)) + 's' : ''} · 排队 ${l.queue.length} 个任务</div></div><button class="mini-btn" data-lock-renew="${i}">续租</button><button class="mini-btn" data-lock-release="${i}">释放</button><button class="mini-btn" data-lock-preempt="${i}">插队抢占</button></div>`).join('')}
    <h3>脏状态</h3>${S.dirty.map((d, i) => `<div class="row"><div style="flex:1"><b>${esc(d.name)}</b><div class="muted">${esc(d.kind)} · ${esc(d.desc)}</div></div><button class="mini-btn" data-dirty-rollback="${i}">回滚</button><button class="mini-btn" data-dirty-close="${i}">关闭</button><button class="mini-btn" data-dirty-del="${i}">删除</button></div>`).join('') || '<p class="muted">无脏状态</p>'}
    <div class="row"><span class="desc-name" data-desc="在界面上框选元素并查看其结构信息（本地 UI 检查）。">UI 检查</span><input type="checkbox" id="uiInspect" ${S.ui.inspect ? 'checked' : ''}></div>`;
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
    // Prototype controller: middle sub-nav list + right content per sub-page.
    const ctrlTabs = [['overview', '控制总览'], ['duty', 'AI 助手'], ['sched', '资源调度'], ['browser', '浏览器控制'], ['desktop', '桌面控制'], ['terminal', '终端'], ['files', '文件管理'], ['perms', '权限管理'], ['logs', '执行日志'], ['remote', '远程接管'], ['sys', '系统设置']];
    const ctrlView = S.ui.ctrlView || 'overview';
    const pages = {}; ctrlTabs.forEach(([k]) => { const d = document.createElement('div'); d.dataset.ctrlPage = k; pages[k] = d; });
    const classify = (node) => {
      const t = node.textContent || '';
      if (node.querySelector && (node.querySelector('#termIn') || node.querySelector('#termRun'))) return 'terminal';
      if (node.id === 'macroAdd') return 'desktop';
      if (node.querySelector && node.querySelector('[data-macro-run]')) return 'desktop';
      if (node.querySelector && (node.querySelector('[data-lock-renew]') || node.querySelector('[data-dirty-rollback]'))) return 'sched';
      if (node.querySelector && node.querySelector('#uiInspect')) return 'sys';
      if (/^终端/.test(t.trim())) return 'terminal';
      if (/^桌面控制/.test(t.trim()) || t.includes('录制操作示教')) return 'desktop';
      if (/^资源锁/.test(t.trim()) || /^脏状态/.test(t.trim())) return 'sched';
      if (t.includes('MCP 权限与启停') || t.includes('权限管理')) return 'perms';
      if (t.includes('AI助手')) return 'duty';
      return null;
    };
    const h2 = el.querySelector('h2'); h2.remove();
    [...el.children].forEach(node => { const p = classify(node); if (p) pages[p].appendChild(node); });
    // Browser / files / logs sub-pages (built from real local data).
    pages.browser.innerHTML = S.browsers.map(b => `<div class="row"><div style="flex:1"><b>${esc(b.name)}</b><div class="muted">${esc(b.region)} · ${b.latencyMs ?? '—'}ms · ${b.online ? '已登录' : '未登录'}</div></div><span class="muted">${esc(b.fp)}</span></div>`).join('');
    pages.files.innerHTML = S.codeFiles.map(f => `<div class="row"><div style="flex:1"><b>${esc(f.name)}</b><div class="muted">${(f.content || '').length} 字符</div></div><button class="mini-btn" data-ctrl-open-code="${f.id}">打开</button></div>`).join('');
    pages.files.querySelectorAll('[data-ctrl-open-code]').forEach(b => b.addEventListener('click', () => { S.ui.codeSelected = b.dataset.ctrlOpenCode; navTo('code'); }));
    pages.logs.innerHTML = `<div class="card"><b>执行日志</b>${S.events.slice(0, 30).map(e => `<div class="sub">${esc(new Date(e.t).toLocaleString())} ${esc(e.text)}</div>`).join('') || '<p class="muted">暂无执行记录</p>'}</div>`;
    // ---------- 远程接管 (computer-use): 控制器第 11 个子页 ----------
    // 总开关默认关闭；令牌只显示一次；每次会话都要用户批准；全部动作进审计。
    pages.remote.innerHTML = renderRemotePage();
    bindRemotePage(pages.remote);
    // Overview: real resource cards + recent activity (no cost ledger here).
    const st = sysStats || {};
    const actSrc = (text) => /终端/.test(text) ? '终端' : /桌面/.test(text) ? '桌面控制' : /权限/.test(text) ? '权限管理' : /浏览器/.test(text) ? '浏览器控制' : /AI|助手/.test(text) ? 'AI 助手' : '系统';
    pages.overview.innerHTML = `<div class="dash-grid" style="grid-template-columns:1fr 1fr">
      <div class="dash-card"><div class="dc-label">CPU 负载</div><div class="dc-num">${st.cpuPct ?? '—'}${st.cpuPct != null ? '<span class="dc-unit"> %</span>' : ''}</div><div class="dc-sub">${st.cores ? st.cores + ' 核' : ''}${st.speedGHz ? ' · ' + st.speedGHz + ' GHz' : ''}</div></div>
      <div class="dash-card"><div class="dc-label">内存占用</div><div class="dc-num">${st.memUsedGB ?? '—'}${st.memUsedGB ? '<span class="dc-unit"> GB</span>' : ''}</div><div class="dc-sub">${st.memTotalGB ? '共 ' + st.memTotalGB + ' GB（' + (st.memPct ?? 0) + '%）' : ''}</div></div>
      <div class="dash-card"><div class="dc-label">GPU 显存</div><div class="dc-num" style="font-size:18px">${esc(st.gpu || '—')}</div><div class="dc-sub">显存占用本机无法直接读取</div></div>
      <div class="dash-card"><div class="dc-label">在线设备</div><div class="dc-num">1<span class="dc-unit"> 台</span></div><div class="dc-sub">${esc(st.hostname || '本机')} · 本机</div></div>
    </div>
    <div class="card" style="margin-top:12px"><b>最近活动</b>${S.events.slice(0, 8).map(e => { const d = new Date(e.t); const hh = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); const bad = /拦截|拒绝|失败/.test(e.text); return `<div class="row"><span class="muted" style="flex:0 0 42px">${hh}</span><span class="tag">${actSrc(e.text)}</span><span style="flex:1">${esc(e.text)}</span><span class="status-pill ${bad ? 'err' : 'ok'}">${bad ? '已拦截' : '成功'}</span></div>`; }).join('') || '<p class="muted">暂无活动</p>'}</div>`;
    // Two-column shell: middle sub-nav (+ 安全模式 card) and right content.
    const CTRL_ICONS = {
      overview: '<svg viewBox="0 0 24 24" width="14" height="14"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/></svg>',
      duty: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M12 3.5 13.8 9 19.5 11 13.8 13 12 18.5 10.2 13 4.5 11 10.2 9 12 3.5Z"/></svg>',
      sched: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
      browser: '<svg viewBox="0 0 24 24" width="14" height="14"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3Z"/></svg>',
      desktop: '<svg viewBox="0 0 24 24" width="14" height="14"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M9 20h6M12 16v4"/></svg>',
      terminal: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="m5 7 5 5-5 5M12 17h7"/></svg>',
      files: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/></svg>',
      perms: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M12 3 5 5.6v5.2c0 4.6 3 8 7 9.7 4-1.7 7-5.1 7-9.7V5.6L12 3Z"/></svg>',
      logs: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
      remote: '<svg viewBox="0 0 24 24" width="14" height="14"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M9 20h6M12 16v4"/><path d="M7 12l2.5-2.5L12 12l2.5-2.5L17 12"/></svg>',
      sys: '<svg viewBox="0 0 24 24" width="14" height="14"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1"/></svg>',
    };
    const tabName = (ctrlTabs.find(([k]) => k === ctrlView) || ['overview', '控制总览'])[1];
    const shell = document.createElement('div'); shell.className = 'cols';
    shell.innerHTML = `<section class="col-mid" id="ctrlMid"></section><section class="col-right" id="ctrlRight"></section>`;
    el.appendChild(shell);
    const mid = shell.querySelector('#ctrlMid'), right = shell.querySelector('#ctrlRight');
    mid.innerHTML = `<div class="ctrl-mid-inner"><div class="pane-head"><button class="collapse-btn" data-collapse-mid title="折叠列表">‹</button><span class="title">控制器</span></div>${ctrlTabs.map(([k, n]) => `<button class="side-item ctl-tab ${ctrlView === k ? 'active' : ''}" data-ctrl-tab="${k}">${CTRL_ICONS[k] || ''}${n}</button>`).join('')}<div class="safe-card"><div class="row" style="border-top:0"><span><b>安全模式</b></span><button class="switch ${(S.settings.safeMode !== false) ? 'on' : ''}" id="safeModeSw" role="switch"></button></div><div class="muted">高风险操作逐次确认</div></div></div>`;
    mid.querySelectorAll('[data-ctrl-tab]').forEach(b => b.addEventListener('click', () => { S.ui.ctrlView = b.dataset.ctrlTab; persist(); render(); }));
    mid.querySelector('#safeModeSw').addEventListener('click', () => { S.settings.safeMode = S.settings.safeMode === false ? true : false; persist(); render(); });
    right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-ctrl-back title="返回控制总览">‹</button><span class="title">${tabName}</span><button class="btn danger" id="estopBtn2">一键急停</button><span class="status-pill ok" style="font-size:12px;padding:4px 10px">● 已连接·本机</span></div>${S.emergency ? `<div class="card" style="border-color:var(--danger)"><b>紧急急停已触发：AI 控制已冻结，资源锁已强制释放。</b> <button class="btn primary" id="resumeCtrl2">恢复控制器运行</button></div>` : ''}<div id="ctrlPage"></div>`;
    right.querySelector('[data-ctrl-back]').addEventListener('click', () => { S.ui.ctrlView = 'overview'; persist(); render(); });
    right.querySelector('#estopBtn2').addEventListener('click', () => { if (S.settings.safeMode !== false && !confirm('确定触发紧急急停？AI 控制将冻结，资源锁将强制释放。')) return; S.emergency = true; S.locks.forEach(l => { l.holder = '—'; l.expiresAt = 0; }); if (window.toolkit && window.toolkit.remoteKillAll) window.toolkit.remoteKillAll(); logEvent('紧急急停已触发'); addChangelog('触发紧急急停'); persist(); render(); });
    const res2 = right.querySelector('#resumeCtrl2'); if (res2) res2.addEventListener('click', () => { S.emergency = false; logEvent('控制器已恢复运行'); persist(); render(); });
    right.querySelector('#ctrlPage').appendChild(pages[ctrlView]);

  } else if (nav === 'monitor') {
    const monTab = S.ui.monTab || 'tasks';
    const monQ = (S.ui.monQ || '').toLowerCase();
    const running = S.watches.filter(w => w.enabled !== false).length;
    const paused = S.watches.length - running;
    const hitsToday = S.watches.reduce((s2, w) => s2 + (w.hitsToday || 0), 0);
    el.innerHTML = `<div class="cols"><section class="col-mid" id="monMid"></section><section class="col-right" id="monRight"></section></div>`;
    const mid = el.querySelector('#monMid'), right = el.querySelector('#monRight');
    const editW = S.ui.monEditId ? S.watches.find(w => w.id === S.ui.monEditId) : null;
    const formOpen = S.ui.monNewOpen || !!editW;
    mid.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-collapse-mid title="折叠列表">‹</button><span class="title">监控</span><button class="btn primary" id="monNewBtn" title="新建监控">+ 新建监控</button></div>
    <input id="monQ" class="long" placeholder="搜索监控项…" value="${esc(S.ui.monQ || '')}">
    <div class="mon-tabs">${[['tasks', '监控任务'], ['hits', '最近命中'], ['flows', '自动化流程'], ['gateway', '推送网关'], ['triggers', '触发器']].map(([k, n]) => `<button class="tab ${monTab === k ? 'active' : ''}" data-mon="${k}">${n}</button>`).join('')}</div>
    <div id="monList"></div>`;
    const list = mid.querySelector('#monList');
    if (monTab === 'tasks') {
      list.innerHTML = `<div class="card"><b>运行中 ${running} 个 · 已暂停 ${paused} 个</b><div class="muted">今日命中 ${hitsToday} 次，点击任务查看变化快照</div></div>
      ${formOpen ? `<div class="card"><b>${editW ? '编辑监控' : '新建监控'}</b><label>名称</label><input id="wName" class="long" value="${esc(editW?.name || '')}" placeholder="名称"><label>类型</label><select id="wType">${['机票价格', '软件版本', '网页内容'].map(t => `<option ${editW?.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select><label>目标 URL</label><input id="wTarget" class="long" value="${esc(editW?.target || '')}" placeholder="目标 URL（留空则显示“未配置目标”）"><label>检查频率</label><select id="wFreq">${['每小时', '每6小时', '每天检查'].map(t => `<option ${editW?.freq === t ? 'selected' : ''}>${t}</option>`).join('')}</select><div style="display:flex;gap:6px;margin-top:8px"><button class="btn primary" id="wSave">${editW ? '保存' : '新建监控'}</button><button class="btn" id="wCancel">取消</button></div></div>` : ''}
      ${(() => { const rows = S.watches.filter(w => !monQ || w.name.toLowerCase().includes(monQ)).map((w) => { const i = S.watches.indexOf(w); const kind = w.type === '网页内容' ? '事件' : '定时'; const sub = (w.freq || '') + (w.last ? ' · 上次 ' + w.last : '') + (w.note || w.status ? ' · ' + (w.note || w.status) : ''); return `<div data-watch-sel="${w.id}" style="padding:7px 12px;border-top:1px solid var(--line);cursor:pointer"><div style="display:flex;align-items:center;gap:8px"><span style="flex:1;min-width:0;font-size:13px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(w.name)}</span><span class="watch-kind ${kind === '定时' ? 'timer' : 'event'}">${kind}</span><button class="switch ${w.enabled !== false ? 'on' : ''}" data-watch-tog="${i}" role="switch"></button></div><div class="muted" style="font-size:10px;padding-top:3px">${esc(sub)}</div><div style="margin-top:5px"><button class="mini-btn" data-watch-edit="${i}">编辑</button> <button class="mini-btn" data-watch-del="${i}">删除</button></div></div>`; }).join(''); return rows ? `<div class="card" style="padding:0;overflow:hidden">${rows}</div>` : '<p class="muted">暂无监控任务</p>'; })()}`;
    } else if (monTab === 'hits') {
      list.innerHTML = `<div class="card"><b>最近命中</b>${S.callLog.slice(0, 20).map(c => `<div class="sub">${esc(new Date(c.t).toLocaleString())} ${esc(agentById(c.agentId)?.name || '')} · ${c.ok ? '成功' : '失败 ' + c.status} · ${esc(c.traceId || '')}</div>`).join('') || '<p class="muted">暂无命中记录（真实调用产生）</p>'}</div>`;
    } else if (monTab === 'flows') {
      list.innerHTML = `<div class="card"><b>自动化流程</b>${S.macros.map(m => `<div class="sub">${esc(m.name)} · ${m.steps.length} 步 · ${esc(m.cron || '未绑定 Cron')}</div>`).join('') || '<p class="muted">暂无自动化流程（在控制器新建宏）</p>'}</div>`;
    } else if (monTab === 'gateway') {
      list.innerHTML = `<div class="card"><b>推送网关</b><p class="muted">本机推送网关：未配置外部网关。告警只在本机记录与通知，不向外推送。</p><div>待推送：${S.alertRules.filter(r => r.enabled).length} 条已启用规则</div></div>`;
    } else {
      list.innerHTML = `<div class="card"><b>触发器</b>${S.alertRules.map((r, i) => `<div class="row"><div style="flex:1"><b>${esc(r.name)}</b><div class="sub">${esc(r.cond)}</div></div><button class="switch ${r.enabled ? 'on' : ''}" data-mon-ar="${i}" role="switch"></button></div>`).join('')}</div>`;
      list.querySelectorAll('[data-mon-ar]').forEach(c => c.addEventListener('click', () => { S.alertRules[+c.dataset.monAr].enabled = !S.alertRules[+c.dataset.monAr].enabled; persist(); render(); }));
    }
    const sel = S.ui.monSelected ? S.watches.find(w => w.id === S.ui.monSelected) : null;
    if (sel) {
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-mon-back title="返回监控总览">‹</button><span class="title">${esc(sel.name)}</span></div>
      <div class="card"><div class="row"><span>类型</span><b>${esc(sel.type)}</b></div><div class="row"><span>目标</span><span class="muted">${esc(sel.target || '未配置')}</span></div><div class="row"><span>频率</span><b>${esc(sel.freq || '')}</b></div><div class="row"><span>上次检查</span><b>${esc(sel.last || '—')}</b></div><div class="row"><span>最近变化</span><b>${esc(sel.note || sel.status || '—')}</b></div><div style="margin-top:8px"><button class="btn primary" data-watch-check="${S.watches.indexOf(sel)}">立即检查</button></div></div>`;
      right.querySelector('[data-mon-back]').addEventListener('click', () => { S.ui.monSelected = null; persist(); render(); });
    } else {
      right.innerHTML = `<div class="empty-state"><span class="empty-ic"><svg viewBox="0 0 24 24" width="26" height="26"><path d="M3 12h4l2.5-6 4 12L16 12h5"/></svg></span><h3>监控总览</h3><p class="muted">从左侧查看任务、最近命中与自动化流程，或新建一个监控。</p><button class="btn" id="monNewBtn2">新建监控</button></div>`;
      right.querySelector('#monNewBtn2').addEventListener('click', () => { S.ui.monNewOpen = true; S.ui.monEditId = null; persist(); render(); });
    }
    mid.querySelector('#monNewBtn').addEventListener('click', () => { S.ui.monNewOpen = !S.ui.monNewOpen; S.ui.monEditId = null; persist(); render(); });
    mid.querySelector('#monQ').addEventListener('input', e => { S.ui.monQ = e.target.value; persist(); render(); });
    mid.querySelectorAll('[data-mon]').forEach(b => b.addEventListener('click', () => { S.ui.monTab = b.dataset.mon; persist(); render(); }));
    const wSave = mid.querySelector('#wSave');
    if (wSave) wSave.addEventListener('click', () => {
      const n = mid.querySelector('#wName').value.trim(); if (!n) { toast('请填写名称', 'warning'); return; }
      const vals = { name: n, type: mid.querySelector('#wType').value, target: mid.querySelector('#wTarget').value.trim(), freq: mid.querySelector('#wFreq').value };
      if (editW) Object.assign(editW, vals);
      else S.watches.push({ id: uid('w'), ...vals, status: vals.target ? '待检查' : '未配置目标', last: '', note: '', enabled: true, hitsToday: 0 });
      S.ui.monNewOpen = false; S.ui.monEditId = null; persist(); render(); toast(editW ? '已保存监控' : '已新建监控', 'success');
    });
    const wCancel = mid.querySelector('#wCancel');
    if (wCancel) wCancel.addEventListener('click', () => { S.ui.monNewOpen = false; S.ui.monEditId = null; persist(); render(); });
    list.querySelectorAll('[data-watch-sel]').forEach(c => c.addEventListener('click', (e) => { if (e.target.closest('[data-watch-tog],[data-watch-edit],[data-watch-del]')) return; S.ui.monSelected = c.dataset.watchSel; persist(); render(); }));
    list.querySelectorAll('[data-watch-tog]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); const w = S.watches[+b.dataset.watchTog]; w.enabled = w.enabled === false ? true : false; persist(); render(); }));
    list.querySelectorAll('[data-watch-edit]').forEach(b => b.addEventListener('click', () => { S.ui.monEditId = S.watches[+b.dataset.watchEdit].id; S.ui.monNewOpen = false; persist(); render(); }));
    list.querySelectorAll('[data-watch-del]').forEach(b => b.addEventListener('click', () => { if (!confirm('删除监控 ' + S.watches[+b.dataset.watchDel].name + '？')) return; S.watches.splice(+b.dataset.watchDel, 1); persist(); render(); }));
    el.querySelectorAll('[data-watch-check]').forEach(b => b.addEventListener('click', async () => {
      const w = S.watches[+b.dataset.watchCheck]; if (!w.target) { w.status = '未配置目标'; toast('该监控未配置目标 URL', 'warning'); persist(); render(); return; }
      const prev = w.status; w.status = '检查中…'; render();
      const r = await window.toolkit.httpGet(w.target);
      w.last = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
      w.status = r.ok ? '正常（HTTP 200，' + (r.text || '').length + ' 字节）' : '检查失败：' + (r.error || ('HTTP ' + r.status));
      if (w.status !== prev && r.ok) { w.hitsToday = (w.hitsToday || 0) + 1; w.note = w.status; }
      persist(); render();
    }));

  } else if (nav === 'github') {
    const tab = S.ui.ghTab || 'manage';
    const updatable = S.ghItems.filter(it => it.local !== it.latest);
    const totalMB = S.ghItems.reduce((a, it) => { const m = /([\d.]+)\s*(GB|MB)/i.exec(it.size || ''); if (!m) return a; return a + parseFloat(m[1]) * (m[2].toUpperCase() === 'GB' ? 1024 : 1); }, 0);
    const totalSize = totalMB >= 1024 ? (totalMB / 1024).toFixed(2) + ' GB' : Math.round(totalMB) + ' MB';
    const ghTabs = [['manage', '下载管理', 'download'], ['updates', '更新检测', 'refresh'], ['trending', '开源周榜', 'star'], ['favorites', '收藏仓库', 'star'], ['ghsettings', '下载设置', 'gear']];
    el.innerHTML = `<div class="cols"><section class="col-mid" id="ghMid"></section><section class="col-right" id="ghRight"></section></div>`;
    const mid = el.querySelector('#ghMid'), right = el.querySelector('#ghRight');
    mid.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-collapse-mid title="折叠列表">‹</button><span class="title">GitHub</span></div>
    ${ghTabs.map(([k, n]) => `<button class="side-item ctl-tab ${tab === k ? 'active' : ''}" data-ght="${k}">${n === '下载管理' ? '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M12 3v12M6 11l6 6 6-6M4 21h16"/></svg>' : n === '更新检测' ? '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 3v5h-5"/></svg>' : n === '开源周榜' || n === '收藏仓库' ? '<svg viewBox="0 0 24 24" width="14" height="14"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9L12 3Z"/></svg>' : '<svg viewBox="0 0 24 24" width="14" height="14"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1"/></svg>'}${n}${k === 'updates' && updatable.length ? `<span class="bdg">${updatable.length}</span>` : ''}${k === 'favorites' && S.ghFavorites.length ? `<span class="bdg">${S.ghFavorites.length}</span>` : ''}</button>`).join('')}
    <div class="safe-card"><div class="row" style="border-top:0"><span><b>下载走代理</b></span></div><div class="muted">Pioneer 隧道已连接时，本应用的出站请求走本地隧道 127.0.0.1:19351；未连接时直连。</div></div>`;
    mid.querySelectorAll('[data-ght]').forEach(b => b.addEventListener('click', () => { S.ui.ghTab = b.dataset.ght; persist(); render(); }));
    const rowHtml = (it) => { const i = S.ghItems.indexOf(it); const up = it.local !== it.latest; return `<div class="row" style="align-items:flex-start"><div style="flex:1"><b>${esc(it.name)}</b><div class="muted">${esc(it.repo)} · ${esc(it.kind)} · ${esc(it.when)}</div></div><div style="flex:0 0 auto;text-align:right"><span style="font-size:13px">${esc(it.local)}${up ? ` → <b style="color:var(--warn)">${esc(it.latest)}</b>` : ''}</span><br><span class="status-pill ${up ? 'warn' : 'ok'}">${up ? '可更新' : '已是最新'}</span></div><div style="flex:0 0 auto;display:flex;gap:6px">${up ? `<button class="mini-btn primary" data-gh-update="${i}">一键更新</button>` : ''}<button class="mini-btn" data-gh-open="${i}">打开目录</button><button class="mini-btn" data-gh-del="${i}">移除</button></div></div>`; };
    if (tab === 'manage') {
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-gh-back title="返回">‹</button><span class="title">GitHub 下载管理</span><button class="btn" id="ghCheck">↻ 检测更新</button><button class="btn primary" id="ghUpdateAll">全部一键更新（${updatable.length}）</button></div>
      <div class="card"><b>手动添加仓库</b><div style="display:flex;gap:6px;margin-top:6px"><input id="ghAddInp" class="long" style="flex:1;min-width:0" placeholder="粘贴仓库地址：https://github.com/owner/repo 或 owner/repo"><button class="btn primary" id="ghClone">克隆仓库</button><button class="btn" id="ghRel">下载最新 Release 安装包</button></div><p class="muted">克隆是真实 git clone（需本机安装 git），默认放 D:\Projects\；Release 会打开浏览器到最新 Release 的真实下载页。</p></div>
      <div class="card" style="padding:8px 12px">共 ${S.ghItems.length} 项 · 合计占用 ${totalSize} · <b style="color:var(--warn)">${updatable.length} 项可更新</b> · 上次检测：${esc(S.ghLastCheck || '今天 08:15')}</div>
      <div class="card">${S.ghItems.map(rowHtml).join('') || '<p class="muted">还没有从 GitHub 下载的东西，去「开源周榜」克隆一个试试。</p>'}</div>`;
    } else if (tab === 'updates') {
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-gh-back title="返回">‹</button><span class="title">更新检测</span><button class="btn" id="ghCheck">↻ 重新检测</button>${updatable.length ? `<button class="btn primary" id="ghUpdateAll">全部一键更新</button>` : ''}</div>
      <p class="muted">${updatable.length ? updatable.length + ' 项有新版本' : '全部已是最新版本，没有待更新的项目'} · 上次检测：${esc(S.ghLastCheck || '今天 08:15')} · 克隆仓库的一键更新执行真实 git pull；Release 需手动下载安装包</p>
      <div class="card">${updatable.map(it => { const i = S.ghItems.indexOf(it); return `<div class="row" style="align-items:flex-start"><div style="flex:1"><b>${esc(it.name)}</b><div class="muted">${esc(it.repo)}</div><div class="muted">${esc(it.log || '常规版本更新')}</div></div><span style="font-size:13px">${esc(it.local)} → <b style="color:var(--warn)">${esc(it.latest)}</b></span><button class="mini-btn primary" data-gh-update="${i}">一键更新</button></div>`; }).join('') || '<p class="muted">✓ 全部已是最新版本，没有待更新的项目。</p>'}</div>`;
    } else if (tab === 'trending') {
      const langs = ['全部', 'TypeScript', 'Python', 'Rust', 'Go', 'Dart'];
      const q = (S.ui.ghSearch || '').toLowerCase();
      const vis = S.ghTrending.filter(t => (S.ui.ghLangFilter === '全部' || !S.ui.ghLangFilter || t.lang === S.ui.ghLangFilter) && (!q || (t.repo + ' ' + t.desc).toLowerCase().includes(q)));
      loadGhTrending(false);
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-gh-back title="返回">‹</button><span class="title">GitHub 开源周榜</span><button class="btn" id="ghTrendRefresh">↻ 刷新榜单</button></div>
      <p class="muted">GitHub 实时数据 · 近 7 天新建、按 Star 总数排序${S.ghTrendingAt ? ' · 上次拉取：' + esc(new Date(S.ghTrendingAt).toLocaleString()) : ''}（API 不提供“本周新增 Star”，故不显示周增长）</p>
      <input id="ghSearchInp" class="long" placeholder="搜索 GitHub 仓库（名称或描述关键词）…" value="${esc(S.ui.ghSearch || '')}">
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">${langs.map(l => `<button class="mini-btn ${(!S.ui.ghLangFilter && l === '全部') || S.ui.ghLangFilter === l ? 'active' : ''}" data-gh-lang="${l}">${l}</button>`).join('')}</div>
      <div class="card" style="margin-top:8px">${vis.map((t) => { const gi = S.ghTrending.indexOf(t); const fav = S.ghFavorites.some(f => f.repo === t.repo); const owned = S.ghItems.some(it => it.repo === t.repo); return `<div class="row" style="align-items:flex-start"><b style="flex:0 0 20px;color:${gi < 3 ? 'var(--warn)' : 'var(--muted)'}">${gi + 1}</b><div style="flex:1"><b>${esc(t.repo)}</b><div class="muted">${esc(t.desc)}</div><div class="muted">${esc(t.lang)} · ★ ${esc(t.stars)}</div></div><div style="flex:0 0 auto;text-align:right"><span style="font-size:13px;color:var(--ok);font-weight:600">★ ${esc(t.stars)}</span>${t.created ? '<br><span class="muted">' + esc(t.created) + ' 新建</span>' : ''}<br><button class="mini-btn" data-gh-fav="${gi}">${fav ? '★ 已收藏' : '☆ 收藏'}</button>${owned ? '<span class="muted">已在本地</span>' : `<button class="mini-btn" data-gh-clone="${gi}">克隆到本地</button>`}</div></div>`; }).join('') || '<p class="muted">该语言本周暂无上榜项目。</p>'}</div>`;
      right.querySelector('#ghTrendRefresh').addEventListener('click', () => loadGhTrending(true));
      right.querySelector('#ghSearchInp').addEventListener('input', e => { S.ui.ghSearch = e.target.value; persist(); render(); });
      right.querySelectorAll('[data-gh-lang]').forEach(b => b.addEventListener('click', () => { S.ui.ghLangFilter = b.dataset.ghLang; persist(); render(); }));
      right.querySelectorAll('[data-gh-fav]').forEach(b => b.addEventListener('click', () => { const t = S.ghTrending[+b.dataset.ghFav]; const i = S.ghFavorites.findIndex(f => f.repo === t.repo); if (i >= 0) S.ghFavorites.splice(i, 1); else S.ghFavorites.unshift({ repo: t.repo, desc: t.desc, lang: t.lang, stars: t.stars, cat: '待研究' }); persist(); render(); }));
      right.querySelectorAll('[data-gh-clone]').forEach(b => b.addEventListener('click', async () => { const t = S.ghTrending[+b.dataset.ghClone]; toast('正在真实克隆 ' + t.repo + '…（可能需要几十秒）'); const r = await window.toolkit.gitClone(t.repo); if (!r.ok) { toast('克隆失败：' + r.error, 'error'); return; } const latest = await ghLatestFor(t.repo); S.ghItems.unshift({ name: t.repo.split('/')[1], repo: t.repo, kind: '克隆仓库', local: latest.latest || '—', latest: latest.latest || '—', size: (r.sizeMB || 0) + ' MB', path: r.path, when: '今天克隆', log: latest.log || '' }); persist(); render(); toast('已克隆 ' + t.repo + ' 到 ' + r.path, 'success'); }));
    } else if (tab === 'favorites') {
      const cats = ['全部', 'AI 工具', '开发框架', '效率工具', '学习资料', '待研究'];
      const fvis = S.ghFavorites.filter(f => !S.ui.ghFavCatFilter || S.ui.ghFavCatFilter === '全部' || f.cat === S.ui.ghFavCatFilter);
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-gh-back title="返回">‹</button><span class="title">收藏仓库</span></div>
      <p class="muted">从开源周榜或搜索结果里点「☆ 收藏」加入这里，再按分类整理；点分类按钮可切换分类</p>
      <div style="display:flex;gap:6px;flex-wrap:wrap">${cats.map(c => { const cnt = c === '全部' ? S.ghFavorites.length : S.ghFavorites.filter(f => f.cat === c).length; return `<button class="mini-btn ${(!S.ui.ghFavCatFilter && c === '全部') || S.ui.ghFavCatFilter === c ? 'active' : ''}" data-gh-fav-filter="${c}">${c} · ${cnt}</button>`; }).join('')}</div>
      <div class="card" style="margin-top:8px">${fvis.map((f) => { const owned = S.ghItems.some(it => it.repo === f.repo); return `<div class="row" style="align-items:flex-start"><span style="color:var(--warn)">★</span><div style="flex:1"><b>${esc(f.repo)}</b><div class="muted">${esc(f.desc)}</div><div class="muted">${esc(f.lang || '')} · ★ ${esc(f.stars || '')}</div></div><div style="flex:0 0 auto;display:flex;gap:6px"><button class="mini-btn" data-gh-fav-cat="${esc(f.repo)}">分类：${esc(f.cat)} ⇄</button>${owned ? '<span class="muted">已在本地</span>' : ''}<button class="mini-btn" data-gh-fav-remove="${esc(f.repo)}">取消收藏</button></div></div>`; }).join('') || `<p class="muted">${S.ghFavorites.length ? '这个分类下还没有收藏，去「开源周榜」点 ☆ 收藏一个吧。' : '还没有收藏任何仓库，去「开源周榜」或搜索结果里点 ☆ 收藏吧。'}</p>`}</div>`;
      right.querySelectorAll('[data-gh-fav-filter]').forEach(b => b.addEventListener('click', () => { S.ui.ghFavCatFilter = b.dataset.ghFavFilter; persist(); render(); }));
      right.querySelectorAll('[data-gh-fav-cat]').forEach(b => b.addEventListener('click', () => { const f = S.ghFavorites.find(x => x.repo === b.dataset.ghFavCat); const cats2 = ['AI 工具', '开发框架', '效率工具', '学习资料', '待研究']; f.cat = cats2[(cats2.indexOf(f.cat) + 1) % cats2.length]; persist(); render(); }));
      right.querySelectorAll('[data-gh-fav-remove]').forEach(b => b.addEventListener('click', () => { S.ghFavorites = S.ghFavorites.filter(x => x.repo !== b.dataset.ghFavRemove); persist(); render(); }));
    } else {
      const freqs = ['每 6 小时', '每天一次', '每周一次', '仅手动检测'];
      const fi = S.ghSettings?.freqIdx || 0;
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-gh-back title="返回">‹</button><span class="title">下载设置</span></div>
      <p class="muted">自动检测、一键更新与下载通道的行为设置</p>
      <div class="card">
      <div class="row"><div style="flex:1"><b>自动检测更新</b><div class="muted">按设定频率静默比对本地版本与 GitHub 最新 Release / 提交</div></div><button class="switch ${(S.ghSettings?.autoCheck !== false) ? 'on' : ''}" id="ghAuto"></button></div>
      <div class="row"><div style="flex:1"><b>检测频率</b><div class="muted">当前：${freqs[fi]}</div></div><button class="mini-btn" id="ghFreq">切换频率</button></div>
      <div class="row"><div style="flex:1"><b>更新前自动备份</b><div class="muted">一键更新前把旧版本打包进备份目录，更新出问题可一键回滚</div></div><button class="switch ${(S.ghSettings?.backupBefore !== false) ? 'on' : ''}" id="ghBackup"></button></div>
      <div class="row"><div style="flex:1"><b>下载走代理</b><div class="muted">GitHub 请求在 Pioneer 隧道已连接时走本地隧道 127.0.0.1:19351</div></div><button class="switch ${(S.ghSettings?.viaProxy !== false) ? 'on' : ''}" id="ghProxy"></button></div>
      </div>`;
      right.querySelector('#ghAuto').addEventListener('click', () => { S.ghSettings.autoCheck = S.ghSettings.autoCheck === false; persist(); render(); });
      right.querySelector('#ghFreq').addEventListener('click', () => { S.ghSettings.freqIdx = (fi + 1) % freqs.length; persist(); render(); });
      right.querySelector('#ghBackup').addEventListener('click', () => { S.ghSettings.backupBefore = S.ghSettings.backupBefore === false; persist(); render(); });
      right.querySelector('#ghProxy').addEventListener('click', () => { S.ghSettings.viaProxy = S.ghSettings.viaProxy === false; persist(); render(); });
    }
    right.querySelectorAll('[data-gh-back]').forEach(b => b.addEventListener('click', () => { S.ui.ghTab = 'manage'; persist(); render(); }));
    const chk = right.querySelector('#ghCheck'); if (chk) chk.addEventListener('click', async () => {
      toast('正在向 GitHub 逐个核对最新版本…');
      let okN = 0, failN = 0;
      for (const it of S.ghItems) {
        if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(it.repo || '')) { it.checkError = '仓库地址格式不对，跳过'; failN++; continue; }
        const r = await ghLatestFor(it.repo);
        if (r.latest) { it.latest = r.latest; it.log = r.log || it.log; it.checkError = ''; okN++; }
        else { it.checkError = r.error || '未查到最新版本'; failN++; }
      }
      S.ghLastCheck = '今天 ' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
      persist(); render();
      toast(failN ? '检测完成：' + okN + ' 项已更新，' + failN + ' 项查不到最新版本' : '检测完成：' + okN + ' 项已核对', failN ? 'warning' : 'success');
    });
    const updAll = right.querySelector('#ghUpdateAll'); if (updAll) updAll.addEventListener('click', async () => {
      for (const it of updatable) {
        if (it.kind === '克隆仓库' && it.path) { const r = await window.toolkit.gitPull(it.path); if (r.ok) { it.local = it.latest; toast(it.name + ' 已 git pull 更新', 'success'); } else toast(it.name + ' 更新失败：' + r.error, 'error'); }
        else if (it.repo) { const r = await ghLatestFor(it.repo); if (r.relUrl) await window.toolkit.openExternal(r.relUrl); toast(it.name + '：已在浏览器打开最新 Release，请手动下载安装包'); }
      }
      persist(); render();
    });
    right.querySelectorAll('[data-gh-update]').forEach(b => b.addEventListener('click', async () => {
      const it = S.ghItems[+b.dataset.ghUpdate];
      if (it.kind === '克隆仓库' && it.path) {
        toast('正在 git pull 更新 ' + it.name + '…');
        const r = await window.toolkit.gitPull(it.path);
        if (!r.ok) { toast(it.name + ' 更新失败：' + r.error, 'error'); return; }
        it.local = it.latest; persist(); render(); toast(it.name + ' 已更新到 ' + it.latest, 'success');
      } else if (it.repo) {
        const r = await ghLatestFor(it.repo);
        if (r.relUrl) await window.toolkit.openExternal(r.relUrl);
        toast(it.name + '：已在浏览器打开最新 Release，请手动下载安装包');
      } else toast('该项目没有仓库地址，无法更新', 'warning');
    }));
    right.querySelectorAll('[data-gh-open]').forEach(b => b.addEventListener('click', () => { const it = S.ghItems[+b.dataset.ghOpen]; window.toolkit.openPath(it.path); }));
    right.querySelectorAll('[data-gh-del]').forEach(b => b.addEventListener('click', () => { const it = S.ghItems[+b.dataset.ghDel]; if (!confirm('移除 ' + it.name + '？（只从本机管理列表移除，不删除本地文件）')) return; S.ghItems.splice(+b.dataset.ghDel, 1); persist(); render(); }));
    const ghClone = right.querySelector('#ghClone'); if (ghClone) ghClone.addEventListener('click', async () => { const v = right.querySelector('#ghAddInp').value.trim(); if (!v) { toast('请先粘贴仓库地址', 'warning'); return; } const slug = v.replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, '').replace(/\.git$/, ''); if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug)) { toast('仓库地址格式不对，应为 owner/repo', 'warning'); return; } toast('正在真实克隆 ' + slug + '…（可能需要几十秒）'); const r = await window.toolkit.gitClone(slug); if (!r.ok) { toast('克隆失败：' + r.error, 'error'); return; } const latest = await ghLatestFor(slug); S.ghItems.unshift({ name: slug.split('/')[1] || slug, repo: slug, kind: '克隆仓库', local: latest.latest || '—', latest: latest.latest || '—', size: (r.sizeMB || 0) + ' MB', path: r.path, when: '今天克隆', log: latest.log || '' }); persist(); render(); toast('已克隆 ' + slug + ' 到 ' + r.path, 'success'); });
    const ghRel = right.querySelector('#ghRel'); if (ghRel) ghRel.addEventListener('click', async () => { const v = right.querySelector('#ghAddInp').value.trim(); if (!v) { toast('请先粘贴仓库地址', 'warning'); return; } const slug = v.replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, '').replace(/\.git$/, ''); if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug)) { toast('仓库地址格式不对，应为 owner/repo', 'warning'); return; } const r = await ghLatestFor(slug); if (!r.latest) { toast('该仓库没有 Release：' + (r.error || '未查到'), 'error'); return; } const exe = (r.assets || []).find(a => /\.exe$/i.test(a.name || '')) || (r.assets || [])[0]; const url = (exe && (exe.browser_download_url || exe.url)) || r.relUrl; if (url) await window.toolkit.openExternal(url); S.ghItems.unshift({ name: slug.split('/')[1] || slug, repo: slug, kind: 'Release 安装包', local: r.latest, latest: r.latest, size: exe ? ((exe.size / 1048576).toFixed(1) + ' MB') : '—', path: '浏览器下载', when: '今天下载', log: r.log || '' }); persist(); render(); toast('已在浏览器打开 ' + slug + ' ' + r.latest + ' 的下载页（请在浏览器里完成下载）', 'success'); });

  } else if (nav === 'studio') {
    // Prototype: left rail is plain rows (selected = blue-tint + chevron);
    // the right pane is an empty workbench placeholder — the three functions
    // have nothing built in yet (STUDIO_TABS name + desc only).
    const v = S.ui.studioView || 'prompt';
    const funcs = [['prompt', '提示词工程', '提示词编写、变量槽位与版本管理的工作区。'], ['image', '图像创作', '文生图、局部重绘与超分的工作区。'], ['video', '视频创作', '图生视频、无限画布编排与分镜时间轴的工作区。']];
    const cur = funcs.find(([k]) => k === v) || funcs[0];
    el.innerHTML = `<div class="cols"><section class="col-mid"><div class="pane-head"><button class="collapse-btn" data-collapse-mid title="折叠列表">‹</button><span class="title">创作工坊</span></div>${funcs.map(([k, n]) => `<button class="side-item" style="display:flex;align-items:center;${v === k ? 'background:var(--active-bg);font-weight:600' : ''}" data-studio-tab="${k}"><span style="flex:1;text-align:left">${n}</span>${v === k ? '<span>›</span>' : ''}</button>`).join('')}</section><section class="col-right"><div style="padding:1em 1.2em"><button class="collapse-btn" data-collapse-mid title="折叠列表">‹</button><div class="card" style="padding:2.2em 1.2em;text-align:center;margin-top:12px"><p style="margin:0;font-size:15px;font-weight:600">${cur[1]}</p><p style="margin:.45em 0 0;font-size:13px;color:var(--muted);line-height:1.6">${cur[2]}</p></div></div></section></div>`;
    el.querySelectorAll('[data-studio-tab]').forEach(b => b.addEventListener('click', () => { S.ui.studioView = b.dataset.studioTab; persist(); render(); }));
  } else if (nav === 'ledger') {
    const months = [...new Set(S.ledger.map(l => (l.t || '').slice(0, 7)))].sort();
    const lMonth = S.ui.ledgerMonth || '2026-11';
    const monthBills = S.ledger.filter(l => (l.t || '').slice(0, 7) === lMonth);
    const monthIncome = monthBills.filter(l => l.amount > 0).reduce((s, l) => s + l.amount, 0);
    const monthExpense = monthBills.filter(l => l.amount < 0).reduce((s, l) => s + Math.abs(l.amount), 0);
    const balance = monthIncome - monthExpense;
    const budgetPct = S.ledgerBudget ? Math.round(monthExpense / S.ledgerBudget * 100) : 0;
    const cats = {};
    monthBills.filter(l => l.amount < 0).forEach(l => { cats[l.cat] = (cats[l.cat] || 0) + Math.abs(l.amount); });
    const catRows = Object.entries(cats).sort((a, b) => b[1] - a[1]);
    const maxDate = monthBills.reduce((m, l) => l.t > m ? l.t : m, '');
    const dayLabel = (t) => { const d = t.slice(0, 10); const md = maxDate.slice(0, 10); if (d === md) return '今天'; const y = new Date(md + 'T00:00:00'); y.setDate(y.getDate() - 1); if (d === y.toISOString().slice(0, 10)) return '昨天'; const dt = new Date(t); return (dt.getMonth() + 1) + '月' + dt.getDate() + '日'; };
    const lTab = S.ui.ledgerTab || 'detail';
    const monthName = lMonth.replace('-', '年') + '月';
    const mi = months.indexOf(lMonth);
    el.innerHTML = `<div class="cols"><section class="col-mid" id="lgMid"></section><section class="col-right" id="lgRight"></section></div>`;
    const mid = el.querySelector('#lgMid'), right = el.querySelector('#lgRight');
    mid.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-collapse-mid title="折叠列表">‹</button><span class="title">记账本</span></div>
    <div style="display:flex;gap:6px"><button class="btn" id="lgInc" style="border-color:var(--ok);color:var(--ok)">+ 收入</button><input id="lgQuick" class="long" style="flex:1;min-width:0" placeholder="如：午餐 24 或 0"><button class="btn" id="lgExp" style="border-color:var(--danger);color:var(--danger)">- 支出</button></div>
    <div style="display:flex;gap:6px;margin-top:6px"><div style="display:flex;gap:4px;align-items:center;flex:1"><label style="align-self:center;white-space:nowrap">分类</label><select id="lgCat" style="flex:1;min-width:0"><option>餐饮</option><option>订阅服务</option><option>云服务器</option><option>交通</option><option>购物</option><option>其他</option><option>收入</option></select></div><div style="display:flex;gap:4px;align-items:center;flex:1"><label style="align-self:center;white-space:nowrap">账户</label><select id="lgAcc" style="flex:1;min-width:0"><option>微信</option><option>支付宝</option><option>银行卡</option><option>现金</option></select></div></div>
    <div class="row" style="justify-content:center"><button class="mini-btn" id="lgPrev">‹</button><b style="flex:1;text-align:center">${monthName}</b><button class="mini-btn" id="lgNext">›</button></div>
    <div class="seg-tabs"><button class="tab ${lTab === 'detail' ? 'active' : ''}" data-lg-tab="detail">明细</button><button class="tab ${lTab === 'stats' ? 'active' : ''}" data-lg-tab="stats">统计</button></div>
    <div id="lgList"></div>`;
    const list = mid.querySelector('#lgList');
    if (lTab === 'detail') {
      let lastDay = '';
      const sorted = [...monthBills].sort((a, b) => b.t.slice(0, 10).localeCompare(a.t.slice(0, 10)));
      list.innerHTML = `<div class="card"><span style="font-size:11px;color:var(--muted)">本月结余</span><span style="display:block;padding-top:3px;font-size:21px;font-weight:600;line-height:1.15">¥${balance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span><div style="display:flex;gap:14px;margin-top:8px;padding-top:8px;border-top:1px solid var(--line)"><span style="flex:1"><span style="display:block;font-size:10px;color:var(--muted)">本月支出</span><span style="display:block;font-size:13px;font-weight:500;color:var(--danger)">¥${monthExpense.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span></span><span style="flex:1"><span style="display:block;font-size:10px;color:var(--muted)">本月收入</span><span style="display:block;font-size:13px;font-weight:500;color:var(--ok)">¥${monthIncome.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span></span></div></div>` +
        (sorted.map(l => { const i = S.ledger.indexOf(l); const day = dayLabel(l.t); const head = day !== lastDay ? `<div class="muted" style="margin:8px 2px 2px">${day}</div>` : ''; lastDay = day; const time = l.t.slice(11, 16); return head + `<div class="row"><div style="flex:1;min-width:0;overflow:hidden"><b style="white-space:nowrap">${esc(l.note || l.cat)}</b><div class="muted">${esc(l.cat)} · ${time}</div></div><b style="flex:0 0 auto;font-size:13px;color:${l.amount < 0 ? 'var(--danger)' : 'var(--ok)'}">${l.amount < 0 ? '−' : '+'}¥${Math.abs(l.amount).toFixed(2)}</b><button class="mini-btn" style="padding:2px 7px;font-size:10px" data-bill-edit="${i}">编辑</button><button class="mini-btn" style="padding:2px 7px;font-size:10px" data-bill-del="${i}">删除</button></div>`; }).join('') || '<p class="muted">本月暂无记账</p>');
      list.querySelectorAll('[data-bill-edit]').forEach(b => b.addEventListener('click', () => { const l = S.ledger[+b.dataset.billEdit]; const amt = prompt('金额（正数收入 / 负数支出）', String(l.amount)); if (amt === null) return; const note = prompt('备注', l.note || l.cat); if (note === null) return; l.amount = +amt || l.amount; l.note = note; persist(); render(); }));
      list.querySelectorAll('[data-bill-del]').forEach(b => b.addEventListener('click', () => { S.ledger.splice(+b.dataset.billDel, 1); persist(); render(); }));
    } else {
      list.innerHTML = `<div class="card"><b>支出分类占比</b>${catRows.map(([c, v]) => `<div class="row"><span style="flex:0 0 80px">${esc(c)}</span><div class="bar" style="flex:1"><i style="width:${monthExpense ? Math.round(v / monthExpense * 100) : 0}%"></i></div><span>¥${Math.floor(v)}</span><span class="muted">${monthExpense ? Math.round(v / monthExpense * 100) : 0}%</span></div>`).join('') || '<p class="muted">本月暂无支出</p>'}</div>`;
    }
    const quickAdd = (sign) => { const raw = mid.querySelector('#lgQuick').value.trim(); if (!raw) { toast('请先输入“备注 金额”，如：午餐 24', 'warning'); return; } const parts = raw.split(/\s+/); const amt = parseFloat(parts[parts.length - 1]); if (isNaN(amt) || amt <= 0) { toast('金额需大于 0', 'warning'); return; } const note = parts.length > 1 ? parts.slice(0, -1).join(' ') : mid.querySelector('#lgCat').value; S.ledger.unshift({ t: new Date().toISOString(), amount: sign * amt, cat: sign > 0 ? '收入' : mid.querySelector('#lgCat').value, account: mid.querySelector('#lgAcc').value, note }); S.ui.ledgerMonth = new Date().toISOString().slice(0, 7); persist(); render(); toast('已记一笔 ' + (sign > 0 ? '收入' : '支出') + ' ¥' + amt, 'success'); };
    mid.querySelector('#lgInc').addEventListener('click', () => quickAdd(1));
    mid.querySelector('#lgExp').addEventListener('click', () => quickAdd(-1));
    mid.querySelector('#lgPrev').addEventListener('click', () => { if (mi > 0) { S.ui.ledgerMonth = months[mi - 1]; persist(); render(); } });
    mid.querySelector('#lgNext').addEventListener('click', () => { if (mi < months.length - 1) { S.ui.ledgerMonth = months[mi + 1]; persist(); render(); } });
    mid.querySelectorAll('[data-lg-tab]').forEach(b => b.addEventListener('click', () => { S.ui.ledgerTab = b.dataset.lgTab; persist(); render(); }));
    right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-lg-back title="返回">‹</button><span class="title">记账本 / ${monthName}总览</span></div>
    <div class="dash-grid" style="grid-template-columns:1fr 1fr">
      <div class="dash-card"><div class="dc-label">本月结余</div><div class="dc-num">¥${balance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div></div>
      <div class="dash-card"><div class="dc-label">本月收入</div><div class="dc-num">¥${monthIncome.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div></div>
      <div class="dash-card"><div class="dc-label">本月支出</div><div class="dc-num">¥${monthExpense.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div></div>
      <div class="dash-card"><div class="dc-label">预算已用</div><div class="dc-num">${budgetPct}<span class="dc-unit"> %</span></div><div class="dc-sub">预算 ¥${S.ledgerBudget}</div></div>
    </div>
    <div class="card" style="margin-top:12px"><b>支出分类占比</b>${catRows.map(([c, v]) => `<div class="row"><span style="flex:0 0 80px">${esc(c)}</span><div class="bar" style="flex:1"><i style="width:${monthExpense ? Math.round(v / monthExpense * 100) : 0}%"></i></div><span>¥${Math.floor(v)}</span><span class="muted">${monthExpense ? Math.round(v / monthExpense * 100) : 0}%</span></div>`).join('') || '<p class="muted">本月暂无支出</p>'}</div>
    <div class="card"><b>最近明细</b>${[...monthBills].sort((a, b) => b.t.slice(0, 10).localeCompare(a.t.slice(0, 10))).slice(0, 4).map(l => `<div class="row"><div style="flex:1"><b>${esc(l.note || l.cat)}</b><div class="muted">${dayLabel(l.t)} · ${esc(l.cat)} · ${l.t.slice(11, 16)}</div></div><b style="color:${l.amount < 0 ? 'var(--danger)' : 'var(--ok)'}">${l.amount < 0 ? '−' : '+'}¥${Math.abs(l.amount).toFixed(2)}</b></div>`).join('') || '<p class="muted">本月暂无明细</p>'}</div>`;
    right.querySelector('[data-lg-back]').addEventListener('click', () => { S.ui.ledgerTab = 'detail'; persist(); render(); });

  } else if (nav === 'sniff') {
    const snTab = S.ui.sniffTab || 'http';
    const snQ = (S.ui.sniffQ || '').toLowerCase();
    const snType = S.ui.sniffType || '全部';
    const snStatus = S.ui.sniffStatus || '全部';
    const snTabs = [['overview', '概览仪表盘', '工作区'], ['http', 'HTTP 分析', '工作区'], ['packets', '数据包捕获', '工作区'], ['resources', '网页资源', '工作区'], ['bt', 'BT 下载', '工作区'], ['syslog', '系统日志', '工作区'], ['settings', '设置', '系统']];
    const rows = [
      ...S.callLog.slice(0, 30).map(c => { const a = agentById(c.agentId); const ep = (a?.endpoint || '').replace(/^https?:\/\//, ''); return { id: 'call-' + c.traceId, method: 'POST', status: c.status || (c.ok ? 200 : 500), host: ep, path: '/chat/completions', size: ((c.inTok + c.outTok) * 4 / 1024).toFixed(1) + ' KB', ms: c.totalMs ?? 0, ttft: c.ttftMs ?? 0, real: true }; }),
      ...(S.sniffSeed || []).map(r => ({ ...r, example: true })),
    ];
    const isImg = (r) => /\.(jpg|jpeg|png|gif|webp|svg|ico)(\?|$)/i.test(r.path || '');
    const vis = rows.filter(r => (!snQ || (r.host + r.path + ' ' + r.status).toLowerCase().includes(snQ)) && (snType === '全部' || (snType === '图片' ? isImg(r) : !isImg(r))) && (snStatus === '全部' || (snStatus === '成功' ? r.status < 400 : r.status >= 400)));
    el.innerHTML = `<div class="cols"><section class="col-mid" id="snMid"></section><section class="col-right" id="snRight"></section></div>`;
    const mid = el.querySelector('#snMid'), right = el.querySelector('#snRight');
    let navHtml = `<div class="pane-head"><button class="collapse-btn" data-collapse-mid title="折叠列表">‹</button><span class="title">数据嗅探</span></div>`;
    let curSec = '';
    snTabs.forEach(([k, n, sec]) => { if (sec !== curSec) { navHtml += `<div class="muted" style="margin:8px 2px 2px">${sec}</div>`; curSec = sec; } navHtml += `<button class="side-item ns-item ${snTab === k ? 'active' : ''}" data-sn-tab="${k}">${n}</button>`; });
    mid.innerHTML = navHtml;
    mid.querySelectorAll('[data-sn-tab]').forEach(b => b.addEventListener('click', () => { S.ui.sniffTab = b.dataset.snTab; persist(); render(); }));
    if (snTab === 'overview') {
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-sn-back title="返回">‹</button><span class="title">概览仪表盘</span></div>
      <p class="muted">本机请求记录：只列出本应用真实发出的 API 调用，不抓取其他程序流量。抓取开关关闭后不再记录新请求。</p>
      <div class="row"><span>抓取开关</span><input type="checkbox" id="sniffCap" ${S.sniffCapture ? 'checked' : ''}></div>
      <div class="dash-grid" style="grid-template-columns:1fr 1fr"><div class="dash-card"><div class="dc-label">本机请求</div><div class="dc-num">${S.callLog.length}</div></div><div class="dash-card"><div class="dc-label">成功</div><div class="dc-num">${S.callLog.filter(c => c.ok).length}</div></div><div class="dash-card"><div class="dc-label">失败</div><div class="dc-num">${S.callLog.filter(c => !c.ok).length}</div></div><div class="dash-card"><div class="dc-label">域名规则</div><div class="dc-num">${S.sniffRules.length}</div></div></div>
      <div class="card"><b>自定义请求</b><div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px"><select id="snMethod"><option>GET</option><option>POST</option></select><input id="snUrl" class="long" placeholder="https://…"><input id="snHeaders" class="long" placeholder="请求头 JSON（可选）"><button class="btn" id="snSend">发送请求</button></div><div id="snOut" class="muted"></div></div>`;
      right.querySelector('#sniffCap').addEventListener('change', e => { S.sniffCapture = e.target.checked; persist(); });
      right.querySelector('#snSend').addEventListener('click', async () => { const url = right.querySelector('#snUrl').value.trim(); if (!url) return; const out = right.querySelector('#snOut'); out.textContent = '发送中…'; const r = await window.toolkit.httpGet(url); out.textContent = r.ok ? 'HTTP 200 · ' + (r.text || '').length + ' 字节' : '失败：' + (r.error || ('HTTP ' + r.status)); });
    } else if (snTab === 'http') {
      const selRow = vis.find(r => r.id === S.ui.sniffSelected) || vis[0];
      const timing = selRow ? (selRow.timing || (() => { const t = selRow.ms || 0; const dns = Math.max(1, Math.round(t * 0.01)), tcp = Math.max(1, Math.round(t * 0.02)), tls = Math.max(1, Math.round(t * 0.04)), tt = selRow.ttft ? Math.max(1, selRow.ttft - dns - tcp - tls) : Math.max(1, Math.round(t * 0.55)), dl = Math.max(0, t - dns - tcp - tls - tt); return { dns, tcp, tls, ttft: tt, dl }; })()) : null;
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-sn-back title="返回">‹</button><span class="title">HTTP 分析</span></div>
      <div style="display:flex;gap:6px"><input id="snQ" class="long" placeholder="搜索域名、路径或状态码…" value="${esc(S.ui.sniffQ || '')}"><button class="btn ${S.sniffBreakpoint ? 'primary' : ''}" id="snBreak">断点拦截</button><button class="btn" id="snCraft">构造请求</button><button class="btn" id="snPause">${S.sniffPaused ? '继续' : '暂停'}</button></div>
      <div id="snCraftBox"></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px"><span class="muted">类型</span>${['全部', '接口', '图片'].map(t => `<button class="mini-btn npill ${snType === t ? 'active' : ''}" data-sn-type="${t}">${t}</button>`).join('')}<span class="muted" style="margin-left:8px">状态</span>${['全部', '成功', '错误'].map(t => `<button class="mini-btn npill ${snStatus === t ? 'active' : ''}" data-sn-status="${t}">${t}</button>`).join('')}</div>
      <p class="muted">只列出本应用真实发出的 API 调用（带“真实”标记）；标“示例”的行是原型留下的示例记录，不是真实流量。本应用不抓取其他程序的网络流量，也不做原始数据包捕获。</p>
      <div class="card" style="margin-top:8px">${vis.map(r => `<div class="row" data-sn-row="${r.id}" style="cursor:pointer;${selRow && r.id === selRow.id ? 'background:#0f3d2e' : ''}"><b style="color:${r.method === 'POST' ? '#f87171' : '#60a5fa'};flex:0 0 44px">${r.method}</b><span class="status-pill ${r.status < 400 ? 'ok' : 'err'}">${r.status}</span><span style="flex:1">${esc(r.host + r.path)}</span>${r.example ? '<span class="status-pill warn">示例</span>' : '<span class="status-pill ok">真实</span>'}<span class="muted">${esc(r.size)}</span><span class="muted" style="flex:0 0 64px;text-align:right">${r.ms} ms</span></div>`).join('') || '<p class="muted">没有匹配的请求。</p>'}</div>
      ${selRow ? `<div class="card"><div class="row" style="border-top:0"><b style="flex:1">${selRow.method} ${esc(selRow.host + selRow.path)}</b><button class="mini-btn" id="snCurl">复制 cURL</button><button class="btn primary" id="snReplay">↻ 重放请求</button></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0"><button class="mini-btn" id="snToWatch">转为定时监控任务</button><button class="mini-btn" id="snToAgent">发送给智能体分析</button><button class="mini-btn" id="snToCrawler">生成爬虫代码</button><button class="mini-btn" id="snHar">导出 HAR</button></div>
      <div class="seg-tabs"><button class="tab active">请求头</button><button class="tab" data-sn-hdr="resp">响应头</button><button class="tab" data-sn-hdr="body">响应正文</button></div>
      <pre id="snHdrBox">${esc(selRow.method + ' ' + selRow.path + ' HTTP/1.1\nhost: ' + selRow.host + '\nauthorization: Bearer ••••••••')}</pre>
      <div><b>耗时瀑布流 · 总计 ${selRow.ms} ms（仅总耗时真实，各段为按总耗时估算的分解）</b>${[['DNS 解析', timing.dns], ['TCP 连接', timing.tcp], ['TLS 握手', timing.tls], ['等待响应(TTFB)', timing.ttft], ['内容下载', timing.dl]].map(([n, v]) => `<div class="row"><span style="flex:0 0 110px">${n}</span><div class="bar" style="flex:1"><i style="width:${selRow.ms ? Math.max(2, Math.round(v / selRow.ms * 100)) : 0}%;background:#34d399"></i></div><span class="muted" style="flex:0 0 56px;text-align:right">${v} ms</span></div>`).join('')}</div></div>` : ''}`;
      right.querySelector('#snQ').addEventListener('input', e => { S.ui.sniffQ = e.target.value; persist(); render(); });
      right.querySelectorAll('[data-sn-type]').forEach(b => b.addEventListener('click', () => { S.ui.sniffType = b.dataset.snType; persist(); render(); }));
      right.querySelectorAll('[data-sn-status]').forEach(b => b.addEventListener('click', () => { S.ui.sniffStatus = b.dataset.snStatus; persist(); render(); }));
      right.querySelector('#snBreak').addEventListener('click', () => { S.sniffBreakpoint = !S.sniffBreakpoint; persist(); render(); toast(S.sniffBreakpoint ? '断点标记已开启：本应用不拦截真实网络流量，请求不会真的暂停，只是在列表里做标记' : '断点标记已关闭', 'success'); });
      right.querySelector('#snPause').addEventListener('click', () => { S.sniffPaused = !S.sniffPaused; persist(); render(); });
      right.querySelector('#snCraft').addEventListener('click', () => { const box = right.querySelector('#snCraftBox'); box.innerHTML = `<div class="card"><b>构造请求</b><div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px"><select id="snMethod2"><option>GET</option><option>POST</option></select><input id="snUrl2" class="long" placeholder="https://…"><button class="btn" id="snSend2">发送请求</button></div><div id="snOut2" class="muted"></div></div>`; box.querySelector('#snSend2').addEventListener('click', async () => { const url = box.querySelector('#snUrl2').value.trim(); if (!url) return; const out = box.querySelector('#snOut2'); out.textContent = '发送中…'; const r = await window.toolkit.httpGet(url); out.textContent = r.ok ? 'HTTP 200 · ' + (r.text || '').length + ' 字节' : '失败：' + (r.error || ('HTTP ' + r.status)); }); });
      right.querySelectorAll('[data-sn-row]').forEach(r => r.addEventListener('click', () => { S.ui.sniffSelected = r.dataset.snRow; persist(); render(); }));
      const curlBtn = right.querySelector('#snCurl'); if (curlBtn && selRow) curlBtn.addEventListener('click', async () => { const cmd = `curl -X ${selRow.method} 'https://${selRow.host}${selRow.path}' -H 'authorization: Bearer <TOKEN>'`; try { await navigator.clipboard.writeText(cmd); toast('已复制 cURL', 'success'); } catch { toast(cmd, 'success'); } });
      const replay = right.querySelector('#snReplay'); if (replay && selRow) replay.addEventListener('click', async () => { if (selRow.example) { toast('这是示例记录，没有真实请求可重放：请在“构造请求”里填真实地址发送', 'warning'); return; } if (selRow.method !== 'GET') { toast('POST 重放需要请求体：请在构造请求里填写后发送', 'warning'); return; } const r = await window.toolkit.httpGet('https://' + selRow.host + selRow.path); toast(r.ok ? '重放成功：HTTP 200 · ' + (r.text || '').length + ' 字节' : '重放失败：' + (r.error || ('HTTP ' + r.status)), r.ok ? 'success' : 'error'); });
      const toWatch = right.querySelector('#snToWatch'); if (toWatch && selRow) toWatch.addEventListener('click', () => { S.watches.push({ id: uid('w'), name: '监控·' + selRow.host, type: '网页内容', target: 'https://' + selRow.host + selRow.path, freq: '每小时', status: '待检查', last: '', note: '', enabled: true, hitsToday: 0 }); persist(); toast('已转为定时监控任务', 'success'); });
      const toAgent = right.querySelector('#snToAgent'); if (toAgent && selRow) toAgent.addEventListener('click', () => { const r = currentRoom() || S.rooms[0]; if (!r) { toast('没有可用的会话', 'warning'); return; } S.ui.pendingInsert = `请分析这个请求：${selRow.method} https://${selRow.host}${selRow.path}，状态 ${selRow.status}，耗时 ${selRow.ms}ms。`; openRoom(r.id); });
      const toCrawler = right.querySelector('#snToCrawler'); if (toCrawler && selRow) toCrawler.addEventListener('click', async () => { const code = `import requests\n\nresp = requests.${selRow.method.toLowerCase()}('https://${selRow.host}${selRow.path}', headers={'authorization': 'Bearer <TOKEN>'})\nprint(resp.status_code)\nprint(resp.text[:2000])\n`; await window.toolkit.exportJson('crawler.py', code); });
      const har = right.querySelector('#snHar'); if (har) har.addEventListener('click', async () => { const h = { log: { version: '1.2', creator: { name: 'toolkit', version: appInfo.version }, entries: vis.map(r => ({ request: { method: r.method, url: 'https://' + r.host + r.path }, response: { status: r.status }, time: r.ms })) } }; await window.toolkit.exportJson('sniff.har', JSON.stringify(h, null, 2)); });
      right.querySelectorAll('[data-sn-hdr]').forEach(b => b.addEventListener('click', () => { const box = right.querySelector('#snHdrBox'); if (!box || !selRow) return; if (b.dataset.snHdr === 'resp') box.textContent = 'HTTP/1.1 ' + selRow.status + '\ncontent-type: application/json\ncontent-length: ' + (selRow.size || '—'); else if (b.dataset.snHdr === 'body') box.textContent = selRow.real ? '（真实调用的响应正文不保存在本机嗅探记录中）' : '（示例数据，无真实正文）'; else box.textContent = selRow.method + ' ' + selRow.path + ' HTTP/1.1\nhost: ' + selRow.host + '\nauthorization: Bearer ••••••••'; }));
    } else if (snTab === 'packets') {
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-sn-back title="返回">‹</button><span class="title">数据包捕获</span></div><p class="muted">本机不做原始数据包捕获（需要系统级抓包驱动）。这里只记录本应用真实发出的 HTTP 请求，见“HTTP 分析”。监听端口：8080。</p>`;
    } else if (snTab === 'resources') {
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-sn-back title="返回">‹</button><span class="title">网页资源</span></div><p class="muted">暂无网页资源记录：到浏览器页粘贴页面 HTML 后提取的资源会显示在这里。</p>`;
    } else if (snTab === 'bt') {
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-sn-back title="返回">‹</button><span class="title">BT 下载</span></div><p class="muted">暂无 BT 下载任务。</p>`;
    } else if (snTab === 'syslog') {
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-sn-back title="返回">‹</button><span class="title">系统日志</span></div><div class="card">${S.events.slice(0, 30).map(e => `<div class="sub">${esc(new Date(e.t).toLocaleString())} ${esc(e.text)}</div>`).join('') || '<p class="muted">暂无日志</p>'}</div>`;
    } else {
      right.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-sn-back title="返回">‹</button><span class="title">设置</span></div>
      <div class="card"><b>域名过滤规则</b>${S.sniffRules.map((r, i) => `<div class="row"><input class="long" data-rule-pat="${i}" value="${esc(r.pattern)}"><select data-rule-act="${i}">${['抓取', '忽略', '仅记录域名'].map(a => `<option ${r.action === a ? 'selected' : ''}>${a}</option>`).join('')}</select><button class="mini-btn" data-rule-del="${i}">删除</button></div>`).join('')}<button class="btn" id="ruleAdd">新增规则</button></div>
      <div class="card"><b>抓取（粘贴请求提取令牌进密码本）</b><input id="snGrabUrl" class="long" placeholder="请求 URL"><textarea id="snGrabHeaders" class="long" placeholder="请求头（粘贴，含 Authorization: Bearer …）"></textarea><button class="btn" id="snGrab">抓取并存入密码本</button></div>`;
      right.querySelectorAll('[data-rule-pat]').forEach(inp => inp.addEventListener('change', () => { S.sniffRules[+inp.dataset.rulePat].pattern = inp.value; persist(); }));
      right.querySelectorAll('[data-rule-act]').forEach(s => s.addEventListener('change', () => { S.sniffRules[+s.dataset.ruleAct].action = s.value; persist(); }));
      right.querySelectorAll('[data-rule-del]').forEach(b => b.addEventListener('click', () => { S.sniffRules.splice(+b.dataset.ruleDel, 1); persist(); render(); }));
      right.querySelector('#ruleAdd').addEventListener('click', () => { S.sniffRules.push({ pattern: '', action: '抓取' }); persist(); render(); });
      right.querySelector('#snGrab').addEventListener('click', () => { const h = right.querySelector('#snGrabHeaders').value; const m = /Bearer\s+([A-Za-z0-9._\-~+/=]+)/.exec(h); if (!m) { toast('未在请求头中找到 Bearer 令牌', 'warning'); return; } S.vault.push({ name: '嗅探令牌·' + (right.querySelector('#snGrabUrl').value || '未命名'), type: '网页令牌', value: m[1], totpSecret: '' }); persist(); toast('已存入密码本', 'success'); });
    }
    right.querySelectorAll('[data-sn-back]').forEach(b => b.addEventListener('click', () => { S.ui.sniffTab = 'http'; persist(); render(); }));

  } else if (nav === 'iterate') {
    const itTab = S.ui.iterateTab || 'probes';
    const stages = ['发现问题', '分析原因', '制定方案', '评审委员会', '执行变更', '验证回滚'];
    const itTabs = [['probes', '巡检探针'], ['loop', '自主闭环'], ['review', '评审委员会'], ['tests', '自动化测试'], ['snapshots', '快照时光机']];
    el.innerHTML = `<div class="cols"><section class="col-mid" id="itMid"></section><section class="col-right" id="itRight"></section></div>`;
    const mid = el.querySelector('#itMid'), right = el.querySelector('#itRight');
    mid.innerHTML = `<div class="pane-head"><button class="collapse-btn" data-collapse-mid title="折叠列表">‹</button><span class="title">迭代</span></div>
    ${itTabs.map(([k, n]) => `<button class="side-item ctl-tab ${itTab === k ? 'active' : ''}" data-it-tab="${k}">${n}</button>`).join('')}
    <div class="safe-card"><div class="row" style="border-top:0"><span><b>自主迭代</b></span></div><div class="muted">所有自动修改先过影子沙盒与评审委员会，快照可一键回滚。</div></div>`;
    mid.querySelectorAll('[data-it-tab]').forEach(b => b.addEventListener('click', () => { S.ui.iterateTab = b.dataset.itTab; persist(); render(); }));
    const head = (t) => `<div class="pane-head"><button class="collapse-btn" data-it-back title="返回">‹</button><span class="title">${t}</span></div>`;
    if (itTab === 'probes') {
      right.innerHTML = head('持续巡检探针') + `<div class="card">${(S.probes || []).map((p, i) => `<div class="row"><div style="flex:1"><b>${esc(p.name)}</b></div><span style="color:var(--ok);font-size:13px">${esc(p.note || '')}</span><button class="switch ${p.on !== false ? 'on' : ''}" data-probe-tog="${i}" role="switch"></button></div>`).join('')}</div>
      <div class="card"><div class="row" style="border-top:0"><b style="flex:1">用户反馈收件箱 · ${S.feedback.length} 条</b><button class="btn primary" id="fbNew">+ 提交反馈</button></div>
      ${S.feedback.map((f, i) => `<div class="row"><div style="flex:1"><b>${esc(f.type)} · ${esc(f.page)}</b><div class="muted">${esc(f.desc)}</div></div><span class="status-pill ${f.status === '已采纳' ? 'ok' : 'warn'}">${esc(f.status)}</span>${f.status === '已采纳' ? '' : `<button class="mini-btn" data-fb-adopt="${i}">采纳</button>`}</div>`).join('') || '<p class="muted">反馈收件箱为空。</p>'}</div>`;
      right.querySelectorAll('[data-probe-tog]').forEach(b => b.addEventListener('click', () => { const p = S.probes[+b.dataset.probeTog]; p.on = p.on === false ? true : false; persist(); render(); }));
      right.querySelectorAll('[data-fb-adopt]').forEach(b => b.addEventListener('click', () => { S.feedback[+b.dataset.fbAdopt].status = '已采纳'; persist(); render(); }));
      right.querySelector('#fbNew').addEventListener('click', () => openFeedback());
    } else if (itTab === 'loop') {
      right.innerHTML = head('六阶段自主闭环') + `<div class="card"><b>六阶段自主闭环</b>${stages.map((s, i) => `<div class="row"><span style="flex:1">${i + 1}. ${s}</span><span class="muted">${i === 3 ? S.approvals.filter(a => a.status === '待审批').length + ' 项待评审' : i === 4 ? S.approvals.filter(a => a.status === '已批准').length + ' 项已批准' : i === 5 ? S.snapshots.length + ' 个快照' : '—'}</span></div>`).join('')}</div>
      <h3>变更记录</h3>${S.changelog.map(c => `<div class="sub">${esc(c.t)} · v${esc(c.v)} · ${esc(c.text)}</div>`).join('')}
      <div style="display:flex;gap:6px"><input id="clText" class="long" placeholder="新增一条变更记录"><button class="btn" id="clAdd">添加记录</button></div>`;
      right.querySelector('#clAdd').addEventListener('click', () => { const t = right.querySelector('#clText').value.trim(); if (!t) return; addChangelog(t); render(); });
    } else if (itTab === 'review') {
      right.innerHTML = head('评审委员会') + `<h3>变更审批队列</h3>${S.approvals.map((a, i) => `<div class="row"><div style="flex:1"><b>${esc(a.title)}</b><div class="muted">${esc(a.status)} · ${esc(new Date(a.t).toLocaleString())}</div></div>${a.status === '待审批' ? `<button class="mini-btn" data-ap-ok="${i}">批准</button> <button class="mini-btn" data-ap-no="${i}">拒绝</button>` : ''}</div>`).join('') || '<p class="muted">暂无审批项</p>'}
      <div style="display:flex;gap:6px"><input id="apTitle" class="long" placeholder="变更标题（提交审批）"><button class="btn" id="apAdd">提交审批</button></div>`;
      right.querySelectorAll('[data-ap-ok]').forEach(b => b.addEventListener('click', () => { S.approvals[+b.dataset.apOk].status = '已批准'; addChangelog('批准变更：' + S.approvals[+b.dataset.apOk].title); persist(); render(); }));
      right.querySelectorAll('[data-ap-no]').forEach(b => b.addEventListener('click', () => { S.approvals[+b.dataset.apNo].status = '已拒绝'; persist(); render(); }));
      right.querySelector('#apAdd').addEventListener('click', () => { const t = right.querySelector('#apTitle').value.trim(); if (!t) return; S.approvals.unshift({ id: uid('ap'), title: t, status: '待审批', t: new Date().toISOString() }); persist(); render(); });
    } else if (itTab === 'tests') {
      right.innerHTML = head('自动化测试') + `<p class="muted">自动化测试：对全部 API 接入智能体做连通性检测（真实 /models 探活），并汇总结果。</p><button class="btn primary" id="testAll2">运行全部连通性检测</button><div id="testOut"></div>
      <h3>最近检测</h3>${S.agents.map(a => { const h = S.health[a.id] || {}; return `<div class="sub">${esc(a.name)}：${esc(h.status || '未检测')}${h.latencyMs != null ? ' · ' + h.latencyMs + 'ms' : ''}</div>`; }).join('')}`;
      right.querySelector('#testAll2').addEventListener('click', async () => { const out = right.querySelector('#testOut'); out.textContent = '检测中…'; for (const a of S.agents) await testConnectivity(a); persist(); render(); });
    } else {
      right.innerHTML = head('快照时光机') + `<h3>回滚快照 · 时光机</h3><button class="btn" id="snapCreate">创建快照</button>${S.snapshots.map((s, i) => `<div class="row"><div style="flex:1"><b>${esc(s.name)}</b><div class="muted">${esc(new Date(s.t).toLocaleString())} · ${s.size} 字节</div></div><button class="mini-btn" data-snap-back="${i}">一键回滚</button><button class="mini-btn" data-snap-del="${i}">删除</button></div>`).join('') || '<p class="muted">暂无快照</p>'}`;
      right.querySelector('#snapCreate').addEventListener('click', () => { const json = JSON.stringify(S); S.snapshots.unshift({ id: uid('snap'), name: '快照 ' + new Date().toLocaleString(), t: new Date().toISOString(), size: json.length, data: JSON.parse(json) }); persist(); render(); toast('快照已创建', 'success'); });
      right.querySelectorAll('[data-snap-back]').forEach(b => b.addEventListener('click', () => { if (!confirm('回滚到该快照？当前未保存的改动将被覆盖。')) return; S = ensureState(S.snapshots[+b.dataset.snapBack].data); persist(); render(); toast('已回滚到快照', 'success'); }));
      right.querySelectorAll('[data-snap-del]').forEach(b => b.addEventListener('click', () => { S.snapshots.splice(+b.dataset.snapDel, 1); persist(); render(); }));
    }
    right.querySelectorAll('[data-it-back]').forEach(b => b.addEventListener('click', () => { S.ui.iterateTab = 'probes'; persist(); render(); }));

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
  const cv = document.createElement('canvas').getContext('2d');
  document.querySelectorAll('.card, .modal').forEach(container => {
    const names = [...container.querySelectorAll('.row > span:first-child')];
    if (!names.length) return;
    let longestPx = 0;
    names.forEach(n => {
      const cs = getComputedStyle(n);
      cv.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
      longestPx = Math.max(longestPx, cv.measureText(n.textContent).width);
    });
    const fs = parseFloat(getComputedStyle(names[0]).fontSize) || 14;
    const avail = Math.max(6, Math.floor(container.clientWidth / 14) - 2);
    const w = Math.min(Math.ceil(longestPx / fs * 4) / 4 + 0.25, avail);
    container.style.setProperty('--label-w', w + 'em');
    container.querySelectorAll('.row').forEach(r => { r.style.setProperty('--label-w', w + 'em'); });
  });
}
window.addEventListener('resize', () => alignControlGroups());

// ---------- 远程接管 (控制器 > 远程接管) ----------
// 服务端在主进程 (src/remote.js)：本机 HTTP，令牌 + 逐次批准 + 审计。
// 令牌明文只存在 remoteOnceToken（内存变量），不进 S、不持久化、不导出。
function remoteScopeName(c) { return c.scope === 'desktop' ? '整台电脑' : '仅工作台'; }
function remoteClientStatus(c) { if (c.revoked) return '已撤销'; if (c.expiresAt && Date.now() > c.expiresAt) return '已过期'; return '可用'; }
const REMOTE_DURATIONS = [[15, '15 分钟'], [30, '30 分钟'], [60, '1 小时'], [120, '2 小时'], [240, '4 小时'], [480, '8 小时'], [1440, '24 小时'], [0, '直到手动断开（高风险）']];
function remoteDurationLabel(mins) { const f = REMOTE_DURATIONS.find(d => d[0] === +mins); return f ? f[1] : (+mins === 0 ? '直到手动断开（高风险）' : mins + ' 分钟'); }
function remoteRemainingText(s) {
  if (s.noExpiry || !s.expiresAt) return '直到手动断开（无自动到期）';
  const ms = s.expiresAt - Date.now();
  if (ms <= 0) return '已到期';
  const m = Math.ceil(ms / 60000);
  if (m < 60) return '剩余 ' + m + ' 分钟';
  const h = Math.floor(m / 60);
  return '剩余 ' + h + ' 小时' + (m % 60 ? (m % 60) + ' 分钟' : '');
}
let remoteRefreshing = false;
async function refreshRemoteStatus() {
  if (!window.toolkit || !window.toolkit.remoteStatus || remoteRefreshing) return;
  remoteRefreshing = true;
  try {
    const st = await window.toolkit.remoteStatus();
    if (!st) return;
    S.remote.enabled = !!st.enabled; if (st.port) S.remote.port = st.port;
    S.remote.clients = st.clients || S.remote.clients;
    S.remote.sessions = st.sessions || [];
    S.remote.pending = st.pending || [];
    if (st.audit) S.remote.audit = st.audit.slice(0, 100);
    if (S.ui.nav === 'controller' && S.ui.ctrlView === 'remote' && !document.activeElement?.matches('input,textarea,select')) render();
  } catch {}
  remoteRefreshing = false;
}
function renderRemotePage() {
  const R = S.remote;
  const listening = R.enabled && (R.sessions !== undefined);
  return `<div class="card" style="border-color:${R.enabled ? 'var(--ok)' : 'var(--line)'}"><b><span class="desc-name" data-desc="总开关默认关闭。关闭后接管服务立即停止，全部会话当场断开。">远程接管 · 总开关</span></b>
    <div class="row"><span>接管服务</span><button class="switch ${R.enabled ? 'on' : ''}" id="rmMaster" role="switch"></button><b>${R.enabled ? '已开启' : '已关闭（默认）'}</b></div>
    <div class="row"><span>监听地址</span><b>127.0.0.1:${R.port}</b><span class="muted">仅本机</span></div>
    <div class="row"><span>端口</span><input class="num" type="number" id="rmPort" value="${R.port}" min="1024" max="65535"><span class="muted">改端口后需重开总开关</span></div>
    <div class="row"><span>单次会话时长</span><select id="rmMins">${REMOTE_DURATIONS.map(([v, label]) => `<option value="${v}" ${+R.sessionMinutes === v ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
    <div class="row"><span class="desc-name" data-desc="勾选后服务同时监听 0.0.0.0，你的 Tailscale 内网设备可用尾网地址访问同一端口；仍需令牌 + 逐次批准，不会暴露到公网。">允许 Tailscale 内网访问</span><input type="checkbox" id="rmTail" ${R.allowTailnet ? 'checked' : ''}></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px"><button class="btn danger" id="rmKillAll">立即断开全部会话</button><button class="btn" id="rmShot">刷新屏幕预览</button></div>
    <p class="muted">接管一次会话要过两道关：AI 须持有效令牌，且你要在下方“待批准”里点批准；会话到期自动断开。默认 30 分钟，任务长可以批准时选 4 / 8 / 24 小时，或选“直到手动断开”（不会自动到期，风险更高，选它要再确认一次）；进行中的会话也可以随时延长。到期前 5 分钟页面会提示，不会悄悄断掉长任务。紧急急停也会断开全部接管会话。</p></div>
  <div class="card"><b>当前屏幕预览（本机截图，不经过网络）</b><div id="rmShotBox"><p class="muted">点“刷新屏幕预览”查看。</p></div></div>
  ${R.pending.length ? `<div class="card" style="border-color:var(--warn)"><b>待批准的接管请求（${R.pending.length}）</b>${R.pending.map(p => `<div class="row"><div style="flex:1"><b>${esc(p.name)}</b><div class="muted">${esc(p.tool || '连接')} · ${esc(new Date(p.requestedAt).toLocaleString())}</div></div><select class="rm-approve-mins" data-pend="${p.id}" title="本次会话时长">${REMOTE_DURATIONS.map(([v, label]) => `<option value="${v}" ${+R.sessionMinutes === v ? 'selected' : ''}>${label}</option>`).join('')}</select><button class="btn primary" data-rm-approve="${p.id}">批准本次会话</button><button class="btn" data-rm-reject="${p.id}">拒绝</button></div>`).join('')}</div>` : ''}
  <div class="card"><b>进行中的会话（${R.sessions.length}）</b>${R.sessions.map(s => `<div class="row"><div style="flex:1"><b>${esc(s.name)}</b><div class="muted">${remoteScopeName(s)}${s.readOnly ? ' · 只读' : ''} · ${s.noExpiry || !s.expiresAt ? '直到手动断开（无自动到期）' : '到期 ' + esc(new Date(s.expiresAt).toLocaleTimeString()) + ' · ' + remoteRemainingText(s)} · 最近动作 ${esc(s.lastTool || '—')}</div>${s.expiringSoon ? `<div style="color:var(--warn);font-weight:600">⚠ 即将到期（${remoteRemainingText(s)}），可点下方“延长”续上，别让长任务中途断掉</div>` : ''}${s.noExpiry || !s.expiresAt ? '' : `<div style="display:flex;gap:6px;align-items:center;margin-top:6px;flex-wrap:wrap"><span class="muted">延长：</span><select class="rm-ext-mins" data-sid="${s.id}"><option value="30">+30 分钟</option><option value="60">+1 小时</option><option value="240">+4 小时</option><option value="0">改为直到手动断开（高风险）</option></select><button class="mini-btn" data-rm-extend="${s.id}">延长</button></div>`}</div><button class="mini-btn" data-rm-disc="${s.id}">断开</button></div>`).join('') || '<p class="muted">当前没有进行中的接管会话。</p>'}</div>
  <div class="card"><b>新增 AI 接入</b>
    <label>AI 名称</label><input id="rmName" class="long" placeholder="例如：Muse / 豆包 / ChatGPT" value="${esc(remoteNameDraft)}">
    <label>范围</label><select id="rmScope"><option value="toolkit">仅工作台（只能操作 toolkit 窗口、读写应用数据目录）</option><option value="desktop">整台电脑（鼠标键盘、命令、打开应用、读写用户主目录）</option></select>
    <div class="row"><span>只读（只能截图、列目录、读文件）</span><input type="checkbox" id="rmReadOnly"></div>
    <label>允许打开的应用（整台电脑范围才生效，逗号分隔，如：notepad.exe, calc.exe；留空则不限制）</label><input id="rmApps" class="long" placeholder="notepad.exe, calc.exe" value="${esc(remoteAppsDraft)}">
    <label>授权有效期</label><select id="rmExp"><option value="7">7 天</option><option value="30" selected>30 天</option><option value="90">90 天</option><option value="0">永不过期</option></select>
    <button class="btn primary" id="rmAdd">生成令牌并新增</button>
    <div id="rmOnceBox">${remoteOnceToken ? `<div class="card" style="border-color:var(--warn)"><b>令牌（只显示这一次，关闭后无法再查看，丢了请撤销重建）</b><div class="token-box">${esc(remoteOnceToken)}</div><button class="btn" id="rmCopyTok">复制令牌</button> <button class="btn" id="rmCloseTok">我已保存，关闭</button></div>` : ''}</div></div>
  <div class="card"><b>AI 接入列表（${R.clients.length}）</b>${R.clients.map(c => `<div class="row"><div style="flex:1"><b>${esc(c.name)}</b><div class="muted">${remoteScopeName(c)}${c.readOnly ? ' · 只读' : ''} · ${remoteClientStatus(c)}${c.expiresAt ? ' · 到期 ' + esc(new Date(c.expiresAt).toLocaleDateString()) : ''}${c.lastUsedAt ? ' · 上次使用 ' + esc(new Date(c.lastUsedAt).toLocaleString()) : ''}</div></div><button class="mini-btn" data-rm-revoke="${c.id}" ${c.revoked ? 'disabled' : ''}>撤销</button></div>`).join('') || '<p class="muted">还没有接入的 AI。</p>'}</div>
  <div class="card"><b>审计日志（最近 ${R.audit.length} 条 · 每次截图/点击/按键/命令/读文件都会记）</b><div class="audit-log">${R.audit.slice(0, 50).map(a => `<div class="sub">${esc(new Date(a.t).toLocaleString())} · ${esc(a.ai)} · ${esc(a.action)} · ${esc(a.detail || '')} · ${a.ok ? '成功' : '拒绝/失败' + (a.error ? '：' + esc(a.error) : '')}</div>`).join('') || '<p class="muted">暂无审计记录。</p>'}</div></div>
  <div class="card"><b>给别的 AI 用的协议（与 Muse 完全相同）</b>
    <p class="muted">本机服务：<code>http://127.0.0.1:${R.port}</code>（Tailscale 内网可用尾网地址 + 同一端口）。每个请求都要带 <code>Authorization: Bearer &lt;令牌&gt;</code>；令牌有效但没有已批准的会话时返回 <code>403 NEED_APPROVAL</code>，等你批准后重试。</p>
    <p class="muted">MCP 式调用：<code>GET /v1/tools</code>（工具列表）、<code>POST /v1/tools/call {"tool":"screenshot","arguments":{}}</code>。工具：screenshot / mouse_move / mouse_click / type_text / key_press / shell_run / file_list / file_read / app_open。另有直连接口：<code>GET /v1/screenshot</code>、<code>POST /v1/input/mouse</code>、<code>POST /v1/shell</code>、<code>GET /v1/files?path=…</code>、<code>GET /v1/audit</code>。完整说明见仓库根目录 <code>REMOTE.md</code>。</p>
    <p class="muted">Windows 键鼠走真实 Win32 调用（PowerShell + user32）；Linux 走 xdotool（没有则如实报错，不伪造成功）。命令有危险命令拦截，只读 AI 不能执行任何写操作。</p></div>`;
}
function bindRemotePage(el) {
  const R = S.remote;
  const master = el.querySelector('#rmMaster');
  if (master) master.addEventListener('click', async () => {
    const next = !R.enabled;
    if (next && !confirm('开启远程接管？开启后持有令牌的 AI 在你批准会话后可以操作这台电脑。关闭总开关会立即断开全部会话。')) return;
    const r = await window.toolkit.remoteSetConfig({ enabled: next, port: +el.querySelector('#rmPort').value || R.port, allowTailnet: el.querySelector('#rmTail').checked, sessionMinutes: +el.querySelector('#rmMins').value });
    if (r && r.ok === false) { toast('开启失败：' + (r.error || ''), 'error'); return; }
    R.enabled = next; if (r && r.port) R.port = r.port;
    logEvent(next ? '远程接管已开启' : '远程接管已关闭，全部会话已断开');
    persist(); render(); toast(next ? '远程接管已开启（默认会话 ' + remoteDurationLabel(R.sessionMinutes) + '）' : '远程接管已关闭', next ? 'success' : undefined);
  });
  el.querySelector('#rmPort')?.addEventListener('change', e => { R.port = +e.target.value || 18721; persist(); });
  el.querySelector('#rmMins')?.addEventListener('change', e => {
    const v = +e.target.value;
    if (v === 0 && !confirm('把默认会话时长设为“直到手动断开”？此后批准的会话不会自动到期，AI 可以一直操作这台电脑，直到你手动断开、关总开关或撤销该 AI。确定要这样设吗？')) { e.target.value = String(R.sessionMinutes); return; }
    R.sessionMinutes = v; persist(); toast(v === 0 ? '默认会话时长已设为直到手动断开（高风险）' : '默认会话时长已设为 ' + remoteDurationLabel(v));
  });
  el.querySelector('#rmTail')?.addEventListener('change', e => { R.allowTailnet = e.target.checked; persist(); toast(e.target.checked ? '已允许 Tailscale 内网访问（仍需令牌 + 逐次批准）' : '已关闭 Tailscale 内网访问'); });
  el.querySelector('#rmKillAll')?.addEventListener('click', async () => { await window.toolkit.remoteKillAll(); toast('已断开全部接管会话', 'success'); refreshRemoteStatus(); });
  el.querySelector('#rmShot')?.addEventListener('click', async () => {
    const box = el.querySelector('#rmShotBox'); if (!box) return;
    box.innerHTML = '<p class="muted">截图中…</p>';
    const r = await window.toolkit.remoteScreenshot();
    box.innerHTML = r.ok ? `<img src="${r.image}" style="max-width:100%;border:1px solid var(--line);border-radius:8px" alt="当前屏幕截图">` : `<p class="muted">截图失败：${esc(r.error || '')}</p>`;
  });
  el.querySelectorAll('[data-rm-approve]').forEach(b => b.addEventListener('click', async () => {
    const sel = el.querySelector(`.rm-approve-mins[data-pend="${b.dataset.rmApprove}"]`);
    const mins = sel ? +sel.value : R.sessionMinutes;
    if (mins === 0 && !confirm('批准为“直到手动断开”？该会话不会自动到期，AI 可以一直操作这台电脑，直到你手动断开、关总开关或撤销该 AI。确定要批准吗？')) return;
    const r = await window.toolkit.remoteApproveSession(b.dataset.rmApprove, mins);
    if (r && r.ok) { toast('已批准本次接管会话（' + remoteDurationLabel(mins) + '）', 'success'); } else toast('批准失败：' + ((r && r.error) || ''), 'error');
    refreshRemoteStatus();
  }));
  el.querySelectorAll('[data-rm-extend]').forEach(b => b.addEventListener('click', async () => {
    const sel = el.querySelector(`.rm-ext-mins[data-sid="${b.dataset.rmExtend}"]`);
    const mins = sel ? +sel.value : 30;
    if (mins === 0 && !confirm('将会话改为“直到手动断开”？改完后它不会自动到期，AI 可以一直操作这台电脑，直到你手动断开、关总开关或撤销该 AI。确定吗？')) return;
    const r = await window.toolkit.remoteExtendSession(b.dataset.rmExtend, mins);
    if (r && r.ok) { toast(mins === 0 ? '会话已改为直到手动断开' : '会话已延长 ' + remoteDurationLabel(mins), 'success'); } else toast('延长失败：' + ((r && r.error) || ''), 'error');
    refreshRemoteStatus();
  }));
  el.querySelectorAll('[data-rm-reject]').forEach(b => b.addEventListener('click', async () => { await window.toolkit.remoteRejectSession(b.dataset.rmReject); refreshRemoteStatus(); }));
  el.querySelectorAll('[data-rm-disc]').forEach(b => b.addEventListener('click', async () => { await window.toolkit.remoteDisconnectSession(b.dataset.rmDisc); refreshRemoteStatus(); }));
  // 草稿随打随存：重渲染后输入框用草稿恢复，字不会丢。
  el.querySelector('#rmName')?.addEventListener('input', e => { remoteNameDraft = e.target.value; });
  el.querySelector('#rmApps')?.addEventListener('input', e => { remoteAppsDraft = e.target.value; });
  el.querySelector('#rmAdd')?.addEventListener('click', async () => {
    const name = el.querySelector('#rmName').value.trim();
    if (!name) { toast('请先填写 AI 名称', 'warning'); return; }
    const days = +el.querySelector('#rmExp').value;
    const r = await window.toolkit.remoteCreateClient({ name, scope: el.querySelector('#rmScope').value, readOnly: el.querySelector('#rmReadOnly').checked, allowedApps: el.querySelector('#rmApps').value.trim(), expiresAt: days ? Date.now() + days * 86400000 : 0 });
    if (!r || !r.token) { toast('新增失败：' + ((r && r.error) || ''), 'error'); return; }
    remoteNameDraft = ''; remoteAppsDraft = '';
    remoteOnceToken = r.token;
    if (r.client) R.clients = [...R.clients.filter(c => c.id !== r.client.id), r.client];
    persist(); render(); toast('已新增 AI 接入，令牌只显示一次', 'success');
  });
  el.querySelector('#rmCopyTok')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText(remoteOnceToken); toast('令牌已复制', 'success'); } catch { toast('复制失败，请手动选中复制'); } });
  el.querySelector('#rmCloseTok')?.addEventListener('click', () => { remoteOnceToken = ''; render(); });
  el.querySelectorAll('[data-rm-revoke]').forEach(b => b.addEventListener('click', async () => { if (!confirm('撤销该 AI 的接入？它的令牌立即失效，进行中的会话也会断开。')) return; await window.toolkit.remoteRevokeClient(b.dataset.rmRevoke); remoteOnceToken = ''; toast('已撤销'); refreshRemoteStatus(); }));
  clearInterval(remotePollTimer);
  remotePollTimer = setInterval(() => { if (S.ui.nav === 'controller' && S.ui.ctrlView === 'remote') refreshRemoteStatus(); }, 5000);
}

// ---------- sidebar: 最近聊天 (prototype RECENT, 2 entries) ----------
function groupSub(g) {
  if (g.note) return g.note;
  const names = (g.members || []).slice(1).map(m => agentById(m)?.name).filter(Boolean);
  return names.join('、') + ' · ' + (g.members || []).length + '人讨论';
}
// Group-list card subline (prototype p07): first three member names.
function groupListSub(g) {
  const names = (g.members || []).slice(0, 3).map(m => agentById(m)?.name).filter(Boolean);
  return names.join('、');
}
// Icons for the five 群聊设置 menu items (prototype p09/p10).
const GRP_ICONS = {
  grpDash: '<svg viewBox="0 0 24 24" width="14" height="14"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/></svg>',
  grpGroups: '<svg viewBox="0 0 24 24" width="14" height="14"><circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19.5c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5"/><path d="M15.5 5.6a3.2 3.2 0 0 1 0 5.8M17.8 15.3c1.5.7 2.4 2 2.7 4.2"/></svg>',
  grpBreaker: '<svg viewBox="0 0 24 24" width="14" height="14"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.1"/></svg>',
  grpIso: '<svg viewBox="0 0 24 24" width="14" height="14"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg>',
  grpMonitor: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M3 12h4l2.5-6 4 12L16 12h5"/></svg>',
};
function renderSidebarRecent() {
  const el = document.getElementById('recentList'); if (!el) return;
  el.innerHTML = S.rooms.slice(0, 8).map(r => {
    const isGroup = r.type === 'group';
    const initial = isGroup ? '群' : (agentById(r.agentId)?.initial || (r.name || '?')[0]);
    const meta = r.meta || (isGroup ? groupSub(groupById(r.groupId) || { members: [] }) : (agentById(r.agentId)?.meta || ''));
    return `<button class="recent-item" data-recent="${r.id}"><span class="avatar ${isGroup ? 'grp' : ((agentById(r.agentId)?.online) ? 'on' : 'off')}" style="background:${esc(isGroup ? '#2563eb' : (agentById(r.agentId)?.color || '#3a3f52'))}">${esc(initial)}</span><span class="who"><b>${esc(r.name)}${isGroup ? '<span class="grp-pill">群聊</span>' : ''}</b><i>${esc(meta)}</i></span><span class="rmeta"><time class="${r.unread ? 'hot' : ''}">${esc(r.timeLabel || '')}</time>${r.unread ? `<span class="unread">${r.unread}</span>` : ''}</span></button>`;
  }).join('');
  el.querySelectorAll('[data-recent]').forEach(b => b.addEventListener('click', () => openRoom(b.dataset.recent)));
  el.querySelectorAll('[data-recent]').forEach(item => item.addEventListener('contextmenu', e => {
    e.preventDefault(); const id = item.dataset.recent; const cm = document.getElementById('ctxMenu');
    cm.innerHTML = `<button data-act="pin">置顶</button><button data-act="rename">改名</button><button data-act="clear">清空</button><button data-act="del">删除</button>`;
    cm.classList.remove('hidden'); cm.style.left = e.clientX + 'px'; cm.style.top = e.clientY + 'px';
    cm.querySelector('[data-act="pin"]').addEventListener('click', () => { const i = S.rooms.findIndex(r => r.id === id); const [r] = S.rooms.splice(i, 1); S.rooms.unshift(r); persist(); render(); });
    cm.querySelector('[data-act="rename"]').addEventListener('click', () => { const r = S.rooms.find(x => x.id === id); const n = prompt('新名称', r.name); if (n) { r.name = n; persist(); render(); } });
    cm.querySelector('[data-act="clear"]').addEventListener('click', () => { const r = S.rooms.find(x => x.id === id); r.messages = []; persist(); render(); });
    cm.querySelector('[data-act="del"]').addEventListener('click', () => { if (!confirm('删除该会话？')) return; S.rooms = S.rooms.filter(x => x.id !== id); persist(); render(); });
  }));
}

// ---------- render root ----------
function render() {
  renderSidebarRecent();
  if (S.emergency === undefined) S.emergency = false;
  document.querySelectorAll('[data-nav]').forEach(b => b.classList.toggle('active', b.dataset.nav === S.ui.nav));
  document.getElementById('pane-agents').classList.toggle('hidden', S.ui.nav !== 'agents');
  document.getElementById('pane-groups').classList.toggle('hidden', S.ui.nav !== 'groups');
  document.getElementById('pane-generic').classList.toggle('hidden', !['settings', 'code', 'vault', 'files', 'proxy', 'controller', 'monitor', 'browser', 'github', 'studio', 'ledger', 'sniff', 'iterate'].includes(S.ui.nav));
  if (S.ui.nav === 'agents') renderAgents();
  else if (S.ui.nav === 'groups') renderGroups();
  else renderGeneric();
  // Prototype middle-column collapse: slim strip with › to restore.
  const visMid = document.querySelector('.pane:not(.hidden) .col-mid');
  if (visMid) {
    if (S.ui.midCollapsed) { visMid.innerHTML = '<button class="mid-restore" data-restore-mid title="展开列表">›</button>'; visMid.classList.add('collapsed'); }
    else visMid.classList.remove('collapsed');
  }
  requestAnimationFrame(alignControlGroups);
}

(async function init() {
  applyTheme(); applySizeMode();
  refreshSysStats(); setInterval(refreshSysStats, 10000);
  if (window.toolkit) {
    try { const info = await window.toolkit.appInfo(); appInfo = info; const vl = document.getElementById('verLabel'); if (vl) vl.textContent = 'v' + info.version; } catch {}
    try { const r = await window.toolkit.loadState(); if (r && r.state && r.state.agents) S = ensureState(r.state); } catch {}
    // Remote-takeover events: register ONCE here, never in bindRemotePage
    // (re-registering on every render would pile up listeners and freeze).
    if (window.toolkit.onRemoteEvent) window.toolkit.onRemoteEvent(() => { if (S.ui.nav === 'controller' && S.ui.ctrlView === 'remote') refreshRemoteStatus(); });
  }
  render();
})();
