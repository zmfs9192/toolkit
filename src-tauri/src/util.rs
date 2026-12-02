// toolkit (Tauri) — shared helpers: paths, state, HTTP, version compare.
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Command;

pub const VERSION: &str = "0.5.1";
pub const APP_BUILD: &str = "toolkit-0.5.1";
pub const STATE_FILE: &str = "toolkit-state.json";
#[allow(dead_code)]
pub const REMOTE_PORT: u16 = 18721;

/// User-data dir: %APPDATA%/toolkit on Windows, ~/.config/toolkit on Linux
/// (same location family as Electron's app.getPath('userData')).
pub fn user_data_dir() -> PathBuf {
    if let Some(d) = dirs::config_dir() {
        return d.join("toolkit");
    }
    PathBuf::from(".")
}

pub fn state_path() -> PathBuf {
    user_data_dir().join(STATE_FILE)
}

/// Load persisted workspace state. A build-marker mismatch discards the
/// old archive wholesale (same rule as the Electron build).
pub fn load_state() -> Option<Value> {
    let raw = std::fs::read_to_string(state_path()).ok()?;
    let data: Value = serde_json::from_str(&raw).ok()?;
    if data.get("build").and_then(|b| b.as_str()) != Some(APP_BUILD) {
        return None;
    }
    data.get("state").cloned()
}

pub fn save_state(state: &Value) -> bool {
    let dir = user_data_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return false;
    }
    let doc = json!({ "build": APP_BUILD, "savedAt": chrono_now_iso(), "state": state });
    std::fs::write(
        state_path(),
        serde_json::to_string_pretty(&doc).unwrap_or_default(),
    )
    .is_ok()
}

pub fn chrono_now_iso() -> String {
    // ISO-8601 UTC without a chrono dependency.
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let (y, mo, d, h, mi, s) = unix_to_ymd(secs);
    format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}.000Z")
}

fn unix_to_ymd(secs: u64) -> (u64, u64, u64, u64, u64, u64) {
    let days = secs / 86400;
    let rem = secs % 86400;
    let (h, mi, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    // civil-from-days (Howard Hinnant's algorithm)
    let z = days as i64 + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u64;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u64;
    let y = if m <= 2 { y + 1 } else { y } as u64;
    (y, m, d, h, mi, s)
}

pub fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// -1 / 0 / 1 semver compare on x.y.z (missing parts = 0).
pub fn cmp_ver(a: &str, b: &str) -> i32 {
    let pa: Vec<i64> = a
        .split('.')
        .map(|x| x.trim().parse().unwrap_or(0))
        .collect();
    let pb: Vec<i64> = b
        .split('.')
        .map(|x| x.trim().parse().unwrap_or(0))
        .collect();
    for i in 0..3 {
        let x = *pa.get(i).unwrap_or(&0);
        let y = *pb.get(i).unwrap_or(&0);
        if x != y {
            return if x > y { 1 } else { -1 };
        }
    }
    0
}

fn env_proxy() -> Option<String> {
    for k in ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"] {
        if let Ok(v) = std::env::var(k) {
            if !v.trim().is_empty() {
                return Some(v);
            }
        }
    }
    None
}

/// Proxy-aware reqwest client: local Pioneer tunnel (127.0.0.1:19351) first
/// when it is running, otherwise the HTTPS_PROXY env proxy, otherwise direct.
/// Localhost / NO_PROXY hosts never go through a proxy.
pub fn http_client(tunnel_running: bool) -> reqwest::Client {
    let mut b = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .user_agent(format!("toolkit/{VERSION}"));
    if tunnel_running {
        b = b.proxy(
            reqwest::Proxy::http("http://127.0.0.1:19351")
                .unwrap()
                .no_proxy(reqwest::NoProxy::from_string("localhost,127.0.0.1,::1")),
        );
    } else if let Some(p) = env_proxy() {
        if let Ok(px) = reqwest::Proxy::all(&p) {
            b = b.proxy(px.no_proxy(reqwest::NoProxy::from_string(
                "localhost,127.0.0.1,::1",
            )));
        }
    }
    b.build().unwrap_or_else(|_| reqwest::Client::new())
}

/// Real HTTP fetch; never fakes a result.
pub async fn http_fetch(
    url: &str,
    method: &str,
    headers: Option<Vec<(String, String)>>,
    body: Option<String>,
    timeout_ms: u64,
    tunnel_running: bool,
) -> Value {
    let started = now_ms();
    let client = http_client(tunnel_running);
    let mut req = client.request(
        method.parse().unwrap_or(reqwest::Method::GET),
        url,
    );
    if let Some(hs) = headers {
        for (k, v) in hs {
            req = req.header(k, v);
        }
    }
    if let Some(b) = body {
        req = req.body(b);
    }
    let res = tokio::time::timeout(
        std::time::Duration::from_millis(timeout_ms.max(1000)),
        req.send(),
    )
    .await;
    match res {
        Ok(Ok(r)) => {
            let status = r.status().as_u16();
            let text = r.text().await.unwrap_or_default();
            json!({ "ok": status >= 200 && status < 300, "status": status,
                    "text": text.chars().take(200000).collect::<String>(),
                    "latencyMs": now_ms() - started })
        }
        Ok(Err(e)) => json!({ "ok": false, "status": 0, "error": e.to_string(), "latencyMs": now_ms() - started }),
        Err(_) => json!({ "ok": false, "status": 0, "error": "请求超时", "latencyMs": now_ms() - started }),
    }
}

/// Parse electron-builder latest.yml (kept for compat with older releases).
/// Returns (version, files[{url,size}]).
pub fn parse_latest_yml(text: &str) -> Option<(String, Vec<Value>)> {
    let mut version: Option<String> = None;
    for line in text.lines() {
        if let Some(v) = line.strip_prefix("version:") {
            version = Some(v.trim().trim_matches('"').to_string());
            break;
        }
    }
    let version = version?;
    let mut files: Vec<Value> = Vec::new();
    let mut cur_url: Option<String> = None;
    for line in text.lines() {
        let t = line.trim();
        if let Some(u) = t.strip_prefix("- url:") {
            if let Some(prev) = cur_url.take() {
                files.push(json!({ "url": prev, "size": 0 }));
            }
            cur_url = Some(u.trim().trim_matches('"').to_string());
        } else if let Some(s) = t.strip_prefix("size:") {
            if let Some(u) = cur_url.take() {
                files.push(json!({ "url": u, "size": s.trim().parse::<u64>().unwrap_or(0) }));
            }
        }
    }
    if let Some(u) = cur_url.take() {
        files.push(json!({ "url": u, "size": 0 }));
    }
    Some((version, files))
}

/// Real upstream update info: latest.yml first, GitHub API latest release
/// as fallback (Tauri releases carry a portable .exe asset, no latest.yml).
pub async fn get_repo_update_info(tunnel_running: bool) -> Value {
    let checked_at = chrono_now_iso();
    let current = VERSION.to_string();
    let r = http_fetch(
        "https://github.com/zmfs9192/toolkit/releases/latest/download/latest.yml",
        "GET",
        None,
        None,
        15000,
        tunnel_running,
    )
    .await;
    if r.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        if let Some(text) = r.get("text").and_then(|v| v.as_str()) {
            if let Some((version, files)) = parse_latest_yml(text) {
                let full_size = files
                    .iter()
                    .find(|f| {
                        f.get("url")
                            .and_then(|u| u.as_str())
                            .map(|u| u.to_lowercase().ends_with(".exe"))
                            .unwrap_or(false)
                    })
                    .or_else(|| files.first())
                    .and_then(|f| f.get("size"))
                    .and_then(|s| s.as_u64())
                    .unwrap_or(0);
                return json!({ "ok": true, "source": "latest.yml", "current": current,
                    "latest": version, "fullSize": full_size, "files": files, "checkedAt": checked_at });
            }
        }
    }
    let r2 = http_fetch(
        "https://api.github.com/repos/zmfs9192/toolkit/releases/latest",
        "GET",
        Some(vec![(
            "Accept".to_string(),
            "application/vnd.github+json".to_string(),
        )]),
        None,
        15000,
        tunnel_running,
    )
    .await;
    if r2.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        if let Some(text) = r2.get("text").and_then(|v| v.as_str()) {
            if let Ok(j) = serde_json::from_str::<Value>(text) {
                let tag = j
                    .get("tag_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim_start_matches('v')
                    .to_string();
                let assets = j.get("assets").and_then(|a| a.as_array()).cloned().unwrap_or_default();
                let exe = assets
                    .iter()
                    .find(|a| {
                        a.get("name")
                            .and_then(|n| n.as_str())
                            .map(|n| n.to_lowercase().ends_with(".exe"))
                            .unwrap_or(false)
                    })
                    .or_else(|| assets.first());
                let full_size = exe
                    .and_then(|a| a.get("size"))
                    .and_then(|s| s.as_u64())
                    .unwrap_or(0);
                let files: Vec<Value> = assets
                    .iter()
                    .map(|a| {
                        json!({ "url": a.get("browser_download_url").and_then(|u| u.as_str()).unwrap_or(""),
                                "name": a.get("name").and_then(|n| n.as_str()).unwrap_or(""),
                                "size": a.get("size").and_then(|s| s.as_u64()).unwrap_or(0) })
                    })
                    .collect();
                if !tag.is_empty() {
                    return json!({ "ok": true, "source": "github-api", "current": current,
                        "latest": tag, "fullSize": full_size, "files": files, "checkedAt": checked_at });
                }
            }
        }
    }
    json!({ "ok": false, "error": "无法从 github.com/zmfs9192/toolkit 读取最新版本",
            "current": current, "checkedAt": checked_at })
}

pub fn git_slug_ok(slug: &str) -> bool {
    let parts: Vec<&str> = slug.split('/').collect();
    if parts.len() != 2 {
        return false;
    }
    parts.iter().all(|p| {
        !p.is_empty()
            && p.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
    })
}

pub fn git_base_dir() -> PathBuf {
    if cfg!(windows) {
        PathBuf::from("D:\\Projects")
    } else {
        dirs::home_dir()
            .map(|h| h.join("Projects"))
            .unwrap_or_else(|| PathBuf::from("Projects"))
    }
}

/// Synchronous git run (call from spawn_blocking).
pub fn run_git_sync(args: &[&str], cwd: Option<&PathBuf>) -> Value {
    let mut cmd = Command::new("git");
    cmd.args(args);
    if let Some(d) = cwd {
        cmd.current_dir(d);
    }
    match cmd.output() {
        Ok(o) => {
            let mut text = String::from_utf8_lossy(&o.stdout).into_owned();
            text.push_str(&String::from_utf8_lossy(&o.stderr));
            if o.status.success() {
                json!({ "ok": true, "output": text.chars().take(4000).collect::<String>() })
            } else {
                json!({ "ok": false, "error": format!("git exited with {}", o.status),
                        "output": text.chars().take(2000).collect::<String>() })
            }
        }
        Err(e) => json!({ "ok": false, "error": e.to_string(), "output": "" }),
    }
}

/// Run a program with a hard timeout: poll try_wait, kill on expiry.
/// Returns (exit code or None on timeout/spawn failure, stdout, stderr).
/// The Electron build used execFile timeouts that kill the child; this is
/// the Rust equivalent (std has no wait_timeout).
pub fn run_with_timeout(program: &str, args: &[&str], timeout_ms: u64) -> (Option<i32>, String, String) {
    use std::process::{Command, Stdio};
    let mut child = match Command::new(program)
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(c) => c,
        Err(e) => return (None, String::new(), e.to_string()),
    };
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return match child.wait_with_output() {
                    Ok(o) => (
                        o.status.code(),
                        String::from_utf8_lossy(&o.stdout).into_owned(),
                        String::from_utf8_lossy(&o.stderr).into_owned(),
                    ),
                    Err(e) => (status.code(), String::new(), e.to_string()),
                };
            }
            Ok(None) => {
                if start.elapsed().as_millis() as u64 >= timeout_ms {
                    let _ = child.kill();
                    let _ = child.wait();
                    return (
                        None,
                        String::new(),
                        format!("命令超时（{timeout_ms}ms），已终止"),
                    );
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            Err(e) => return (None, String::new(), e.to_string()),
        }
    }
}

pub const SAFE_CMDS: &[&str] = &["echo", "date", "whoami", "ls", "pwd", "node", "npm"];

/// Real screenshot. Windows: .NET System.Drawing via PowerShell.
/// Linux: scrot / gnome-screenshot / import if present, else honest failure.
/// Never returns a fake image.
pub fn take_screenshot() -> Result<(String, u32, u32), String> {
    if cfg!(windows) {
        let tmp = std::env::temp_dir().join(format!("toolkit-shot-{}.png", now_ms()));
        let ps = format!(
            "Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; \
             $b = New-Object System.Drawing.Bitmap([System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Width, [System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Height); \
             $g = [System.Drawing.Graphics]::FromImage($b); \
             $g.CopyFromScreen(0,0,0,0,$b.Size); $b.Save('{}','Png'); \
             [System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Width; [System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Height",
            tmp.to_string_lossy().replace('\'', "''")
        );
        let out = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .output();
        match out {
            Ok(o) if o.status.success() => {
                let dims: Vec<u32> = String::from_utf8_lossy(&o.stdout)
                    .split_whitespace()
                    .filter_map(|x| x.parse().ok())
                    .collect();
                match std::fs::read(&tmp) {
                    Ok(bytes) => {
                        let _ = std::fs::remove_file(&tmp);
                        let b64 = base64::Engine::encode(
                            &base64::engine::general_purpose::STANDARD,
                            &bytes,
                        );
                        Ok((
                            format!("data:image/png;base64,{b64}"),
                            dims.first().copied().unwrap_or(0),
                            dims.get(1).copied().unwrap_or(0),
                        ))
                    }
                    Err(e) => Err(format!("SCREENSHOT_FAILED: 截图文件读取失败：{e}")),
                }
            }
            Ok(o) => Err(format!(
                "SCREENSHOT_FAILED: {}",
                String::from_utf8_lossy(&o.stderr).chars().take(300).collect::<String>()
            )),
            Err(e) => Err(format!("SCREENSHOT_FAILED: {e}")),
        }
    } else {
        // Linux: try common screenshot tools; headless CI has none.
        for tool in ["gnome-screenshot", "scrot", "import"] {
            let tmp = std::env::temp_dir().join(format!("toolkit-shot-{}.png", now_ms()));
            let args: Vec<String> = match tool {
                "gnome-screenshot" => vec!["-f".into(), tmp.to_string_lossy().into_owned()],
                "scrot" => vec![tmp.to_string_lossy().into_owned()],
                _ => vec![format!("-window"), "root".into(), tmp.to_string_lossy().into_owned()],
            };
            if Command::new(tool)
                .args(&args)
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false)
            {
                if let Ok(bytes) = std::fs::read(&tmp) {
                    let _ = std::fs::remove_file(&tmp);
                    let b64 = base64::Engine::encode(
                        &base64::engine::general_purpose::STANDARD,
                        &bytes,
                    );
                    return Ok((format!("data:image/png;base64,{b64}"), 0, 0));
                }
            }
        }
        Err("SCREENSHOT_UNAVAILABLE: 本机没有可用的截图工具（Linux 测试环境无显示器/截图工具）".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_compare() {
        assert_eq!(cmp_ver("0.5.0", "0.4.2"), 1);
        assert_eq!(cmp_ver("0.4.2", "0.5.0"), -1);
        assert_eq!(cmp_ver("0.5.0", "0.5.0"), 0);
        assert_eq!(cmp_ver("1.0", "0.9.9"), 1);
    }

    #[test]
    fn latest_yml_parse() {
        let yml = "version: 0.5.1\nfiles:\n  - url: toolkit-0.5.1.exe\n    sha512: abc\n    size: 12345678\n";
        let (v, files) = parse_latest_yml(yml).unwrap();
        assert_eq!(v, "0.5.1");
        assert_eq!(files[0]["size"], 12345678);
    }

    #[test]
    fn git_slug_validation() {
        assert!(git_slug_ok("zmfs9192/toolkit"));
        assert!(!git_slug_ok("a/b/c"));
        assert!(!git_slug_ok("a; rm -rf /"));
        assert!(!git_slug_ok("owner/repo.git/x"));
    }

    #[test]
    fn iso_time_shape() {
        let s = chrono_now_iso();
        assert_eq!(s.len(), 24);
        assert!(s.starts_with("2026-"));
    }
}
