import { ReleaseNotes } from "../components/ReleaseNotes";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Blocks,
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  Cloud,
  Code2,
  Database,
  ExternalLink,
  FileText,
  Globe,
  KeyRound,
  Languages,
  Layout,
  Palette,
  RefreshCw,
  Rocket,
  Search as SearchIcon,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Smile,
  Sparkles,
  Star,
  Terminal,
  User,
  Wallet,
  Workflow,
  Wrench,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { PluginMonogram } from "../components/BrandMark";
import {
  InstallProgressButton,
  type InstallProgressState,
} from "../components/InstallProgressButton";
import { ContextBudgetMeter } from "../components/ContextBudgetMeter";
import { McpInstallModal, McpServerAvatar } from "../components/McpInstallModal";
import {
  MOTION_EASE,
  SegmentedControl,
  StatusPill,
  type SegmentedOption,
} from "../components/MotionPrimitives";
import {
  formatBytes,
  formatErrorMessage,
  formatVersionText,
  sanitizePlainText,
} from "../lib/format";
import { localizeSecurityFinding, useI18n } from "../lib/i18n";
import {
  MCP_CATEGORIES,
  getMcpCategoryLabel,
  getMcpCategoryMeta,
  normalizeMcpCategories,
  type McpCategoryCode,
} from "../lib/mcpCategories";
import {
  PLUGIN_CATEGORIES,
  getPluginCategoryLabel,
  getPluginCategoryMeta,
  normalizePluginCategories,
  type PluginCategoryCode,
} from "../lib/pluginCategories";
import {
  SKILL_CATEGORIES,
  getSkillCategoryLabel,
  getSkillCategoryMeta,
  normalizeSkillCategories,
  type SkillCategoryCode,
} from "../lib/skillCategories";
import type {
  CustomizationContextBudget,
  InstallMcpServerPayload,
  InstallSkillPayload,
  MarketplaceItemKind,
  McpCatalogServer,
  McpMarketplaceResult,
  RemoteMarketplaceResult,
  RemotePluginInfo,
  SkillCatalogItem,
  SkillMarketplaceResult,
  ThirdPartyPreflightResult,
} from "../types/ipc";

export type MarketTierKey = "official" | "third-party";
export type MarketItemKindKey = MarketplaceItemKind;
type MarketFilterKey = "all" | "updates";
type McpFilterKey = "all" | "installed" | "http" | "stdio";
type SkillFilterKey = "all" | "installed" | "ready";
type StarSortOrder = "desc" | "asc";
type CategoryFilterKey = "all" | PluginCategoryCode;
type McpCategoryFilterKey = "all" | McpCategoryCode;
type SkillCategoryFilterKey = "all" | SkillCategoryCode;

const MCP_PAGE_SIZE = 30;

function resolveItemKind(pkg: RemotePluginInfo): MarketItemKindKey {
  const raw = String(pkg.kind || "").trim().toLowerCase();
  if (raw === "skill" || raw === "mcp") return raw;
  return "plugin";
}

function formatStars(stars: number): string {
  if (!Number.isFinite(stars) || stars <= 0) return "";
  if (stars >= 1000) {
    return `${(stars / 1000).toFixed(stars >= 10000 ? 1 : 1)}k`;
  }
  return String(stars);
}

function CategoryIcon({ code, className = "h-3.5 w-3.5" }: { code: PluginCategoryCode; className?: string }) {
  switch (code) {
    case "ui":
      return <Palette className={className} />;
    case "i18n":
      return <Languages className={className} />;
    case "monitor":
      return <Activity className={className} />;
    case "docs":
      return <FileText className={className} />;
    case "fun":
      return <Smile className={className} />;
    case "utility":
      return <Wrench className={className} />;
  }
}

function McpCategoryIcon({ code, className = "h-3.5 w-3.5" }: { code: McpCategoryCode; className?: string }) {
  switch (code) {
    case "dev":
      return <Code2 className={className} />;
    case "browser":
      return <Globe className={className} />;
    case "search":
      return <SearchIcon className={className} />;
    case "database":
      return <Database className={className} />;
    case "cloud":
      return <Cloud className={className} />;
    case "docs":
      return <FileText className={className} />;
    case "design":
      return <Palette className={className} />;
    case "ai":
      return <Brain className={className} />;
    case "finance":
      return <Wallet className={className} />;
    case "security":
      return <Shield className={className} />;
  }
}

function SkillCategoryIcon({ code, className = "h-3.5 w-3.5" }: { code: SkillCategoryCode; className?: string }) {
  switch (code) {
    case "docs":
      return <FileText className={className} />;
    case "frontend":
      return <Layout className={className} />;
    case "design":
      return <Palette className={className} />;
    case "dev":
      return <Code2 className={className} />;
    case "ai":
      return <Brain className={className} />;
    case "cloud":
      return <Cloud className={className} />;
    case "workflow":
      return <Workflow className={className} />;
  }
}

interface MarketplacePageProps {
  remoteMarketplace: RemoteMarketplaceResult | null;
  loadingRemote: boolean;
  mcpMarketplace?: McpMarketplaceResult | null;
  loadingMcp?: boolean;
  skillMarketplace?: SkillMarketplaceResult | null;
  loadingSkill?: boolean;
  installingSkillId?: string | null;
  contextBudget?: CustomizationContextBudget | null;
  installingRemoteId: string | null;
  installProgressById?: Record<string, InstallProgressState>;
  updatingAllRemote: boolean;
  isDark: boolean;
  tier?: MarketTierKey;
  onChangeTier?: (tier: MarketTierKey) => void;
  onInstallRemote: (pkg: RemotePluginInfo) => void;
  onUninstallRemote?: (pkg: RemotePluginInfo) => void;
  onCancelRemote?: (pkg: RemotePluginInfo) => void;
  onUpdateAllRemote: () => void;
  onRefreshRemote: () => void;
  onRefreshMcp?: () => void;
  onInstallMcp?: (payload: InstallMcpServerPayload) => Promise<void>;
  onUninstallMcp?: (server: McpCatalogServer) => Promise<void>;
  uninstallingMcpId?: string | null;
  onRefreshSkill?: () => void;
  onInstallSkill?: (payload: InstallSkillPayload, skillId: string) => Promise<void>;
  onUninstallSkill?: (skill: SkillCatalogItem) => Promise<void>;
  uninstallingSkillId?: string | null;
  onOpenExternalUrl: (url: string) => void;
  onOpenDetail: (pkg: RemotePluginInfo) => void;
  onPreflightThirdParty: (
    repoInput: string,
    pluginName: string,
  ) => Promise<ThirdPartyPreflightResult>;
}

export function MarketplacePage({
  remoteMarketplace,
  loadingRemote,
  mcpMarketplace = null,
  loadingMcp = false,
  skillMarketplace = null,
  loadingSkill = false,
  installingSkillId = null,
  contextBudget = null,
  installingRemoteId,
  installProgressById,
  updatingAllRemote,
  isDark,
  tier: controlledTier,
  onChangeTier,
  onInstallRemote,
  onUninstallRemote,
  onCancelRemote,
  onUpdateAllRemote,
  onRefreshRemote,
  onRefreshMcp,
  onInstallMcp,
  onUninstallMcp,
  uninstallingMcpId = null,
  onRefreshSkill,
  onInstallSkill,
  onUninstallSkill,
  uninstallingSkillId = null,
  onOpenExternalUrl,
  onOpenDetail,
  onPreflightThirdParty,
}: MarketplacePageProps) {
  const { isEn, t } = useI18n();
  const [internalTier, setInternalTier] = useState<MarketTierKey>("official");
  const tier = controlledTier ?? internalTier;
  const setTier = onChangeTier ?? setInternalTier;
  const [itemKind, setItemKind] = useState<MarketItemKindKey>("plugin");
  const [selectedCategory, setSelectedCategory] = useState<CategoryFilterKey>("all");
  const [selectedMcpCategory, setSelectedMcpCategory] = useState<McpCategoryFilterKey>("all");
  const [selectedSkillCategory, setSelectedSkillCategory] = useState<SkillCategoryFilterKey>("all");
  const [mcpFilter, setMcpFilter] = useState<McpFilterKey>("all");
  const [skillFilter, setSkillFilter] = useState<SkillFilterKey>("all");
  const [starSort, setStarSort] = useState<StarSortOrder>("desc");
  const [mcpVisibleCount, setMcpVisibleCount] = useState<number>(MCP_PAGE_SIZE);
  const [installMcpTarget, setInstallMcpTarget] = useState<McpCatalogServer | null>(null);
  const [installingMcp, setInstallingMcp] = useState(false);
  const mcpSentinelRef = useRef<HTMLDivElement | null>(null);
  const [categoryMenuOpen, setCategoryMenuOpen] = useState(false);
  const categoryMenuRef = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState("");
  const [searchExpanded, setSearchExpanded] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [filter, setFilter] = useState<MarketFilterKey>("all");
  const [refreshing, setRefreshing] = useState(false);
  const refreshTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (searchExpanded) {
      window.requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }, [searchExpanded]);

  useEffect(() => {
    if (!categoryMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (categoryMenuRef.current && !categoryMenuRef.current.contains(e.target as Node)) {
        setCategoryMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCategoryMenuOpen(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [categoryMenuOpen]);

  const [submitOpen, setSubmitOpen] = useState(false);
  const [submitRepo, setSubmitRepo] = useState("");
  const [submitName, setSubmitName] = useState("");
  const [submitBusy, setSubmitBusy] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [preflight, setPreflight] = useState<ThirdPartyPreflightResult | null>(null);

  const remotePlugins = useMemo(
    () => remoteMarketplace?.plugins ?? [],
    [remoteMarketplace],
  );

  const officialPlugins = useMemo(
    () => remotePlugins.filter((p) => !p.tier || p.tier === "official"),
    [remotePlugins],
  );
  const thirdPartyPlugins = useMemo(
    () => remotePlugins.filter((p) => p.tier === "third-party"),
    [remotePlugins],
  );

  const allMcpServers = useMemo(
    () => mcpMarketplace?.servers ?? [],
    [mcpMarketplace],
  );
  const officialMcpServers = useMemo(
    () => allMcpServers.filter((s) => s.tier === "official"),
    [allMcpServers],
  );
  const thirdPartyMcpServers = useMemo(
    () => allMcpServers.filter((s) => s.tier !== "official"),
    [allMcpServers],
  );
  const activeTierMcpServers = tier === "official" ? officialMcpServers : thirdPartyMcpServers;

  const mcpCategoryCounts = useMemo(() => {
    const counts: Record<McpCategoryCode, number> = {
      dev: 0,
      browser: 0,
      search: 0,
      database: 0,
      cloud: 0,
      docs: 0,
      design: 0,
      ai: 0,
      finance: 0,
      security: 0,
    };
    for (const srv of activeTierMcpServers) {
      for (const code of normalizeMcpCategories(srv.categories)) {
        counts[code] += 1;
      }
    }
    return counts;
  }, [activeTierMcpServers]);

  const mcpInstalledCount = useMemo(
    () => activeTierMcpServers.filter((s) => s.installed).length,
    [activeTierMcpServers],
  );
  const mcpHttpCount = useMemo(
    () => activeTierMcpServers.filter((s) => s.transport === "http" || s.transport === "both").length,
    [activeTierMcpServers],
  );
  const mcpStdioCount = useMemo(
    () => activeTierMcpServers.filter((s) => s.transport === "stdio" || s.transport === "both").length,
    [activeTierMcpServers],
  );

  const filteredMcpServers = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = activeTierMcpServers.filter((srv) => {
      if (mcpFilter === "installed" && !srv.installed) return false;
      if (mcpFilter === "http" && srv.transport !== "http" && srv.transport !== "both") return false;
      if (mcpFilter === "stdio" && srv.transport !== "stdio" && srv.transport !== "both") return false;
      const cats = normalizeMcpCategories(srv.categories);
      if (selectedMcpCategory !== "all" && !cats.includes(selectedMcpCategory)) return false;
      if (!q) return true;
      const catText = cats
        .map((c) => {
          const meta = getMcpCategoryMeta(c);
          return meta ? `${meta.code} ${meta.labelZh} ${meta.labelEn}` : c;
        })
        .join(" ");
      return `${srv.id} ${srv.serverKey} ${srv.name} ${srv.nameZh} ${srv.author} ${srv.description} ${srv.descriptionZh} ${srv.runtimeHint} ${catText}`
        .toLowerCase()
        .includes(q);
    });
    return [...list].sort((a, b) => {
      const diff = starSort === "asc" ? a.stars - b.stars : b.stars - a.stars;
      return diff !== 0 ? diff : a.name.localeCompare(b.name);
    });
  }, [activeTierMcpServers, mcpFilter, query, selectedMcpCategory, starSort]);

  // Reset visible MCP window whenever filters/search/tier/sort change so rendering stays instant
  useEffect(() => {
    setMcpVisibleCount(MCP_PAGE_SIZE);
  }, [tier, itemKind, selectedMcpCategory, mcpFilter, query, starSort]);

  // Progressive infinite scroll for MCP list via IntersectionObserver
  useEffect(() => {
    if (itemKind !== "mcp") return;
    const sentinel = mcpSentinelRef.current;
    if (!sentinel) return;
    if (mcpVisibleCount >= filteredMcpServers.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setMcpVisibleCount((prev) => Math.min(prev + MCP_PAGE_SIZE, filteredMcpServers.length));
        }
      },
      { rootMargin: "240px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [itemKind, mcpVisibleCount, filteredMcpServers.length]);

  const visibleMcpServers = useMemo(
    () => filteredMcpServers.slice(0, mcpVisibleCount),
    [filteredMcpServers, mcpVisibleCount],
  );

  // Official Big-Tech Skills catalog state
  const allCatalogSkills = useMemo(
    () => skillMarketplace?.skills ?? [],
    [skillMarketplace],
  );
  const officialSkills = useMemo(
    () => allCatalogSkills.filter((s) => s.tier === "official"),
    [allCatalogSkills],
  );
  const thirdPartySkills = useMemo(
    () => allCatalogSkills.filter((s) => s.tier !== "official"),
    [allCatalogSkills],
  );
  const activeTierSkills = tier === "official" ? officialSkills : thirdPartySkills;

  const skillCategoryCounts = useMemo(() => {
    const counts: Record<SkillCategoryCode, number> = {
      docs: 0,
      frontend: 0,
      design: 0,
      dev: 0,
      ai: 0,
      cloud: 0,
      workflow: 0,
    };
    for (const sk of activeTierSkills) {
      for (const code of normalizeSkillCategories(sk.categories)) {
        counts[code] += 1;
      }
    }
    return counts;
  }, [activeTierSkills]);

  const skillInstalledCount = useMemo(
    () => activeTierSkills.filter((s) => s.installed).length,
    [activeTierSkills],
  );
  const skillReadyCount = useMemo(
    () => activeTierSkills.filter((s) => s.readyToUse).length,
    [activeTierSkills],
  );

  const filteredSkills = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = activeTierSkills.filter((sk) => {
      if (skillFilter === "installed" && !sk.installed) return false;
      if (skillFilter === "ready" && !sk.readyToUse) return false;
      const cats = normalizeSkillCategories(sk.categories);
      if (selectedSkillCategory !== "all" && !cats.includes(selectedSkillCategory)) return false;
      if (!q) return true;
      const catText = cats
        .map((c) => {
          const meta = getSkillCategoryMeta(c);
          return meta ? `${meta.code} ${meta.labelZh} ${meta.labelEn}` : c;
        })
        .join(" ");
      return `${sk.id} ${sk.dirName} ${sk.name} ${sk.nameZh} ${sk.author} ${sk.repo} ${sk.description} ${sk.descriptionZh} ${catText}`
        .toLowerCase()
        .includes(q);
    });
    return [...list].sort((a, b) => {
      const diff = starSort === "asc" ? a.stars - b.stars : b.stars - a.stars;
      return diff !== 0 ? diff : a.name.localeCompare(b.name);
    });
  }, [activeTierSkills, query, selectedSkillCategory, skillFilter, starSort]);

  const activeTierPlugins = tier === "official" ? officialPlugins : thirdPartyPlugins;
  const tierPluginItems = useMemo(
    () => activeTierPlugins.filter((p) => resolveItemKind(p) === "plugin"),
    [activeTierPlugins],
  );

  const activeKindItems = tierPluginItems;

  const categoryCounts = useMemo(() => {
    const counts: Record<PluginCategoryCode, number> = {
      ui: 0,
      i18n: 0,
      monitor: 0,
      docs: 0,
      fun: 0,
      utility: 0,
    };
    for (const pkg of activeKindItems) {
      for (const code of normalizePluginCategories(pkg.categories)) {
        counts[code] += 1;
      }
    }
    return counts;
  }, [activeKindItems]);

  const tierUpdateCount = useMemo(
    () => activeKindItems.filter((p) => p.hasUpdate).length,
    [activeKindItems],
  );
  const totalUpdateCount = remoteMarketplace?.updateCount ?? 0;

  const handleRefresh = () => {
    setRefreshing(true);
    if (itemKind === "mcp" && onRefreshMcp) {
      onRefreshMcp();
    } else if (itemKind === "skill" && onRefreshSkill) {
      onRefreshSkill();
    } else {
      onRefreshRemote();
      onRefreshMcp?.();
      onRefreshSkill?.();
    }
    if (refreshTimerRef.current) window.clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = window.setTimeout(() => setRefreshing(false), 500);
  };

  const handleInstallSkillItem = async (sk: SkillCatalogItem) => {
    if (!onInstallSkill) return;
    await onInstallSkill(
      {
        dirName: sk.dirName,
        repo: sk.repo,
        branch: sk.branch || "main",
        repoPath: sk.repoPath,
        files: sk.files,
      },
      sk.id,
    );
  };

  const handleConfirmMcpInstall = async (payload: InstallMcpServerPayload) => {
    if (!onInstallMcp) return;
    setInstallingMcp(true);
    try {
      await onInstallMcp(payload);
      setInstallMcpTarget(null);
    } finally {
      setInstallingMcp(false);
    }
  };

  const filteredRemote = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = activeKindItems.filter((pkg) => {
      if (filter === "updates" && !pkg.hasUpdate) return false;
      const cats = normalizePluginCategories(pkg.categories);
      if (selectedCategory !== "all" && !cats.includes(selectedCategory)) return false;
      if (!q) return true;
      const catText = cats
        .map((c) => {
          const meta = getPluginCategoryMeta(c);
          return meta ? `${meta.code} ${meta.labelZh} ${meta.labelEn}` : c;
        })
        .join(" ");
      return `${pkg.id} ${pkg.name} ${pkg.author} ${pkg.version} ${pkg.description} ${pkg.sourceRepo} ${catText}`
        .toLowerCase()
        .includes(q);
    });
    if (itemKind === "skill") {
      return [...list].sort((a, b) => {
        const sa = a.stars ?? 0;
        const sb = b.stars ?? 0;
        const diff = starSort === "asc" ? sa - sb : sb - sa;
        return diff !== 0 ? diff : a.name.localeCompare(b.name);
      });
    }
    return list;
  }, [activeKindItems, filter, itemKind, query, selectedCategory, starSort]);

  const tierOptions: Array<SegmentedOption<MarketTierKey>> = [
    {
      key: "official",
      label: t("官方市场", "Official"),
    },
    {
      key: "third-party",
      label: t("第三方市场", "Third-Party"),
    },
  ];

  const itemKindOptions: Array<SegmentedOption<MarketItemKindKey>> = [
    { key: "plugin", label: t("插件", "Plugins"), count: tierPluginItems.length },
    { key: "skill", label: "Skill", count: activeTierSkills.length },
    { key: "mcp", label: "MCP", count: activeTierMcpServers.length },
  ];

  const filterOptions: Array<SegmentedOption<MarketFilterKey>> = [
    { key: "all", label: t("全部", "All"), count: activeKindItems.length },
    { key: "updates", label: t("可更新", "Updates"), count: tierUpdateCount },
  ];

  const mcpFilterOptions: Array<SegmentedOption<McpFilterKey>> = [
    { key: "all", label: t("全部", "All"), count: activeTierMcpServers.length },
    { key: "installed", label: t("已安装", "Installed"), count: mcpInstalledCount },
    { key: "http", label: t("在线直连", "Remote"), count: mcpHttpCount },
    { key: "stdio", label: t("本机运行", "Local"), count: mcpStdioCount },
  ];

  const skillFilterOptions: Array<SegmentedOption<SkillFilterKey>> = [
    { key: "all", label: t("全部", "All"), count: activeTierSkills.length },
    { key: "installed", label: t("已安装", "Installed"), count: skillInstalledCount },
    { key: "ready", label: t("开箱即用", "Ready"), count: skillReadyCount },
  ];

  const activeCategoryMeta =
    selectedCategory === "all" ? null : getPluginCategoryMeta(selectedCategory) ?? null;
  const activeMcpCategoryMeta =
    selectedMcpCategory === "all" ? null : getMcpCategoryMeta(selectedMcpCategory) ?? null;
  const activeSkillCategoryMeta =
    selectedSkillCategory === "all" ? null : getSkillCategoryMeta(selectedSkillCategory) ?? null;

  const hasActiveCategoryFilter =
    itemKind === "mcp"
      ? selectedMcpCategory !== "all"
      : itemKind === "skill"
        ? selectedSkillCategory !== "all"
        : selectedCategory !== "all";

  const isSpinning =
    refreshing ||
    (itemKind === "mcp" ? loadingMcp : itemKind === "skill" ? loadingSkill : loadingRemote);

  const handleRunPreflight = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError("");
    setPreflight(null);
    setSubmitBusy(true);
    try {
      const res = await onPreflightThirdParty(submitRepo.trim(), submitName.trim());
      setPreflight(res);
    } catch (err) {
      setSubmitError(formatErrorMessage(err));
    } finally {
      setSubmitBusy(false);
    }
  };

  const isSearchOpen = searchExpanded || query.length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Unified Marketplace Card — Strictly 2 compact header rows + scrollable list */}
      <section className="agy-card flex min-h-0 flex-1 flex-col">
        {/* ROW 1: Tier Switcher + Context Budget Meter (Skill/MCP)  <--->  Expandable Search Button + Update All + Refresh */}
        <div className="relative z-30 flex flex-wrap items-center justify-between gap-2 rounded-t-2xl border-b border-[var(--border-hairline)] px-4 py-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
            <SegmentedControl
              options={tierOptions}
              value={tier}
              onChange={(next) => {
                setTier(next);
                setFilter("all");
                setMcpFilter("all");
                setSkillFilter("all");
                setSelectedCategory("all");
                setSelectedMcpCategory("all");
                setSelectedSkillCategory("all");
                setCategoryMenuOpen(false);
              }}
              layoutId="marketplace-tier"
              ariaLabel={t("切换市场来源", "Switch marketplace tier")}
            />

            {(itemKind === "skill" || itemKind === "mcp") && contextBudget && (
              <ContextBudgetMeter budget={contextBudget} />
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Collapsible Search Button -> expands inline on click */}
            {isSearchOpen ? (
              <div className="relative flex items-center">
                <SearchIcon className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-faint)]" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onBlur={() => {
                    if (!query.trim()) setSearchExpanded(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setQuery("");
                      setSearchExpanded(false);
                    }
                  }}
                  placeholder={
                    itemKind === "skill"
                      ? t("搜索 Skill 名称、厂商或简介...", "Search Skill name, vendor, or desc...")
                      : itemKind === "mcp"
                        ? t("搜索 MCP 名称、简介或分类...", "Search MCP name, desc, or category...")
                        : t("搜索插件名称、分类或作者...", "Search plugin name, category, or author...")
                  }
                  className="h-8 w-[210px] rounded-[10px] border border-[var(--accent)] bg-[var(--bg-surface)] pr-7 pl-8 text-[12px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-faint)] sm:w-[250px]"
                />
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setQuery("");
                    setSearchExpanded(false);
                  }}
                  title={t("清空并收起搜索", "Clear and collapse search")}
                  className="absolute right-1.5 flex h-5 w-5 cursor-pointer items-center justify-center rounded-md text-[var(--text-faint)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setSearchExpanded(true)}
                title={t("点击展开搜索框", "Click to search")}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 text-[12px] font-medium text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              >
                <SearchIcon className="h-3.5 w-3.5" />
                <span>{t("搜索", "Search")}</span>
              </button>
            )}

            {itemKind === "plugin" && totalUpdateCount > 0 && (
              <button
                type="button"
                disabled={updatingAllRemote || Boolean(installingRemoteId)}
                onClick={onUpdateAllRemote}
                className="agy-btn-primary h-8 px-2.5 py-0 text-[12px]"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>
                  {updatingAllRemote
                    ? t("更新中...", "Updating...")
                    : t(`一键更新 (${totalUpdateCount})`, `Update All (${totalUpdateCount})`)}
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={isSpinning}
              onClick={handleRefresh}
              title={t("刷新市场清单", "Refresh marketplace catalog")}
              className="agy-btn h-8 px-2.5 py-0 text-[12px]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isSpinning ? "animate-spin" : ""}`} />
              <span>{t("刷新", "Refresh")}</span>
            </button>
          </div>
        </div>

        {/* ROW 2: Sub-type Switcher (Plugins / Skill / MCP)  <--->  Status Filter + Star Sort + Category Filter */}
        <div className="relative z-20 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-surface-soft)] px-4 py-2">
          <SegmentedControl
            options={itemKindOptions}
            value={itemKind}
            onChange={(next) => {
              setItemKind(next);
              setFilter("all");
              setMcpFilter("all");
              setSkillFilter("all");
              setSelectedCategory("all");
              setSelectedMcpCategory("all");
              setSelectedSkillCategory("all");
              setCategoryMenuOpen(false);
            }}
            layoutId="marketplace-item-kind"
            ariaLabel={t("切换插件、Skill 与 MCP", "Switch between Plugins, Skills, and MCP")}
          />

          <div ref={categoryMenuRef} className="relative flex flex-wrap items-center gap-1.5">
            {itemKind === "mcp" ? (
              <SegmentedControl
                options={mcpFilterOptions}
                value={mcpFilter}
                onChange={setMcpFilter}
                layoutId="marketplace-mcp-filter"
                ariaLabel={t("筛选 MCP 连接方式或安装状态", "Filter MCP status or transport")}
              />
            ) : itemKind === "skill" ? (
              tier === "official" && (
                <SegmentedControl
                  options={skillFilterOptions}
                  value={skillFilter}
                  onChange={setSkillFilter}
                  layoutId="marketplace-skill-filter"
                  ariaLabel={t("筛选 Skill 状态", "Filter Skill status")}
                />
              )
            ) : (
              <SegmentedControl
                options={filterOptions}
                value={filter}
                onChange={setFilter}
                layoutId="marketplace-filter"
                ariaLabel={t("筛选插件状态", "Filter plugin status")}
              />
            )}

            {(itemKind === "mcp" || (itemKind === "skill" && tier === "official")) && (
              <button
                type="button"
                onClick={() => setStarSort((prev) => (prev === "desc" ? "asc" : "desc"))}
                title={
                  starSort === "desc"
                    ? t(
                        "当前按 Star 数从高到低排序，点击切换为从低到高",
                        "Sorted by Stars high to low. Click to sort low to high",
                      )
                    : t(
                        "当前按 Star 数从低到高排序，点击切换为从高到低",
                        "Sorted by Stars low to high. Click to sort high to low",
                      )
                }
                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
              >
                <Star className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-400" />
                <span className="whitespace-nowrap">
                  {starSort === "desc" ? t("Star 降序", "Stars ↓") : t("Star 升序", "Stars ↑")}
                </span>
                {starSort === "desc" ? (
                  <ArrowDownWideNarrow className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                ) : (
                  <ArrowUpNarrowWide className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                )}
              </button>
            )}

            {hasActiveCategoryFilter && (
              <button
                type="button"
                onClick={() => {
                  if (itemKind === "mcp") setSelectedMcpCategory("all");
                  else if (itemKind === "skill") setSelectedSkillCategory("all");
                  else setSelectedCategory("all");
                }}
                title={t("清除分类筛选", "Clear category filter")}
                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 text-[11.5px] font-medium text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
                <span>{t("重置", "Reset")}</span>
              </button>
            )}

            {!(itemKind === "skill" && tier === "third-party") && (
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={categoryMenuOpen}
                onClick={() => setCategoryMenuOpen((prev) => !prev)}
                className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[10px] border px-2.5 text-[12px] font-medium transition-colors ${
                  hasActiveCategoryFilter
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--ok)]"
                    : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                }`}
              >
                {itemKind === "mcp" ? (
                  activeMcpCategoryMeta ? (
                    <McpCategoryIcon code={activeMcpCategoryMeta.code} className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  )
                ) : itemKind === "skill" ? (
                  activeSkillCategoryMeta ? (
                    <SkillCategoryIcon code={activeSkillCategoryMeta.code} className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  )
                ) : activeCategoryMeta ? (
                  <CategoryIcon code={activeCategoryMeta.code} className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                )}
                <span className="whitespace-nowrap">
                  {itemKind === "mcp"
                    ? activeMcpCategoryMeta
                      ? `${isEn ? activeMcpCategoryMeta.labelEn : activeMcpCategoryMeta.labelZh} (${mcpCategoryCounts[activeMcpCategoryMeta.code]})`
                      : t("分类：全部", "Category: All")
                    : itemKind === "skill"
                      ? activeSkillCategoryMeta
                        ? `${isEn ? activeSkillCategoryMeta.labelEn : activeSkillCategoryMeta.labelZh} (${skillCategoryCounts[activeSkillCategoryMeta.code]})`
                        : t("分类：全部", "Category: All")
                      : activeCategoryMeta
                        ? `${isEn ? activeCategoryMeta.labelEn : activeCategoryMeta.labelZh} (${categoryCounts[activeCategoryMeta.code]})`
                        : t("分类：全部", "Category: All")}
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 opacity-70 transition-transform duration-150 ${
                    categoryMenuOpen ? "rotate-180" : ""
                  }`}
                />
              </button>
            )}

            <AnimatePresence>
              {categoryMenuOpen && (
                <motion.div
                  key="category-filter-popover"
                  role="menu"
                  initial={{ opacity: 0, y: -4, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.98 }}
                  transition={{ duration: 0.14, ease: MOTION_EASE }}
                  className="absolute top-full right-0 z-40 mt-1.5 w-[276px] overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5 shadow-[var(--shadow-floating)]"
                >
                  <div className="px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-faint)]">
                    {itemKind === "mcp"
                      ? t("按 MCP 分类筛选（支持多标签归属）", "Filter MCP by Category")
                      : itemKind === "skill"
                        ? t("按 Skill 分类筛选（支持多标签归属）", "Filter Skill by Category")
                        : t("按分类筛选（支持多标签归属）", "Filter by Category")}
                  </div>

                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={!hasActiveCategoryFilter}
                    onClick={() => {
                      if (itemKind === "mcp") setSelectedMcpCategory("all");
                      else if (itemKind === "skill") setSelectedSkillCategory("all");
                      else setSelectedCategory("all");
                      setCategoryMenuOpen(false);
                    }}
                    className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] transition-colors ${
                      !hasActiveCategoryFilter
                        ? "bg-[var(--accent-soft)] font-semibold text-[var(--ok)]"
                        : "text-[var(--text-primary)] hover:bg-[var(--bg-row-hover)]"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <SlidersHorizontal className="h-3.5 w-3.5 opacity-80" />
                      <span>{t("全部分类", "All Categories")}</span>
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-[1px] text-[11px] tabular-nums text-[var(--text-muted)]">
                        {itemKind === "mcp"
                          ? activeTierMcpServers.length
                          : itemKind === "skill"
                            ? activeTierSkills.length
                            : activeKindItems.length}
                      </span>
                      {!hasActiveCategoryFilter && <Check className="h-3.5 w-3.5" />}
                    </span>
                  </button>

                  <div className="my-1 border-t border-[var(--border-hairline)]" />

                  <div className="max-h-[340px] space-y-0.5 overflow-y-auto pr-0.5">
                    {itemKind === "mcp"
                      ? MCP_CATEGORIES.map((cat) => {
                          const count = mcpCategoryCounts[cat.code];
                          const isSelected = selectedMcpCategory === cat.code;
                          return (
                            <button
                              key={cat.code}
                              type="button"
                              role="menuitemradio"
                              aria-checked={isSelected}
                              onClick={() => {
                                setSelectedMcpCategory(cat.code);
                                setCategoryMenuOpen(false);
                              }}
                              className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                                isSelected
                                  ? "bg-[var(--accent-soft)] text-[var(--ok)]"
                                  : count === 0
                                    ? "text-[var(--text-faint)] hover:bg-[var(--bg-row-hover)] hover:text-[var(--text-muted)]"
                                    : "text-[var(--text-primary)] hover:bg-[var(--bg-row-hover)]"
                              }`}
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <McpCategoryIcon code={cat.code} className="h-3.5 w-3.5 shrink-0 opacity-85" />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 text-[12.5px] leading-tight font-medium">
                                    <span className="truncate">
                                      {isEn ? cat.labelEn : cat.labelZh}
                                    </span>
                                    <span className="rounded bg-[var(--bg-subtle)] px-1 py-[0.5px] font-mono-code text-[10px] text-[var(--text-faint)]">
                                      {cat.code}
                                    </span>
                                  </div>
                                  <div className="truncate text-[10.5px] text-[var(--text-faint)]">
                                    {isEn ? cat.descEn : cat.descZh}
                                  </div>
                                </div>
                              </div>
                              <span className="flex shrink-0 items-center gap-1.5">
                                <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-[1px] text-[11px] tabular-nums text-[var(--text-muted)]">
                                  {count}
                                </span>
                                {isSelected && <Check className="h-3.5 w-3.5" />}
                              </span>
                            </button>
                          );
                        })
                      : itemKind === "skill"
                        ? SKILL_CATEGORIES.map((cat) => {
                            const count = skillCategoryCounts[cat.code];
                            const isSelected = selectedSkillCategory === cat.code;
                            return (
                              <button
                                key={cat.code}
                                type="button"
                                role="menuitemradio"
                                aria-checked={isSelected}
                                onClick={() => {
                                  setSelectedSkillCategory(cat.code);
                                  setCategoryMenuOpen(false);
                                }}
                                className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                                  isSelected
                                    ? "bg-[var(--accent-soft)] text-[var(--ok)]"
                                    : count === 0
                                      ? "text-[var(--text-faint)] hover:bg-[var(--bg-row-hover)] hover:text-[var(--text-muted)]"
                                      : "text-[var(--text-primary)] hover:bg-[var(--bg-row-hover)]"
                                }`}
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <SkillCategoryIcon code={cat.code} className="h-3.5 w-3.5 shrink-0 opacity-85" />
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5 text-[12.5px] leading-tight font-medium">
                                      <span className="truncate">
                                        {isEn ? cat.labelEn : cat.labelZh}
                                      </span>
                                      <span className="rounded bg-[var(--bg-subtle)] px-1 py-[0.5px] font-mono-code text-[10px] text-[var(--text-faint)]">
                                        {cat.code}
                                      </span>
                                    </div>
                                    <div className="truncate text-[10.5px] text-[var(--text-faint)]">
                                      {isEn ? cat.descEn : cat.descZh}
                                    </div>
                                  </div>
                                </div>
                                <span className="flex shrink-0 items-center gap-1.5">
                                  <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-[1px] text-[11px] tabular-nums text-[var(--text-muted)]">
                                    {count}
                                  </span>
                                  {isSelected && <Check className="h-3.5 w-3.5" />}
                                </span>
                              </button>
                            );
                          })
                        : PLUGIN_CATEGORIES.map((cat) => {
                            const count = categoryCounts[cat.code];
                            const isSelected = selectedCategory === cat.code;
                            return (
                              <button
                                key={cat.code}
                                type="button"
                                role="menuitemradio"
                                aria-checked={isSelected}
                                onClick={() => {
                                  setSelectedCategory(cat.code);
                                  setCategoryMenuOpen(false);
                                }}
                                className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                                  isSelected
                                    ? "bg-[var(--accent-soft)] text-[var(--ok)]"
                                    : count === 0
                                      ? "text-[var(--text-faint)] hover:bg-[var(--bg-row-hover)] hover:text-[var(--text-muted)]"
                                      : "text-[var(--text-primary)] hover:bg-[var(--bg-row-hover)]"
                                }`}
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <CategoryIcon code={cat.code} className="h-3.5 w-3.5 shrink-0 opacity-85" />
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5 text-[12.5px] leading-tight font-medium">
                                      <span className="truncate">
                                        {isEn ? cat.labelEn : cat.labelZh}
                                      </span>
                                      <span className="rounded bg-[var(--bg-subtle)] px-1 py-[0.5px] font-mono-code text-[10px] text-[var(--text-faint)]">
                                        {cat.code}
                                      </span>
                                    </div>
                                    <div className="truncate text-[10.5px] text-[var(--text-faint)]">
                                      {isEn ? cat.descEn : cat.descZh}
                                    </div>
                                  </div>
                                </div>
                                <span className="flex shrink-0 items-center gap-1.5">
                                  <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-[1px] text-[11px] tabular-nums text-[var(--text-muted)]">
                                    {count}
                                  </span>
                                  {isSelected && <Check className="h-3.5 w-3.5" />}
                                </span>
                              </button>
                            );
                          })}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        {/* Slim third-party notice & repo actions (only in Third-Party Plugins view) */}
        {tier === "third-party" && itemKind === "plugin" && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-1.5 text-[12px]"
            style={{ backgroundColor: "var(--warn-bg)" }}
          >
            <div
              className="flex min-w-0 flex-1 items-center gap-1.5"
              title={t(
                "第三方市场收录的插件未经官方人工逐行检查，仅做基础代码安全筛查与敏感行为标注；安装或使用第三方插件引起的数据损失或其它后果均由用户自行承担，与本软件作者无关。",
                "Third-party plugins are not manually line-reviewed by maintainers and undergo only automated security checks. Use at your own risk.",
              )}
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--warn)]" />
              <p className="min-w-0 truncate text-[var(--text-muted)]">
                <span className="font-semibold text-[var(--text-primary)]">
                  {t("免责声明：", "Disclaimer: ")}
                </span>
                {t(
                  "第三方插件未经官方人工逐行检查，仅作基础安全筛查，使用后果由用户自负。",
                  "Third-party plugins undergo automated security checks only. Use at your own risk.",
                )}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setSubmitError("");
                  setPreflight(null);
                  setSubmitOpen(true);
                }}
                className="agy-btn bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px]"
              >
                <Rocket className="h-3 w-3 text-[var(--accent)]" />
                <span>{t("快捷上架", "Submit")}</span>
              </button>
            </div>
          </div>
        )}

        {/* Scrollable Marketplace List */}
        <div className="min-h-0 flex-1 overflow-y-auto">

          {itemKind === "mcp" ? (
            mcpMarketplace?.status === "error" && allMcpServers.length === 0 ? (
              <div className="flex items-center justify-between gap-3 px-5 py-6">
                <div className="flex min-w-0 flex-1 items-center gap-2.5 text-[12.5px] text-[var(--text-muted)]">
                  <AlertCircle className="h-4 w-4 shrink-0 text-[var(--warn)]" />
                  <span className="line-clamp-2 min-w-0 break-words">
                    {sanitizePlainText(mcpMarketplace.message) ||
                      t("暂无法加载 GitHub MCP 商店清单", "Unable to load GitHub MCP Registry catalog")}
                  </span>
                </div>
                {onRefreshMcp && (
                  <button
                    type="button"
                    disabled={loadingMcp}
                    onClick={onRefreshMcp}
                    className="agy-btn shrink-0 px-3 py-1 text-[12px]"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingMcp ? "animate-spin" : ""}`} />
                    <span>{t("重试", "Retry")}</span>
                  </button>
                )}
              </div>
            ) : loadingMcp && !mcpMarketplace ? (
              <div className="flex items-center justify-center gap-2 px-5 py-10 text-[12.5px] text-[var(--text-muted)]">
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                <span>{t("正在加载 GitHub MCP 商店清单...", "Loading GitHub MCP Registry catalog...")}</span>
              </div>
            ) : filteredMcpServers.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2.5 px-5 py-10 text-center text-[12.5px] text-[var(--text-muted)]">
                <Server className="h-6 w-6 text-[var(--text-faint)] opacity-70" />
                {query.trim() ? (
                  <p>{t("未找到匹配的 MCP 服务", "No matching MCP servers found")}</p>
                ) : selectedMcpCategory !== "all" ? (
                  <>
                    <p>
                      {t(
                        `「${activeMcpCategoryMeta?.labelZh ?? selectedMcpCategory}」分类下暂无 MCP 服务`,
                        `No MCP servers in "${activeMcpCategoryMeta?.labelEn ?? selectedMcpCategory}"`,
                      )}
                    </p>
                    <button
                      type="button"
                      onClick={() => setSelectedMcpCategory("all")}
                      className="agy-btn px-3 py-1 text-[12px]"
                    >
                      {t("查看全部分类", "Show All Categories")}
                    </button>
                  </>
                ) : mcpFilter !== "all" ? (
                  <>
                    <p>{t("当前筛选条件下暂无 MCP 服务", "No MCP servers match the current filter")}</p>
                    <button
                      type="button"
                      onClick={() => setMcpFilter("all")}
                      className="agy-btn px-3 py-1 text-[12px]"
                    >
                      {t("显示全部 MCP", "Show All MCP")}
                    </button>
                  </>
                ) : (
                  <p>{t("当前市场暂未收录 MCP 服务", "No MCP servers listed in this tier yet")}</p>
                )}
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-b-2xl px-2">
                {visibleMcpServers.map((srv) => {
                  const primaryTitle = !isEn && srv.nameZh ? srv.nameZh : srv.name;
                  const secondaryTitle = !isEn && srv.nameZh && srv.nameZh !== srv.name ? srv.name : "";
                  const descText =
                    (!isEn && srv.descriptionZh ? srv.descriptionZh : srv.description) ||
                    t("GitHub MCP 商店收录服务", "MCP server from GitHub MCP Registry");
                  const cats = normalizeMcpCategories(srv.categories);
                  const starText = formatStars(srv.stars);
                  const linkUrl = srv.repositoryUrl || srv.homepage;
                  const isRemote = srv.transport === "http" || srv.transport === "both";
                  const isLocal = srv.transport === "stdio" || srv.transport === "both";

                  return (
                    <div
                      key={srv.id}
                      className="rounded-xl px-3.5 py-3 transition-colors hover:bg-[var(--bg-row-hover)]"
                    >
                      <div className="flex items-center gap-3.5">
                        <McpServerAvatar
                          iconUrl={srv.iconUrl}
                          isRemoteOnly={isRemote && !isLocal}
                          title={srv.id}
                        />

                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                              {primaryTitle}
                            </span>
                            {secondaryTitle && (
                              <span className="hidden truncate font-mono-code text-[11px] text-[var(--text-faint)] md:inline">
                                {secondaryTitle}
                              </span>
                            )}
                            {starText && (
                              <span
                                title={`${srv.stars.toLocaleString()} GitHub Stars`}
                                className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-[var(--bg-subtle)] px-1.5 py-[1px] text-[11px] font-medium tabular-nums text-[var(--text-muted)]"
                              >
                                <Star className="h-2.5 w-2.5 fill-amber-400 text-amber-400" />
                                <span>{starText}</span>
                              </span>
                            )}
                            {srv.author && <AuthorBadge author={srv.author} />}
                            {isRemote && (
                              <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--info-bg)] px-1.5 py-[1px] text-[10.5px] font-medium text-[var(--info)]">
                                <Globe className="h-2.5 w-2.5" />
                                <span>{t("在线直连", "Remote")}</span>
                              </span>
                            )}
                            {isLocal && (
                              <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--bg-subtle)] px-1.5 py-[1px] font-mono-code text-[10.5px] font-medium text-[var(--text-muted)]">
                                <Terminal className="h-2.5 w-2.5" />
                                <span>{srv.runtimeHint || "stdio"}</span>
                              </span>
                            )}
                            {srv.requiresAuth && (
                              <span
                                title={t("使用前通常需要填写 API 密钥或令牌", "Requires API key or token")}
                                className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-[1px] text-[10.5px] font-medium"
                                style={{ backgroundColor: "var(--warn-bg)", color: "var(--warn)" }}
                              >
                                <KeyRound className="h-2.5 w-2.5" />
                                <span>{t("需密钥", "Key")}</span>
                              </span>
                            )}
                            {cats.map((code) => {
                              const activeCat = selectedMcpCategory === code;
                              return (
                                <button
                                  key={code}
                                  type="button"
                                  onClick={() =>
                                    setSelectedMcpCategory((prev) => (prev === code ? "all" : code))
                                  }
                                  title={t(
                                    `筛选「${getMcpCategoryLabel(code, false)}」分类 (${code})`,
                                    `Filter by ${getMcpCategoryLabel(code, true)} (${code})`,
                                  )}
                                  className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border px-1.5 py-[1px] text-[10.5px] font-medium transition-colors ${
                                    activeCat
                                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ok)]"
                                      : "border-[var(--border-hairline)] bg-[var(--bg-surface-soft)] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                  }`}
                                >
                                  <McpCategoryIcon code={code} className="h-2.5 w-2.5 opacity-80" />
                                  <span>{getMcpCategoryLabel(code, isEn)}</span>
                                </button>
                              );
                            })}
                            {linkUrl && (
                              <button
                                type="button"
                                onClick={() => onOpenExternalUrl(linkUrl)}
                                title={t(`打开主页：${linkUrl}`, `Open homepage: ${linkUrl}`)}
                                className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--text-faint)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--link)]"
                              >
                                <ExternalLink className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-[12.5px] text-[var(--text-muted)]" title={descText}>
                            {descText}
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          {srv.installed ? (
                            <StatusPill tone="ok">{t("已安装", "Installed")}</StatusPill>
                          ) : (
                            <StatusPill tone="muted">{t("未安装", "Available")}</StatusPill>
                          )}

                          {srv.installed ? (
                            <>
                              <button
                                type="button"
                                disabled={Boolean(uninstallingMcpId)}
                                onClick={() => setInstallMcpTarget(srv)}
                                className="agy-btn px-2.5 py-1.5 text-[12.5px]"
                              >
                                {t("配置", "Configure")}
                              </button>
                              <button
                                type="button"
                                disabled={Boolean(uninstallingMcpId) || !srv.canUninstall}
                                title={
                                  !srv.canUninstall
                                    ? t(
                                        "该 MCP 由原生扩展自带，请在「原生管理 → 原生扩展」中管理",
                                        "Bundled with a native extension; manage it under Native Management",
                                      )
                                    : t("从配置中卸载该 MCP 服务", "Uninstall this MCP server")
                                }
                                onClick={() => onUninstallMcp?.(srv)}
                                className="agy-btn-danger-ghost px-3 py-1.5 text-[12.5px]"
                              >
                                {uninstallingMcpId === srv.id ? (
                                  <>
                                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                    <span>{t("卸载中...", "Removing...")}</span>
                                  </>
                                ) : (
                                  t("卸载", "Uninstall")
                                )}
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setInstallMcpTarget(srv)}
                              className="agy-btn-primary px-3 py-1.5 text-[12.5px]"
                            >
                              {t("安装", "Install")}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}

                {mcpVisibleCount < filteredMcpServers.length && (
                  <div ref={mcpSentinelRef} className="flex items-center justify-center py-4">
                    <button
                      type="button"
                      onClick={() =>
                        setMcpVisibleCount((prev) =>
                          Math.min(prev + MCP_PAGE_SIZE, filteredMcpServers.length),
                        )
                      }
                      className="agy-btn px-4 py-1.5 text-[12px]"
                    >
                      {t(
                        `加载更多（已显示 ${visibleMcpServers.length} / ${filteredMcpServers.length}）`,
                        `Load More (${visibleMcpServers.length} / ${filteredMcpServers.length})`,
                      )}
                    </button>
                  </div>
                )}
              </div>
            )
          ) : itemKind === "skill" ? (
            tier === "third-party" ? (
              <div className="flex flex-col items-center justify-center gap-2.5 px-5 py-12 text-center text-[12.5px] text-[var(--text-muted)]">
                <ShieldCheck className="h-7 w-7 text-[var(--accent)] opacity-80" />
                <p className="font-medium text-[var(--text-primary)]">
                  {t(
                    "为保证 Antigravity 稳定适配，当前仅收录官方大厂精选 Skill",
                    "Only verified Official Vendor Skills are curated for full Antigravity compatibility",
                  )}
                </p>
                <p className="max-w-md text-[12px] text-[var(--text-faint)]">
                  {t(
                    "官方市场已收录经自动体检筛选的 Anthropic、Vercel、OpenAI、Hugging Face 与 Google Gemini 通用 Skill，支持一键完整安装。",
                    "Switch to the Official Market to browse verified Skills from Anthropic, Vercel, OpenAI, Hugging Face, and Google Gemini.",
                  )}
                </p>
                <button
                  type="button"
                  onClick={() => setTier("official")}
                  className="agy-btn-primary mt-1 px-3.5 py-1.5 text-[12px]"
                >
                  {t("前往官方 Skill 市场", "Go to Official Skills")}
                </button>
              </div>
            ) : skillMarketplace?.status === "error" && allCatalogSkills.length === 0 ? (
              <div className="flex items-center justify-between gap-3 px-5 py-6">
                <div className="flex min-w-0 flex-1 items-center gap-2.5 text-[12.5px] text-[var(--text-muted)]">
                  <AlertCircle className="h-4 w-4 shrink-0 text-[var(--warn)]" />
                  <span className="line-clamp-2 min-w-0 break-words">
                    {sanitizePlainText(skillMarketplace.message) ||
                      t("暂无法加载官方 Skill 清单", "Unable to load official Skill catalog")}
                  </span>
                </div>
                {onRefreshSkill && (
                  <button
                    type="button"
                    disabled={loadingSkill}
                    onClick={onRefreshSkill}
                    className="agy-btn shrink-0 px-3 py-1 text-[12px]"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingSkill ? "animate-spin" : ""}`} />
                    <span>{t("重试", "Retry")}</span>
                  </button>
                )}
              </div>
            ) : loadingSkill && !skillMarketplace ? (
              <div className="flex items-center justify-center gap-2 px-5 py-10 text-[12.5px] text-[var(--text-muted)]">
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                <span>{t("正在加载官方大厂 Skill 清单...", "Loading official vendor Skill catalog...")}</span>
              </div>
            ) : filteredSkills.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2.5 px-5 py-10 text-center text-[12.5px] text-[var(--text-muted)]">
                <BookOpen className="h-6 w-6 text-[var(--text-faint)] opacity-70" />
                {query.trim() ? (
                  <p>{t("未找到匹配的官方 Skill", "No matching official Skills found")}</p>
                ) : selectedSkillCategory !== "all" ? (
                  <>
                    <p>
                      {t(
                        `「${activeSkillCategoryMeta?.labelZh ?? selectedSkillCategory}」分类下暂无 Skill`,
                        `No Skills in "${activeSkillCategoryMeta?.labelEn ?? selectedSkillCategory}"`,
                      )}
                    </p>
                    <button
                      type="button"
                      onClick={() => setSelectedSkillCategory("all")}
                      className="agy-btn px-3 py-1 text-[12px]"
                    >
                      {t("查看全部分类", "Show All Categories")}
                    </button>
                  </>
                ) : skillFilter !== "all" ? (
                  <>
                    <p>{t("当前筛选条件下暂无 Skill", "No Skills match the current filter")}</p>
                    <button
                      type="button"
                      onClick={() => setSkillFilter("all")}
                      className="agy-btn px-3 py-1 text-[12px]"
                    >
                      {t("显示全部 Skill", "Show All Skills")}
                    </button>
                  </>
                ) : (
                  <p>{t("暂未收录官方 Skill", "No official Skills listed yet")}</p>
                )}
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-b-2xl px-2">
                {filteredSkills.map((sk) => {
                  const primaryTitle = !isEn && sk.nameZh ? sk.nameZh : sk.name;
                  const secondaryTitle = !isEn && sk.nameZh && sk.nameZh !== sk.name ? sk.name : "";
                  const descText =
                    (!isEn && sk.descriptionZh ? sk.descriptionZh : sk.description) ||
                    t("官方认证通用 Agent Skill", "Official verified Agent Skill");
                  const cats = normalizeSkillCategories(sk.categories);
                  const starText = formatStars(sk.stars);
                  const isInstallingThis = installingSkillId === sk.id;
                  const anySkillBusy = Boolean(installingSkillId);

                  return (
                    <div
                      key={sk.id}
                      className="rounded-xl px-3.5 py-3 transition-colors hover:bg-[var(--bg-row-hover)]"
                    >
                      <div className="flex items-center gap-3.5">
                        <McpServerAvatar
                          iconUrl={sk.iconUrl}
                          isRemoteOnly={false}
                          title={`${sk.author} (${sk.repo})`}
                        />

                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                              {primaryTitle}
                            </span>
                            {secondaryTitle && (
                              <span className="hidden truncate font-mono-code text-[11px] text-[var(--text-faint)] md:inline">
                                {secondaryTitle}
                              </span>
                            )}
                            {starText && (
                              <span
                                title={`${sk.stars.toLocaleString()} GitHub Stars (${sk.repo})`}
                                className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-[var(--bg-subtle)] px-1.5 py-[1px] text-[11px] font-medium tabular-nums text-[var(--text-muted)]"
                              >
                                <Star className="h-2.5 w-2.5 fill-amber-400 text-amber-400" />
                                <span>{starText}</span>
                              </span>
                            )}
                            {sk.author && <AuthorBadge author={sk.author} />}
                            {sk.readyToUse ? (
                              <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-[var(--ok-bg)] px-1.5 py-[1px] text-[10.5px] font-medium text-[var(--ok)]">
                                <Sparkles className="h-2.5 w-2.5" />
                                <span>{t("开箱即用", "Ready")}</span>
                              </span>
                            ) : (
                              <span
                                title={t("附带辅助脚本文件，安装时会完整下载整个目录", "Includes helper scripts; full folder downloaded on install")}
                                className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-[var(--bg-subtle)] px-1.5 py-[1px] text-[10.5px] font-medium text-[var(--text-muted)]"
                              >
                                <Terminal className="h-2.5 w-2.5" />
                                <span>{t(`含脚本 (${sk.fileCount}文件)`, `Scripts (${sk.fileCount})`)}</span>
                              </span>
                            )}
                            {cats.map((code) => {
                              const activeCat = selectedSkillCategory === code;
                              return (
                                <button
                                  key={code}
                                  type="button"
                                  onClick={() =>
                                    setSelectedSkillCategory((prev) => (prev === code ? "all" : code))
                                  }
                                  title={t(
                                    `筛选「${getSkillCategoryLabel(code, false)}」分类 (${code})`,
                                    `Filter by ${getSkillCategoryLabel(code, true)} (${code})`,
                                  )}
                                  className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border px-1.5 py-[1px] text-[10.5px] font-medium transition-colors ${
                                    activeCat
                                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ok)]"
                                      : "border-[var(--border-hairline)] bg-[var(--bg-surface-soft)] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                  }`}
                                >
                                  <SkillCategoryIcon code={code} className="h-2.5 w-2.5 opacity-80" />
                                  <span>{getSkillCategoryLabel(code, isEn)}</span>
                                </button>
                              );
                            })}
                            {sk.homepage && (
                              <button
                                type="button"
                                onClick={() => onOpenExternalUrl(sk.homepage)}
                                title={t(`打开 GitHub 查看源码：${sk.homepage}`, `View on GitHub: ${sk.homepage}`)}
                                className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--text-faint)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--link)]"
                              >
                                <ExternalLink className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-[12.5px] text-[var(--text-muted)]" title={descText}>
                            {descText}
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          {sk.installed ? (
                            <StatusPill tone="ok">{t("已安装", "Installed")}</StatusPill>
                          ) : (
                            <StatusPill tone="muted">{t("未安装", "Available")}</StatusPill>
                          )}

                          {sk.installed ? (
                            <button
                              type="button"
                              disabled={anySkillBusy || Boolean(uninstallingSkillId) || !sk.canUninstall}
                              title={
                                !sk.canUninstall
                                  ? t(
                                      "该 Skill 由原生扩展自带，请在「原生管理 → 原生扩展」中管理",
                                      "Bundled with a native extension; manage it under Native Management",
                                    )
                                  : t("卸载并移入回收站", "Uninstall and move to Recycle Bin")
                              }
                              onClick={() => onUninstallSkill?.(sk)}
                              className="agy-btn-danger-ghost px-3 py-1.5 text-[12.5px]"
                            >
                              {uninstallingSkillId === sk.id ? (
                                <>
                                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                  <span>{t("卸载中...", "Removing...")}</span>
                                </>
                              ) : (
                                t("卸载", "Uninstall")
                              )}
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={anySkillBusy || Boolean(uninstallingSkillId)}
                              onClick={() => handleInstallSkillItem(sk)}
                              className="agy-btn-primary px-3 py-1.5 text-[12.5px]"
                            >
                              {isInstallingThis ? (
                                <>
                                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                  <span>{t("安装中...", "Installing...")}</span>
                                </>
                              ) : (
                                t("安装", "Install")
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : remoteMarketplace?.status === "error" && remotePlugins.length === 0 ? (
            (() => {
              const errorText =
                sanitizePlainText(remoteMarketplace.message) ||
                t("暂无法连接远程仓库获取插件列表", "Unable to reach remote repository to load plugins");
              return (
                <div className="flex items-center justify-between gap-3 px-5 py-6">
                  <div
                    title={errorText}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-[12.5px] text-[var(--text-muted)]"
                  >
                    <AlertCircle className="h-4 w-4 shrink-0 text-[var(--warn)]" />
                    <span className="line-clamp-2 min-w-0 break-words">{errorText}</span>
                  </div>
                  <button
                    type="button"
                    disabled={loadingRemote}
                    onClick={onRefreshRemote}
                    className="agy-btn shrink-0 px-3 py-1 text-[12px]"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingRemote ? "animate-spin" : ""}`} />
                    <span>{t("重试", "Retry")}</span>
                  </button>
                </div>
              );
            })()
          ) : loadingRemote && !remoteMarketplace ? (
            <div className="flex items-center justify-center gap-2 px-5 py-8 text-[12.5px] text-[var(--text-muted)]">
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
              <span>{t("正在同步插件市场与版本更新...", "Syncing marketplace catalog and updates...")}</span>
            </div>
          ) : filteredRemote.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2.5 px-5 py-10 text-center text-[12.5px] text-[var(--text-muted)]">
              {query.trim() ? (
                <p>{t("未找到匹配的条目", "No matching items found")}</p>
              ) : selectedCategory !== "all" ? (
                <>
                  <Blocks className="h-5 w-5 text-[var(--text-faint)] opacity-70" />
                  <p>
                    {t(
                      `「${activeCategoryMeta?.labelZh ?? selectedCategory}」分类下暂无可用条目`,
                      `No items in "${activeCategoryMeta?.labelEn ?? selectedCategory}"`,
                    )}
                  </p>
                  <button
                    type="button"
                    onClick={() => setSelectedCategory("all")}
                    className="agy-btn px-3 py-1 text-[12px]"
                  >
                    {t("查看全部分类", "Show All Categories")}
                  </button>
                </>
              ) : filter === "updates" ? (
                <p>
                  {t(
                    "当前分类下已安装的插件均已是最新版本",
                    "All installed plugins in this category are up to date",
                  )}
                </p>
              ) : tier === "third-party" ? (
                <p>
                  {t(
                    "第三方市场暂未收录插件，可点击上方「快捷上架」提交插件",
                    "No third-party plugins listed yet. Click Submit above to publish one.",
                  )}
                </p>
              ) : (
                <p>{t("仓库中暂未发现可安装的插件包", "No installable plugin packages found in repository")}</p>
              )}
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-b-2xl px-2">
              {filteredRemote.map((pkg) => {
                const pkgProgress = installProgressById?.[pkg.id.toLowerCase()] ?? null;
                const busyAny = updatingAllRemote || Boolean(installingRemoteId);
                const displayName = sanitizePlainText(pkg.name) || pkg.id;
                const authorName = sanitizePlainText(pkg.author) || t("未知", "Unknown");
                const descText =
                  sanitizePlainText(pkg.description) || t(`${pkg.id} 远程扩展包`, `${pkg.id} remote plugin package`);
                const pkgCategories = normalizePluginCategories(pkg.categories);
                const changelogText = pkg.hasUpdate ? pkg.changelog.trim() : "";
                const hasLowRisk =
                  pkg.tier !== "official" &&
                  pkg.riskLevel === "low" &&
                  (pkg.riskFindings?.length ?? 0) > 0;

                return (
                  <div
                    key={`${pkg.tier}-${pkg.sourceRepo}-${pkg.id}`}
                    className="rounded-xl px-3.5 py-3 transition-colors hover:bg-[var(--bg-row-hover)]"
                  >
                    <div className="flex items-center gap-3.5">
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => onOpenDetail(pkg)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onOpenDetail(pkg);
                          }
                        }}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3.5 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        <PluginMonogram
                          pluginId={pkg.id}
                          pluginType={pkg.type}
                          label={displayName}
                          size={36}
                          isDark={isDark}
                        />

                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                              {displayName}
                            </span>
                            <span className="shrink-0 rounded-md bg-[var(--bg-subtle)] px-1.5 py-[1px] font-mono-code text-[11px] font-medium text-[var(--text-muted)]">
                              {formatVersionText(pkg.version)}
                            </span>
                            {(pkg.stars ?? 0) > 0 && (
                              <span
                                title={`${(pkg.stars ?? 0).toLocaleString()} GitHub Stars`}
                                className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-[var(--bg-subtle)] px-1.5 py-[1px] text-[11px] font-medium tabular-nums text-[var(--text-muted)]"
                              >
                                <Star className="h-2.5 w-2.5 fill-amber-400 text-amber-400" />
                                <span>{formatStars(pkg.stars ?? 0)}</span>
                              </span>
                            )}
                            <AuthorBadge author={authorName} />
                            {pkgCategories.map((code) => {
                              const activeCat = selectedCategory === code;
                              return (
                                <button
                                  key={code}
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedCategory((prev) => (prev === code ? "all" : code));
                                  }}
                                  title={t(
                                    `筛选「${getPluginCategoryLabel(code, false)}」分类 (${code})`,
                                    `Filter by ${getPluginCategoryLabel(code, true)} (${code})`,
                                  )}
                                  className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border px-1.5 py-[1px] text-[10.5px] font-medium transition-colors ${
                                    activeCat
                                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ok)]"
                                      : "border-[var(--border-hairline)] bg-[var(--bg-surface-soft)] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                  }`}
                                >
                                  <CategoryIcon code={code} className="h-2.5 w-2.5 opacity-80" />
                                  <span>{getPluginCategoryLabel(code, isEn)}</span>
                                </button>
                              );
                            })}
                            <span className="hidden shrink-0 font-mono-code text-[11px] text-[var(--text-faint)] sm:inline">
                              {pkg.type || "custom-cdp"}
                            </span>
                            {hasLowRisk && (
                              <StatusPill tone="warn">{t("低危敏感提醒", "Low Risk Notice")}</StatusPill>
                            )}
                            {pkg.conflictBlocked && (
                              <StatusPill tone="danger">{t("ID 冲突已拦截", "ID Conflict Blocked")}</StatusPill>
                            )}
                            {pkg.size > 0 && (
                              <span className="hidden shrink-0 text-[11px] tabular-nums text-[var(--text-faint)] lg:inline">
                                · {formatBytes(pkg.size)}
                              </span>
                            )}
                            {pkg.homepage && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenExternalUrl(pkg.homepage);
                                }}
                                title={t(`打开主页：${pkg.homepage}`, `Open homepage: ${pkg.homepage}`)}
                                className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--text-faint)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--link)]"
                              >
                                <ExternalLink className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-[12.5px] text-[var(--text-muted)]">
                            {descText}
                          </p>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {pkg.conflictBlocked ? (
                          <StatusPill tone="danger">{t("禁止覆盖官方", "Official Protected")}</StatusPill>
                        ) : pkg.hasUpdate || pkg.status === "update-available" ? (
                          <StatusPill tone="warn">
                            {t("可更新", "Update")} {formatVersionText(pkg.installedVersion)} →{" "}
                            {formatVersionText(pkg.version)}
                          </StatusPill>
                        ) : pkg.installed ? (
                          <StatusPill tone="ok">{t("已是最新", "Up to date")}</StatusPill>
                        ) : pkg.isNew || pkg.status === "new" ? (
                          <StatusPill tone="info">{t("新插件", "New")}</StatusPill>
                        ) : (
                          <StatusPill tone="muted">{t("未安装", "Available")}</StatusPill>
                        )}

                        <button
                          type="button"
                          onClick={() => onOpenDetail(pkg)}
                          className="agy-btn px-3 py-1.5 text-[12.5px]"
                        >
                          {t("详情", "Details")}
                        </button>

                        {!pkg.conflictBlocked &&
                          (pkg.installed &&
                          !(pkg.hasUpdate || pkg.status === "update-available") &&
                          !pkgProgress ? (
                            <button
                              type="button"
                              disabled={busyAny}
                              onClick={() => onUninstallRemote?.(pkg)}
                              className="agy-btn-danger-ghost px-3 py-1.5 text-[12.5px]"
                            >
                              {t("卸载", "Uninstall")}
                            </button>
                          ) : (
                            <InstallProgressButton
                              label={
                                pkg.hasUpdate || pkg.status === "update-available"
                                  ? t("更新", "Update")
                                  : t("安装", "Install")
                              }
                              variant="primary"
                              disabled={busyAny}
                              progress={pkgProgress}
                              onClick={() => onInstallRemote(pkg)}
                              onCancel={onCancelRemote ? () => onCancelRemote(pkg) : undefined}
                            />
                          ))}
                      </div>
                    </div>

                    {hasLowRisk && (
                      <div
                        className="mt-2 ml-[50px] rounded-lg border border-[var(--border-hairline)] px-3 py-2 text-[11.5px]"
                        style={{ backgroundColor: "var(--warn-bg)" }}
                      >
                        <div className="font-semibold text-[var(--warn)]">
                          {t("自动筛查提醒（低危敏感行为）：", "Automated Scan Notices (Low-Risk Behaviors):")}
                        </div>
                        <ul className="mt-1 space-y-0.5 text-[var(--text-primary)]">
                          {pkg.riskFindings.slice(0, 4).map((rf, i) => {
                            const loc = localizeSecurityFinding(rf, isEn);
                            return (
                              <li key={`${rf.code}-${i}`}>
                                · {loc.title}{t("：", ": ")}{loc.detail}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}

                    {pkg.conflictBlocked && pkg.conflictReason && (
                      <div
                        className="mt-2 ml-[50px] rounded-lg border border-[var(--border-hairline)] px-3 py-1.5 text-[11.5px] text-[var(--danger)]"
                        style={{ backgroundColor: "var(--danger-bg)" }}
                      >
                        {pkg.conflictReason}
                      </div>
                    )}

                    {changelogText && (
                      <section className="mt-2.5 ml-[50px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-soft)] px-3 py-2.5">
                        <h3 className="mb-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                          {t("更新日志", "Changelog")}
                        </h3>
                        <ReleaseNotes text={changelogText} onOpenUrl={onOpenExternalUrl} />
                      </section>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Install / Configure MCP Modal */}
      <McpInstallModal
        server={installMcpTarget}
        busy={installingMcp}
        onClose={() => !installingMcp && setInstallMcpTarget(null)}
        onConfirm={handleConfirmMcpInstall}
        onOpenExternalUrl={onOpenExternalUrl}
      />

      {/* Quick Submit Third-Party Plugin Modal */}
      <AnimatePresence>
        {submitOpen && (
          <motion.div
            key="quick-submit-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => !submitBusy && setSubmitOpen(false)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[4px]"
          >
            <motion.div
              key="quick-submit-panel"
              initial={{ opacity: 0, scale: 0.96, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[540px] overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-[var(--shadow-floating)]"
            >
              <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3.5">
                <h3 className="text-[14.5px] font-bold text-[var(--text-primary)]">
                  {t("快捷上架插件到第三方市场", "Submit Plugin to Third-Party Market")}
                </h3>
                <button
                  type="button"
                  disabled={submitBusy}
                  onClick={() => setSubmitOpen(false)}
                  className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-faint)] hover:bg-[var(--bg-subtle)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form onSubmit={handleRunPreflight} className="space-y-3.5 px-5 py-4">
                <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
                  {t(
                    "填好你的仓库地址和插件名称，软件会自动拉取最新发布的压缩包并检查代码风险。无高危即可免人工审核进第三方市场；若遇高危拦截，可改走官方通道人工审核。",
                    "Enter your GitHub repository URL and plugin name. AGY Dock will fetch the latest release package and run automated security checks. Clean packages can be submitted directly to the third-party market; flagged packages can apply via the official review channel.",
                  )}
                </p>

                <div>
                  <label className="mb-1 block text-[12px] font-medium text-[var(--text-primary)]">
                    {t("GitHub 仓库链接 *", "GitHub Repository URL *")}
                  </label>
                  <input
                    type="text"
                    required
                    value={submitRepo}
                    onChange={(e) => setSubmitRepo(e.target.value)}
                    placeholder="https://github.com/username/plugin-repo"
                    className="agy-input w-full font-mono-code text-[12.5px]"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[12px] font-medium text-[var(--text-primary)]">
                    {t("插件展示名称 *", "Plugin Display Name *")}
                  </label>
                  <input
                    type="text"
                    required
                    value={submitName}
                    onChange={(e) => setSubmitName(e.target.value)}
                    placeholder={t("例如：子代理自动清理助手", "e.g. Subagent Auto Cleaner")}
                    className="agy-input w-full text-[12.5px]"
                  />
                </div>

                {submitError && (
                  <div
                    className="rounded-xl px-3 py-2 text-[12px] text-[var(--danger)]"
                    style={{ backgroundColor: "var(--danger-bg)" }}
                  >
                    {submitError}
                  </div>
                )}

                {preflight && (
                  <div className="space-y-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-soft)] p-3.5 text-[12px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--text-primary)]">
                        {preflight.pluginName} ({formatVersionText(preflight.version)})
                      </span>
                      <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono-code text-[11px] text-[var(--text-muted)]">
                        {t("锁定 ID: ", "Locked ID: ")}
                        {preflight.lockedId}
                      </span>
                    </div>

                    <div
                      className="flex items-start gap-2 rounded-lg px-3 py-2"
                      style={{
                        backgroundColor: preflight.scanReport.blocked
                          ? "var(--danger-bg)"
                          : preflight.scanReport.riskLevel === "low"
                            ? "var(--warn-bg)"
                            : "var(--ok-bg)",
                      }}
                    >
                      {preflight.scanReport.blocked ? (
                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--danger)]" />
                      ) : preflight.scanReport.riskLevel === "low" ? (
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warn)]" />
                      ) : (
                        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--ok)]" />
                      )}
                      <div className="space-y-1">
                        <div className="font-semibold text-[var(--text-primary)]">
                          {preflight.scanReport.summary}
                        </div>
                        {preflight.scanReport.findings.map((f, idx) => {
                          const loc = localizeSecurityFinding(f, isEn);
                          return (
                            <div key={idx} className="text-[11.5px] text-[var(--text-muted)]">
                              · {loc.title} ({f.file}){t("：", ": ")}{loc.detail}
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                      {preflight.scanReport.blocked ? (
                        <button
                          type="button"
                          onClick={() => onOpenExternalUrl(preflight.officialIssueUrl)}
                          className="agy-btn-primary px-3 py-1.5 text-[12px]"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          <span>{t("高危已拦截，改走官方商店人工审核", "Blocked: Apply for Official Review")}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onOpenExternalUrl(preflight.thirdPartyIssueUrl)}
                          className="agy-btn-primary px-3 py-1.5 text-[12px]"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          <span>{t("一键提交到第三方公共市场", "Submit to Public Third-Party Market")}</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <div className="flex justify-end gap-2 border-t border-[var(--border-hairline)] pt-3">
                  <button
                    type="button"
                    disabled={submitBusy}
                    onClick={() => setSubmitOpen(false)}
                    className="agy-btn px-3.5 py-1.5 text-[12.5px]"
                  >
                    {t("关闭", "Close")}
                  </button>
                  <button
                    type="submit"
                    disabled={submitBusy}
                    className="agy-btn-primary px-3.5 py-1.5 text-[12.5px]"
                  >
                    {submitBusy ? t("正在拉取并检测代码...", "Fetching & scanning package...") : t("检测最新版压缩包", "Scan Latest Release")}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function AuthorBadge({ author }: { author: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface-soft)] px-1.5 py-[1px] text-[11px] font-medium text-[var(--text-muted)]">
      <User className="h-2.5 w-2.5 text-[var(--text-faint)]" />
      <span className="max-w-[140px] truncate">{author}</span>
    </span>
  );
}
