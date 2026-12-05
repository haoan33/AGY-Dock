import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import { FloatingUpdateBanner, ToastStack } from "./components/FloatingOverlays";
import { MOTION_EASE } from "./components/MotionPrimitives";
import { PluginSharedModals } from "./components/PluginSharedModals";
import { TopBar, type NavTabId } from "./components/TopBar";
import {
  formatErrorMessage,
  isSupportedPackagePath,
} from "./lib/format";
import {
  normalizeLanguageMode,
  normalizeLocaleTag,
  useI18n,
} from "./lib/i18n";
import { events, ipc, isTauriRuntime } from "./lib/ipc";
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
import { SettingsPage } from "./pages/SettingsPage";
import { StatusPage } from "./pages/StatusPage";
import { StoragePage } from "./pages/StoragePage";
import type {
  AccountQuotaSnapshot,
  LanguageMode,
  NativePluginInfo,
  OverviewSnapshot,
  RemotePluginInfo,
  StorageScanProgress,
  ThemeMode,
  TokenUsageSnapshot,
  UpdateCheckResult,
} from "./types/ipc";

type ViewState =
  | { kind: "tab"; tab: NavTabId }
  | {
      kind: "ext-detail";
      pluginId: string;
      fromTab: NavTabId;
      remoteKey?: string;
      remoteSnapshot?: RemotePluginInfo | null;
      initialSection?: DetailSectionKey;
    }
  | { kind: "nat-detail"; dirName: string; fromTab: NavTabId };

type TransitionDir = "fade" | "forward" | "back" | "tab-next" | "tab-prev";

const TAB_ORDER: NavTabId[] = [
  "status",
  "external",
  "market",
  "native",
  "storage",
  "logs",
  "settings",
];

const PAGE_VARIANTS = {
  enter: (dir: TransitionDir) => {
    if (dir === "forward") return { opacity: 0, x: 20, y: 0 };
    if (dir === "back") return { opacity: 0, x: -20, y: 0 };
    if (dir === "tab-next") return { opacity: 0, x: 14, y: 0 };
    if (dir === "tab-prev") return { opacity: 0, x: -14, y: 0 };
    return { opacity: 0, x: 0, y: 6 };
  },
  center: {
    opacity: 1,
    x: 0,
    y: 0,
    transition: { duration: 0.18, ease: MOTION_EASE },
  },
  exit: (dir: TransitionDir) => {
    const exitTransition = { duration: 0.12, ease: [0.4, 0, 1, 1] as const };
    if (dir === "forward") return { opacity: 0, x: -14, y: 0, transition: exitTransition };
    if (dir === "back") return { opacity: 0, x: 14, y: 0, transition: exitTransition };
    if (dir === "tab-next") return { opacity: 0, x: -10, y: 0, transition: exitTransition };
    if (dir === "tab-prev") return { opacity: 0, x: 10, y: 0, transition: exitTransition };
    return { opacity: 0, x: 0, y: -4, transition: exitTransition };
  },
};

const THEME_MODES: ThemeMode[] = ["auto", "light", "dark"];
const DEFAULT_SITE_URL = "https://www.haoanlab.xyz";

export default function App() {
  const { t, setLanguageMode, setSystemLang } = useI18n();
  const [view, setView] = useState<ViewState>({ kind: "tab", tab: "status" });
  const [marketTier, setMarketTier] = useState<MarketTierKey>("official");
  const [nativeSubTab, setNativeSubTab] = useState<NativeSubTabId>("plugins");
  const [transitionDir, setTransitionDir] = useState<TransitionDir>("fade");

  const [overview, setOverview] = useState<OverviewSnapshot | null>(null);
  const [nativePlugins, setNativePlugins] = useState<NativePluginInfo[]>([]);
  const [accountQuota, setAccountQuota] = useState<AccountQuotaSnapshot | null>(null);
  const [selectedQuotaAccountKey, setSelectedQuotaAccountKey] = useState<string | null>(null);
  const [removingQuotaAccountKey, setRemovingQuotaAccountKey] = useState<string | null>(null);
  const [tokenUsage, setTokenUsage] = useState<TokenUsageSnapshot | null>(null);
  const [busyQuotaRefresh, setBusyQuotaRefresh] = useState<boolean>(false);

  const [themeMode, setThemeMode] = useState<ThemeMode>("auto");
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== "undefined"
      ? window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false
      : false,
  );

  const [selectedLogId, setSelectedLogId] = useState<string>("launcher");
  const [storageScanProgress, setStorageScanProgress] = useState<StorageScanProgress | null>(null);
  const resetStorageScanProgress = useCallback(() => setStorageScanProgress(null), []);

  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateBannerVisible, setUpdateBannerVisible] = useState<boolean>(false);
  const [checkingUpdate, setCheckingUpdate] = useState<boolean>(false);

  const [busyLaunch, setBusyLaunch] = useState(false);
  const [busyRefreshing, setBusyRefreshing] = useState(false);
  const [tauriDragActive, setTauriDragActive] = useState(false);

  const dismissedVersionRef = useRef<string | null>(null);
  const themeInitializedRef = useRef(false);
  const langInitializedRef = useRef(false);
  const selectedQuotaAccountKeyRef = useRef<string | null>(null);
  const refreshAllRef = useRef<() => Promise<void>>(async () => {});
  const backFromExternalDetailRef = useRef<() => void>(() => {});
  const refreshHostOverviewStable = useCallback(() => refreshAllRef.current(), []);

  const {
    remoteMarketplace,
    setRemoteMarketplace,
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
    installPackagePath,
    handleDropPackageFiles,
    handlePickPackageFile,
    handleCancelRemotePlugin,
    handleInstallRemotePlugin,
    handleUpdateAllRemotePlugins,
    handlePreflightThirdParty,
    markPluginIdsSeen,
  } = usePluginHubWorkspace({
    overview,
    canRunBackend: isTauriRuntime(),
    initialLoadingMarketplace: isTauriRuntime(),
    refreshHostOverview: refreshHostOverviewStable,
    onExternalDetailDeleted: () => backFromExternalDetailRef.current(),
  });

  useEffect(() => {
    selectedQuotaAccountKeyRef.current = selectedQuotaAccountKey;
  }, [selectedQuotaAccountKey]);

  const resolvedDark = useMemo(() => {
    if (themeMode === "dark") return true;
    if (themeMode === "light") return false;
    return systemDark;
  }, [themeMode, systemDark]);

  // Apply .dark class to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (resolvedDark) {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
  }, [resolvedDark]);

  // Sync Windows OS display language via Tauri command on startup
  useEffect(() => {
    if (!isTauriRuntime()) return;
    ipc
      .getSystemLanguage()
      .then((sysLang) => {
        setSystemLang(normalizeLocaleTag(sysLang));
      })
      .catch(() => {});
  }, [setSystemLang]);

  const handleChangeLanguageMode = useCallback(
    async (next: LanguageMode) => {
      langInitializedRef.current = true;
      setLanguageMode(next);
      if (isTauriRuntime()) {
        try {
          await ipc.saveUiPreferences({ language: next });
        } catch {
          // non-fatal
        }
      }
    },
    [setLanguageMode],
  );

  // Sync OS dark mode via matchMedia + Tauri winreg command
  useEffect(() => {
    const syncOsDark = async () => {
      if (isTauriRuntime()) {
        try {
          const isDark = await ipc.getSystemDarkMode();
          setSystemDark(Boolean(isDark));
          return;
        } catch {
          // fallback to media query
        }
      }
      if (window.matchMedia) {
        setSystemDark(window.matchMedia("(prefers-color-scheme: dark)").matches);
      }
    };

    syncOsDark();
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onMqChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq?.addEventListener?.("change", onMqChange);
    window.addEventListener("focus", syncOsDark);
    return () => {
      mq?.removeEventListener?.("change", onMqChange);
      window.removeEventListener("focus", syncOsDark);
    };
  }, []);

  const refreshQuota = useCallback(
    async (notify = false) => {
      if (!isTauriRuntime()) return;
      setBusyQuotaRefresh(true);
      try {
        const snap = await ipc.getAccountQuota();
        setAccountQuota(snap);
        if (notify) {
          if (!snap.liveAccountKey) {
            pushToast(t("Antigravity 未运行，已显示离线缓存", "Antigravity is not running; showing offline cache"), "info");
          } else if (
            selectedQuotaAccountKeyRef.current &&
            selectedQuotaAccountKeyRef.current !== snap.liveAccountKey
          ) {
            pushToast(t("已同步当前登录账号，当前正在查看其他账号缓存", "Synced active account; currently viewing another cached account"), "info");
          } else {
            pushToast(t("账号额度已刷新", "Account quota refreshed"), "ok");
          }
        }
      } catch (err) {
        if (notify) {
          pushToast(t(`刷新额度失败：${formatErrorMessage(err)}`, `Failed to refresh quota: ${formatErrorMessage(err)}`), "error");
        }
      } finally {
        setBusyQuotaRefresh(false);
      }
    },
    [pushToast, t],
  );

  const handleSelectQuotaAccount = useCallback(
    (accountKey: string | null) => {
      if (accountKey && accountQuota?.liveAccountKey && accountKey === accountQuota.liveAccountKey) {
        setSelectedQuotaAccountKey(null);
      } else {
        setSelectedQuotaAccountKey(accountKey);
      }
    },
    [accountQuota?.liveAccountKey],
  );

  const handleRemoveCachedQuotaAccount = useCallback(
    async (accountKey: string) => {
      if (!isTauriRuntime()) return;
      setRemovingQuotaAccountKey(accountKey);
      try {
        const snap = await ipc.removeCachedQuotaAccount(accountKey);
        setAccountQuota(snap);
        setSelectedQuotaAccountKey((prev) => (prev === accountKey ? null : prev));
        pushToast(t("已移除该账号的额度缓存", "Removed cached quota for this account"), "ok");
      } catch (err) {
        pushToast(t(`移除缓存失败：${formatErrorMessage(err)}`, `Failed to remove cache: ${formatErrorMessage(err)}`), "error");
      } finally {
        setRemovingQuotaAccountKey((prev) => (prev === accountKey ? null : prev));
      }
    },
    [pushToast, t],
  );

  const refreshAll = useCallback(
    async (notify = false) => {
      if (!isTauriRuntime()) return;
      setBusyRefreshing(true);
      try {
        const [ov, natives] = await Promise.all([
          ipc.getOverview(),
          ipc.listNativePlugins().catch(() => [] as NativePluginInfo[]),
        ]);
        setOverview(ov);
        setNativePlugins(natives);
        ipc.getAccountQuota().then(setAccountQuota).catch(() => {});
        ipc.getTokenUsage().then(setTokenUsage).catch(() => {});
        if (!themeInitializedRef.current && ov.ui?.theme) {
          themeInitializedRef.current = true;
          if (THEME_MODES.includes(ov.ui.theme)) {
            setThemeMode(ov.ui.theme);
          }
        }
        if (!langInitializedRef.current) {
          langInitializedRef.current = true;
          const savedLang = normalizeLanguageMode(ov.ui?.language);
          setLanguageMode(savedLang ?? "auto");
        }
        if (notify) {
          pushToast(t("状态已更新", "Status refreshed"), "ok");
        }
      } catch (err) {
        if (notify) {
          pushToast(t(`刷新失败：${formatErrorMessage(err)}`, `Refresh failed: ${formatErrorMessage(err)}`), "error");
        }
      } finally {
        setBusyRefreshing(false);
      }
    },
    [pushToast, setLanguageMode, t],
  );

  // Initial load & Tauri event subscriptions
  useEffect(() => {
    refreshAll(false);
    void refreshMcpMarketplace(false);
    void refreshSkillMarketplace(false);
    void refreshContextBudget();

    if (!isTauriRuntime()) return;
    const unlisteners: Array<() => void> = [];
    let disposed = false;
    const register = (fn: () => void) => {
      if (disposed) fn();
      else unlisteners.push(fn);
    };

    events
      .onOverviewUpdated((ov) => {
        setOverview(ov);
        if (!themeInitializedRef.current && ov.ui?.theme && THEME_MODES.includes(ov.ui.theme)) {
          themeInitializedRef.current = true;
          setThemeMode(ov.ui.theme);
        }
        if (!langInitializedRef.current) {
          langInitializedRef.current = true;
          const savedLang = normalizeLanguageMode(ov.ui?.language);
          setLanguageMode(savedLang ?? "auto");
        }
      })
      .then(register)
      .catch(() => {});

    events
      .onNativeUpdated((natives) => {
        setNativePlugins(natives);
      })
      .then(register)
      .catch(() => {});

    events
      .onQuotaUpdated((snap) => {
        setAccountQuota(snap);
      })
      .then(register)
      .catch(() => {});

    events
      .onTokenUsageUpdated((usage) => {
        setTokenUsage(usage);
      })
      .then(register)
      .catch(() => {});

    Promise.all([
      events.onUpdateAvailable((res) => {
        if (res.status === "error") return;
        setUpdateResult(res);
        setUpdateBannerVisible(res.hasUpdate && dismissedVersionRef.current !== res.latestVersion);
      }).then(register),
      events.onMarketplaceUpdated((res) => {
        setRemoteMarketplace(res);
        setLoadingMarketplace(false);
      }).then(register),
    ]).then(() => {
      if (!disposed) return ipc.startAutomaticUpdateChecks();
    }).catch(() => {
      if (!disposed) setLoadingMarketplace(false);
    });

    events
      .onToastMessage((payload) => {
        if (payload?.message) {
          pushToast(payload.message, payload.tone ?? "info");
        }
      })
      .then(register)
      .catch(() => {});

    events
      .onStorageScanProgress((prog) => {
        setStorageScanProgress(prog);
      })
      .then(register)
      .catch(() => {});

    events
      .onMarketplaceInstallProgress((prog) => {
        if (!prog?.pluginId) return;
        const key = prog.pluginId.toLowerCase();
        if (cancelledRemoteIdsRef.current.has(key)) return;
        const phase =
          prog.phase === "connecting" ||
          prog.phase === "downloading" ||
          prog.phase === "installing" ||
          prog.phase === "done"
            ? prog.phase
            : "downloading";
        setInstallProgressById((prev) => ({
          ...prev,
          [key]: {
            phase,
            percent: Number.isFinite(prog.percent) ? prog.percent : 0,
          },
        }));
      })
      .then(register)
      .catch(() => {});

    // Fallback refresh interval in case background loop is paused/delayed
    const poll = window.setInterval(() => {
      refreshAll(false);
    }, 6000);

    return () => {
      disposed = true;
      window.clearInterval(poll);
      for (const fn of unlisteners) fn();
    };
  }, [
    cancelledRemoteIdsRef,
    pushToast,
    refreshAll,
    refreshContextBudget,
    refreshMcpMarketplace,
    refreshSkillMarketplace,
    setInstallProgressById,
    setLanguageMode,
    setLoadingMarketplace,
    setRemoteMarketplace,
  ]);

  useEffect(() => {
    refreshAllRef.current = () => refreshAll(false);
  }, [refreshAll]);

  // Acknowledge newly discovered remote plugins once user visits the Marketplace tab
  useEffect(() => {
    if (!isTauriRuntime()) return;
    if (view.kind !== "tab" || view.tab !== "market") return;
    if (!remoteMarketplace || remoteMarketplace.newPluginCount <= 0) return;

    const newIds = remoteMarketplace.plugins.filter((p) => p.isNew).map((p) => p.id);
    if (newIds.length > 0) {
      markPluginIdsSeen(newIds);
    }
  }, [markPluginIdsSeen, remoteMarketplace, view]);

  const activeNav: NavTabId =
    view.kind === "ext-detail"
      ? view.fromTab
      : view.kind === "nat-detail"
        ? view.fromTab
        : view.tab;

  // Navigation helpers
  const selectTab = useCallback(
    (tab: NavTabId) => {
      if (view.kind === "tab" && view.tab === tab) return;
      const prevIdx = TAB_ORDER.indexOf(activeNav);
      const nextIdx = TAB_ORDER.indexOf(tab);
      if (prevIdx !== -1 && nextIdx !== -1 && prevIdx !== nextIdx) {
        setTransitionDir(nextIdx > prevIdx ? "tab-next" : "tab-prev");
      } else {
        setTransitionDir("fade");
      }
      setView({ kind: "tab", tab });
    },
    [activeNav, view],
  );

  const openExternalDetail = useCallback(
    (pluginId: string, fromTab: NavTabId = "external", initialSection?: DetailSectionKey) => {
      setTransitionDir("forward");
      setView({ kind: "ext-detail", pluginId, fromTab, initialSection });
    },
    [],
  );

  const openMarketPluginDetail = useCallback((pkg: RemotePluginInfo) => {
    setTransitionDir("forward");
    setView({
      kind: "ext-detail",
      pluginId: pkg.id,
      fromTab: "market",
      remoteKey: getRemotePluginKey(pkg),
      remoteSnapshot: pkg,
      initialSection: "detail",
    });
  }, []);

  const openNativeDetail = useCallback((dirName: string, fromTab: NavTabId = "native") => {
    setTransitionDir("forward");
    setView({ kind: "nat-detail", dirName, fromTab });
  }, []);

  const backFromExternalDetail = useCallback(() => {
    setTransitionDir("back");
    setView((prev) => ({
      kind: "tab",
      tab: prev.kind === "ext-detail" ? prev.fromTab : "external",
    }));
  }, []);

  useEffect(() => {
    backFromExternalDetailRef.current = backFromExternalDetail;
  }, [backFromExternalDetail]);

  const backToNativeList = useCallback(() => {
    setTransitionDir("back");
    setView((prev) => ({
      kind: "tab",
      tab: prev.kind === "nat-detail" ? prev.fromTab : "native",
    }));
  }, []);

  // Theme cycle
  const handleCycleTheme = async () => {
    const idx = THEME_MODES.indexOf(themeMode);
    const next = THEME_MODES[(idx + 1) % THEME_MODES.length];
    themeInitializedRef.current = true;
    setThemeMode(next);
    if (isTauriRuntime()) {
      try {
        await ipc.saveUiPreferences({ theme: next });
      } catch {
        // non-fatal
      }
    }
  };

  // Actions
  const handleQuickLaunch = async () => {
    setBusyLaunch(true);
    pushToast(t("正在启动并挂载插件...", "Launching Antigravity and attaching plugins..."), "info");
    try {
      const res = await ipc.launchAntigravityAndAttach(true);
      const errors = (res.results ?? []).filter((r) => r.status === "error");
      if (errors.length > 0) {
        pushToast(
          t(
            `Antigravity 已启动（${errors[0].id}: ${errors[0].error || "启动失败"}）`,
            `Antigravity started (${errors[0].id}: ${errors[0].error || "failed to start"})`,
          ),
          "warn",
        );
      } else {
        pushToast(t("Antigravity 已就绪", "Antigravity is ready"), "ok");
      }
      if (res.overview) {
        setOverview(res.overview);
      } else {
        await refreshAll(false);
      }
    } catch (err) {
      pushToast(t(`启动失败：${formatErrorMessage(err)}`, `Launch failed: ${formatErrorMessage(err)}`), "error");
    } finally {
      setBusyLaunch(false);
    }
  };

  const handleAttachEnabled = () =>
    runAttachEnabledPlugins(
      t("正在热附着插件...", "Hot-attaching enabled plugins..."),
      () => t("热附着完成", "Hot attach completed"),
      (failedId) =>
        t(
          `热附着完成（部分失败：${failedId}）`,
          `Hot attach completed (failed: ${failedId})`,
        ),
      t("热附着失败：", "Hot attach failed: "),
    );

  const handleStartEnabledPlugins = () =>
    runAttachEnabledPlugins(
      t("正在启动已启用插件...", "Starting enabled plugins..."),
      () => t("已启动全部启用插件", "Started all enabled plugins"),
      (failedId) =>
        t(
          `启动完成（部分失败：${failedId}）`,
          `Start completed (failed: ${failedId})`,
        ),
      t("启动失败：", "Start failed: "),
    );

  const handleCleanupResiduals = async () => {
    pushToast(t("正在检查并清理残留进程...", "Checking and cleaning residual processes..."), "info");
    try {
      const res = await ipc.cleanupAntigravityResiduals();
      if (res.skipped) {
        pushToast(
          res.reason || t("Antigravity 主窗口仍在运行，已跳过", "Antigravity main window is still running; skipped"),
          "warn",
        );
      } else {
        const count = res.killedPids?.length ?? 0;
        pushToast(
          t(
            `已清理 ${count} 个残留进程并停止全部插件`,
            `Cleaned ${count} residual process(es) and stopped all plugins`,
          ),
          "ok",
        );
      }
      await refreshAll(false);
    } catch (err) {
      pushToast(t(`清理失败：${formatErrorMessage(err)}`, `Cleanup failed: ${formatErrorMessage(err)}`), "error");
    }
  };

  const handleCreateShortcuts = async () => {
    try {
      await ipc.createAllShortcuts();
      pushToast(t("桌面图标已更新", "Desktop shortcuts updated"), "ok");
    } catch (err) {
      pushToast(t(`生成失败：${formatErrorMessage(err)}`, `Failed to create shortcuts: ${formatErrorMessage(err)}`), "error");
    }
  };

  const installPackagePathRef = useRef(installPackagePath);
  const localPackageTaskRef = useRef(localPackageTask);
  const scanModalOpenRef = useRef(scanModalState.open);
  const pushToastRef = useRef(pushToast);
  const tRef = useRef(t);

  useEffect(() => {
    installPackagePathRef.current = installPackagePath;
  }, [installPackagePath]);

  useEffect(() => {
    localPackageTaskRef.current = localPackageTask;
  }, [localPackageTask]);

  useEffect(() => {
    scanModalOpenRef.current = scanModalState.open;
  }, [scanModalState.open]);

  useEffect(() => {
    pushToastRef.current = pushToast;
    tRef.current = t;
  }, [pushToast, t]);

  // Tauri v2 Native Drag-and-Drop Listener for .zip / .agypkg / .agy-plugin
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (disposed) return;
        const payload = event.payload;
        if (payload.type === "enter") {
          const hasSupported = payload.paths?.some((p) => isSupportedPackagePath(p));
          setTauriDragActive(Boolean(hasSupported));
        } else if (payload.type === "leave") {
          setTauriDragActive(false);
        } else if (payload.type === "drop") {
          setTauriDragActive(false);
          const translate = tRef.current;
          const notify = pushToastRef.current;
          if (scanModalOpenRef.current) {
            notify(
              translate(
                "请先关闭或处理当前的安全确认窗口，再拖入新的插件包",
                "Please handle or close the current security notice before dropping another package.",
              ),
              "warn",
            );
            return;
          }
          if (localPackageTaskRef.current) {
            notify(
              translate(
                `正在检测或安装「${localPackageTaskRef.current.fileName}」，请等待完成后再拖入`,
                `Still checking or installing "${localPackageTaskRef.current.fileName}". Please wait before dropping another package.`,
              ),
              "warn",
            );
            return;
          }
          const validPaths = (payload.paths ?? []).filter((p) => isSupportedPackagePath(p));
          if (validPaths.length > 0) {
            if (validPaths.length > 1) {
              notify(
                translate(
                  "一次只能安装一个插件包，将先检测第一个文件",
                  "Only one plugin package can be installed at a time; checking the first file.",
                ),
                "info",
              );
            }
            void installPackagePathRef.current(validPaths[0]);
          } else if (payload.paths?.length) {
            notify(
              translate(
                "仅支持 .zip / .agypkg / .agy-plugin 格式的插件包",
                "Only .zip / .agypkg / .agy-plugin packages are supported",
              ),
              "warn",
            );
          }
        }
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Update checker
  const handleCheckUpdates = async () => {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    try {
      const res = await ipc.checkForUpdates();
      if (res.status !== "error") setUpdateResult(res);
      if (res.hasUpdate) {
        setUpdateBannerVisible(true);
      } else if (res.status === "ok") {
        setUpdateBannerVisible(false);
        pushToast(res.message || t("当前已是最新版本", "You are on the latest version"), "ok");
      } else if (res.status === "unpublished") {
        setUpdateBannerVisible(false);
        pushToast(res.message || t("官网暂未发布新版本", "No release published on website yet"), "info");
      } else {
        pushToast(res.message || t("暂无法连接更新服务", "Unable to reach update service"), "warn");
      }
    } catch (err) {
      pushToast(t(`检查更新失败：${formatErrorMessage(err)}`, `Update check failed: ${formatErrorMessage(err)}`), "error");
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleOpenUpdateUrl = async (targetUrl?: string) => {
    const url = targetUrl || updateResult?.updateUrl || DEFAULT_SITE_URL;
    try {
      await ipc.openExternalUrl(url);
    } catch (err) {
      pushToast(t(`打开官网失败：${formatErrorMessage(err)}`, `Failed to open website: ${formatErrorMessage(err)}`), "error");
    }
  };

  const plugins = overview?.plugins ?? [];
  const marketBadgeCount = remoteMarketplace?.updateCount ?? 0;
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
  const selectedNativePlugin =
    view.kind === "nat-detail"
      ? nativePlugins.find((n) => n.dir === view.dirName) ?? null
      : null;

  const extDetailBackLabel =
    view.kind === "ext-detail"
      ? view.fromTab === "market"
        ? t("返回插件市场", "Back to Market")
        : view.fromTab === "status"
          ? t("返回运行状态", "Back to Status")
          : t("返回我的插件", "Back to Plugins")
      : t("返回我的插件", "Back to Plugins");

  const viewKey =
    view.kind === "tab"
      ? `tab:${view.tab}`
      : view.kind === "ext-detail"
        ? `ext:${view.remoteKey ?? view.pluginId}`
        : `nat:${view.dirName}`;

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-canvas)] px-7 pt-4 pb-4 text-[var(--text-primary)]">
        {/* Top Capsule Navigation Bar */}
        <TopBar
          activeNav={activeNav}
          onSelectTab={selectTab}
          externalCount={plugins.length}
          marketBadgeCount={marketBadgeCount}
          isStatusPage={view.kind === "tab" && view.tab === "status"}
          isBusyAction={
            view.kind === "tab" && view.tab === "status" ? busyRefreshing : busyLaunch
          }
          onQuickAction={() => {
            if (view.kind === "tab" && view.tab === "status") {
              refreshAll(true);
            } else {
              handleQuickLaunch();
            }
          }}
          themeMode={themeMode}
          onCycleTheme={handleCycleTheme}
        />

        {/* Main Content Stage */}
        <main className="mt-4 min-h-0 flex-1 overflow-hidden">
          <AnimatePresence mode="wait" initial={false} custom={transitionDir}>
            <motion.div
              key={viewKey}
              custom={transitionDir}
              variants={PAGE_VARIANTS}
              initial="enter"
              animate="center"
              exit="exit"
              className="h-full min-h-0"
            >
            {view.kind === "tab" && view.tab === "status" && (
              <StatusPage
                overview={overview}
                nativePlugins={nativePlugins}
                accountQuota={accountQuota}
                tokenUsage={tokenUsage}
                isDark={resolvedDark}
                busyLaunch={busyLaunch}
                busyAttach={busyAttach}
                busyQuotaRefresh={busyQuotaRefresh}
                selectedAccountKey={selectedQuotaAccountKey}
                removingAccountKey={removingQuotaAccountKey}
                actionPluginId={busyPluginId}
                onQuickLaunch={handleQuickLaunch}
                onAttachEnabled={handleAttachEnabled}
                onRefreshQuota={() => refreshQuota(true)}
                onSelectAccount={handleSelectQuotaAccount}
                onRemoveCachedAccount={handleRemoveCachedQuotaAccount}
                onStopPlugin={(pid) => handlePluginAction(pid, "stop")}
                onOpenExternalDetail={(pluginId) => openExternalDetail(pluginId, "status")}
                onNavigateExternal={() => selectTab("external")}
                onNavigateMarket={() => selectTab("market")}
              />
            )}

            {view.kind === "tab" && view.tab === "external" && (
              <MyPluginsPage
                plugins={plugins}
                remoteMarketplace={remoteMarketplace}
                isDark={resolvedDark}
                externalDragActive={tauriDragActive}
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
                onOpenMarketplace={() => selectTab("market")}
              />
            )}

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
                isDark={resolvedDark}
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
                onOpenExternalUrl={(url) => handleOpenUpdateUrl(url)}
                onOpenDetail={openMarketPluginDetail}
                onPreflightThirdParty={handlePreflightThirdParty}
              />
            )}

            {view.kind === "tab" && view.tab === "native" && (
              <NativeExtensionsPage
                nativePlugins={nativePlugins}
                isDark={resolvedDark}
                subTab={nativeSubTab}
                onChangeSubTab={setNativeSubTab}
                onOpenDetail={openNativeDetail}
                onNativePluginsUpdated={setNativePlugins}
                onOpenUrl={(url) => handleOpenUpdateUrl(url)}
                onToast={pushToast}
              />
            )}

            {view.kind === "tab" && view.tab === "storage" && (
              <StoragePage
                isDark={resolvedDark}
                scanProgress={storageScanProgress}
                onScanStart={resetStorageScanProgress}
                onToast={pushToast}
              />
            )}

            {view.kind === "tab" && view.tab === "logs" && (
              <LogsPage
                plugins={plugins}
                selectedLogId={selectedLogId}
                onSelectLogId={setSelectedLogId}
                onToast={pushToast}
              />
            )}

            {view.kind === "tab" && view.tab === "settings" && (
              <SettingsPage
                overview={overview}
                updateResult={updateResult}
                checkingUpdate={checkingUpdate}
                onChangeLanguage={handleChangeLanguageMode}
                onRefresh={() => refreshAll(true)}
                onAttachEnabled={handleAttachEnabled}
                onStopAllPlugins={handleStopAllPlugins}
                onCleanupResiduals={handleCleanupResiduals}
                onCreateShortcuts={handleCreateShortcuts}
                onCheckUpdates={handleCheckUpdates}
                onOpenUpdateWebsite={() => handleOpenUpdateUrl()}
                onOpenExternalUrl={(url) => handleOpenUpdateUrl(url)}
                onToast={pushToast}
              />
            )}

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
                  isDark={resolvedDark}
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
                  onOpenLog={(pluginId) => {
                    setSelectedLogId(pluginId);
                    selectTab("logs");
                  }}
                  onUpdateRemote={handleInstallRemotePlugin}
                  onCancelRemote={handleCancelRemotePlugin}
                  onOpenUrl={(url) => handleOpenUpdateUrl(url)}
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

            {view.kind === "nat-detail" &&
              (selectedNativePlugin ? (
                <NativePluginDetailPage
                  plugin={selectedNativePlugin}
                  isDark={resolvedDark}
                  onBack={backToNativeList}
                  onNativePluginsUpdated={setNativePlugins}
                  onOpenUrl={(url) => handleOpenUpdateUrl(url)}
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
          </motion.div>
        </AnimatePresence>
      </main>

      {/* Modals & Floating Overlays */}
      <PluginSharedModals
        deleteTarget={deleteTarget}
        onChangeDeleteTarget={setDeleteTarget}
        onConfirmDelete={handleConfirmDeletePlugin}
        scanModalState={scanModalState}
        onCloseScanModal={closeScanModal}
      />

      <FloatingUpdateBanner
        update={updateResult}
        visible={updateBannerVisible}
        onDismiss={() => {
          dismissedVersionRef.current = updateResult?.latestVersion ?? null;
          setUpdateBannerVisible(false);
        }}
        onUpdateNow={(url) => handleOpenUpdateUrl(url)}
        onOpenUrl={(url) => handleOpenUpdateUrl(url)}
      />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
      </div>
    </MotionConfig>
  );
}
