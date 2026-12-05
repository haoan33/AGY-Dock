export type McpCategoryCode =
  | "dev"
  | "browser"
  | "search"
  | "database"
  | "cloud"
  | "docs"
  | "design"
  | "ai"
  | "finance"
  | "security";

export interface McpCategoryMeta {
  code: McpCategoryCode;
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
}

export const MCP_CATEGORIES: ReadonlyArray<McpCategoryMeta> = [
  {
    code: "dev",
    labelZh: "代码开发",
    labelEn: "Dev & Code",
    descZh: "Git、代码仓库、接口文档、调试测试与项目管理",
    descEn: "Git, repos, framework docs, debugging, and issue tracking",
  },
  {
    code: "browser",
    labelZh: "浏览器自动化",
    labelEn: "Browser & Web",
    descZh: "网页操控、无头浏览器、截图与页面抓取",
    descEn: "Browser control, Playwright/DevTools, and web scraping",
  },
  {
    code: "search",
    labelZh: "搜索联网",
    labelEn: "Search & Web",
    descZh: "实时网页检索、学术文献、资讯与资料查询",
    descEn: "Real-time web search, research, and information retrieval",
  },
  {
    code: "database",
    labelZh: "数据与存储",
    labelEn: "Database & Data",
    descZh: "SQL/NoSQL 数据库、向量库与数据分析查询",
    descEn: "SQL/NoSQL databases, vector stores, and data analytics",
  },
  {
    code: "cloud",
    labelZh: "云服务运维",
    labelEn: "Cloud & DevOps",
    descZh: "云服务器、容器部署、监控告警与可观测性",
    descEn: "Cloud platforms, containers, deployment, and monitoring",
  },
  {
    code: "docs",
    labelZh: "办公文档",
    labelEn: "Docs & Office",
    descZh: "文档转换、笔记知识库、邮件日历与团队协作",
    descEn: "Document conversion, notes, wikis, email, and chat tools",
  },
  {
    code: "design",
    labelZh: "设计媒体",
    labelEn: "Design & Media",
    descZh: "Figma 设计稿、3D 引擎、图像音视频与图表绘制",
    descEn: "Figma, 3D engines, image/audio/video, and diagrams",
  },
  {
    code: "ai",
    labelZh: "AI 记忆增强",
    labelEn: "AI & Memory",
    descZh: "长期记忆、知识图谱、思维链与多模型编排",
    descEn: "Persistent memory, knowledge graphs, and agent reasoning",
  },
  {
    code: "finance",
    labelZh: "金融支付",
    labelEn: "Finance & CRM",
    descZh: "支付账单、电商、行情数据与客户管理系统",
    descEn: "Payments, billing, market data, commerce, and CRM",
  },
  {
    code: "security",
    labelZh: "安全与工具",
    labelEn: "Security & Auth",
    descZh: "身份认证、密钥管理、漏洞扫描与系统安全",
    descEn: "Authentication, secrets, auditing, and security tools",
  },
];

const MCP_CATEGORY_MAP = new Map<string, McpCategoryMeta>(
  MCP_CATEGORIES.map((c) => [c.code, c]),
);

export function isMcpCategoryCode(code: string): code is McpCategoryCode {
  return MCP_CATEGORY_MAP.has(code);
}

export function normalizeMcpCategories(
  raw: ReadonlyArray<string> | undefined | null,
): McpCategoryCode[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const seen = new Set<McpCategoryCode>();
  const out: McpCategoryCode[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const code = item.trim().toLowerCase();
    if (isMcpCategoryCode(code) && !seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

export function getMcpCategoryMeta(code: string): McpCategoryMeta | undefined {
  return MCP_CATEGORY_MAP.get(code.trim().toLowerCase());
}

export function getMcpCategoryLabel(code: string, isEn: boolean): string {
  const meta = getMcpCategoryMeta(code);
  if (!meta) return code;
  return isEn ? meta.labelEn : meta.labelZh;
}
