export type SkillCategoryCode =
  | "docs"
  | "frontend"
  | "dev"
  | "ai"
  | "cloud"
  | "design"
  | "workflow";

export interface SkillCategoryMeta {
  code: SkillCategoryCode;
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
}

export const SKILL_CATEGORIES: readonly SkillCategoryMeta[] = [
  {
    code: "docs",
    labelZh: "文档办公",
    labelEn: "Docs & Office",
    descZh: "PDF、Word、PPT、Excel 与文档撰写",
    descEn: "PDF, Word, PPT, Excel & writing",
  },
  {
    code: "frontend",
    labelZh: "前端界面",
    labelEn: "Frontend & Web",
    descZh: "React、Next.js、网页设计与交互优化",
    descEn: "React, Next.js, web UI & performance",
  },
  {
    code: "design",
    labelZh: "创意视觉",
    labelEn: "Design & Visual",
    descZh: "海报、品牌规范、主题配色与 Figma",
    descEn: "Posters, branding, themes & Figma",
  },
  {
    code: "dev",
    labelZh: "开发工程",
    labelEn: "Engineering",
    descZh: "代码规范、测试调试、CLI 与工具构建",
    descEn: "Coding, testing, CLI & tooling",
  },
  {
    code: "ai",
    labelZh: "AI 与模型",
    labelEn: "AI & Models",
    descZh: "Gemini、Hugging Face、模型训练与评测",
    descEn: "Gemini, Hugging Face, fine-tuning & evals",
  },
  {
    code: "cloud",
    labelZh: "云端部署",
    labelEn: "Cloud & Deploy",
    descZh: "Vercel、云平台部署、运维与监控",
    descEn: "Vercel, cloud deployment & ops",
  },
  {
    code: "workflow",
    labelZh: "效率协作",
    labelEn: "Workflow",
    descZh: "文档共创、规划审查与团队流程",
    descEn: "Co-authoring, planning & reviews",
  },
] as const;

const SKILL_CATEGORY_MAP = new Map<SkillCategoryCode, SkillCategoryMeta>(
  SKILL_CATEGORIES.map((c) => [c.code, c]),
);

export function isValidSkillCategoryCode(code: string): code is SkillCategoryCode {
  return SKILL_CATEGORY_MAP.has(code as SkillCategoryCode);
}

export function normalizeSkillCategories(raw?: string[] | null): SkillCategoryCode[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const seen = new Set<SkillCategoryCode>();
  const out: SkillCategoryCode[] = [];
  for (const item of raw) {
    const code = String(item || "").trim().toLowerCase();
    if (isValidSkillCategoryCode(code) && !seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

export function getSkillCategoryMeta(code: string): SkillCategoryMeta | undefined {
  return SKILL_CATEGORY_MAP.get(code.trim().toLowerCase() as SkillCategoryCode);
}

export function getSkillCategoryLabel(code: string, isEn: boolean): string {
  const meta = getSkillCategoryMeta(code);
  if (!meta) return code;
  return isEn ? meta.labelEn : meta.labelZh;
}
