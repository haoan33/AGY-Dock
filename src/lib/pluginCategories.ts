export type PluginCategoryCode =
  | "ui"
  | "i18n"
  | "monitor"
  | "docs"
  | "fun"
  | "utility";

export interface PluginCategoryMeta {
  code: PluginCategoryCode;
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
}

export const PLUGIN_CATEGORIES: ReadonlyArray<PluginCategoryMeta> = [
  {
    code: "ui",
    labelZh: "界面美化",
    labelEn: "UI & Themes",
    descZh: "主题配色、毛玻璃动效、壁纸与外观精修",
    descEn: "Themes, visual effects, wallpapers, and UI polish",
  },
  {
    code: "i18n",
    labelZh: "汉化翻译",
    labelEn: "Localization",
    descZh: "界面汉化、多语种切换与划词/思考翻译",
    descEn: "UI localization, multi-locale, and text translation",
  },
  {
    code: "monitor",
    labelZh: "监控统计",
    labelEn: "Monitoring",
    descZh: "Token 速度、上下文占用与额度监控面板",
    descEn: "Telemetry, context usage, and quota monitors",
  },
  {
    code: "docs",
    labelZh: "文档预览",
    labelEn: "Doc Preview",
    descZh: "Word / Excel / PPT / PDF 等文档实时预览",
    descEn: "Live Office and PDF document preview panels",
  },
  {
    code: "fun",
    labelZh: "趣味桌宠",
    labelEn: "Pets & Fun",
    descZh: "像素桌宠、伴生角色、语音与互动彩蛋",
    descEn: "Desktop pets, companions, voices, and easter eggs",
  },
  {
    code: "utility",
    labelZh: "效率工具",
    labelEn: "Utilities",
    descZh: "工作流辅助、阅读增强与后台运维助手",
    descEn: "Workflow helpers, reading tools, and companions",
  },
];

const CATEGORY_MAP = new Map<string, PluginCategoryMeta>(
  PLUGIN_CATEGORIES.map((cat) => [cat.code, cat]),
);

export function isPluginCategoryCode(code: string): code is PluginCategoryCode {
  return CATEGORY_MAP.has(code);
}

export function normalizePluginCategories(
  raw: ReadonlyArray<string> | undefined | null,
): PluginCategoryCode[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const seen = new Set<PluginCategoryCode>();
  const out: PluginCategoryCode[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const code = item.trim().toLowerCase();
    if (isPluginCategoryCode(code) && !seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

export function getPluginCategoryMeta(code: string): PluginCategoryMeta | undefined {
  return CATEGORY_MAP.get(code.trim().toLowerCase());
}

export function getPluginCategoryLabel(code: string, isEn: boolean): string {
  const meta = getPluginCategoryMeta(code);
  if (!meta) return code;
  return isEn ? meta.labelEn : meta.labelZh;
}
