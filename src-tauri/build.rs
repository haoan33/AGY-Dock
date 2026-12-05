use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let hub_src = manifest_dir
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("dist-mcp-hub")
        .join("mcp-hub.html");
    let hub_dst = out_dir.join("mcp-hub.html");

    println!("cargo:rerun-if-changed={}", hub_src.display());

    if hub_src.is_file() {
        let content = fs::read(&hub_src).expect("failed to read dist-mcp-hub/mcp-hub.html");
        fs::write(&hub_dst, content).expect("failed to copy mcp-hub.html to OUT_DIR");
    } else {
        let fallback = r#"<!doctype html>
<html lang="zh-CN">
  <head><meta charset="utf-8" /><title>AGY Dock Plugin Hub</title></head>
  <body style="font-family:system-ui,sans-serif;padding:24px;">
    <p>AGY Dock Plugin Hub bundle not built yet. Run <code>npm run build:mcp-hub</code>.</p>
  </body>
</html>
"#;
        fs::write(&hub_dst, fallback.as_bytes()).expect("failed to write fallback mcp-hub.html");
    }

    tauri_build::build()
}
