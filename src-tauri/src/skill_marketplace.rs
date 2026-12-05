use crate::agy_config;
use crate::config::{load_config, read_text_strip_bom, write_bytes_atomic};
use crate::marketplace::{
    build_http_client, is_file_cache_fresh, resolve_repo_catalog_url, seeded_catalog_candidates,
    validate_marketplace_url,
};
use crate::models::{InstallSkillPayload, SkillCatalogItem, SkillInfo, SkillMarketplaceResult};
use crate::paths::ManagerPaths;
use chrono::Local;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

const MAX_SKILL_CATALOG_BYTES: usize = 4 * 1024 * 1024; // 4 MB
const MAX_SINGLE_SKILL_FILE_BYTES: usize = 2 * 1024 * 1024; // 2 MB
const MAX_TOTAL_SKILL_INSTALL_BYTES: usize = 20 * 1024 * 1024; // 20 MB
const MAX_FILES_PER_SKILL: usize = 250;
const CACHE_TTL_SECS: u64 = 2 * 60 * 60; // 2 hours

pub const VALID_SKILL_CATEGORY_CODES: &[&str] = &[
    "docs",
    "frontend",
    "dev",
    "ai",
    "cloud",
    "design",
    "workflow",
];

const ALLOWED_OFFICIAL_SKILL_REPOS: &[&str] = &[
    "anthropics/skills",
    "vercel-labs/agent-skills",
    "openai/skills",
    "huggingface/skills",
    "google-gemini/gemini-skills",
];

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSkillCatalog {
    #[serde(default)]
    schema_version: u32,
    #[serde(default)]
    updated_at: String,
    #[serde(default)]
    skills: Vec<SkillCatalogItem>,
}

fn cache_file_path(paths: &ManagerPaths) -> PathBuf {
    paths.data_dir.join("cache").join("skills-catalog.json")
}

fn normalize_skill_categories(raw: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in raw {
        let code = item.trim().to_ascii_lowercase();
        if VALID_SKILL_CATEGORY_CODES.contains(&code.as_str()) && seen.insert(code.clone()) {
            out.push(code);
        }
    }
    if out.is_empty() {
        out.push("dev".to_string());
    }
    out
}

fn parse_skill_catalog_bytes(bytes: &[u8]) -> Result<RawSkillCatalog, String> {
    let mut parsed: RawSkillCatalog =
        serde_json::from_slice(bytes).map_err(|e| format!("解析 Skill 市场清单失败: {e}"))?;
    if parsed.schema_version != 1 {
        return Err("不支持的 Skill 市场清单 schemaVersion".to_string());
    }
    for sk in &mut parsed.skills {
        sk.categories = normalize_skill_categories(&sk.categories);
        if sk.tier != "official" && sk.tier != "third-party" {
            sk.tier = "official".to_string();
        }
        if sk.dir_name.trim().is_empty() {
            sk.dir_name = sk
                .id
                .rsplit('/')
                .next()
                .unwrap_or(&sk.id)
                .trim()
                .to_ascii_lowercase();
        }
    }
    Ok(parsed)
}

fn load_catalog_from_disk(path: &Path) -> Option<RawSkillCatalog> {
    let meta = fs::metadata(path).ok()?;
    if meta.len() as usize > MAX_SKILL_CATALOG_BYTES {
        return None;
    }
    let text = read_text_strip_bom(path).ok()?;
    parse_skill_catalog_bytes(text.as_bytes()).ok()
}

fn hydrate_installed_state(paths: &ManagerPaths, skills: &mut [SkillCatalogItem]) {
    let installed = agy_config::list_skills(paths);
    let mut installed_by_dir: HashMap<String, (String, String, bool)> = HashMap::new();
    let mut installed_by_name: HashMap<String, (String, String, bool)> = HashMap::new();
    for item in installed {
        let dir_key = item.dir_name.trim().to_ascii_lowercase();
        let name_key = item.name.trim().to_ascii_lowercase();
        let entry = (item.dir_name.clone(), item.path.clone(), item.can_delete);
        if !dir_key.is_empty() {
            let replace = installed_by_dir
                .get(&dir_key)
                .map(|prev| !prev.2 && entry.2)
                .unwrap_or(true);
            if replace {
                installed_by_dir.insert(dir_key, entry.clone());
            }
        }
        if !name_key.is_empty() {
            let replace = installed_by_name
                .get(&name_key)
                .map(|prev| !prev.2 && entry.2)
                .unwrap_or(true);
            if replace {
                installed_by_name.insert(name_key, entry);
            }
        }
    }

    for sk in skills.iter_mut() {
        let dir_key = sk.dir_name.trim().to_ascii_lowercase();
        let name_key = sk.name.trim().to_ascii_lowercase();
        if let Some((found_dir, found_path, can_del)) = installed_by_dir
            .get(&dir_key)
            .or_else(|| installed_by_name.get(&name_key))
        {
            sk.installed = true;
            sk.installed_dir = found_dir.clone();
            sk.installed_path = found_path.clone();
            sk.can_uninstall = *can_del;
        } else {
            sk.installed = false;
            sk.installed_dir.clear();
            sk.installed_path.clear();
            sk.can_uninstall = false;
        }
    }
}

fn build_result(
    paths: &ManagerPaths,
    mut raw: RawSkillCatalog,
    source: &str,
    message: String,
) -> SkillMarketplaceResult {
    hydrate_installed_state(paths, &mut raw.skills);
    let total_count = raw.skills.len();
    let official_count = raw.skills.iter().filter(|s| s.tier == "official").count();
    let third_party_count = total_count.saturating_sub(official_count);
    SkillMarketplaceResult {
        status: "ok".to_string(),
        source: source.to_string(),
        updated_at: raw.updated_at,
        total_count,
        official_count,
        third_party_count,
        skills: raw.skills,
        message,
        checked_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
    }
}

pub async fn fetch_skill_marketplace(paths: &ManagerPaths, force: bool) -> SkillMarketplaceResult {
    let cache_path = cache_file_path(paths);

    // 1. Fresh local disk cache unless force refresh
    if !force && is_file_cache_fresh(&cache_path, CACHE_TTL_SECS) {
        if let Some(cached) = load_catalog_from_disk(&cache_path) {
            if !cached.skills.is_empty() {
                return build_result(paths, cached, "cache", String::new());
            }
        }
    }

    // 2. Fetch remote skills-catalog.json
    let cfg = load_config(paths).unwrap_or_default();
    let remote_url = resolve_repo_catalog_url(&cfg, "skills-catalog.json");
    let mut remote_err = String::new();

    if let Ok(validated) = validate_marketplace_url(&remote_url) {
        if let Ok(client) = build_http_client(&cfg, 20) {
            match client.get(validated).send().await {
                Ok(resp) if resp.status().is_success() => match resp.bytes().await {
                    Ok(bytes) if bytes.len() <= MAX_SKILL_CATALOG_BYTES => {
                        match parse_skill_catalog_bytes(&bytes) {
                            Ok(parsed) => {
                                let _ = write_bytes_atomic(&cache_path, &bytes);
                                return build_result(paths, parsed, "remote", String::new());
                            }
                            Err(e) => remote_err = e,
                        }
                    }
                    Ok(_) => remote_err = "远程 Skill 清单体积超过限制".to_string(),
                    Err(e) => remote_err = format!("读取远程 Skill 清单失败: {e}"),
                },
                Ok(resp) => remote_err = format!("远程 Skill 清单返回 HTTP {}", resp.status()),
                Err(e) => remote_err = format!("连接远程 Skill 清单失败: {e}"),
            }
        }
    }

    // 3. Stale cache fallback
    if let Some(cached) = load_catalog_from_disk(&cache_path) {
        if !cached.skills.is_empty() {
            return build_result(
                paths,
                cached,
                "stale-cache",
                format!("已使用本地缓存（在线刷新失败：{remote_err}）"),
            );
        }
    }

    // 4. Seeded local skills-catalog.json fallback
    for candidate in seeded_catalog_candidates(paths, "skills-catalog.json") {
        if let Some(seeded) = load_catalog_from_disk(&candidate) {
            if !seeded.skills.is_empty() {
                return build_result(paths, seeded, "bundled", String::new());
            }
        }
    }

    SkillMarketplaceResult {
        status: "error".to_string(),
        source: "none".to_string(),
        updated_at: String::new(),
        total_count: 0,
        official_count: 0,
        third_party_count: 0,
        skills: Vec::new(),
        message: if remote_err.is_empty() {
            "暂无法加载官方 Skill 清单，请稍后刷新重试".to_string()
        } else {
            remote_err
        },
        checked_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
    }
}

pub fn validate_skill_dir_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err("Skill 目录名长度无效（需 1-64 个字符）".to_string());
    }
    let first_ok = trimmed
        .chars()
        .next()
        .is_some_and(|c| c.is_ascii_alphanumeric());
    let chars_ok = trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if !first_ok || !chars_ok || trimmed.contains("..") {
        return Err("Skill 目录名仅允许字母、数字、点、短横线和下划线".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn validate_official_skill_repo(repo: &str) -> Result<String, String> {
    let clean = repo.trim();
    if ALLOWED_OFFICIAL_SKILL_REPOS
        .iter()
        .any(|allowed| allowed.eq_ignore_ascii_case(clean))
    {
        Ok(clean.to_string())
    } else {
        Err(format!("不允许从此仓库安装官方 Skill: {clean}"))
    }
}

pub fn validate_safe_relative_path(raw: &str) -> Result<PathBuf, String> {
    let cleaned = raw.trim().replace('\\', "/");
    if cleaned.is_empty()
        || cleaned.starts_with('/')
        || cleaned.contains('\0')
        || cleaned.contains(':')
    {
        return Err(format!("非法的文件路径: {raw}"));
    }
    let rel = Path::new(&cleaned);
    let mut out = PathBuf::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(part) => out.push(part),
            _ => return Err(format!("不允许的路径片段: {raw}")),
        }
    }
    if out.as_os_str().is_empty() {
        return Err("文件路径不能为空".to_string());
    }
    Ok(out)
}

fn encode_url_path(path_str: &str) -> String {
    path_str
        .split('/')
        .filter(|s| !s.is_empty())
        .map(|seg| url::form_urlencoded::byte_serialize(seg.as_bytes()).collect::<String>())
        .collect::<Vec<_>>()
        .join("/")
}

pub async fn install_marketplace_skill(
    paths: &ManagerPaths,
    payload: InstallSkillPayload,
) -> Result<Vec<SkillInfo>, String> {
    let dir_name = validate_skill_dir_name(&payload.dir_name)?;
    let repo = validate_official_skill_repo(&payload.repo)?;
    let branch = {
        let b = payload.branch.trim();
        if b.is_empty() {
            "main".to_string()
        } else if b
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/'))
            && !b.contains("..")
        {
            b.to_string()
        } else {
            return Err("无效的仓库分支名称".to_string());
        }
    };

    let repo_path_rel = validate_safe_relative_path(&payload.repo_path)?;
    let repo_path_str = repo_path_rel
        .to_string_lossy()
        .replace('\\', "/");

    let files: Vec<String> = if payload.files.is_empty() {
        vec!["SKILL.md".to_string()]
    } else {
        payload.files.clone()
    };
    if files.len() > MAX_FILES_PER_SKILL {
        return Err(format!(
            "Skill 包含文件过多（{} 个），超过安全上限",
            files.len()
        ));
    }

    let mut validated_files: Vec<(String, PathBuf)> = Vec::with_capacity(files.len());
    let mut has_skill_md = false;
    for raw_file in &files {
        let rel = validate_safe_relative_path(raw_file)?;
        let norm = rel.to_string_lossy().replace('\\', "/");
        if norm.eq_ignore_ascii_case("SKILL.md") {
            has_skill_md = true;
        }
        validated_files.push((norm, rel));
    }
    if !has_skill_md {
        return Err("待安装的 Skill 缺少核心 SKILL.md 文件".to_string());
    }

    let cfg = load_config(paths).unwrap_or_default();
    let client = build_http_client(&cfg, 30)?;

    let skills_root = agy_config::global_skills_dir(paths);
    fs::create_dir_all(&skills_root).map_err(|e| format!("创建全局 Skills 目录失败: {e}"))?;

    let staging_dir = skills_root.join(format!(
        ".staging-{}-{}",
        dir_name,
        SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ));
    if staging_dir.exists() {
        let _ = fs::remove_dir_all(&staging_dir);
    }
    fs::create_dir_all(&staging_dir).map_err(|e| format!("创建安装临时目录失败: {e}"))?;

    let encoded_branch = encode_url_path(&branch);
    let encoded_repo_path = encode_url_path(&repo_path_str);
    let mut total_bytes: usize = 0;

    let download_result: Result<(), String> = async {
        for (norm_rel, rel_path) in &validated_files {
            let encoded_rel = encode_url_path(norm_rel);
            let file_url = format!(
                "https://raw.githubusercontent.com/{repo}/{encoded_branch}/{encoded_repo_path}/{encoded_rel}"
            );
            let resp = client
                .get(&file_url)
                .send()
                .await
                .map_err(|e| format!("下载 {norm_rel} 失败: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("下载 {norm_rel} 返回 HTTP {}", resp.status()));
            }
            let bytes = resp
                .bytes()
                .await
                .map_err(|e| format!("读取 {norm_rel} 内容失败: {e}"))?;
            if bytes.len() > MAX_SINGLE_SKILL_FILE_BYTES {
                return Err(format!("文件 {norm_rel} 超过单文件体积上限 (2 MB)"));
            }
            total_bytes = total_bytes.saturating_add(bytes.len());
            if total_bytes > MAX_TOTAL_SKILL_INSTALL_BYTES {
                return Err("该 Skill 总体积超过安全上限 (20 MB)".to_string());
            }

            let dst = staging_dir.join(rel_path);
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("创建子目录失败: {e}"))?;
            }
            fs::write(&dst, &bytes).map_err(|e| format!("保存文件 {norm_rel} 失败: {e}"))?;
        }
        Ok(())
    }
    .await;

    if let Err(err) = download_result {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(err);
    }

    let final_dir = skills_root.join(&dir_name);
    let backup_dir = skills_root.join(format!(".backup-{dir_name}"));
    if backup_dir.exists() {
        let _ = fs::remove_dir_all(&backup_dir);
    }
    let had_existing = final_dir.exists();
    if had_existing {
        if let Err(e) = fs::rename(&final_dir, &backup_dir) {
            let _ = fs::remove_dir_all(&staging_dir);
            return Err(format!("无法替换现有 Skill 目录（可能正被占用）: {e}"));
        }
    }

    if let Err(e) = fs::rename(&staging_dir, &final_dir) {
        let _ = fs::remove_dir_all(&staging_dir);
        if had_existing && backup_dir.exists() {
            let _ = fs::rename(&backup_dir, &final_dir);
        }
        return Err(format!("写入 Skill 目录失败: {e}"));
    }
    if backup_dir.exists() {
        let _ = fs::remove_dir_all(&backup_dir);
    }

    let p = paths.clone();
    tokio::task::spawn_blocking(move || agy_config::list_skills(&p))
        .await
        .map_err(|e| format!("刷新 Skills 列表失败: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::RuntimeDirs;

    fn make_test_paths(label: &str) -> (PathBuf, ManagerPaths) {
        let root = std::env::temp_dir().join(format!(
            "agy_skill_mkt_{}_{}",
            label,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        let data_dir = root.join("data");
        let home_dir = root.join("home");
        fs::create_dir_all(&data_dir).unwrap();
        fs::create_dir_all(&home_dir).unwrap();
        let mut paths = ManagerPaths::from_runtime_dirs(RuntimeDirs {
            data_dir: data_dir.clone(),
            assets_dir: data_dir,
            is_portable: true,
        });
        paths.gemini_plugins_dir = home_dir.join(".gemini").join("config").join("plugins");
        paths.gemini_config_path = home_dir.join(".gemini").join("config").join("config.json");
        (root, paths)
    }

    #[test]
    fn validates_skill_dir_repo_and_paths_strictly() {
        assert!(validate_skill_dir_name("pdf").is_ok());
        assert!(validate_skill_dir_name("react-best-practices").is_ok());
        assert!(validate_skill_dir_name("../evil").is_err());
        assert!(validate_skill_dir_name("a/b").is_err());

        assert!(validate_official_skill_repo("anthropics/skills").is_ok());
        assert!(validate_official_skill_repo("unknown/evil-repo").is_err());

        assert!(validate_safe_relative_path("SKILL.md").is_ok());
        assert!(validate_safe_relative_path("references/guide.md").is_ok());
        assert!(validate_safe_relative_path("../escape.txt").is_err());
        assert!(validate_safe_relative_path("/abs/path").is_err());
    }

    #[test]
    fn hydrates_installed_state_from_global_skills_dir() {
        let (root, paths) = make_test_paths("hydrate");
        let pdf_dir = agy_config::global_skills_dir(&paths).join("pdf");
        fs::create_dir_all(&pdf_dir).unwrap();
        fs::write(
            pdf_dir.join("SKILL.md"),
            "---\nname: pdf\ndescription: PDF tools\n---\n# PDF\n",
        )
        .unwrap();

        let mut items = vec![
            SkillCatalogItem {
                id: "anthropics/skills/pdf".to_string(),
                dir_name: "pdf".to_string(),
                name: "pdf".to_string(),
                ..Default::default()
            },
            SkillCatalogItem {
                id: "vercel-labs/agent-skills/react-best-practices".to_string(),
                dir_name: "react-best-practices".to_string(),
                name: "react-best-practices".to_string(),
                ..Default::default()
            },
        ];

        hydrate_installed_state(&paths, &mut items);
        assert!(items[0].installed);
        assert_eq!(items[0].installed_dir, "pdf");
        assert!(!items[1].installed);

        let _ = fs::remove_dir_all(&root);
    }
}
