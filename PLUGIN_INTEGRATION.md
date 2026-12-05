# AGY Dock — External Plugin Integration Specification

This document defines the complete engineering contract for building, adapting, packaging, and publishing external plugins for **AGY Dock** (`AGY-Launcher`).

It is organized into three parts:
- **[Part 1: Building an AGY Dock Plugin from Scratch](#part-1-building-an-agy-dock-plugin-from-scratch)** — Architecture, directory layout, `agy-plugin.json` manifest, process lifecycle, CDP discovery, `settings.html` UI SDK, and the Safe Process Bridge (`AGY_BRIDGE_URL`).
- **[Part 2: Adapting an Existing Standalone Plugin for AGY Dock](#part-2-adapting-an-existing-standalone-plugin-for-agy-dock)** — Concrete checklist of standalone lifecycle, auto-update, uninstall, auto-start, shortcut-patching, and watchdog files/behaviors you **must remove** so your plugin runs cleanly under AGY Dock without conflicts or security blocks.
- **[Part 3: Security Screening & Publishing to the AGY Dock Marketplace](#part-3-security-screening--publishing-to-the-agy-dock-marketplace)** — Static security scanner rules, GitHub Release packaging conventions, Official vs. Third-Party Marketplace submission, and automatic release synchronization.

---

## Part 1: Building an AGY Dock Plugin from Scratch

### 1.1 Architecture & Supported Plugin Types

AGY Dock manages external plugins as **isolated companion processes** outside the Google Antigravity IDE binary (`Antigravity.exe`, `app.asar`, `version.dll`). Integrating a plugin requires **zero per-plugin UI code** in AGY Dock: cards, monograms, status pills, toggles, search, logs, and detail pages are rendered automatically from your manifest and runtime probes.

Choose one of the supported pure-script `type` values:

| Category | `type` | Behavior |
| :--- | :--- | :--- |
| **CDP UI Plugins** | `node-cdp` (recommended), `custom-cdp` | Wait for Antigravity's Chrome DevTools Protocol (`DevToolsActivePort`) to become ready, then attach and inject or interact via CDP. |
| **Background Companion Plugins** | `node-companion` (recommended), `ps-companion`, `py-companion` | Start immediately whenever `Antigravity.exe` launches (without waiting for CDP) and stop automatically when all `Antigravity.exe` main windows exit. Ideal for process monitors, subagent cleanup, and background helpers. |

> **No Compiled Binaries (`exe-cdp` Banned):** `type: "exe-cdp"` and compiled executables (`.exe`, `.dll`, `.msi`, `.bat`, `.cmd`, `.vbs`, `.hta`) are **blocked** from marketplace publishing and package installs. Build plugins as transparent, plain-text scripts (`Node.js`, `PowerShell`, or `Python`). Note that `node-cdp` and `node-companion` automatically reuse Antigravity's bundled Electron-Node runtime when system Node.js is not installed.

---

### 1.2 Directory Layout & Package Format

At runtime, AGY Dock extracts installed plugins under its data directory:

```text
AGY-Launcher/
  plugins.json
  logs/
    <plugin-id>.out.log
    <plugin-id>.err.log
  plugins/
    <plugin-id>/
      agy-plugin.json        # Unified plugin manifest (schemaVersion: 1)
      index.js               # Entry script (or index.mjs / index.ps1 / index.py)
      settings.html          # Optional self-contained settings UI
      settings.json          # Optional user settings (preserved on upgrades)
      lib/                   # Supporting modules & static assets
```

To distribute a plugin for one-click install (drag-and-drop in **My Plugins** or **Plugin Marketplace**), package it as a `.zip` (or `.agypkg` / `.agy-plugin`) archive with `agy-plugin.json` at the archive root (or inside a single top-level wrapper folder):

```text
<github-owner>.<slug>-v<version>.zip
├── agy-plugin.json
├── index.mjs
├── settings.html            # Optional
├── package.json             # Optional language metadata
└── lib/
```

#### Plugin ID Naming Rule
- Format: `^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$` (cannot contain `..` or end with `.`).
- **Standard Requirement (New Official & Third-Party Plugins)**: Every new plugin **MUST** use `<github-owner>.<slug>` in lowercase owner format (for example, `alice.subagent-cleaner` or `antigravity-dock-plugins-community.context-mode`), matching the GitHub user or organization of the standalone repository that hosts its releases.
- **Legacy Official Plugin ID Retention**: Existing official plugins (`office-viewer`, `antigravity-hans`, `agy-telemetry`, `agy-quota-badge`, `agy-pixel-pets`, `obsidian-prism-lite`, `aembers.gemineko-hive`, `haoan33.agy-beautify`) **retain their original IDs** for seamless in-place upgrades while their standalone repositories live under the `antigravity-dock-plugins-community` organization.

---

### 1.3 Manifest (`agy-plugin.json`) & Runtime Registry (`plugins.json`)

When a user installs your `.zip` package, AGY Dock validates `agy-plugin.json` (`schemaVersion: 1`), extracts files into `plugins/<id>/`, and registers the entry in `plugins.json`.

#### `agy-plugin.json` Fields

| Field | Type | Required | Description |
| :--- | :--- | :--- | :--- |
| `schemaVersion` | `number` | **Yes** | Must be `1`. |
| `id` | `string` | **Yes** | Unique plugin ID (`<github-owner>.<slug>` for third-party plugins). Also used for log filenames. |
| `name` | `string` | No (defaults to `id`) | Human-readable display name shown in **My Plugins** and **Marketplace**. |
| `version` | `string` | **Recommended** | Strict semantic version without leading `v` or prerelease tags (e.g., `"1.0.0"`). Required for clean Marketplace sync. |
| `author` | `string` | **Recommended** | Author or maintainer name (`"Name"` or `{"name": "Name"}`). |
| `description` | `string` | **Recommended** | Concise one-line plain-text summary (HTML/script tags disallowed). |
| `categories` | `string[]` | **Recommended** | One or more standardized category codes (`"ui"`, `"i18n"`, `"monitor"`, `"docs"`, `"fun"`, `"utility"`). A plugin may belong to multiple categories and will appear in every matching Marketplace category filter. |
| `homepage` | `string` | No | Upstream GitHub repository or project URL (`https://...`). Also reads `repository`. |
| `type` | `string` | No (default `"custom-cdp"`) | `"node-cdp"`, `"custom-cdp"`, `"node-companion"`, `"ps-companion"`, or `"py-companion"`. |
| `command` | `string` | **Yes** | Script interpreter command (`"node"`, `"powershell"`, `"python"`, etc.). Non-interpreter `.exe` binaries are rejected. |
| `launchArgs` | `string[]` | No | Arguments passed when AGY Dock launches Antigravity + plugins. Paths are relative to `AGY-Launcher/` (e.g., `["plugins\\alice.my-plugin\\index.mjs", "--daemon"]`). Supports placeholders. |
| `attachArgs` | `string[]` | No (falls back to `launchArgs`) | Arguments used when attaching to an already-running Antigravity instance (`--attach`, tray attach, UI start/restart). |
| `stopArgs` | `string[]` | No | Graceful shutdown arguments executed before fallback process-match cleanup. |
| `healthUrl` | `string` | No | Optional loopback HTTP health endpoint (e.g., `"http://127.0.0.1:12399/health"`). |
| `processMatch` | `string` | **Recommended** | Case-insensitive unique substring matched against `Win32_Process.CommandLine` to detect running PIDs and clean up residuals on stop. |
| `enabled` | `boolean` | No (default `true`) | Whether the plugin participates in launch and attach batches. |
| `autoAttach` | `boolean` | No (default `true`) | Whether the plugin starts automatically when Antigravity runs. |
| `hasSettings` | `boolean` | No | Explicitly enables (`true`) or disables (`false`) the manager settings tab. Defaults to `true` when `settingsEntry` exists in `plugins/<id>/`. |
| `settingsEntry` | `string` | No (default `"settings.html"`) | Relative path inside `plugins/<id>/` to the self-contained HTML settings page (must end with `.html` or `.htm`, no `..`). |

*Note:* AGY Dock also manages `installSource` (`"official"`, `"third-party:<repo>"`, or `"local-file"`) and `upstreamRepo` inside `plugins.json` to enforce source-lock update protection.

#### Standard Plugin Category Codes (`categories`)
Use one or more lowercase codes from the table below in `agy-plugin.json`. AGY Dock inspects `categories` and automatically displays your plugin under each matching category in the Marketplace filter (unknown or duplicate codes are ignored/deduplicated):

| Code | Chinese Name | English Name | Typical Plugins |
| :--- | :--- | :--- | :--- |
| `ui` | 界面美化 | UI & Themes | Themes, visual styling, wallpapers, glass/optical effects, layout polish |
| `i18n` | 汉化翻译 | Localization & Translate | Dynamic UI localization, selection translation, thought translation |
| `monitor` | 监控统计 | Monitoring & Telemetry | Token/context telemetry, quota badges, usage dashboards |
| `docs` | 文档预览 | Document Preview | Office (Word/Excel/PPT), PDF, and rich file preview panels |
| `fun` | 趣味桌宠 | Pets & Fun | Desktop pets, companions, easter eggs, voices, stickers |
| `utility` | 效率工具 | Productivity & Tools | Subagent cleaners, workflow enhancers, productivity helpers |

#### Supported Argument Placeholders
Strings inside `launchArgs` and `attachArgs` support runtime substitution:
- `{CDP_PORT}`: Active Antigravity CDP TCP port (falls back to `defaultCdpPort` or `9222` if not yet bound).
- `{BASE_DIR}`: Absolute path to the AGY Dock data directory (`AGY-Launcher/`).
- `{AGY_PID}`: Primary `Antigravity.exe` main window PID (or `0` if not yet running).

#### Example `agy-plugin.json` (Node.js CDP Plugin)

```json
{
  "schemaVersion": 1,
  "id": "alice.example-hud",
  "name": "Example CDP HUD",
  "version": "1.0.0",
  "author": "alice",
  "description": "Displays a lightweight status HUD inside Antigravity via CDP.",
  "categories": ["monitor", "ui"],
  "homepage": "https://github.com/alice/example-hud",
  "type": "node-cdp",
  "command": "node",
  "launchArgs": ["plugins\\alice.example-hud\\index.mjs", "--daemon"],
  "attachArgs": ["plugins\\alice.example-hud\\index.mjs", "--daemon"],
  "stopArgs": ["plugins\\alice.example-hud\\index.mjs", "--stop"],
  "healthUrl": "http://127.0.0.1:12499/health",
  "processMatch": "alice.example-hud\\index.mjs",
  "enabled": true,
  "autoAttach": true
}
```

#### Example `agy-plugin.json` (Background Companion Plugin)

```json
{
  "schemaVersion": 1,
  "id": "alice.subagent-cleaner",
  "name": "Subagent Process Cleaner",
  "version": "1.0.0",
  "author": "alice",
  "description": "Detects and cleans up hung Antigravity subagent child processes via the safe manager bridge.",
  "categories": ["utility"],
  "homepage": "https://github.com/alice/subagent-cleaner",
  "type": "node-companion",
  "command": "node",
  "launchArgs": ["plugins\\alice.subagent-cleaner\\index.mjs", "--daemon"],
  "attachArgs": ["plugins\\alice.subagent-cleaner\\index.mjs", "--daemon"],
  "stopArgs": ["plugins\\alice.subagent-cleaner\\index.mjs", "--stop"],
  "processMatch": "alice.subagent-cleaner\\index.mjs",
  "enabled": true,
  "autoAttach": true
}
```

---

### 1.4 Process Lifecycle, CDP Discovery & Logging Contract

1. **Headless Detached Execution**
   - AGY Dock spawns plugins with `CREATE_NO_WINDOW | DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP`, `stdin=null`, and `stdout`/`stderr` redirected to `logs/<plugin-id>.out.log` and `logs/<plugin-id>.err.log`.
   - **Never** open interactive terminal prompts, console windows, or blocking GUI message boxes on startup.

2. **Idempotent Attach / Singleton Guard**
   - Users and hot-attach workflows may trigger `attach` multiple times while Antigravity is running.
   - Enforce single-instance locking (via a local PID lockfile inside your plugin folder or a loopback HTTP port lock). If another instance is already running, exit cleanly with code `0`.

3. **Safe Process Identification (`processMatch`)**
   - To prevent terminating unrelated system or IDE processes, AGY Dock rejects bare generic runtime names (`node`, `node.exe`, `python`, `python.exe`, `pythonw`, `powershell`, `pwsh`, `cmd`, `wscript`).
   - Always set a unique `"processMatch"` (such as `"alice.example-hud\\index.mjs"`) or pass a distinct script path in `launchArgs`/`attachArgs`.

4. **Graceful Shutdown (`stopArgs`)**
   - When stopping a plugin, AGY Dock first runs `[command, ...stopArgs]` (8-second timeout), then checks `Win32_Process` using `processMatch` to clean up residual worker processes belonging to your plugin.
   - Implement `--stop` to gracefully disconnect CDP/timers, remove temporary PID files, and exit only your own daemon.
   - **Never** terminate `Antigravity.exe` or unrelated `node.exe`/`python.exe` processes.

5. **Connecting to Antigravity CDP**
   - Resolve the active DevTools port using `{CDP_PORT}` in `launchArgs`/`attachArgs`, or by reading `%APPDATA%\Antigravity\DevToolsActivePort` (Line 1: TCP port, Line 2: WebSocket path) and verifying the loopback port is listening before connecting.

6. **Optional HTTP Health Probe (`healthUrl`)**
   - If configured, `healthUrl` must reply to `HTTP GET` within `1.2s` with `200 OK` and JSON:
     ```json
     { "service": "alice.example-hud", "version": "1.0.0", "cdpPort": 5780, "attachedPages": 1 }
     ```

7. **Logging & Automatic UI Cards**
   - Write UTF-8 log lines prefixed with timestamps/severity tags. Avoid spamming `stderr` with normal heartbeat messages.
   - Keep `name` and `description` concise so `PluginMonogram` cards render cleanly in both light and dark modes.

---

### 1.5 Self-Contained Plugin Settings UI (`settings.html` + `window.AGYPluginSettings`)

AGY Dock renders a unified settings host for plugins that bundle a `settings.html` (or custom `settingsEntry`).

- **Persistence**: Settings are saved as JSON at `plugins/<id>/settings.json`. Users can edit settings even while the plugin is stopped, and AGY Dock automatically preserves user `settings.json` values across plugin upgrades. Read `path.join(__dirname, 'settings.json')` on startup with safe defaults.
- **Zero External Network Dependencies**: `settings.html` runs inside a sandboxed `iframe (sandbox="allow-scripts")` `srcdoc`. Inline all CSS and JS—do not load external CDN scripts, web fonts, or remote images.
- **Theme Variables & Layout**: Use the injected CSS variables (`--text-primary`, `--text-muted`, `--text-faint`, `--bg-surface`, `--bg-surface-soft`, `--bg-subtle`, `--border-hairline`, `--border-strong`, `--accent`, `--accent-soft`, `--primary-bg`, `--primary-text`, `--ok`, `--warn`, `--danger`, `--info`, `--font-sans`, `--font-mono`), `12px` card radius, `8px`–`10px` control radius, and `overflow: hidden` natural flow height so the host `ResizeObserver` sizes the iframe without double scrollbars.
- **Frontend SDK (`window.AGYPluginSettings`)**:

```js
// 1. Initialize when host bridge is ready
window.AGYPluginSettings.onReady(({ settings, theme, running }) => {
  renderUI(settings);
});

// 2. Read current settings
const syncSettings = window.AGYPluginSettings.getSync();
const asyncSettings = await window.AGYPluginSettings.get();

// 3. Save full settings object (restarts plugin if running by default)
await window.AGYPluginSettings.save(
  { colorScheme: "emerald", threshold: 25 },
  { restartIfRunning: true, silent: false }
);

// 4. Partial patch or reset
await window.AGYPluginSettings.patch({ colorScheme: "amber" });
await window.AGYPluginSettings.reset({ colorScheme: "purple", threshold: 25 });

// 5. Theme sync & host helpers
window.AGYPluginSettings.onThemeChange((newTheme) => {});
window.AGYPluginSettings.toast("Settings saved", "ok"); // "info" | "ok" | "warn" | "error"
window.AGYPluginSettings.openExternalUrl("https://github.com/alice/example-hud");
window.AGYPluginSettings.resize();
```

---

### 1.6 Background Companion Plugins & Manager Safe Process Bridge (`AGY_BRIDGE_URL`)

Companion plugins (`node-companion`, `ps-companion`, `py-companion`) run alongside Antigravity without CDP injection.

- **Synchronized Lifecycle**: AGY Dock starts enabled companion plugins immediately when `Antigravity.exe` launches (even if the user opened Antigravity from a normal desktop shortcut) and stops them automatically when all `Antigravity.exe` main windows exit. Companion scripts should also poll `GET $AGY_BRIDGE_URL/v1/antigravity/status` and self-exit when `mainRunning === false`.
- **Injected Environment Variables**: Every managed plugin receives:
  - `AGY_PLUGIN_ID`: Configured plugin `id` (send in `X-AGY-Plugin-Id`).
  - `AGY_MAIN_PIDS`: Comma-separated list of active `Antigravity.exe` main window PIDs.
  - `AGY_BRIDGE_URL`: Loopback-only HTTP bridge URL (`http://127.0.0.1:<ephemeral-port>`).
  - `AGY_BRIDGE_TOKEN`: Per-session Bearer token.

#### Whitelisted Safe Process Bridge Endpoints
Direct OS process-killing commands (`taskkill`, `Stop-Process`, `TerminateProcess`, `pkill`, etc.) are **hard-blocked** by the security scanner. Always use the Manager Safe Process Bridge with `Authorization: Bearer <AGY_BRIDGE_TOKEN>` and `X-AGY-Plugin-Id: <plugin-id>`:

- `GET /v1/antigravity/status` — Returns `{ ok, mainRunning, mainPids, cdpReady, cdpPort, sidecarProcessCount, childProcessCount }`.
- `GET /v1/antigravity/children` — Lists live whitelisted Antigravity child/subagent processes (`pid`, `ppid`, `name`, `role`, `commandLine`, `memoryBytes`), strictly excluding `Antigravity.exe` main windows, AGY Dock, other plugins, and OS processes.
- `POST /v1/antigravity/children/kill` — Body `{ "pid": 18220, "reason": "subagent idle timeout" }`. Re-verifies the PID against a live process snapshot and returns `200 OK` if whitelisted or `403 Forbidden` if not.

#### Minimal Node.js Companion Example (`node-companion`)

```js
const bridgeUrl = process.env.AGY_BRIDGE_URL;
const token = process.env.AGY_BRIDGE_TOKEN;
const pluginId = process.env.AGY_PLUGIN_ID || 'alice.subagent-cleaner';

async function bridgeFetch(endpoint, init = {}) {
  const res = await fetch(`${bridgeUrl}${endpoint}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'X-AGY-Plugin-Id': pluginId,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  return res.json();
}

setInterval(async () => {
  const status = await bridgeFetch('/v1/antigravity/status');
  if (!status.mainRunning) process.exit(0);

  const { children = [] } = await bridgeFetch('/v1/antigravity/children');
  // Apply your own stuck-subagent heuristics, then request safe termination:
  // await bridgeFetch('/v1/antigravity/children/kill', {
  //   method: 'POST',
  //   body: JSON.stringify({ pid: targetPid, reason: 'stuck subagent' }),
  // });
}, 5000);
```

---

## Part 2: Adapting an Existing Standalone Plugin for AGY Dock

If you already built a **standalone plugin** (with its own installer, tray watcher, auto-updater, shortcut patcher, or host config toggle) and want to ship an **AGY Dock edition**, simply adding an `agy-plugin.json` and guarding a few lines with environment variables is **not enough**.

In real-world migrations, leftover "standalone lifecycle protection" code causes two serious problems:
1. **Runtime Conflicts**: Users clicking an old in-plugin "Update" or "Uninstall" button can silently download the standalone `.exe` installer, overwrite shortcuts, delete files out from under AGY Dock, or leave the plugin permanently disabled due to stale legacy host configs.
2. **Security Scanner Rejections**: Even if an env guard skips execution at runtime, dead standalone code left inside the `.zip` (such as Registry `Run` key writers, shortcut/relaunch scripts, `taskkill` helpers, or `.exe`/`.bat` files) is still scanned statically and will **block** your package from Third-Party Marketplace publishing.

When running under AGY Dock, **AGY Dock owns the entire plugin lifecycle** (launching Antigravity with CDP, starting/stopping/restarting the plugin, preserving settings across upgrades, updating, and uninstalling). Your AGY Dock package should only contain the **core plugin functionality**.

---

### 2.1 Mandatory Removal Checklist (What to Strip or Disable)

Before building your AGY Dock `.zip` archive, verify that every item below is **removed from the package or cleanly disabled in your AGY Dock build**:

#### 1. Remove Built-In Auto-Update Services & Update UI
- **What to remove**:
  - Periodic background release-check timers/services (for example, `update-service.mjs` or `setInterval` GitHub/CDN update polling in `main.mjs`).
  - "Check for Updates", "Update Now", and "Auto-Update" toggles/buttons in your injected UI or settings panel (e.g., `settings-panel.js`).
  - Any code that downloads or runs standalone installers (`*-installer.exe`, `.msi`, `.dmg`).
- **Why**: If a user clicks "Update Now" or turns on "Auto-Update" inside the plugin panel, it downloads and silently runs the standalone installer, bypassing AGY Dock and re-installing standalone shortcuts, auto-start tasks, and sidecars.
- **AGY Dock replacement**: AGY Dock checks Marketplace catalogs and performs one-click updates itself (stopping the old process, preserving `plugins/<id>/settings.json`, replacing files, and restarting).

#### 2. Remove In-Plugin "One-Click Uninstall" & Self-Deletion Logic
- **What to remove**:
  - Any "Uninstall Plugin" button/menu inside injected webview panels (`settings-panel.js`).
  - Backend uninstall handlers (e.g., `_handleUninstallAction`, `remove.js`, `uninstall.*`) that delete plugin folders from disk or mutate `~/.gemini/config/config.json`.
- **Why**: Deleting plugin directories or altering host config directly from inside the plugin desynchronizes AGY Dock's `plugins.json` registry and process state, leaving broken entries in **My Plugins**.
- **AGY Dock replacement**: Hide/remove uninstall controls in the AGY Dock build. Users uninstall cleanly via **AGY Dock → My Plugins → Delete**.

#### 3. Remove Legacy / Native Host-Config Enablement Checks
- **What to remove**:
  - Startup checks and background polling that read `~/.gemini/config/config.json` (e.g., `isPluginEnabledInHostConfig()` or reading legacy native plugin enable/disable flags).
  - In-plugin master "Enable/Disable Plugin" switches backed by `~/.gemini/config/config.json`.
- **Why**: If a user previously tried your standalone installer and turned the plugin off there, `~/.gemini/config/config.json` still records it as disabled. When they switch to AGY Dock and turn the plugin **ON**, your plugin will keep polling host config and refuse to activate.
- **AGY Dock replacement**: Skip legacy host-config checks completely in your AGY Dock entry script. AGY Dock controls activation solely through `plugins.json` (`enabled`, `autoAttach`, and Start/Stop).

#### 4. Remove Auto-Start, Watchdogs, & Process Keep-Alive Configs
- **What to remove**:
  - Windows Registry `Run` persistence (`HKCU\...\CurrentVersion\Run`), Scheduled Tasks (`schtasks`), Startup `.lnk` creators, Windows Services (`sc`), or macOS LaunchAgents (`.plist`).
  - Standalone sidecar/guardian configurations with restart policies (e.g., `sidecars/daemon/sidecar.json` containing `"restart_policy": "always"`, standalone watcher `.exe`/`.ps1` scripts).
  - Direct process-killing helpers (`taskkill`, `Stop-Process`, `TerminateProcess`, `pkill`, `killall`) used by watchdogs or cleanup routines.
- **Why**: AGY Dock already supervises process startup, exit synchronization, and restarts. Leftover watchdog/persistence code spawns duplicate daemons, prevents clean **Stop** actions, and triggers **high-risk blocks** (`CREDENTIAL_OR_PERSISTENCE`, `DESTRUCTIVE_OS_COMMAND`, `DIRECT_PROCESS_KILL`) in `scan-plugin.mjs`.
- **AGY Dock replacement**: Provide a clean `--daemon` mode, `--stop` handler (`stopArgs`), and unique `processMatch` substring. Use `AGY_BRIDGE_URL` if your plugin needs to clean up hung Antigravity subagent child processes.

#### 5. Remove Shortcut Rewriters, Host Relaunch Prompts, & Standalone Injection Scripts
- **What to remove**:
  - Desktop / Start Menu / Taskbar `.lnk` shortcut inspection and patching code (e.g., shortcut modifiers in `cdp.js` or `main.mjs`).
  - Host IDE relaunch prompts ("Restart Antigravity Now" modals) and `relaunchAntigravity()` AppleScript / PowerShell / WMI spawners.
  - Dead standalone files in the archive: `inject.js`, `remove.js`, `sidecar.json`, C#/Swift installer/watcher source or binaries, `.bat`/`.cmd` launch wrappers, and `.exe`/`.dll` assets.
- **Why**: AGY Dock already launches `Antigravity.exe` with `--remote-debugging-port=0` and handles proxy injection safely. Leaving dead relaunch/shortcut/injection files in the AGY Dock ZIP creates maintenance confusion and risks false positives or runtime leaks.
- **AGY Dock replacement**: Build a clean AGY Dock target (for example, `npm run build:agy-dock`) that bundles **only** `agy-plugin.json`, your Dock entrypoint (e.g., `agy-dock-entry.mjs`), core plugin runtime modules, and optional `settings.html`.

#### 6. Remove `app.asar` / Host File Patching
- **What to remove**: Any code that modifies files inside the Antigravity installation directory (`app.asar`, `version.dll`, `resources/app/...`) or attempts to disable Antigravity integrity/ASAR checks.
- **AGY Dock replacement**: Perform all UI enhancements via CDP injection (`{CDP_PORT}` / `DevToolsActivePort`) and store plugin state strictly inside `plugins/<id>/`.

---

### 2.2 Recommended Dual-Target Build Pattern (Standalone + AGY Dock)

If you maintain both a standalone installer and an AGY Dock package in the same repository, keep them cleanly separated at **build time** rather than shipping standalone code inside the AGY Dock `.zip`:

1. **Dedicated Entrypoint (`agy-dock-entry.mjs`)**:
   - Explicitly sets/bypasses legacy host-config checks, disables any internal updater/uninstaller/relauncher registration, parses `{CDP_PORT}` or `DevToolsActivePort`, handles `--daemon` and `--stop`, and stores user preferences in `path.join(__dirname, 'settings.json')`.
2. **Dedicated Build Script (`package:agy-dock`)**:
   - Copies only the runtime files needed by AGY Dock into a staging directory (excluding `installer/`, `sidecar.json`, `update-service.mjs`, `inject.js`, `remove.js`, `.exe`, `.bat`, `.cmd`, `.dmg`).
   - Writes `agy-plugin.json` (`schemaVersion: 1`) at the root and outputs `<github-owner>.<slug>-v<version>.zip`.
3. **Dual-Asset GitHub Release**:
   - You can upload **both** your standalone installer (e.g., `my-plugin-installer.exe`) and your clean AGY Dock package (`<owner>.<slug>-v<version>.zip`) to the **same GitHub Release**.
   - AGY Dock's submission and auto-sync bots automatically ignore `.exe`/`.dmg` files and select `<owner>.<slug>-v<version>.zip`.

---

### 2.3 Quick Pre-Release Audit for Migrated Plugins

Before packaging your adapted plugin, run a quick text search across your staged AGY Dock folder to confirm zero standalone leftovers remain:
- Search for: `CurrentVersion\Run`, `schtasks`, `.lnk`, `installer.exe`, `restart_policy`, `config.json`, `relaunch`, `uninstall`, `taskkill`, `Stop-Process`, `.Kill(`, `eval(atob`.
- Verify zero `.exe`, `.dll`, `.bat`, `.cmd`, `.msi`, `.vbs`, `.hta` files exist inside the `.zip`.
- Run the local security scanner (`node scripts/scan-plugin.mjs path/to/<owner>.<slug>-v<version>.zip`) and verify **zero `[high]` findings**.

---

## Part 3: Security Screening & Publishing to the AGY Dock Marketplace

AGY Dock uses a strict **Dual-Track Marketplace** with **only two marketplace distribution tracks**:
1. **Official Marketplace (`plugins-catalog.json`)** — Manual review + automated release sync from each plugin's standalone GitHub repository.
2. **Third-Party Marketplace (`third-party-catalog.json`)** — Automated security screening + automated release sync from each plugin's standalone GitHub repository.

> **Standalone Repository Rule**: Every marketplace plugin—official or third-party—is hosted in its own standalone GitHub repository (official community-maintained plugins live under [`antigravity-dock-plugins-community`](https://github.com/antigravity-dock-plugins-community)). The main `haoan33/AGY-Dock` repository only distributes AGY Dock itself and no longer hosts plugin release archives. Private/custom repository feeds are not supported; local-only testing uses drag-and-drop `.zip` installation in **My Plugins**.

---

### 3.1 Automated Security Scanner (`scripts/scan-plugin.mjs`)

Every plugin archive is scanned statically **before** publishing or local installation (`scripts/scan-plugin.mjs` on GitHub and `src-tauri/src/security_scan.rs` inside the desktop app).

#### Verdict Tiers

| Risk Level | Meaning | Third-Party Marketplace | Official Marketplace |
| :--- | :--- | :--- | :--- |
| `none` (Clean) | No sensitive or dangerous patterns detected. | **Published automatically** (no warning badge). | Eligible for PR review & auto-sync. |
| `low` (Disclosure) | Benign sensitive capabilities detected. | **Published automatically** with an amber disclosure badge & domain list. | Eligible for PR review & auto-sync. |
| `high` (Blocked) | Dangerous binaries, obfuscation, persistence, or direct process killing. | **Automatically blocked** (rejected by bot and local installer). | Requires manual source audit PR by maintainer. |

#### Exact Rules Checked by the Scanner

- **High-Risk Patterns (Hard-Blocked)**:
  - **Zip-Slip**: Archive paths containing `..`, leading `/` or `\`, or Windows drive letters (`C:`).
  - **Banned Binaries & Commands**: `.exe`, `.dll`, `.msi`, `.scr`, `.com`, `.pif`, `.sys`, `.drv`, `.ocx`, `.cpl`, `.vbs`, `.hta`, `.bat`, `.cmd`, PE `MZ` binary headers, `type: "exe-cdp"`, or custom `.exe` `command` values (only standard script interpreters `node.exe`, `python.exe`, `pythonw.exe`, `python3.exe`, `powershell.exe`, `pwsh.exe` are allowed).
  - **Oversized Code Files**: Non-vendored script files larger than `4 MB`.
  - **Direct Process Killing**: `taskkill`, `Stop-Process`, `TerminateProcess`, `pskill`, `wmic process ... delete`, `killall`/`pkill` via `exec`/`spawn`, or PowerShell `.Kill()`. *(Use `AGY_BRIDGE_URL` instead.)*
  - **Obfuscation / Hidden Execution**: `eval(atob(...))`, `eval(Buffer.from(...))`, `new Function(atob(...))`, PowerShell `-EncodedCommand` / `Invoke-Expression` / `iex`, or 5+ `_0x...` hex obfuscation identifiers.
  - **Credential Access or OS Persistence**: `CryptUnprotectData`, `cmdkey`, `vaultcmd`, `.ssh/id_`, `.aws/credentials`, `CurrentVersion\Run`, or reading browser credential stores (`Login Data`, `Local State`, `Web Data`, including `-journal`/`-wal`/`-shm` files).
  - **Destructive OS Commands**: `rm -rf`, `rmdir /s`, `rd /s /q`, `del /f /s`, `reg add`/`reg delete`, `schtasks`, `sc create`/`sc delete`, `bcdedit`, `vssadmin`, `Set-MpPreference`/`Add-MpPreference`.
- **Low-Risk Patterns (Disclosed to Users)**:
  - `EXTERNAL_NETWORK`: Outbound `fetch`, `http.request`, `WebSocket`, `axios`, `Invoke-WebRequest`, etc. to non-local domains (every contacted domain is displayed explicitly on the card).
  - `READS_CONVERSATION_DATA`: Reading `.gemini/antigravity/conversations`, `brain`, `state.vscdb`, `conversation_history`, or `chat_history`.
  - `OUTSIDE_PLUGIN_FS_WRITE`: Writing files to Desktop, Documents, Downloads, Startup, `AppData`, or Windows system paths (excluding `DevToolsActivePort` reads).
  - `MANAGER_BRIDGE_PROCESS_CONTROL`: Calling `AGY_BRIDGE_URL` / `/v1/antigravity/children/kill`.

#### Run the Local Pre-Check Before Releasing

From a clone of `haoan33/AGY-Dock`:

```powershell
node scripts/scan-plugin.mjs path/to/<github-owner>.<slug>-v<version>.zip
```

Fix any `[high]` findings before creating your GitHub Release.

---

### 3.2 Preparing Your GitHub Release

To make your plugin installable and auto-syncable, prepare your public GitHub repository release as follows:

1. **Repository & ID Alignment**:
   - Host your plugin in a public GitHub repository (`https://github.com/<owner>/<repo>`).
   - Set `"id": "<owner>.<slug>"` in `agy-plugin.json` (lowercase owner prefix must match your GitHub username/organization).
2. **Release Tag & Archive Filename**:
   - Publish a **non-draft, non-prerelease** GitHub Release (e.g., tag `v1.0.0`).
   - Name the uploaded archive **`<owner>.<slug>-v<version>.zip`** (`.agypkg` and `.agy-plugin` are also supported; max `100 MB`).
   - Keep `"version"` in `agy-plugin.json` as strict SemVer without prerelease tags (e.g., `"1.0.0"`), matching the archive filename and release version.
3. **Single Plugin per Release (or Distinct Naming)**:
   - Avoid uploading multiple different plugin `.zip` archives with different `agy-plugin.json` IDs into the same Release unless the archive/manifest name clearly matches the repository/plugin name.
   - Standalone installers (e.g., `.exe`, `.dmg`) in the same Release are ignored automatically as long as `<owner>.<slug>-v<version>.zip` is present and clean.
4. **Release Notes (`changelog`)**:
   - Write clear GitHub Release notes in the Release description; AGY Dock displays them directly as your plugin's changelog (plain text or GitHub Flavored Markdown; raw HTML and external images are disabled).

---

### 3.3 How to Submit & Publish to the Marketplace

#### Option A: Third-Party Marketplace (`third-party-catalog.json`) — Recommended & Fastest

Best for community plugins written as pure scripts (`none` or `low` risk verdict). Publishing is **fully automated** with no manual wait.

You can submit in either of two ways:

1. **In-App Quick Submit (Easiest)**:
   - Open **AGY Dock → Plugin Marketplace → Third-Party → Quick Submit**.
   - Enter your GitHub repository URL (`https://github.com/<owner>/<repo>`) and plugin display name.
   - AGY Dock runs a local preflight validation and opens the pre-filled GitHub Issue form for you—just click **Submit new issue**.
2. **Direct GitHub Issue Form**:
   - Open a new issue in `haoan33/AGY-Dock` using the **Third-Party Marketplace Quick Submit** template (`.github/ISSUE_TEMPLATE/submit-third-party-plugin.yml`).
   - Fill in `repo`, `plugin_name`, and optional `author` / `description`.

**What happens after you submit:**
- The automation bot downloads your latest Release `.zip`, verifies `<owner>.<slug>` ownership and checks for conflicts with Official Marketplace IDs, and runs `scripts/scan-plugin.mjs`.
- **`none` / `low`**: Automatically committed and published to `third-party-catalog.json` within minutes (with risk/domain disclosures for `low`).
- **`high`**: Automatically blocked; the bot comments on your Issue with exact file names and findings so you can clean them up and resubmit.

#### Option B: Official Marketplace (`plugins-catalog.json`) — Manual Review + Auto-Sync

Best for official community plugins (hosted under `antigravity-dock-plugins-community`), featured integrations, or plugins requiring maintainer source audit.

1. Host the plugin in its own standalone public GitHub repository (for example, `antigravity-dock-plugins-community/<plugin-repo>` or the upstream author's repository) and publish a stable GitHub Release with `<id>-v<version>.zip`.
2. Open a new issue in `haoan33/AGY-Dock` using the **Official Marketplace Submission** template (`.github/ISSUE_TEMPLATE/submit-official-plugin.yml`).
3. Fill in `repo`, `plugin_name`, and optional `author` / `description`.
4. Automation scans your latest Release `.zip` and opens a **Pull Request** against `plugins-catalog.json`.
5. Once the repository maintainer reviews and merges the PR, your plugin appears in the **Official Marketplace** for all AGY Dock users, and future releases in that standalone repository sync automatically just like Third-Party Marketplace plugins. *(Previously published official plugins keep their legacy IDs when migrated to standalone repositories under `antigravity-dock-plugins-community` so existing users upgrade seamlessly.)*

---

### 3.4 Automatic Future Updates (Zero Re-Submission)

Once your plugin is listed in `plugins-catalog.json` or `third-party-catalog.json` with `"upstreamRepo": "<owner>/<repo>"`, you **never need to submit an Issue again** for future releases:

- `.github/workflows/sync-third-party-releases.yml` (`scripts/sync-third-party-releases.mjs`) runs automatically on an hourly schedule.
- Whenever you publish a new stable GitHub Release with a higher SemVer version and `<owner>.<slug>-v<new-version>.zip`:
  1. The sync bot verifies `agy-plugin.json` ID and version parity, computes SHA-256, and runs `scripts/scan-plugin.mjs`.
  2. **Third-Party Marketplace**: `none`/`low` releases auto-update `third-party-catalog.json` immediately (`high` updates are blocked).
  3. **Official Marketplace**: `none`/`low` releases auto-update `plugins-catalog.json` (`high` updates open a maintainer review PR instead of auto-merging).
- Users running AGY Dock see the **Update** button automatically in **Plugin Marketplace** and **My Plugins** (with catalog polling and GitHub Releases fallback).

---

### 3.5 Catalog JSON Schema Reference (`schemaVersion: 1`)

Both `plugins-catalog.json` and `third-party-catalog.json` use the following format (maintained automatically by submission & sync workflows):

| Field | Type | Description |
| :--- | :--- | :--- |
| `schemaVersion` | `number` | Must be `1`. |
| `repository` | `string` | Catalog host repo (`"haoan33/AGY-Dock"`). |
| `updatedAt` | `string` | UTC ISO-8601 timestamp. |
| `plugins[].id` | `string` | Valid plugin ID (`<github-owner>.<slug>` for third-party). |
| `plugins[].name` | `string` | Display name. |
| `plugins[].version` | `string` | Strict SemVer string (`"1.0.0"`). |
| `plugins[].author` | `string` | Author or maintainer attribution. |
| `plugins[].description` | `string` | Concise plain-text summary. |
| `plugins[].categories` | `string[]` | Standardized category codes (`ui`, `i18n`, `monitor`, `docs`, `fun`, `utility`). |
| `plugins[].kind` | `string` | Optional marketplace resource type (`"plugin"`, `"skill"`, or `"mcp"`; defaults to `"plugin"`). |
| `plugins[].type` | `string` | Runtime category (`node-cdp`, `custom-cdp`, `node-companion`, `ps-companion`, `py-companion`). |
| `plugins[].downloadUrl` | `string` | HTTPS release asset URL (`github.com` / `objects.githubusercontent.com` / `raw.githubusercontent.com` / `codeload.github.com`). |
| `plugins[].homepage` | `string` | Upstream GitHub repo or project URL. |
| `plugins[].changelog` | `string` | Release notes from GitHub Release body. |
| `plugins[].sha256` | `string` | Lowercase hex SHA-256 digest verified before extraction. |
| `plugins[].size` | `number` | Archive size in bytes. |
| `plugins[].releaseTag` | `string` | GitHub Release tag (e.g., `"v1.0.0"`). |
| `plugins[].upstreamRepo` | `string` | Upstream `owner/repo` used for ID prefix validation & auto-sync. |
| `plugins[].riskLevel` | `string` | Automated scanner verdict (`"none"`, `"low"`, `"high"`). |
| `plugins[].riskFindings` | `object[]` | Structured `{ severity, code, title, detail, file, targets }` findings. |

---

### 3.6 Plugin Licensing Independence

While **AGY Dock** itself is licensed under **GPLv3** ([`LICENSE`](LICENSE)), external plugins that integrate with AGY Dock via `agy-plugin.json`, CDP, or the Safe Process Bridge (`AGY_BRIDGE_URL`) run as separate processes and are considered independent works.

- **Your Plugin, Your License**: Third-party and external plugin authors are completely free to publish their plugins under any license they prefer (such as MIT, Apache-2.0, GPL, or a proprietary/commercial license).
- **No Viral Copyleft on Plugins**: Submitting a plugin to the AGY Dock Marketplace does **not** require you to open-source or relicense your plugin under GPLv3.
