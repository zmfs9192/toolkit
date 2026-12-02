// toolkit (Tauri) — 远程接管 control plane. Rust port of src/remote.js.
// Master switch DEFAULT OFF; per-AI tokens (only SHA-256 stored, shown
// once); per-session user approval; scopes; audit log; localhost-only
// HTTP server (default 127.0.0.1:18721, optional 0.0.0.0 for Tailscale).
// Windows input via PowerShell + user32; Linux via xdotool when present;
// no driver -> INPUT_DRIVER_UNAVAILABLE, never a fake success.
use crate::util::*;
use axum::{
    body::Bytes,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use tauri::Emitter;

pub const DEFAULT_PORT: u16 = 18721;
const MAX_BODY: usize = 1024 * 1024;
const MAX_AUDIT: usize = 500;
#[allow(dead_code)]
pub const SESSION_DURATIONS: [i64; 8] = [15, 30, 60, 120, 240, 480, 1440, 0];

pub fn hash_token(t: &str) -> String {
    let mut h = Sha256::new();
    h.update(t.as_bytes());
    hex_of(&h.finalize())
}

fn hex_of(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn gen_token() -> String {
    use rand::RngCore;
    let mut b = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut b);
    format!(
        "tk_{}",
        base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, b)
    )
}

fn uid(prefix: &str) -> String {
    format!(
        "{}_{:x}{}",
        prefix,
        now_ms(),
        (now_ms() % 9973)
    )
}

pub fn format_duration(mins: i64) -> String {
    if mins == 0 {
        return "直到手动断开".to_string();
    }
    if mins < 60 {
        return format!("{mins} 分钟");
    }
    let h = mins / 60;
    if mins % 60 == 0 {
        format!("{h} 小时")
    } else {
        format!("{} 小时", mins as f64 / 60.0)
    }
}

pub fn parse_duration(v: &Value, fallback: i64) -> i64 {
    if let Some(n) = v.as_i64() {
        if n == 0 {
            return 0;
        }
        if n > 0 {
            return n.clamp(5, 1440);
        }
    }
    if let Some(s) = v.as_str() {
        if s == "0" {
            return 0;
        }
        if let Ok(n) = s.parse::<i64>() {
            if n > 0 {
                return n.clamp(5, 1440);
            }
        }
    }
    fallback
}

fn tools() -> Value {
    json!([
        { "name": "screenshot", "desc": "截取当前屏幕（PNG，base64）", "scope": "any" },
        { "name": "mouse_move", "desc": "移动鼠标到 (x, y)", "scope": "control" },
        { "name": "mouse_click", "desc": "在 (x, y) 点击鼠标（button: left/right/middle）", "scope": "control" },
        { "name": "type_text", "desc": "输入一段文字", "scope": "control" },
        { "name": "key_press", "desc": "按一个键（Enter/Tab/Esc/F1-F12 等）", "scope": "control" },
        { "name": "shell_run", "desc": "在桌面范围内执行一条命令（整台电脑范围才可用）", "scope": "desktop" },
        { "name": "file_list", "desc": "列出一个目录", "scope": "any" },
        { "name": "file_read", "desc": "读取一个文本文件（最多 200KB）", "scope": "any" },
        { "name": "app_open", "desc": "打开一个已授权的应用（路径须在该 AI 的允许列表内）", "scope": "control" }
    ])
}

pub struct RemoteInner {
    pub dir: PathBuf,
    pub clients: Vec<Value>,
    pub audit: Vec<Value>,
    pub config: Value,
    pub sessions: HashMap<String, Value>,
    pub pending: HashMap<String, Value>,
    pub actual_port: u16,
    pub server_abort: Option<tokio::task::AbortHandle>,
    pub app: Option<tauri::AppHandle>,
}

pub type SharedRemote = Arc<tokio::sync::Mutex<RemoteInner>>;

fn load_json_file(p: &PathBuf) -> Option<Value> {
    std::fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
}

impl RemoteInner {
    pub fn new(dir: PathBuf) -> Self {
        let clients = load_json_file(&dir.join("remote-clients.json"))
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();
        let audit = load_json_file(&dir.join("remote-audit.json"))
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();
        let mut config = json!({ "enabled": false, "port": DEFAULT_PORT, "allowTailnet": false, "sessionMinutes": 30 });
        if let Some(c) = load_json_file(&dir.join("remote-config.json")) {
            if let Some(o) = c.as_object() {
                let mut m = config.as_object().unwrap().clone();
                for (k, v) in o {
                    m.insert(k.clone(), v.clone());
                }
                config = Value::Object(m);
            }
        }
        Self {
            dir,
            clients,
            audit,
            config,
            sessions: HashMap::new(),
            pending: HashMap::new(),
            actual_port: 0,
            server_abort: None,
            app: None,
        }
    }

    fn save_clients(&self) {
        let _ = std::fs::write(
            self.dir.join("remote-clients.json"),
            serde_json::to_string_pretty(&self.clients).unwrap_or_default(),
        );
    }
    fn save_config(&self) {
        let _ = std::fs::write(
            self.dir.join("remote-config.json"),
            serde_json::to_string_pretty(&self.config).unwrap_or_default(),
        );
    }
    fn save_audit(&self) {
        let _ = std::fs::write(
            self.dir.join("remote-audit.json"),
            serde_json::to_string_pretty(&self.audit).unwrap_or_default(),
        );
    }

    pub fn emit(&self, payload: Value) {
        if let Some(app) = &self.app {
            let _ = app.emit("toolkit:remote-event", payload);
        }
    }

    pub fn log_audit(&mut self, ai: &str, action: &str, detail: &str, ok: bool, error: Option<&str>) {
        let mut e = json!({ "t": chrono_now_iso(), "ai": ai, "action": action,
            "detail": detail.chars().take(200).collect::<String>(), "ok": ok });
        if let Some(err) = error {
            e["error"] = json!(err.chars().take(200).collect::<String>());
        }
        self.audit.insert(0, e.clone());
        self.audit.truncate(MAX_AUDIT);
        self.save_audit();
        self.emit(json!({ "type": "audit", "entry": e }));
    }

    fn public_client(c: &Value) -> Value {
        json!({ "id": c["id"], "name": c["name"], "scope": c["scope"],
            "readOnly": c.get("readOnly").and_then(|v| v.as_bool()).unwrap_or(false),
            "allowedApps": c.get("allowedApps").and_then(|v| v.as_str()).unwrap_or(""),
            "expiresAt": c.get("expiresAt").and_then(|v| v.as_i64()).unwrap_or(0),
            "createdAt": c["createdAt"],
            "lastUsedAt": c.get("lastUsedAt").and_then(|v| v.as_i64()).unwrap_or(0),
            "revoked": c.get("revoked").and_then(|v| v.as_bool()).unwrap_or(false) })
    }

    fn public_session(s: &Value) -> Value {
        let expires = s.get("expiresAt").and_then(|v| v.as_i64()).unwrap_or(0);
        let no_expiry = expires == 0;
        let remaining: i64 = if no_expiry {
            -1
        } else {
            (expires - now_ms() as i64).max(0)
        };
        let dur = s.get("durationMinutes").and_then(|v| v.as_i64()).unwrap_or(0);
        json!({ "id": s["id"], "clientId": s["clientId"], "name": s["name"], "scope": s["scope"],
            "readOnly": s.get("readOnly").and_then(|v| v.as_bool()).unwrap_or(false),
            "createdAt": s["createdAt"], "expiresAt": expires, "durationMinutes": dur,
            "noExpiry": no_expiry, "durationLabel": format_duration(dur),
            "remainingMs": remaining, "expiringSoon": !no_expiry && remaining > 0 && remaining <= 5 * 60000,
            "lastTool": s.get("lastTool").and_then(|v| v.as_str()).unwrap_or(""),
            "lastActionAt": s.get("lastActionAt").and_then(|v| v.as_i64()).unwrap_or(0) })
    }

    fn public_pending(p: &Value) -> Value {
        json!({ "id": p["id"], "clientId": p["clientId"], "name": p["name"],
            "tool": p.get("tool").and_then(|v| v.as_str()).unwrap_or(""),
            "detail": p.get("detail").and_then(|v| v.as_str()).unwrap_or(""),
            "requestedAt": p["requestedAt"] })
    }

    fn emit_sessions(&self) {
        self.emit(json!({ "type": "sessions",
            "sessions": self.sessions.values().map(Self::public_session).collect::<Vec<_>>(),
            "pending": self.pending.values().map(Self::public_pending).collect::<Vec<_>>() }));
    }

    pub fn kill_all_sessions(&mut self, reason: &str) -> usize {
        let n = self.sessions.len();
        self.sessions.clear();
        self.pending.clear();
        if n > 0 {
            self.log_audit("系统", "disconnect_all", reason, true, None);
        }
        self.emit_sessions();
        n
    }

    pub fn sweep_expired(&mut self) -> bool {
        let now = now_ms() as i64;
        let mut changed = false;
        let expired: Vec<String> = self
            .sessions
            .iter()
            .filter(|(_, s)| {
                let e = s.get("expiresAt").and_then(|v| v.as_i64()).unwrap_or(0);
                e != 0 && now >= e
            })
            .map(|(k, _)| k.clone())
            .collect();
        for id in expired {
            if let Some(s) = self.sessions.remove(&id) {
                changed = true;
                let name = s.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let dur = s.get("durationMinutes").and_then(|v| v.as_i64()).unwrap_or(0);
                self.log_audit(
                    &name,
                    "session_expired",
                    &format!("会话到期自动断开（原定时长 {}）", format_duration(dur)),
                    true,
                    None,
                );
            }
        }
        if changed {
            self.emit_sessions();
        }
        changed
    }

    pub fn status(&mut self) -> Value {
        self.sweep_expired();
        json!({ "enabled": self.config.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false),
            "port": self.actual_port,
            "configuredPort": self.config.get("port").and_then(|v| v.as_u64()).unwrap_or(DEFAULT_PORT as u64),
            "allowTailnet": self.config.get("allowTailnet").and_then(|v| v.as_bool()).unwrap_or(false),
            "sessionMinutes": self.config.get("sessionMinutes").and_then(|v| v.as_i64()).unwrap_or(30),
            "listening": self.server_abort.is_some(),
            "clients": self.clients.iter().map(Self::public_client).collect::<Vec<_>>(),
            "sessions": self.sessions.values().map(Self::public_session).collect::<Vec<_>>(),
            "pending": self.pending.values().map(Self::public_pending).collect::<Vec<_>>(),
            "audit": self.audit.iter().take(100).cloned().collect::<Vec<_>>(),
            "tools": tools() })
    }

    pub async fn start(&mut self) -> Value {
        if self.server_abort.is_some() {
            return json!({ "ok": true, "port": self.actual_port });
        }
        let host = if self
            .config
            .get("allowTailnet")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
        {
            "0.0.0.0"
        } else {
            "127.0.0.1"
        };
        let base_port = self
            .config
            .get("port")
            .and_then(|v| v.as_u64())
            .unwrap_or(DEFAULT_PORT as u64) as u16;
        for i in 0..6u16 {
            let port = base_port.saturating_add(i);
            match tokio::net::TcpListener::bind((host, port)).await {
                Ok(listener) => {
                    let actual = listener.local_addr().map(|a| a.port()).unwrap_or(port);
                    let router = build_router(shared_remote());
                    let handle = tokio::spawn(async move {
                        let _ = axum::serve(listener, router).await;
                    });
                    let abort = handle.abort_handle();
                    // Detach: keep the JoinHandle alive by forgetting it;
                    // abort handle is enough to stop the server.
                    std::mem::forget(handle);
                    self.server_abort = Some(abort);
                    self.actual_port = actual;
                    self.log_audit(
                        "系统",
                        "server_started",
                        &format!(
                            "接管服务已启动：{host}:{actual}{}",
                            if host == "0.0.0.0" { "（含 Tailscale 内网）" } else { "（仅本机）" }
                        ),
                        true,
                        None,
                    );
                    self.emit(json!({ "type": "status", "enabled": true, "port": actual, "listening": true }));
                    return json!({ "ok": true, "port": actual });
                }
                Err(e) => {
                    if e.kind() != std::io::ErrorKind::AddrInUse {
                        return json!({ "ok": false, "error": e.to_string() });
                    }
                }
            }
        }
        json!({ "ok": false, "error": format!("端口被占用：{base_port} 起 6 个端口均不可用") })
    }

    pub fn stop(&mut self, reason: &str) -> Value {
        let n = self.kill_all_sessions(reason);
        if let Some(a) = self.server_abort.take() {
            a.abort();
        }
        self.actual_port = 0;
        self.log_audit("系统", "server_stopped", reason, true, None);
        self.emit(json!({ "type": "status", "enabled": false, "port": 0, "listening": false }));
        json!({ "ok": true, "sessionsKilled": n })
    }

    pub async fn set_config(&mut self, next: Value) -> Value {
        let was_on = self
            .config
            .get("enabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        self.config = json!({
            "enabled": next.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false),
            "port": next.get("port").and_then(|v| v.as_u64()).unwrap_or(DEFAULT_PORT as u64).clamp(1024, 65535),
            "allowTailnet": next.get("allowTailnet").and_then(|v| v.as_bool()).unwrap_or(false),
            "sessionMinutes": parse_duration(next.get("sessionMinutes").unwrap_or(&Value::Null), 30),
        });
        self.save_config();
        let enabled = self.config["enabled"].as_bool().unwrap_or(false);
        if enabled {
            if !was_on || self.server_abort.is_none() {
                return self.start().await;
            }
            let _ = self.stop("配置变更，重启接管服务");
            return self.start().await;
        }
        if was_on || self.server_abort.is_some() {
            return self.stop("总开关已关闭，全部会话已断开");
        }
        json!({ "ok": true, "port": 0 })
    }
}

static REMOTE: std::sync::OnceLock<SharedRemote> = std::sync::OnceLock::new();

/// Process-wide shared remote state (same instance for Tauri commands and
/// the axum HTTP server).
pub fn shared_remote() -> SharedRemote {
    REMOTE
        .get_or_init(|| Arc::new(tokio::sync::Mutex::new(RemoteInner::new(user_data_dir()))))
        .clone()
}

fn build_router(state: SharedRemote) -> Router {
    Router::new()
        .route("/", get(root_status))
        .route("/v1/status", get(root_status))
        .route("/v1/tools", get(list_tools))
        .route("/v1/tools/call", post(tools_call))
        .route("/v1/screenshot", get(screenshot_route))
        .route("/v1/input/mouse", post(input_mouse))
        .route("/v1/input/type", post(input_type))
        .route("/v1/input/key", post(input_key))
        .route("/v1/shell", post(shell_route))
        .route("/v1/files", get(files_list))
        .route("/v1/files/read", get(files_read))
        .route("/v1/apps/open", post(apps_open))
        .route("/v1/audit", get(audit_route))
        .with_state(state)
}

async fn root_status(State(st): State<SharedRemote>) -> Json<Value> {
    let g = st.lock().await;
    let enabled = g.config.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
    Json(json!({ "ok": true, "service": "toolkit-remote", "version": VERSION,
        "enabled": enabled, "listening": g.server_abort.is_some(),
        "tools": tools().as_array().unwrap().iter().map(|t| t["name"].clone()).collect::<Vec<_>>() }))
}

fn auth_client(g: &RemoteInner, headers: &HeaderMap) -> Result<Value, (StatusCode, Value)> {
    let h = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let token = match h.strip_prefix("Bearer ") {
        Some(t) => t.trim(),
        None => {
            return Err((
                StatusCode::UNAUTHORIZED,
                json!({ "ok": false, "error": "UNAUTHORIZED: 缺少 Bearer 令牌" }),
            ))
        }
    };
    let hash = hash_token(token);
    let c = g.clients.iter().find(|x| {
        x.get("tokenHash").and_then(|v| v.as_str()) == Some(hash.as_str())
    });
    match c {
        None => Err((
            StatusCode::UNAUTHORIZED,
            json!({ "ok": false, "error": "UNAUTHORIZED: 令牌无效" }),
        )),
        Some(c) if c.get("revoked").and_then(|v| v.as_bool()).unwrap_or(false) => Err((
            StatusCode::UNAUTHORIZED,
            json!({ "ok": false, "error": "UNAUTHORIZED: 该 AI 已被撤销" }),
        )),
        Some(c) => {
            let exp = c.get("expiresAt").and_then(|v| v.as_i64()).unwrap_or(0);
            if exp != 0 && now_ms() as i64 > exp {
                return Err((
                    StatusCode::UNAUTHORIZED,
                    json!({ "ok": false, "error": "UNAUTHORIZED: 该 AI 的授权已过期" }),
                ));
            }
            Ok(c.clone())
        }
    }
}

fn active_session(g: &mut RemoteInner, client_id: &str) -> Option<Value> {
    g.sweep_expired();
    g.sessions
        .values()
        .find(|s| {
            s.get("clientId").and_then(|v| v.as_str()) == Some(client_id)
                && {
                    let e = s.get("expiresAt").and_then(|v| v.as_i64()).unwrap_or(0);
                    e == 0 || now_ms() as i64 <= e
                }
        })
        .cloned()
}

fn request_approval(g: &mut RemoteInner, client: &Value, tool: &str, detail: &str) -> Value {
    let cid = client.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let now = now_ms() as i64;
    for p in g.pending.values() {
        if p.get("clientId").and_then(|v| v.as_str()) == Some(cid.as_str())
            && now - p.get("requestedAt").and_then(|v| v.as_i64()).unwrap_or(0) < 60000
        {
            return p.clone();
        }
    }
    let p = json!({ "id": uid("pend"), "clientId": cid,
        "name": client.get("name").and_then(|v| v.as_str()).unwrap_or(""),
        "tool": tool, "detail": detail, "requestedAt": now });
    g.pending.insert(p["id"].as_str().unwrap().to_string(), p.clone());
    let name = client.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
    g.log_audit(&name, "approval_requested", &format!("请求接管会话（{tool}）"), true, None);
    let pend: Vec<Value> = g.pending.values().map(RemoteInner::public_pending).collect();
    g.emit(json!({ "type": "pending", "pending": pend }));
    p
}

/// Shared gate: auth + session (or NEED_APPROVAL). Returns (client, session).
async fn gate(
    st: &SharedRemote,
    headers: &HeaderMap,
    tool: &str,
    detail: &str,
) -> Result<(Value, Value), (StatusCode, Value)> {
    let mut g = st.lock().await;
    let client = match auth_client(&g, headers) {
        Ok(c) => c,
        Err(e) => {
            g.log_audit("未知", "auth_failed", tool, false, Some(e.1["error"].as_str().unwrap_or("")));
            return Err(e);
        }
    };
    match active_session(&mut g, client["id"].as_str().unwrap_or("")) {
        Some(s) => Ok((client, s)),
        None => {
            let pend = request_approval(&mut g, &client, tool, detail);
            Err((
                StatusCode::FORBIDDEN,
                json!({ "ok": false, "error": "NEED_APPROVAL: 需要用户在控制器里批准本次接管会话",
                        "pendingId": pend["id"] }),
            ))
        }
    }
}

async fn list_tools(State(st): State<SharedRemote>, headers: HeaderMap) -> impl IntoResponse {
    let g = st.lock().await;
    match auth_client(&g, &headers) {
        Ok(_) => (StatusCode::OK, Json(json!({ "ok": true, "tools": tools() }))).into_response(),
        Err((c, v)) => (c, Json(v)).into_response(),
    }
}

async fn run_tool_with_session(
    st: &SharedRemote,
    client: &Value,
    session: &Value,
    tool: &str,
    args: Value,
) -> Value {
    let mut g = st.lock().await;
    let sid = session.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let mut session = session.clone();
    let r = run_tool(&mut g, client, &mut session, tool, &args).await;
    // persist lastTool / lastActionAt
    if let Some(s) = g.sessions.get_mut(&sid) {
        *s = session;
    }
    let name = client.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let detail = serde_json::to_string(&args).unwrap_or_default();
    let detail = detail.chars().take(120).collect::<String>();
    let ok = r.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    let err = r.get("error").and_then(|v| v.as_str()).map(|s| s.to_string());
    g.log_audit(&name, tool, &detail, ok, err.as_deref());
    g.emit_sessions();
    r
}

async fn tools_call(
    State(st): State<SharedRemote>,
    headers: HeaderMap,
    body: Bytes,
) -> impl IntoResponse {
    if body.len() > MAX_BODY {
        return (StatusCode::PAYLOAD_TOO_LARGE, Json(json!({ "ok": false, "error": "请求体过大" }))).into_response();
    }
    let v: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    if v.is_null() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "请求体不是有效 JSON" }))).into_response();
    }
    let tool = v.get("tool").and_then(|t| t.as_str()).unwrap_or("").to_string();
    let args = v.get("arguments").or_else(|| v.get("args")).cloned().unwrap_or(json!({}));
    if !tools().as_array().unwrap().iter().any(|t| t["name"] == tool) {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": format!("未知工具：{tool}") }))).into_response();
    }
    let detail = serde_json::to_string(&args).unwrap_or_default();
    let (client, session) = match gate(&st, &headers, &tool, &detail).await {
        Ok(x) => x,
        Err((c, v)) => return (c, Json(v)).into_response(),
    };
    let r = run_tool_with_session(&st, &client, &session, &tool, args).await;
    let code = if r.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        StatusCode::OK
    } else {
        StatusCode::from_u16(r.get("status").and_then(|v| v.as_u64()).unwrap_or(400) as u16)
            .unwrap_or(StatusCode::BAD_REQUEST)
    };
    (code, Json(r)).into_response()
}

async fn screenshot_route(State(st): State<SharedRemote>, headers: HeaderMap) -> impl IntoResponse {
    let (client, session) = match gate(&st, &headers, "screenshot", "").await {
        Ok(x) => x,
        Err((c, v)) => return (c, Json(v)).into_response(),
    };
    let r = run_tool_with_session(&st, &client, &session, "screenshot", json!({})).await;
    (StatusCode::OK, Json(r)).into_response()
}

async fn input_mouse(
    State(st): State<SharedRemote>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let tool = if body.get("button").is_some() || body.get("click").is_some() {
        "mouse_click"
    } else {
        "mouse_move"
    };
    let (client, session) = match gate(&st, &headers, tool, "").await {
        Ok(x) => x,
        Err((c, v)) => return (c, Json(v)).into_response(),
    };
    let r = run_tool_with_session(&st, &client, &session, tool, body).await;
    (StatusCode::OK, Json(r)).into_response()
}

async fn input_type(
    State(st): State<SharedRemote>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let (client, session) = match gate(&st, &headers, "type_text", "").await {
        Ok(x) => x,
        Err((c, v)) => return (c, Json(v)).into_response(),
    };
    let r = run_tool_with_session(&st, &client, &session, "type_text", body).await;
    (StatusCode::OK, Json(r)).into_response()
}

async fn input_key(
    State(st): State<SharedRemote>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let (client, session) = match gate(&st, &headers, "key_press", "").await {
        Ok(x) => x,
        Err((c, v)) => return (c, Json(v)).into_response(),
    };
    let r = run_tool_with_session(&st, &client, &session, "key_press", body).await;
    (StatusCode::OK, Json(r)).into_response()
}

async fn shell_route(
    State(st): State<SharedRemote>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let (client, session) = match gate(&st, &headers, "shell_run", "").await {
        Ok(x) => x,
        Err((c, v)) => return (c, Json(v)).into_response(),
    };
    let r = run_tool_with_session(&st, &client, &session, "shell_run", body).await;
    (StatusCode::OK, Json(r)).into_response()
}

async fn files_list(
    State(st): State<SharedRemote>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> impl IntoResponse {
    let path = q.get("path").cloned().unwrap_or_default();
    let (client, session) = match gate(&st, &headers, "file_list", &path).await {
        Ok(x) => x,
        Err((c, v)) => return (c, Json(v)).into_response(),
    };
    let r = run_tool_with_session(&st, &client, &session, "file_list", json!({ "path": path })).await;
    (StatusCode::OK, Json(r)).into_response()
}

async fn files_read(
    State(st): State<SharedRemote>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> impl IntoResponse {
    let path = q.get("path").cloned().unwrap_or_default();
    let (client, session) = match gate(&st, &headers, "file_read", &path).await {
        Ok(x) => x,
        Err((c, v)) => return (c, Json(v)).into_response(),
    };
    let r = run_tool_with_session(&st, &client, &session, "file_read", json!({ "path": path })).await;
    (StatusCode::OK, Json(r)).into_response()
}

async fn apps_open(
    State(st): State<SharedRemote>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let (client, session) = match gate(&st, &headers, "app_open", "").await {
        Ok(x) => x,
        Err((c, v)) => return (c, Json(v)).into_response(),
    };
    let r = run_tool_with_session(&st, &client, &session, "app_open", body).await;
    (StatusCode::OK, Json(r)).into_response()
}

async fn audit_route(State(st): State<SharedRemote>, headers: HeaderMap) -> impl IntoResponse {
    let (client, _session) = match gate(&st, &headers, "audit", "查看审计日志").await {
        Ok(x) => x,
        Err((c, v)) => return (c, Json(v)).into_response(),
    };
    let _ = client;
    let g = st.lock().await;
    (StatusCode::OK, Json(json!({ "ok": true, "audit": g.audit.iter().take(100).cloned().collect::<Vec<_>>() }))).into_response()
}

// ---------- input drivers ----------
fn ps_escape(s: &str) -> String {
    s.replace('\'', "''")
}

fn run_ps(script: &str) -> Value {
    if !cfg!(windows) {
        return json!({ "ok": false, "error": "INPUT_DRIVER_UNAVAILABLE: 非 Windows 平台无 PowerShell 驱动", "driver": "powershell-user32" });
    }
    let out = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .output();
    match out {
        Ok(o) if o.status.success() => json!({ "ok": true, "driver": "powershell-user32",
            "output": String::from_utf8_lossy(&o.stdout).chars().take(500).collect::<String>() }),
        Ok(o) => json!({ "ok": false, "error": String::from_utf8_lossy(&o.stderr).chars().take(300).collect::<String>(), "driver": "powershell-user32" }),
        Err(e) => json!({ "ok": false, "error": e.to_string(), "driver": "powershell-user32" }),
    }
}

fn run_xdotool(args: &[&str]) -> Value {
    let out = Command::new("xdotool").args(args).output();
    match out {
        Ok(o) if o.status.success() => json!({ "ok": true, "driver": "xdotool",
            "output": String::from_utf8_lossy(&o.stdout).chars().take(500).collect::<String>() }),
        Ok(o) => {
            let msg = String::from_utf8_lossy(&o.stderr).to_string();
            json!({ "ok": false, "error": msg, "driver": "xdotool" })
        }
        Err(e) => {
            let msg = e.to_string();
            let unavailable = msg.contains("No such file") || msg.contains("not found");
            json!({ "ok": false,
                "error": if unavailable { "INPUT_DRIVER_UNAVAILABLE: 本机没有 xdotool，无法模拟键鼠（Linux 测试环境）".to_string() } else { msg },
                "driver": "xdotool" })
        }
    }
}

fn do_input(action: &str, a: &Value) -> Value {
    let x = a.get("x").and_then(|v| v.as_i64()).unwrap_or(0).max(0);
    let y = a.get("y").and_then(|v| v.as_i64()).unwrap_or(0).max(0);
    if cfg!(windows) {
        let user32 = "Add-Type -TypeDefinition @\"\nusing System; using System.Runtime.InteropServices;\npublic static class U { [DllImport(\"user32.dll\")] public static extern bool SetCursorPos(int X,int Y); [DllImport(\"user32.dll\")] public static extern void mouse_event(uint f,uint dx,uint dy,uint d,uint e); }\n\"@\n";
        match action {
            "mouse_move" => run_ps(&format!("{user32}[U]::SetCursorPos({x},{y})")),
            "mouse_click" => {
                let btn = a.get("button").and_then(|v| v.as_str()).unwrap_or("left").to_lowercase();
                let (down, up) = match btn.as_str() {
                    "right" => ("0x0008", "0x0010"),
                    "middle" => ("0x0020", "0x0040"),
                    _ => ("0x0002", "0x0004"),
                };
                run_ps(&format!("{user32}[U]::SetCursorPos({x},{y}); [U]::mouse_event({down},0,0,0,0); Start-Sleep -Milliseconds 60; [U]::mouse_event({up},0,0,0,0)"))
            }
            "type_text" => {
                let text = a.get("text").and_then(|v| v.as_str()).unwrap_or("");
                let esc: String = text
                    .chars()
                    .map(|c| match c {
                        '+' | '^' | '%' | '~' | '(' | ')' | '{' | '}' => format!("{{{c}}}"),
                        _ => c.to_string(),
                    })
                    .collect();
                run_ps(&format!(
                    "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('{}')",
                    ps_escape(&esc)
                ))
            }
            "key_press" => {
                let key = a.get("key").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
                let map = [
                    ("enter", "{ENTER}"), ("tab", "{TAB}"), ("esc", "{ESC}"), ("escape", "{ESC}"),
                    ("space", " "), ("backspace", "{BACKSPACE}"), ("delete", "{DEL}"),
                    ("up", "{UP}"), ("down", "{DOWN}"), ("left", "{LEFT}"), ("right", "{RIGHT}"),
                    ("home", "{HOME}"), ("end", "{END}"), ("pageup", "{PGUP}"), ("pagedown", "{PGDN}"),
                ];
                let k = map
                    .iter()
                    .find(|(n, _)| *n == key)
                    .map(|(_, v)| v.to_string())
                    .or_else(|| {
                        if key.len() > 1 && key.starts_with('f') && key[1..].chars().all(|c| c.is_ascii_digit()) {
                            Some(format!("{{{}}}", key.to_uppercase()))
                        } else if key.len() == 1 {
                            Some(key.clone())
                        } else {
                            None
                        }
                    });
                match k {
                    Some(k) => run_ps(&format!(
                        "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('{}')",
                        ps_escape(&k)
                    )),
                    None => json!({ "ok": false, "error": format!("不支持的按键：{}", a.get("key").and_then(|v| v.as_str()).unwrap_or("")), "driver": "powershell-user32" }),
                }
            }
            _ => json!({ "ok": false, "error": format!("未知输入动作：{action}"), "driver": "powershell-user32" }),
        }
    } else {
        match action {
            "mouse_move" => run_xdotool(&["mousemove", &x.to_string(), &y.to_string()]),
            "mouse_click" => {
                let btn = match a.get("button").and_then(|v| v.as_str()).unwrap_or("left") {
                    "right" => "3",
                    "middle" => "2",
                    _ => "1",
                };
                run_xdotool(&["mousemove", &x.to_string(), &y.to_string(), "click", btn])
            }
            "type_text" => run_xdotool(&["type", "--", a.get("text").and_then(|v| v.as_str()).unwrap_or("")]),
            "key_press" => run_xdotool(&["key", a.get("key").and_then(|v| v.as_str()).unwrap_or("")]),
            _ => json!({ "ok": false, "error": format!("未知输入动作：{action}"), "driver": "xdotool" }),
        }
    }
}

/// File fence: toolkit scope -> app data dir only; desktop scope -> home +
/// app data + temp only, never C:\Windows.
fn fence_path(client: &Value, p: &str, user_data: &PathBuf) -> Result<PathBuf, String> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let resolved = if std::path::Path::new(p).is_absolute() {
        PathBuf::from(p)
    } else {
        home.join(p)
    };
    let scope = client.get("scope").and_then(|v| v.as_str()).unwrap_or("toolkit");
    let norm = |d: PathBuf| {
        // lexical normalization (no symlink resolution, like the JS version)
        let mut out = PathBuf::new();
        for c in d.components() {
            use std::path::Component::*;
            match c {
                CurDir => {}
                ParentDir => {
                    out.pop();
                }
                _ => out.push(c.as_os_str()),
            }
        }
        out
    };
    let resolved = norm(resolved);
    let under = |root: &PathBuf| {
        let r = norm(root.clone());
        resolved == r || resolved.starts_with(&r)
    };
    if scope == "toolkit" {
        if under(user_data) {
            return Ok(resolved);
        }
        return Err(format!(
            "仅工作台范围：只能访问应用数据目录（{}）",
            user_data.display()
        ));
    }
    let roots = [home, user_data.clone(), std::env::temp_dir()];
    if !roots.iter().any(under) {
        return Err("超出允许范围：只能访问用户主目录、应用数据目录与临时目录".to_string());
    }
    if cfg!(windows) && resolved.to_string_lossy().to_lowercase().starts_with("c:\\windows") {
        return Err("禁止访问系统目录".to_string());
    }
    Ok(resolved)
}

fn open_path_os(target: &str) -> Result<(), String> {
    let r = if cfg!(windows) {
        Command::new("cmd").args(["/c", "start", "", target]).output()
    } else if cfg!(target_os = "macos") {
        Command::new("open").arg(target).output()
    } else {
        Command::new("xdg-open").arg(target).output()
    };
    match r {
        Ok(o) if o.status.success() => Ok(()),
        Ok(o) => Err(String::from_utf8_lossy(&o.stderr).chars().take(200).collect()),
        Err(e) => Err(e.to_string()),
    }
}

async fn run_tool(g: &mut RemoteInner, client: &Value, session: &mut Value, tool: &str, a: &Value) -> Value {
    let read_only = client.get("readOnly").and_then(|v| v.as_bool()).unwrap_or(false);
    let scope = client.get("scope").and_then(|v| v.as_str()).unwrap_or("toolkit");
    let read_only_tools = ["screenshot", "file_list", "file_read"];
    if read_only && !read_only_tools.contains(&tool) {
        return json!({ "ok": false, "status": 403, "error": format!("SCOPE_DENIED: 该 AI 为只读，不可执行 {tool}") });
    }
    if tool == "shell_run" && scope != "desktop" {
        return json!({ "ok": false, "status": 403, "error": "SCOPE_DENIED: 执行命令需要“整台电脑”范围" });
    }
    if tool == "app_open" && scope == "toolkit" {
        return json!({ "ok": false, "status": 403, "error": "SCOPE_DENIED: 打开应用需要“整台电脑”范围（仅工作台范围不可打开外部应用）" });
    }
    session["lastTool"] = json!(tool);
    session["lastActionAt"] = json!(now_ms());
    let cid = client.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if let Some(c) = g.clients.iter_mut().find(|c| c.get("id").and_then(|v| v.as_str()) == Some(cid.as_str())) {
        c["lastUsedAt"] = json!(now_ms());
    }
    g.save_clients();
    match tool {
        "screenshot" => match take_screenshot() {
            Ok((image, w, h)) => json!({ "ok": true, "image": image, "width": w, "height": h }),
            Err(e) => json!({ "ok": false, "error": e }),
        },
        "mouse_move" | "mouse_click" | "type_text" | "key_press" => {
            if scope == "toolkit" && cfg!(windows) {
                // Best-effort fence: only drive input when the toolkit
                // window is in front.
                let fg = Command::new("powershell.exe")
                    .args(["-NoProfile", "-Command", "Add-Type -TypeDefinition @\"\nusing System; using System.Runtime.InteropServices; using System.Text;\npublic static class F { [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); [DllImport(\"user32.dll\")] public static extern int GetWindowText(IntPtr h, StringBuilder t, int n); }\n\"@\n$t = New-Object System.Text.StringBuilder 256; [void][F]::GetWindowText([F]::GetForegroundWindow(), $t, 256); $t.ToString()"])
                    .output()
                    .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                    .unwrap_or_default();
                if !fg.is_empty() && !fg.to_lowercase().contains("toolkit") {
                    return json!({ "ok": false, "status": 403,
                        "error": format!("SCOPE_DENIED: 仅工作台范围，但当前前台窗口不是 toolkit（{}）", fg.chars().take(60).collect::<String>()) });
                }
            }
            do_input(tool, a)
        }
        "shell_run" => {
            let cmd = a.get("command").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            if cmd.is_empty() {
                return json!({ "ok": false, "error": "命令为空" });
            }
            let lower = cmd.to_lowercase();
            let first = lower.split_whitespace().next().unwrap_or("");
            if ["format", "diskpart", "bcdedit", "shutdown"].contains(&first)
                || lower.contains("rm -rf /")
                || (lower.starts_with("del") && lower.contains("/s") && lower.contains("/q"))
            {
                return json!({ "ok": false, "status": 403, "error": "BLOCKED: 危险命令被拒绝" });
            }
            let timeout = a.get("timeoutMs").and_then(|v| v.as_u64()).unwrap_or(15000).min(30000);
            let out = tokio::task::spawn_blocking(move || {
                if cfg!(windows) {
                    run_with_timeout("powershell.exe", &["-NoProfile", "-NonInteractive", "-Command", &cmd], timeout)
                } else {
                    run_with_timeout("/bin/sh", &["-c", &cmd], timeout)
                }
            })
            .await;
            match out {
                Ok((Some(0), stdout, stderr)) => {
                    let text = format!("{stdout}{stderr}");
                    json!({ "ok": true, "output": if text.trim().is_empty() { "（无输出）".to_string() } else { text.chars().take(4000).collect() } })
                }
                Ok((Some(code), stdout, stderr)) => {
                    let text = format!("{stdout}{stderr}");
                    json!({ "ok": false, "error": format!("命令退出码 {code}"), "output": text.chars().take(4000).collect::<String>() })
                }
                Ok((None, _, err)) => json!({ "ok": false, "error": err }),
                Err(e) => json!({ "ok": false, "error": e.to_string() }),
            }
        }
        "file_list" => {
            let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
            let p = a.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let p = if p.is_empty() { home.to_string_lossy().into_owned() } else { p.to_string() };
            match fence_path(client, &p, &g.dir.clone()) {
                Err(e) => json!({ "ok": false, "status": 403, "error": e }),
                Ok(resolved) => match std::fs::read_dir(&resolved) {
                    Ok(rd) => {
                        let mut entries = Vec::new();
                        for e in rd.flatten().take(200) {
                            let ft = e.file_type().ok();
                            let size = if ft.map(|t| t.is_file()).unwrap_or(false) {
                                e.metadata().map(|m| m.len()).unwrap_or(0)
                            } else {
                                0
                            };
                            entries.push(json!({ "name": e.file_name().to_string_lossy(),
                                "dir": ft.map(|t| t.is_dir()).unwrap_or(false), "size": size }));
                        }
                        json!({ "ok": true, "path": resolved.to_string_lossy(), "entries": entries })
                    }
                    Err(e) => json!({ "ok": false, "error": format!("读取目录失败：{e}") }),
                },
            }
        }
        "file_read" => {
            let p = a.get("path").and_then(|v| v.as_str()).unwrap_or("");
            match fence_path(client, p, &g.dir.clone()) {
                Err(e) => json!({ "ok": false, "status": 403, "error": e }),
                Ok(resolved) => match std::fs::metadata(&resolved) {
                    Ok(m) if !m.is_file() => json!({ "ok": false, "error": format!("不是文件：{}", resolved.display()) }),
                    Ok(m) if m.len() > 200 * 1024 => json!({ "ok": false, "error": "文件过大（>200KB），拒绝读取" }),
                    Ok(m) => match std::fs::read_to_string(&resolved) {
                        Ok(text) => json!({ "ok": true, "path": resolved.to_string_lossy(), "size": m.len(), "text": text.chars().take(200000).collect::<String>() }),
                        Err(e) => json!({ "ok": false, "error": format!("读取文件失败：{e}") }),
                    },
                    Err(e) => json!({ "ok": false, "error": format!("读取文件失败：{e}") }),
                },
            }
        }
        "app_open" => {
            let target = a.get("app").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            if target.is_empty() {
                return json!({ "ok": false, "error": "应用为空" });
            }
            let allowed: Vec<String> = client
                .get("allowedApps")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .split([',', '\n'])
                .map(|s| s.trim().to_lowercase())
                .filter(|s| !s.is_empty())
                .collect();
            if !allowed.is_empty()
                && !allowed.iter().any(|x| target.to_lowercase().contains(x.as_str()) || x.contains(&target.to_lowercase()))
            {
                return json!({ "ok": false, "status": 403, "error": "SCOPE_DENIED: 该应用不在该 AI 的允许列表内" });
            }
            match open_path_os(&target) {
                Ok(()) => json!({ "ok": true }),
                Err(e) => json!({ "ok": false, "error": format!("打开失败：{e}") }),
            }
        }
        _ => json!({ "ok": false, "error": format!("未知工具：{tool}") }),
    }
}

// ---------- Tauri-facing operations (called from commands) ----------

pub async fn create_client(st: &SharedRemote, args: Value) -> Value {
    let mut g = st.lock().await;
    let token = gen_token();
    let days = args.get("expiresAt").and_then(|v| v.as_i64()).unwrap_or(0);
    let _ = days;
    let c = json!({
        "id": uid("ai"),
        "name": args.get("name").and_then(|v| v.as_str()).unwrap_or("未命名 AI").chars().take(40).collect::<String>(),
        "scope": if args.get("scope").and_then(|v| v.as_str()) == Some("desktop") { "desktop" } else { "toolkit" },
        "readOnly": args.get("readOnly").and_then(|v| v.as_bool()).unwrap_or(false),
        "allowedApps": args.get("allowedApps").and_then(|v| v.as_str()).unwrap_or("").chars().take(500).collect::<String>(),
        "expiresAt": args.get("expiresAt").and_then(|v| v.as_i64()).unwrap_or(0),
        "createdAt": now_ms(), "lastUsedAt": 0, "revoked": false,
        "tokenHash": hash_token(&token),
    });
    g.clients.push(c.clone());
    g.save_clients();
    let scope_label = if c["scope"] == "desktop" { "整台电脑" } else { "仅工作台" };
    let ro = if c["readOnly"].as_bool().unwrap_or(false) { " · 只读" } else { "" };
    let name = c["name"].as_str().unwrap_or("").to_string();
    g.log_audit("系统", "client_created", &format!("新增 AI 接入：{name}（{scope_label}{ro}）"), true, None);
    json!({ "client": RemoteInner::public_client(&c), "token": token })
}

pub async fn revoke_client(st: &SharedRemote, id: &str) -> Value {
    let mut g = st.lock().await;
    let Some(c) = g.clients.iter_mut().find(|x| x.get("id").and_then(|v| v.as_str()) == Some(id)) else {
        return json!({ "ok": false, "error": "找不到该 AI" });
    };
    c["revoked"] = json!(true);
    let name = c["name"].as_str().unwrap_or("").to_string();
    g.save_clients();
    g.sessions.retain(|_, s| s.get("clientId").and_then(|v| v.as_str()) != Some(id));
    g.pending.retain(|_, p| p.get("clientId").and_then(|v| v.as_str()) != Some(id));
    g.log_audit("系统", "client_revoked", &format!("已撤销 AI 接入：{name}"), true, None);
    g.emit_sessions();
    json!({ "ok": true })
}

pub async fn approve_session(st: &SharedRemote, pending_id: &str, minutes: Value) -> Value {
    let mut g = st.lock().await;
    let Some(p) = g.pending.remove(pending_id) else {
        return json!({ "ok": false, "error": "找不到待批准的会话请求（可能已过期或被拒绝）" });
    };
    let cid = p.get("clientId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let c = g.clients.iter().find(|x| x.get("id").and_then(|v| v.as_str()) == Some(cid.as_str())).cloned();
    let Some(c) = c else {
        return json!({ "ok": false, "error": "该 AI 已被撤销" });
    };
    if c.get("revoked").and_then(|v| v.as_bool()).unwrap_or(false) {
        return json!({ "ok": false, "error": "该 AI 已被撤销" });
    }
    let default_mins = g.config.get("sessionMinutes").and_then(|v| v.as_i64()).unwrap_or(30);
    let mins = if minutes.is_null() { default_mins } else { parse_duration(&minutes, default_mins) };
    let s = json!({
        "id": uid("sess"), "clientId": c["id"], "name": c["name"], "scope": c["scope"],
        "readOnly": c.get("readOnly").and_then(|v| v.as_bool()).unwrap_or(false),
        "createdAt": now_ms(),
        "expiresAt": if mins == 0 { 0 } else { now_ms() as i64 + mins * 60000 },
        "durationMinutes": mins, "lastTool": "", "lastActionAt": now_ms(),
    });
    let sid = s["id"].as_str().unwrap().to_string();
    g.sessions.insert(sid, s.clone());
    let name = c["name"].as_str().unwrap_or("").to_string();
    let extra = if mins == 0 { "（无自动到期，需手动断开）" } else { "" };
    g.log_audit(&name, "session_approved", &format!("用户批准接管会话，时长 {}{}", format_duration(mins), extra), true, None);
    g.emit_sessions();
    json!({ "ok": true, "session": RemoteInner::public_session(&s) })
}

pub async fn reject_session(st: &SharedRemote, pending_id: &str) -> Value {
    let mut g = st.lock().await;
    let Some(p) = g.pending.remove(pending_id) else {
        return json!({ "ok": false, "error": "找不到待批准的会话请求" });
    };
    let name = p.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
    g.log_audit(&name, "session_rejected", "用户拒绝接管会话请求", true, None);
    g.emit_sessions();
    json!({ "ok": true })
}

pub async fn disconnect_session(st: &SharedRemote, id: &str) -> Value {
    let mut g = st.lock().await;
    let Some(s) = g.sessions.remove(id) else {
        return json!({ "ok": false, "error": "找不到该会话" });
    };
    let name = s.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let dur = s.get("durationMinutes").and_then(|v| v.as_i64()).unwrap_or(0);
    g.log_audit(&name, "session_disconnected", &format!("用户断开接管会话，原定时长 {}", format_duration(dur)), true, None);
    g.emit_sessions();
    json!({ "ok": true })
}

pub async fn extend_session(st: &SharedRemote, id: &str, minutes: Value) -> Value {
    let mut g = st.lock().await;
    let mins = parse_duration(&minutes, 0);
    // Mutate inside a scope so the borrow ends before the audit log call.
    let (pub_s, log_msg) = {
        let Some(s) = g.sessions.get_mut(id) else {
            return json!({ "ok": false, "error": "找不到该会话" });
        };
        let name = s.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if mins == 0 {
            if s.get("expiresAt").and_then(|v| v.as_i64()).unwrap_or(0) == 0 {
                let pub_s = RemoteInner::public_session(s);
                return json!({ "ok": true, "session": pub_s, "note": "该会话本来就直到手动断开" });
            }
            s["expiresAt"] = json!(0);
            s["durationMinutes"] = json!(0);
            (RemoteInner::public_session(s), (name, "用户将会话改为直到手动断开（无自动到期）".to_string()))
        } else {
            let exp = s.get("expiresAt").and_then(|v| v.as_i64()).unwrap_or(0);
            let base = if exp > now_ms() as i64 { exp } else { now_ms() as i64 };
            let created = s.get("createdAt").and_then(|v| v.as_i64()).unwrap_or(0);
            let new_exp = base + mins * 60000;
            s["expiresAt"] = json!(new_exp);
            s["durationMinutes"] = json!((new_exp - created) / 60000);
            let msg = format!("用户延长会话 {}，新的到期时间 {}", format_duration(mins), chrono_now_iso());
            (RemoteInner::public_session(s), (name, msg))
        }
    };
    let (name, msg) = log_msg;
    g.log_audit(&name, "session_extended", &msg, true, None);
    g.emit_sessions();
    json!({ "ok": true, "session": pub_s })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_hash_is_sha256_hex() {
        let h = hash_token("tk_test");
        assert_eq!(h.len(), 64);
        assert!(h.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(hash_token("a"), hash_token("b"));
    }

    #[test]
    fn durations() {
        assert_eq!(format_duration(0), "直到手动断开");
        assert_eq!(format_duration(30), "30 分钟");
        assert_eq!(format_duration(120), "2 小时");
        assert_eq!(parse_duration(&json!(0), 30), 0);
        assert_eq!(parse_duration(&json!(99999), 30), 1440);
        assert_eq!(parse_duration(&json!("abc"), 30), 30);
    }

    #[tokio::test]
    async fn remote_api_needs_approval_then_allows() {
        // Full regression of the takeover HTTP surface on an ephemeral port.
        let dir = std::env::temp_dir().join(format!("toolkit-remote-test-{}", now_ms()));
        let _ = std::fs::create_dir_all(&dir);
        let shared = Arc::new(tokio::sync::Mutex::new(RemoteInner::new(dir.clone())));
        // Point the axum router at this instance: build router manually.
        let state = shared.clone();
        // Create a client + start server on port 0 via direct listener.
        let created = create_client(&shared, json!({ "name": "测试AI", "scope": "desktop", "readOnly": false })).await;
        let token = created["token"].as_str().unwrap().to_string();
        // Start server: bind port 0 ourselves.
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let router = build_router(state.clone());
        let handle = tokio::spawn(async move { let _ = axum::serve(listener, router).await; });
        let client = reqwest::Client::new();
        // 1. /v1/status needs no auth
        let r = client.get(format!("http://127.0.0.1:{port}/v1/status")).send().await.unwrap();
        assert_eq!(r.status(), 200);
        let j: Value = r.json().await.unwrap();
        assert_eq!(j["service"], "toolkit-remote");
        assert_eq!(j["version"], VERSION);
        // 2. /v1/tools without token -> 401
        let r = client.get(format!("http://127.0.0.1:{port}/v1/tools")).send().await.unwrap();
        assert_eq!(r.status(), 401);
        // 3. /v1/tools with token -> 200, 9 tools
        let r = client
            .get(format!("http://127.0.0.1:{port}/v1/tools"))
            .header("Authorization", format!("Bearer {token}"))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let j: Value = r.json().await.unwrap();
        assert_eq!(j["tools"].as_array().unwrap().len(), 9);
        // 4. tool call without approval -> 403 NEED_APPROVAL
        let r = client
            .post(format!("http://127.0.0.1:{port}/v1/tools/call"))
            .header("Authorization", format!("Bearer {token}"))
            .json(&json!({ "tool": "file_list", "arguments": { "path": dir.to_string_lossy() } }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 403);
        let j: Value = r.json().await.unwrap();
        assert!(j["error"].as_str().unwrap().contains("NEED_APPROVAL"));
        let pend_id = j["pendingId"].as_str().unwrap().to_string();
        // 5. approve, then the same call succeeds (desktop scope, home-dir fence: temp dir is allowed)
        let r2 = approve_session(&shared, &pend_id, json!(30)).await;
        assert_eq!(r2["ok"], true);
        let r = client
            .post(format!("http://127.0.0.1:{port}/v1/tools/call"))
            .header("Authorization", format!("Bearer {token}"))
            .json(&json!({ "tool": "file_list", "arguments": { "path": dir.to_string_lossy() } }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let j: Value = r.json().await.unwrap();
        assert_eq!(j["ok"], true);
        // 6. unknown tool -> 400
        let r = client
            .post(format!("http://127.0.0.1:{port}/v1/tools/call"))
            .header("Authorization", format!("Bearer {token}"))
            .json(&json!({ "tool": "nope", "arguments": {} }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400);
        // 7. shell_run blocked dangerous command
        let r = client
            .post(format!("http://127.0.0.1:{port}/v1/tools/call"))
            .header("Authorization", format!("Bearer {token}"))
            .json(&json!({ "tool": "shell_run", "arguments": { "command": "rm -rf /" } }))
            .send()
            .await
            .unwrap();
        let j: Value = r.json().await.unwrap();
        assert_eq!(j["ok"], false);
        assert!(j["error"].as_str().unwrap().contains("BLOCKED"));
        // 8. mouse_move is platform-dependent — the old assertion assumed
        // Linux without xdotool, so it failed on Windows CI where the real
        // PowerShell + user32 driver runs and SetCursorPos succeeds
        // (ok=true, no "error" field). Assert the correct behaviour per
        // platform instead of weakening the check to "anything goes":
        //   Windows: the real driver must succeed (first real Windows
        //     verification of mouse_move, not a fake success — run_ps only
        //     returns ok=true when powershell.exe itself exits 0).
        //   Linux without xdotool: honest INPUT_DRIVER_UNAVAILABLE.
        let r = client
            .post(format!("http://127.0.0.1:{port}/v1/tools/call"))
            .header("Authorization", format!("Bearer {token}"))
            .json(&json!({ "tool": "mouse_move", "arguments": { "x": 10, "y": 10 } }))
            .send()
            .await
            .unwrap();
        let j: Value = r.json().await.unwrap();
        if cfg!(windows) {
            assert_eq!(j["ok"], true);
            assert_eq!(j["driver"], "powershell-user32");
        } else {
            assert_eq!(j["ok"], false);
            assert!(j["error"].as_str().unwrap().contains("INPUT_DRIVER_UNAVAILABLE"));
        }
        handle.abort();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
