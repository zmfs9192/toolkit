# 应用内更新与版本号规则（toolkit）

## 版本号规则：每次更新 +0.01

版本号是 `主版本.次版本.补丁`（如 `0.4.0`）。**每次更新，补丁位 +1，
也就是用户说的 +0.01**：`0.4.0 → 0.4.1 → 0.4.2 → …`。主版本、次版本
只有在大的结构变化时才动，日常更新只动补丁位。**0.5.0 是内核变更
（Electron → Tauri），所以升了次版本，不按 +0.01 走。**

执行这个规则的脚本是 `scripts/bump-version.js`：

```powershell
npm run bump -- "本次更新说明"
```

它会把版本号在 `package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、
`src-tauri/tauri.conf.json`、`src-tauri/src/util.rs`（构建标记）、
`src/renderer/app.js`（应用内版本与变更记录）、`README.md`、`REMOTE.md`
里一次改齐（旧的 Electron 文件 `src/main.js` / `src/remote.js` 仍在
仓库里对照，也会一并改）。脚本只改代码里的版本，不打标签、不发
Release——发版由用户决定。

## 应用内更新：直接读仓库，下载完整便携版

应用里的“检查更新”（设置 → 关于）是这样工作的：

1. **直接读仓库。** 主进程先从 `github.com/zmfs9192/toolkit` 的 Release
   拉取 `latest.yml`（Tauri 的 Release 里不再有这个文件，所以一般会
   走第二步），拉不到时退回 GitHub API 的 latest release。显示的“仓库
   最新版本”“上次检查时间”都是仓库里的真实数据。
2. **有新版本才下载。** 比对出新版本后，应用从 Release 下载最新便携版
   `.exe`，进度条显示“已下载 / 完整包”。
3. **便携版每次都是完整下载，没有差分。** Tauri 没有 Electron 那种
   `.blockmap` 差分下载；作为补偿，Tauri 包体比 Electron 的 87 MB
   小得多（Rust 内核 + 系统 WebView，无 Chromium 内核），完整下载
   也不贵。设置页的更新面板把这点写明了，不谎称增量。
4. **下载完退出后安装。** 新版本下载好后，点“退出后安装”，应用启动
   新版 exe 并退出旧版（便携版没有安装器）；旧版本的数据（状态文件在
   `%APPDATA%\toolkit\toolkit-state.json`）不受影响。

## 一个必须如实说明的前提

**0.5.0 的构建标记与 0.4.x 不同。** 状态文件带构建标记
（`toolkit-0.4.2` / `toolkit-0.5.0`），标记不符的旧存档在打开时
整份丢弃：从 0.4.x 升级到 0.5.0 后，工作区会从种子状态开始，
0.4.x 的智能体、群聊、设置需要重新配置。升级前请先在设置里
导出工作区 JSON 备份（导出时 API 密钥与密码本明文会被剥离，
导入后需重新填写凭据）。

## 发布流程（维护者）

```powershell
npm run bump -- "本次更新说明"   # 版本 +0.01，如 0.5.1
git add -A && git commit -m "toolkit 0.5.1: ..."
git tag v0.5.1
git push origin v0.5.1
```

GitHub Actions（`.github/workflows/build-windows.yml`）会在 Windows runner
上构建便携版 + NSIS 安装包并发布到同一仓库的 Release，之后应用内
“检查更新”就能拉到新版本。推到 `tauri` 分支只构建、不发版。

## 0.4.x（Electron）的更新方式（历史记录）

0.4.x 用 electron-updater：先拉取新旧两个版本的 `.blockmap`，只下载
变化的块，差分失败时自动回落到完整下载；第一次更新（本地无旧安装包
缓存）只能下载完整包（87.6 MB），从第二次更新起才是增量。0.5.0 起
改用 Tauri 便携版，不再有差分下载，见上。
