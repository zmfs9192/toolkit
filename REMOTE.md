# 远程接管协议（toolkit 0.5.0，控制器 > 远程接管）

让一个 AI（Muse，或任何别的 AI）通过 toolkit 操作这台 Windows 电脑：
看屏幕、移动/点击鼠标、输入文字、按键、执行命令、读写文件、打开应用。
与浏览器插件无关；接管的是整台电脑，且只在用户明确开启并批准会话后才生效。

## 安全模型（先读这节）

1. **总开关默认关闭。** 关闭后接管服务立即停止，全部会话当场断开。
   一键急停同样会断开全部接管会话。
2. **每个 AI 各有一枚令牌。** 在控制器 > 远程接管里按 AI 新增，令牌只显示
   一次，关闭后无法再查看（丢了就撤销重建）。本机只存令牌的 SHA-256 哈希，
   令牌明文永不存盘、永不记日志、永不随工作区导出。
3. **每次会话都要用户批准。** 令牌有效只是第一道关；AI 第一次调任何工具
   时会收到 `403 NEED_APPROVAL`，同时在控制器里出现一条待批准请求，用户
   点“批准本次会话”后 AI 重试才生效。会话有有效期：默认 30 分钟，批准时
   可选 15 分钟 / 30 分钟 / 1 小时 / 2 小时 / 4 小时 / 8 小时 / 24 小时，
   也可以选“直到手动断开”——该选项不会自动到期，任务再长也不会中途断，
   但风险更高，页面会标明并要求二次确认。进行中的会话可以随时延长
   （+30 分钟 / +1 小时 / +4 小时，或改为直到手动断开），不用重新申请批
   准；到期前 5 分钟页面会提示剩余时间，不会悄悄断掉长任务。会话到期会
   在审计日志里记一条“到期自动断开”；用户随时可以单独断开某次会话。
4. **范围与只读。** 每个 AI 创建时定范围：`仅工作台`（只能操作 toolkit
   窗口、读写应用数据目录）或`整台电脑`（鼠标键盘、命令、打开应用、读写
   用户主目录）。勾选“只读”后该 AI 只能截图、列目录、读文件，不能做任何
   写操作。打开应用还可再设允许列表（逗号分隔，如 `notepad.exe, calc.exe`）。
5. **审计。** 每次截图、点击、按键、命令、读文件都会记一条审计日志（时间、
   AI 名、动作、参数摘要、成功/拒绝），在控制器页面可见；令牌、命令输出、
   文件内容不记入日志。
6. **只监听本机。** 服务默认只绑 `127.0.0.1`（默认端口 `18721`，可在页面改）。
   可选“允许 Tailscale 内网访问”时才同时监听 `0.0.0.0`，此时你的 Tailscale
   内网设备可用尾网地址访问同一端口——仍需令牌 + 逐次批准，永不暴露到公网。
   不要做端口转发，不要把端口暴露到互联网。

## 连接

```
基地址（本机）: http://127.0.0.1:18721
基地址（Tailscale 内网，需先在页面开启）: http://<尾网地址>:18721
认证: 每个请求带请求头 Authorization: Bearer <令牌>
```

未带令牌 / 令牌无效 / 已撤销 / 已过期 → `401 UNAUTHORIZED`。
令牌有效但没有已批准的会话 → `403 {"ok":false,"error":"NEED_APPROVAL ...","pendingId":"..."}`，
等用户批准后重试同一请求。

## MCP 式调用（推荐，别的 AI 用同一套）

```
GET  /v1/tools
     → {"ok":true,"tools":[{"name":"screenshot","desc":"...","scope":"any"}, ...]}

POST /v1/tools/call
     {"tool":"screenshot","arguments":{}}
     {"tool":"mouse_click","arguments":{"x":640,"y":400,"button":"left"}}
     {"tool":"type_text","arguments":{"text":"你好"}}
     {"tool":"key_press","arguments":{"key":"Enter"}}
     {"tool":"shell_run","arguments":{"command":"echo hello"}}
     {"tool":"file_list","arguments":{"path":"C:\\Users\\<你>"}}
     {"tool":"file_read","arguments":{"path":"C:\\Users\\<你>\\notes.txt"}}
     {"tool":"app_open","arguments":{"app":"notepad.exe"}}
```

工具与范围：

| 工具 | 说明 | 需要的范围 |
| --- | --- | --- |
| screenshot | 截取当前屏幕，返回 PNG base64（`data:image/png;base64,…`） | 任意（含只读） |
| mouse_move | 移动鼠标到 (x, y) | 控制（非只读） |
| mouse_click | 在 (x, y) 点击（button: left/right/middle） | 控制 |
| type_text | 输入一段文字 | 控制 |
| key_press | 按一个键（Enter/Tab/Esc/Backspace/F1–F12 等） | 控制 |
| shell_run | 执行一条命令（30 秒超时；format/diskpart/shutdown/`rm -rf /` 等危险命令直接拒绝） | 整台电脑 |
| file_list | 列出一个目录（最多 200 条） | 任意（含只读） |
| file_read | 读取文本文件（最多 200KB） | 任意（含只读） |
| app_open | 打开一个应用（须在该 AI 的允许列表内；留空则不限制） | 控制 + 整台电脑 |

文件范围围栏：`仅工作台`只能访问应用数据目录（`%APPDATA%\toolkit`）；
`整台电脑`只能访问用户主目录、应用数据目录与临时目录，不可访问系统目录。

## 直连接口（与 MCP 调用等价）

```
GET  /v1/status                 无需令牌：只返回服务是否开启、工具名
GET  /v1/screenshot             截图（JSON，image 字段为 base64 PNG）
POST /v1/input/mouse            {"x":640,"y":400} 移动；{"x":640,"y":400,"click":true} 点击
POST /v1/input/type             {"text":"..."}
POST /v1/input/key              {"key":"Enter"}
POST /v1/shell                  {"command":"..."}
GET  /v1/files?path=...         列目录
GET  /v1/files/read?path=...    读文件
POST /v1/apps/open              {"app":"notepad.exe"}
GET  /v1/audit                  最近审计日志
```

curl 例子（把 `<令牌>` 换成你的令牌）：

```powershell
curl.exe -H "Authorization: Bearer <令牌>" http://127.0.0.1:18721/v1/tools
curl.exe -X POST -H "Authorization: Bearer <令牌>" -H "Content-Type: application/json" `
  -d '{"tool":"screenshot","arguments":{}}' http://127.0.0.1:18721/v1/tools/call
```

## 键鼠是怎么实现的

- Windows：真实 Win32 调用，经 PowerShell + user32（`SetCursorPos` /
  `mouse_event` / `SendKeys`）。`仅工作台`范围时还会检查当前前台窗口
  是不是 toolkit，不是就拒绝。
- Linux：`xdotool`（没有则如实返回 `INPUT_DRIVER_UNAVAILABLE`，不伪造成功）。
- 截图：Windows 用 .NET `System.Drawing` 真实截图；Linux 用本机截图工具（无工具时如实返回不可用）。

## 在电脑上启用（用户操作）

1. 打开 toolkit → 控制器 → 远程接管。
2. 打开总开关（默认关闭）。记下端口（默认 18721）。
3. “新增 AI 接入”：填 AI 名称、选范围、是否只读、有效期，点“生成令牌并新增”。
4. 把只显示一次的令牌复制给那个 AI（Muse 或别的 AI），并告诉它按本文件
   连接 `http://127.0.0.1:18721`。
5. 那个 AI 第一次调用时会弹出待批准请求，你在页面点“批准本次会话”，
   批准时可以选本次会话的时长（默认 30 分钟；任务长就选 4 / 8 / 24 小时，
   或选“直到手动断开”，选后者要再确认一次）。
6. 会话进行中想续时间：在“进行中的会话”里选延长（+30 分钟 / +1 小时 /
   +4 小时，或改为直到手动断开），不用重新申请。
7. 不用时：点“立即断开全部会话”，或直接关总开关。

## 未在 Windows 上验证的部分

键鼠的 Windows 路径（PowerShell + user32）与 Tailscale 内网访问尚未在
真实 Windows 上实测——本仓库的 Linux 环境只能验证截图、HTTP API、令牌、
批准流程与范围拦截。请在 Windows 上首次启用时先用只读 AI 试一次截图，
再试一次点击，确认无误后再给控制权限。
