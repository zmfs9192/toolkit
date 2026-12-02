# 应用内更新与版本号规则（toolkit）

## 版本号规则：每次更新 +0.01

版本号是 `主版本.次版本.补丁`（如 `0.4.0`）。**每次更新，补丁位 +1，
也就是用户说的 +0.01**：`0.4.0 → 0.4.1 → 0.4.2 → …`。主版本、次版本
只有在大的结构变化时才动，日常更新只动补丁位。

执行这个规则的脚本是 `scripts/bump-version.js`：

```powershell
npm run bump -- "本次更新说明"
```

它会把版本号在 `package.json`、`package-lock.json`、`src/main.js`
（构建标记与 User-Agent）、`src/remote.js`、`src/renderer/app.js`
（应用内版本与变更记录）、`README.md`、`REMOTE.md` 里一次改齐。
脚本只改代码里的版本，不打标签、不发 Release——发版由用户决定。

## 应用内更新：直接读仓库，增量拉取

应用里的“检查更新”（设置 → 关于）是这样工作的：

1. **直接读仓库。** 主进程先从 `github.com/zmfs9192/toolkit` 的 Release
   拉取 `latest.yml`（electron-builder 每次发布都会生成，里面有最新版本
   号和完整包大小），和本机版本比对；拉不到时退回 GitHub API 的 latest
   release。显示的“仓库最新版本”“上次检查时间”都是仓库里的真实数据。
2. **有新版本才下载。** 比对出新版本后，electron-updater（GitHub
   provider，仓库 `zmfs9192/toolkit`）开始下载，进度条显示“已下载 /
   完整包”，以及“本次实际传输”的字节数。
3. **增量（差分）下载，不是每次都下完整包。** NSIS 安装包默认开启差分
   下载（`autoUpdater.disableDifferentialDownload = false`，已在
   `src/main.js` 里显式写死）：更新器先拉取新旧两个版本的 `.blockmap`
   （随每个 Release 一起发布），只下载变化的块，再用本地旧安装包里没变
   的块拼出新安装包；差分失败时自动回落到完整下载。
4. **下载完退出后安装。** 新版本下载好后，点“退出后安装”，应用退出、
   安装新版本、重新打开；旧版本的数据（状态文件在
   `%APPDATA%\toolkit\toolkit-state.json`）不受影响。

## 一个必须如实说明的前提

差分下载需要本机缓存里有**旧版安装包**。electron-updater 会把每次经它
下载的安装包留在缓存里，所以：

- **刚用安装包全新装好的机器，本地还没有旧安装包缓存，第一次更新只能
  下载完整包（87.6 MB）。**
- **从第二次更新起才是增量**：只拉取变化的块。Electron 本体占了完整包
  的绝大部分且很少变化，日常小更新实际传输通常只有几 MB。

设置页的更新面板把这点写明了，不谎称每次都是增量。完整安装包只在
全新安装时需要从 Releases 里手动下载；日常更新都在应用内增量拉取。

## 发布流程（维护者）

```powershell
npm run bump -- "本次更新说明"   # 版本 +0.01，如 0.4.1
git add -A && git commit -m "toolkit 0.4.1: ..."
git tag v0.4.1
git push origin v0.4.1
```

GitHub Actions（`.github/workflows/build-windows.yml`）会在 Windows runner
上构建安装包并发布到同一仓库的 Release（附带 `latest.yml` 与
`.blockmap`），之后应用内“检查更新”就能拉到新版本。
