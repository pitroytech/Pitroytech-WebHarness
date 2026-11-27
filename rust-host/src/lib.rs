//! Pitroytech WebHarness Host v3.1 (`pitroytech-web-harness-host`)
//!
//! Standalone, zero-coupling Tauri v2 + WebView2 multi-agent reverse-engineering,
//! virtualized scroll sweep, headless clipboard capture & Tampermonkey userscript sandbox host.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{IpAddr, TcpListener, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::webview::{NewWindowFeatures, NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Position,
    Rect, Size, Url, WebviewUrl,
};

pub const HOST_WINDOW: &str = "web-harness-host";
pub const SDK_VERSION: &str = "3.1.0";
const PRELOAD_JS: &str = include_str!("../../web-harness/harness_preload.js");

/// Trusted AI Chat & Search sites where `profile: "auto"` may inherit a configured account slot
/// when an external `AccountSlotResolver` is supplied.
pub const DEFAULT_TRUSTED_AUTO_DOMAINS: &[&str] = &[
    "chatgpt.com",
    "chat.openai.com",
    "claude.ai",
    "gemini.google.com",
    "grok.com",
    "perplexity.ai",
    "copilot.microsoft.com",
    "chat.deepseek.com",
    "deepseek.com",
    "chat.qwen.ai",
    "qwen.ai",
    "lmarena.ai",
    "arena.ai",
    "poe.com",
    "google.com",
];

/// High-risk Anti-Bot / E-Commerce / Social / Financial domains (RED TIER).
pub const RED_ANTIBOT_DOMAINS: &[&str] = &[
    "taobao.com",
    "tmall.com",
    "1688.com",
    "jd.com",
    "pinduoduo.com",
    "yangkeduo.com",
    "shopee.vn",
    "shopee.com",
    "lazada.vn",
    "lazada.com",
    "amazon.com",
    "linkedin.com",
    "facebook.com",
    "messenger.com",
    "instagram.com",
    "tiktok.com",
    "paypal.com",
    "binance.com",
    "coinbase.com",
    "stripe.com",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SiteRiskTier {
    TrustedAuto,
    RedAntiBot,
    NeutralUnknown,
}

#[derive(Debug, Clone)]
pub struct SeedCookie {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub path: String,
}

#[derive(Debug, Clone)]
pub struct ResolvedProfile {
    pub description: String,
    pub data_dir: PathBuf,
    pub seed_cookies: Vec<SeedCookie>,
}

/// Optional hook allowing host applications with multi-account vaults to resolve `profile: "auto"`
/// or named slots on `TrustedAuto` domains.
pub trait AccountSlotResolver: Send + Sync + 'static {
    fn resolve_slot(&self, root_site: &str, requested_mode: &str) -> Option<ResolvedProfile>;
    fn discover_urls(&self, _domain_filter: &str) -> Vec<Value> {
        Vec::new()
    }
}

#[derive(Clone)]
pub struct HarnessHostConfig {
    /// Directory where `web-harness.json` and default `browser/` profiles are stored.
    pub data_dir: PathBuf,
    /// Additional internal localhost ports that `GM_xmlhttpRequest` must never access.
    pub protected_ports: Vec<u16>,
    /// Optional custom account/session resolver.
    pub account_resolver: Option<Arc<dyn AccountSlotResolver>>,
}

impl HarnessHostConfig {
    pub fn default_for_app(app_folder_name: &str) -> Self {
        let base = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local").join("share")))
            .unwrap_or_else(std::env::temp_dir);
        Self {
            data_dir: base.join(app_folder_name),
            protected_ports: vec![45788, 45789, 45790, 45791, 45792],
            account_resolver: None,
        }
    }
}

pub fn classify_domain_risk(host_or_url: &str) -> SiteRiskTier {
    let host = extract_root_site(host_or_url).unwrap_or_else(|| {
        host_or_url
            .trim()
            .trim_start_matches("www.")
            .to_ascii_lowercase()
    });
    if RED_ANTIBOT_DOMAINS
        .iter()
        .any(|d| host == *d || host.ends_with(&format!(".{d}")))
    {
        return SiteRiskTier::RedAntiBot;
    }
    if DEFAULT_TRUSTED_AUTO_DOMAINS
        .iter()
        .any(|d| host == *d || host.ends_with(&format!(".{d}")))
    {
        return SiteRiskTier::TrustedAuto;
    }
    SiteRiskTier::NeutralUnknown
}

struct TabInfo {
    tab_id: String,
    owner_ns: String,
    label: String,
    profile_mode: String,
    stealth_passive: bool,
    created_at: u64,
    last_url: String,
    persistent_scripts: Vec<(String, Value)>,
}

struct HarnessRegistry {
    tabs: HashMap<String, TabInfo>,
    active_label: String,
    visible: bool,
    width: u32,
    height: u32,
}

static REGISTRY: OnceLock<Mutex<HarnessRegistry>> = OnceLock::new();
static HOST_CFG: OnceLock<HarnessHostConfig> = OnceLock::new();
static HOST_LOCK: Mutex<()> = Mutex::new(());
static REQ_SEQ: AtomicU64 = AtomicU64::new(1);
static TOKEN_SEQ: AtomicU64 = AtomicU64::new(1);
static PUMP_STARTED: AtomicBool = AtomicBool::new(false);
static HARNESS_PORT: AtomicU16 = AtomicU16::new(0);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn generate_session_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    let seq = TOKEN_SEQ.fetch_add(1, Ordering::Relaxed) as u128;
    let addr = (&seq as *const u128 as usize) as u128;
    let mixed = nanos ^ (pid << 32) ^ (addr << 13) ^ seq.wrapping_mul(0x9E37_79B9_7F4A_7C15);
    format!("wh_{:016x}_{}", mixed as u64, now_ms())
}

fn phys_rect(x: i32, y: i32, w: u32, h: u32) -> Rect {
    Rect {
        position: Position::Physical(PhysicalPosition::new(x, y)),
        size: Size::Physical(PhysicalSize::new(w, h)),
    }
}

fn registry() -> &'static Mutex<HarnessRegistry> {
    REGISTRY.get_or_init(|| {
        Mutex::new(HarnessRegistry {
            tabs: HashMap::new(),
            active_label: String::new(),
            visible: false,
            width: 1440,
            height: 900,
        })
    })
}

pub fn sanitize_tab_id(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .take(48)
        .collect();
    if cleaned.is_empty() {
        "main".to_string()
    } else {
        cleaned
    }
}

pub fn sanitize_namespace(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .take(20)
        .collect();
    if cleaned.is_empty() {
        "default".to_string()
    } else {
        cleaned
    }
}

pub fn qualify_tab_id(ns: &str, raw_tab: &str) -> String {
    let trim_tab = raw_tab.trim();
    if trim_tab.starts_with("wh-") || trim_tab.starts_with("eng-") {
        return trim_tab.to_string();
    }
    let clean_ns = sanitize_namespace(ns);
    let clean_tab = sanitize_tab_id(trim_tab);
    if clean_ns == "default" {
        clean_tab
    } else {
        let prefix = format!("{clean_ns}__");
        if clean_tab.starts_with(&prefix) {
            clean_tab
        } else {
            sanitize_tab_id(&format!("{prefix}{clean_tab}"))
        }
    }
}

pub fn extract_root_site(url_str: &str) -> Option<String> {
    let u = Url::parse(url_str).ok()?;
    let host = u.host_str()?.trim().to_ascii_lowercase();
    let stripped = host.strip_prefix("www.").unwrap_or(&host);
    if stripped.is_empty() {
        None
    } else {
        Some(stripped.to_string())
    }
}

pub fn validate_gm_xhr_url(
    url_str: &str,
    allow_local_ports: &[u16],
    blocked_internal_ports: &[u16],
) -> Result<Url, String> {
    let parsed = Url::parse(url_str).map_err(|e| format!("Invalid URL: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => return Err(format!("Unsupported URL scheme: {other}")),
    }
    let host = parsed.host_str().ok_or("Missing host")?;
    let port = parsed.port_or_known_default().unwrap_or(80);
    if blocked_internal_ports.contains(&port) {
        return Err(format!("Port {port} is a protected internal host port"));
    }

    let lower = host.to_ascii_lowercase();
    let is_explicitly_allowed_local = allow_local_ports.contains(&port)
        && (lower == "localhost" || lower == "127.0.0.1" || lower == "::1");
    if is_explicitly_allowed_local {
        return Ok(parsed);
    }

    if lower == "localhost" || lower.ends_with(".local") || lower.ends_with(".localhost") {
        return Err(format!(
            "Blocked local host '{host}:{port}' (pass --allow-local-ports {port} if calling a local LLM/dev server)"
        ));
    }
    let addrs = (host, port)
        .to_socket_addrs()
        .map_err(|e| format!("DNS resolution failed: {e}"))?;
    let mut any = false;
    for sock in addrs {
        any = true;
        if is_non_public_ip(&sock.ip()) {
            return Err(format!("Blocked non-public IP {}", sock.ip()));
        }
    }
    if !any {
        return Err("No resolved IP addresses".into());
    }
    Ok(parsed)
}

fn is_non_public_ip(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64)
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

fn build_compiled_userscript_call(opts: &Value, raw_code: &str, script_id: &str) -> String {
    let mut slim_opts = opts.clone();
    if let Some(obj) = slim_opts.as_object_mut() {
        obj.insert("scriptId".into(), json!(script_id));
    }
    let safe_sid: String = script_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    format!(
        "return await window.__PMS_HARNESS__.executeCompiledUserscript({slim_opts}, function(window, unsafeWindow, setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame, MutationObserver, GM_getValue, GM_setValue, GM_deleteValue, GM_listValues, GM_addValueChangeListener, GM_removeValueChangeListener, GM_addStyle, GM_addElement, GM_registerMenuCommand, GM_openInTab, GM_notification, GM_setClipboard, GM_xmlhttpRequest, GM, GM_info, exportFunction, cloneInto, confirm, alert) {{\n{raw_code}\n//# sourceURL=pms-userscript-{safe_sid}.user.js\n}});"
    )
}

pub fn start(app: AppHandle, data_dir: &Path) -> Result<u16, String> {
    start_with_config(
        app,
        HarnessHostConfig {
            data_dir: data_dir.to_path_buf(),
            protected_ports: vec![45788, 45789, 45790, 45791, 45792],
            account_resolver: None,
        },
    )
}

pub fn start_with_config(app: AppHandle, cfg: HarnessHostConfig) -> Result<u16, String> {
    let _ = HOST_CFG.set(cfg.clone());
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    HARNESS_PORT.store(port, Ordering::SeqCst);
    let token = generate_session_token();
    std::fs::create_dir_all(&cfg.data_dir).map_err(|e| e.to_string())?;
    let info = json!({
        "port": port,
        "token": token,
        "pid": std::process::id(),
        "version": app.package_info().version.to_string(),
        "sdkVersion": SDK_VERSION,
        "updatedAt": now_ms(),
    });
    std::fs::write(cfg.data_dir.join("web-harness.json"), info.to_string())
        .map_err(|e| e.to_string())?;

    if !PUMP_STARTED.swap(true, Ordering::SeqCst) {
        start_gm_xhr_pump(app.clone());
    }

    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let app_clone = app.clone();
            let token_clone = token.clone();
            std::thread::spawn(move || {
                let _ = serve_client(&app_clone, &token_clone, stream);
            });
        }
    });
    Ok(port)
}

fn host_config() -> HarnessHostConfig {
    HOST_CFG
        .get()
        .cloned()
        .unwrap_or_else(|| HarnessHostConfig::default_for_app("Pitroytech WebHarness"))
}

fn protected_internal_ports() -> Vec<u16> {
    let mut out = vec![HARNESS_PORT.load(Ordering::Relaxed)];
    out.extend(host_config().protected_ports);
    out
}

fn start_gm_xhr_pump(app: AppHandle) {
    std::thread::spawn(move || {
        let client = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::limited(5))
            .build()
            .ok();
        loop {
            std::thread::sleep(Duration::from_millis(120));
            let labels: Vec<String> = {
                let reg = registry().lock().unwrap_or_else(|p| p.into_inner());
                reg.tabs
                    .values()
                    .filter(|t| !t.stealth_passive)
                    .map(|t| t.label.clone())
                    .collect()
            };
            if labels.is_empty() {
                continue;
            }
            let Some(ref http) = client else { continue };
            for label in labels {
                let Some(wv) = app.get_webview(&label) else { continue };
                let Ok(val) = eval_raw(
                    &wv,
                    "(function(){return window.__PMS_HARNESS__&&window.__PMS_HARNESS__.drainGmXhrQueue?window.__PMS_HARNESS__.drainGmXhrQueue():[];})()",
                    Duration::from_millis(1500),
                ) else {
                    continue;
                };
                let Some(items) = val.as_array() else { continue };
                for item in items.clone() {
                    let xhr_id = item.get("xhrId").and_then(Value::as_str).unwrap_or("").to_string();
                    if xhr_id.is_empty() {
                        continue;
                    }
                    let http_clone = http.clone();
                    let wv_clone = wv.clone();
                    let blocked = protected_internal_ports();
                    std::thread::spawn(move || {
                        execute_gm_xhr_into_webview(&http_clone, &wv_clone, &xhr_id, &item, &blocked);
                    });
                }
            }
        }
    });
}

fn execute_gm_xhr_into_webview(
    http: &reqwest::blocking::Client,
    wv: &tauri::Webview,
    xhr_id: &str,
    req: &Value,
    blocked_ports: &[u16],
) {
    let url_str = req.get("url").and_then(Value::as_str).unwrap_or("");
    let allow_ports: Vec<u16> = req
        .get("allowLocalPorts")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_u64)
                .filter_map(|n| u16::try_from(n).ok())
                .collect()
        })
        .unwrap_or_default();

    let parsed = match validate_gm_xhr_url(url_str, &allow_ports, blocked_ports) {
        Ok(u) => u,
        Err(e) => {
            let js = format!(
                "if(window.__PMS_HARNESS__)window.__PMS_HARNESS__.resolveGmXhr({},{});",
                serde_json::to_string(xhr_id).unwrap_or_default(),
                json!({ "error": e })
            );
            let _ = wv.eval(&js);
            return;
        }
    };

    let method_str = req.get("method").and_then(Value::as_str).unwrap_or("GET");
    let method = reqwest::Method::from_bytes(method_str.as_bytes()).unwrap_or(reqwest::Method::GET);
    let timeout_ms = req
        .get("timeoutMs")
        .and_then(Value::as_u64)
        .unwrap_or(20_000)
        .clamp(500, 60_000);
    let want_stream = req.get("stream").and_then(Value::as_bool).unwrap_or(false);

    let mut builder = http.request(method, parsed).timeout(Duration::from_millis(timeout_ms));
    if let Some(hdrs) = req.get("headers").and_then(Value::as_object) {
        for (k, v) in hdrs {
            if let Some(vs) = v.as_str() {
                builder = builder.header(k.as_str(), vs);
            }
        }
    }
    if let Some(body) = req.get("body").and_then(Value::as_str) {
        builder = builder.body(body.to_string());
    }

    match builder.send() {
        Ok(mut resp) => {
            let status = resp.status().as_u16();
            let status_text = resp.status().canonical_reason().unwrap_or("").to_string();
            let final_url = resp.url().to_string();
            let ct = resp
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_string();
            let is_sse = ct.to_ascii_lowercase().contains("event-stream");
            let mut headers_lines = Vec::new();
            for (k, v) in resp.headers() {
                if let Ok(s) = v.to_str() {
                    headers_lines.push(format!("{}: {}", k.as_str(), s));
                }
            }

            let mut full_text = String::new();
            let mut chunk_buf = [0u8; 4096];
            let mut total_read = 0usize;

            loop {
                match resp.read(&mut chunk_buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        total_read += n;
                        let piece = String::from_utf8_lossy(&chunk_buf[..n]).to_string();
                        full_text.push_str(&piece);
                        if want_stream || is_sse {
                            let prog = json!({
                                "status": status,
                                "finalUrl": final_url,
                                "chunk": piece,
                            });
                            let js = format!(
                                "if(window.__PMS_HARNESS__)window.__PMS_HARNESS__.progressGmXhr({},{});",
                                serde_json::to_string(xhr_id).unwrap_or_default(),
                                prog
                            );
                            let _ = wv.eval(&js);
                        }
                        if total_read >= 2 * 1024 * 1024 {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }

            let done_payload = json!({
                "status": status,
                "statusText": status_text,
                "finalUrl": final_url,
                "headersText": headers_lines.join("\r\n"),
                "body": full_text,
            });
            let js = format!(
                "if(window.__PMS_HARNESS__)window.__PMS_HARNESS__.resolveGmXhr({},{});",
                serde_json::to_string(xhr_id).unwrap_or_default(),
                done_payload
            );
            let _ = wv.eval(&js);
        }
        Err(e) => {
            let js = format!(
                "if(window.__PMS_HARNESS__)window.__PMS_HARNESS__.resolveGmXhr({},{});",
                serde_json::to_string(xhr_id).unwrap_or_default(),
                json!({ "error": e.to_string() })
            );
            let _ = wv.eval(&js);
        }
    }
}

struct HttpReq {
    method: String,
    path: String,
    token: String,
    body: Value,
}

fn read_http_req(stream: &mut TcpStream) -> Result<HttpReq, String> {
    stream.set_read_timeout(Some(Duration::from_secs(20))).ok();
    let mut buf = Vec::new();
    let mut chunk = [0u8; 8192];
    let head_end = loop {
        let n = stream.read(&mut chunk).map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("connection closed".into());
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
        if buf.len() > 64 * 1024 {
            return Err("HTTP header too large".into());
        }
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let mut lines = head.lines();
    let mut first = lines.next().unwrap_or("").split_whitespace();
    let method = first.next().unwrap_or("").to_string();
    let raw_target = first.next().unwrap_or("/").to_string();
    let path = raw_target
        .split_once('?')
        .map(|(p, _)| p.to_string())
        .unwrap_or(raw_target);

    let mut content_len = 0usize;
    let mut token = String::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            match k.trim().to_ascii_lowercase().as_str() {
                "content-length" => content_len = v.trim().parse().unwrap_or(0),
                "x-pms-harness-token" => token = v.trim().to_string(),
                _ => {}
            }
        }
    }
    if content_len > 8 * 1024 * 1024 {
        return Err("Payload exceeds 8 MB limit".into());
    }
    let mut body_bytes = buf[head_end + 4..].to_vec();
    while body_bytes.len() < content_len {
        let n = stream.read(&mut chunk).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        body_bytes.extend_from_slice(&chunk[..n]);
    }
    let body = if body_bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&body_bytes[..content_len.min(body_bytes.len())])
            .map_err(|e| format!("Invalid JSON body: {e}"))?
    };
    Ok(HttpReq {
        method,
        path,
        token,
        body,
    })
}

fn write_http_json(stream: &mut TcpStream, status: &str, val: &Value) -> std::io::Result<()> {
    let s = val.to_string();
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{s}",
        s.len()
    )
}

fn serve_client(app: &AppHandle, expected_token: &str, mut stream: TcpStream) -> std::io::Result<()> {
    let req = match read_http_req(&mut stream) {
        Ok(r) => r,
        Err(e) => return write_http_json(&mut stream, "400 Bad Request", &json!({ "ok": false, "error": e })),
    };
    if req.token != expected_token {
        return write_http_json(
            &mut stream,
            "403 Forbidden",
            &json!({ "ok": false, "error": "Invalid or missing x-pms-harness-token" }),
        );
    }
    match handle_route(app, &req) {
        Ok(res) => write_http_json(&mut stream, "200 OK", &res),
        Err(err) => write_http_json(
            &mut stream,
            "500 Internal Server Error",
            &json!({ "ok": false, "error": err }),
        ),
    }
}

#[cfg(target_os = "windows")]
fn apply_stealth_or_visible_win32(window: &tauri::Window, visible: bool) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetWindowLongW, GWL_EXSTYLE, WS_EX_APPWINDOW, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW,
    };
    let Ok(raw_hwnd) = window.hwnd() else { return };
    let hwnd = HWND(raw_hwnd.0);
    unsafe {
        let cur = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        let next = if visible {
            (cur & !(WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0)) | WS_EX_APPWINDOW.0
        } else {
            (cur & !WS_EX_APPWINDOW.0) | WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0
        };
        let _ = SetWindowLongW(hwnd, GWL_EXSTYLE, next as i32);
    }
}

fn ensure_host_window(app: &AppHandle, visible: bool, width: u32, height: u32) -> Result<tauri::Window, String> {
    let _guard = HOST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let w = width.clamp(360, 2880);
    let h = height.clamp(360, 1800);

    if let Some(existing) = app.get_window(HOST_WINDOW) {
        let _ = existing.set_size(Size::Logical(LogicalSize::new(w as f64, h as f64)));
        update_host_visibility(&existing, visible)?;
        let mut reg = registry().lock().unwrap_or_else(|p| p.into_inner());
        reg.visible = visible;
        reg.width = w;
        reg.height = h;
        return Ok(existing);
    }

    let mut builder = tauri::window::WindowBuilder::new(app, HOST_WINDOW)
        .title("Pitroytech WebHarness v3.1 — Live DOM & Userscript Inspector")
        .inner_size(w as f64, h as f64)
        .min_inner_size(360.0, 360.0)
        .skip_taskbar(!visible)
        .focused(visible)
        .visible(true);

    if visible {
        builder = builder.center();
    } else {
        builder = builder.position(-16000.0, -16000.0);
    }
    let window = builder.build().map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    apply_stealth_or_visible_win32(&window, visible);

    let win_clone = window.clone();
    window.on_window_event(move |ev| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = ev {
            let has_tabs = !registry()
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .tabs
                .is_empty();
            if has_tabs {
                api.prevent_close();
                let _ = update_host_visibility(&win_clone, false);
                registry().lock().unwrap_or_else(|p| p.into_inner()).visible = false;
            }
        }
    });

    let mut reg = registry().lock().unwrap_or_else(|p| p.into_inner());
    reg.visible = visible;
    reg.width = w;
    reg.height = h;
    Ok(window)
}

fn update_host_visibility(window: &tauri::Window, visible: bool) -> Result<(), String> {
    let _ = window.set_skip_taskbar(!visible);
    #[cfg(target_os = "windows")]
    apply_stealth_or_visible_win32(window, visible);

    if visible {
        let _ = window.center();
        let _ = window.show();
        let _ = window.set_focus();
    } else {
        let _ = window.set_position(Position::Logical(LogicalPosition::new(-16000.0, -16000.0)));
    }
    Ok(())
}

fn resolve_profile_dir_checked(
    url_str: &str,
    profile_mode: &str,
    tab_id: &str,
    ack_antibot: bool,
) -> Result<(String, PathBuf, Vec<SeedCookie>), String> {
    let cfg = host_config();
    let browser_root = cfg.data_dir.join("browser");
    let mode = profile_mode.trim();
    let risk = classify_domain_risk(url_str);
    let root_site = extract_root_site(url_str).unwrap_or_else(|| sanitize_tab_id(tab_id));

    if mode.eq_ignore_ascii_case("isolated") {
        return Ok((
            "isolated".into(),
            browser_root.join("harness-isolated").join(tab_id),
            Vec::new(),
        ));
    }

    if let Some(burner_raw) = mode.strip_prefix("burner:") {
        let burner = sanitize_tab_id(burner_raw);
        return Ok((
            format!("burner:{burner}"),
            browser_root.join("harness-burners").join(burner),
            Vec::new(),
        ));
    }

    if risk == SiteRiskTier::RedAntiBot && !ack_antibot {
        return Err(format!(
            "ANTI_BOT_GUARD: '{}' belongs to the RED High-Risk Anti-Bot / E-Commerce / Financial tier. \
             STOP and warn the user BEFORE running on their main account! \
             Use `--profile isolated` (logged-out), `--profile burner:<name>` (secondary burner account), \
             or offline HTML fixtures instead.",
            root_site
        ));
    }

    if mode.is_empty() || mode.eq_ignore_ascii_case("auto") {
        if risk == SiteRiskTier::TrustedAuto {
            if let Some(ref resolver) = cfg.account_resolver {
                if let Some(res) = resolver.resolve_slot(&root_site, "auto") {
                    return Ok((res.description, res.data_dir, res.seed_cookies));
                }
            }
            return Ok(("trusted-shared".into(), browser_root, Vec::new()));
        }
        let iso_name = sanitize_tab_id(&root_site);
        return Ok((
            format!("isolated:{iso_name}"),
            browser_root.join("harness-isolated").join(iso_name),
            Vec::new(),
        ));
    }

    if mode.eq_ignore_ascii_case("shared") {
        return Ok(("shared".into(), browser_root, Vec::new()));
    }

    if let Some(ref resolver) = cfg.account_resolver {
        if let Some(res) = resolver.resolve_slot(&root_site, mode) {
            return Ok((res.description, res.data_dir, res.seed_cookies));
        }
    }

    Ok((
        format!("isolated:{}", sanitize_tab_id(mode)),
        browser_root.join("harness-isolated").join(sanitize_tab_id(mode)),
        Vec::new(),
    ))
}

fn popup_allow_same_webview() -> NewWindowResponse<tauri::Wry> {
    NewWindowResponse::Allow
}

fn resolve_webview_for_tab(
    app: &AppHandle,
    ns: &str,
    tab_or_label: &str,
) -> Result<(String, tauri::Webview), String> {
    let clean = tab_or_label.trim();
    let qualified = qualify_tab_id(ns, clean);
    let candidate_label = if qualified.starts_with("wh-") || qualified.starts_with("eng-") {
        qualified.clone()
    } else {
        format!("wh-{qualified}")
    };
    if let Some(wv) = app.get_webview(&candidate_label) {
        return Ok((candidate_label, wv));
    }
    let raw_id = sanitize_tab_id(clean);
    let fallback_label = format!("wh-{raw_id}");
    if fallback_label != candidate_label {
        if let Some(wv) = app.get_webview(&fallback_label) {
            return Ok((fallback_label, wv));
        }
    }
    Err(format!(
        "Tab '{}' (ns='{}') is not open. Call `open <url> --tab {}` (or pass `--url <url>` for auto-reopen).",
        tab_or_label,
        sanitize_namespace(ns),
        raw_id
    ))
}

fn eval_raw(wv: &tauri::Webview, js: &str, timeout: Duration) -> Result<Value, String> {
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    wv.eval_with_callback(js.to_string(), move |res| {
        let _ = tx.send(res);
    })
    .map_err(|e| e.to_string())?;
    let raw = rx
        .recv_timeout(timeout)
        .map_err(|_| format!("JS eval timed out after {}ms", timeout.as_millis()))?;
    Ok(serde_json::from_str(&raw).unwrap_or(Value::String(raw)))
}

fn ensure_preload_present(wv: &tauri::Webview) -> Result<(), String> {
    let check_js = format!(
        "Boolean(window.__PMS_HARNESS__ && window.__PMS_HARNESS__.version === '{}')",
        SDK_VERSION
    );
    let has = eval_raw(wv, &check_js, Duration::from_secs(5))?;
    if has == Value::Bool(true) {
        return Ok(());
    }
    wv.eval(PRELOAD_JS).map_err(|e| e.to_string())?;
    std::thread::sleep(Duration::from_millis(40));
    Ok(())
}

fn eval_async_in_tab(wv: &tauri::Webview, body_code: &str, timeout_ms: u64) -> Result<Value, String> {
    ensure_preload_present(wv)?;
    let req_id = format!("req_{}_{}", REQ_SEQ.fetch_add(1, Ordering::Relaxed), now_ms());
    let start_js = format!(
        "window.__PMS_HARNESS__.registerAsyncTask({}, async function() {{\n{}\n}})",
        serde_json::to_string(&req_id).unwrap_or_default(),
        body_code
    );
    let _ = eval_raw(wv, &start_js, Duration::from_secs(5))?;

    let deadline = Instant::now() + Duration::from_millis(timeout_ms.clamp(200, 90_000));
    let poll_js = format!(
        "window.__PMS_HARNESS__.takeAsyncEval({})",
        serde_json::to_string(&req_id).unwrap_or_default()
    );
    loop {
        let res = eval_raw(wv, &poll_js, Duration::from_secs(5))?;
        if res.get("done").and_then(Value::as_bool) == Some(true) {
            if res.get("ok").and_then(Value::as_bool) == Some(true) {
                return Ok(res.get("value").cloned().unwrap_or(Value::Null));
            }
            let err = res
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("Async evaluation error");
            let stack = res.get("stack").and_then(Value::as_str).unwrap_or("");
            return Err(if stack.is_empty() {
                err.to_string()
            } else {
                format!("{err}\n{stack}")
            });
        }
        if Instant::now() >= deadline {
            return Err(format!("Async JS evaluation timed out after {timeout_ms}ms"));
        }
        std::thread::sleep(Duration::from_millis(65));
    }
}

fn layout_tabs_in_host(app: &AppHandle, active_label: &str) {
    let Some(window) = app.get_window(HOST_WINDOW) else { return };
    let scale = window.scale_factor().unwrap_or(1.0).max(1.0);
    let (cfg_w, cfg_h, labels) = {
        let mut reg = registry().lock().unwrap_or_else(|p| p.into_inner());
        if !active_label.is_empty() {
            reg.active_label = active_label.to_string();
        }
        (
            reg.width,
            reg.height,
            reg.tabs.values().map(|t| t.label.clone()).collect::<Vec<_>>(),
        )
    };
    let raw = window
        .inner_size()
        .unwrap_or(PhysicalSize::new((cfg_w as f64 * scale) as u32, (cfg_h as f64 * scale) as u32));
    let w = raw.width.max(360);
    let h = raw.height.max(360);
    let parked_x = -((w as i32) + 800);

    for lbl in labels {
        if let Some(wv) = app.get_webview(&lbl) {
            let x = if lbl == active_label { 0 } else { parked_x };
            let _ = wv.set_bounds(phys_rect(x, 0, w, h));
            let _ = wv.show();
        }
    }
}

fn str_opt(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn ns_from_body(body: &Value) -> String {
    sanitize_namespace(&str_opt(body, "ns").unwrap_or_else(|| "default".into()))
}

fn handle_route(app: &AppHandle, req: &HttpReq) -> Result<Value, String> {
    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/ping") => {
            let reg = registry().lock().unwrap_or_else(|p| p.into_inner());
            let tabs: Vec<Value> = reg
                .tabs
                .values()
                .map(|t| {
                    json!({
                        "tabId": t.tab_id,
                        "ns": t.owner_ns,
                        "label": t.label,
                        "profile": t.profile_mode,
                        "stealthPassive": t.stealth_passive,
                        "lastUrl": t.last_url,
                        "createdAt": t.created_at,
                    })
                })
                .collect();
            Ok(json!({
                "ok": true,
                "pid": std::process::id(),
                "version": app.package_info().version.to_string(),
                "sdkVersion": SDK_VERSION,
                "hostVisible": reg.visible,
                "viewport": { "width": reg.width, "height": reg.height },
                "tabs": tabs,
            }))
        }

        ("GET", "/tabs") | ("POST", "/tabs") => {
            let filter_ns = str_opt(&req.body, "ns").map(|s| sanitize_namespace(&s));
            let reg = registry().lock().unwrap_or_else(|p| p.into_inner());
            let mut list: Vec<Value> = Vec::new();
            for t in reg.tabs.values() {
                if let Some(ref fns) = filter_ns {
                    if &t.owner_ns != fns {
                        continue;
                    }
                }
                let live_meta = app
                    .get_webview(&t.label)
                    .and_then(|wv| {
                        eval_raw(
                            &wv,
                            "({url: location.href, title: document.title, readyState: document.readyState, viewport: {width: window.innerWidth, height: window.innerHeight}})",
                            Duration::from_secs(2),
                        )
                        .ok()
                    })
                    .unwrap_or(Value::Null);
                list.push(json!({
                    "kind": "harness",
                    "tabId": t.tab_id,
                    "ns": t.owner_ns,
                    "label": t.label,
                    "profile": t.profile_mode,
                    "stealthPassive": t.stealth_passive,
                    "live": live_meta,
                }));
            }
            Ok(json!({ "ok": true, "tabs": list }))
        }

        ("POST", "/discover-urls") => {
            let domain = str_opt(&req.body, "domain").unwrap_or_default();
            let urls = host_config()
                .account_resolver
                .map(|r| r.discover_urls(&domain))
                .unwrap_or_default();
            Ok(json!({ "ok": true, "domain": domain, "count": urls.len(), "items": urls }))
        }

        ("POST", "/window") | ("POST", "/viewport") => {
            let (cur_vis, cur_w, cur_h, cur_active) = {
                let reg = registry().lock().unwrap_or_else(|p| p.into_inner());
                (reg.visible, reg.width, reg.height, reg.active_label.clone())
            };
            let vis = req.body.get("visible").and_then(Value::as_bool).unwrap_or(cur_vis);
            let w = req
                .body
                .get("width")
                .and_then(Value::as_u64)
                .map(|n| n as u32)
                .unwrap_or(cur_w)
                .clamp(360, 2880);
            let h = req
                .body
                .get("height")
                .and_then(Value::as_u64)
                .map(|n| n as u32)
                .unwrap_or(cur_h)
                .clamp(360, 1800);
            let _ = ensure_host_window(app, vis, w, h)?;

            let ns = ns_from_body(&req.body);
            let target_lbl = if let Some(raw_tab) = str_opt(&req.body, "tabId") {
                resolve_webview_for_tab(app, &ns, &raw_tab)
                    .map(|(lbl, _)| lbl)
                    .unwrap_or(cur_active)
            } else {
                cur_active
            };
            layout_tabs_in_host(app, &target_lbl);
            std::thread::sleep(Duration::from_millis(120));

            let live_vp = if !target_lbl.is_empty() {
                app.get_webview(&target_lbl)
                    .and_then(|wv| {
                        eval_raw(
                            &wv,
                            "({width: window.innerWidth, height: window.innerHeight})",
                            Duration::from_secs(2),
                        )
                        .ok()
                    })
                    .unwrap_or(json!({ "width": w, "height": h }))
            } else {
                json!({ "width": w, "height": h })
            };

            Ok(json!({
                "ok": true,
                "visible": vis,
                "width": w,
                "height": h,
                "liveViewport": live_vp,
            }))
        }

        ("POST", "/open") => {
            let url_str = str_opt(&req.body, "url").ok_or("Missing `url`")?;
            let parsed_url: Url = url_str.parse().map_err(|e| format!("Invalid URL '{url_str}': {e}"))?;
            let owner_ns = ns_from_body(&req.body);
            let raw_tab = str_opt(&req.body, "tabId").unwrap_or_else(|| "main".into());
            let tab_id = qualify_tab_id(&owner_ns, &raw_tab);
            let label = format!("wh-{tab_id}");
            let ensure_only = req.body.get("ensure").and_then(Value::as_bool).unwrap_or(false);
            let profile_req = str_opt(&req.body, "profile").unwrap_or_else(|| "auto".into());
            let ack_antibot = req.body.get("ackAntiBot").and_then(Value::as_bool).unwrap_or(false);
            let stealth_passive = req.body.get("stealthPassive").and_then(Value::as_bool).unwrap_or(false);
            let wait_ready_ms = req
                .body
                .get("waitReadyMs")
                .and_then(Value::as_u64)
                .unwrap_or(18_000)
                .clamp(0, 60_000);
            let settle_ms = req
                .body
                .get("settleMs")
                .and_then(Value::as_u64)
                .unwrap_or(1400)
                .clamp(0, 10_000);
            let wait_selector = str_opt(&req.body, "waitSelector");

            let (resolved_profile_desc, data_dir, seeds) =
                resolve_profile_dir_checked(&url_str, &profile_req, &tab_id, ack_antibot)?;
            let risk_tier = match classify_domain_risk(&url_str) {
                SiteRiskTier::TrustedAuto => "trusted-auto",
                SiteRiskTier::RedAntiBot => "red-antibot",
                SiteRiskTier::NeutralUnknown => "neutral-isolated",
            };

            let (cur_vis, cur_w, cur_h) = {
                let reg = registry().lock().unwrap_or_else(|p| p.into_inner());
                (reg.visible, reg.width, reg.height)
            };
            let visible = req.body.get("visible").and_then(Value::as_bool).unwrap_or(cur_vis);
            let width = req.body.get("width").and_then(Value::as_u64).map(|n| n as u32).unwrap_or(cur_w);
            let height = req.body.get("height").and_then(Value::as_u64).map(|n| n as u32).unwrap_or(cur_h);

            let window = ensure_host_window(app, visible, width, height)?;

            if let Some(existing_wv) = app.get_webview(&label) {
                if ensure_only {
                    if let Ok(live) = eval_raw(
                        &existing_wv,
                        "({url: location.href, title: document.title, readyState: document.readyState, viewport: {width: window.innerWidth, height: window.innerHeight}})",
                        Duration::from_secs(3),
                    ) {
                        let live_url = live.get("url").and_then(Value::as_str).unwrap_or("");
                        let same_target = live_url == url_str
                            || live_url.starts_with(&url_str)
                            || (extract_root_site(live_url).is_some()
                                && extract_root_site(live_url) == extract_root_site(&url_str));
                        if same_target {
                            layout_tabs_in_host(app, &label);
                            if !stealth_passive {
                                let _ = ensure_preload_present(&existing_wv);
                            }
                            return Ok(json!({
                                "ok": true,
                                "reusedExisting": true,
                                "tabId": tab_id,
                                "ns": owner_ns,
                                "label": label,
                                "profile": resolved_profile_desc,
                                "riskTier": risk_tier,
                                "stealthPassive": stealth_passive,
                                "visible": visible,
                                "page": live,
                            }));
                        }
                    }
                }
                existing_wv.navigate(parsed_url).map_err(|e| e.to_string())?;
                layout_tabs_in_host(app, &label);
                if let Some(t) = registry().lock().unwrap_or_else(|p| p.into_inner()).tabs.get_mut(&tab_id) {
                    t.last_url = url_str.clone();
                }
            } else {
                let _ = std::fs::create_dir_all(&data_dir);
                let scale = window.scale_factor().unwrap_or(1.0).max(1.0);
                let phys_w = ((width as f64) * scale).round() as u32;
                let phys_h = ((height as f64) * scale).round() as u32;

                let tab_for_load = tab_id.clone();
                let mut builder = WebviewBuilder::new(&label, WebviewUrl::External(parsed_url))
                    .data_directory(data_dir);

                if !stealth_passive {
                    builder = builder.initialization_script(PRELOAD_JS);
                }

                builder = builder
                    .on_page_load(move |wv, payload| {
                        if payload.event() == PageLoadEvent::Finished {
                            let scripts: Vec<(String, Value)> = registry()
                                .lock()
                                .unwrap_or_else(|p| p.into_inner())
                                .tabs
                                .get(&tab_for_load)
                                .map(|t| t.persistent_scripts.clone())
                                .unwrap_or_default();
                            if !scripts.is_empty() {
                                std::thread::spawn(move || {
                                    std::thread::sleep(Duration::from_millis(220));
                                    for (sid, opts_val) in scripts {
                                        let src = opts_val.get("code").and_then(Value::as_str).unwrap_or("");
                                        let call_body = build_compiled_userscript_call(&opts_val, src, &sid);
                                        let js = format!("(async function(){{ if(window.__PMS_HARNESS__) {{ {call_body} }} }})();");
                                        let _ = wv.eval(&js);
                                    }
                                });
                            }
                        }
                    })
                    .on_new_window(|_u, _f: NewWindowFeatures| popup_allow_same_webview());

                let wv = window
                    .add_child(
                        builder,
                        Position::Physical(PhysicalPosition::new(0, 0)),
                        Size::Physical(PhysicalSize::new(phys_w.max(360), phys_h.max(360))),
                    )
                    .map_err(|e| e.to_string())?;
                // Keep IsVisible = TRUE inside the off-screen host so Chromium never throttles timers or rAF.
                let _ = wv.show();

                if !seeds.is_empty() {
                    let domain_fb = extract_root_site(&url_str).unwrap_or_default();
                    std::thread::spawn(move || {
                        use tauri::webview::cookie::Cookie;
                        std::thread::sleep(Duration::from_millis(220));
                        for sc in seeds {
                            if sc.name.trim().is_empty() {
                                continue;
                            }
                            let dom = if sc.domain.trim().is_empty() {
                                domain_fb.clone()
                            } else {
                                sc.domain.clone()
                            };
                            let mut builder = Cookie::build((sc.name, sc.value))
                                .path(if sc.path.is_empty() { "/" } else { &sc.path });
                            if !dom.is_empty() {
                                builder = builder.domain(dom);
                            }
                            let _ = wv.set_cookie(builder.build());
                        }
                    });
                }

                registry().lock().unwrap_or_else(|p| p.into_inner()).tabs.insert(
                    tab_id.clone(),
                    TabInfo {
                        tab_id: tab_id.clone(),
                        owner_ns: owner_ns.clone(),
                        label: label.clone(),
                        profile_mode: resolved_profile_desc.clone(),
                        stealth_passive,
                        created_at: now_ms(),
                        last_url: url_str.clone(),
                        persistent_scripts: Vec::new(),
                    },
                );
                layout_tabs_in_host(app, &label);
            }

            let mut final_meta = json!({});
            let mut partial_ready = false;
            if let Some(wv) = app.get_webview(&label) {
                let start = Instant::now();
                let mut became_ready = false;
                std::thread::sleep(Duration::from_millis(350));
                while start.elapsed() < Duration::from_millis(wait_ready_ms) {
                    let check_js = if let Some(ref sel) = wait_selector {
                        format!(
                            "({{readyState: document.readyState, url: location.href, title: document.title, matched: Boolean(document.querySelector({}))}})",
                            serde_json::to_string(sel).unwrap_or_default()
                        )
                    } else {
                        "({readyState: document.readyState, url: location.href, title: document.title, matched: Boolean(document.body && document.body.children.length > 0)})".to_string()
                    };
                    if let Ok(v) = eval_raw(&wv, &check_js, Duration::from_secs(3)) {
                        let rs = v.get("readyState").and_then(Value::as_str).unwrap_or("");
                        let matched = v.get("matched").and_then(Value::as_bool).unwrap_or(false);
                        let ready = (rs == "complete" || rs == "interactive") && matched;
                        final_meta = v;
                        if ready {
                            became_ready = true;
                            break;
                        }
                    }
                    std::thread::sleep(Duration::from_millis(300));
                }
                if !became_ready {
                    let committed_url = final_meta
                        .get("url")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    if committed_url.starts_with("http://") || committed_url.starts_with("https://") {
                        partial_ready = true;
                    } else if let Ok(live_url) = wv.url() {
                        let u_str = live_url.to_string();
                        if u_str.starts_with("http://") || u_str.starts_with("https://") {
                            partial_ready = true;
                            if final_meta.is_null()
                                || final_meta.as_object().map(|o| o.is_empty()).unwrap_or(true)
                            {
                                final_meta = json!({ "url": u_str, "readyState": "loading" });
                            }
                        }
                    }
                }
                if settle_ms > 0 {
                    std::thread::sleep(Duration::from_millis(settle_ms));
                }
                if !stealth_passive {
                    let _ = ensure_preload_present(&wv);
                }
                if let Ok(v) = eval_raw(
                    &wv,
                    "({url: location.href, title: document.title, readyState: document.readyState, viewport: {width: window.innerWidth, height: window.innerHeight}})",
                    Duration::from_secs(3),
                ) {
                    final_meta = v;
                }
            }

            let mut resp = json!({
                "ok": true,
                "reusedExisting": false,
                "tabId": tab_id,
                "ns": owner_ns,
                "label": label,
                "profile": resolved_profile_desc,
                "riskTier": risk_tier,
                "stealthPassive": stealth_passive,
                "visible": visible,
                "page": final_meta,
            });
            if partial_ready {
                if let Some(obj) = resp.as_object_mut() {
                    obj.insert("partialReady".into(), json!(true));
                }
            }
            Ok(resp)
        }

        ("POST", "/close") => {
            let owner_ns = ns_from_body(&req.body);
            let close_all = req.body.get("all").and_then(Value::as_bool).unwrap_or(false);
            let force_all_ns = req
                .body
                .get("forceAllNamespaces")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let target = str_opt(&req.body, "tabId").unwrap_or_else(|| "main".into());

            if close_all || target == "all" || target == "*" {
                let (closed_labels, remaining_first) = {
                    let mut reg = registry().lock().unwrap_or_else(|p| p.into_inner());
                    let mut to_close = Vec::new();
                    let mut closed_ids = Vec::new();
                    for (tid, t) in reg.tabs.iter() {
                        if force_all_ns || t.owner_ns == owner_ns {
                            to_close.push(t.label.clone());
                            closed_ids.push(tid.clone());
                        }
                    }
                    for tid in closed_ids {
                        reg.tabs.remove(&tid);
                    }
                    let next_lbl = reg.tabs.values().next().map(|t| t.label.clone());
                    if next_lbl.is_none() {
                        reg.visible = false;
                        reg.active_label.clear();
                    }
                    (to_close, next_lbl)
                };
                let closed_count = closed_labels.len();
                for lbl in closed_labels {
                    if let Some(wv) = app.get_webview(&lbl) {
                        let _ = wv.close();
                    }
                }
                if let Some(next_lbl) = remaining_first {
                    layout_tabs_in_host(app, &next_lbl);
                } else if let Some(win) = app.get_window(HOST_WINDOW) {
                    let _ = win.destroy();
                }
                return Ok(json!({
                    "ok": true,
                    "ns": if force_all_ns { "*" } else { &owner_ns },
                    "closedCount": closed_count,
                }));
            }

            let qualified = qualify_tab_id(&owner_ns, &target);
            let removed = {
                let mut reg = registry().lock().unwrap_or_else(|p| p.into_inner());
                reg.tabs
                    .remove(&qualified)
                    .or_else(|| reg.tabs.remove(&sanitize_tab_id(&target)))
            };
            if let Some(t) = removed {
                if let Some(wv) = app.get_webview(&t.label) {
                    let _ = wv.close();
                }
            }
            let remaining: Option<String> = registry()
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .tabs
                .values()
                .next()
                .map(|t| t.label.clone());
            if let Some(next_lbl) = remaining {
                layout_tabs_in_host(app, &next_lbl);
            } else if let Some(win) = app.get_window(HOST_WINDOW) {
                let _ = win.destroy();
            }
            Ok(json!({ "ok": true, "closed": qualified }))
        }

        ("POST", "/eval") => {
            let ns = ns_from_body(&req.body);
            let tab = str_opt(&req.body, "tabId").unwrap_or_else(|| "main".into());
            let js = str_opt(&req.body, "js").ok_or("Missing `js`")?;
            let wrap_mode = str_opt(&req.body, "wrapMode").unwrap_or_else(|| "auto".into());
            let await_promise = req.body.get("awaitPromise").and_then(Value::as_bool).unwrap_or(true);
            let timeout_ms = req.body.get("timeoutMs").and_then(Value::as_u64).unwrap_or(20_000);
            let (_, wv) = resolve_webview_for_tab(app, &ns, &tab)?;
            if await_promise {
                let trimmed = js.trim();
                let wrapped = match wrap_mode.as_str() {
                    "expr" => format!("return (\n{trimmed}\n);"),
                    "body" => trimmed.to_string(),
                    _ => {
                        if trimmed.starts_with("return ") {
                            trimmed.to_string()
                        } else if trimmed.starts_with('(') || !trimmed.contains('\n') {
                            format!("return (\n{trimmed}\n);")
                        } else if trimmed.contains("\nreturn ") || trimmed.contains(";return ") {
                            trimmed.to_string()
                        } else {
                            format!("return (\n{trimmed}\n);")
                        }
                    }
                };
                let val = eval_async_in_tab(&wv, &wrapped, timeout_ms)?;
                Ok(json!({ "ok": true, "result": val }))
            } else {
                let sync_js = format!(
                    "(function(){{try{{return {{ok:true,result:(function(){{ return (\n{js}\n); }})()}};}}catch(e){{return {{ok:false,error:String(e)}};}}}})()"
                );
                eval_raw(&wv, &sync_js, Duration::from_millis(timeout_ms.clamp(500, 30_000)))
            }
        }

        ("POST", "/blueprint") => {
            let ns = ns_from_body(&req.body);
            let tab = str_opt(&req.body, "tabId").unwrap_or_else(|| "main".into());
            let (_, wv) = resolve_webview_for_tab(app, &ns, &tab)?;
            let code = format!("return window.__PMS_HARNESS__.captureBlueprint({});", req.body);
            let bp = eval_async_in_tab(&wv, &code, 12_000)?;
            Ok(json!({ "ok": true, "_trust": "untrusted_web_dom", "blueprint": bp }))
        }

        ("POST", "/query") => {
            let ns = ns_from_body(&req.body);
            let tab = str_opt(&req.body, "tabId").unwrap_or_else(|| "main".into());
            let (_, wv) = resolve_webview_for_tab(app, &ns, &tab)?;
            let code = format!("return window.__PMS_HARNESS__.inspectSelector({});", req.body);
            let res = eval_async_in_tab(&wv, &code, 12_000)?;
            Ok(json!({ "ok": true, "_trust": "untrusted_web_dom", "data": res }))
        }

        ("POST", "/layout-snapshot") => {
            let ns = ns_from_body(&req.body);
            let tab = str_opt(&req.body, "tabId").unwrap_or_else(|| "main".into());
            let (_, wv) = resolve_webview_for_tab(app, &ns, &tab)?;
            let code = format!("return window.__PMS_HARNESS__.snapshotLayoutTargets({});", req.body);
            let res = eval_async_in_tab(&wv, &code, 12_000)?;
            Ok(json!({ "ok": true, "snapshot": res }))
        }

        ("POST", "/sweep") => {
            let ns = ns_from_body(&req.body);
            let tab = str_opt(&req.body, "tabId").unwrap_or_else(|| "main".into());
            let timeout_ms = req.body.get("timeoutMs").and_then(Value::as_u64).unwrap_or(45_000);
            let collector_fn_js = match str_opt(&req.body, "collectorJs") {
                Some(src) => format!("async function(el, step, key) {{\n{src}\n}}"),
                None => "null".to_string(),
            };
            let (_, wv) = resolve_webview_for_tab(app, &ns, &tab)?;
            let code = format!(
                "return await window.__PMS_HARNESS__.sweepVirtualized({}, {});",
                req.body, collector_fn_js
            );
            let res = eval_async_in_tab(&wv, &code, timeout_ms)?;
            Ok(json!({ "ok": true, "_trust": "untrusted_web_dom", "sweep": res }))
        }

        ("POST", "/clipboard") => {
            let ns = ns_from_body(&req.body);
            let tab = str_opt(&req.body, "tabId").unwrap_or_else(|| "main".into());
            let clear = req.body.get("clear").and_then(Value::as_bool).unwrap_or(false);
            let (_, wv) = resolve_webview_for_tab(app, &ns, &tab)?;
            let code = format!("return window.__PMS_HARNESS__.getClipboardLog({clear});");
            let items = eval_async_in_tab(&wv, &code, 6000)?;
            let count = items.as_array().map(|a| a.len()).unwrap_or(0);
            Ok(json!({ "ok": true, "count": count, "items": items }))
        }

        ("POST", "/mutations") => {
            let ns = ns_from_body(&req.body);
            let tab = str_opt(&req.body, "tabId").unwrap_or_else(|| "main".into());
            let duration_ms = req.body.get("durationMs").and_then(Value::as_u64).unwrap_or(2500);
            let action_fn_js = match str_opt(&req.body, "actionJs") {
                Some(act) => format!("function() {{\n{act}\n}}"),
                None => "null".to_string(),
            };
            let (_, wv) = resolve_webview_for_tab(app, &ns, &tab)?;
            let code = format!(
                "return await window.__PMS_HARNESS__.recordMutations({}, {});",
                req.body, action_fn_js
            );
            let res = eval_async_in_tab(&wv, &code, duration_ms + 6000)?;
            Ok(json!({ "ok": true, "mutations": res }))
        }

        ("POST", "/export-fixture") => {
            let ns = ns_from_body(&req.body);
            let tab = str_opt(&req.body, "tabId").unwrap_or_else(|| "main".into());
            let (_, wv) = resolve_webview_for_tab(app, &ns, &tab)?;
            let code = format!("return window.__PMS_HARNESS__.exportFixture({});", req.body);
            let fixture = eval_async_in_tab(&wv, &code, 20_000)?;
            Ok(json!({ "ok": true, "fixture": fixture }))
        }

        ("POST", "/net-log") => {
            let ns = ns_from_body(&req.body);
            let tab = str_opt(&req.body, "tabId").unwrap_or_else(|| "main".into());
            let (_, wv) = resolve_webview_for_tab(app, &ns, &tab)?;
            let include_json = req.body.get("includeJson").and_then(Value::as_bool).unwrap_or(false);
            let filter = str_opt(&req.body, "filter").unwrap_or_default();
            let code = if include_json {
                format!(
                    "return {{ requests: window.__PMS_HARNESS__.getNetLog({}), jsonPayloads: window.__PMS_HARNESS__.getJsonCache({}) }};",
                    req.body,
                    serde_json::to_string(&filter).unwrap_or_default()
                )
            } else {
                format!("return {{ requests: window.__PMS_HARNESS__.getNetLog({}) }};", req.body)
            };
            let res = eval_async_in_tab(&wv, &code, 8000)?;
            Ok(json!({ "ok": true, "net": res }))
        }

        ("POST", "/console") => {
            let ns = ns_from_body(&req.body);
            let tab = str_opt(&req.body, "tabId").unwrap_or_else(|| "main".into());
            let clear = req.body.get("clear").and_then(Value::as_bool).unwrap_or(false);
            let (_, wv) = resolve_webview_for_tab(app, &ns, &tab)?;
            let code = format!(
                "return {{ logs: window.__PMS_HARNESS__.getConsoleLog({clear}), pageErrors: window.__PMS_HARNESS__.getPageErrorLog({clear}), cspViolations: window.__PMS_HARNESS__.getCspViolations() }};"
            );
            let res = eval_async_in_tab(&wv, &code, 6000)?;
            Ok(json!({ "ok": true, "console": res }))
        }

        ("POST", "/inject") | ("POST", "/userscript/diagnose") => {
            let ns = ns_from_body(&req.body);
            let tab = str_opt(&req.body, "tabId").unwrap_or_else(|| "main".into());
            let qualified_tab = qualify_tab_id(&ns, &tab);
            let script_id = str_opt(&req.body, "scriptId").unwrap_or_else(|| "default".into());
            let raw_code = str_opt(&req.body, "code").ok_or("Missing `code`")?;
            let persist = req.body.get("persist").and_then(Value::as_bool).unwrap_or(false);
            let settle_ms = req.body.get("settleMs").and_then(Value::as_u64).unwrap_or(2400);

            if persist {
                if let Some(t) = registry()
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .tabs
                    .get_mut(&qualified_tab)
                {
                    t.persistent_scripts.retain(|(id, _)| id != &script_id);
                    let mut saved_opts = req.body.clone();
                    if let Some(obj) = saved_opts.as_object_mut() {
                        obj.insert("settleMs".into(), json!(150));
                    }
                    t.persistent_scripts.push((script_id.clone(), saved_opts));
                }
            }
            let (_, wv) = resolve_webview_for_tab(app, &ns, &tab)?;
            let pre_scroll_pad = if req.body.get("preScroll").is_some_and(|v| !v.is_null()) {
                1500
            } else {
                0
            };
            let call_body = build_compiled_userscript_call(&req.body, &raw_code, &script_id);
            let report = eval_async_in_tab(&wv, &call_body, settle_ms + pre_scroll_pad + 12_000)?;
            Ok(json!({ "ok": true, "persisted": persist, "report": report }))
        }

        ("POST", "/audit-selectors") | ("POST", "/userscript/audit-selectors") => {
            let ns = ns_from_body(&req.body);
            let tab = str_opt(&req.body, "tabId").unwrap_or_else(|| "main".into());
            let script_id = str_opt(&req.body, "scriptId").unwrap_or_else(|| "auto".into());
            let (_, wv) = resolve_webview_for_tab(app, &ns, &tab)?;
            let code = format!(
                "return window.__PMS_HARNESS__.auditSelectors({});",
                serde_json::to_string(&script_id).unwrap_or_default()
            );
            let res = eval_async_in_tab(&wv, &code, 6000)?;
            if let Some(err) = res.get("error").and_then(Value::as_str) {
                return Err(err.to_string());
            }
            Ok(json!({ "ok": true, "audit": res }))
        }

        ("POST", "/userscript/teardown") => {
            let ns = ns_from_body(&req.body);
            let tab = str_opt(&req.body, "tabId").unwrap_or_else(|| "main".into());
            let qualified_tab = qualify_tab_id(&ns, &tab);
            let script_id = str_opt(&req.body, "scriptId").unwrap_or_else(|| "auto".into());
            if let Some(t) = registry()
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .tabs
                .get_mut(&qualified_tab)
            {
                if script_id == "auto" || script_id == "default" {
                    t.persistent_scripts.clear();
                } else {
                    t.persistent_scripts.retain(|(id, _)| id != &script_id);
                }
            }
            let (_, wv) = resolve_webview_for_tab(app, &ns, &tab)?;
            let code = format!(
                "return window.__PMS_HARNESS__.teardownUserscript({});",
                serde_json::to_string(&script_id).unwrap_or_default()
            );
            let res = eval_async_in_tab(&wv, &code, 6000)?;
            Ok(json!({ "ok": true, "teardown": res }))
        }

        ("POST", "/userscript/menu") => {
            let ns = ns_from_body(&req.body);
            let tab = str_opt(&req.body, "tabId").unwrap_or_else(|| "main".into());
            let script_id = str_opt(&req.body, "scriptId").unwrap_or_else(|| "auto".into());
            let cmd = req.body.get("command").cloned().unwrap_or(json!(0));
            let (_, wv) = resolve_webview_for_tab(app, &ns, &tab)?;
            let code = format!(
                "return window.__PMS_HARNESS__.triggerMenuCommand({}, {});",
                serde_json::to_string(&script_id).unwrap_or_default(),
                cmd
            );
            let res = eval_async_in_tab(&wv, &code, 6000)?;
            Ok(json!({ "ok": true, "result": res }))
        }

        _ => Err(format!("Unknown WebHarness route: {} {}", req.method, req.path)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_tab_ids_namespaces_and_classifies_domain_risk_tiers() {
        assert_eq!(sanitize_tab_id("ChatGPT Test #1"), "chatgpt_test__1");
        assert_eq!(qualify_tab_id("default", "gpt-table"), "gpt-table");
        assert_eq!(qualify_tab_id("Opus 5.5", "gpt-table"), "opus_5_5__gpt-table");
        assert_eq!(
            qualify_tab_id("opus_5_5", "opus_5_5__gpt-table"),
            "opus_5_5__gpt-table"
        );

        assert_eq!(classify_domain_risk("https://chatgpt.com/c/123"), SiteRiskTier::TrustedAuto);
        assert_eq!(classify_domain_risk("https://item.taobao.com/item.htm?id=1"), SiteRiskTier::RedAntiBot);
        assert_eq!(classify_domain_risk("https://shopee.vn/product/1/2"), SiteRiskTier::RedAntiBot);
        assert_eq!(classify_domain_risk("https://developer.mozilla.org/en-US/"), SiteRiskTier::NeutralUnknown);
    }

    #[test]
    fn gm_xhr_validator_blocks_loopback_unless_explicitly_whitelisted_and_protects_host_ports() {
        assert!(validate_gm_xhr_url("http://127.0.0.1:11434/api/generate", &[], &[45790]).is_err());
        assert!(validate_gm_xhr_url("http://127.0.0.1:11434/api/generate", &[11434], &[45790]).is_ok());
        assert!(validate_gm_xhr_url("http://127.0.0.1:45790/ping", &[45790], &[45790]).is_err());
        assert!(validate_gm_xhr_url("file:///C:/Windows/win.ini", &[80], &[45790]).is_err());
    }
}
