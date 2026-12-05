use crate::agy_config;
use crate::config::{is_valid_plugin_id, load_config};
use crate::detector;
use crate::i18n;
use crate::marketplace;
use crate::models::{
    FileFilterSpec, RemoteInstallProgress, RemoteMarketplaceResult, APP_VERSION,
};
use crate::paths::ManagerPaths;
use crate::plugins;
use crate::storage;
use crate::storage_inventory;
use crate::supervisor;
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::hash_map::RandomState;
use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, Mutex};
use url::Url;

const EMBEDDED_HUB_HTML: &str = include_str!(concat!(env!("OUT_DIR"), "/mcp-hub.html"));
const HUB_RESOURCE_URI: &str = "ui://agy-dock/plugin-hub.html";
const MAX_HTTP_REQUEST_BYTES: usize = 16 * 1024;
const MAX_DROPPED_PACKAGE_BYTES: usize = 100 * 1024 * 1024;
const MAX_ACTIVE_STAGED_UPLOADS: usize = 16;
const STAGED_UPLOAD_TTL: Duration = Duration::from_secs(30 * 60);
static UPLOAD_SEQ: AtomicU64 = AtomicU64::new(1);

pub struct StagedPackageUpload {
    pub path: PathBuf,
    pub bytes_written: usize,
    pub created_at: Instant,
}

pub struct HubState {
    pub paths: ManagerPaths,
    pub settings_origin: String,
    pub settings_token: String,
    pub marketplace_cache: Mutex<Option<RemoteMarketplaceResult>>,
    pub remote_install_cancels: Mutex<HashMap<String, Arc<marketplace::DownloadCancelToken>>>,
    pub remote_install_progress: StdMutex<HashMap<String, RemoteInstallProgress>>,
    pub staged_uploads: Mutex<HashMap<String, StagedPackageUpload>>,
}

impl HubState {
    pub fn new(paths: ManagerPaths, settings_origin: String, settings_token: String) -> Self {
        Self {
            paths,
            settings_origin,
            settings_token,
            marketplace_cache: Mutex::new(None),
            remote_install_cancels: Mutex::new(HashMap::new()),
            remote_install_progress: StdMutex::new(HashMap::new()),
            staged_uploads: Mutex::new(HashMap::new()),
        }
    }
}

impl Drop for HubState {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.staged_uploads.try_lock() {
            for (_, staged) in guard.drain() {
                let _ = std::fs::remove_file(&staged.path);
            }
        }
    }
}

fn generate_settings_token(port: u16) -> String {
    let mut hasher = Sha256::new();
    for round in 0..4u64 {
        let rs = RandomState::new();
        let mut h = rs.build_hasher();
        h.write_u64(round);
        h.write_u32(std::process::id());
        hasher.update(h.finish().to_le_bytes());
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    hasher.update(nanos.to_le_bytes());
    hasher.update(Instant::now().elapsed().as_nanos().to_le_bytes());
    hasher.update(port.to_le_bytes());
    format!("{:x}", hasher.finalize())
}

fn read_hub_html() -> String {
    if let Ok(override_path) = std::env::var("AGY_HUB_HTML_PATH") {
        let trimmed = override_path.trim();
        if !trimmed.is_empty() {
            if let Ok(content) = std::fs::read_to_string(trimmed) {
                if !content.trim().is_empty() {
                    return content;
                }
            }
        }
    }
    EMBEDDED_HUB_HTML.to_string()
}

fn build_settings_bridge_head(
    plugin_id: &str,
    plugin_name: &str,
    version: &str,
    running: bool,
    is_dark: bool,
    settings: &Value,
) -> String {
    let init_payload = serde_json::json!({
        "pluginId": plugin_id,
        "pluginName": plugin_name,
        "version": version,
        "running": running,
        "theme": if is_dark { "dark" } else { "light" },
        "settings": settings,
    });
    let safe_init = serde_json::to_string(&init_payload)
        .unwrap_or_else(|_| "{}".to_string())
        .replace('<', "\\u003c");

    format!(
        r#"<meta charset="utf-8" />
<style id="agy-plugin-settings-host-tokens">
  :root {{
    color-scheme: light;
    --bg-canvas: #F7F8FA;
    --bg-surface: #FFFFFF;
    --bg-surface-soft: #FAFBFD;
    --bg-elevated: #FFFFFF;
    --bg-row-hover: #F8F9FC;
    --bg-subtle: #F1F3F6;
    --bg-hover: #E8ECF1;
    --border-hairline: #E8EAEF;
    --border-strong: #D2D7E0;
    --text-primary: #1B1E24;
    --text-muted: #666D7A;
    --text-faint: #8C93A0;
    --primary-bg: #1B1E24;
    --primary-hover: #2D323B;
    --primary-text: #FFFFFF;
    --accent: #10B981;
    --accent-soft: #EBF5F0;
    --link: #2B59C3;
    --switch-off: #D5D9DF;
    --ok: #059669;
    --ok-bg: #ECFDF5;
    --warn: #B45309;
    --warn-bg: #FEF3C7;
    --danger: #DC2626;
    --danger-bg: #FEF2F2;
    --danger-border: rgba(220, 38, 38, 0.26);
    --danger-solid: #DC2626;
    --danger-solid-hover: #B91C1C;
    --danger-solid-text: #FFFFFF;
    --info: #2563EB;
    --info-bg: #EFF6FF;
    --shadow-card: 0 1px 2px rgba(15, 23, 42, 0.03);
    --font-sans: "Microsoft YaHei UI", "Segoe UI", system-ui, -apple-system, sans-serif;
    --font-mono: "Cascadia Code", "Consolas", ui-monospace, SFMono-Regular, monospace;
  }}
  html.dark, :root[data-theme="dark"] {{
    color-scheme: dark;
    --bg-canvas: #0F1218;
    --bg-surface: #161A23;
    --bg-surface-soft: #1B202B;
    --bg-elevated: #1D222E;
    --bg-row-hover: #1E2432;
    --bg-subtle: #232938;
    --bg-hover: #2B3244;
    --border-hairline: #242A37;
    --border-strong: #343D52;
    --text-primary: #F1F4F9;
    --text-muted: #9CA6B8;
    --text-faint: #687387;
    --primary-bg: #F1F4F9;
    --primary-hover: #DCE2EC;
    --primary-text: #0F1218;
    --accent: #10B981;
    --accent-soft: rgba(16, 185, 129, 0.14);
    --link: #60A5FA;
    --switch-off: #343D52;
    --ok: #34D399;
    --ok-bg: rgba(16, 185, 129, 0.14);
    --warn: #FBBF24;
    --warn-bg: rgba(245, 158, 11, 0.14);
    --danger: #F87171;
    --danger-bg: rgba(239, 68, 68, 0.12);
    --danger-border: rgba(248, 113, 113, 0.3);
    --danger-solid: #DC2626;
    --danger-solid-hover: #E03131;
    --danger-solid-text: #FFFFFF;
    --info: #60A5FA;
    --info-bg: rgba(59, 130, 246, 0.14);
    --shadow-card: 0 1px 3px rgba(0, 0, 0, 0.2);
  }}
  * {{ box-sizing: border-box; }}
  html, body {{
    margin: 0;
    padding: 0;
    height: auto !important;
    min-height: 0 !important;
    background: transparent;
    color: var(--text-primary);
    font-family: var(--font-sans);
    font-size: 13px;
    line-height: 1.5;
    overflow: hidden !important;
    -webkit-font-smoothing: antialiased;
  }}
  ::-webkit-scrollbar {{ width: 6px; height: 6px; }}
  ::-webkit-scrollbar-track {{ background: transparent; }}
  ::-webkit-scrollbar-thumb {{ background: var(--border-strong); border-radius: 9999px; }}
  ::-webkit-scrollbar-thumb:hover {{ background: var(--text-faint); }}
</style>
<script id="agy-plugin-settings-bridge">
(() => {{
  const initData = {safe_init};
  const root = document.documentElement;
  const applyTheme = (theme) => {{
    const dark = theme === "dark";
    root.classList.toggle("dark", dark);
    root.setAttribute("data-theme", dark ? "dark" : "light");
  }};
  applyTheme(initData.theme);

  let currentSettings = (initData.settings && typeof initData.settings === "object")
    ? {{ ...initData.settings }}
    : {{}};
  let currentTheme = initData.theme;
  let currentRunning = Boolean(initData.running);
  let reqSeq = 0;
  const pending = new Map();
  const readyCallbacks = [];
  const themeCallbacks = [];
  const changeCallbacks = [];

  const postToHost = (payload) => {{
    try {{
      window.parent.postMessage({{ source: "agy-plugin-settings", pluginId: initData.pluginId, ...payload }}, "*");
    }} catch {{}}
  }};

  let lastReportedHeight = 0;
  let resizeRafId = 0;
  const measureContentHeight = () => {{
    if (!document.body) return 0;
    let maxBottom = 0;
    for (const el of Array.from(document.body.children)) {{
      const style = window.getComputedStyle(el);
      if (style.position === "fixed" || style.position === "absolute" || style.display === "none") {{
        continue;
      }}
      const rect = el.getBoundingClientRect();
      maxBottom = Math.max(
        maxBottom,
        Math.ceil(el.offsetTop + el.offsetHeight),
        Math.ceil(rect.bottom)
      );
    }}
    return Math.max(
      maxBottom,
      Math.ceil(document.body.getBoundingClientRect().height),
      document.body.offsetHeight || 0
    );
  }};
  const reportHeight = () => {{
    resizeRafId = 0;
    const h = measureContentHeight();
    if (h > 0 && Math.abs(h - lastReportedHeight) > 1) {{
      lastReportedHeight = h;
      postToHost({{ type: "resize", height: h }});
    }}
  }};
  const scheduleReportHeight = () => {{
    if (resizeRafId) return;
    resizeRafId = window.requestAnimationFrame(reportHeight);
  }};

  window.addEventListener("message", (event) => {{
    const msg = event.data;
    if (!msg || typeof msg !== "object" || msg.source !== "agy-manager-host") return;
    if (msg.type === "theme-changed") {{
      currentTheme = msg.theme === "dark" ? "dark" : "light";
      applyTheme(currentTheme);
      for (const fn of themeCallbacks) {{
        try {{ fn(currentTheme); }} catch {{}}
      }}
      reportHeight();
    }} else if (msg.type === "language-changed" && typeof msg.language === "string") {{
      root.lang = msg.language;
    }} else if (msg.type === "runtime-changed") {{
      currentRunning = Boolean(msg.running);
    }} else if (msg.type === "settings-updated") {{
      if (msg.settings && typeof msg.settings === "object") {{
        currentSettings = {{ ...msg.settings }};
        for (const fn of changeCallbacks) {{
          try {{ fn({{ ...currentSettings }}); }} catch {{}}
        }}
      }}
    }} else if (msg.type === "response" && msg.requestId) {{
      const waiter = pending.get(msg.requestId);
      if (waiter) {{
        pending.delete(msg.requestId);
        if (msg.ok) {{
          if (msg.settings && typeof msg.settings === "object") {{
            currentSettings = {{ ...msg.settings }};
          }}
          waiter.resolve(msg.result);
        }} else {{
          waiter.reject(new Error(msg.error || "Operation failed"));
        }}
      }}
    }}
  }});

  const callHost = (type, payload) => new Promise((resolve, reject) => {{
    const requestId = "req_" + (++reqSeq) + "_" + Date.now();
    pending.set(requestId, {{ resolve, reject }});
    postToHost({{ type, requestId, ...payload }});
  }});

  window.AGYPluginSettings = {{
    pluginId: initData.pluginId,
    pluginName: initData.pluginName,
    version: initData.version,
    getTheme: () => currentTheme,
    isRunning: () => currentRunning,
    get: () => Promise.resolve({{ ...currentSettings }}),
    getSync: () => ({{ ...currentSettings }}),
    save: (nextSettings, options = {{}}) => {{
      const merged = (nextSettings && typeof nextSettings === "object") ? {{ ...nextSettings }} : {{}};
      currentSettings = merged;
      return callHost("save-settings", {{
        settings: merged,
        restartIfRunning: options.restartIfRunning !== false,
        silent: Boolean(options.silent),
      }});
    }},
    patch: (partialSettings, options = {{}}) => {{
      const next = {{ ...currentSettings, ...(partialSettings || {{}}) }};
      return window.AGYPluginSettings.save(next, options);
    }},
    reset: (defaultSettings = {{}}, options = {{}}) => {{
      const clean = (defaultSettings && typeof defaultSettings === "object") ? {{ ...defaultSettings }} : {{}};
      return window.AGYPluginSettings.save(clean, options);
    }},
    toast: (message, tone = "info") => {{
      postToHost({{ type: "toast", message: String(message || ""), tone }});
    }},
    openExternalUrl: (url) => {{
      postToHost({{ type: "open-url", url: String(url || "") }});
    }},
    resize: scheduleReportHeight,
    onReady: (cb) => {{
      if (typeof cb !== "function") return;
      if (document.readyState === "loading") {{
        readyCallbacks.push(cb);
      }} else {{
        try {{ cb({{ settings: {{ ...currentSettings }}, theme: currentTheme, running: currentRunning }}); }} catch {{}}
      }}
    }},
    onThemeChange: (cb) => {{
      if (typeof cb === "function") themeCallbacks.push(cb);
    }},
    onChange: (cb) => {{
      if (typeof cb === "function") changeCallbacks.push(cb);
    }},
  }};

  const onDomReady = () => {{
    for (const cb of readyCallbacks) {{
      try {{ cb({{ settings: {{ ...currentSettings }}, theme: currentTheme, running: currentRunning }}); }} catch {{}}
    }}
    reportHeight();
    if (typeof ResizeObserver === "function" && document.body) {{
      const ro = new ResizeObserver(() => scheduleReportHeight());
      ro.observe(document.body);
    }}
    setTimeout(scheduleReportHeight, 60);
    setTimeout(scheduleReportHeight, 250);
  }};

  if (document.readyState === "loading") {{
    document.addEventListener("DOMContentLoaded", onDomReady, {{ once: true }});
  }} else {{
    setTimeout(onDomReady, 0);
  }}
  window.addEventListener("load", reportHeight);
}})();
</script>"#
    )
}

fn insert_after_open_tag(html: &str, tag_name: &str, insertion: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let needle = format!("<{tag_name}");
    let mut search_from = 0usize;
    while let Some(rel) = lower[search_from..].find(&needle) {
        let start = search_from + rel;
        let after = start + needle.len();
        let next_byte = lower.as_bytes().get(after).copied();
        if matches!(next_byte, Some(b'>' | b' ' | b'\t' | b'\r' | b'\n')) {
            if let Some(gt_rel) = lower[start..].find('>') {
                let insert_pos = start + gt_rel + 1;
                let mut out = String::with_capacity(html.len() + insertion.len() + 2);
                out.push_str(&html[..insert_pos]);
                out.push('\n');
                out.push_str(insertion);
                out.push_str(&html[insert_pos..]);
                return Some(out);
            }
        }
        search_from = after;
    }
    None
}

pub fn compose_settings_html(
    raw_html: &str,
    plugin_id: &str,
    plugin_name: &str,
    version: &str,
    running: bool,
    is_dark: bool,
    lang: &str,
    settings: &Value,
) -> String {
    let bridge_head =
        build_settings_bridge_head(plugin_id, plugin_name, version, running, is_dark, settings);
    let trimmed = raw_html.trim();
    if let Some(res) = insert_after_open_tag(trimmed, "head", &bridge_head) {
        return res;
    }
    let wrapped_head = format!("<head>{bridge_head}</head>");
    if let Some(res) = insert_after_open_tag(trimmed, "html", &wrapped_head) {
        return res;
    }
    let dark_attr = if is_dark {
        r#" class="dark" data-theme="dark""#
    } else {
        r#" data-theme="light""#
    };
    let safe_lang = if lang == "en" { "en" } else { "zh-CN" };
    format!(
        "<!DOCTYPE html><html lang=\"{safe_lang}\"{dark_attr}><head>{bridge_head}</head><body>{trimmed}</body></html>"
    )
}

async fn write_http_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
) {
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes()).await;
    let _ = stream.write_all(body).await;
    let _ = stream.flush().await;
}

fn handle_settings_http_request(
    method: &str,
    raw_target: &str,
    expected_token: &str,
    paths: &ManagerPaths,
) -> (&'static str, &'static str, Vec<u8>) {
    if method != "GET" {
        return (
            "405 Method Not Allowed",
            "text/plain; charset=utf-8",
            b"Method Not Allowed".to_vec(),
        );
    }

    let Ok(parsed_url) = Url::parse(&format!("http://127.0.0.1{raw_target}")) else {
        return (
            "400 Bad Request",
            "text/plain; charset=utf-8",
            b"Bad Request".to_vec(),
        );
    };

    let mut token_param = String::new();
    let mut theme_param = String::from("light");
    let mut lang_param = String::from("zh-CN");
    for (k, v) in parsed_url.query_pairs() {
        if k == "token" {
            token_param = v.into_owned();
        } else if k == "theme" {
            theme_param = v.into_owned();
        } else if k == "lang" {
            lang_param = v.into_owned();
        }
    }

    if token_param != expected_token {
        return (
            "401 Unauthorized",
            "text/plain; charset=utf-8",
            b"Unauthorized".to_vec(),
        );
    }

    let Some(plugin_id) = parsed_url.path().strip_prefix("/settings/") else {
        return (
            "404 Not Found",
            "text/plain; charset=utf-8",
            b"Not Found".to_vec(),
        );
    };
    if plugin_id.contains('/') || !is_valid_plugin_id(plugin_id) {
        return (
            "400 Bad Request",
            "text/plain; charset=utf-8",
            b"Invalid plugin id".to_vec(),
        );
    }

    let page_data = match plugins::load_plugin_settings_page(paths, plugin_id) {
        Ok(d) => d,
        Err(err) => {
            return (
                "500 Internal Server Error",
                "text/plain; charset=utf-8",
                err.into_bytes(),
            );
        }
    };

    if !page_data.has_settings || page_data.html.trim().is_empty() {
        return (
            "404 Not Found",
            "text/plain; charset=utf-8",
            b"Settings page not found".to_vec(),
        );
    }

    let cfg = load_config(paths).unwrap_or_default();
    let plugin_meta = cfg.plugins.iter().find(|p| p.id == plugin_id);
    let plugin_name = plugin_meta
        .map(|p| p.name.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(plugin_id);
    let version = plugin_meta
        .and_then(|p| p.version.as_deref())
        .unwrap_or("");
    let is_dark = theme_param.eq_ignore_ascii_case("dark");
    let resolved_lang = if lang_param.eq_ignore_ascii_case("en") {
        "en"
    } else {
        "zh-CN"
    };

    let composed = compose_settings_html(
        &page_data.html,
        plugin_id,
        plugin_name,
        version,
        page_data.running,
        is_dark,
        resolved_lang,
        &page_data.settings,
    );
    paths.log_info(&format!("插件中心设置页本地通道已响应: plugin={plugin_id} (200 OK)"));

    ("200 OK", "text/html; charset=utf-8", composed.into_bytes())
}

async fn handle_settings_connection(
    mut stream: TcpStream,
    expected_token: String,
    paths: ManagerPaths,
) {
    let mut buf = Vec::with_capacity(1024);
    let mut tmp = [0u8; 1024];
    let mut header_end: Option<usize> = None;

    loop {
        match stream.read(&mut tmp).await {
            Ok(0) => break,
            Ok(n) => {
                if buf.len() + n > MAX_HTTP_REQUEST_BYTES {
                    write_http_response(
                        &mut stream,
                        "413 Payload Too Large",
                        "text/plain; charset=utf-8",
                        b"Payload Too Large",
                    )
                    .await;
                    return;
                }
                buf.extend_from_slice(&tmp[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = Some(pos + 4);
                    break;
                }
            }
            Err(_) => return,
        }
    }

    let Some(end) = header_end else {
        return;
    };
    let header_str = String::from_utf8_lossy(&buf[..end - 4]);
    let Some(req_line) = header_str.lines().next() else {
        return;
    };
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("/");
    let paths_clone = paths.clone();
    let method_str = method.to_string();
    let target_str = raw_target.to_string();
    let token_clone = expected_token.clone();
    let (status, content_type, body) = tokio::task::spawn_blocking(move || {
        handle_settings_http_request(&method_str, &target_str, &token_clone, &paths_clone)
    })
    .await
    .unwrap_or((
        "500 Internal Server Error",
        "text/plain; charset=utf-8",
        b"Internal error".to_vec(),
    ));

    write_http_response(&mut stream, status, content_type, &body).await;
}

async fn start_settings_server(paths: ManagerPaths) -> Result<(String, String), String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("无法绑定插件设置本地服务端口: {e}"))?;
    let addr = listener
        .local_addr()
        .map_err(|e| format!("无法读取插件设置端口: {e}"))?;
    let token = generate_settings_token(addr.port());
    let origin = format!("http://127.0.0.1:{}", addr.port());
    let token_loop = token.clone();

    tokio::spawn(async move {
        loop {
            match listener.accept().await {
                Ok((stream, _)) => {
                    let tok = token_loop.clone();
                    let p = paths.clone();
                    tokio::spawn(async move {
                        handle_settings_connection(stream, tok, p).await;
                    });
                }
                Err(_) => break,
            }
        }
    });

    Ok((origin, token))
}

#[derive(Debug, Deserialize)]
struct PickFileArgs {
    #[serde(default)]
    title: Option<String>,
    #[serde(default, rename = "defaultPath")]
    default_path: Option<String>,
    #[serde(default)]
    filters: Option<Vec<FileFilterSpec>>,
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !matches!(b, b' ' | b'\n' | b'\r' | b'\t'))
        .collect();
    if clean.is_empty() {
        return Ok(Vec::new());
    }
    if clean.len() % 4 != 0 {
        return Err("无效的 Base64 数据长度".to_string());
    }

    let decode_char = |b: u8| -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    };

    let mut out = Vec::with_capacity((clean.len() / 4) * 3);
    let total_groups = clean.len() / 4;
    for (idx, chunk) in clean.chunks_exact(4).enumerate() {
        let is_last = idx + 1 == total_groups;
        let a = decode_char(chunk[0]).ok_or_else(|| "无效的 Base64 字符".to_string())?;
        let b = decode_char(chunk[1]).ok_or_else(|| "无效的 Base64 字符".to_string())?;
        out.push((a << 2) | (b >> 4));

        if chunk[2] == b'=' {
            if !is_last || chunk[3] != b'=' {
                return Err("无效的 Base64 填充".to_string());
            }
            continue;
        }
        let c = decode_char(chunk[2]).ok_or_else(|| "无效的 Base64 字符".to_string())?;
        out.push((b << 4) | (c >> 2));

        if chunk[3] == b'=' {
            if !is_last {
                return Err("无效的 Base64 填充".to_string());
            }
            continue;
        }
        let d = decode_char(chunk[3]).ok_or_else(|| "无效的 Base64 字符".to_string())?;
        out.push((c << 6) | d);
    }
    Ok(out)
}

fn next_staged_upload_id() -> String {
    let seq = UPLOAD_SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("{:x}-{}-{seq}", std::process::id(), nanos)
}

fn staged_upload_dir() -> PathBuf {
    std::env::temp_dir().join("agy-dock-hub-uploads")
}

fn str_arg(args: &Value, key: &str) -> Result<String, String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| format!("缺少参数: {key}"))
}

fn opt_str_arg(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn bool_arg(args: &Value, key: &str, default_val: bool) -> bool {
    args.get(key).and_then(|v| v.as_bool()).unwrap_or(default_val)
}

fn opt_bool_arg(args: &Value, key: &str) -> Option<bool> {
    args.get(key).and_then(|v| v.as_bool())
}

async fn refresh_hub_marketplace_cache(state: &Arc<HubState>) {
    let mut guard = state.marketplace_cache.lock().await;
    if let Some(cached) = guard.as_mut() {
        marketplace::refresh_marketplace_snapshot_status(&state.paths, cached);
    }
}

pub async fn dispatch_hub_invoke(
    state: &Arc<HubState>,
    cmd: &str,
    args: &Value,
) -> Result<Value, String> {
    let paths = state.paths.clone();
    match cmd {
        "get_overview" => {
            let ov = supervisor::get_overview(&paths).await?;
            serde_json::to_value(ov).map_err(|e| format!("序列化状态失败: {e}"))
        }
        "get_system_language" => Ok(Value::String(i18n::detect_system_language().to_string())),
        "get_system_dark_mode" => Ok(Value::Bool(detector::get_system_dark_mode())),
        "fetch_remote_marketplace" => {
            let force = bool_arg(args, "force", false);
            let mut cache = state.marketplace_cache.lock().await;
            if !force {
                if let Some(cached) = cache.as_mut().filter(|r| r.status == "ok") {
                    marketplace::refresh_marketplace_snapshot_status(&paths, cached);
                    return serde_json::to_value(cached)
                        .map_err(|e| format!("序列化市场数据失败: {e}"));
                }
            }
            let result = marketplace::fetch_remote_marketplace(&paths).await;
            if result.status == "ok" || cache.as_ref().is_none_or(|c| c.status != "ok") {
                *cache = Some(result.clone());
            }
            serde_json::to_value(result).map_err(|e| format!("序列化市场数据失败: {e}"))
        }
        "fetch_mcp_marketplace" => {
            let force = bool_arg(args, "force", false);
            let result = crate::mcp_marketplace::fetch_mcp_marketplace(&paths, force).await;
            serde_json::to_value(result).map_err(|e| format!("序列化 MCP 市场数据失败: {e}"))
        }
        "install_marketplace_mcp" => {
            let payload_val = args
                .get("payload")
                .cloned()
                .ok_or_else(|| "缺少参数: payload".to_string())?;
            let payload: crate::models::InstallMcpServerPayload =
                serde_json::from_value(payload_val)
                    .map_err(|e| format!("MCP 安装配置参数无效: {e}"))?;
            let res = tokio::task::spawn_blocking(move || {
                crate::mcp_marketplace::install_marketplace_mcp(&paths, payload)
            })
            .await
            .map_err(|e| format!("安装 MCP 服务失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化 MCP 配置失败: {e}"))
        }
        "fetch_skill_marketplace" => {
            let force = bool_arg(args, "force", false);
            let result = crate::skill_marketplace::fetch_skill_marketplace(&paths, force).await;
            serde_json::to_value(result).map_err(|e| format!("序列化 Skill 市场数据失败: {e}"))
        }
        "install_marketplace_skill" => {
            let payload_val = args
                .get("payload")
                .cloned()
                .ok_or_else(|| "缺少参数: payload".to_string())?;
            let payload: crate::models::InstallSkillPayload =
                serde_json::from_value(payload_val)
                    .map_err(|e| format!("Skill 安装参数无效: {e}"))?;
            let res = crate::skill_marketplace::install_marketplace_skill(&paths, payload).await?;
            serde_json::to_value(res).map_err(|e| format!("序列化 Skills 列表失败: {e}"))
        }
        "get_customization_context_budget" => {
            let res = tokio::task::spawn_blocking(move || {
                agy_config::get_customization_context_budget(&paths)
            })
            .await
            .map_err(|e| format!("读取扩展上下文占用失败: {e}"))?;
            serde_json::to_value(res).map_err(|e| format!("序列化上下文容量失败: {e}"))
        }
        "get_remote_install_progress" => {
            let guard = state
                .remote_install_progress
                .lock()
                .map_err(|_| "读取安装进度失败".to_string())?;
            let list: Vec<RemoteInstallProgress> = guard.values().cloned().collect();
            serde_json::to_value(list).map_err(|e| format!("序列化进度失败: {e}"))
        }
        "install_remote_plugin" => {
            let plugin_id = str_arg(args, "pluginId")?;
            let download_url = str_arg(args, "downloadUrl")?;
            let sha256 = opt_str_arg(args, "sha256");
            let install_source = opt_str_arg(args, "installSource");
            let upstream_repo = opt_str_arg(args, "upstreamRepo");
            let allow_low_risk = opt_bool_arg(args, "allowLowRisk");

            let (allow_official_high_risk, expected_size) = {
                let guard = state.marketplace_cache.lock().await;
                marketplace::resolve_cached_remote_install_policy(
                    guard.as_ref(),
                    &plugin_id,
                    &download_url,
                    sha256.as_deref(),
                    install_source.as_deref(),
                )
            };

            let (cancel_key, cancel_token) = marketplace::register_remote_install_cancel(
                &state.remote_install_cancels,
                &plugin_id,
            )
            .await;

            let state_progress = Arc::clone(state);
            let progress_cb: Arc<dyn Fn(RemoteInstallProgress) + Send + Sync> =
                Arc::new(move |progress| {
                    if let Ok(mut guard) = state_progress.remote_install_progress.lock() {
                        guard.insert(progress.plugin_id.to_ascii_lowercase(), progress);
                    }
                });

            let res = marketplace::install_remote_plugin_with_policy_progress_and_cancel(
                &paths,
                plugin_id,
                download_url,
                sha256,
                install_source,
                upstream_repo,
                allow_low_risk.unwrap_or(true),
                allow_official_high_risk,
                expected_size,
                Some(progress_cb),
                Some(Arc::clone(&cancel_token)),
            )
            .await;

            marketplace::unregister_remote_install_cancel(
                &state.remote_install_cancels,
                &cancel_key,
                &cancel_token,
            )
            .await;
            if let Ok(mut guard) = state.remote_install_progress.lock() {
                guard.remove(&cancel_key);
            }

            let res = res?;
            refresh_hub_marketplace_cache(state).await;
            serde_json::to_value(res).map_err(|e| format!("序列化安装结果失败: {e}"))
        }
        "cancel_remote_plugin_install" => {
            let plugin_id = str_arg(args, "pluginId")?;
            let key = plugin_id.trim().to_ascii_lowercase();
            if let Ok(mut guard) = state.remote_install_progress.lock() {
                guard.remove(&key);
            }
            let cancelled = marketplace::cancel_remote_install_with_cleanup(
                &paths,
                &state.remote_install_cancels,
                &plugin_id,
            )
            .await;
            Ok(Value::Bool(cancelled))
        }
        "mark_marketplace_seen" => {
            let ids: Vec<String> = args
                .get("pluginIds")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            tokio::task::spawn_blocking(move || marketplace::mark_marketplace_seen(&paths, ids))
                .await
                .map_err(|e| format!("更新市场已读状态失败: {e}"))??;
            refresh_hub_marketplace_cache(state).await;
            Ok(Value::Null)
        }
        "preflight_third_party_submission" => {
            let repo_input = str_arg(args, "repoInput")?;
            let plugin_name = str_arg(args, "pluginName")?;
            let res =
                marketplace::preflight_third_party_submission(&paths, repo_input, plugin_name)
                    .await?;
            serde_json::to_value(res).map_err(|e| format!("序列化预检结果失败: {e}"))
        }
        "start_plugin" => {
            let plugin_id = str_arg(args, "pluginId")?;
            let mode = opt_str_arg(args, "mode").unwrap_or_else(|| "attach".to_string());
            let res = tokio::task::spawn_blocking(move || {
                supervisor::start_plugin(&paths, &plugin_id, &mode)
            })
            .await
            .map_err(|e| format!("启动插件失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化结果失败: {e}"))
        }
        "stop_plugin" => {
            let plugin_id = str_arg(args, "pluginId")?;
            let res =
                tokio::task::spawn_blocking(move || supervisor::stop_plugin(&paths, &plugin_id))
                    .await
                    .map_err(|e| format!("停止插件失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化结果失败: {e}"))
        }
        "restart_plugin" => {
            let plugin_id = str_arg(args, "pluginId")?;
            let res = tokio::task::spawn_blocking(move || {
                supervisor::restart_plugin(&paths, &plugin_id)
            })
            .await
            .map_err(|e| format!("重启插件失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化结果失败: {e}"))
        }
        "attach_enabled_plugins" => {
            let mode = opt_str_arg(args, "mode").unwrap_or_else(|| "attach".to_string());
            let res = tokio::task::spawn_blocking(move || {
                supervisor::attach_enabled_plugins(&paths, &mode)
            })
            .await
            .map_err(|e| format!("附着启用插件失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化结果失败: {e}"))
        }
        "stop_all_plugins" => {
            let res = tokio::task::spawn_blocking(move || supervisor::stop_all_plugins(&paths))
                .await
                .map_err(|e| format!("停止全部插件失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化结果失败: {e}"))
        }
        "toggle_plugin" => {
            let plugin_id = str_arg(args, "pluginId")?;
            let enabled = opt_bool_arg(args, "enabled");
            let res = tokio::task::spawn_blocking(move || {
                crate::config::toggle_plugin(&paths, &plugin_id, enabled)
            })
            .await
            .map_err(|e| format!("切换插件开关失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化结果失败: {e}"))
        }
        "delete_plugin_entry" => {
            let plugin_id = str_arg(args, "pluginId")?;
            let delete_files = bool_arg(args, "deleteFiles", false);
            let res = tokio::task::spawn_blocking(move || {
                supervisor::delete_plugin_entry(&paths, &plugin_id, delete_files)
            })
            .await
            .map_err(|e| format!("删除插件失败: {e}"))??;
            refresh_hub_marketplace_cache(state).await;
            serde_json::to_value(res).map_err(|e| format!("序列化结果失败: {e}"))
        }
        "install_plugin_package" => {
            let package_path = str_arg(args, "packagePath")?;
            let overwrite = bool_arg(args, "overwrite", true);
            let allow_low_risk = bool_arg(args, "allowLowRisk", true);
            let res = tokio::task::spawn_blocking(move || {
                plugins::install_plugin_package_with_options(
                    &paths,
                    &package_path,
                    overwrite,
                    allow_low_risk,
                )
            })
            .await
            .map_err(|e| format!("安装本地插件包失败: {e}"))??;
            refresh_hub_marketplace_cache(state).await;
            serde_json::to_value(res).map_err(|e| format!("序列化结果失败: {e}"))
        }
        "scan_local_plugin_package" => {
            let package_path = str_arg(args, "packagePath")?;
            let res = tokio::task::spawn_blocking(move || {
                plugins::scan_local_plugin_package(&package_path)
            })
            .await
            .map_err(|e| format!("扫描插件包失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化结果失败: {e}"))
        }
        "stage_dropped_package_begin" => {
            let file_name = str_arg(args, "fileName")?;
            let total_size = args
                .get("totalSize")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            if total_size > MAX_DROPPED_PACKAGE_BYTES as u64 {
                return Err("插件包体积超过 100 MB 上限".to_string());
            }
            let ext = std::path::Path::new(&file_name)
                .extension()
                .and_then(|e| e.to_str())
                .map(str::to_ascii_lowercase)
                .unwrap_or_default();
            if !plugins::SUPPORTED_PACKAGE_EXTS.iter().any(|e| *e == ext) {
                return Err(format!(
                    "不支持的插件包格式: .{ext}（仅支持 .zip / .agypkg / .agy-plugin）"
                ));
            }

            let mut guard = state.staged_uploads.lock().await;
            let now = Instant::now();
            let expired: Vec<String> = guard
                .iter()
                .filter(|(_, item)| now.duration_since(item.created_at) > STAGED_UPLOAD_TTL)
                .map(|(id, _)| id.clone())
                .collect();
            for id in expired {
                if let Some(removed) = guard.remove(&id) {
                    let _ = std::fs::remove_file(&removed.path);
                }
            }
            if guard.len() >= MAX_ACTIVE_STAGED_UPLOADS {
                return Err("当前等待处理的安装包过多，请稍后再试".to_string());
            }

            let upload_id = next_staged_upload_id();
            let dir = staged_upload_dir();
            std::fs::create_dir_all(&dir)
                .map_err(|e| format!("创建临时上传目录失败: {e}"))?;
            let file_path = dir.join(format!("{upload_id}.{ext}"));
            std::fs::File::create(&file_path)
                .map_err(|e| format!("创建临时插件包失败: {e}"))?;
            guard.insert(
                upload_id.clone(),
                StagedPackageUpload {
                    path: file_path,
                    bytes_written: 0,
                    created_at: now,
                },
            );
            Ok(serde_json::json!({ "uploadId": upload_id }))
        }
        "stage_dropped_package_chunk" => {
            let upload_id = str_arg(args, "uploadId")?;
            let chunk_b64 = args
                .get("chunkBase64")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少参数: chunkBase64".to_string())?;
            let decoded = decode_base64(chunk_b64)?;

            let (target_path, prev_written) = {
                let mut guard = state.staged_uploads.lock().await;
                let staged = guard
                    .get_mut(&upload_id)
                    .ok_or_else(|| "临时安装包已过期或不存在，请重新拖入".to_string())?;
                let next_total = staged
                    .bytes_written
                    .checked_add(decoded.len())
                    .ok_or_else(|| "插件包体积超出限制".to_string())?;
                if next_total > MAX_DROPPED_PACKAGE_BYTES {
                    return Err("插件包体积超过 100 MB 上限".to_string());
                }
                let prev = staged.bytes_written;
                staged.bytes_written = next_total;
                (staged.path.clone(), prev)
            };
            let write_res = tokio::task::spawn_blocking(move || -> Result<(), String> {
                let mut f = std::fs::OpenOptions::new()
                    .append(true)
                    .open(&target_path)
                    .map_err(|e| format!("写入临时插件包失败: {e}"))?;
                f.write_all(&decoded)
                    .map_err(|e| format!("写入临时插件包失败: {e}"))?;
                Ok(())
            })
            .await
            .map_err(|e| format!("写入临时插件包失败: {e}"))?;
            if let Err(err) = write_res {
                let mut guard = state.staged_uploads.lock().await;
                if let Some(staged) = guard.get_mut(&upload_id) {
                    staged.bytes_written = prev_written;
                }
                return Err(err);
            }
            Ok(Value::Bool(true))
        }
        "scan_staged_plugin_package" => {
            let upload_id = str_arg(args, "uploadId")?;
            let target_path = {
                let guard = state.staged_uploads.lock().await;
                guard
                    .get(&upload_id)
                    .map(|item| item.path.to_string_lossy().into_owned())
                    .ok_or_else(|| "临时安装包已过期或不存在，请重新拖入".to_string())?
            };
            let res = tokio::task::spawn_blocking(move || {
                plugins::scan_local_plugin_package(&target_path)
            })
            .await
            .map_err(|e| format!("扫描插件包失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化结果失败: {e}"))
        }
        "install_staged_plugin_package" => {
            let upload_id = str_arg(args, "uploadId")?;
            let overwrite = bool_arg(args, "overwrite", true);
            let allow_low_risk = bool_arg(args, "allowLowRisk", true);
            let staged = {
                let mut guard = state.staged_uploads.lock().await;
                guard
                    .remove(&upload_id)
                    .ok_or_else(|| "临时安装包已过期或不存在，请重新拖入".to_string())?
            };
            let path_for_install = staged.path.clone();
            let res = tokio::task::spawn_blocking(move || {
                let path_str = path_for_install.to_string_lossy().into_owned();
                let install_res = plugins::install_plugin_package_with_options(
                    &paths,
                    &path_str,
                    overwrite,
                    allow_low_risk,
                );
                let _ = std::fs::remove_file(&path_for_install);
                install_res
            })
            .await
            .map_err(|e| format!("安装本地插件包失败: {e}"))??;
            refresh_hub_marketplace_cache(state).await;
            serde_json::to_value(res).map_err(|e| format!("序列化结果失败: {e}"))
        }
        "discard_staged_plugin_package" => {
            let upload_id = str_arg(args, "uploadId")?;
            let removed = {
                let mut guard = state.staged_uploads.lock().await;
                guard.remove(&upload_id)
            };
            if let Some(staged) = removed {
                let _ = std::fs::remove_file(&staged.path);
            }
            Ok(Value::Bool(true))
        }
        "load_plugin_settings_page" => {
            let plugin_id = str_arg(args, "pluginId")?;
            let mut data = tokio::task::spawn_blocking(move || {
                plugins::load_plugin_settings_page(&paths, &plugin_id)
            })
            .await
            .map_err(|e| format!("加载插件设置页失败: {e}"))??;
            if data.has_settings && !data.html.trim().is_empty() && !state.settings_origin.is_empty()
            {
                data.settings_frame_url = Some(format!(
                    "{}/settings/{}?token={}",
                    state.settings_origin, data.plugin_id, state.settings_token
                ));
            }
            serde_json::to_value(data).map_err(|e| format!("序列化设置页失败: {e}"))
        }
        "save_plugin_settings" => {
            let plugin_id = str_arg(args, "pluginId")?;
            let settings = args
                .get("settings")
                .cloned()
                .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
            let restart_if_running = bool_arg(args, "restartIfRunning", true);
            let res = tokio::task::spawn_blocking(move || {
                plugins::save_plugin_settings(&paths, &plugin_id, settings, restart_if_running)
            })
            .await
            .map_err(|e| format!("保存插件设置失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化结果失败: {e}"))
        }
        "read_log_tail" => {
            let log_id = str_arg(args, "logId")?;
            let tail_lines = args
                .get("tailLines")
                .and_then(|v| v.as_u64())
                .map(|v| v as usize)
                .unwrap_or(200);
            let res =
                tokio::task::spawn_blocking(move || plugins::read_log_tail(&paths, &log_id, tail_lines))
                    .await
                    .map_err(|e| format!("读取日志失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化日志失败: {e}"))
        }
        "clear_log" => {
            let log_id = str_arg(args, "logId")?;
            let res = tokio::task::spawn_blocking(move || plugins::clear_log(&paths, &log_id))
                .await
                .map_err(|e| format!("清空日志失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化结果失败: {e}"))
        }
        "pick_file" => {
            let parsed: PickFileArgs = serde_json::from_value(args.clone()).unwrap_or(PickFileArgs {
                title: None,
                default_path: None,
                filters: None,
            });
            let picked = tokio::task::spawn_blocking(move || {
                let mut dialog = rfd::FileDialog::new();
                if let Some(t) = parsed.title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    dialog = dialog.set_title(t);
                }
                if let Some(dp) = parsed
                    .default_path
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let p = PathBuf::from(dp);
                    if p.is_dir() {
                        dialog = dialog.set_directory(&p);
                    } else if let Some(parent) = p.parent().filter(|d| d.is_dir()) {
                        dialog = dialog.set_directory(parent);
                    }
                }
                if let Some(specs) = parsed.filters {
                    for spec in specs {
                        let ext_refs: Vec<&str> =
                            spec.extensions.iter().map(String::as_str).collect();
                        if !ext_refs.is_empty() {
                            dialog = dialog.add_filter(&spec.name, &ext_refs);
                        }
                    }
                }
                dialog
                    .pick_file()
                    .map(|p| p.to_string_lossy().into_owned())
            })
            .await
            .map_err(|e| format!("打开文件选择对话框失败: {e}"))?;
            Ok(match picked {
                Some(p) => Value::String(p),
                None => Value::Null,
            })
        }
        "open_external_url" => {
            let raw_url = str_arg(args, "url")?;
            let parsed = Url::parse(&raw_url).map_err(|_| "无效的 URL 地址".to_string())?;
            let scheme = parsed.scheme();
            if scheme != "https" && scheme != "http" {
                return Err("仅允许打开 HTTP / HTTPS 外部链接".to_string());
            }
            open::that_detached(parsed.as_str())
                .map_err(|e| format!("打开浏览器失败: {e}"))?;
            Ok(Value::Null)
        }
        "open_path_in_explorer" => {
            let raw_path = str_arg(args, "path")?;
            let target = PathBuf::from(raw_path.trim());
            if !target.exists() {
                return Err(format!("路径不存在: {}", target.display()));
            }
            if target.is_file() {
                #[cfg(windows)]
                {
                    std::process::Command::new("explorer.exe")
                        .arg(format!("/select,{}", target.display()))
                        .spawn()
                        .map_err(|e| format!("打开资源管理器失败: {e}"))?;
                    return Ok(Value::Null);
                }
            }
            open::that_detached(&target).map_err(|e| format!("打开目录失败: {e}"))?;
            Ok(Value::Null)
        }
        "open_agy_dock_desktop" => {
            supervisor::spawn_open_desktop_gui(&paths)?;
            Ok(Value::Bool(true))
        }
        "relaunch_antigravity_plugin_mode" => {
            supervisor::spawn_detached_relaunch_plugin_mode(&paths)?;
            Ok(Value::Bool(true))
        }
        "list_native_plugins" => {
            let res = tokio::task::spawn_blocking(move || plugins::list_native_plugins(&paths))
                .await
                .map_err(|e| format!("读取原生扩展失败: {e}"))?;
            serde_json::to_value(res).map_err(|e| format!("序列化原生扩展失败: {e}"))
        }
        "toggle_native_plugin" => {
            let dir_name = str_arg(args, "dirName")?;
            let enabled = bool_arg(args, "enabled", true);
            let res = tokio::task::spawn_blocking(move || {
                plugins::toggle_native_plugin(&paths, &dir_name, enabled)
            })
            .await
            .map_err(|e| format!("切换原生扩展状态失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化原生扩展失败: {e}"))
        }
        "delete_native_plugin" => {
            let dir_name = str_arg(args, "dirName")?;
            let recycle_bin = bool_arg(args, "recycleBin", true);
            let res = tokio::task::spawn_blocking(move || {
                plugins::delete_native_plugin(&paths, &dir_name, recycle_bin)
            })
            .await
            .map_err(|e| format!("卸载原生扩展失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化原生扩展失败: {e}"))
        }
        "get_mcp_overview" => {
            let res = tokio::task::spawn_blocking(move || agy_config::get_mcp_overview(&paths))
                .await
                .map_err(|e| format!("读取 MCP 配置失败: {e}"))?;
            serde_json::to_value(res).map_err(|e| format!("序列化 MCP 配置失败: {e}"))
        }
        "toggle_mcp_server" => {
            let config_path = str_arg(args, "configPath")?;
            let server_id = str_arg(args, "serverId")?;
            let disabled = bool_arg(args, "disabled", false);
            let res = tokio::task::spawn_blocking(move || {
                agy_config::toggle_mcp_server(&paths, &config_path, &server_id, disabled)
            })
            .await
            .map_err(|e| format!("切换 MCP 状态失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化 MCP 配置失败: {e}"))
        }
        "delete_mcp_server" => {
            let config_path = str_arg(args, "configPath")?;
            let server_id = str_arg(args, "serverId")?;
            let clean_cache = bool_arg(args, "cleanCache", false);
            let delete_files = bool_arg(args, "deleteFiles", false);
            let res = tokio::task::spawn_blocking(move || {
                agy_config::delete_mcp_server(
                    &paths,
                    &config_path,
                    &server_id,
                    clean_cache,
                    delete_files,
                )
            })
            .await
            .map_err(|e| format!("删除 MCP 服务失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化 MCP 配置失败: {e}"))
        }
        "stop_mcp_server_process" => {
            let config_path = str_arg(args, "configPath")?;
            let server_id = str_arg(args, "serverId")?;
            let res = tokio::task::spawn_blocking(move || {
                agy_config::stop_mcp_server_process(&paths, &config_path, &server_id)
            })
            .await
            .map_err(|e| format!("停止 MCP 进程失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化 MCP 配置失败: {e}"))
        }
        "check_mcp_endpoint" => {
            let url = str_arg(args, "url")?;
            let res = agy_config::check_mcp_endpoint(&paths, &url).await?;
            serde_json::to_value(res).map_err(|e| format!("序列化探测结果失败: {e}"))
        }
        "list_skills" => {
            let res = tokio::task::spawn_blocking(move || agy_config::list_skills(&paths))
                .await
                .map_err(|e| format!("读取 Skills 列表失败: {e}"))?;
            serde_json::to_value(res).map_err(|e| format!("序列化 Skills 列表失败: {e}"))
        }
        "read_skill_detail" => {
            let skill_md_path = str_arg(args, "skillMdPath")?;
            let res = tokio::task::spawn_blocking(move || {
                agy_config::read_skill_detail(&paths, &skill_md_path)
            })
            .await
            .map_err(|e| format!("读取 Skill 详情失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化 Skill 详情失败: {e}"))
        }
        "delete_skill" => {
            let skill_path = str_arg(args, "skillPath")?;
            let recycle_bin = bool_arg(args, "recycleBin", true);
            let delete_link_target = bool_arg(args, "deleteLinkTarget", false);
            tokio::task::spawn_blocking(move || {
                agy_config::delete_skill(&paths, &skill_path, recycle_bin, delete_link_target)
            })
            .await
            .map_err(|e| format!("删除 Skill 失败: {e}"))??;
            Ok(Value::Null)
        }
        "list_project_rules" => {
            let res = tokio::task::spawn_blocking(move || agy_config::list_project_rules(&paths))
                .await
                .map_err(|e| format!("扫描项目规则文件失败: {e}"))?;
            serde_json::to_value(res).map_err(|e| format!("序列化项目规则失败: {e}"))
        }
        "read_rule_file" => {
            let file_path = str_arg(args, "filePath")?;
            let res =
                tokio::task::spawn_blocking(move || agy_config::read_rule_file(&paths, &file_path))
                    .await
                    .map_err(|e| format!("读取规则文件失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化规则文件失败: {e}"))
        }
        "open_in_notepad" => {
            let file_path = str_arg(args, "filePath")?;
            tokio::task::spawn_blocking(move || agy_config::open_in_notepad(&paths, &file_path))
                .await
                .map_err(|e| format!("打开记事本失败: {e}"))??;
            Ok(Value::Null)
        }
        "create_rule_file_and_open_notepad" => {
            let project_root = str_arg(args, "projectRoot")?;
            let file_name = str_arg(args, "fileName")?;
            let res = tokio::task::spawn_blocking(move || {
                agy_config::create_rule_file_and_open_notepad(&paths, &project_root, &file_name)
            })
            .await
            .map_err(|e| format!("创建并打开规则文件失败: {e}"))??;
            serde_json::to_value(res).map_err(|e| format!("序列化规则文件失败: {e}"))
        }
        "pick_native_project" => {
            let title = crate::i18n::tr("添加项目文件夹", "Add Project Folder").to_string();
            let picked = tokio::task::spawn_blocking(move || {
                rfd::FileDialog::new().set_title(&title).pick_folder()
            })
            .await
            .map_err(|err| format!("打开文件夹选择对话框失败：{err}"))?;
            let Some(path) = picked else {
                return Ok(Value::Bool(false));
            };
            tokio::task::spawn_blocking(move || {
                let root = storage::resolve_project_storage_root(&path)?;
                storage_inventory::update_saved_project(&paths, &root, true)
            })
            .await
            .map_err(|err| format!("添加项目文件夹失败：{err}"))??;
            Ok(Value::Bool(true))
        }
        _ => Err(format!("不支持的插件中心指令: {cmd}")),
    }
}

fn resolved_hub_language(paths: &ManagerPaths) -> (&'static str, &'static str) {
    let sys_lang = i18n::detect_system_language();
    let pref = load_config(paths).ok().and_then(|c| c.ui.language);
    let resolved = i18n::resolve_language(pref.as_deref());
    (resolved, sys_lang)
}

fn build_ui_resource_meta(settings_origin: &str) -> Value {
    let mut csp = serde_json::json!({
        "resourceDomains": [
            "https://avatars.githubusercontent.com",
            "https://raw.githubusercontent.com",
            "https://github.com"
        ]
    });
    if !settings_origin.is_empty() {
        csp["frameDomains"] = serde_json::json!([settings_origin]);
    }
    let ui_meta = serde_json::json!({
        "prefersBorder": false,
        "csp": csp
    });
    serde_json::json!({
        "ui": ui_meta
    })
}

pub async fn handle_jsonrpc_message(
    state: &Arc<HubState>,
    req: &Value,
) -> Option<Value> {
    let id = req.get("id").cloned();
    let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or(Value::Null);

    // Notifications (no id) require no JSON-RPC response.
    if id.is_none() || matches!(id, Some(Value::Null)) {
        return None;
    }
    let id_val = id.unwrap();

    let result_or_err: Result<Value, (i64, String)> = match method {
        "initialize" => {
            let protocol_version = params
                .get("protocolVersion")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("2025-03-26");
            Ok(serde_json::json!({
                "protocolVersion": protocol_version,
                "capabilities": {
                    "tools": { "listChanged": false },
                    "resources": { "subscribe": false, "listChanged": false }
                },
                "serverInfo": {
                    "name": "agy-dock-hub",
                    "version": APP_VERSION
                }
            }))
        }
        "ping" => Ok(serde_json::json!({})),
        "resources/list" => {
            let meta = build_ui_resource_meta(&state.settings_origin);
            Ok(serde_json::json!({
                "resources": [
                    {
                        "uri": HUB_RESOURCE_URI,
                        "name": "AGY Dock Plugin Hub",
                        "description": "AGY Dock plugin marketplace and plugin manager UI inside Antigravity",
                        "mimeType": "text/html;profile=mcp-app",
                        "_meta": meta
                    }
                ]
            }))
        }
        "resources/read" => {
            let uri = params.get("uri").and_then(|v| v.as_str()).unwrap_or("");
            if uri != HUB_RESOURCE_URI {
                Err((-32602, format!("Unknown resource URI: {uri}")))
            } else {
                let html = read_hub_html();
                let meta = build_ui_resource_meta(&state.settings_origin);
                Ok(serde_json::json!({
                    "contents": [
                        {
                            "uri": HUB_RESOURCE_URI,
                            "mimeType": "text/html;profile=mcp-app",
                            "text": html,
                            "_meta": meta
                        }
                    ]
                }))
            }
        }
        "tools/list" => {
            let (resolved, _) = resolved_hub_language(&state.paths);
            let title = if resolved == "en" {
                "Plugin Hub"
            } else {
                "插件中心"
            };
            let description = if resolved == "en" {
                "Open the AGY Dock Plugin Hub to manage external plugins, browse the marketplace, and manage native extensions, MCP servers, skills, and rules."
            } else {
                "打开 AGY Dock 插件中心，在 Antigravity 内管理外部插件、浏览插件市场及原生扩展/MCP/Skills/规则。"
            };
            Ok(serde_json::json!({
                "tools": [
                    {
                        "name": "open_plugin_hub",
                        "title": title,
                        "description": description,
                        "inputSchema": {
                            "type": "object",
                            "properties": {},
                            "additionalProperties": false
                        },
                        "_meta": {
                            "ui": {
                                "resourceUri": HUB_RESOURCE_URI
                            },
                            "com.google.antigravity/ui": {
                                "entrypoints": [
                                    {
                                        "type": "global",
                                        "title": title
                                    }
                                ]
                            }
                        }
                    },
                    {
                        "name": "agy_dock_invoke",
                        "title": "AGY Dock Invoke",
                        "description": "Internal bridge used by the AGY Dock Plugin Hub UI.",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "cmd": { "type": "string" },
                                "args": { "type": "object" }
                            },
                            "required": ["cmd"]
                        },
                        "_meta": {
                            "ui": {
                                "visibility": ["app"]
                            }
                        }
                    }
                ]
            }))
        }
        "tools/call" => {
            let tool_name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let arguments = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
            match tool_name {
                "open_plugin_hub" => {
                    let (resolved, sys_lang) = resolved_hub_language(&state.paths);
                    Ok(serde_json::json!({
                        "content": [
                            {
                                "type": "text",
                                "text": "AGY Dock Plugin Hub ready"
                            }
                        ],
                        "structuredContent": {
                            "ok": true,
                            "resolvedLanguage": resolved,
                            "systemLanguage": sys_lang
                        }
                    }))
                }
                "agy_dock_invoke" => {
                    let cmd = arguments.get("cmd").and_then(|v| v.as_str()).unwrap_or("");
                    let cmd_args = arguments
                        .get("args")
                        .cloned()
                        .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
                    match dispatch_hub_invoke(state, cmd, &cmd_args).await {
                        Ok(data) => Ok(serde_json::json!({
                            "content": [
                                {
                                    "type": "text",
                                    "text": "ok"
                                }
                            ],
                            "structuredContent": {
                                "ok": true,
                                "data": data
                            }
                        })),
                        Err(err) => Ok(serde_json::json!({
                            "isError": true,
                            "content": [
                                {
                                    "type": "text",
                                    "text": err
                                }
                            ],
                            "structuredContent": {
                                "ok": false,
                                "error": err
                            }
                        })),
                    }
                }
                other => Err((-32602, format!("Unknown tool: {other}"))),
            }
        }
        _ => Err((-32601, format!("Method not found: {method}"))),
    };

    Some(match result_or_err {
        Ok(result) => serde_json::json!({
            "jsonrpc": "2.0",
            "id": id_val,
            "result": result
        }),
        Err((code, message)) => serde_json::json!({
            "jsonrpc": "2.0",
            "id": id_val,
            "error": {
                "code": code,
                "message": message
            }
        }),
    })
}

pub async fn run_mcp_hub_server(paths: &ManagerPaths) -> i32 {
    let (settings_origin, settings_token) = match start_settings_server(paths.clone()).await {
        Ok(pair) => pair,
        Err(err) => {
            paths.log_warn(&format!("插件中心设置本地服务启动失败（插件内嵌设置页可能不可用）: {err}"));
            (String::new(), String::new())
        }
    };

    let state = Arc::new(HubState::new(paths.clone(), settings_origin, settings_token));
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();

    let writer_handle = tokio::spawn(async move {
        let mut stdout = tokio::io::stdout();
        while let Some(line) = rx.recv().await {
            if stdout.write_all(line.as_bytes()).await.is_err() {
                break;
            }
            if stdout.write_all(b"\n").await.is_err() {
                break;
            }
            if stdout.flush().await.is_err() {
                break;
            }
        }
    });

    let stdin = tokio::io::stdin();
    let mut lines = BufReader::new(stdin).lines();

    while let Ok(Some(line)) = lines.next_line().await {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parsed: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(err) => {
                let err_resp = serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": {
                        "code": -32700,
                        "message": format!("Parse error: {err}")
                    }
                });
                if let Ok(serialized) = serde_json::to_string(&err_resp) {
                    let _ = tx.send(serialized);
                }
                continue;
            }
        };

        let st = Arc::clone(&state);
        let tx_clone = tx.clone();
        tokio::spawn(async move {
            if let Some(resp) = handle_jsonrpc_message(&st, &parsed).await {
                if let Ok(serialized) = serde_json::to_string(&resp) {
                    let _ = tx_clone.send(serialized);
                }
            }
        });
    }

    drop(tx);
    let _ = writer_handle.await;
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{load_config_raw, save_config};
    use crate::models::AppConfig;
    use crate::paths::RuntimeDirs;

    fn make_hub_test_paths(label: &str) -> (PathBuf, ManagerPaths) {
        let root = std::env::temp_dir().join(format!(
            "agy_mcp_hub_{}_{}_{}",
            label,
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let data_dir = root.join("data");
        std::fs::create_dir_all(&data_dir).unwrap();
        let paths = ManagerPaths::from_runtime_dirs(RuntimeDirs {
            data_dir: data_dir.clone(),
            assets_dir: data_dir,
            is_portable: true,
        });
        let cfg = AppConfig::default();
        save_config(&paths, &cfg).unwrap();
        (root, paths)
    }

    #[tokio::test]
    async fn mcp_protocol_handles_initialize_tools_resources_and_invoke() {
        let (root, paths) = make_hub_test_paths("proto");
        let state = Arc::new(HubState::new(
            paths.clone(),
            "http://127.0.0.1:45678".to_string(),
            "tok123".to_string(),
        ));

        let init_resp = handle_jsonrpc_message(
            &state,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "protocolVersion": "2025-03-26" }
            }),
        )
        .await
        .unwrap();
        assert_eq!(init_resp["result"]["serverInfo"]["name"], "agy-dock-hub");

        let notif_resp = handle_jsonrpc_message(
            &state,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "method": "notifications/initialized"
            }),
        )
        .await;
        assert!(notif_resp.is_none());

        // Check zh-CN and en entrypoint titles
        let mut cfg = load_config_raw(&paths).unwrap();
        cfg.ui.language = Some("zh-CN".to_string());
        save_config(&paths, &cfg).unwrap();
        let tools_zh = handle_jsonrpc_message(
            &state,
            &serde_json::json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
        )
        .await
        .unwrap();
        let open_tool_zh = &tools_zh["result"]["tools"][0];
        assert_eq!(open_tool_zh["name"], "open_plugin_hub");
        assert_eq!(
            open_tool_zh["_meta"]["com.google.antigravity/ui"]["entrypoints"][0]["type"],
            "global"
        );
        assert_eq!(
            open_tool_zh["_meta"]["com.google.antigravity/ui"]["entrypoints"][0]["title"],
            "插件中心"
        );

        cfg.ui.language = Some("en".to_string());
        save_config(&paths, &cfg).unwrap();
        let tools_en = handle_jsonrpc_message(
            &state,
            &serde_json::json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/list" }),
        )
        .await
        .unwrap();
        assert_eq!(
            tools_en["result"]["tools"][0]["_meta"]["com.google.antigravity/ui"]["entrypoints"][0]
                ["title"],
            "Plugin Hub"
        );

        let res_list = handle_jsonrpc_message(
            &state,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 14,
                "method": "resources/list",
                "params": {}
            }),
        )
        .await
        .unwrap();
        assert_eq!(
            res_list["result"]["resources"][0]["_meta"]["ui"]["csp"]["frameDomains"][0],
            "http://127.0.0.1:45678"
        );

        let res_read = handle_jsonrpc_message(
            &state,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "resources/read",
                "params": { "uri": HUB_RESOURCE_URI }
            }),
        )
        .await
        .unwrap();
        assert_eq!(
            res_read["result"]["contents"][0]["mimeType"],
            "text/html;profile=mcp-app"
        );
        assert_eq!(
            res_read["result"]["contents"][0]["_meta"]["ui"]["csp"]["frameDomains"][0],
            "http://127.0.0.1:45678"
        );

        let invoke_ok = handle_jsonrpc_message(
            &state,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {
                    "name": "agy_dock_invoke",
                    "arguments": { "cmd": "get_system_language", "args": {} }
                }
            }),
        )
        .await
        .unwrap();
        assert_eq!(invoke_ok["result"]["structuredContent"]["ok"], true);

        let invoke_native = handle_jsonrpc_message(
            &state,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 15,
                "method": "tools/call",
                "params": {
                    "name": "agy_dock_invoke",
                    "arguments": { "cmd": "list_native_plugins", "args": {} }
                }
            }),
        )
        .await
        .unwrap();
        assert_eq!(invoke_native["result"]["structuredContent"]["ok"], true);
        assert!(invoke_native["result"]["structuredContent"]["data"].is_array());

        let invoke_bad = handle_jsonrpc_message(
            &state,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": {
                    "name": "agy_dock_invoke",
                    "arguments": { "cmd": "unknown_cmd", "args": {} }
                }
            }),
        )
        .await
        .unwrap();
        assert_eq!(invoke_bad["result"]["isError"], true);
        assert_eq!(invoke_bad["result"]["structuredContent"]["ok"], false);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn settings_http_endpoint_enforces_token_and_injects_bridge() {
        let (root, paths) = make_hub_test_paths("http");
        let plugin_dir = paths.plugins_dir.join("demo-plugin");
        std::fs::create_dir_all(&plugin_dir).unwrap();
        std::fs::write(
            plugin_dir.join("settings.html"),
            "<!doctype html><html><head><title>Demo</title></head><body><h1>Hi</h1></body></html>",
        )
        .unwrap();

        let (status_unauth, _, _) = handle_settings_http_request(
            "GET",
            "/settings/demo-plugin?token=wrong",
            "secret",
            &paths,
        );
        assert_eq!(status_unauth, "401 Unauthorized");

        let (status_ok, ctype, body) = handle_settings_http_request(
            "GET",
            "/settings/demo-plugin?token=secret&theme=dark&lang=en",
            "secret",
            &paths,
        );
        assert_eq!(status_ok, "200 OK");
        assert!(ctype.starts_with("text/html"));
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("agy-plugin-settings-bridge"));
        assert!(html.contains("window.AGYPluginSettings"));
        assert!(html.contains("\"theme\":\"dark\""));

        let _ = std::fs::remove_dir_all(&root);
    }

    fn encode_base64_for_test(input: &[u8]) -> String {
        const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::new();
        for chunk in input.chunks(3) {
            let b0 = chunk[0];
            let b1 = *chunk.get(1).unwrap_or(&0);
            let b2 = *chunk.get(2).unwrap_or(&0);
            out.push(TABLE[(b0 >> 2) as usize] as char);
            out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
            if chunk.len() > 1 {
                out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
            } else {
                out.push('=');
            }
            if chunk.len() > 2 {
                out.push(TABLE[(b2 & 0x3f) as usize] as char);
            } else {
                out.push('=');
            }
        }
        out
    }

    #[tokio::test]
    async fn staged_dropped_package_flow_scans_installs_and_cleans_temp() {
        let (root, paths) = make_hub_test_paths("staged-drop");
        let state = Arc::new(HubState::new(
            paths.clone(),
            "http://127.0.0.1:45678".to_string(),
            "secret".to_string(),
        ));

        assert_eq!(decode_base64("SGVsbG8=").unwrap(), b"Hello");
        assert!(decode_base64("bad!").is_err());

        // Reject unsupported file extensions cleanly
        let bad_ext = dispatch_hub_invoke(
            &state,
            "stage_dropped_package_begin",
            &serde_json::json!({ "fileName": "readme.txt", "totalSize": 10 }),
        )
        .await;
        assert!(bad_ext.is_err());

        let mut buf = std::io::Cursor::new(Vec::new());
        {
            let mut zw = zip::ZipWriter::new(&mut buf);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("agy-plugin.json", opts).unwrap();
            std::io::Write::write_all(
                &mut zw,
                br#"{
                    "schemaVersion": 1,
                    "id": "demo.dropped-zip",
                    "name": "Dropped Zip Demo",
                    "version": "1.0.0",
                    "type": "node-cdp",
                    "command": "node",
                    "launchArgs": ["plugins\\demo.dropped-zip\\index.js"]
                }"#,
            )
            .unwrap();
            zw.start_file("index.js", opts).unwrap();
            std::io::Write::write_all(&mut zw, b"console.log('dropped ok');").unwrap();
            zw.finish().unwrap();
        }
        let zip_bytes = buf.into_inner();

        let begin = dispatch_hub_invoke(
            &state,
            "stage_dropped_package_begin",
            &serde_json::json!({
                "fileName": "demo-dropped-zip.zip",
                "totalSize": zip_bytes.len()
            }),
        )
        .await
        .unwrap();
        let upload_id = begin["uploadId"].as_str().unwrap().to_string();

        let temp_path = {
            let guard = state.staged_uploads.lock().await;
            guard.get(&upload_id).unwrap().path.clone()
        };
        assert!(temp_path.is_file());

        let split_at = (zip_bytes.len() / 2).max(1);
        for slice in [&zip_bytes[..split_at], &zip_bytes[split_at..]] {
            dispatch_hub_invoke(
                &state,
                "stage_dropped_package_chunk",
                &serde_json::json!({
                    "uploadId": upload_id,
                    "chunkBase64": encode_base64_for_test(slice)
                }),
            )
            .await
            .unwrap();
        }

        let scan_res = dispatch_hub_invoke(
            &state,
            "scan_staged_plugin_package",
            &serde_json::json!({ "uploadId": upload_id }),
        )
        .await
        .unwrap();
        assert_eq!(scan_res["blocked"], false);

        let install_res = dispatch_hub_invoke(
            &state,
            "install_staged_plugin_package",
            &serde_json::json!({
                "uploadId": upload_id,
                "overwrite": true,
                "allowLowRisk": false
            }),
        )
        .await
        .unwrap();
        assert_eq!(install_res["plugin"]["id"], "demo.dropped-zip");
        assert!(!temp_path.exists());
        assert!(paths.plugins_dir.join("demo.dropped-zip").join("index.js").is_file());

        // Also test discard cleanup
        let begin_discard = dispatch_hub_invoke(
            &state,
            "stage_dropped_package_begin",
            &serde_json::json!({ "fileName": "discard.zip", "totalSize": 10 }),
        )
        .await
        .unwrap();
        let discard_id = begin_discard["uploadId"].as_str().unwrap().to_string();
        let discard_path = {
            let guard = state.staged_uploads.lock().await;
            guard.get(&discard_id).unwrap().path.clone()
        };
        assert!(discard_path.is_file());
        dispatch_hub_invoke(
            &state,
            "discard_staged_plugin_package",
            &serde_json::json!({ "uploadId": discard_id }),
        )
        .await
        .unwrap();
        assert!(!discard_path.exists());

        let _ = std::fs::remove_dir_all(&root);
    }
}
