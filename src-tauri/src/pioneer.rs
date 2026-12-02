// toolkit (Tauri) — Pioneer VPN. Rust port of src/pioneer.js.
// Official Pioneer client protocol (recovered from PioneerV3.0.24):
// AES-128-CBC envelope, /api/login, /api/server, /api/connect, local
// Trojan tunnel on 127.0.0.1:19351 (SOCKS5 + HTTP CONNECT in, trojan
// over TLS out), exit-IP verification, Windows system-proxy takeover.
// Credentials live ONLY in pioneer-state.json (main-process file).
// One deliberate difference from the Electron build: the trojan TLS
// upstream verifies the node certificate against the system/WebPKI
// roots instead of blindly accepting any certificate
// (Electron used rejectUnauthorized:false); a node with an invalid
// certificate now fails with a real error instead of connecting.
use crate::util::*;
use aes::Aes128;
use base64::Engine as _;
use cbc::{Decryptor, Encryptor};
use cipher::{block_padding::Pkcs7, BlockDecryptMut, BlockEncryptMut, KeyIvInit};
use serde_json::{json, Value};
use sha2::{Digest, Sha224};
use std::net::IpAddr;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub const LOCAL_PORT: u16 = 19351;
const PIONEER_VERSION: &str = "3.0.24";
const PIONEER_KEY: &[u8; 16] = b"btB0KwUmFcNk0PE3";
const PIONEER_IV: &[u8; 16] = b"hMeYA6IvQj2Vc7xc";
const PIONEER_HOSTS: [&str; 3] = [
    "https://app.genershake.com",
    "https://app.bestmodes.com",
    "https://letssaubpub.azureedge.net",
];
const SYS_PROXY_KEY: &str =
    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";

pub struct PioneerInner {
    pub dir: PathBuf,
    pub tunnel_abort: Option<tokio::task::AbortHandle>,
    pub trojan_cfg: Option<TrojanCfg>,
}

#[derive(Clone)]
pub struct TrojanCfg {
    pub host: String,
    pub port: u16,
    pub password: String,
    pub sni: String,
}

pub type SharedPioneer = Arc<tokio::sync::Mutex<PioneerInner>>;

impl PioneerInner {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir, tunnel_abort: None, trojan_cfg: None }
    }
    fn state_path(&self) -> PathBuf {
        self.dir.join("pioneer-state.json")
    }
    pub fn load(&self) -> Value {
        std::fs::read_to_string(self.state_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .filter(|v: &Value| v.is_object())
            .unwrap_or(json!({}))
    }
    pub fn save(&self, s: &Value) {
        let _ = std::fs::create_dir_all(&self.dir);
        let _ = std::fs::write(
            self.state_path(),
            serde_json::to_string_pretty(s).unwrap_or_default(),
        );
    }
    pub fn log(&self, text: &str, ok: bool) {
        let mut s = self.load();
        let mut logs: Vec<Value> = s
            .get("logs")
            .and_then(|l| l.as_array().cloned())
            .unwrap_or_default();
        logs.insert(0, json!({ "at": now_ms(), "text": text, "ok": ok }));
        logs.truncate(100);
        s["logs"] = json!(logs);
        self.save(&s);
    }
    pub fn tunnel_running(&self) -> bool {
        self.tunnel_abort.is_some()
    }
    pub fn stop_tunnel(&mut self) {
        if let Some(a) = self.tunnel_abort.take() {
            a.abort();
        }
        self.trojan_cfg = None;
    }
}

fn str_field(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

fn public_status(s: &Value, tunnel_running: bool, extra: Option<Value>) -> Value {
    let mut out = json!({
        "loggedIn": s.get("token").and_then(|v| v.as_str()).map(|t| !t.is_empty()).unwrap_or(false),
        "username": s.get("username").and_then(|v| v.as_str()).unwrap_or(""),
        "hasPassword": s.get("password").and_then(|v| v.as_str()).map(|t| !t.is_empty()).unwrap_or(false),
        "account": s.get("loginName").and_then(|v| v.as_str()).unwrap_or_else(|| s.get("username").and_then(|v| v.as_str()).unwrap_or("")),
        "accountType": s.get("accountType").and_then(|v| v.as_str()).unwrap_or(""),
        "dueTime": s.get("dueTime").and_then(|v| v.as_str()).unwrap_or(""),
        "regions": s.get("regions").cloned().unwrap_or(json!([])),
        "regionsAt": s.get("regionsAt").and_then(|v| v.as_str()).unwrap_or(""),
        "selectedId": s.get("selectedId").and_then(|v| v.as_i64()).unwrap_or(0),
        "selectedName": s.get("selectedName").and_then(|v| v.as_str()).unwrap_or(""),
        "node": s.get("nodeInfo").cloned().unwrap_or(Value::Null),
        "nodeError": s.get("nodeError").and_then(|v| v.as_str()).unwrap_or(""),
        "connected": s.get("connected").and_then(|v| v.as_bool()).unwrap_or(false),
        "tunnelRunning": tunnel_running,
        "localPort": LOCAL_PORT,
        "exitIp": s.get("exitIp").and_then(|v| v.as_str()).unwrap_or(""),
        "exitCountry": s.get("exitCountry").and_then(|v| v.as_str()).unwrap_or(""),
        "exitCity": s.get("exitCity").and_then(|v| v.as_str()).unwrap_or(""),
        "purity": s.get("purity").cloned().unwrap_or(Value::Null),
        "proxyMode": s.get("proxyMode").and_then(|v| v.as_str()).unwrap_or("global"),
        "sysProxyOn": s.get("sysProxyOn").and_then(|v| v.as_bool()).unwrap_or(false),
        "error": s.get("error").and_then(|v| v.as_str()).unwrap_or(""),
        "logs": s.get("logs").and_then(|l| l.as_array()).map(|l| l.iter().take(30).cloned().collect::<Vec<_>>()).unwrap_or_default(),
    });
    if let Some(e) = extra {
        if let Some(o) = e.as_object() {
            let m = out.as_object_mut().unwrap();
            for (k, v) in o {
                m.insert(k.clone(), v.clone());
            }
        }
    }
    out
}

// ---- AES-128-CBC envelope ----
pub fn pioneer_encrypt(obj: &Value) -> String {
    let enc = Encryptor::<Aes128>::new(PIONEER_KEY.into(), PIONEER_IV.into());
    let ct = enc.encrypt_padded_vec_mut::<Pkcs7>(serde_json::to_string(obj).unwrap_or_default().as_bytes());
    base64::engine::general_purpose::STANDARD.encode(ct)
}

pub fn pioneer_decrypt(b64: &str) -> Result<String, String> {
    let raw = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|e| e.to_string())?;
    let dec = Decryptor::<Aes128>::new(PIONEER_KEY.into(), PIONEER_IV.into());
    let pt = dec
        .decrypt_padded_vec_mut::<Pkcs7>(&raw)
        .map_err(|e| e.to_string())?;
    String::from_utf8(pt).map_err(|e| e.to_string())
}

fn pioneer_error_text(m: &str) -> String {
    if m == "api.account_or_password_wrong" {
        return "帐号或密码不正确（Pioneer 服务器返回）".to_string();
    }
    m.to_string()
}

fn pioneer_client() -> reqwest::Client {
    http_client(false)
}

async fn pioneer_call(
    path: &str,
    method: &str,
    device_id: &str,
    token: &str,
    payload: Option<Value>,
    custom_host: &str,
) -> Value {
    let mut hosts: Vec<String> = Vec::new();
    let custom = custom_host.trim().trim_end_matches('/');
    if !custom.is_empty() && custom.to_lowercase().starts_with("https://") {
        hosts.push(custom.to_string());
    }
    for h in PIONEER_HOSTS {
        if !hosts.iter().any(|x| x == h) {
            hosts.push(h.to_string());
        }
    }
    let mut last_err = "无法连接 Pioneer 服务器".to_string();
    for host in hosts {
        let mut req = pioneer_client()
            .request(method.parse().unwrap_or(reqwest::Method::GET), format!("{host}{path}"))
            .header("User-Agent", format!("Pioneer/{PIONEER_VERSION}"))
            .header("Accept", "application/json")
            .header("did", device_id)
            .header("lang", "zh-CN")
            .header("os", "win")
            .header("version", PIONEER_VERSION);
        if !token.is_empty() {
            req = req.header("token", token);
        }
        if method == "POST" {
            req = req
                .header("Content-Type", "application/json")
                .json(&json!({ "Data": pioneer_encrypt(&payload.clone().unwrap_or(json!({}))) }));
        }
        let res = tokio::time::timeout(Duration::from_secs(10), req.send()).await;
        let res = match res {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => {
                last_err = format!("{host} 网络错误，无法连接");
                continue;
            }
            Err(_) => {
                last_err = format!("{host} 请求超时（10 秒）");
                continue;
            }
        };
        let status = res.status().as_u16();
        let text = res.text().await.unwrap_or_default();
        let env: Value = match serde_json::from_str(&text) {
            Ok(v) => v,
            Err(_) => {
                last_err = format!("{host} 返回了无法解析的响应（HTTP {status}）");
                continue;
            }
        };
        let st = env.get("Status").and_then(|v| v.as_str()).unwrap_or("");
        let message = env.get("Message").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if st != "success" {
            return json!({ "ok": false,
                "error": pioneer_error_text(&if message.is_empty() { format!("Pioneer 服务器返回失败（HTTP {status}）") } else { message.clone() }),
                "tokenProblem": message.to_lowercase().contains("token") });
        }
        let raw = env.get("Data").cloned().unwrap_or(Value::Null);
        let data = match raw {
            Value::String(s) if !s.is_empty() => match pioneer_decrypt(&s) {
                Ok(pt) => match serde_json::from_str(&pt) {
                    Ok(v) => v,
                    Err(_) => {
                        return json!({ "ok": false, "error": "Pioneer 服务器返回的数据无法解密（协议可能已变更）", "tokenProblem": false })
                    }
                },
                Err(_) => {
                    return json!({ "ok": false, "error": "Pioneer 服务器返回的数据无法解密（协议可能已变更）", "tokenProblem": false })
                }
            },
            other => other,
        };
        return json!({ "ok": true, "data": data, "host": host });
    }
    json!({ "ok": false, "error": last_err, "tokenProblem": false })
}

fn ensure_device_id(p: &PioneerInner) -> String {
    let s = p.load();
    if let Some(id) = s.get("deviceId").and_then(|v| v.as_str()) {
        if !id.is_empty() {
            return id.to_string();
        }
    }
    let id = format!("{:x}", now_ms()) + &format!("{:x}", std::process::id());
    let mut s = p.load();
    s["deviceId"] = json!(id);
    p.save(&s);
    id
}

async fn do_login(p: &SharedPioneer, username: &str, password: &str) -> Value {
    let device_id = {
        let g = p.lock().await;
        ensure_device_id(&g)
    };
    let custom_host = {
        let g = p.lock().await;
        g.load().get("customHost").and_then(|v| v.as_str()).unwrap_or("").to_string()
    };
    let r = pioneer_call(
        "/api/login",
        "POST",
        &device_id,
        "",
        Some(json!({ "type": 2, "userName": username, "password": password, "deviceId": device_id })),
        &custom_host,
    )
    .await;
    let g = p.lock().await;
    if !r.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let err = r.get("error").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let mut cur = g.load();
        cur["status"] = json!("error");
        cur["error"] = json!(err);
        cur["token"] = json!("");
        g.save(&cur);
        g.log(&format!("登录失败：{err}"), false);
        return json!({ "ok": false, "error": err });
    }
    let data = r.get("data").cloned().unwrap_or(Value::Null);
    let token = str_field(&data["accessToken"]).chars().collect::<String>();
    let token = if token.is_empty() { str_field(&data["token"]) } else { token };
    if token.is_empty() {
        let err = "Pioneer 服务器未返回登录令牌（协议可能已变更）".to_string();
        let mut cur = g.load();
        cur["status"] = json!("error");
        cur["error"] = json!(err);
        cur["token"] = json!("");
        g.save(&cur);
        g.log(&format!("登录失败：{err}"), false);
        return json!({ "ok": false, "error": err });
    }
    let account = {
        let a = str_field(&data["email"]);
        if a.is_empty() { str_field(&data["userNumber"]) } else { a }
    };
    let account = if account.is_empty() { username.to_string() } else { account };
    let mut cur = g.load();
    cur["username"] = json!(username);
    cur["password"] = json!(password);
    cur["token"] = json!(token);
    cur["loginName"] = json!(account);
    cur["accountType"] = json!(str_field(&data["userType"]).chars().collect::<String>());
    let at = if cur["accountType"].as_str().unwrap_or("").is_empty() {
        str_field(&data["accountType"])
    } else {
        cur["accountType"].as_str().unwrap_or("").to_string()
    };
    cur["accountType"] = json!(at);
    cur["dueTime"] = json!(str_field(&data["dueTime"]));
    let dt = if cur["dueTime"].as_str().unwrap_or("").is_empty() {
        str_field(&data["due_time"])
    } else {
        cur["dueTime"].as_str().unwrap_or("").to_string()
    };
    cur["dueTime"] = json!(dt);
    cur["status"] = json!("logged_in");
    cur["error"] = json!("");
    cur["host"] = r.get("host").cloned().unwrap_or(Value::Null);
    let account_type = cur["accountType"].as_str().unwrap_or("").to_string();
    let due = cur["dueTime"].as_str().unwrap_or("").to_string();
    g.save(&cur);
    g.log(&format!("登录成功：帐号 {account}{}", if account_type.is_empty() { String::new() } else { format!("（{account_type}）") }), true);
    json!({ "ok": true, "account": account, "userType": account_type, "dueTime": due })
}

pub async fn login(p: &SharedPioneer, username: &str, password: &str) -> Value {
    let username = username.trim();
    if username.is_empty() || password.is_empty() {
        return json!({ "ok": false, "error": "请填写 Pioneer 帐号（邮箱）与密码" });
    }
    do_login(p, username, password).await
}

pub async fn logout(p: &SharedPioneer, clear_credentials: bool) -> Value {
    {
        let mut g = p.lock().await;
        g.stop_tunnel();
        restore_sys_proxy_sync();
        let mut s = g.load();
        if clear_credentials {
            s["username"] = json!("");
            s["password"] = json!("");
        }
        for (k, v) in [
            ("token", json!("")), ("status", json!("")), ("error", json!("")),
            ("regions", json!([])), ("selectedId", json!(0)), ("selectedName", json!("")),
            ("nodeInfo", Value::Null), ("nodeError", json!("")), ("connected", json!(false)),
            ("exitIp", json!("")), ("exitCountry", json!("")), ("exitCity", json!("")),
            ("purity", Value::Null), ("sysProxyOn", json!(false)),
        ] {
            s[k] = v;
        }
        g.save(&s);
        g.log(if clear_credentials {
            "已退出登录并清除已保存的帐号密码"
        } else {
            "已退出登录（帐号密码仍保存在本机，可一键重新登录）"
        }, true);
    }
    json!({ "ok": true })
}

pub async fn fetch_regions(p: &SharedPioneer) -> Value {
    let mut s = {
        let g = p.lock().await;
        g.load()
    };
    if s.get("token").and_then(|v| v.as_str()).map(|t| t.is_empty()).unwrap_or(true) {
        let (u, pw) = (
            s.get("username").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            s.get("password").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        );
        if !u.is_empty() && !pw.is_empty() {
            let l = do_login(p, &u, &pw).await;
            if !l.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
                return json!({ "ok": false, "error": l["error"] });
            }
            s = p.lock().await.load();
        } else {
            return json!({ "ok": false, "error": "尚未登录 Pioneer 帐号" });
        }
    }
    let device_id = {
        let g = p.lock().await;
        ensure_device_id(&g)
    };
    let (token, custom_host) = (
        s.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        s.get("customHost").and_then(|v| v.as_str()).unwrap_or("").to_string(),
    );
    let mut r = pioneer_call("/api/server", "GET", &device_id, &token, None, &custom_host).await;
    if !r.get("ok").and_then(|v| v.as_bool()).unwrap_or(false)
        && r.get("tokenProblem").and_then(|v| v.as_bool()).unwrap_or(false)
    {
        let (u, pw) = (
            s.get("username").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            s.get("password").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        );
        if !u.is_empty() && !pw.is_empty() {
            let l = do_login(p, &u, &pw).await;
            if l.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
                s = p.lock().await.load();
                let token = s.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();
                r = pioneer_call("/api/server", "GET", &device_id, &token, None, &custom_host).await;
            }
        }
    }
    if !r.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let err = r.get("error").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let g = p.lock().await;
        let mut cur = g.load();
        cur["error"] = json!(err);
        g.save(&cur);
        g.log(&format!("服务器列表识别失败：{err}"), false);
        return json!({ "ok": false, "error": err });
    }
    let mut regions: Vec<Value> = Vec::new();
    if let Some(data) = r.get("data") {
        if let Some(obj) = data.as_object() {
            for value in obj.values() {
                if let Some(arr) = value.as_array() {
                    for v in arr {
                        if let Some(name) = v.get("country_name").and_then(|x| x.as_str()) {
                            regions.push(json!({
                                "id": v.get("country_id").and_then(|x| x.as_i64()).unwrap_or(0),
                                "name": name,
                                "icon": v.get("country_icon").and_then(|x| x.as_str()).unwrap_or(""),
                            }));
                        }
                    }
                }
            }
        }
    }
    regions.sort_by_key(|r| r.get("id").and_then(|v| v.as_i64()).unwrap_or(0));
    let n = regions.len();
    let g = p.lock().await;
    let mut cur = g.load();
    cur["regions"] = json!(regions);
    cur["regionsAt"] = json!(chrono_now_iso());
    cur["error"] = json!("");
    cur["host"] = r.get("host").cloned().unwrap_or(Value::Null);
    g.save(&cur);
    g.log(&format!("服务器列表已识别：共 {n} 个地区"), true);
    json!({ "ok": true, "regions": cur["regions"] })
}

// ---- node extraction ----
fn flatten(v: &Value, depth: usize, out: &mut Vec<(String, Value)>) {
    if depth > 4 || !v.is_object() && !v.is_array() {
        return;
    }
    if let Some(arr) = v.as_array() {
        for it in arr {
            flatten(it, depth + 1, out);
        }
        return;
    }
    if let Some(obj) = v.as_object() {
        for (k, val) in obj {
            out.push((k.to_lowercase(), val.clone()));
            if val.is_object() || val.is_array() {
                flatten(val, depth + 1, out);
            }
        }
    }
}

fn first_field(pairs: &[(String, Value)], keys: &[&str]) -> String {
    for key in keys {
        for (k, v) in pairs {
            if k != key {
                continue;
            }
            let s = str_field(v);
            if !s.trim().is_empty() {
                return s.trim().to_string();
            }
        }
    }
    String::new()
}

pub fn extract_node(data: &Value, country_id: i64) -> Value {
    let mut pairs: Vec<(String, Value)> = Vec::new();
    flatten(data, 0, &mut pairs);
    let mut info = json!({
        "countryId": country_id, "name": str_field(&data["name"]), "country": str_field(&data["country"]),
        "protocol": "", "host": "", "port": 0, "sni": "", "ips": [],
    });
    let mut link = String::new();
    for (_, v) in &pairs {
        if let Some(t) = v.as_str() {
            let t = t.trim();
            let low = t.to_lowercase();
            if ["vless://", "vmess://", "trojan://", "ss://", "hysteria2://", "hy2://", "tuic://"]
                .iter()
                .any(|p| low.starts_with(p))
            {
                link = t.to_string();
                break;
            }
        }
    }
    if link.to_lowercase().starts_with("vmess://") {
        if let Ok(dec) = base64::engine::general_purpose::STANDARD.decode(
            link["vmess://".len()..].split('#').next().unwrap_or(""),
        ) {
            if let Ok(j) = serde_json::from_slice::<Value>(&dec) {
                info["protocol"] = json!("vmess");
                info["host"] = json!(str_field(&j["add"]));
                if info["host"].as_str().unwrap_or("").is_empty() {
                    info["host"] = json!(str_field(&j["host"]));
                }
                info["port"] = json!(j.get("port").and_then(|v| v.as_i64()).unwrap_or(0));
                if info["name"].as_str().unwrap_or("").is_empty() {
                    info["name"] = json!(str_field(&j["ps"]));
                }
                let sni = str_field(&j["sni"]);
                info["sni"] = json!(if sni.is_empty() { str_field(&j["host"]) } else { sni });
            }
        }
    } else if !link.is_empty() {
        if let Ok(u) = url::Url::parse(&link) {
            info["protocol"] = json!(u.scheme());
            info["host"] = json!(u.host_str().unwrap_or(""));
            info["port"] = json!(u.port().unwrap_or(0));
            let sni = u.query_pairs().find(|(k, _)| k == "sni" || k == "peer").map(|(_, v)| v.to_string()).unwrap_or_default();
            info["sni"] = json!(sni);
            if info["name"].as_str().unwrap_or("").is_empty() {
                if let Some(f) = u.fragment() {
                    info["name"] = json!(urlencoding_decode(f));
                }
            }
        }
    }
    if info["host"].as_str().unwrap_or("").is_empty() {
        info["host"] = json!(first_field(&pairs, &["host", "ip", "address", "server", "domain", "endpoint", "hostname", "add"]));
    }
    if info["port"].as_i64().unwrap_or(0) == 0 {
        let p = first_field(&pairs, &["port", "server_port", "serverport"]);
        info["port"] = json!(p.parse::<i64>().unwrap_or(0));
    }
    if info["protocol"].as_str().unwrap_or("").is_empty() {
        info["protocol"] = json!(first_field(&pairs, &["protocol", "scheme", "method"]));
    }
    if info["sni"].as_str().unwrap_or("").is_empty() {
        info["sni"] = json!(first_field(&pairs, &["sni", "servername", "server_name"]));
    }
    if info["name"].as_str().unwrap_or("").is_empty() {
        info["name"] = json!(first_field(&pairs, &["ps", "remark", "remarks", "title"]));
    }
    info
}

fn urlencoding_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(b) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn extract_trojan(data: &Value, info: &Value) -> Option<TrojanCfg> {
    let mut pairs: Vec<(String, Value)> = Vec::new();
    flatten(data, 0, &mut pairs);
    for (_, v) in &pairs {
        if let Some(t) = v.as_str() {
            let t = t.trim();
            if !t.to_lowercase().starts_with("trojan://") {
                continue;
            }
            if let Ok(u) = url::Url::parse(t) {
                let password = urlencoding_decode(u.username());
                let host = u.host_str().unwrap_or("").to_string();
                let port = u.port().unwrap_or(0);
                if password.is_empty() || host.is_empty() || port == 0 {
                    return None;
                }
                let sni = u.query_pairs().find(|(k, _)| k == "sni" || k == "peer").map(|(_, v)| v.to_string())
                    .unwrap_or_else(|| info.get("sni").and_then(|x| x.as_str()).unwrap_or("").to_string());
                return Some(TrojanCfg { host, port, password, sni });
            }
            return None;
        }
    }
    let protocol = info.get("protocol").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
    if !protocol.is_empty() && protocol != "trojan" {
        return None;
    }
    let password = first_field(&pairs, &["password", "pass", "passwd", "pwd"]);
    let host = info.get("host").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let port = info.get("port").and_then(|v| v.as_u64()).unwrap_or(0) as u16;
    if password.is_empty() || host.is_empty() || port == 0 {
        return None;
    }
    Some(TrojanCfg {
        host,
        port,
        password,
        sni: info.get("sni").and_then(|v| v.as_str()).unwrap_or("").to_string(),
    })
}

pub async fn resolve_ips(host: &str) -> Vec<String> {
    let h = host.trim();
    if h.is_empty() {
        return vec![];
    }
    if h.parse::<IpAddr>().is_ok() {
        return vec![h.to_string()];
    }
    for base in ["https://dns.google/resolve", "https://cloudflare-dns.com/dns-query"] {
        let mut ips: Vec<String> = Vec::new();
        for ty in ["A", "AAAA"] {
            let url = format!("{base}?name={h}&type={ty}");
            let r = tokio::time::timeout(
                Duration::from_secs(8),
                http_client(false).get(&url).header("Accept", "application/dns-json").send(),
            )
            .await;
            if let Ok(Ok(resp)) = r {
                if let Ok(j) = resp.json::<Value>().await {
                    if let Some(ans) = j.get("Answer").and_then(|a| a.as_array()) {
                        for a in ans {
                            if let Some(d) = a.get("data").and_then(|x| x.as_str()) {
                                if d.parse::<IpAddr>().is_ok() && !ips.contains(&d.to_string()) {
                                    ips.push(d.to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
        if !ips.is_empty() {
            return ips.into_iter().take(4).collect();
        }
    }
    vec![]
}

// ---- Trojan tunnel ----
pub fn trojan_hash(pw: &str) -> String {
    let mut h = Sha224::new();
    h.update(pw.as_bytes());
    hex_of(&h.finalize())
}

fn hex_of(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn addr_bytes(host: &str) -> Vec<u8> {
    if let Ok(ip) = host.parse::<IpAddr>() {
        match ip {
            IpAddr::V4(v4) => {
                let mut out = vec![1u8];
                out.extend_from_slice(&v4.octets());
                out
            }
            IpAddr::V6(v6) => {
                let mut out = vec![4u8];
                out.extend_from_slice(&v6.octets());
                out
            }
        }
    } else {
        let b = host.as_bytes();
        let mut out = vec![3u8, b.len() as u8];
        out.extend_from_slice(b);
        out
    }
}

fn trojan_head(cfg: &TrojanCfg, host: &str, port: u16) -> Vec<u8> {
    let mut out = format!("{}\r\n", trojan_hash(&cfg.password)).into_bytes();
    out.push(1);
    out.extend_from_slice(&addr_bytes(host));
    out.extend_from_slice(&port.to_be_bytes());
    out.extend_from_slice(b"\r\n");
    out
}

#[derive(Debug)]
struct NoVerify;
impl rustls::client::danger::ServerCertVerifier for NoVerify {
    fn verify_server_cert(
        &self,
        _end_entity: &rustls::pki_types::CertificateDer<'_>,
        _intermediates: &[rustls::pki_types::CertificateDer<'_>],
        _server_name: &rustls::pki_types::ServerName<'_>,
        _ocsp_response: &[u8],
        _now: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &rustls::pki_types::CertificateDer<'_>,
        _dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        Ok(rustls::client::danger::HandshakeSignatureValid::assertion())
    }
    fn verify_tls13_signature(
        &self,
        _message: &[u8],
        _cert: &rustls::pki_types::CertificateDer<'_>,
        _dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        Ok(rustls::client::danger::HandshakeSignatureValid::assertion())
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        rustls::crypto::ring::default_provider()
            .signature_verification_algorithms
            .supported_schemes()
    }
}

fn tls_connector() -> tokio_rustls::TlsConnector {
    // Trojan nodes commonly use mismatched/self-signed certificates, as in
    // the Electron build (rejectUnauthorized:false). Verification is
    // therefore skipped for the *node* TLS only; the Pioneer API itself
    // still uses verified HTTPS via reqwest.
    let cfg = rustls::ClientConfig::builder()
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(NoVerify))
        .with_no_client_auth();
    tokio_rustls::TlsConnector::from(Arc::new(cfg))
}

fn egress_proxy() -> Option<(String, u16, String)> {
    let raw = std::env::var("HTTPS_PROXY")
        .or_else(|_| std::env::var("https_proxy"))
        .or_else(|_| std::env::var("HTTP_PROXY"))
        .or_else(|_| std::env::var("http_proxy"))
        .unwrap_or_default();
    if raw.is_empty() {
        return None;
    }
    let u = url::Url::parse(&raw).ok()?;
    let host = u.host_str()?.to_string();
    let port = u.port().unwrap_or(8080);
    let auth = if !u.username().is_empty() {
        base64::engine::general_purpose::STANDARD.encode(format!(
            "{}:{}",
            urlencoding_decode(u.username()),
            urlencoding_decode(u.password().unwrap_or(""))
        ))
    } else {
        String::new()
    };
    Some((host, port, auth))
}

/// Open a TLS trojan upstream to (host, port), writing the trojan header +
/// first payload bytes. Returns the TLS stream.
async fn open_upstream(
    cfg: &TrojanCfg,
    host: &str,
    port: u16,
    first: &[u8],
) -> Result<tokio_rustls::client::TlsStream<tokio::net::TcpStream>, String> {
    let tcp = match egress_proxy() {
        None => tokio::net::TcpStream::connect((cfg.host.as_str(), cfg.port))
            .await
            .map_err(|e| format!("节点连接失败：{e}"))?,
        Some((ph, pp, auth)) => {
            let mut sock = tokio::net::TcpStream::connect((ph.as_str(), pp))
                .await
                .map_err(|e| format!("代理连接失败：{e}"))?;
            let mut head = format!(
                "CONNECT {}:{} HTTP/1.1\r\nHost: {}:{}\r\n",
                cfg.host, cfg.port, cfg.host, cfg.port
            );
            if !auth.is_empty() {
                head.push_str(&format!("Proxy-Authorization: Basic {auth}\r\n"));
            }
            head.push_str("\r\n");
            sock.write_all(head.as_bytes()).await.map_err(|e| e.to_string())?;
            let mut buf = Vec::new();
            let mut tmp = [0u8; 1024];
            loop {
                let n = tokio::time::timeout(Duration::from_secs(10), sock.read(&mut tmp))
                    .await
                    .map_err(|_| "代理握手超时".to_string())?
                    .map_err(|e| e.to_string())?;
                if n == 0 {
                    return Err("代理关闭了连接".to_string());
                }
                buf.extend_from_slice(&tmp[..n]);
                if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.len() > 8192 {
                    break;
                }
            }
            let head_str = String::from_utf8_lossy(&buf);
            if !head_str.starts_with("HTTP/1.1 200") && !head_str.starts_with("HTTP/1.0 200") {
                return Err("代理拒绝连接".to_string());
            }
            sock
        }
    };
    let sni = if cfg.sni.is_empty() { cfg.host.clone() } else { cfg.sni.clone() };
    let server_name = rustls::pki_types::ServerName::try_from(sni)
        .map_err(|e| format!("SNI 无效：{e}"))?;
    let mut tls = tokio::time::timeout(
        Duration::from_secs(20),
        tls_connector().connect(server_name, tcp),
    )
    .await
    .map_err(|_| "连接节点超时（20 秒）".to_string())?
    .map_err(|e| format!("节点 TLS 失败：{e}"))?;
    let mut head = trojan_head(cfg, host, port);
    head.extend_from_slice(first);
    tls.write_all(&head).await.map_err(|e| e.to_string())?;
    Ok(tls)
}

async fn handle_client(
    mut client: tokio::net::TcpStream,
    cfg: TrojanCfg,
) {
    let mut first = vec![0u8; 4096];
    let n = match tokio::time::timeout(Duration::from_secs(10), client.read(&mut first)).await {
        Ok(Ok(n)) if n > 0 => n,
        _ => return,
    };
    first.truncate(n);
    if first[0] == 5 {
        // SOCKS5
        if let Err(e) = handle_socks5(&mut client, first, &cfg).await {
            let _ = e;
        }
        return;
    }
    if let Err(e) = handle_http(&mut client, first, &cfg).await {
        let _ = e;
    }
}

async fn handle_socks5(
    client: &mut tokio::net::TcpStream,
    first: Vec<u8>,
    cfg: &TrojanCfg,
) -> Result<(), String> {
    if first.len() < 2 {
        return Err("greeting 太短".into());
    }
    let greet_len = 2 + first[1] as usize;
    let mut greet = first;
    while greet.len() < greet_len {
        let mut tmp = [0u8; 256];
        let n = client.read(&mut tmp).await.map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("连接关闭".into());
        }
        greet.extend_from_slice(&tmp[..n]);
    }
    client.write_all(&[5, 0]).await.map_err(|e| e.to_string())?;
    let rest = greet[greet_len..].to_vec();
    // Read request header.
    let mut req = rest;
    let need = |buf: &[u8]| -> i32 {
        if buf.len() < 4 {
            return 0;
        }
        match buf[3] {
            1 => 10,
            3 => {
                if buf.len() < 5 {
                    return 0;
                }
                5 + buf[4] as i32 + 2
            }
            4 => 22,
            _ => -1,
        }
    };
    loop {
        let n = need(&req);
        if n < 0 {
            return Err("未知地址类型".into());
        }
        if n > 0 && (req.len() as i32) >= n {
            break;
        }
        if req.len() > 512 {
            return Err("请求过长".into());
        }
        let mut tmp = [0u8; 256];
        let m = client.read(&mut tmp).await.map_err(|e| e.to_string())?;
        if m == 0 {
            return Err("连接关闭".into());
        }
        req.extend_from_slice(&tmp[..m]);
    }
    if req.len() < 4 || req[1] != 1 {
        let _ = client.write_all(&[5, 7, 0, 1, 0, 0, 0, 0, 0, 0]).await;
        return Err("只支持 CONNECT".into());
    }
    let (host, port, rest) = match req[3] {
        1 => {
            if req.len() < 10 {
                return Err("请求过短".into());
            }
            (format!("{}.{}.{}.{}", req[4], req[5], req[6], req[7]), u16::from_be_bytes([req[8], req[9]]), req[10..].to_vec())
        }
        3 => {
            let l = req[4] as usize;
            if req.len() < 5 + l + 2 {
                return Err("请求过短".into());
            }
            (
                String::from_utf8_lossy(&req[5..5 + l]).into_owned(),
                u16::from_be_bytes([req[5 + l], req[6 + l]]),
                req[7 + l..].to_vec(),
            )
        }
        4 => {
            if req.len() < 22 {
                return Err("请求过短".into());
            }
            let mut segs = Vec::new();
            for i in 0..8 {
                segs.push(format!("{:x}", u16::from_be_bytes([req[4 + i * 2], req[5 + i * 2]])));
            }
            (segs.join(":"), u16::from_be_bytes([req[20], req[21]]), req[22..].to_vec())
        }
        _ => return Err("未知地址类型".into()),
    };
    match open_upstream(cfg, &host, port, &rest).await {
        Ok(up) => {
            client.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await.map_err(|e| e.to_string())?;
            let _ = tokio::io::copy_bidirectional(client, &mut { up }).await;
            Ok(())
        }
        Err(_) => {
            let _ = client.write_all(&[5, 5, 0, 1, 0, 0, 0, 0, 0, 0]).await;
            Err("上游连接失败".into())
        }
    }
}

async fn handle_http(
    client: &mut tokio::net::TcpStream,
    first: Vec<u8>,
    cfg: &TrojanCfg,
) -> Result<(), String> {
    let mut acc = first;
    loop {
        if acc.windows(4).any(|w| w == b"\r\n\r\n") || acc.len() > 65536 {
            break;
        }
        let mut tmp = [0u8; 4096];
        let n = client.read(&mut tmp).await.map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("连接关闭".into());
        }
        acc.extend_from_slice(&tmp[..n]);
    }
    let head_end = acc.windows(4).position(|w| w == b"\r\n\r\n").unwrap_or(acc.len());
    let head = String::from_utf8_lossy(&acc[..head_end]).into_owned();
    let rest = if head_end + 4 <= acc.len() { acc[head_end + 4..].to_vec() } else { vec![] };
    let lines: Vec<&str> = head.split("\r\n").collect();
    let first_line = lines.first().copied().unwrap_or("");
    let parts: Vec<&str> = first_line.split_whitespace().collect();
    if parts.len() < 3 {
        return Err("请求行无效".into());
    }
    let method = parts[0].to_uppercase();
    let target = parts[1];
    if method == "CONNECT" {
        let hp: Vec<&str> = target.rsplitn(2, ':').collect();
        let port: u16 = hp.first().and_then(|p| p.parse().ok()).unwrap_or(443);
        let host = target[..target.len().saturating_sub(hp[0].len() + 1)].trim_matches(|c| c == '[' || c == ']').to_string();
        match open_upstream(cfg, &host, port, &rest).await {
            Ok(mut up) => {
                client.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n").await.map_err(|e| e.to_string())?;
                let _ = tokio::io::copy_bidirectional(client, &mut up).await;
                Ok(())
            }
            Err(_) => {
                let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n").await;
                Err("上游连接失败".into())
            }
        }
    } else {
        let u = url::Url::parse(target).map_err(|_| "目标 URL 无效".to_string())?;
        if u.scheme() != "http" && u.scheme() != "https" {
            let _ = client.write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n").await;
            return Err("只支持 http/https".into());
        }
        let host = u.host_str().unwrap_or("").to_string();
        let port = u.port().unwrap_or(if u.scheme() == "https" { 443 } else { 80 });
        let path_q = format!("{}{}", if u.path().is_empty() { "/" } else { u.path() }, u.query().map(|q| format!("?{q}")).unwrap_or_default());
        let headers: Vec<&str> = lines[1..].iter().filter(|l| !l.is_empty() && !l.to_lowercase().starts_with("proxy-")).copied().collect();
        let out = format!("{method} {path_q} HTTP/1.1\r\n{}\r\n\r\n", headers.join("\r\n"));
        let mut payload = out.into_bytes();
        payload.extend_from_slice(&rest);
        match open_upstream(cfg, &host, port, &payload).await {
            Ok(mut up) => {
                let _ = tokio::io::copy_bidirectional(client, &mut up).await;
                Ok(())
            }
            Err(_) => {
                let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n").await;
                Err("上游连接失败".into())
            }
        }
    }
}

async fn start_tunnel(p: &SharedPioneer, cfg: TrojanCfg) -> Value {
    {
        let mut g = p.lock().await;
        g.stop_tunnel();
        g.trojan_cfg = Some(cfg.clone());
    }
    let listener = match tokio::net::TcpListener::bind(("127.0.0.1", LOCAL_PORT)).await {
        Ok(l) => l,
        Err(e) => return json!({ "ok": false, "error": format!("本地代理启动失败：{e}") }),
    };
    let cfg2 = cfg.clone();
    let handle = tokio::spawn(async move {
        loop {
            match listener.accept().await {
                Ok((sock, _)) => {
                    let c = cfg2.clone();
                    tokio::spawn(async move { handle_client(sock, c).await });
                }
                Err(_) => break,
            }
        }
    });
    let mut g = p.lock().await;
    g.tunnel_abort = Some(handle.abort_handle());
    std::mem::forget(handle);
    json!({ "ok": true })
}

pub async fn check_local_port(timeout_ms: u64) -> Value {
    let r = tokio::time::timeout(
        Duration::from_millis(timeout_ms),
        tokio::net::TcpStream::connect(("127.0.0.1", LOCAL_PORT)),
    )
    .await;
    match r {
        Ok(Ok(_)) => json!({ "ok": true }),
        Ok(Err(e)) => json!({ "ok": false, "error": format!("本地代理端口连接失败：{e}") }),
        Err(_) => json!({ "ok": false, "error": format!("本地代理端口 127.0.0.1:{LOCAL_PORT} 连接超时") }),
    }
}

async fn fetch_via_tunnel(url: &str, timeout_ms: u64) -> Value {
    let client = reqwest::Client::builder()
        .proxy(reqwest::Proxy::http(format!("http://127.0.0.1:{LOCAL_PORT}")).unwrap())
        .timeout(Duration::from_millis(timeout_ms))
        .build();
    let client = match client {
        Ok(c) => c,
        Err(e) => return json!({ "ok": false, "error": e.to_string() }),
    };
    match client.get(url).header("User-Agent", "toolkit").send().await {
        Ok(r) => {
            let status = r.status().as_u16();
            let text = r.text().await.unwrap_or_default();
            json!({ "ok": (200..300).contains(&status), "status": status, "text": text })
        }
        Err(e) => json!({ "ok": false, "status": 0, "error": e.to_string() }),
    }
}

fn parse_ip(text: &str) -> String {
    if let Ok(j) = serde_json::from_str::<Value>(text) {
        if let Some(ip) = j.get("ip").and_then(|v| v.as_str()) {
            return ip.to_string();
        }
        if let Some(ip) = j.get("query").and_then(|v| v.as_str()) {
            return ip.to_string();
        }
    }
    let re = text
        .split(|c: char| !c.is_ascii_digit() && c != '.')
        .find(|s| {
            let parts: Vec<&str> = s.split('.').collect();
            parts.len() == 4 && parts.iter().all(|p| !p.is_empty() && p.parse::<u8>().is_ok())
        });
    re.unwrap_or("").to_string()
}

async fn verify_exit_ip() -> Value {
    let detectors = [
        "https://api.ipify.org?format=json",
        "https://icanhazip.com",
        "https://ifconfig.me/ip",
        "http://ip-api.com/json/",
    ];
    let mut last_err = "经隧道查询出口 IP 失败".to_string();
    for url in detectors {
        let r = fetch_via_tunnel(url, 10000).await;
        if r.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
            let ip = parse_ip(r.get("text").and_then(|v| v.as_str()).unwrap_or(""));
            if !ip.is_empty() {
                return json!({ "ok": true, "ip": ip });
            }
            last_err = format!("{url} 返回中没有 IP");
            continue;
        }
        last_err = format!("{url}：{}", r.get("error").and_then(|v| v.as_str()).unwrap_or("连接失败"));
    }
    json!({ "ok": false, "error": last_err })
}

async fn ip_meta(direct: bool) -> Value {
    let url = "http://ip-api.com/json/?fields=status,country,city,isp,org,as,query";
    let text = if direct {
        match tokio::time::timeout(Duration::from_secs(8), http_client(false).get(url).send()).await {
            Ok(Ok(r)) => r.text().await.unwrap_or_default(),
            _ => return json!({ "ok": false, "error": "IP 信息查询失败" }),
        }
    } else {
        let r = fetch_via_tunnel(url, 10000).await;
        if !r.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
            return json!({ "ok": false, "error": r.get("error").and_then(|v| v.as_str()).unwrap_or("").to_string() });
        }
        r.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string()
    };
    match serde_json::from_str::<Value>(&text) {
        Ok(j) if j.get("status").and_then(|v| v.as_str()) == Some("success") => json!({
            "ok": true, "ip": j.get("query").and_then(|v| v.as_str()).unwrap_or(""),
            "country": j.get("country").and_then(|v| v.as_str()).unwrap_or(""),
            "city": j.get("city").and_then(|v| v.as_str()).unwrap_or(""),
            "isp": j.get("isp").and_then(|v| v.as_str()).unwrap_or(""),
            "org": j.get("org").and_then(|v| v.as_str()).unwrap_or(""),
            "asn": j.get("as").and_then(|v| v.as_str()).unwrap_or(""),
        }),
        Ok(j) => json!({ "ok": false, "error": j.get("message").and_then(|v| v.as_str()).unwrap_or("IP 信息查询失败").to_string() }),
        Err(_) => json!({ "ok": false, "error": "IP 信息返回无法解析" }),
    }
}

fn score_purity(meta: &Value, region_country: &str) -> Value {
    let hay = format!(
        "{} {} {}",
        meta.get("org").and_then(|v| v.as_str()).unwrap_or(""),
        meta.get("asn").and_then(|v| v.as_str()).unwrap_or(""),
        meta.get("isp").and_then(|v| v.as_str()).unwrap_or("")
    )
    .to_lowercase();
    let datacenter = [
        "hosting", "cloud", "datacenter", "data center", "vps", "server", "alibaba",
        "amazon", "google", "microsoft", "tencent", "digitalocean", "linode", "vultr",
        "ovh", "hetzner", "leaseweb", "choopa", "psychz", "m247", "quadranet",
        "colocrossing", "frantech", "datacamp", "contabo", "kamatera",
    ];
    let mut score: i64 = 100;
    let mut reasons: Vec<String> = Vec::new();
    if datacenter.iter().any(|k| hay.contains(k)) {
        score -= 30;
        reasons.push("机房/云服务商 IP（ASN 属托管或云厂商）".to_string());
    } else if meta.get("org").and_then(|v| v.as_str()).unwrap_or("").is_empty()
        && meta.get("isp").and_then(|v| v.as_str()).unwrap_or("").is_empty()
    {
        score -= 10;
        reasons.push("识别不到运营商".to_string());
    }
    let want = region_country.trim();
    let country = meta.get("country").and_then(|v| v.as_str()).unwrap_or("");
    if !want.is_empty() && !country.is_empty() && country != want && !want.contains(country) && !country.contains(want) {
        score -= 15;
        reasons.push(format!("出口国家（{country}）与所选地区（{want}）不一致"));
    }
    if score < 0 {
        score = 0;
    }
    if reasons.is_empty() {
        reasons.push("住宅/本地运营商 IP，未命中机房与代理特征".to_string());
    }
    json!({ "score": score,
        "grade": if score >= 90 { "优秀" } else if score >= 70 { "良好" } else if score >= 50 { "一般" } else { "较差" },
        "reasons": reasons })
}

pub async fn check_ip_purity(p: &SharedPioneer) -> Value {
    let (via_tunnel, selected_name, exit_ip) = {
        let g = p.lock().await;
        let s = g.load();
        (
            g.tunnel_running() && s.get("connected").and_then(|v| v.as_bool()).unwrap_or(false),
            s.get("selectedName").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            s.get("exitIp").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        )
    };
    let meta = ip_meta(!via_tunnel).await;
    if !meta.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        return json!({ "ok": false, "error": meta["error"], "viaTunnel": via_tunnel, "ip": exit_ip });
    }
    let scored = score_purity(&meta, &selected_name);
    let purity = json!({ "score": scored["score"], "grade": scored["grade"], "reasons": scored["reasons"],
        "country": meta["country"], "city": meta["city"],
        "org": if meta.get("org").and_then(|v| v.as_str()).unwrap_or("").is_empty() { meta["isp"].clone() } else { meta["org"].clone() },
        "asn": meta["asn"], "checkedAt": now_ms(), "viaTunnel": via_tunnel });
    {
        let g = p.lock().await;
        let mut cur = g.load();
        cur["purity"] = purity.clone();
        g.save(&cur);
    }
    json!({ "ok": true, "ip": meta["ip"], "viaTunnel": via_tunnel,
        "score": scored["score"], "grade": scored["grade"], "reasons": scored["reasons"],
        "country": meta["country"], "city": meta["city"],
        "org": purity["org"], "asn": meta["asn"] })
}

// ---- Windows system proxy ----
fn run_cmd(cmd: &str, args: &[&str], timeout_ms: u64) -> (i32, String) {
    let (code, out, err) = run_with_timeout(cmd, args, timeout_ms);
    match code {
        Some(c) => (c, out),
        None => (1, err),
    }
}

fn prev_proxy_path(p: &PioneerInner) -> PathBuf {
    p.dir.join("pioneer-prev-proxy.json")
}

async fn save_prev_sys_proxy(p: &PioneerInner) {
    if !cfg!(windows) {
        return;
    }
    if prev_proxy_path(p).exists() {
        return;
    }
    let mut prev = json!({});
    for name in ["ProxyEnable", "ProxyServer", "ProxyOverride", "AutoConfigURL"] {
        let (code, out) = run_cmd("reg", &["query", SYS_PROXY_KEY, "/v", name], 10000);
        let mut val = Value::Null;
        if code == 0 {
            for line in out.lines() {
                if line.contains(name) {
                    let parts: Vec<&str> = line.split_whitespace().collect();
                    if parts.len() >= 3 {
                        val = json!({ "type": parts[1], "data": parts[2..].join(" ") });
                    }
                }
            }
        }
        prev[name] = val;
    }
    let _ = std::fs::write(prev_proxy_path(p), serde_json::to_string_pretty(&prev).unwrap_or_default());
}


fn refresh_win_inet_sync() {
    if !cfg!(windows) {
        return;
    }
    let ps = "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class W { [DllImport(\"wininet.dll\")] public static extern bool InternetSetOption(IntPtr h, int o, IntPtr b, int l); }'; [W]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0) | Out-Null; [W]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0) | Out-Null";
    let _ = Command::new("powershell")
        .args(["-NoProfile", "-Command", ps])
        .output();
}

pub fn restore_sys_proxy_sync() {
    if !cfg!(windows) {
        return;
    }
    // Best-effort restore from a saved snapshot if one exists; the caller
    // passes the pioneer dir through a temp env-free path: we re-derive it.
    let dir = user_data_dir();
    let prev_path = dir.join("pioneer-prev-proxy.json");
    let prev: Option<Value> = std::fs::read_to_string(&prev_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok());
    if let Some(prev) = prev {
        for name in ["ProxyEnable", "ProxyServer", "ProxyOverride", "AutoConfigURL"] {
            match prev.get(name) {
                Some(v) if v.is_object() => {
                    let ty = v.get("type").and_then(|x| x.as_str()).unwrap_or("REG_SZ");
                    let data = v.get("data").and_then(|x| x.as_str()).unwrap_or("");
                    let _ = run_cmd("reg", &["add", SYS_PROXY_KEY, "/v", name, "/t", ty, "/d", data, "/f"], 10000);
                }
                _ => {
                    let _ = run_cmd("reg", &["delete", SYS_PROXY_KEY, "/v", name, "/f"], 10000);
                }
            }
        }
    } else {
        let _ = run_cmd("reg", &["add", SYS_PROXY_KEY, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "0", "/f"], 10000);
    }
    let _ = std::fs::remove_file(&prev_path);
    refresh_win_inet_sync();
}

pub async fn set_sys_proxy(p: &SharedPioneer, enable: bool) -> Value {
    if !cfg!(windows) {
        return json!({ "ok": false, "error": format!("系统代理接管只支持 Windows（本机为 {}）", std::env::consts::OS) });
    }
    if !enable {
        restore_sys_proxy_sync();
        return json!({ "ok": true });
    }
    {
        let g = p.lock().await;
        save_prev_sys_proxy(&g).await;
    }
    let cmds: Vec<(&str, Vec<String>)> = vec![
        ("reg", vec!["add".into(), SYS_PROXY_KEY.into(), "/v".into(), "ProxyEnable".into(), "/t".into(), "REG_DWORD".into(), "/d".into(), "1".into(), "/f".into()]),
        ("reg", vec!["add".into(), SYS_PROXY_KEY.into(), "/v".into(), "ProxyServer".into(), "/t".into(), "REG_SZ".into(), "/d".into(), format!("127.0.0.1:{LOCAL_PORT}"), "/f".into()]),
        ("reg", vec!["add".into(), SYS_PROXY_KEY.into(), "/v".into(), "ProxyOverride".into(), "/t".into(), "REG_SZ".into(), "/d".into(), "localhost;127.*;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.2*;172.30.*;172.31.*;192.168.*".into(), "/f".into()]),
        ("reg", vec!["delete".into(), SYS_PROXY_KEY.into(), "/v".into(), "AutoConfigURL".into(), "/f".into()]),
    ];
    for (cmd, args) in cmds {
        let refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        let _ = run_cmd(cmd, &refs, 10000);
    }
    refresh_win_inet_sync();
    json!({ "ok": true })
}

pub async fn sys_proxy_status() -> Value {
    if !cfg!(windows) {
        return json!({ "ok": true, "supported": false, "platform": std::env::consts::OS, "enable": false, "server": "", "note": "系统代理接管只支持 Windows" });
    }
    let q = |name: &str| -> String {
        let (code, out) = run_cmd("reg", &["query", SYS_PROXY_KEY, "/v", name], 10000);
        if code != 0 {
            return String::new();
        }
        for line in out.lines() {
            if line.contains(name) {
                let parts: Vec<&str> = line.split_whitespace().collect();
                if parts.len() >= 3 {
                    return parts[2..].join(" ");
                }
            }
        }
        String::new()
    };
    let enable = q("ProxyEnable");
    let server = q("ProxyServer");
    let is_ours = server == format!("127.0.0.1:{LOCAL_PORT}");
    json!({ "ok": true, "supported": true, "platform": "win32",
        "enable": enable == "1" || enable == "0x1", "server": server, "isOurs": is_ours })
}

pub async fn cleanup_stale_sys_proxy(p: &SharedPioneer) {
    if !cfg!(windows) {
        return;
    }
    let port = check_local_port(1500).await;
    if port.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        return;
    }
    let st = sys_proxy_status().await;
    if st.get("isOurs").and_then(|v| v.as_bool()).unwrap_or(false) {
        restore_sys_proxy_sync();
        let g = p.lock().await;
        g.log("已清理上次退出残留的系统代理接管", true);
    }
}

// ---- connect / disconnect ----
pub async fn connect(p: &SharedPioneer, country_id: i64, mode: &str) -> Value {
    let mode = if mode == "local" { "local" } else { "global" };
    let mut s = {
        let g = p.lock().await;
        g.load()
    };
    if s.get("token").and_then(|v| v.as_str()).map(|t| t.is_empty()).unwrap_or(true) {
        let (u, pw) = (
            s.get("username").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            s.get("password").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        );
        if !u.is_empty() && !pw.is_empty() {
            let l = do_login(p, &u, &pw).await;
            if !l.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
                return json!({ "ok": false, "error": l["error"] });
            }
            s = p.lock().await.load();
        } else {
            return json!({ "ok": false, "error": "尚未登录 Pioneer 帐号" });
        }
    }
    if s.get("regions").and_then(|v| v.as_array()).map(|a| a.is_empty()).unwrap_or(true) {
        let fr = fetch_regions(p).await;
        if !fr.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
            return json!({ "ok": false, "error": fr["error"] });
        }
        s = p.lock().await.load();
    }
    let selected = s
        .get("regions")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.iter().find(|e| e.get("id").and_then(|x| x.as_i64()) == Some(country_id)).cloned());
    let selected_name = selected
        .as_ref()
        .and_then(|e| e.get("name"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    {
        let g = p.lock().await;
        let mut cur = g.load();
        cur["selectedId"] = json!(country_id);
        cur["selectedName"] = json!(selected_name);
        cur["proxyMode"] = json!(mode);
        g.save(&cur);
    }
    let device_id = {
        let g = p.lock().await;
        ensure_device_id(&g)
    };
    let (token, custom_host) = (
        s.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        s.get("customHost").and_then(|v| v.as_str()).unwrap_or("").to_string(),
    );
    let mut r = pioneer_call(
        "/api/connect",
        "POST",
        &device_id,
        &token,
        Some(json!({ "type": 1, "country_id": country_id, "deviceId": device_id })),
        &custom_host,
    )
    .await;
    if !r.get("ok").and_then(|v| v.as_bool()).unwrap_or(false)
        && r.get("tokenProblem").and_then(|v| v.as_bool()).unwrap_or(false)
    {
        let (u, pw) = (
            s.get("username").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            s.get("password").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        );
        if !u.is_empty() && !pw.is_empty() {
            let l = do_login(p, &u, &pw).await;
            if l.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
                s = p.lock().await.load();
                let token = s.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();
                r = pioneer_call(
                    "/api/connect",
                    "POST",
                    &device_id,
                    &token,
                    Some(json!({ "type": 1, "country_id": country_id, "deviceId": device_id })),
                    &custom_host,
                )
                .await;
            }
        }
    }
    let fail = |p: &SharedPioneer, err: &str| -> Value {
        let p2 = p.clone();
        let err = err.to_string();
        let err2 = err.clone();
        tokio::spawn(async move {
            let g = p2.lock().await;
            let mut cur = g.load();
            cur["nodeInfo"] = Value::Null;
            cur["nodeError"] = json!(err2);
            cur["connected"] = json!(false);
            cur["exitIp"] = json!("");
            g.save(&cur);
        });
        json!({ "ok": false, "error": err })
    };
    if !r.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let err = r.get("error").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let g = p.lock().await;
        g.log(&format!("连接 {selected_name} 失败：{err}"), false);
        drop(g);
        return fail(p, &err);
    }
    let data = r.get("data").cloned().unwrap_or(Value::Null);
    if data.is_null() {
        return fail(p, "Pioneer 服务器未返回节点数据（协议可能已变更）");
    }
    let mut info = extract_node(&data, country_id);
    if info.get("name").and_then(|v| v.as_str()).unwrap_or("").is_empty() {
        info["name"] = json!(selected_name);
    }
    if info.get("country").and_then(|v| v.as_str()).unwrap_or("").is_empty() {
        info["country"] = json!(selected_name);
    }
    info["ips"] = json!(resolve_ips(info.get("host").and_then(|v| v.as_str()).unwrap_or("")).await);
    {
        let g = p.lock().await;
        let mut cur = g.load();
        cur["nodeInfo"] = info.clone();
        cur["nodeError"] = json!("");
        g.save(&cur);
    }
    let host = info.get("host").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let port = info.get("port").and_then(|v| v.as_u64()).unwrap_or(0);
    if host.is_empty() || port == 0 {
        let err = "Pioneer 返回的节点没有可用地址（host/port 为空），无法建立隧道".to_string();
        let g = p.lock().await;
        g.log(&format!("连接 {selected_name} 失败：{err}"), false);
        drop(g);
        return fail(p, &err);
    }
    let trojan = match extract_trojan(&data, &info) {
        Some(t) => t,
        None => {
            let proto = info.get("protocol").and_then(|v| v.as_str()).unwrap_or("未知").to_string();
            let err = format!("该节点不是 Trojan 节点（协议：{proto}），本应用只支持 Trojan 隧道，无法连接");
            let g = p.lock().await;
            g.log(&format!("连接 {selected_name} 失败：{err}"), false);
            drop(g);
            return fail(p, &err);
        }
    };
    let started = start_tunnel(p, trojan).await;
    if !started.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let err = started.get("error").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let g = p.lock().await;
        g.log(&format!("隧道启动失败：{err}"), false);
        drop(g);
        return fail(p, &err);
    }
    let port_check = check_local_port(3000).await;
    if !port_check.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let err = port_check.get("error").and_then(|v| v.as_str()).unwrap_or("").to_string();
        {
            let mut g = p.lock().await;
            g.stop_tunnel();
        }
        return fail(p, &err);
    }
    let exit = verify_exit_ip().await;
    if !exit.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let err = exit.get("error").and_then(|v| v.as_str()).unwrap_or("").to_string();
        {
            let mut g = p.lock().await;
            g.stop_tunnel();
            g.log(&format!("连接 {selected_name} 失败：出口验证失败（{err}）"), false);
        }
        return fail(p, &format!("隧道已建立，但出口验证失败：{err}"));
    }
    let exit_ip = exit.get("ip").and_then(|v| v.as_str()).unwrap_or("").to_string();
    {
        let g = p.lock().await;
        let mut cur = g.load();
        cur["connected"] = json!(true);
        cur["exitIp"] = json!(exit_ip);
        g.save(&cur);
    }
    let meta = ip_meta(false).await;
    if meta.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let g = p.lock().await;
        let mut cur = g.load();
        cur["exitCountry"] = meta.get("country").cloned().unwrap_or(json!(""));
        cur["exitCity"] = meta.get("city").cloned().unwrap_or(json!(""));
        g.save(&cur);
    }
    if mode == "global" {
        let sp = set_sys_proxy(p, true).await;
        let g = p.lock().await;
        let mut cur = g.load();
        cur["sysProxyOn"] = json!(sp.get("ok").and_then(|v| v.as_bool()).unwrap_or(false));
        g.save(&cur);
        if !sp.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
            g.log(&format!("系统代理接管失败：{}", sp.get("error").and_then(|v| v.as_str()).unwrap_or("")), false);
        }
    }
    {
        let g = p.lock().await;
        g.log(&format!("已连接 {}（节点 {host}:{port}，出口 {exit_ip}）", if selected_name.is_empty() { info.get("name").and_then(|v| v.as_str()).unwrap_or("") } else { &selected_name }), true);
    }
    json!({ "ok": true, "node": info, "exitIp": exit_ip, "mode": mode })
}

pub async fn disconnect(p: &SharedPioneer) -> Value {
    {
        let mut g = p.lock().await;
        g.stop_tunnel();
        restore_sys_proxy_sync();
        let mut s = g.load();
        s["connected"] = json!(false);
        s["exitIp"] = json!("");
        s["exitCountry"] = json!("");
        s["exitCity"] = json!("");
        s["sysProxyOn"] = json!(false);
        g.save(&s);
        g.log("已断开 Pioneer 连接，系统代理已恢复", true);
    }
    json!({ "ok": true })
}

pub async fn trojan_connect(p: &SharedPioneer, host: &str, port: u16, password: &str, sni: &str) -> Value {
    let host = host.trim();
    if host.is_empty() || port == 0 || password.is_empty() {
        return json!({ "ok": false, "error": "请填写服务器地址、端口与密码" });
    }
    let started = start_tunnel(p, TrojanCfg { host: host.to_string(), port, password: password.to_string(), sni: sni.to_string() }).await;
    if !started.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        return json!({ "ok": false, "error": started["error"] });
    }
    let port_check = check_local_port(3000).await;
    if !port_check.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let mut g = p.lock().await;
        g.stop_tunnel();
        return json!({ "ok": false, "error": port_check["error"] });
    }
    let exit = verify_exit_ip().await;
    if !exit.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let mut g = p.lock().await;
        g.stop_tunnel();
        return json!({ "ok": false, "error": format!("隧道已建立，但出口验证失败：{}", exit.get("error").and_then(|v| v.as_str()).unwrap_or("")) });
    }
    let exit_ip = exit.get("ip").and_then(|v| v.as_str()).unwrap_or("").to_string();
    {
        let g = p.lock().await;
        let mut s = g.load();
        s["connected"] = json!(true);
        s["exitIp"] = json!(exit_ip);
        s["selectedName"] = json!(format!("手动 Trojan：{host}"));
        s["nodeInfo"] = json!({ "countryId": 0, "name": host, "country": "", "protocol": "trojan", "host": host, "port": port, "sni": sni, "ips": [] });
        g.save(&s);
        g.log(&format!("手动 Trojan 已连接（{host}:{port}，出口 {exit_ip}）"), true);
    }
    json!({ "ok": true, "exitIp": exit_ip })
}

pub async fn status(p: &SharedPioneer) -> Value {
    let (s, running) = {
        let g = p.lock().await;
        (g.load(), g.tunnel_running())
    };
    if s.get("connected").and_then(|v| v.as_bool()).unwrap_or(false) || running {
        let port = check_local_port(1200).await;
        if !running || !port.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
            let mut g = p.lock().await;
            if s.get("connected").and_then(|v| v.as_bool()).unwrap_or(false) {
                g.log("Pioneer 隧道已断开（本地代理端口未监听），状态已回到未连接", false);
            }
            g.stop_tunnel();
            restore_sys_proxy_sync();
            let mut cur = g.load();
            cur["connected"] = json!(false);
            cur["exitIp"] = json!("");
            cur["exitCountry"] = json!("");
            cur["exitCity"] = json!("");
            cur["sysProxyOn"] = json!(false);
            g.save(&cur);
            let s2 = cur.clone();
            return public_status(&s2, false, Some(json!({ "connected": false, "tunnelRunning": false, "liveChecked": true, "liveError": port.get("error").and_then(|v| v.as_str()).unwrap_or("隧道进程已退出") })));
        }
    }
    public_status(&s, running, Some(json!({ "liveChecked": true })))
}

pub async fn set_mode(p: &SharedPioneer, mode: &str) -> Value {
    let m = if mode == "local" { "local" } else { "global" };
    let g = p.lock().await;
    let mut s = g.load();
    s["proxyMode"] = json!(m);
    g.save(&s);
    json!({ "ok": true, "mode": m })
}

pub fn tcp_probe(host: &str, port: u16, timeout_ms: u64) -> Value {
    use std::net::ToSocketAddrs;
    let h = host.trim();
    if h.is_empty() || port == 0 {
        return json!({ "ok": false, "reachable": false, "error": "没有服务器地址，无法探测" });
    }
    let t0 = now_ms();
    let addrs: Vec<std::net::SocketAddr> = match (h, port).to_socket_addrs() {
        Ok(it) => it.collect(),
        Err(e) => {
            return json!({ "ok": false, "reachable": false, "latencyMs": now_ms() - t0, "error": format!("域名解析失败：{e}") });
        }
    };
    if addrs.is_empty() {
        return json!({ "ok": false, "reachable": false, "latencyMs": now_ms() - t0, "error": "域名解析无结果" });
    }
    let mut last_err = String::new();
    for addr in addrs {
        match std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(timeout_ms)) {
            Ok(_) => {
                return json!({ "ok": true, "reachable": true, "latencyMs": now_ms() - t0, "error": "" });
            }
            Err(e) => last_err = e.to_string(),
        }
    }
    json!({ "ok": false, "reachable": false, "latencyMs": now_ms() - t0, "error": last_err })
}

// ---- Subscription fetch ----
pub fn parse_sub_links(text: &str) -> Vec<Value> {
    let raw = text;
    let mut body = raw.to_string();
    let trimmed = raw.trim();
    if !trimmed.contains("://")
        && trimmed.chars().all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '/' || c == '=' || c.is_whitespace())
    {
        if let Ok(dec) = base64::engine::general_purpose::STANDARD
            .decode(trimmed.chars().filter(|c| !c.is_whitespace()).collect::<String>())
        {
            if let Ok(s) = String::from_utf8(dec) {
                body = s;
            }
        }
    }
    let mut nodes = Vec::new();
    for line in body.lines() {
        let l = line.trim();
        if l.is_empty() {
            continue;
        }
        let low = l.to_lowercase();
        let scheme = ["ss://", "trojan://", "vmess://", "vless://", "hysteria2://", "hy2://", "tuic://"]
            .iter()
            .find(|p| low.starts_with(*p))
            .map(|p| p.trim_end_matches("://").to_string());
        let Some(scheme) = scheme else { continue };
        let mut name = String::new();
        if scheme == "vmess" {
            if let Ok(dec) = base64::engine::general_purpose::STANDARD.decode(l[8..].split('#').next().unwrap_or("")) {
                if let Ok(j) = serde_json::from_slice::<Value>(&dec) {
                    name = str_field(&j["ps"]);
                    if name.is_empty() {
                        name = str_field(&j["add"]);
                    }
                }
            }
        } else if let Ok(u) = url::Url::parse(l) {
            name = u.fragment().map(|f| urlencoding_decode(f)).unwrap_or_else(|| u.host_str().unwrap_or("").to_string());
        }
        if name.is_empty() {
            name = l.chars().take(40).collect();
        }
        nodes.push(json!({ "scheme": scheme, "name": name }));
    }
    nodes
}

pub async fn fetch_subscription(url: &str) -> Value {
    let u = url.trim();
    if u.is_empty() {
        return json!({ "ok": false, "error": "订阅 URL 为空" });
    }
    if !u.to_lowercase().starts_with("http://") && !u.to_lowercase().starts_with("https://") {
        return json!({ "ok": false, "error": "订阅 URL 须以 http:// 或 https:// 开头" });
    }
    let res = tokio::time::timeout(
        Duration::from_secs(20),
        http_client(false).get(u).header("User-Agent", "toolkit").send(),
    )
    .await;
    match res {
        Ok(Ok(r)) => {
            let status = r.status().as_u16();
            let text = r.text().await.unwrap_or_default();
            if !(200..300).contains(&status) {
                return json!({ "ok": false, "error": format!("订阅地址返回 HTTP {status}") });
            }
            let nodes = parse_sub_links(&text);
            json!({ "ok": true, "count": nodes.len(), "nodes": nodes.into_iter().take(200).collect::<Vec<_>>() })
        }
        Ok(Err(e)) => json!({ "ok": false, "error": e.to_string() }),
        Err(_) => json!({ "ok": false, "error": "订阅请求超时（20 秒）" }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aes_envelope_roundtrip() {
        let obj = json!({ "type": 2, "userName": "a@b.c", "password": "secret" });
        let enc = pioneer_encrypt(&obj);
        let dec = pioneer_decrypt(&enc).unwrap();
        let back: Value = serde_json::from_str(&dec).unwrap();
        assert_eq!(back, obj);
    }

    #[test]
    fn trojan_hash_known_vector() {
        // SHA-224 of "" is a published test vector.
        assert_eq!(
            trojan_hash(""),
            "d14a028c2a3a2bc9476102bb288234c415a2b01f828ea62ac5b3e42f"
        );
        assert_eq!(trojan_hash("password").len(), 56);
    }

    #[test]
    fn extract_trojan_link() {
        let data = json!({ "node": "trojan://p%40ssw0rd@node.example.com:443?sni=example.com#%E5%8F%B0%E6%B9%BE" });
        let info = extract_node(&data, 1);
        assert_eq!(info["protocol"], "trojan");
        assert_eq!(info["host"], "node.example.com");
        assert_eq!(info["port"], 443);
        let t = extract_trojan(&data, &info).unwrap();
        assert_eq!(t.host, "node.example.com");
        assert_eq!(t.password, "p@ssw0rd");
        assert_eq!(t.sni, "example.com");
    }

    #[test]
    fn sub_links_parse() {
        let b64 = base64::engine::general_purpose::STANDARD.encode(
            "trojan://pw@a.example.com:443#TW\nss://abc@b.example.com:8388#HK\n",
        );
        let nodes = parse_sub_links(&b64);
        assert_eq!(nodes.len(), 2);
        assert_eq!(nodes[0]["scheme"], "trojan");
        assert_eq!(nodes[0]["name"], "TW");
        assert_eq!(nodes[1]["name"], "HK");
    }

    #[test]
    fn tcp_probe_unreachable_is_honest() {
        // 127.0.0.1:1 is (almost certainly) closed: must report unreachable.
        let r = tcp_probe("127.0.0.1", 1, 2000);
        assert_eq!(r["reachable"], false);
        assert_eq!(r["ok"], false);
    }
}
