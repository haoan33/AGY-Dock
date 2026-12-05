use crate::agy_config;
use crate::config::{load_config, read_text_strip_bom, write_bytes_atomic, write_json_atomic};
use crate::marketplace::{
    build_http_client, is_file_cache_fresh, resolve_repo_catalog_url, seeded_catalog_candidates,
    validate_marketplace_url,
};
use crate::models::{
    InstallMcpServerPayload, McpCatalogServer, McpMarketplaceResult, McpOverview,
};
use crate::paths::ManagerPaths;
use chrono::Local;
use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use url::Url;

const MAX_MCP_CATALOG_BYTES: usize = 8 * 1024 * 1024; // 8 MB
const CACHE_TTL_SECS: u64 = 2 * 60 * 60; // 2 hours
const DEFAULT_MCP_REGISTRY_URL: &str = "https://github.com/mcp";

pub const VALID_MCP_CATEGORY_CODES: &[&str] = &[
    "dev",
    "browser",
    "search",
    "database",
    "cloud",
    "docs",
    "design",
    "ai",
    "finance",
    "security",
];

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawMcpCatalog {
    #[serde(default)]
    schema_version: u32,
    #[serde(default)]
    registry_url: String,
    #[serde(default)]
    updated_at: String,
    #[serde(default)]
    servers: Vec<McpCatalogServer>,
}

fn cache_file_path(paths: &ManagerPaths) -> PathBuf {
    paths.data_dir.join("cache").join("mcp-catalog.json")
}

fn normalize_mcp_categories(raw: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in raw {
        let code = item.trim().to_ascii_lowercase();
        if VALID_MCP_CATEGORY_CODES.contains(&code.as_str()) && seen.insert(code.clone()) {
            out.push(code);
        }
    }
    if out.is_empty() {
        out.push("dev".to_string());
    }
    out
}

fn parse_mcp_catalog_bytes(bytes: &[u8]) -> Result<RawMcpCatalog, String> {
    let mut parsed: RawMcpCatalog =
        serde_json::from_slice(bytes).map_err(|e| format!("解析 MCP 市场清单失败: {e}"))?;
    if parsed.schema_version != 1 {
        return Err("不支持的 MCP 市场清单 schemaVersion".to_string());
    }
    for s in &mut parsed.servers {
        s.categories = normalize_mcp_categories(&s.categories);
        if s.tier != "official" && s.tier != "third-party" {
            s.tier = "third-party".to_string();
        }
        if s.transport.is_empty() {
            s.transport = if !s.remote_url.is_empty() && !s.command.is_empty() {
                "both".to_string()
            } else if !s.remote_url.is_empty() {
                "http".to_string()
            } else {
                "stdio".to_string()
            };
        }
        if s.server_key.trim().is_empty() {
            s.server_key = s
                .id
                .rsplit('/')
                .next()
                .unwrap_or(&s.id)
                .to_ascii_lowercase();
        }
    }
    Ok(parsed)
}

#[derive(Clone)]
struct InstalledMcpMatch {
    key: String,
    config_path: String,
    can_delete: bool,
}

fn load_installed_mcp_signatures(
    paths: &ManagerPaths,
) -> (
    HashMap<String, InstalledMcpMatch>,
    HashMap<String, InstalledMcpMatch>,
) {
    let mut by_key_lower: HashMap<String, InstalledMcpMatch> = HashMap::new();
    let mut by_url_or_pkg: HashMap<String, InstalledMcpMatch> = HashMap::new();

    let overview = agy_config::get_mcp_overview(paths);
    for srv in overview.servers {
        let info = InstalledMcpMatch {
            key: srv.id.clone(),
            config_path: srv.config_path.clone(),
            can_delete: srv.can_delete,
        };
        let key_lower = srv.id.trim().to_ascii_lowercase();
        if by_key_lower
            .get(&key_lower)
            .map(|p| !p.can_delete && info.can_delete)
            .unwrap_or(true)
        {
            by_key_lower.insert(key_lower, info.clone());
        }
        if let Some(u) = srv.url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let u_key = u.trim_end_matches('/').to_ascii_lowercase();
            if by_url_or_pkg
                .get(&u_key)
                .map(|p| !p.can_delete && info.can_delete)
                .unwrap_or(true)
            {
                by_url_or_pkg.insert(u_key, info.clone());
            }
        }
        for arg in &srv.args {
            let trimmed = arg.trim();
            if trimmed.len() >= 3 && !trimmed.starts_with('-') {
                let a_key = trimmed.to_ascii_lowercase();
                if by_url_or_pkg
                    .get(&a_key)
                    .map(|p| !p.can_delete && info.can_delete)
                    .unwrap_or(true)
                {
                    by_url_or_pkg.insert(a_key, info.clone());
                }
            }
        }
    }
    (by_key_lower, by_url_or_pkg)
}

pub fn hydrate_mcp_installed_status(paths: &ManagerPaths, result: &mut McpMarketplaceResult) {
    let (by_key_lower, by_url_or_pkg) = load_installed_mcp_signatures(paths);
    let mut official_count = 0usize;
    let mut third_party_count = 0usize;

    for srv in &mut result.servers {
        let mut matched: Option<InstalledMcpMatch> = None;
        let sk_lower = srv.server_key.trim().to_ascii_lowercase();
        if let Some(m) = by_key_lower.get(&sk_lower) {
            matched = Some(m.clone());
        }
        if matched.is_none() {
            let id_lower = srv.id.trim().to_ascii_lowercase();
            if let Some(m) = by_key_lower.get(&id_lower) {
                matched = Some(m.clone());
            }
        }
        if matched.is_none() && !srv.remote_url.is_empty() {
            let u = srv.remote_url.trim().trim_end_matches('/').to_ascii_lowercase();
            if let Some(m) = by_url_or_pkg.get(&u) {
                matched = Some(m.clone());
            }
        }
        if matched.is_none() {
            for arg in &srv.args {
                let a = arg.trim().to_ascii_lowercase();
                if a.len() >= 3 && !a.starts_with('-') {
                    if let Some(m) = by_url_or_pkg.get(&a) {
                        matched = Some(m.clone());
                        break;
                    }
                }
            }
        }

        if let Some(m) = matched {
            srv.installed = true;
            srv.installed_key = m.key;
            srv.installed_config_path = m.config_path;
            srv.can_uninstall = m.can_delete;
        } else {
            srv.installed = false;
            srv.installed_key.clear();
            srv.installed_config_path.clear();
            srv.can_uninstall = false;
        }

        if srv.tier == "official" {
            official_count += 1;
        } else {
            third_party_count += 1;
        }
    }

    result.total_count = result.servers.len();
    result.official_count = official_count;
    result.third_party_count = third_party_count;
}

fn build_result(
    paths: &ManagerPaths,
    raw: RawMcpCatalog,
    source: &str,
    message: String,
    checked_at: String,
) -> McpMarketplaceResult {
    let mut out = McpMarketplaceResult {
        status: "ok".to_string(),
        source: source.to_string(),
        registry_url: if raw.registry_url.trim().is_empty() {
            DEFAULT_MCP_REGISTRY_URL.to_string()
        } else {
            raw.registry_url
        },
        updated_at: raw.updated_at,
        total_count: raw.servers.len(),
        official_count: 0,
        third_party_count: 0,
        servers: raw.servers,
        message,
        checked_at,
    };
    hydrate_mcp_installed_status(paths, &mut out);
    out
}

fn try_load_local_file(path: &Path) -> Option<RawMcpCatalog> {
    if !path.is_file() {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    if bytes.len() > MAX_MCP_CATALOG_BYTES {
        return None;
    }
    parse_mcp_catalog_bytes(&bytes).ok()
}

pub async fn fetch_mcp_marketplace(paths: &ManagerPaths, force: bool) -> McpMarketplaceResult {
    let checked_at = Local::now().to_rfc3339();
    let cache_path = cache_file_path(paths);

    // 1. Instant local disk cache hit when not forced and still fresh (< 2h)
    if !force && is_file_cache_fresh(&cache_path, CACHE_TTL_SECS) {
        if let Some(cached) = try_load_local_file(&cache_path) {
            return build_result(
                paths,
                cached,
                "cache",
                crate::i18n::tr("已从本地缓存秒开 MCP 清单", "Loaded MCP catalog from local cache")
                    .to_string(),
                checked_at,
            );
        }
    }

    // 2. Fetch latest pre-built & localized catalog from GitHub raw
    let cfg = load_config(paths).unwrap_or_default();
    let remote_url = resolve_repo_catalog_url(&cfg, "mcp-catalog.json");
    let mut remote_err = String::new();

    if validate_marketplace_url(&remote_url).is_ok() {
        if let Ok(client) = build_http_client(&cfg, 12) {
            match client
                .get(&remote_url)
                .timeout(Duration::from_secs(12))
                .header("Accept", "application/json")
                .header("Cache-Control", "no-store")
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => {
                    match resp.bytes().await {
                        Ok(bytes) if bytes.len() <= MAX_MCP_CATALOG_BYTES => {
                            match parse_mcp_catalog_bytes(&bytes) {
                                Ok(parsed) => {
                                    let _ = write_bytes_atomic(&cache_path, &bytes);
                                    return build_result(
                                        paths,
                                        parsed,
                                        "remote-catalog",
                                        crate::i18n::tr(
                                            "已同步最新 GitHub MCP 商店清单",
                                            "Synced latest GitHub MCP Registry catalog",
                                        )
                                        .to_string(),
                                        checked_at,
                                    );
                                }
                                Err(err) => remote_err = err,
                            }
                        }
                        Ok(_) => remote_err = "MCP 清单体积超出限制".to_string(),
                        Err(err) => remote_err = format!("读取 MCP 清单失败: {err}"),
                    }
                }
                Ok(resp) => remote_err = format!("MCP 清单返回 HTTP {}", resp.status().as_u16()),
                Err(err) => remote_err = format!("请求 MCP 清单失败: {err}"),
            }
        }
    }

    // 3. Fallback to local disk cache (even if stale)
    if let Some(cached) = try_load_local_file(&cache_path) {
        return build_result(
            paths,
            cached,
            "cache-fallback",
            crate::i18n::tr(
                "暂无法连接云端更新，已显示本地缓存的 MCP 清单",
                "Showing cached MCP catalog while remote sync is unavailable",
            )
            .to_string(),
            checked_at,
        );
    }

    // 4. Fallback to bundled / seeded mcp-catalog.json next to executable or repo root
    for candidate in seeded_catalog_candidates(paths, "mcp-catalog.json") {
        if let Some(seeded) = try_load_local_file(&candidate) {
            return build_result(
                paths,
                seeded,
                "bundled-catalog",
                crate::i18n::tr(
                    "已加载内置 GitHub MCP 商店清单",
                    "Loaded bundled GitHub MCP Registry catalog",
                )
                .to_string(),
                checked_at,
            );
        }
    }

    McpMarketplaceResult {
        status: "error".to_string(),
        source: "none".to_string(),
        registry_url: DEFAULT_MCP_REGISTRY_URL.to_string(),
        updated_at: String::new(),
        total_count: 0,
        official_count: 0,
        third_party_count: 0,
        servers: Vec::new(),
        message: if remote_err.is_empty() {
            crate::i18n::tr("暂无法加载 MCP 商店清单", "Unable to load MCP Registry catalog")
                .to_string()
        } else {
            remote_err
        },
        checked_at,
    }
}

fn is_valid_mcp_server_key(key: &str) -> bool {
    let trimmed = key.trim();
    if trimmed.is_empty() || trimmed.len() > 80 {
        return false;
    }
    trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && !trimmed.contains("..")
}

pub fn install_marketplace_mcp(
    paths: &ManagerPaths,
    payload: InstallMcpServerPayload,
) -> Result<McpOverview, String> {
    let server_key = payload.server_key.trim().to_string();
    if !is_valid_mcp_server_key(&server_key) {
        return Err("MCP 服务标识仅允许字母、数字、点号、连字符和下划线（1-80 字符）".to_string());
    }

    let transport = payload.transport.trim().to_ascii_lowercase();
    let mut entry = Map::new();

    if transport == "http" {
        let raw_url = payload.remote_url.trim();
        let parsed = Url::parse(raw_url).map_err(|_| "无效的远程 MCP 地址".to_string())?;
        if !matches!(parsed.scheme(), "https" | "http") {
            return Err("远程 MCP 地址必须为 HTTP 或 HTTPS".to_string());
        }
        entry.insert("url".to_string(), Value::String(parsed.to_string()));
        let mut clean_headers = Map::new();
        for (k, v) in payload.headers {
            let kt = k.trim();
            let vt = v.trim();
            if !kt.is_empty() && !vt.is_empty() {
                clean_headers.insert(kt.to_string(), Value::String(vt.to_string()));
            }
        }
        if !clean_headers.is_empty() {
            entry.insert("headers".to_string(), Value::Object(clean_headers));
        }
    } else if transport == "stdio" {
        let cmd = payload.command.trim();
        if cmd.is_empty() {
            return Err("本机 MCP 启动命令不能为空".to_string());
        }
        entry.insert("command".to_string(), Value::String(cmd.to_string()));
        let args_val: Vec<Value> = payload
            .args
            .into_iter()
            .map(|a| a.trim().to_string())
            .filter(|a| !a.is_empty())
            .map(Value::String)
            .collect();
        entry.insert("args".to_string(), Value::Array(args_val));
        let mut clean_env = Map::new();
        for (k, v) in payload.env {
            let kt = k.trim();
            let vt = v.trim();
            if !kt.is_empty() && !vt.is_empty() {
                clean_env.insert(kt.to_string(), Value::String(vt.to_string()));
            }
        }
        if !clean_env.is_empty() {
            entry.insert("env".to_string(), Value::Object(clean_env));
        }
    } else {
        return Err(format!("不支持的 MCP 连接方式: {transport}"));
    }

    let config_path = agy_config::global_mcp_config_path(paths);
    if let Some(parent) = config_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;
    }

    let mut root = if config_path.is_file() {
        let raw = read_text_strip_bom(&config_path)?;
        serde_json::from_str::<Value>(&raw).unwrap_or_else(|_| serde_json::json!({}))
    } else {
        serde_json::json!({})
    };

    if !root.is_object() {
        root = serde_json::json!({});
    }
    let root_obj = root.as_object_mut().unwrap();
    if !root_obj.get("mcpServers").is_some_and(|v| v.is_object()) {
        root_obj.insert("mcpServers".to_string(), Value::Object(Map::new()));
    }
    let servers = root_obj
        .get_mut("mcpServers")
        .and_then(|v| v.as_object_mut())
        .ok_or_else(|| "无法写入 mcpServers 字段".to_string())?;

    servers.insert(server_key.clone(), Value::Object(entry));
    write_json_atomic(&config_path, &root)?;

    paths.log_info(&format!(
        "已从 MCP 商店安装并写入配置: {} ({})",
        server_key,
        config_path.display()
    ));
    Ok(agy_config::get_mcp_overview(paths))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::RuntimeDirs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_test_paths(label: &str) -> (PathBuf, ManagerPaths) {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "agy_mcp_market_{}_{}_{}",
            label,
            std::process::id(),
            nanos
        ));
        let data_dir = root.join("data");
        fs::create_dir_all(&data_dir).unwrap();
        let mut paths = ManagerPaths::from_runtime_dirs(RuntimeDirs {
            data_dir: data_dir.clone(),
            assets_dir: data_dir,
            is_portable: true,
        });
        paths.gemini_plugins_dir = root.join("gemini").join("config").join("plugins");
        paths.gemini_config_path = root.join("gemini").join("config").join("config.json");
        (root, paths)
    }

    #[test]
    fn install_marketplace_mcp_writes_stdio_and_http_and_hydrates_installed_state() {
        let (root, paths) = make_test_paths("install");

        // Install stdio MCP
        let ov1 = install_marketplace_mcp(
            &paths,
            InstallMcpServerPayload {
                server_key: "markitdown".to_string(),
                transport: "stdio".to_string(),
                command: "uvx".to_string(),
                args: vec!["markitdown-mcp".to_string()],
                env: HashMap::new(),
                remote_url: String::new(),
                headers: HashMap::new(),
            },
        )
        .unwrap();
        assert!(ov1.servers.iter().any(|s| s.id == "markitdown" && s.command == "uvx"));

        // Install HTTP MCP with Authorization header
        let mut headers = HashMap::new();
        headers.insert("Authorization".to_string(), "Bearer tok_123".to_string());
        let ov2 = install_marketplace_mcp(
            &paths,
            InstallMcpServerPayload {
                server_key: "context7".to_string(),
                transport: "http".to_string(),
                command: String::new(),
                args: vec![],
                env: HashMap::new(),
                remote_url: "https://mcp.context7.com/mcp".to_string(),
                headers,
            },
        )
        .unwrap();
        assert!(ov2.servers.iter().any(|s| s.id == "context7" && s.transport == "http"));

        // Verify hydration marks both as installed
        let raw = r#"{
            "schemaVersion": 1,
            "registryUrl": "https://github.com/mcp",
            "updatedAt": "2026-12-01T00:00:00Z",
            "servers": [
                {
                    "id": "microsoft/markitdown",
                    "serverKey": "markitdown",
                    "name": "Markitdown",
                    "tier": "official",
                    "categories": ["docs", "invalid"],
                    "transport": "stdio",
                    "command": "uvx",
                    "args": ["markitdown-mcp"]
                },
                {
                    "id": "io.github.upstash/context7",
                    "serverKey": "context7",
                    "name": "Context7",
                    "tier": "official",
                    "categories": ["dev"],
                    "transport": "http",
                    "remoteUrl": "https://mcp.context7.com/mcp"
                },
                {
                    "id": "alice/uninstalled",
                    "serverKey": "uninstalled",
                    "name": "Uninstalled",
                    "tier": "third-party",
                    "categories": [],
                    "transport": "stdio",
                    "command": "npx",
                    "args": ["-y", "alice-mcp"]
                }
            ]
        }"#;
        let parsed = parse_mcp_catalog_bytes(raw.as_bytes()).unwrap();
        let res = build_result(
            &paths,
            parsed,
            "cache",
            "ok".to_string(),
            "2026-12-01T00:00:00Z".to_string(),
        );
        assert_eq!(res.official_count, 2);
        assert_eq!(res.third_party_count, 1);
        assert!(res.servers[0].installed);
        assert_eq!(res.servers[0].categories, vec!["docs"]);
        assert!(res.servers[1].installed);
        assert!(!res.servers[2].installed);
        assert_eq!(res.servers[2].categories, vec!["dev"]);

        let _ = fs::remove_dir_all(&root);
    }
}
