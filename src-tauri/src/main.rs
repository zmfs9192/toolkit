// toolkit — Tauri 2 main process (Rust port of src/main.js + src/remote.js
// + src/pioneer.js IPC surface).
// The renderer UI (src/renderer/app.js + styles.css) is reused as-is;
// only the bridge changed: window.toolkit is now implemented by
// src/renderer/tauri-bridge.js on top of Tauri `invoke` commands.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod pioneer;
mod remote;
mod util;

use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use util::*;

struct AppState {
    pioneer: pioneer::SharedPioneer,
    llm_aborts: Arc<Mutex<HashMap<String, tokio::task::AbortHandle>>>,
    update_file: Arc<Mutex<Option<PathBuf>>>,
}

fn platform_name() -> &'static str {
    match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        _ => "linux",
    }
}

async fn tunnel_running(p: &pioneer::SharedPioneer) -> bool {
    p.lock().await.tunnel_running()
}

// ---------- state / app info ----------
#[tauri::command]
fn load_state() -> Value {
    json!({ "build": APP_BUILD, "state": crate::util::load_state() })
}

#[tauri::command]
fn save_state(state: Value) -> Value {
    json!({ "ok": crate::util::save_state(&state) })
}

#[tauri::command]
fn app_info() -> Value {
    json!({ "name": "toolkit", "version": VERSION, "build": APP_BUILD,
        "platform": platform_name(), "userDataDir": user_data_dir().to_string_lossy() })
}

#[tauri::command]
async fn sys_stats() -> Value {
    let mut sys = sysinfo::System::new_all();
    sys.refresh_cpu_all();
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    sys.refresh_cpu_all();
    sys.refresh_memory();
    let cpu_pct = sys.global_cpu_usage().round() as i64;
    let total = sys.total_memory();
    let used = sys.used_memory();
    let cpus = sys.cpus();
    let c0 = cpus.first();
    json!({
        "cpuPct": cpu_pct,
        "cores": cpus.len(),
        "speedGHz": c0.map(|c| format!("{:.2}", c.frequency() as f64 / 1000.0)),
        "cpuModel": c0.map(|c| c.brand().to_string()),
        "memUsedGB": format!("{:.1}", used as f64 / 1073741824.0),
        "memTotalGB": format!("{:.1}", total as f64 / 1073741824.0),
        "memPct": if total > 0 { ((used as f64 / total as f64) * 100.0).round() as i64 } else { 0 },
        "hostname": sysinfo::System::host_name(),
        "gpu": Value::Null, // Tauri has no GPU-info API; reported honestly as null
    })
}

// ---------- file dialogs / shell ----------
#[tauri::command]
fn export_json(app: tauri::AppHandle, filename: String, content: String) -> Value {
    let path = app
        .dialog()
        .file()
        .set_file_name(&filename)
        .add_filter("JSON", &["json"])
        .blocking_save_file();
    match path {
        Some(tauri_plugin_dialog::FilePath::Path(p)) => match std::fs::write(&p, content) {
            Ok(()) => json!({ "ok": true, "path": p.to_string_lossy() }),
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        },
        Some(tauri_plugin_dialog::FilePath::Url(u)) => {
            json!({ "ok": false, "error": format!("不支持的保存位置：{u}") })
        }
        None => json!({ "ok": false, "canceled": true }),
    }
}

#[tauri::command]
fn import_json(app: tauri::AppHandle) -> Value {
    let path = app
        .dialog()
        .file()
        .add_filter("JSON", &["json"])
        .blocking_pick_file();
    match path {
        Some(tauri_plugin_dialog::FilePath::Path(p)) => match std::fs::read_to_string(&p) {
            Ok(c) => json!({ "ok": true, "content": c }),
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        },
        Some(tauri_plugin_dialog::FilePath::Url(u)) => {
            json!({ "ok": false, "error": format!("不支持的位置：{u}") })
        }
        None => json!({ "ok": false, "canceled": true }),
    }
}

#[tauri::command]
fn open_external(app: tauri::AppHandle, url: String) -> Value {
    match app.opener().open_url(url, None::<&str>) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

#[tauri::command]
fn open_path(app: tauri::AppHandle, target: String) -> Value {
    match app.opener().open_path(target, None::<&str>) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

#[tauri::command]
fn win_min(app: tauri::AppHandle) -> Value {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.minimize();
    }
    json!({ "ok": true })
}

#[tauri::command]
fn win_max(app: tauri::AppHandle) -> Value {
    if let Some(w) = app.get_webview_window("main") {
        let _ = match w.is_maximized() {
            Ok(true) => w.unmaximize(),
            _ => w.maximize(),
        };
        return json!({ "ok": true });
    }
    json!({ "ok": false })
}

#[tauri::command]
fn win_close(app: tauri::AppHandle) -> Value {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.close();
    }
    json!({ "ok": true })
}

// ---------- LLM (real streaming, TTFT measured) ----------
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LlmArgs {
    endpoint: String,
    model: String,
    api_key: Option<String>,
    messages: Vec<Value>,
    temperature: Option<f64>,
    timeout_ms: Option<u64>,
    call_id: Option<String>,
}

async fn do_llm_call(args: LlmArgs) -> Value {
    let base = args.endpoint.trim_end_matches('/').to_string();
    let started = now_ms();
    let timeout = args.timeout_ms.unwrap_or(120000).max(1000);
    let client = http_client(false);
    let req = client
        .post(format!("{base}/chat/completions"))
        .header("Content-Type", "application/json")
        .header(
            "Authorization",
            format!("Bearer {}", args.api_key.unwrap_or_default()),
        )
        .json(&json!({ "model": args.model, "messages": args.messages,
            "temperature": args.temperature.unwrap_or(0.7), "stream": true }));
    let res = match tokio::time::timeout(std::time::Duration::from_millis(timeout), req.send()).await {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => {
            return json!({ "ok": false, "status": 0, "error": e.to_string(), "totalMs": now_ms() - started })
        }
        Err(_) => {
            return json!({ "ok": false, "status": 0, "error": "请求超时", "totalMs": now_ms() - started })
        }
    };
    if !res.status().is_success() {
        let status = res.status().as_u16();
        let text = res.text().await.unwrap_or_default();
        return json!({ "ok": false, "status": status,
            "error": format!("HTTP {status}{}", if text.is_empty() { String::new() } else { format!(": {}", text.chars().take(300).collect::<String>()) }),
            "totalMs": now_ms() - started });
    }
    let mut stream = res.bytes_stream();
    let mut out = String::new();
    let mut ttft_ms: Option<u128> = None;
    let mut buf = String::new();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_millis(timeout);
    loop {
        if tokio::time::Instant::now() > deadline {
            break;
        }
        let next = tokio::time::timeout_at(deadline, stream.next()).await;
        let chunk = match next {
            Ok(Some(Ok(c))) => c,
            Ok(Some(Err(e))) => {
                return json!({ "ok": false, "status": 0, "error": e.to_string(), "totalMs": now_ms() - started })
            }
            _ => break,
        };
        if ttft_ms.is_none() {
            ttft_ms = Some(now_ms() - started);
        }
        buf.push_str(&String::from_utf8_lossy(&chunk));
        let mut lines: Vec<String> = buf.split('\n').map(|s| s.to_string()).collect();
        buf = lines.pop().unwrap_or_default();
        for line in lines {
            let t = line.trim();
            if !t.starts_with("data:") {
                continue;
            }
            let d = t[5..].trim();
            if d == "[DONE]" {
                continue;
            }
            if let Ok(j) = serde_json::from_str::<Value>(d) {
                if let Some(c) = j
                    .get("choices")
                    .and_then(|c| c.get(0))
                    .and_then(|c| c.get("delta"))
                    .and_then(|d| d.get("content"))
                    .and_then(|c| c.as_str())
                {
                    out.push_str(c);
                }
            }
        }
    }
    json!({ "ok": true, "status": 200, "text": out, "ttftMs": ttft_ms, "totalMs": now_ms() - started })
}

#[tauri::command]
async fn llm_call(app: tauri::AppHandle, args: LlmArgs) -> Value {
    let call_id = args.call_id.clone();
    let fut = do_llm_call(args);
    match call_id {
        Some(id) if !id.is_empty() => {
            let handle = tokio::spawn(fut);
            let abort = handle.abort_handle();
            app.state::<AppState>().llm_aborts.lock().unwrap().insert(id.clone(), abort);
            let r = handle.await;
            app.state::<AppState>().llm_aborts.lock().unwrap().remove(&id);
            match r {
                Ok(v) => v,
                Err(e) if e.is_cancelled() => json!({ "ok": false, "status": 0, "error": "已取消" }),
                Err(e) => json!({ "ok": false, "status": 0, "error": e.to_string() }),
            }
        }
        _ => fut.await,
    }
}

#[tauri::command]
fn cancel_llm(state: tauri::State<'_, AppState>, call_id: String) -> Value {
    if let Some(h) = state.llm_aborts.lock().unwrap().remove(&call_id) {
        h.abort();
        return json!({ "ok": true });
    }
    json!({ "ok": false })
}

#[tauri::command]
async fn probe_endpoint(app: tauri::AppHandle, endpoint: String, api_key: Option<String>) -> Value {
    let base = endpoint.trim_end_matches('/').to_string();
    let started = now_ms();
    let pioneer = app.state::<AppState>().pioneer.clone();
    let mut req = http_client(tunnel_running(&pioneer).await).get(format!("{base}/models"));
    if let Some(k) = api_key.filter(|k| !k.is_empty()) {
        req = req.header("Authorization", format!("Bearer {k}"));
    }
    match tokio::time::timeout(std::time::Duration::from_secs(10), req.send()).await {
        Ok(Ok(r)) => json!({ "ok": r.status().is_success(), "status": r.status().as_u16(), "latencyMs": now_ms() - started }),
        Ok(Err(e)) => json!({ "ok": false, "status": 0, "latencyMs": now_ms() - started, "error": e.to_string() }),
        Err(_) => json!({ "ok": false, "status": 0, "latencyMs": now_ms() - started, "error": "请求超时" }),
    }
}

// ---------- generic real HTTP ----------
#[tauri::command]
async fn http_get(app: tauri::AppHandle, url: String) -> Value {
    let pioneer = app.state::<AppState>().pioneer.clone();
    http_fetch(&url, "GET", None, None, 15000, tunnel_running(&pioneer).await).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HttpArgs {
    url: String,
    method: Option<String>,
    headers: Option<HashMap<String, String>>,
}

#[tauri::command]
async fn http_request(app: tauri::AppHandle, args: HttpArgs) -> Value {
    let headers: Option<Vec<(String, String)>> =
        args.headers.map(|m| m.into_iter().collect());
    let pioneer = app.state::<AppState>().pioneer.clone();
    http_fetch(
        &args.url,
        args.method.as_deref().unwrap_or("GET"),
        headers,
        None,
        15000,
        tunnel_running(&pioneer).await,
    )
    .await
}

#[tauri::command]
async fn github_fetch(app: tauri::AppHandle, path: String) -> Value {
    let pioneer = app.state::<AppState>().pioneer.clone();
    http_fetch(
        &format!("https://api.github.com{path}"),
        "GET",
        Some(vec![(
            "Accept".to_string(),
            "application/vnd.github+json".to_string(),
        )]),
        None,
        15000,
        tunnel_running(&pioneer).await,
    )
    .await
}

// ---------- terminal (allow-list only) ----------
#[tauri::command]
async fn exec_safe(cmd: String, opts: Value) -> Value {
    let parts: Vec<String> = cmd.trim().split_whitespace().map(|x| x.to_string()).collect();
    let Some(base) = parts.first().cloned() else {
        return json!({ "ok": false, "error": "命令为空" });
    };
    let force_once = opts.get("forceOnce").and_then(|v| v.as_bool()).unwrap_or(false);
    if !SAFE_CMDS.contains(&base.as_str()) && !force_once {
        return json!({ "ok": false,
            "error": format!("命令不在安全白名单内：{base}（仅允许 {}；危险命令需单独确认且仅本次放行）", SAFE_CMDS.join(" / ")),
            "needConfirm": true });
    }
    if !SAFE_CMDS.contains(&base.as_str()) && force_once {
        // Same behaviour as the Electron build: the one-time override still
        // refuses — inherited quirk, kept 1-to-1 (see report).
        return json!({ "ok": false, "error": format!("仅本次放行仅适用于已确认的命令，本次仍拒绝执行 {base}") });
    }
    let args: Vec<String> = parts[1..].to_vec();
    let out = tokio::task::spawn_blocking(move || {
        let refs: Vec<&str> = args.iter().map(|a| a.as_str()).collect();
        run_with_timeout(&base, &refs, 8000)
    })
    .await;
    match out {
        Ok((Some(0), stdout, stderr)) => {
            let text = format!("{stdout}{stderr}");
            json!({ "ok": true, "output": if text.trim().is_empty() { "（无输出）".to_string() } else { text.chars().take(4000).collect::<String>() } })
        }
        Ok((Some(code), _, _)) => json!({ "ok": false, "error": format!("命令退出码 {code}") }),
        Ok((None, _, err)) => json!({ "ok": false, "error": err }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

// ---------- git (allow-list: clone / pull) ----------
#[tauri::command]
async fn git_clone(slug: String) -> Value {
    if !git_slug_ok(&slug) {
        return json!({ "ok": false, "error": "仓库地址格式不对，应为 owner/repo" });
    }
    let name = slug.split('/').nth(1).unwrap().to_string();
    let base = git_base_dir();
    let target = base.join(&name);
    if target.exists() {
        return json!({ "ok": false, "error": format!("目标目录已存在：{}（请先移走或删除）", target.display()) });
    }
    let ver = tokio::task::spawn_blocking(|| run_git_sync(&["--version"], None)).await;
    match ver {
        Ok(v) if !v.get("ok").and_then(|x| x.as_bool()).unwrap_or(false) => {
            return json!({ "ok": false, "error": "本机没有安装 git（git --version 失败），请先安装 Git for Windows 再克隆" });
        }
        Err(e) => return json!({ "ok": false, "error": e.to_string() }),
        _ => {}
    }
    if std::fs::create_dir_all(&base).is_err() {
        return json!({ "ok": false, "error": format!("无法创建目录 {}", base.display()) });
    }
    let url = format!("https://github.com/{slug}.git");
    let r = tokio::task::spawn_blocking(move || {
        run_git_sync(&["clone", "--depth", "1", &url, &target.to_string_lossy()], None)
    })
    .await;
    let r = match r {
        Ok(v) => v,
        Err(e) => return json!({ "ok": false, "error": e.to_string() }),
    };
    if !r.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        return json!({ "ok": false, "error": format!("克隆失败：{}", r.get("error").and_then(|v| v.as_str()).unwrap_or("")), "output": r["output"] });
    }
    let target2 = git_base_dir().join(&name);
    let size_mb = tokio::task::spawn_blocking(move || {
        fn du(d: &std::path::Path) -> u64 {
            let mut t = 0;
            if let Ok(rd) = std::fs::read_dir(d) {
                for e in rd.flatten() {
                    let p = e.path();
                    if p.is_dir() {
                        if e.file_name() != ".git" {
                            t += du(&p);
                        }
                    } else if let Ok(m) = e.metadata() {
                        t += m.len();
                    }
                }
            }
            t
        }
        (du(&target2) / 1048576) as u64
    })
    .await
    .unwrap_or(0);
    json!({ "ok": true, "path": git_base_dir().join(&name).to_string_lossy(), "sizeMB": size_mb, "output": r["output"] })
}

#[tauri::command]
async fn git_pull(dir: String) -> Value {
    let base = git_base_dir();
    let target = std::path::Path::new(&dir).to_path_buf();
    let base_abs = std::fs::canonicalize(&base).unwrap_or(base.clone());
    let target_abs = std::fs::canonicalize(&target).unwrap_or(target.clone());
    if !target_abs.starts_with(&base_abs) {
        return json!({ "ok": false, "error": format!("只允许更新 {} 下的仓库", base.display()) });
    }
    if !target_abs.join(".git").exists() {
        return json!({ "ok": false, "error": format!("该目录不是 git 仓库：{}", target.display()) });
    }
    let r = tokio::task::spawn_blocking(move || {
        run_git_sync(&["-C", &target_abs.to_string_lossy(), "pull", "--ff-only"], None)
    })
    .await;
    match r {
        Ok(v) => {
            if v.get("ok").and_then(|x| x.as_bool()).unwrap_or(false) {
                json!({ "ok": true, "output": v["output"] })
            } else {
                json!({ "ok": false, "error": format!("更新失败：{}", v.get("error").and_then(|x| x.as_str()).unwrap_or("")), "output": v["output"] })
            }
        }
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

// ---------- updater (reads the repo directly; portable = full download) ----------
// Tauri has no electron-builder blockmap differential for the portable
// target, so updates download the whole portable exe — honestly reported
// as such in the UI. The Tauri binary is far smaller than Electron's
// 87 MB, so a full download is still cheap.
#[tauri::command]
async fn get_update_info(app: tauri::AppHandle) -> Value {
    let pioneer = app.state::<AppState>().pioneer.clone();
    get_repo_update_info(tunnel_running(&pioneer).await).await
}

#[tauri::command]
async fn get_update_config() -> Value {
    json!({ "ok": true, "provider": "github", "owner": "zmfs9192", "repo": "toolkit",
        "currentVersion": VERSION, "differentialEnabled": false })
}

#[tauri::command]
async fn check_for_updates(app: tauri::AppHandle) -> Value {
    let pioneer = app.state::<AppState>().pioneer.clone();
    let info = get_repo_update_info(tunnel_running(&pioneer).await).await;
    if !info.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let e = info.get("error").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let _ = app.emit("toolkit:update-error", e.clone());
        return json!({ "ok": false, "error": e });
    }
    let latest = info.get("latest").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let full_size = info.get("fullSize").and_then(|v| v.as_u64()).unwrap_or(0);
    let available = cmp_ver(&latest, VERSION) > 0;
    if available {
        let _ = app.emit("toolkit:update-available", latest.clone());
    } else {
        let _ = app.emit("toolkit:update-not-available", Value::Null);
    }
    json!({ "ok": true, "isUpdateAvailable": available, "latestVersion": latest, "fullSize": full_size })
}

#[tauri::command]
async fn download_update(app: tauri::AppHandle) -> Value {
    let pioneer = app.state::<AppState>().pioneer.clone();
    let info = get_repo_update_info(tunnel_running(&pioneer).await).await;
    if !info.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        return json!({ "ok": false, "error": info.get("error").and_then(|v| v.as_str()).unwrap_or("").to_string() });
    }
    let latest = info.get("latest").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if cmp_ver(&latest, VERSION) <= 0 {
        return json!({ "ok": false, "error": "已是最新版本" });
    }
    // Pick the portable .exe asset from the GitHub API file list.
    let mut url: Option<String> = None;
    if let Some(files) = info.get("files").and_then(|f| f.as_array()) {
        for f in files {
            let name = f.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let u = f.get("url").and_then(|v| v.as_str()).unwrap_or("");
            if name.to_lowercase().ends_with(".exe") && u.starts_with("http") {
                url = Some(u.to_string());
                break;
            }
        }
        if url.is_none() {
            for f in files {
                let u = f.get("url").and_then(|v| v.as_str()).unwrap_or("");
                if u.to_lowercase().ends_with(".exe") {
                    url = Some(if u.starts_with("http") {
                        u.to_string()
                    } else {
                        format!("https://github.com/zmfs9192/toolkit/releases/latest/download/{u}")
                    });
                    break;
                }
            }
        }
    }
    let Some(url) = url else {
        return json!({ "ok": false, "error": "仓库最新 Release 里没有可下载的 Windows 程序（.exe）" });
    };
    let dir = user_data_dir().join("updates");
    if std::fs::create_dir_all(&dir).is_err() {
        return json!({ "ok": false, "error": "无法创建更新目录" });
    }
    let dest = dir.join(format!("toolkit-{latest}.exe"));
    let started = std::time::Instant::now();
    let res = http_client(tunnel_running(&pioneer).await).get(&url).send().await;
    let res = match res {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            return json!({ "ok": false, "error": format!("下载失败：HTTP {}", r.status()) });
        }
        Err(e) => return json!({ "ok": false, "error": e.to_string() }),
    };
    let total = res.content_length().unwrap_or(0);
    let mut stream = res.bytes_stream();
    let mut file = match tokio::fs::File::create(&dest).await {
        Ok(f) => f,
        Err(e) => return json!({ "ok": false, "error": e.to_string() }),
    };
    let mut transferred: u64 = 0;
    use tokio::io::AsyncWriteExt;
    while let Some(chunk) = stream.next().await {
        match chunk {
            Ok(c) => {
                transferred += c.len() as u64;
                if file.write_all(&c).await.is_err() {
                    return json!({ "ok": false, "error": "写入更新文件失败" });
                }
                let percent = if total > 0 { transferred as f64 / total as f64 * 100.0 } else { 0.0 };
                let bps = if started.elapsed().as_secs_f64() > 0.0 {
                    (transferred as f64 / started.elapsed().as_secs_f64()) as u64
                } else {
                    0
                };
                let _ = app.emit(
                    "toolkit:update-progress",
                    json!({ "total": total, "delta": total, "transferred": transferred,
                        "percent": percent, "bytesPerSecond": bps }),
                );
            }
            Err(e) => return json!({ "ok": false, "error": e.to_string() }),
        }
    }
    let _ = file.flush().await;
    *app.state::<AppState>().update_file.lock().unwrap() = Some(dest);
    let _ = app.emit("toolkit:update-downloaded", Value::Null);
    json!({ "ok": true })
}

#[tauri::command]
fn quit_and_install(app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Value {
    let path = state.update_file.lock().unwrap().clone();
    match path {
        Some(p) if p.exists() => {
            // Portable build: the new version is a standalone exe — launch
            // it and exit this one. No installer, no registry writes.
            match Command::new(&p).spawn() {
                Ok(_) => {
                    app.exit(0);
                    json!({ "ok": true })
                }
                Err(e) => json!({ "ok": false, "error": e.to_string() }),
            }
        }
        _ => json!({ "ok": false, "error": "尚未下载新版本，请先拉取更新" }),
    }
}

// ---------- remote takeover ----------
#[tauri::command]
async fn remote_status() -> Value {
    let shared = remote::shared_remote();
    let mut g = shared.lock().await;
    g.status()
}

#[tauri::command]
async fn remote_set_config(cfg: Value) -> Value {
    let shared = remote::shared_remote();
    let mut g = shared.lock().await;
    g.set_config(cfg).await
}

#[tauri::command]
async fn remote_create_client(args: Value) -> Value {
    remote::create_client(&remote::shared_remote(), args).await
}

#[tauri::command]
async fn remote_revoke_client(id: String) -> Value {
    remote::revoke_client(&remote::shared_remote(), &id).await
}

#[tauri::command]
async fn remote_approve_session(id: String, minutes: Value) -> Value {
    remote::approve_session(&remote::shared_remote(), &id, minutes).await
}

#[tauri::command]
async fn remote_reject_session(id: String) -> Value {
    remote::reject_session(&remote::shared_remote(), &id).await
}

#[tauri::command]
async fn remote_disconnect_session(id: String) -> Value {
    remote::disconnect_session(&remote::shared_remote(), &id).await
}

#[tauri::command]
async fn remote_extend_session(id: String, minutes: Value) -> Value {
    remote::extend_session(&remote::shared_remote(), &id, minutes).await
}

#[tauri::command]
async fn remote_kill_all() -> Value {
    let shared = remote::shared_remote();
    let mut g = shared.lock().await;
    let n = g.kill_all_sessions("用户一键断开全部会话");
    json!({ "ok": true, "sessionsKilled": n })
}

#[tauri::command]
async fn remote_screenshot() -> Value {
    match take_screenshot() {
        Ok((image, w, h)) => json!({ "ok": true, "image": image, "width": w, "height": h }),
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

// ---------- pioneer ----------
#[tauri::command]
async fn pioneer_status(app: tauri::AppHandle) -> Value {
    let p = app.state::<AppState>().pioneer.clone();
    pioneer::status(&p).await
}

#[tauri::command]
async fn pioneer_login(app: tauri::AppHandle, username: String, password: String) -> Value {
    let p = app.state::<AppState>().pioneer.clone();
    pioneer::login(&p, &username, &password).await
}

#[tauri::command]
async fn pioneer_logout(app: tauri::AppHandle, clear: bool) -> Value {
    let p = app.state::<AppState>().pioneer.clone();
    pioneer::logout(&p, clear).await
}

#[tauri::command]
async fn pioneer_regions(app: tauri::AppHandle) -> Value {
    let p = app.state::<AppState>().pioneer.clone();
    pioneer::fetch_regions(&p).await
}

#[tauri::command]
async fn pioneer_connect(app: tauri::AppHandle, id: i64, opts: Value) -> Value {
    let mode = opts.get("mode").and_then(|v| v.as_str()).unwrap_or("global");
    let p = app.state::<AppState>().pioneer.clone();
    pioneer::connect(&p, id, mode).await
}

#[tauri::command]
async fn pioneer_disconnect(app: tauri::AppHandle) -> Value {
    let p = app.state::<AppState>().pioneer.clone();
    pioneer::disconnect(&p).await
}

#[tauri::command]
async fn pioneer_set_mode(app: tauri::AppHandle, mode: String) -> Value {
    let p = app.state::<AppState>().pioneer.clone();
    pioneer::set_mode(&p, &mode).await
}

#[tauri::command]
async fn pioneer_trojan_connect(
    app: tauri::AppHandle,
    host: String,
    port: u16,
    password: String,
    sni: String,
) -> Value {
    let p = app.state::<AppState>().pioneer.clone();
    pioneer::trojan_connect(&p, &host, port, &password, &sni).await
}

#[tauri::command]
async fn pioneer_ip_check(app: tauri::AppHandle) -> Value {
    let p = app.state::<AppState>().pioneer.clone();
    pioneer::check_ip_purity(&p).await
}

#[tauri::command]
async fn pioneer_sysproxy() -> Value {
    pioneer::sys_proxy_status().await
}

#[tauri::command]
async fn pioneer_set_sysproxy(app: tauri::AppHandle, enable: bool) -> Value {
    let p = app.state::<AppState>().pioneer.clone();
    pioneer::set_sys_proxy(&p, enable).await
}

#[tauri::command]
async fn pioneer_tcp_probe(host: String, port: u16) -> Value {
    tokio::task::spawn_blocking(move || pioneer::tcp_probe(&host, port, 5000))
        .await
        .unwrap_or(json!({ "ok": false, "reachable": false, "error": "探测任务失败" }))
}

#[tauri::command]
async fn pioneer_sub_fetch(url: String) -> Value {
    pioneer::fetch_subscription(&url).await
}

fn main() {
    let pioneer_state: pioneer::SharedPioneer =
        Arc::new(tokio::sync::Mutex::new(pioneer::PioneerInner::new(user_data_dir())));
    let pioneer_for_setup = pioneer_state.clone();
    let remote_for_setup = remote::shared_remote();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState {
            pioneer: pioneer_state,
            llm_aborts: Arc::new(Mutex::new(HashMap::new())),
            update_file: Arc::new(Mutex::new(None)),
        })
        .setup(move |app| {
            let app_handle = app.handle().clone();
            // Wire the app handle into the remote control plane so it can
            // emit toolkit:remote-event to the frontend.
            {
                let g = remote_for_setup.clone();
                let h = app_handle.clone();
                tauri::async_runtime::spawn(async move {
                    g.lock().await.app = Some(h);
                });
            }
            // Resume the takeover server if the user left the master switch on.
            {
                let g = remote_for_setup.clone();
                tauri::async_runtime::spawn(async move {
                    let enabled = {
                        let gg = g.lock().await;
                        gg.config.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false)
                    };
                    if enabled {
                        let mut gg = g.lock().await;
                        let _ = gg.start().await;
                    }
                });
            }
            // 15-second sweeper for expired remote sessions.
            {
                let g = remote_for_setup.clone();
                tauri::async_runtime::spawn(async move {
                    loop {
                        tokio::time::sleep(std::time::Duration::from_secs(15)).await;
                        g.lock().await.sweep_expired();
                    }
                });
            }
            // Clean up a system-proxy takeover left behind by a crash.
            {
                let p = pioneer_for_setup.clone();
                tauri::async_runtime::spawn(async move {
                    pioneer::cleanup_stale_sys_proxy(&p).await;
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            load_state, save_state, app_info, sys_stats,
            export_json, import_json, open_external, open_path,
            win_min, win_max, win_close,
            llm_call, cancel_llm, probe_endpoint,
            http_get, http_request, github_fetch,
            exec_safe, git_clone, git_pull,
            get_update_info, get_update_config, check_for_updates, download_update, quit_and_install,
            remote_status, remote_set_config, remote_create_client, remote_revoke_client,
            remote_approve_session, remote_reject_session, remote_disconnect_session,
            remote_extend_session, remote_kill_all, remote_screenshot,
            pioneer_status, pioneer_login, pioneer_logout, pioneer_regions,
            pioneer_connect, pioneer_disconnect, pioneer_set_mode,
            pioneer_trojan_connect, pioneer_ip_check, pioneer_sysproxy,
            pioneer_set_sysproxy, pioneer_tcp_probe, pioneer_sub_fetch,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
