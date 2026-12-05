import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Terminal,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { SegmentedControl, type SegmentedOption } from "./MotionPrimitives";
import { formatErrorMessage } from "../lib/format";
import { useI18n } from "../lib/i18n";
import type { InstallMcpServerPayload, McpCatalogServer } from "../types/ipc";

export function McpServerAvatar({
  iconUrl,
  isRemoteOnly,
  title,
  sizeClass = "h-9 w-9",
  iconClass = "h-4 w-4",
}: {
  iconUrl?: string;
  isRemoteOnly: boolean;
  title?: string;
  sizeClass?: string;
  iconClass?: string;
}) {
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setBroken(false);
  }, [iconUrl]);

  const cleanUrl = (iconUrl || "").trim();
  const showImage = Boolean(cleanUrl) && !broken;

  return (
    <div
      className={`flex ${sizeClass} shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-soft)] text-[var(--accent)]`}
      title={title}
    >
      {showImage ? (
        <img
          src={cleanUrl}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          className="h-full w-full object-cover"
        />
      ) : isRemoteOnly ? (
        <Globe className={`${iconClass} text-[var(--info)]`} />
      ) : (
        <Terminal className={`${iconClass} text-[var(--accent)]`} />
      )}
    </div>
  );
}

interface McpInstallModalProps {
  server: McpCatalogServer | null;
  busy?: boolean;
  onClose: () => void;
  onConfirm: (payload: InstallMcpServerPayload) => Promise<void>;
  onOpenExternalUrl: (url: string) => void;
}

export function McpInstallModal({
  server,
  busy = false,
  onClose,
  onConfirm,
  onOpenExternalUrl,
}: McpInstallModalProps) {
  const { isEn, t } = useI18n();

  const hasHttp = Boolean(server?.remoteUrl);
  const hasStdio = Boolean(server?.command);
  const canSwitch = hasHttp && hasStdio;

  const [transport, setTransport] = useState<"http" | "stdio">("http");
  const [serverKey, setServerKey] = useState("");
  const [remoteUrl, setRemoteUrl] = useState("");
  const [envValues, setEnvValues] = useState<Record<string, string>>({});
  const [headerValues, setHeaderValues] = useState<Record<string, string>>({});
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  const [error, setError] = useState("");

  useEffect(() => {
    if (!server) return;
    const defaultMode: "http" | "stdio" =
      server.remoteUrl && (!server.command || server.transport === "http")
        ? "http"
        : server.command
          ? "stdio"
          : "http";
    setTransport(defaultMode);
    setServerKey(server.installedKey || server.serverKey || "");
    setRemoteUrl(server.remoteUrl || "");
    const nextEnv: Record<string, string> = {};
    for (const ev of server.envVars ?? []) {
      nextEnv[ev.name] = ev.defaultValue || "";
    }
    setEnvValues(nextEnv);
    const nextHeaders: Record<string, string> = {};
    for (const h of server.remoteHeaders ?? []) {
      const tpl = h.valueTemplate || "";
      nextHeaders[h.name] = tpl.includes("{") ? "" : tpl;
    }
    setHeaderValues(nextHeaders);
    setRevealedKeys({});
    setError("");
  }, [server]);

  const transportOptions: Array<SegmentedOption<"http" | "stdio">> = useMemo(
    () => [
      { key: "http", label: t("在线直连 (HTTP)", "Remote HTTP") },
      { key: "stdio", label: t(`本机运行 (${server?.runtimeHint || "stdio"})`, `Local (${server?.runtimeHint || "stdio"})`) },
    ],
    [server?.runtimeHint, t],
  );

  const buildPayload = (): InstallMcpServerPayload => {
    const cleanKey = serverKey.trim();
    if (transport === "http") {
      const headers: Record<string, string> = {};
      for (const h of server?.remoteHeaders ?? []) {
        const raw = (headerValues[h.name] ?? "").trim();
        if (!raw) continue;
        // If template starts with "Bearer " and user pasted only the raw token, prefix cleanly
        if (
          /^Bearer\s+\{/i.test(h.valueTemplate || "") &&
          !/^Bearer\s+/i.test(raw)
        ) {
          headers[h.name] = `Bearer ${raw}`;
        } else {
          headers[h.name] = raw;
        }
      }
      return {
        serverKey: cleanKey,
        transport: "http",
        remoteUrl: remoteUrl.trim(),
        headers,
      };
    }

    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(envValues)) {
      if (v.trim()) env[k] = v.trim();
    }
    return {
      serverKey: cleanKey,
      transport: "stdio",
      command: server?.command || "",
      args: server?.args ?? [],
      env,
    };
  };

  const previewJson = useMemo(() => {
    if (!server) return "";
    const p = buildPayload();
    const entry: Record<string, unknown> =
      p.transport === "http"
        ? {
            url: p.remoteUrl,
            ...(p.headers && Object.keys(p.headers).length > 0 ? { headers: p.headers } : {}),
          }
        : {
            command: p.command,
            args: p.args,
            ...(p.env && Object.keys(p.env).length > 0 ? { env: p.env } : {}),
          };
    return JSON.stringify(
      {
        mcpServers: {
          [p.serverKey || "mcp-server"]: entry,
        },
      },
      null,
      2,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server, transport, serverKey, remoteUrl, envValues, headerValues]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!server) return;
    setError("");
    const payload = buildPayload();
    if (!payload.serverKey) {
      setError(t("请填写 MCP 服务标识名", "Please enter an MCP server key"));
      return;
    }
    if (payload.transport === "http" && !payload.remoteUrl) {
      setError(t("请填写有效的远程 MCP 地址", "Please enter a valid remote MCP URL"));
      return;
    }
    try {
      await onConfirm(payload);
    } catch (err) {
      setError(formatErrorMessage(err));
    }
  };

  const displayTitle = server
    ? !isEn && server.nameZh
      ? server.nameZh
      : server.name
    : "";
  const displayDesc = server
    ? !isEn && server.descriptionZh
      ? server.descriptionZh
      : server.description
    : "";

  return (
    <AnimatePresence>
      {server && (
        <motion.div
          key="mcp-install-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => !busy && onClose()}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[4px]"
        >
          <motion.div
            key="mcp-install-panel"
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[86vh] w-full max-w-[560px] flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-[var(--shadow-floating)]"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-3.5">
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <McpServerAvatar
                  iconUrl={server.iconUrl}
                  isRemoteOnly={hasHttp && !hasStdio}
                  title={server.id}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-[14.5px] font-bold text-[var(--text-primary)]">
                      {server.installed
                        ? t(`更新 MCP 配置 · ${displayTitle}`, `Reconfigure MCP · ${displayTitle}`)
                        : t(`安装 MCP · ${displayTitle}`, `Install MCP · ${displayTitle}`)}
                    </h3>
                    {(server.repositoryUrl || server.homepage) && (
                      <button
                        type="button"
                        onClick={() => onOpenExternalUrl(server.repositoryUrl || server.homepage)}
                        title={t("打开项目主页查看说明", "Open project homepage")}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--link)]"
                      >
                        <span>{t("文档", "Docs")}</span>
                        <ExternalLink className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </div>
                  {displayDesc && (
                    <p className="mt-1 line-clamp-2 text-[12px] text-[var(--text-muted)]">
                      {displayDesc}
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-faint)] hover:bg-[var(--bg-subtle)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Body */}
            <form onSubmit={handleSubmit} className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
              {canSwitch && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12px] font-medium text-[var(--text-primary)]">
                    {t("连接方式", "Connection Mode")}
                  </span>
                  <SegmentedControl
                    options={transportOptions}
                    value={transport}
                    onChange={setTransport}
                    layoutId="mcp-install-transport"
                    ariaLabel={t("选择 MCP 连接方式", "Choose MCP transport mode")}
                  />
                </div>
              )}

              <div>
                <label className="mb-1 block text-[12px] font-medium text-[var(--text-primary)]">
                  {t("配置名称（写入 mcp_config.json 的标识）*", "Server Key (written to mcp_config.json) *")}
                </label>
                <input
                  type="text"
                  required
                  value={serverKey}
                  onChange={(e) => setServerKey(e.target.value)}
                  placeholder="my-mcp-server"
                  className="agy-input w-full font-mono-code text-[12.5px]"
                />
              </div>

              {transport === "http" ? (
                <>
                  <div>
                    <label className="mb-1 flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]">
                      <Globe className="h-3.5 w-3.5 text-[var(--info)]" />
                      <span>{t("在线服务地址 *", "Remote Endpoint URL *")}</span>
                    </label>
                    <input
                      type="url"
                      required
                      value={remoteUrl}
                      onChange={(e) => setRemoteUrl(e.target.value)}
                      className="agy-input w-full font-mono-code text-[12px]"
                    />
                  </div>

                  {(server.remoteHeaders?.length ?? 0) > 0 && (
                    <div className="space-y-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-soft)] p-3.5">
                      <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                        <KeyRound className="h-3.5 w-3.5 text-[var(--warn)]" />
                        <span>{t("身份验证请求头（按需填写）", "Authentication Headers")}</span>
                      </div>
                      {server.remoteHeaders.map((h) => {
                        const revealed = Boolean(revealedKeys[`hdr:${h.name}`]);
                        return (
                          <div key={h.name}>
                            <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-primary)]">
                              <span className="font-mono-code">{h.name}</span>
                              {h.required && (
                                <span className="ml-1 text-[var(--warn)]">
                                  {t("（推荐填写）", "(recommended)")}
                                </span>
                              )}
                            </label>
                            <div className="relative">
                              <input
                                type={h.secret && !revealed ? "password" : "text"}
                                value={headerValues[h.name] ?? ""}
                                onChange={(e) =>
                                  setHeaderValues((prev) => ({
                                    ...prev,
                                    [h.name]: e.target.value,
                                  }))
                                }
                                placeholder={
                                  h.valueTemplate || t("请输入密钥或令牌", "Enter token or header value")
                                }
                                className="agy-input w-full pr-9 font-mono-code text-[12px]"
                              />
                              {h.secret && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRevealedKeys((prev) => ({
                                      ...prev,
                                      [`hdr:${h.name}`]: !prev[`hdr:${h.name}`],
                                    }))
                                  }
                                  className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded p-1 text-[var(--text-faint)] hover:text-[var(--text-primary)]"
                                >
                                  {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                                </button>
                              )}
                            </div>
                            {h.description && (
                              <p className="mt-0.5 text-[11px] text-[var(--text-faint)]">
                                {h.description}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-soft)] px-3.5 py-2.5">
                    <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-muted)]">
                      <Terminal className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>{t("本机启动命令", "Local Launch Command")}</span>
                    </div>
                    <div className="mt-1 break-all font-mono-code text-[12px] text-[var(--text-primary)] select-text">
                      {[server.command, ...(server.args ?? [])].join(" ")}
                    </div>
                    <p className="mt-1 text-[11px] text-[var(--text-faint)]">
                      {server.runtimeHint === "uvx"
                        ? t("需本机已安装 uv（Python 包运行工具）。", "Requires uv (uvx) installed on your machine.")
                        : server.runtimeHint === "docker"
                          ? t("需本机已安装并启动 Docker。", "Requires Docker installed and running.")
                          : t("需本机已安装 Node.js（npx）。", "Requires Node.js (npx) installed on your machine.")}
                    </p>
                  </div>

                  {(server.envVars?.length ?? 0) > 0 && (
                    <div className="space-y-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-soft)] p-3.5">
                      <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                        <KeyRound className="h-3.5 w-3.5 text-[var(--warn)]" />
                        <span>{t("环境变量与密钥", "Environment Variables")}</span>
                      </div>
                      {server.envVars.map((ev) => {
                        const revealed = Boolean(revealedKeys[`env:${ev.name}`]);
                        return (
                          <div key={ev.name}>
                            <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-primary)]">
                              <span className="font-mono-code">{ev.name}</span>
                              {ev.required && (
                                <span className="ml-1 text-[var(--warn)]">
                                  {t("（必填项）", "(required)")}
                                </span>
                              )}
                            </label>
                            <div className="relative">
                              <input
                                type={ev.secret && !revealed ? "password" : "text"}
                                value={envValues[ev.name] ?? ""}
                                onChange={(e) =>
                                  setEnvValues((prev) => ({
                                    ...prev,
                                    [ev.name]: e.target.value,
                                  }))
                                }
                                placeholder={ev.defaultValue || t("请输入对应值", "Enter value")}
                                className="agy-input w-full pr-9 font-mono-code text-[12px]"
                              />
                              {ev.secret && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRevealedKeys((prev) => ({
                                      ...prev,
                                      [`env:${ev.name}`]: !prev[`env:${ev.name}`],
                                    }))
                                  }
                                  className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded p-1 text-[var(--text-faint)] hover:text-[var(--text-primary)]"
                                >
                                  {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                                </button>
                              )}
                            </div>
                            {ev.description && (
                              <p className="mt-0.5 text-[11px] text-[var(--text-faint)]">
                                {ev.description}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}

              {/* Config Preview */}
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-soft)] p-3">
                <div className="mb-1 text-[11px] font-semibold text-[var(--text-faint)]">
                  {t("将写入 ~/.gemini/config/mcp_config.json 的配置预览", "Preview written to ~/.gemini/config/mcp_config.json")}
                </div>
                <pre className="max-h-[140px] overflow-auto font-mono-code text-[11px] leading-relaxed text-[var(--text-muted)]">
                  {previewJson}
                </pre>
              </div>

              {error && (
                <div
                  className="rounded-xl px-3 py-2 text-[12px] text-[var(--danger)]"
                  style={{ backgroundColor: "var(--danger-bg)" }}
                >
                  {error}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 border-t border-[var(--border-hairline)] pt-3">
                <button
                  type="button"
                  disabled={busy}
                  onClick={onClose}
                  className="agy-btn px-3.5 py-1.5 text-[12.5px]"
                >
                  {t("取消", "Cancel")}
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="agy-btn-primary px-4 py-1.5 text-[12.5px]"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>
                    {busy
                      ? t("正在写入配置...", "Installing...")
                      : server.installed
                        ? t("更新并保存配置", "Save Updated Config")
                        : t("写入配置并安装", "Install MCP")}
                  </span>
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
