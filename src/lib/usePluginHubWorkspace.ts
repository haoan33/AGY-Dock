import { useCallback, useEffect, useRef, useState } from "react";
import type { ToastItem } from "../components/FloatingOverlays";
import type { InstallProgressState } from "../components/InstallProgressButton";
import {
  basename,
  formatErrorMessage,
  isCompanionPluginType,
  isSupportedPackagePath,
} from "./format";
import { useI18n } from "./i18n";
import { ipc } from "./ipc";
import type {
  CustomizationContextBudget,
  InstallMcpServerPayload,
  InstallSkillPayload,
  McpCatalogServer,
  McpMarketplaceResult,
  OverviewSnapshot,
  PluginConfigEntry,
  RemoteMarketplaceResult,
  RemotePluginInfo,
  SecurityScanReport,
  SkillCatalogItem,
  SkillMarketplaceResult,
} from "../types/ipc";

const MAX_DROPPED_PACKAGE_BYTES = 100 * 1024 * 1024;
const DROP_UPLOAD_CHUNK_BYTES = 1_500_000;

function encodeBytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    const slice = bytes.subarray(i, i + 0x8000);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(""));
}

async function encodeBlobToBase64(blob: Blob): Promise<string> {
  if (typeof FileReader !== "undefined") {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = typeof reader.result === "string" ? reader.result : "";
        const comma = res.indexOf(",");
        resolve(comma >= 0 ? res.slice(comma + 1) : res);
      };
      reader.onerror = () => reject(reader.error || new Error("Failed to read file chunk"));
      reader.readAsDataURL(blob);
    });
  }
  const buf = await blob.arrayBuffer();
  return encodeBytesToBase64(new Uint8Array(buf));
}

export interface LocalPackageTaskState {
  phase: "reading" | "scanning" | "installing";
  fileName: string;
}

export interface ScanModalState {
  open: boolean;
  pluginLabel: string;
  pluginId?: string;
  report: SecurityScanReport | null;
  allowConfirmHighRisk?: boolean;
  busy: boolean;
  onConfirm?: () => Promise<void>;
  onCancel?: () => void;
}

export interface DeletePluginTarget {
  pluginId: string;
  returnToList: boolean;
  deleteFiles: boolean;
  busy: boolean;
}

export function getRemotePluginKey(
  pkg: Pick<RemotePluginInfo, "id" | "tier" | "sourceRepo">,
): string {
  return `${pkg.tier || "official"}::${(pkg.sourceRepo || "").toLowerCase()}::${pkg.id.toLowerCase()}`;
}

interface UsePluginHubWorkspaceOptions {
  overview: OverviewSnapshot | null;
  canRunBackend?: boolean;
  initialLoadingMarketplace?: boolean;
  refreshHostOverview: () => Promise<void>;
  onExternalDetailDeleted?: () => void;
}

/**
 * Shared state and actions for managing external plugins, remote/MCP/Skill marketplaces,
 * download progress/cancellation, and modal workflows across App and McpHubApp.
 */
export function usePluginHubWorkspace({
  overview,
  canRunBackend = true,
  initialLoadingMarketplace = false,
  refreshHostOverview,
  onExternalDetailDeleted,
}: UsePluginHubWorkspaceOptions) {
  const { t } = useI18n();

  const [remoteMarketplace, setRemoteMarketplace] = useState<RemoteMarketplaceResult | null>(null);
  const [loadingMarketplace, setLoadingMarketplace] = useState(initialLoadingMarketplace);
  const [mcpMarketplace, setMcpMarketplace] = useState<McpMarketplaceResult | null>(null);
  const [loadingMcpMarketplace, setLoadingMcpMarketplace] = useState(false);
  const [uninstallingMcpId, setUninstallingMcpId] = useState<string | null>(null);
  const [skillMarketplace, setSkillMarketplace] = useState<SkillMarketplaceResult | null>(null);
  const [loadingSkillMarketplace, setLoadingSkillMarketplace] = useState(false);
  const [installingSkillId, setInstallingSkillId] = useState<string | null>(null);
  const [uninstallingSkillId, setUninstallingSkillId] = useState<string | null>(null);
  const [contextBudget, setContextBudget] = useState<CustomizationContextBudget | null>(null);
  const [installingRemoteId, setInstallingRemoteId] = useState<string | null>(null);
  const [installProgressById, setInstallProgressById] = useState<
    Record<string, InstallProgressState>
  >({});
  const [updatingAllRemote, setUpdatingAllRemote] = useState(false);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [busyAttach, setBusyAttach] = useState(false);
  const [busyStopAll, setBusyStopAll] = useState(false);
  const [busyPluginId, setBusyPluginId] = useState<string | null>(null);

  const [scanModalState, setScanModalState] = useState<ScanModalState>({
    open: false,
    pluginLabel: "",
    report: null,
    busy: false,
  });
  const [localPackageTask, setLocalPackageTask] = useState<LocalPackageTaskState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeletePluginTarget | null>(null);

  const toastTimersRef = useRef<Map<string, number>>(new Map());
  const installDoneTimersRef = useRef<Map<string, number>>(new Map());
  const cancelledRemoteIdsRef = useRef<Set<string>>(new Set());
  const updateAllCancelledRef = useRef(false);
  const remoteInstallInFlightRef = useRef(false);
  const localPackageLockRef = useRef(false);
  const pickingPackageFileRef = useRef(false);
  const scanModalOpenRef = useRef(false);
  const localPackageTaskRef = useRef<LocalPackageTaskState | null>(null);
  const seenIdsInFlightRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    scanModalOpenRef.current = scanModalState.open;
  }, [scanModalState.open]);

  useEffect(() => {
    localPackageTaskRef.current = localPackageTask;
  }, [localPackageTask]);

  useEffect(() => {
    const toastTimers = toastTimersRef.current;
    const doneTimers = installDoneTimersRef.current;
    return () => {
      for (const timer of toastTimers.values()) window.clearTimeout(timer);
      toastTimers.clear();
      for (const timer of doneTimers.values()) window.clearTimeout(timer);
      doneTimers.clear();
    };
  }, []);

  const pushToast = useCallback(
    (message: string, tone: "info" | "ok" | "warn" | "error" = "info") => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
      const durationMs = tone === "error" || tone === "warn" ? 5500 : 2800;
      const timer = window.setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
        toastTimersRef.current.delete(id);
      }, durationMs);
      toastTimersRef.current.set(id, timer);
    },
    [],
  );

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const clearInstallProgress = useCallback((pluginId: string) => {
    const key = pluginId.toLowerCase();
    const timer = installDoneTimersRef.current.get(key);
    if (timer) {
      window.clearTimeout(timer);
      installDoneTimersRef.current.delete(key);
    }
    setInstallProgressById((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const finishInstallWithCheckmark = useCallback((pluginId: string) => {
    const key = pluginId.toLowerCase();
    const prevTimer = installDoneTimersRef.current.get(key);
    if (prevTimer) {
      window.clearTimeout(prevTimer);
      installDoneTimersRef.current.delete(key);
    }
    setInstallProgressById((prev) => ({
      ...prev,
      [key]: { phase: "downloading", percent: 100 },
    }));
    const toCheckTimer = window.setTimeout(() => {
      setInstallProgressById((prev) => ({
        ...prev,
        [key]: { phase: "done", percent: 100 },
      }));
      const resetTimer = window.setTimeout(() => {
        installDoneTimersRef.current.delete(key);
        setInstallProgressById((prev) => {
          if (!(key in prev)) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }, 1500);
      installDoneTimersRef.current.set(key, resetTimer);
    }, 260);
    installDoneTimersRef.current.set(key, toCheckTimer);
  }, []);

  const refreshRemoteMarketplace = useCallback(
    async (force = false) => {
      if (!canRunBackend) return;
      setLoadingMarketplace(true);
      try {
        const res = await ipc.fetchRemoteMarketplace(force);
        if (res.status === "ok") {
          setRemoteMarketplace(res);
        } else {
          setRemoteMarketplace((prev) => (prev?.status === "ok" ? prev : res));
          if (force) {
            pushToast(
              res.message || t("暂无法连接远程插件市场", "Unable to reach remote plugin marketplace"),
              "warn",
            );
          }
        }
      } catch (err) {
        if (force) {
          pushToast(
            t(`远程市场刷新失败：${formatErrorMessage(err)}`, `Marketplace refresh failed: ${formatErrorMessage(err)}`),
            "warn",
          );
        }
      } finally {
        setLoadingMarketplace(false);
      }
    },
    [canRunBackend, pushToast, t],
  );

  const refreshMcpMarketplace = useCallback(
    async (force = false) => {
      if (!canRunBackend) return;
      setLoadingMcpMarketplace(true);
      try {
        const res = await ipc.fetchMcpMarketplace(force);
        if (res.status === "ok") {
          setMcpMarketplace(res);
          if (force) {
            pushToast(
              t(`已同步 ${res.totalCount} 个 GitHub MCP 服务`, `Synced ${res.totalCount} GitHub MCP server(s)`),
              "ok",
            );
          }
        } else {
          setMcpMarketplace((prev) => (prev?.status === "ok" ? prev : res));
          if (force) {
            pushToast(res.message || t("暂无法同步 MCP 商店清单", "Unable to sync MCP Registry catalog"), "warn");
          }
        }
      } catch (err) {
        if (force) {
          pushToast(
            t(`MCP 市场刷新失败：${formatErrorMessage(err)}`, `MCP market refresh failed: ${formatErrorMessage(err)}`),
            "warn",
          );
        }
      } finally {
        setLoadingMcpMarketplace(false);
      }
    },
    [canRunBackend, pushToast, t],
  );

  const refreshContextBudget = useCallback(async () => {
    if (!canRunBackend) return;
    try {
      const budget = await ipc.getCustomizationContextBudget();
      setContextBudget(budget);
    } catch {
      // non-fatal
    }
  }, [canRunBackend]);

  const handleInstallMarketplaceMcp = useCallback(
    async (payload: InstallMcpServerPayload) => {
      await ipc.installMarketplaceMcp(payload);
      pushToast(
        t(
          `已写入 MCP 服务「${payload.serverKey}」到 mcp_config.json`,
          `Installed MCP server "${payload.serverKey}" into mcp_config.json`,
        ),
        "ok",
      );
      await Promise.all([refreshMcpMarketplace(false), refreshContextBudget()]);
    },
    [pushToast, refreshContextBudget, refreshMcpMarketplace, t],
  );

  const handleUninstallMarketplaceMcp = useCallback(
    async (srv: McpCatalogServer) => {
      if (!srv.installedConfigPath || !srv.installedKey) return;
      setUninstallingMcpId(srv.id);
      try {
        await ipc.deleteMcpServer(srv.installedConfigPath, srv.installedKey, false, false);
        pushToast(
          t(`已卸载 MCP 服务「${srv.installedKey}」`, `Uninstalled MCP server "${srv.installedKey}"`),
          "ok",
        );
        await Promise.all([refreshMcpMarketplace(false), refreshContextBudget()]);
      } catch (err) {
        pushToast(
          t(`卸载 MCP 失败：${formatErrorMessage(err)}`, `MCP uninstall failed: ${formatErrorMessage(err)}`),
          "error",
        );
      } finally {
        setUninstallingMcpId(null);
      }
    },
    [pushToast, refreshContextBudget, refreshMcpMarketplace, t],
  );

  const refreshSkillMarketplace = useCallback(
    async (force = false) => {
      if (!canRunBackend) return;
      setLoadingSkillMarketplace(true);
      try {
        const res = await ipc.fetchSkillMarketplace(force);
        if (res.status === "ok") {
          setSkillMarketplace(res);
          if (force) {
            pushToast(
              t(`已同步 ${res.totalCount} 个官方大厂通用 Skill`, `Synced ${res.totalCount} official Skill(s)`),
              "ok",
            );
          }
        } else {
          setSkillMarketplace((prev) => (prev?.status === "ok" ? prev : res));
          if (force) {
            pushToast(res.message || t("暂无法同步 Skill 清单", "Unable to sync Skill catalog"), "warn");
          }
        }
      } catch (err) {
        if (force) {
          pushToast(
            t(`Skill 市场刷新失败：${formatErrorMessage(err)}`, `Skill market refresh failed: ${formatErrorMessage(err)}`),
            "warn",
          );
        }
      } finally {
        setLoadingSkillMarketplace(false);
      }
    },
    [canRunBackend, pushToast, t],
  );

  const handleInstallMarketplaceSkill = useCallback(
    async (payload: InstallSkillPayload, skillId: string) => {
      setInstallingSkillId(skillId);
      try {
        await ipc.installMarketplaceSkill(payload);
        pushToast(
          t(
            `已安装 Skill「${payload.dirName}」到全局 Skills 目录`,
            `Installed Skill "${payload.dirName}" into global skills directory`,
          ),
          "ok",
        );
        await Promise.all([refreshSkillMarketplace(false), refreshContextBudget()]);
      } catch (err) {
        pushToast(
          t(`安装 Skill 失败：${formatErrorMessage(err)}`, `Skill install failed: ${formatErrorMessage(err)}`),
          "error",
        );
      } finally {
        setInstallingSkillId(null);
      }
    },
    [pushToast, refreshContextBudget, refreshSkillMarketplace, t],
  );

  const handleUninstallMarketplaceSkill = useCallback(
    async (sk: SkillCatalogItem) => {
      if (!sk.installedPath) return;
      setUninstallingSkillId(sk.id);
      try {
        await ipc.deleteSkill(sk.installedPath, true, false);
        pushToast(
          t(`已卸载 Skill「${sk.dirName}」（已移入回收站）`, `Uninstalled Skill "${sk.dirName}" (moved to Recycle Bin)`),
          "ok",
        );
        await Promise.all([refreshSkillMarketplace(false), refreshContextBudget()]);
      } catch (err) {
        pushToast(
          t(`卸载 Skill 失败：${formatErrorMessage(err)}`, `Skill uninstall failed: ${formatErrorMessage(err)}`),
          "error",
        );
      } finally {
        setUninstallingSkillId(null);
      }
    },
    [pushToast, refreshContextBudget, refreshSkillMarketplace, t],
  );

  const shouldAutoActivateInstalledPlugin = useCallback(
    (plugin: { id?: string; enabled?: boolean; autoAttach?: boolean; type?: string } | null | undefined) => {
      if (!plugin?.id || plugin.enabled === false || plugin.autoAttach === false) return false;
      if (isCompanionPluginType(plugin.type)) {
        return (overview?.cdp?.mainProcessCount ?? 0) > 0;
      }
      return Boolean(overview?.cdp?.ready);
    },
    [overview?.cdp?.mainProcessCount, overview?.cdp?.ready],
  );

  const runAttachEnabledPlugins = useCallback(
    async (
      pendingText: string | null,
      doneText: (okCount: number) => string,
      partialWarn: ((failedId: string) => string) | null,
      failPrefix: string,
    ) => {
      if (busyAttach || busyStopAll) return;
      setBusyAttach(true);
      if (pendingText) pushToast(pendingText, "info");
      try {
        const results = await ipc.attachEnabledPlugins("attach");
        const errors = (results ?? []).filter((r) => r.status === "error" || Boolean(r.error));
        if (errors.length > 0 && partialWarn) {
          pushToast(partialWarn(errors[0].id), "warn");
        } else {
          const okCount = (results ?? []).filter((r) => !r.error).length;
          pushToast(doneText(okCount), "ok");
        }
        await refreshHostOverview();
      } catch (err) {
        pushToast(`${failPrefix}${formatErrorMessage(err)}`, "error");
      } finally {
        setBusyAttach(false);
      }
    },
    [busyAttach, busyStopAll, pushToast, refreshHostOverview],
  );

  const handleStopAllPlugins = useCallback(async () => {
    if (busyStopAll || busyAttach) return;
    setBusyStopAll(true);
    try {
      const results = await ipc.stopAllPlugins();
      const stoppedCount = (results ?? []).filter((r) => r.stopped).length;
      pushToast(
        stoppedCount > 0
          ? t(`已停止 ${stoppedCount} 个运行中的插件`, `Stopped ${stoppedCount} running plugin(s)`)
          : t("当前没有运行中的插件", "No running plugins"),
        stoppedCount > 0 ? "ok" : "info",
      );
      await refreshHostOverview();
    } catch (err) {
      pushToast(
        t(`停止失败：${formatErrorMessage(err)}`, `Stop failed: ${formatErrorMessage(err)}`),
        "error",
      );
    } finally {
      setBusyStopAll(false);
    }
  }, [busyAttach, busyStopAll, pushToast, refreshHostOverview, t]);

  const handleTogglePlugin = useCallback(
    async (pluginId: string, enabled: boolean) => {
      setBusyPluginId(pluginId);
      try {
        await ipc.togglePlugin(pluginId, enabled);
        pushToast(
          t(
            `${pluginId} 已${enabled ? "启用" : "禁用"}`,
            `${pluginId} ${enabled ? "enabled" : "disabled"}`,
          ),
          "ok",
        );
        await refreshHostOverview();
      } catch (err) {
        pushToast(
          t(`切换失败：${formatErrorMessage(err)}`, `Toggle failed: ${formatErrorMessage(err)}`),
          "error",
        );
      } finally {
        setBusyPluginId(null);
      }
    },
    [pushToast, refreshHostOverview, t],
  );

  const handlePluginAction = useCallback(
    async (pluginId: string, action: "start" | "stop" | "restart") => {
      setBusyPluginId(pluginId);
      const labelMap = {
        start: t("已启动", "started"),
        stop: t("已停止", "stopped"),
        restart: t("已重启", "restarted"),
      };
      try {
        if (action === "start") {
          await ipc.startPlugin(pluginId, "attach");
        } else if (action === "stop") {
          await ipc.stopPlugin(pluginId);
        } else {
          await ipc.restartPlugin(pluginId);
        }
        pushToast(`${pluginId} ${labelMap[action]}`, "ok");
        await refreshHostOverview();
      } catch (err) {
        pushToast(
          t(`操作失败：${formatErrorMessage(err)}`, `Action failed: ${formatErrorMessage(err)}`),
          "error",
        );
      } finally {
        setBusyPluginId(null);
      }
    },
    [pushToast, refreshHostOverview, t],
  );

  const handleConfirmDeletePlugin = useCallback(async () => {
    if (!deleteTarget) return;
    const { pluginId, returnToList, deleteFiles } = deleteTarget;
    setDeleteTarget({ pluginId, returnToList, deleteFiles, busy: true });
    try {
      const res = await ipc.deletePluginEntry(pluginId, deleteFiles);
      setDeleteTarget(null);
      if (deleteFiles && res.fileDeleteError) {
        pushToast(
          t(
            `已移除 ${pluginId} 配置，但目录删除失败：${res.fileDeleteError}`,
            `Removed ${pluginId} config, but failed to delete folder: ${res.fileDeleteError}`,
          ),
          "warn",
        );
      } else if (res.filesDeleted) {
        pushToast(
          t(`已移除 ${pluginId} 并删除本地目录`, `Removed ${pluginId} and deleted local folder`),
          "ok",
        );
      } else {
        pushToast(t(`已移除 ${pluginId}`, `Removed ${pluginId}`), "ok");
      }
      if (returnToList) {
        onExternalDetailDeleted?.();
      }
      await Promise.all([refreshHostOverview(), refreshRemoteMarketplace(false)]);
    } catch (err) {
      setDeleteTarget(null);
      pushToast(
        t(`移除失败：${formatErrorMessage(err)}`, `Remove failed: ${formatErrorMessage(err)}`),
        "error",
      );
    }
  }, [deleteTarget, onExternalDetailDeleted, pushToast, refreshHostOverview, refreshRemoteMarketplace, t]);

  const closeScanModal = useCallback(() => {
    if (scanModalState.busy || localPackageLockRef.current) return;
    scanModalState.onCancel?.();
    scanModalOpenRef.current = false;
    setScanModalState({ open: false, pluginLabel: "", report: null, busy: false });
  }, [scanModalState]);

  const finalizeInstalledPlugin = useCallback(
    async (plugin: PluginConfigEntry | null | undefined, fallbackLabel: string) => {
      const label = plugin?.name || plugin?.id || fallbackLabel;
      let activated = false;
      let attachErr = "";

      if (plugin && shouldAutoActivateInstalledPlugin(plugin)) {
        try {
          await ipc.startPlugin(plugin.id, "attach");
          activated = true;
        } catch (err) {
          attachErr = formatErrorMessage(err);
        }
      }

      if (activated) {
        pushToast(t(`已安装并激活插件: ${label}`, `Installed and started plugin: ${label}`), "ok");
      } else if (attachErr) {
        pushToast(
          t(
            `已安装插件: ${label}（自动激活失败: ${attachErr}）`,
            `Installed plugin: ${label} (auto-start failed: ${attachErr})`,
          ),
          "warn",
        );
      } else {
        pushToast(t(`已安装插件: ${label}`, `Installed plugin: ${label}`), "ok");
      }
      await Promise.all([refreshHostOverview(), refreshRemoteMarketplace(false)]);
    },
    [pushToast, refreshHostOverview, refreshRemoteMarketplace, shouldAutoActivateInstalledPlugin, t],
  );

  const performLocalPackageInstall = useCallback(
    async (packagePath: string, allowLowRisk: boolean) => {
      pushToast(
        t(`正在安装插件包 ${basename(packagePath)}...`, `Installing package ${basename(packagePath)}...`),
        "info",
      );
      const res = await ipc.installPluginPackage(packagePath, true, allowLowRisk);
      await finalizeInstalledPlugin(res.plugin, basename(packagePath));
    },
    [finalizeInstalledPlugin, pushToast, t],
  );

  const performStagedPackageInstall = useCallback(
    async (uploadId: string, fileName: string, allowLowRisk: boolean) => {
      pushToast(
        t(`正在安装插件包 ${fileName}...`, `Installing package ${fileName}...`),
        "info",
      );
      const res = await ipc.installStagedPluginPackage(uploadId, true, allowLowRisk);
      await finalizeInstalledPlugin(res.plugin, fileName);
    },
    [finalizeInstalledPlugin, pushToast, t],
  );

  const assertCanStartLocalPackageTask = useCallback(() => {
    if (scanModalOpenRef.current) {
      pushToast(
        t(
          "请先关闭或处理当前的安全确认窗口，再安装新的插件包",
          "Please handle or close the current security notice before installing another package.",
        ),
        "warn",
      );
      return false;
    }
    if (localPackageLockRef.current) {
      const currentName = localPackageTaskRef.current?.fileName;
      pushToast(
        currentName
          ? t(
              `正在检测或安装「${currentName}」，请等待完成后再试`,
              `Still checking or installing "${currentName}". Please wait before trying again.`,
            )
          : t(
              "正在检测或安装其他插件包，请等待完成后再试",
              "Another plugin package is currently being checked or installed. Please wait.",
            ),
        "warn",
      );
      return false;
    }
    return true;
  }, [pushToast, t]);

  const installPackagePath = useCallback(
    async (packagePath: string) => {
      if (!packagePath) return;
      if (!assertCanStartLocalPackageTask()) return;

      const fileName = basename(packagePath);
      localPackageLockRef.current = true;
      const task: LocalPackageTaskState = { phase: "scanning", fileName };
      localPackageTaskRef.current = task;
      setLocalPackageTask(task);
      pushToast(
        t(
          `正在对「${fileName}」进行安全检测，请稍候...`,
          `Running security check on "${fileName}", please wait...`,
        ),
        "info",
      );

      try {
        const scanReport = await ipc.scanLocalPluginPackage(packagePath);
        if (scanReport.blocked || scanReport.riskLevel === "low") {
          scanModalOpenRef.current = true;
          setScanModalState({
            open: true,
            pluginLabel: fileName,
            report: scanReport,
            busy: false,
            onConfirm: scanReport.blocked
              ? undefined
              : async () => {
                  if (localPackageLockRef.current) return;
                  localPackageLockRef.current = true;
                  const installTask: LocalPackageTaskState = { phase: "installing", fileName };
                  localPackageTaskRef.current = installTask;
                  setLocalPackageTask(installTask);
                  setScanModalState((prev) => ({ ...prev, busy: true }));
                  try {
                    await performLocalPackageInstall(packagePath, true);
                    scanModalOpenRef.current = false;
                    setScanModalState({ open: false, pluginLabel: "", report: null, busy: false });
                  } catch (err) {
                    setScanModalState((prev) => ({ ...prev, busy: false }));
                    pushToast(
                      t(`安装失败：${formatErrorMessage(err)}`, `Install failed: ${formatErrorMessage(err)}`),
                      "error",
                    );
                  } finally {
                    localPackageLockRef.current = false;
                    localPackageTaskRef.current = null;
                    setLocalPackageTask(null);
                  }
                },
          });
          return;
        }
        const installTask: LocalPackageTaskState = { phase: "installing", fileName };
        localPackageTaskRef.current = installTask;
        setLocalPackageTask(installTask);
        await performLocalPackageInstall(packagePath, false);
      } catch (err) {
        pushToast(
          t(`安装失败：${formatErrorMessage(err)}`, `Install failed: ${formatErrorMessage(err)}`),
          "error",
        );
      } finally {
        localPackageLockRef.current = false;
        localPackageTaskRef.current = null;
        setLocalPackageTask(null);
      }
    },
    [assertCanStartLocalPackageTask, performLocalPackageInstall, pushToast, t],
  );

  const installDroppedFile = useCallback(
    async (file: File) => {
      if (!file) return;
      const fileName = file.name || "plugin.zip";
      if (!isSupportedPackagePath(fileName)) {
        pushToast(
          t(
            "仅支持 .zip / .agypkg / .agy-plugin 格式的插件包",
            "Only .zip / .agypkg / .agy-plugin packages are supported",
          ),
          "warn",
        );
        return;
      }
      if (file.size > MAX_DROPPED_PACKAGE_BYTES) {
        pushToast(
          t("插件包体积超过 100 MB 上限", "Plugin package exceeds the 100 MB size limit"),
          "error",
        );
        return;
      }
      if (!assertCanStartLocalPackageTask()) return;

      localPackageLockRef.current = true;
      const readTask: LocalPackageTaskState = { phase: "reading", fileName };
      localPackageTaskRef.current = readTask;
      setLocalPackageTask(readTask);

      let uploadId = "";
      try {
        pushToast(
          t(`正在读取插件包「${fileName}」...`, `Reading package "${fileName}"...`),
          "info",
        );
        const begin = await ipc.stageDroppedPackageBegin(fileName, file.size);
        uploadId = begin.uploadId;

        for (let offset = 0; offset < file.size; offset += DROP_UPLOAD_CHUNK_BYTES) {
          const end = Math.min(offset + DROP_UPLOAD_CHUNK_BYTES, file.size);
          const chunkBase64 = await encodeBlobToBase64(file.slice(offset, end));
          await ipc.stageDroppedPackageChunk(uploadId, chunkBase64);
        }

        const scanTask: LocalPackageTaskState = { phase: "scanning", fileName };
        localPackageTaskRef.current = scanTask;
        setLocalPackageTask(scanTask);
        pushToast(
          t(
            `正在对「${fileName}」进行安全检测，请稍候...`,
            `Running security check on "${fileName}", please wait...`,
          ),
          "info",
        );

        const scanReport = await ipc.scanStagedPluginPackage(uploadId);
        if (scanReport.blocked) {
          const deadUploadId = uploadId;
          uploadId = "";
          void ipc.discardStagedPluginPackage(deadUploadId).catch(() => {});
          scanModalOpenRef.current = true;
          setScanModalState({
            open: true,
            pluginLabel: fileName,
            report: scanReport,
            busy: false,
            onConfirm: undefined,
          });
          return;
        }
        if (scanReport.riskLevel === "low") {
          const stagedId = uploadId;
          uploadId = "";
          scanModalOpenRef.current = true;
          setScanModalState({
            open: true,
            pluginLabel: fileName,
            report: scanReport,
            busy: false,
            onCancel: () => {
              void ipc.discardStagedPluginPackage(stagedId).catch(() => {});
            },
            onConfirm: async () => {
              if (localPackageLockRef.current) return;
              localPackageLockRef.current = true;
              const installTask: LocalPackageTaskState = { phase: "installing", fileName };
              localPackageTaskRef.current = installTask;
              setLocalPackageTask(installTask);
              setScanModalState((prev) => ({ ...prev, busy: true }));
              try {
                await performStagedPackageInstall(stagedId, fileName, true);
                scanModalOpenRef.current = false;
                setScanModalState({ open: false, pluginLabel: "", report: null, busy: false });
              } catch (err) {
                scanModalOpenRef.current = false;
                setScanModalState({ open: false, pluginLabel: "", report: null, busy: false });
                pushToast(
                  t(`安装失败：${formatErrorMessage(err)}`, `Install failed: ${formatErrorMessage(err)}`),
                  "error",
                );
              } finally {
                localPackageLockRef.current = false;
                localPackageTaskRef.current = null;
                setLocalPackageTask(null);
              }
            },
          });
          return;
        }

        const readyId = uploadId;
        uploadId = "";
        const installTask: LocalPackageTaskState = { phase: "installing", fileName };
        localPackageTaskRef.current = installTask;
        setLocalPackageTask(installTask);
        await performStagedPackageInstall(readyId, fileName, false);
      } catch (err) {
        if (uploadId) {
          void ipc.discardStagedPluginPackage(uploadId).catch(() => {});
        }
        pushToast(
          t(`安装失败：${formatErrorMessage(err)}`, `Install failed: ${formatErrorMessage(err)}`),
          "error",
        );
      } finally {
        localPackageLockRef.current = false;
        localPackageTaskRef.current = null;
        setLocalPackageTask(null);
      }
    },
    [assertCanStartLocalPackageTask, performStagedPackageInstall, pushToast, t],
  );

  const handleDropPackageFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      if (!assertCanStartLocalPackageTask()) return;
      if (files.length > 1) {
        pushToast(
          t(
            "一次只能安装一个插件包，将先检测第一个文件",
            "Only one plugin package can be installed at a time; checking the first file.",
          ),
          "info",
        );
      }
      const file = files[0];
      const nativePath = (file as File & { path?: string }).path;
      if (nativePath && /[\\/]/.test(nativePath)) {
        await installPackagePath(nativePath);
      } else {
        await installDroppedFile(file);
      }
    },
    [assertCanStartLocalPackageTask, installDroppedFile, installPackagePath, pushToast, t],
  );

  const handlePickPackageFile = useCallback(async () => {
    if (pickingPackageFileRef.current) return;
    if (!assertCanStartLocalPackageTask()) return;
    pickingPackageFileRef.current = true;
    try {
      const filePath = await ipc.pickFile({
        title: t("选择插件安装包", "Select Plugin Package"),
        defaultPath: overview?.dataDir || undefined,
        filters: [
          { name: t("插件安装包", "Plugin Packages"), extensions: ["zip", "agypkg", "agy-plugin"] },
        ],
      });
      if (filePath) {
        await installPackagePath(filePath);
      }
    } catch (err) {
      pushToast(
        t(`选择文件失败：${formatErrorMessage(err)}`, `Failed to pick file: ${formatErrorMessage(err)}`),
        "error",
      );
    } finally {
      pickingPackageFileRef.current = false;
    }
  }, [assertCanStartLocalPackageTask, installPackagePath, overview?.dataDir, pushToast, t]);

  const applyInstalledRemoteOptimistically = useCallback(
    (pluginId: string, installedVersion?: string | null) => {
      const targetId = pluginId.toLowerCase();
      setRemoteMarketplace((prev) => {
        if (!prev) return prev;
        let changed = false;
        const plugins = prev.plugins.map((item) => {
          if (item.id.toLowerCase() !== targetId || item.conflictBlocked) return item;
          changed = true;
          return {
            ...item,
            installed: true,
            installedVersion: installedVersion?.trim() || item.version || item.installedVersion,
            hasUpdate: false,
            isNew: false,
            status: "installed" as const,
          };
        });
        if (!changed) return prev;
        return {
          ...prev,
          plugins,
          updateCount: plugins.filter((p) => p.hasUpdate).length,
          newPluginCount: plugins.filter((p) => p.isNew).length,
          uninstalledCount: plugins.filter((p) => !p.installed && !p.conflictBlocked).length,
        };
      });
    },
    [],
  );

  const handleCancelRemotePlugin = useCallback(
    async (pkg: Pick<RemotePluginInfo, "id" | "name">) => {
      if (!pkg?.id) return;
      const key = pkg.id.toLowerCase();
      cancelledRemoteIdsRef.current.add(key);
      if (updatingAllRemote) {
        updateAllCancelledRef.current = true;
      }
      clearInstallProgress(pkg.id);
      const label = pkg.name || pkg.id;
      try {
        await ipc.cancelRemotePluginInstall(pkg.id);
      } catch {
        // non-fatal
      }
      pushToast(
        t(`已取消下载 ${label} 并清理临时文件`, `Cancelled download for ${label} and cleaned temporary files`),
        "info",
      );
    },
    [clearInstallProgress, pushToast, t, updatingAllRemote],
  );

  const performRemotePluginInstall = useCallback(
    async (pkg: RemotePluginInfo, allowLowRisk: boolean) => {
      if (!pkg?.id || !pkg?.downloadUrl || remoteInstallInFlightRef.current) return;
      remoteInstallInFlightRef.current = true;
      setInstallingRemoteId(pkg.id);
      const progressKey = pkg.id.toLowerCase();
      cancelledRemoteIdsRef.current.delete(progressKey);
      const prevTimer = installDoneTimersRef.current.get(progressKey);
      if (prevTimer) {
        window.clearTimeout(prevTimer);
        installDoneTimersRef.current.delete(progressKey);
      }
      setInstallProgressById((prev) => ({
        ...prev,
        [progressKey]: { phase: "connecting", percent: 0 },
      }));
      const label = pkg.name || pkg.id;
      const installSource =
        pkg.tier === "third-party"
          ? `third-party:${pkg.sourceRepo.toLowerCase()}`
          : "official";
      pushToast(t(`正在下载并安装 ${label}...`, `Downloading and installing ${label}...`), "info");
      try {
        const res = await ipc.installRemotePlugin(
          pkg.id,
          pkg.downloadUrl,
          pkg.sha256 || undefined,
          {
            installSource,
            upstreamRepo: pkg.upstreamRepo || pkg.sourceRepo || undefined,
            allowLowRisk,
          },
        );
        if (cancelledRemoteIdsRef.current.has(progressKey)) {
          clearInstallProgress(pkg.id);
          return;
        }
        const plugin = res.plugin;
        applyInstalledRemoteOptimistically(pkg.id, plugin?.version || pkg.version);
        finishInstallWithCheckmark(pkg.id);

        let activated = false;
        let attachErr = "";
        if (shouldAutoActivateInstalledPlugin(plugin)) {
          try {
            await ipc.startPlugin(plugin.id, "attach");
            activated = true;
          } catch (err) {
            attachErr = formatErrorMessage(err);
          }
        }

        if (activated) {
          pushToast(t(`已安装并激活插件: ${label}`, `Installed and started plugin: ${label}`), "ok");
        } else if (attachErr) {
          pushToast(
            t(
              `已安装插件: ${label}（自动激活失败: ${attachErr}）`,
              `Installed plugin: ${label} (auto-start failed: ${attachErr})`,
            ),
            "warn",
          );
        } else {
          pushToast(
            pkg.hasUpdate
              ? t(`已更新插件: ${label}`, `Updated plugin: ${label}`)
              : t(`已安装插件: ${label}`, `Installed plugin: ${label}`),
            "ok",
          );
        }
        await Promise.all([refreshHostOverview(), refreshRemoteMarketplace(false)]);
      } catch (err) {
        clearInstallProgress(pkg.id);
        const errMsg = formatErrorMessage(err);
        if (!errMsg.includes("INSTALL_CANCELLED") && !cancelledRemoteIdsRef.current.has(progressKey)) {
          pushToast(t(`远程安装失败：${errMsg}`, `Remote install failed: ${errMsg}`), "error");
        }
      } finally {
        remoteInstallInFlightRef.current = false;
        setInstallingRemoteId(null);
      }
    },
    [
      applyInstalledRemoteOptimistically,
      clearInstallProgress,
      finishInstallWithCheckmark,
      pushToast,
      refreshHostOverview,
      refreshRemoteMarketplace,
      shouldAutoActivateInstalledPlugin,
      t,
    ],
  );

  const handleInstallRemotePlugin = useCallback(
    async (pkg: RemotePluginInfo) => {
      if (!pkg?.id || !pkg?.downloadUrl || pkg.conflictBlocked || remoteInstallInFlightRef.current) return;
      if (pkg.tier !== "official" && pkg.riskLevel === "low" && pkg.riskFindings.length > 0) {
        const report: SecurityScanReport = {
          riskLevel: "low",
          blocked: false,
          summary: t(
            `第三方插件在自动筛查中发现 ${pkg.riskFindings.length} 项敏感行为提醒`,
            `Automated scan found ${pkg.riskFindings.length} sensitive behavior notice(s) in this third-party plugin`,
          ),
          externalDomains: pkg.riskFindings.flatMap((f) => f.targets ?? []),
          findings: pkg.riskFindings,
          scannedFiles: 0,
        };
        setScanModalState({
          open: true,
          pluginLabel: pkg.name || pkg.id,
          pluginId: pkg.id,
          report,
          busy: false,
          onConfirm: async () => {
            setScanModalState((prev) => ({ ...prev, busy: true }));
            await performRemotePluginInstall(pkg, true);
            setScanModalState({ open: false, pluginLabel: "", report: null, busy: false });
          },
        });
        return;
      }
      await performRemotePluginInstall(pkg, true);
    },
    [performRemotePluginInstall, t],
  );

  const handleUpdateAllRemotePlugins = useCallback(async () => {
    const updates = (remoteMarketplace?.plugins ?? []).filter(
      (p) => p.hasUpdate && !p.conflictBlocked,
    );
    if (updates.length === 0 || remoteInstallInFlightRef.current) return;
    remoteInstallInFlightRef.current = true;
    updateAllCancelledRef.current = false;
    setUpdatingAllRemote(true);
    pushToast(
      t(`正在一键更新 ${updates.length} 个插件...`, `Updating ${updates.length} plugin(s)...`),
      "info",
    );

    let okCount = 0;
    let failCount = 0;
    let wasCancelled = false;
    for (const pkg of updates) {
      if (updateAllCancelledRef.current) {
        wasCancelled = true;
        break;
      }
      setInstallingRemoteId(pkg.id);
      const progressKey = pkg.id.toLowerCase();
      cancelledRemoteIdsRef.current.delete(progressKey);
      setInstallProgressById((prev) => ({
        ...prev,
        [progressKey]: { phase: "connecting", percent: 0 },
      }));
      const installSource =
        pkg.tier === "third-party"
          ? `third-party:${pkg.sourceRepo.toLowerCase()}`
          : "official";
      try {
        const res = await ipc.installRemotePlugin(
          pkg.id,
          pkg.downloadUrl,
          pkg.sha256 || undefined,
          {
            installSource,
            upstreamRepo: pkg.upstreamRepo || pkg.sourceRepo || undefined,
            allowLowRisk: true,
          },
        );
        if (cancelledRemoteIdsRef.current.has(progressKey) || updateAllCancelledRef.current) {
          clearInstallProgress(pkg.id);
          wasCancelled = true;
          break;
        }
        const plugin = res.plugin;
        applyInstalledRemoteOptimistically(pkg.id, plugin?.version || pkg.version);
        finishInstallWithCheckmark(pkg.id);
        if (shouldAutoActivateInstalledPlugin(plugin)) {
          await ipc.startPlugin(plugin.id, "attach").catch(() => {});
        }
        okCount += 1;
      } catch (err) {
        clearInstallProgress(pkg.id);
        const errMsg = formatErrorMessage(err);
        if (errMsg.includes("INSTALL_CANCELLED") || cancelledRemoteIdsRef.current.has(progressKey)) {
          wasCancelled = true;
          break;
        }
        failCount += 1;
      }
    }
    setInstallingRemoteId(null);
    setUpdatingAllRemote(false);
    remoteInstallInFlightRef.current = false;
    updateAllCancelledRef.current = false;

    await Promise.all([refreshHostOverview(), refreshRemoteMarketplace(false)]);
    if (wasCancelled) return;
    if (failCount === 0) {
      pushToast(t(`已全部更新 ${okCount} 个插件`, `Updated all ${okCount} plugin(s)`), "ok");
    } else {
      pushToast(
        t(
          `更新完成：成功 ${okCount} 个，失败 ${failCount} 个`,
          `Update finished: ${okCount} succeeded, ${failCount} failed`,
        ),
        "warn",
      );
    }
  }, [
    applyInstalledRemoteOptimistically,
    clearInstallProgress,
    finishInstallWithCheckmark,
    pushToast,
    refreshHostOverview,
    refreshRemoteMarketplace,
    remoteMarketplace,
    shouldAutoActivateInstalledPlugin,
    t,
  ]);

  const handlePreflightThirdParty = useCallback(
    async (repoInput: string, pluginName: string) =>
      ipc.preflightThirdPartySubmission(repoInput, pluginName),
    [],
  );

  const markPluginIdsSeen = useCallback((ids: string[]) => {
    const cleanIds = ids
      .map((id) => id.trim().toLowerCase())
      .filter((id) => id && !seenIdsInFlightRef.current.has(id));
    if (cleanIds.length === 0) return;
    for (const id of cleanIds) seenIdsInFlightRef.current.add(id);
    setRemoteMarketplace((prev) => {
      if (!prev) return prev;
      const seenSet = new Set(cleanIds);
      let changed = false;
      const plugins = prev.plugins.map((p) => {
        if (seenSet.has(p.id.toLowerCase()) && p.isNew) {
          changed = true;
          return {
            ...p,
            isNew: false,
            status: p.installed ? ("installed" as const) : ("available" as const),
          };
        }
        return p;
      });
      if (!changed) return prev;
      return {
        ...prev,
        plugins,
        newPluginCount: plugins.filter((p) => p.isNew).length,
      };
    });
    void ipc.markMarketplaceSeen(cleanIds).catch(() => {
      for (const id of cleanIds) seenIdsInFlightRef.current.delete(id);
    });
  }, []);

  return {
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
    setScanModalState,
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
  };
}
