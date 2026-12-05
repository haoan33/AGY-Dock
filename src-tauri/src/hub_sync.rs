use crate::config::load_config;
use crate::detector::snapshot_processes;
use crate::models::{AppConfig, APP_VERSION};
use crate::paths::ManagerPaths;
use crate::supervisor;
use std::fs;
use std::path::{Path, PathBuf};

pub const HUB_PLUGIN_DIR_NAME: &str = "agy-dock-hub";
pub const HUB_MCP_SERVER_KEY: &str = "hub";

const HUB_LOGO_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="64" height="64" aria-hidden="true">
  <defs>
    <linearGradient id="agy-chassis" x1="15%" y1="0%" x2="85%" y2="100%">
      <stop offset="0%" stop-color="#1E2735" />
      <stop offset="55%" stop-color="#121822" />
      <stop offset="100%" stop-color="#090D14" />
    </linearGradient>
    <linearGradient id="agy-rim" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.24" />
      <stop offset="50%" stop-color="#FFFFFF" stop-opacity="0.07" />
      <stop offset="100%" stop-color="#000000" stop-opacity="0.25" />
    </linearGradient>
    <linearGradient id="agy-glacier" x1="15%" y1="10%" x2="75%" y2="90%">
      <stop offset="0%" stop-color="#FFFFFF" />
      <stop offset="100%" stop-color="#DCE4EE" />
    </linearGradient>
    <linearGradient id="agy-cobalt" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#60A5FA" />
      <stop offset="48%" stop-color="#2563EB" />
      <stop offset="100%" stop-color="#1D4ED8" />
    </linearGradient>
    <linearGradient id="agy-emerald" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#6EE7B7" />
      <stop offset="100%" stop-color="#10B981" />
    </linearGradient>
  </defs>
  <rect x="20" y="20" width="472" height="472" rx="112" fill="url(#agy-chassis)" />
  <rect x="23" y="23" width="466" height="466" rx="109" fill="none" stroke="url(#agy-rim)" stroke-width="4" />
  <circle cx="256" cy="256" r="168" fill="none" stroke="#94A3B8" stroke-opacity="0.07" stroke-width="2" />
  <path d="M 256 108 C 242 108, 232 116, 224 132 L 114 366 C 110 374, 116 384, 126 384 L 174 384 C 182 384, 188 379, 192 371 L 256 226 Z" fill="url(#agy-glacier)" />
  <path d="M 274 128 L 398 366 C 402 374, 396 384, 386 384 L 338 384 C 330 384, 324 379, 320 371 L 264 244 L 264 132 C 264 124, 270 121, 274 128 Z" fill="url(#agy-cobalt)" />
  <rect x="218" y="334" width="76" height="36" rx="18" fill="url(#agy-cobalt)" />
  <circle cx="256" cy="284" r="21" fill="url(#agy-emerald)" />
</svg>
"##;

pub fn hub_plugin_dir(paths: &ManagerPaths) -> PathBuf {
    paths.gemini_plugins_dir.join(HUB_PLUGIN_DIR_NAME)
}

pub fn is_hub_enabled(cfg: &AppConfig) -> bool {
    cfg.ui.agy_sidebar_hub_enabled.unwrap_or(true)
}

fn clean_exe_path(path: &Path) -> String {
    let resolved = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let raw = resolved.to_string_lossy();
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        if !stripped.starts_with(r"UNC\") {
            return stripped.to_string();
        }
    }
    raw.into_owned()
}

fn write_text_if_changed(path: &Path, content: &str) -> Result<bool, String> {
    if let Ok(existing) = fs::read_to_string(path) {
        if existing == content {
            return Ok(false);
        }
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("创建目录失败 ({}): {e}", parent.display()))?;
    }
    fs::write(path, content.as_bytes())
        .map_err(|e| format!("写入文件失败 ({}): {e}", path.display()))?;
    Ok(true)
}

pub fn sync_antigravity_hub_plugin_with_exe(
    paths: &ManagerPaths,
    exe_path: &Path,
    data_dir_override: Option<&str>,
) -> Result<bool, String> {
    let dir = hub_plugin_dir(paths);
    let assets_dir = dir.join("assets");
    fs::create_dir_all(&assets_dir)
        .map_err(|e| format!("创建 Antigravity 插件中心目录失败 ({}): {e}", assets_dir.display()))?;

    let plugin_json = serde_json::json!({
        "name": "AGY Dock Plugin Hub",
        "displayName": "AGY Dock Plugin Hub",
        "version": APP_VERSION,
        "description": "Browse the AGY Dock plugin marketplace and manage external plugins directly inside Antigravity.",
        "author": "HaoAn",
        "homepage": "https://github.com/haoan33/AGY-Dock",
        "logo": "assets/logo.svg"
    });
    let plugin_json_str = serde_json::to_string_pretty(&plugin_json)
        .map_err(|e| format!("序列化 plugin.json 失败: {e}"))?
        + "\n";

    let exe_str = clean_exe_path(exe_path);
    let mut server_obj = serde_json::json!({
        "command": exe_str,
        "args": ["--mcp-plugin-hub"]
    });
    if let Some(data_dir) = data_dir_override.map(str::trim).filter(|s| !s.is_empty()) {
        server_obj["env"] = serde_json::json!({
            "AGY_MANAGER_DATA_DIR": data_dir
        });
    }
    let mcp_config = serde_json::json!({
        "mcpServers": {
            HUB_MCP_SERVER_KEY: server_obj
        }
    });
    let mcp_config_str = serde_json::to_string_pretty(&mcp_config)
        .map_err(|e| format!("序列化 mcp_config.json 失败: {e}"))?
        + "\n";

    let mut changed = false;
    changed |= write_text_if_changed(&dir.join("plugin.json"), &plugin_json_str)?;
    changed |= write_text_if_changed(&dir.join("mcp_config.json"), &mcp_config_str)?;
    changed |= write_text_if_changed(&assets_dir.join("logo.svg"), HUB_LOGO_SVG)?;

    if changed {
        paths.log_info(&format!("已同步 Antigravity 侧栏插件中心: {}", dir.display()));
    }
    Ok(changed)
}

pub fn sync_antigravity_hub_plugin(paths: &ManagerPaths) -> Result<bool, String> {
    let exe = std::env::current_exe()
        .map_err(|e| format!("无法获取当前 AGY Dock 可执行文件路径: {e}"))?;
    let env_data_dir = std::env::var("AGY_MANAGER_DATA_DIR").ok();
    sync_antigravity_hub_plugin_with_exe(paths, &exe, env_data_dir.as_deref())
}

pub fn stop_hub_processes() -> usize {
    let own_pid = std::process::id();
    let processes = snapshot_processes();
    let mut stopped = 0usize;
    for proc_item in processes {
        if proc_item.pid == 0 || proc_item.pid == own_pid {
            continue;
        }
        let name_lower = proc_item.name.to_ascii_lowercase();
        if !matches!(name_lower.as_str(), "agy dock.exe" | "agy-dock.exe") {
            continue;
        }
        if proc_item.command_line.contains("--mcp-plugin-hub")
            && supervisor::terminate_pid_win32(proc_item.pid)
        {
            stopped += 1;
        }
    }
    stopped
}

pub fn remove_antigravity_hub_plugin(paths: &ManagerPaths) -> Result<bool, String> {
    let _ = stop_hub_processes();
    let dir = hub_plugin_dir(paths);
    if !dir.exists() {
        return Ok(false);
    }
    fs::remove_dir_all(&dir)
        .map_err(|e| format!("移除 Antigravity 侧栏插件中心失败 ({}): {e}", dir.display()))?;
    paths.log_info(&format!("已移除 Antigravity 侧栏插件中心: {}", dir.display()));
    Ok(true)
}

pub fn sync_antigravity_hub_plugin_if_enabled(paths: &ManagerPaths) -> Result<bool, String> {
    let cfg = load_config(paths)?;
    if is_hub_enabled(&cfg) {
        sync_antigravity_hub_plugin(paths)
    } else {
        remove_antigravity_hub_plugin(paths)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::RuntimeDirs;

    fn make_test_paths(label: &str) -> (PathBuf, ManagerPaths) {
        let root = std::env::temp_dir().join(format!(
            "agy_hub_sync_{}_{}_{}",
            label,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let data_dir = root.join("data");
        let _ = fs::create_dir_all(&data_dir);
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
    fn sync_writes_plugin_files_is_idempotent_and_removes_cleanly() {
        let (root, paths) = make_test_paths("cycle");
        let fake_exe = root.join("AGY Dock.exe");
        fs::write(&fake_exe, []).unwrap();

        let first = sync_antigravity_hub_plugin_with_exe(&paths, &fake_exe, Some("D:\\CustomData"))
            .expect("first sync should succeed");
        assert!(first, "first sync should write files");

        let hub_dir = hub_plugin_dir(&paths);
        assert!(hub_dir.join("plugin.json").is_file());
        assert!(hub_dir.join("mcp_config.json").is_file());
        assert!(hub_dir.join("assets").join("logo.svg").is_file());

        let mcp_raw = fs::read_to_string(hub_dir.join("mcp_config.json")).unwrap();
        let mcp_json: serde_json::Value = serde_json::from_str(&mcp_raw).unwrap();
        assert_eq!(mcp_json["mcpServers"]["hub"]["args"][0], "--mcp-plugin-hub");
        assert_eq!(
            mcp_json["mcpServers"]["hub"]["env"]["AGY_MANAGER_DATA_DIR"],
            "D:\\CustomData"
        );

        let second = sync_antigravity_hub_plugin_with_exe(&paths, &fake_exe, Some("D:\\CustomData"))
            .expect("second sync should succeed");
        assert!(!second, "second sync with identical inputs should be a no-op");

        let removed = remove_antigravity_hub_plugin(&paths).expect("remove should succeed");
        assert!(removed);
        assert!(!hub_dir.exists());

        let _ = fs::remove_dir_all(&root);
    }
}
