'use strict';
// toolkit 版本号规则：每次更新 +0.01，即补丁位 +1（0.4.0 → 0.4.1 → 0.4.2）。
// 用法：npm run bump -- "本次更新说明（会写入应用内变更记录）"
// 本脚本只改版本号与变更记录，不打标签、不发 Release（发版由用户决定）。
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const message = process.argv.slice(2).join(' ').trim();

function read(p) { return fs.readFileSync(path.join(root, p), 'utf8'); }
function write(p, s) { fs.writeFileSync(path.join(root, p), s, 'utf8'); console.log('updated', p); }
function mustReplace(p, s, from, to) {
  if (!s.includes(from)) throw new Error(p + ': 未找到需要替换的文本：' + from);
  return s.split(from).join(to);
}
// 旧 Electron 文件（Tauri 分支里已不再使用）可能滞后于当前版本：
// 找不到旧版本号时只警告并跳过，不让整次 bump 中途失败。
function replaceIfPresent(p, s, from, to) {
  if (!s.includes(from)) { console.log('skip', p + ': 未找到 ' + from + '（旧文件滞后，跳过）'); return s; }
  return s.split(from).join(to);
}

const pkg = JSON.parse(read('package.json'));
const oldV = pkg.version;
const m = oldV.match(/^(\d+)\.(\d+)\.(\d+)$/);
if (!m) throw new Error('当前版本号不是 x.y.z 格式：' + oldV);
const newV = m[1] + '.' + m[2] + '.' + (parseInt(m[3], 10) + 1);
const today = new Date().toISOString().slice(0, 10);
console.log('bump ' + oldV + ' → ' + newV + '（+0.01）');

// package.json
pkg.version = newV;
write('package.json', JSON.stringify(pkg, null, 2) + '\n');

// package-lock.json（只改顶层版本与根包版本）
const lock = JSON.parse(read('package-lock.json'));
lock.version = newV;
if (lock.packages && lock.packages['']) lock.packages[''].version = newV;
write('package-lock.json', JSON.stringify(lock, null, 2) + '\n');

// src-tauri/Cargo.toml：包版本（Tauri 内核版本）
let cargo = read('src-tauri/Cargo.toml');
cargo = mustReplace('src-tauri/Cargo.toml', cargo, 'version = "' + oldV + '"', 'version = "' + newV + '"');
write('src-tauri/Cargo.toml', cargo);

// src-tauri/tauri.conf.json：应用版本
let conf = read('src-tauri/tauri.conf.json');
conf = mustReplace('src-tauri/tauri.conf.json', conf, '"version":"' + oldV + '"', '"version":"' + newV + '"');
write('src-tauri/tauri.conf.json', conf);

// src-tauri/src/util.rs：构建标记与版本号常量
let util = read('src-tauri/src/util.rs');
util = mustReplace('src-tauri/src/util.rs', util, 'pub const VERSION: &str = "' + oldV + '";', 'pub const VERSION: &str = "' + newV + '";');
util = mustReplace('src-tauri/src/util.rs', util, 'pub const APP_BUILD: &str = "toolkit-' + oldV + '";', 'pub const APP_BUILD: &str = "toolkit-' + newV + '";');
write('src-tauri/src/util.rs', util);

// src/main.js：构建标记与 User-Agent（旧 Electron 文件，滞后时跳过）
let main = read('src/main.js');
main = replaceIfPresent('src/main.js', main, "const APP_BUILD = 'toolkit-" + oldV + "'", "const APP_BUILD = 'toolkit-" + newV + "'");
main = replaceIfPresent('src/main.js', main, "'User-Agent': 'toolkit/" + oldV + "'", "'User-Agent': 'toolkit/" + newV + "'");
write('src/main.js', main);

// src/remote.js：接管服务状态里报的版本（旧 Electron 文件，滞后时跳过）
let remote = read('src/remote.js');
remote = replaceIfPresent('src/remote.js', remote, "version: '" + oldV + "'", "version: '" + newV + "'");
write('src/remote.js', remote);

// src/renderer/app.js：应用内版本号 + 变更记录
let app = read('src/renderer/app.js');
app = mustReplace('src/renderer/app.js', app, "let appInfo = { version: '" + oldV + "', build: 'toolkit-" + oldV + "' }", "let appInfo = { version: '" + newV + "', build: 'toolkit-" + newV + "' }");
if (message) {
  const anchor = "      { v: '" + oldV + "', t: ";
  const idx = app.indexOf(anchor);
  if (idx < 0) throw new Error('src/renderer/app.js: 未找到变更记录锚点 ' + anchor);
  const lineEnd = app.indexOf('\n', idx);
  const entry = "      { v: '" + newV + "', t: '" + today + "', text: '" + message.replace(/'/g, "\\'") + "' },\n";
  app = app.slice(0, lineEnd + 1) + entry + app.slice(lineEnd + 1);
}
write('src/renderer/app.js', app);

// README.md：构建产物文件名 + 发版示例标签
let readme = read('README.md');
readme = mustReplace('README.md', readme, 'toolkit_' + oldV + '_x64_portable.exe', 'toolkit_' + newV + '_x64_portable.exe');
readme = readme.split('git tag v0.5.0').join('git tag v' + newV);
readme = readme.split('git push origin v0.5.0').join('git push origin v' + newV);
write('README.md', readme);

// REMOTE.md：标题里的版本
let rmd = read('REMOTE.md');
rmd = mustReplace('REMOTE.md', rmd, '# 远程接管协议（toolkit ' + oldV + '，', '# 远程接管协议（toolkit ' + newV + '，');
write('REMOTE.md', rmd);

console.log('done: ' + oldV + ' → ' + newV);
console.log('下一步（人工确认后）：git 提交，之后打标签 v' + newV + ' 发 Release，应用内更新会拉取新版便携版。');
