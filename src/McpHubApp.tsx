import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ExternalLink, RefreshCw, RotateCw, X } from "lucide-react";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import { BrandMark } from "./components/BrandMark";
import { ConfirmModal } from "./components/ConfirmModal";
import { ToastStack } from "./components/FloatingOverlays";
import {
  MOTION_EASE,
  SegmentedControl,
  type SegmentedOption,
} from "./components/MotionPrimitives";
import { PluginSharedModals } from "./components/PluginSharedModals";
import { formatErrorMessage, isSupportedPackagePath } from "./lib/format";
import {
  normalizeLanguageMode,
  normalizeLocaleTag,
  useI18n,
} from "./lib/i18n";
import { ipc, setCustomCommandBridge } from "./lib/ipc";
import {
  getRemotePluginKey,
  usePluginHubWorkspace,
} from "./lib/usePluginHubWorkspace";
import { ExternalPluginDetailPage, type DetailSectionKey } from "./pages/ExternalPluginDetailPage";
import { LogsPage } from "./pages/LogsPage";
import { MarketplacePage, type MarketTierKey } from "./pages/MarketplacePage";
import { MyPluginsPage } from "./pages/MyPluginsPage";
import { NativeExtensionsPage, type NativeSubTabId } from "./pages/NativeExtensionsPage";
import { NativePluginDetailPage } from "./pages/NativePluginDetailPage";
import type {
  NativePluginInfo,
  OverviewSnapshot,
  RemotePluginInfo,
} from "./types/ipc";

type HubTabId = "external" | "market" | "native";

type HubViewState =
  | { kind: "tab"; tab: HubTabId }
  | {
      kind: "ext-detail";
      pluginId: string;
      fromTab: HubTabId;
      remoteKey?: string;
      remoteSnapshot?: RemotePluginInfo | null;
      initialSection?: DetailSectionKey;
    }
  | { kind: "nat-detail"; dirName: string; fromTab: HubTabId };

export default function McpHubApp() {
  const { t, setLanguageMode, setSystemLang } = useI18n();
  const [connected, setConnected] = useState(false);
  const [connectError, setConnectError] = useState("");
  const [view, setView] = useState<HubViewState>({ kind: "tab", tab: "external" });
  const [marketTier, setMarketTier] = useState<MarketTierKey>("official");
  const [nativeSubTab, setNativeSubTab] = useState<NativeSubTabId>("plugins");

  const [overview, setOverview] = useState<OverviewSnapshot | null>(null);
  const [nativePlugins, setNativePlugins] = useState<NativePluginInfo[]>([]);

  const [isDark, setIsDark] = useState<boolean>(() =>
    typeof window !== "undefined"
      ? window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false
      : false,
  );

  const [busyRefreshing, setBusyRefreshing] = useState(false);
  const [relaunchModalOpen, setRelaunchModalOpen] = useState(false);
  const [relaunchBusy, setRelaunchBusy] = useState(false);
  const [logModalPluginId, setLogModalPluginId] = useState<string | null>(null);

  const appRef = useRef<App | null>(null);
  const refreshOverviewRef = useRef<() => Promise<void>>(async () => {});
  const backFromExternalDetailRef = useRef<() => void>(() => {});

  const {
    remoteMarketplace,
    loadingMarketplace,
    setLoadingMarketplace,
    mcpMarketplace,
    loadingMcpMarketplace,
    uninstallingMcpId,
    skillMarketplace,
    loadingSkillMarketplace,
    installingSkillId,
    uninstallingSkillId,
    contextBudget,
    installingRemoteId,
    installProgressById,
    setInstallProgressById,
    updatingAllRemote,
    toasts,
    pushToast,
    dismissToast,
    busyAttach,
    busyStopAll,
    busyPluginId,
    localPackageTask,
    scanModalState,
    closeScanModal,
    deleteTarget,
    setDeleteTarget,
    cancelledRemoteIdsRef,
    refreshRemoteMarketplace,
    refreshMcpMarketplace,
    refreshContextBudget,
    handleInstallMarketplaceMcp,
    handleUninstallMarketplaceMcp,
    refreshSkillMarketplace,
    handleInstallMarketplaceSkill,
    handleUninstallMarketplaceSkill,
    runAttachEnabledPlugins,
    handleStopAllPlugins,
    handleTogglePlugin,
    handlePluginAction,
    handleConfirmDeletePlugin,
    handleDropPackageFiles,
    handlePickPackageFile,
    handleCancelRemotePlugin,
    handleInstallRemotePlugin,
    handleUpdateAllRemotePlugins,
    handlePreflightThirdParty,
    markPluginIdsSeen,
  } = usePluginHubWorkspace({
    overview,
    canRunBackend: true,
    initialLoadingMarketplace: true,
    refreshHostOverview: () => refreshOverviewRef.current(),
    onExternalDetailDeleted: () => backFromExternalDetailRef.current(),
  });

  // Apply .dark class to <html>
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", isDark);
  }, [isDark]);

  // Prevent accidental browser navigation on file drop and support package drop across the Plugins tab
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect =
          view.kind === "tab" && view.tab === "external" ? "copy" : "none";
      }
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      if (view.kind !== "tab" || view.tab !== "external") return;
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      const validFiles = files.filter((f) =>
        isSupportedPackagePath((f as File & { path?: string }).path || f.name),
      );
      if (validFiles.length > 0) {
        void handleDropPackageFiles(validFiles);
      } else {
        pushToast(
          t(
            "仅支持 .zip / .agypkg / .agy-plugin 格式的插件包",
            "Only .zip / .agypkg / .agy-plugin packages are supported",
          ),
          "warn",
        );
      }
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, [handleDropPackageFiles, pushToast, t, view]);

  const applyHostContext = useCallback((ctx: McpUiHostContext | undefined | null) => {
    if (!ctx) return;
    if (ctx.theme === "dark" || ctx.theme === "light") {
      applyDocumentTheme(ctx.theme);
      setIsDark(ctx.theme === "dark");
    }
    if (ctx.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }
  }, []);

  const refreshOverview = useCallback(
    async (notify = false) => {
      setBusyRefreshing(true);
      try {
        const [ov, natives] = await Promise.all([
          ipc.getOverview(),
          ipc.listNativePlugins().catch(() => null),
        ]);
        setOverview(ov);
        if (natives) {
          setNativePlugins(natives);
        }
        if (ov.ui?.language) {
          const norm = normalizeLanguageMode(ov.ui.language);
          if (norm) setLanguageMode(norm);
        }
        if (notify) {
          pushToast(t("状态已刷新", "Status refreshed"), "ok");
        }
      } catch (err) {
        if (notify) {
          pushToast(
            t(`刷新失败：${formatErrorMessage(err)}`, `Refresh failed: ${formatErrorMessage(err)}`),
            "error",
          );
        }
      } finally {
        setBusyRefreshing(false);
      }
    },
    [pushToast, setLanguageMode, t],
  );

  useEffect(() => {
    refreshOverviewRef.current = () => refreshOverview(false);
  }, [refreshOverview]);

  // Connect to Antigravity MCP Apps host
  useEffect(() => {
    let cancelled = false;
    const app = new App({ name: "AGY Dock Plugin Hub", version: "1.0.0" }, {});
    appRef.current = app;

    app.ontoolinput = () => {};
    app.ontoolresult = (result) => {
      const sc = result?.structuredContent as
        | { resolvedLanguage?: string; systemLanguage?: string }
        | undefined;
      if (sc?.systemLanguage) {
        setSystemLang(normalizeLocaleTag(sc.systemLanguage));
      }
    };
    app.onhostcontextchanged = (ctx) => {
      applyHostContext(ctx);
    };

    setCustomCommandBridge(async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      const result = await app.callServerTool({
        name: "agy_dock_invoke",
        arguments: { cmd, args: args ?? {} },
      });
      const sc = result?.structuredContent as
        | { ok?: boolean; data?: T; error?: string }
        | undefined;
      if (result?.isError || sc?.ok === false) {
        const fallbackText = Array.isArray(result?.content)
          ? result.content
              .map((c) => (c.type === "text" ? c.text : ""))
              .filter(Boolean)
              .join("\n")
          : "";
        throw new Error(sc?.error || fallbackText || "Operation failed");
      }
      return (sc?.data as T) ?? (undefined as T);
    });

    (async () => {
      try {
        await app.connect();
        if (cancelled) return;
        applyHostContext(app.getHostContext());
        setConnected(true);

        const [sysLang, ov, natives] = await Promise.all([
          ipc.getSystemLanguage().catch(() => ""),
          ipc.getOverview(),
          ipc.listNativePlugins().catch(() => [] as NativePluginInfo[]),
        ]);
        if (cancelled) return;
        if (sysLang) {
          setSystemLang(normalizeLocaleTag(sysLang));
        }
        setOverview(ov);
        setNativePlugins(natives);
        if (ov.ui?.language) {
          const norm = normalizeLanguageMode(ov.ui.language);
          if (norm) setLanguageMode(norm);
        }
        void refreshRemoteMarketplace(false);
        void refreshMcpMarketplace(false);
        void refreshSkillMarketplace(false);
        void refreshContextBudget();
      } catch (err) {
        if (!cancelled) {
          setConnectError(formatErrorMessage(err));
          setLoadingMarketplace(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      setCustomCommandBridge(null);
      appRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll overview periodically while visible
  useEffect(() => {
    if (!connected) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshOverview(false);
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [connected, refreshOverview]);

  // Poll download progress while an install/update is active
  useEffect(() => {
    if (!connected || !installingRemoteId) return;
    const timer = window.setInterval(() => {
      ipc
        .getRemoteInstallProgress()
        .then((items) => {
          if (!Array.isArray(items) || items.length === 0) return;
          setInstallProgressById((prev) => {
            const next = { ...prev };
            for (const p of items) {
              const key = p.pluginId?.toLowerCase();
              if (!key || cancelledRemoteIdsRef.current.has(key)) continue;
              const phase =
                p.phase === "connecting" ||
                p.phase === "downloading" ||
                p.phase === "installing" ||
                p.phase === "done"
                  ? p.phase
                  : "downloading";
              next[key] = { phase, percent: p.percent };
            }
            return next;
          });
        })
        .catch(() => {});
    }, 350);
    return () => window.clearInterval(timer);
  }, [connected, installingRemoteId]);

  const handleOpenExternalUrl = useCallback(
    async (url: string) => {
      const clean = String(url ?? "").trim();
      if (!clean) return;
      try {
        const app = appRef.current;
        if (app && app.getHostCapabilities()?.openLinks) {
          const res = await app.openLink({ url: clean });
          if (!res?.isError) return;
        }
        await ipc.openExternalUrl(clean);
      } catch (err) {
        pushToast(
          t(`打开链接失败：${formatErrorMessage(err)}`, `Failed to open URL: ${formatErrorMessage(err)}`),
          "error",
        );
      }
    },
    [pushToast, t],
  );

  const handleOpenDesktopDock = useCallback(async () => {
    try {
      await ipc.openAgyDockDesktop();
    } catch (err) {
      pushToast(
        t(`打开 AGY Dock 失败：${formatErrorMessage(err)}`, `Failed to open AGY Dock: ${formatErrorMessage(err)}`),
        "error",
      );
    }
  }, [pushToast, t]);

  const handleConfirmRelaunch = useCallback(async () => {
    setRelaunchBusy(true);
    try {
      await ipc.relaunchAntigravityPluginMode();
      setRelaunchModalOpen(false);
      pushToast(
        t("正在以插件模式重启 Antigravity...", "Relaunching Antigravity in plugin mode..."),
        "info",
      );
    } catch (err) {
      pushToast(
        t(`重启失败：${formatErrorMessage(err)}`, `Relaunch failed: ${formatErrorMessage(err)}`),
        "error",
      );
    } finally {
      setRelaunchBusy(false);
    }
  }, [pushToast, t]);

  const handleStartEnabledPlugins = useCallback(
    () =>
      runAttachEnabledPlugins(
        null,
        (okCount) => t(`已启动 ${okCount} 个启用插件`, `Started ${okCount} enabled plugin(s)`),
        null,
        t("启动失败：", "Start failed: "),
      ),
    [runAttachEnabledPlugins, t],
  );

  const backFromExternalDetail = useCallback(() => {
    setView((prev) =>
      prev.kind === "ext-detail"
        ? { kind: "tab", tab: prev.fromTab }
        : { kind: "tab", tab: "external" },
    );
  }, []);

  useEffect(() => {
    backFromExternalDetailRef.current = backFromExternalDetail;
  }, [backFromExternalDetail]);

  const openNativeDetail = useCallback((dirName: string, fromTab: HubTabId = "native") => {
    setView({ kind: "nat-detail", dirName, fromTab });
  }, []);

  const backToNativeList = useCallback(() => {
    setView((prev) => ({
      kind: "tab",
      tab: prev.kind === "nat-detail" ? prev.fromTab : "native",
    }));
  }, []);

  const openExternalDetail = useCallback((pluginId: string, fromTab: HubTabId) => {
    setView({ kind: "ext-detail", pluginId, fromTab });
  }, []);

  const openMarketPluginDetail = useCallback(
    (pkg: RemotePluginInfo) => {
      if (pkg.isNew) {
        markPluginIdsSeen([pkg.id]);
      }
      setView({
        kind: "ext-detail",
        pluginId: pkg.id,
        fromTab: "market",
        remoteKey: getRemotePluginKey(pkg),
        remoteSnapshot: pkg,
        initialSection: "detail",
      });
    },
    [markPluginIdsSeen],
  );

  const plugins = overview?.plugins ?? [];
  const activeTab: HubTabId =
    view.kind === "ext-detail" || view.kind === "nat-detail" ? view.fromTab : view.tab;
  const tabOptions: Array<SegmentedOption<HubTabId>> = useMemo(
    () => [
      {
        key: "external",
        label: t("我的插件", "My Plugins"),
        count: plugins.length,
      },
      {
        key: "market",
        label: t("插件市场", "Marketplace"),
        badge: remoteMarketplace?.updateCount ?? 0,
        badgeTitle: remoteMarketplace?.updateCount
          ? t(
              `${remoteMarketplace.updateCount} 个插件可更新`,
              `${remoteMarketplace.updateCount} plugin update(s) available`,
            )
          : undefined,
      },
      {
        key: "native",
        label: t("原生管理", "Native"),
        count: nativePlugins.length > 0 ? nativePlugins.length : undefined,
      },
    ],
    [nativePlugins.length, plugins.length, remoteMarketplace, t],
  );

  const selectedNativePlugin =
    view.kind === "nat-detail"
      ? nativePlugins.find((n) => n.dir === view.dirName) ?? null
      : null;

  const selectedExternalRemoteRelease = useMemo(() => {
    if (view.kind !== "ext-detail") return null;
    if (remoteMarketplace) {
      if (view.remoteKey) {
        const exact = remoteMarketplace.plugins.find(
          (item) => getRemotePluginKey(item) === view.remoteKey,
        );
        if (exact) return exact;
      }
      const byId = remoteMarketplace.plugins.find(
        (item) => item.id.toLowerCase() === view.pluginId.toLowerCase(),
      );
      if (byId) return byId;
    }
    return view.remoteSnapshot ?? null;
  }, [remoteMarketplace, view]);

  const selectedExternalPlugin =
    view.kind === "ext-detail" && !selectedExternalRemoteRelease?.conflictBlocked
      ? plugins.find((p) => p.id.toLowerCase() === view.pluginId.toLowerCase()) ?? null
      : null;

  const extDetailBackLabel =
    view.kind === "ext-detail" && view.fromTab === "market"
      ? t("返回插件市场", "Back to Market")
      : t("返回我的插件", "Back to Plugins");

  const showNonPluginBanner = Boolean(overview && !overview.cdp.ready);

  if (connectError) {
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)] p-6 text-center text-[var(--text-primary)]">
        <BrandMark size={36} />
        <p className="text-[14px] font-semibold">
          {t("无法连接到 AGY Dock 插件中心服务", "Unable to connect to AGY Dock Plugin Hub")}
        </p>
        <p className="max-w-md text-[12.5px] text-[var(--text-muted)]">{connectError}</p>
      </div>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-canvas)] px-5 pt-3.5 pb-4 text-[var(--text-primary)]">
        {/* Top Bar */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandMark size={24} className="shrink-0" />
            <h1 className="text-[15px] font-bold tracking-tight text-[var(--text-primary)]">
              {t("插件中心", "Plugin Hub")}
            </h1>
            <span className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--text-muted)]">
              AGY Dock
            </span>
          </div>

          <SegmentedControl
            options={tabOptions}
            value={activeTab}
            onChange={(tab) => setView({ kind: "tab", tab })}
            layoutId="mcp-hub-tabs"
            ariaLabel={t("切换我的插件、插件市场与原生管理", "Switch between My Plugins, Marketplace, and Native")}
          />

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                void refreshOverview(true);
                void refreshRemoteMarketplace(true);
                void refreshMcpMarketplace(true);
                void refreshSkillMarketplace(true);
                void refreshContextBudget();
              }}
              disabled={busyRefreshing || loadingMarketplace}
              className="agy-btn h-8 px-2.5 text-[12px]"
              title={t("刷新", "Refresh")}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${busyRefreshing || loadingMarketplace ? "animate-spin" : ""}`}
              />
            </button>
            <button
              type="button"
              onClick={handleOpenDesktopDock}
              className="agy-btn h-8 px-3 text-[12px]"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>{t("打开 AGY Dock", "Open AGY Dock")}</span>
            </button>
          </div>
        </header>

        {/* Non-Plugin-Mode Gentle Notice Banner */}
        <AnimatePresence initial={false}>
          {showNonPluginBanner && (
            <motion.div
              key="non-plugin-banner"
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.16, ease: MOTION_EASE }}
              className="mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--border-hairline)] px-3.5 py-2.5 text-[12.5px]"
              style={{ backgroundColor: "var(--warn-bg)" }}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2 text-[var(--text-primary)]">
                <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--warn)]" />
                <span className="leading-snug">
                  {t(
                    "当前 Antigravity 未以插件模式启动：逛市场、安装、更新、卸载与开关设置均可正常使用；需要修改界面的插件需以插件模式重启后生效。",
                    "Antigravity was not launched in plugin mode: browsing, installing, updating, uninstalling, and settings all work normally. UI-modifying plugins require relaunching in plugin mode to take effect.",
                  )}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setRelaunchModalOpen(true)}
                className="agy-btn-primary h-8 shrink-0 px-3 text-[12px]"
              >
                <RotateCw className="h-3.5 w-3.5" />
                <span>{t("以插件模式重启 AGY", "Relaunch AGY in Plugin Mode")}</span>
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Main Content */}
        <main className="mt-3.5 min-h-0 flex-1 overflow-hidden">
          {view.kind === "tab" && view.tab === "market" && (
            <MarketplacePage
              remoteMarketplace={remoteMarketplace}
              loadingRemote={loadingMarketplace}
              mcpMarketplace={mcpMarketplace}
              loadingMcp={loadingMcpMarketplace}
              skillMarketplace={skillMarketplace}
              loadingSkill={loadingSkillMarketplace}
              installingSkillId={installingSkillId}
              contextBudget={contextBudget}
              installingRemoteId={installingRemoteId}
              installProgressById={installProgressById}
              updatingAllRemote={updatingAllRemote}
              isDark={isDark}
              tier={marketTier}
              onChangeTier={setMarketTier}
              onInstallRemote={handleInstallRemotePlugin}
              onUninstallRemote={(pkg) =>
                setDeleteTarget({
                  pluginId: pkg.id,
                  returnToList: false,
                  deleteFiles: true,
                  busy: false,
                })
              }
              onCancelRemote={handleCancelRemotePlugin}
              onUpdateAllRemote={handleUpdateAllRemotePlugins}
              onRefreshRemote={() => refreshRemoteMarketplace(true)}
              onRefreshMcp={() => {
                void refreshMcpMarketplace(true);
                void refreshContextBudget();
              }}
              onInstallMcp={handleInstallMarketplaceMcp}
              onUninstallMcp={handleUninstallMarketplaceMcp}
              uninstallingMcpId={uninstallingMcpId}
              onRefreshSkill={() => {
                void refreshSkillMarketplace(true);
                void refreshContextBudget();
              }}
              onInstallSkill={handleInstallMarketplaceSkill}
              onUninstallSkill={handleUninstallMarketplaceSkill}
              uninstallingSkillId={uninstallingSkillId}
              onOpenExternalUrl={handleOpenExternalUrl}
              onOpenDetail={openMarketPluginDetail}
              onPreflightThirdParty={handlePreflightThirdParty}
            />
          )}

          {view.kind === "tab" && view.tab === "external" && (
            <MyPluginsPage
              plugins={plugins}
              remoteMarketplace={remoteMarketplace}
              isDark={isDark}
              externalDragActive={false}
              localPackageTask={localPackageTask}
              scanModalOpen={scanModalState.open}
              busyPluginId={busyPluginId}
              busyStopAll={busyStopAll}
              busyStartAll={busyAttach}
              onTogglePlugin={handleTogglePlugin}
              onPluginAction={handlePluginAction}
              onStartEnabledPlugins={handleStartEnabledPlugins}
              onStopAllPlugins={handleStopAllPlugins}
              onOpenDetail={(pluginId) => openExternalDetail(pluginId, "external")}
              onPickPackageFile={handlePickPackageFile}
              onDropPackageFiles={(files) => {
                void handleDropPackageFiles(files);
              }}
              onUnsupportedPackageDrop={() => {
                pushToast(
                  t(
                    "仅支持 .zip / .agypkg / .agy-plugin 格式的插件包",
                    "Only .zip / .agypkg / .agy-plugin packages are supported",
                  ),
                  "warn",
                );
              }}
              onOpenMarketplace={() => setView({ kind: "tab", tab: "market" })}
            />
          )}

          {view.kind === "tab" && view.tab === "native" && (
            <NativeExtensionsPage
              nativePlugins={nativePlugins}
              isDark={isDark}
              subTab={nativeSubTab}
              onChangeSubTab={setNativeSubTab}
              onOpenDetail={(dirName) => openNativeDetail(dirName, "native")}
              onNativePluginsUpdated={setNativePlugins}
              onOpenUrl={handleOpenExternalUrl}
              onToast={pushToast}
            />
          )}

          {view.kind === "nat-detail" &&
            (selectedNativePlugin ? (
              <NativePluginDetailPage
                plugin={selectedNativePlugin}
                isDark={isDark}
                onBack={backToNativeList}
                onNativePluginsUpdated={setNativePlugins}
                onOpenUrl={handleOpenExternalUrl}
                onToast={pushToast}
              />
            ) : (
              <div className="agy-card flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
                <p className="text-[13.5px] text-[var(--text-muted)]">
                  {t("未找到该原生扩展", "Native extension not found")}
                </p>
                <button type="button" onClick={backToNativeList} className="agy-btn">
                  {t("返回原生管理", "Back to Native")}
                </button>
              </div>
            ))}

          {view.kind === "ext-detail" &&
            (selectedExternalPlugin || selectedExternalRemoteRelease ? (
              <ExternalPluginDetailPage
                plugin={selectedExternalPlugin}
                remoteRelease={selectedExternalRemoteRelease}
                updatingRemote={
                  updatingAllRemote ||
                  installingRemoteId ===
                    (selectedExternalPlugin?.id ?? selectedExternalRemoteRelease?.id ?? "")
                }
                installProgress={
                  installProgressById[
                    (selectedExternalPlugin?.id ?? selectedExternalRemoteRelease?.id ?? "").toLowerCase()
                  ] ?? null
                }
                isDark={isDark}
                busy={
                  selectedExternalPlugin
                    ? busyPluginId === selectedExternalPlugin.id
                    : false
                }
                backLabel={extDetailBackLabel}
                initialSection={view.initialSection}
                onBack={backFromExternalDetail}
                onDelete={(pluginId) =>
                  setDeleteTarget({
                    pluginId,
                    returnToList: true,
                    deleteFiles: false,
                    busy: false,
                  })
                }
                onAction={handlePluginAction}
                onOpenLog={(pluginId) => setLogModalPluginId(pluginId)}
                onUpdateRemote={handleInstallRemotePlugin}
                onCancelRemote={handleCancelRemotePlugin}
                onOpenUrl={handleOpenExternalUrl}
                onToast={pushToast}
              />
            ) : (
              <div className="agy-card flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
                <p className="text-[13.5px] text-[var(--text-muted)]">
                  {t("未找到该插件配置", "Plugin configuration not found")}
                </p>
                <button type="button" onClick={backFromExternalDetail} className="agy-btn">
                  {extDetailBackLabel}
                </button>
              </div>
            ))}
        </main>

        {/* Modals */}
        <PluginSharedModals
          deleteTarget={deleteTarget}
          onChangeDeleteTarget={setDeleteTarget}
          onConfirmDelete={handleConfirmDeletePlugin}
          scanModalState={scanModalState}
          onCloseScanModal={closeScanModal}
        />

        <ConfirmModal
          open={relaunchModalOpen}
          title={t("以插件模式重启 Antigravity", "Relaunch Antigravity in Plugin Mode")}
          description={t(
            "将关闭当前的 Antigravity 窗口，并通过 AGY Dock 插件模式重新打开，以便已启用的界面插件立即生效。请确认当前没有正在运行的任务或未保存的文件。",
            "This will close the current Antigravity window and reopen it in AGY Dock plugin mode so enabled UI plugins take effect immediately. Please make sure no tasks are running or files are unsaved.",
          )}
          confirmLabel={t("确认重启", "Relaunch Now")}
          tone="warn"
          busy={relaunchBusy}
          onCancel={() => !relaunchBusy && setRelaunchModalOpen(false)}
          onConfirm={handleConfirmRelaunch}
        />

        {/* Inline Plugin Log Viewer Modal */}
        <AnimatePresence>
          {logModalPluginId && (
            <motion.div
              key="hub-log-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              onClick={() => setLogModalPluginId(null)}
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-5 backdrop-blur-[4px]"
            >
              <motion.div
                key="hub-log-panel"
                initial={{ opacity: 0, scale: 0.97, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.97, y: 6 }}
                transition={{ duration: 0.16, ease: MOTION_EASE }}
                onClick={(e) => e.stopPropagation()}
                className="flex h-[82vh] w-full max-w-[860px] flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-4 shadow-[var(--shadow-floating)]"
              >
                <div className="mb-3 flex shrink-0 items-center justify-between gap-3">
                  <h2 className="text-[14.5px] font-bold text-[var(--text-primary)]">
                    {t("插件运行日志", "Plugin Runtime Logs")}
                  </h2>
                  <button
                    type="button"
                    onClick={() => setLogModalPluginId(null)}
                    aria-label={t("关闭", "Close")}
                    className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="min-h-0 flex-1 overflow-hidden">
                  <LogsPage
                    plugins={plugins}
                    selectedLogId={logModalPluginId}
                    onSelectLogId={setLogModalPluginId}
                    onToast={pushToast}
                  />
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        <ToastStack toasts={toasts} onDismiss={dismissToast} />
      </div>
    </MotionConfig>
  );
}
