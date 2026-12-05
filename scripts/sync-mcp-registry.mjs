import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REGISTRY_API_BASE =
  process.env.MCP_REGISTRY_API_BASE || 'https://api.mcp.github.com/v0.1/servers';
const PAGE_LIMIT = Math.min(50, Math.max(10, Number(process.env.MCP_PAGE_LIMIT || 25)));
const REQUEST_TIMEOUT_MS = Number(process.env.MCP_REQUEST_TIMEOUT_MS || 30000);
const MAX_PAGES = Number(process.env.MCP_MAX_PAGES || 120);
const CATALOG_FILE = path.resolve(process.env.MCP_CATALOG_FILE || 'mcp-catalog.json');
const OVERRIDES_FILE = path.resolve(process.env.MCP_OVERRIDES_FILE || 'mcp-overrides.json');

export const VALID_MCP_CATEGORY_CODES = [
  'dev',
  'browser',
  'search',
  'database',
  'cloud',
  'docs',
  'design',
  'ai',
  'finance',
  'security',
];

const VALID_MCP_CATEGORY_SET = new Set(VALID_MCP_CATEGORY_CODES);

const CATEGORY_RULES = [
  {
    code: 'browser',
    patterns: [
      /\b(playwright|puppeteer|selenium|webdriver|chrome[\s-]?devtools|browser|chromium|firefox|scrape|scraping|crawler|crawling|firecrawl|apify|spider|headless|dom|screenshot)\b/i,
    ],
  },
  {
    code: 'search',
    patterns: [
      /\b(search|tavily|brave[\s-]?search|exa|perplexity|serp|bing|duckduckgo|google[\s-]?search|wikipedia|arxiv|pubmed|news|weather|research|fetch|web[\s-]?search|seo)\b/i,
    ],
  },
  {
    code: 'database',
    patterns: [
      /\b(postgres|postgresql|mysql|mariadb|sqlite|mongodb|redis|supabase|neon|clickhouse|snowflake|bigquery|dynamodb|cassandra|elasticsearch|opensearch|qdrant|pinecone|milvus|weaviate|prisma|drizzle|duckdb|sql|nosql|database|db|graphql|data[\s-]?warehouse|analytics|airtable|databricks|turso|convex)\b/i,
    ],
  },
  {
    code: 'cloud',
    patterns: [
      /\b(aws|azure|gcp|google[\s-]?cloud|cloudflare|vercel|netlify|heroku|digitalocean|docker|kubernetes|k8s|helm|terraform|ansible|pulumi|devops|observability|monitoring|prometheus|grafana|datadog|netdata|new[\s-]?relic|splunk|cloud|serverless|lambda|worker|container|infrastructure|sre|deploy|deployment|ci\/cd|jenkins)\b/i,
    ],
  },
  {
    code: 'docs',
    patterns: [
      /\b(notion|confluence|obsidian|roam|logseq|markdown|markitdown|pdf|docx?|word|excel|xlsx?|powerpoint|pptx?|office|google[\s-]?docs|google[\s-]?drive|google[\s-]?sheets|google[\s-]?calendar|gmail|outlook|email|mail|slack|discord|teams|telegram|whatsapp|wechat|feishu|lark|dingtalk|calendar|notes?|wiki|knowledge[\s-]?base|document|todo|trello|asana|clickup|monday|jira|airtable|box|dropbox)\b/i,
    ],
  },
  {
    code: 'design',
    patterns: [
      /\b(figma|canva|sketch|blender|unity|unreal|godot|3d|cad|svg|mermaid|diagram|chart|image|video|audio|music|voice|tts|speech|ffmpeg|photoshop|illustrator|stable[\s-]?diffusion|midjourney|flux|replicate|elevenlabs|youtube|spotify|media|canvas|ui[\s-]?design|design[\s-]?system|excalidraw|miro)\b/i,
    ],
  },
  {
    code: 'ai',
    patterns: [
      /\b(memory|knowledge[\s-]?graph|rag|embedding|vector|prompt|agent|multi-agent|llm|openai|anthropic|claude|gemini|huggingface|ollama|langchain|llamaindex|sequential[\s-]?thinking|reasoning|eval|benchmark|mcp[\s-]?proxy|orchestrat|context|semantic|translation|translate)\b/i,
    ],
  },
  {
    code: 'finance',
    patterns: [
      /\b(stripe|paypal|shopify|square|plaid|billing|payment|invoice|accounting|quickbooks|xero|finance|financial|stock|trading|market[\s-]?data|crypto|blockchain|ethereum|solana|bitcoin|wallet|web3|crm|salesforce|hubspot|zendesk|intercom|ecommerce|e-commerce|commerce|banking|tax)\b/i,
    ],
  },
  {
    code: 'security',
    patterns: [
      /\b(security|auth|oauth|sso|vault|secret|password|encrypt|vulnerability|cve|pentest|audit|firewall|waf|compliance|soc2|iam|rbac|clerk|auth0|okta|1password|bitwarden|snyk|semgrep|trivy|sonarqube|cyber|threat|sandbox)\b/i,
    ],
  },
  {
    code: 'dev',
    patterns: [
      /\b(git|github|gitlab|bitbucket|code|coding|developer|ide|vscode|jetbrains|xcode|android|flutter|react|vue|next\.?js|typescript|javascript|python|rust|golang|java|dotnet|npm|pypi|cargo|package|lint|test|testing|debug|debugger|devtools|sentry|linear|jira|issue|pull[\s-]?request|pr|repo|repository|terminal|shell|ssh|api|sdk|swagger|openapi|postman|documentation|docs|context7|build|compiler|ast|refactor)\b/i,
    ],
  },
];

export function classifyMcpServer({ name = '', title = '', description = '', topics = [] }) {
  const topicText = Array.isArray(topics) ? topics.join(' ') : '';
  const hay = `${name} ${title} ${description} ${topicText}`;
  const matched = [];
  for (const rule of CATEGORY_RULES) {
    if (rule.patterns.some((re) => re.test(hay))) {
      matched.push(rule.code);
    }
  }
  if (matched.length === 0) {
    return ['dev'];
  }
  return matched.slice(0, 3);
}

export function normalizeCategoryList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const code = item.trim().toLowerCase();
    if (VALID_MCP_CATEGORY_SET.has(code) && !seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

export function deriveServerKey(rawName) {
  const cleaned = String(rawName || '').trim();
  const tail = cleaned.includes('/') ? cleaned.split('/').pop() : cleaned;
  let slug = String(tail || cleaned)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!slug || slug === 'mcp' || slug === 'mcp-server' || slug === 'server') {
    const parts = cleaned
      .replace(/^io\.github\./i, '')
      .replace(/^com\./i, '')
      .replace(/^ai\./i, '')
      .replace(/^app\./i, '')
      .split('/')
      .filter(Boolean);
    slug = parts
      .join('-')
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }
  return (slug || 'mcp-server').slice(0, 64);
}

function cleanText(raw, maxLen = 280) {
  const str = String(raw || '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return str.length > maxLen ? `${str.slice(0, maxLen - 1)}…` : str;
}

const ALLOWED_ICON_HOSTS = new Set([
  'avatars.githubusercontent.com',
  'raw.githubusercontent.com',
  'github.com',
]);

export function pickGithubIconUrl(server, ghMeta) {
  const candidates = [];
  if (Array.isArray(server?.icons)) {
    for (const ic of server.icons) {
      if (ic && typeof ic.src === 'string' && ic.src.trim()) {
        candidates.push(ic.src.trim());
      }
    }
  }
  if (typeof ghMeta?.preferredImage === 'string' && ghMeta.preferredImage.trim()) {
    candidates.push(ghMeta.preferredImage.trim());
  }
  if (typeof ghMeta?.ownerAvatarUrl === 'string' && ghMeta.ownerAvatarUrl.trim()) {
    candidates.push(ghMeta.ownerAvatarUrl.trim());
  }

  for (const raw of candidates) {
    try {
      const u = new URL(raw);
      if (u.protocol !== 'https:') continue;
      const host = u.hostname.toLowerCase();
      if (!ALLOWED_ICON_HOSTS.has(host)) continue;
      if (host === 'avatars.githubusercontent.com') {
        u.searchParams.set('s', '72');
      }
      return u.toString();
    } catch {
      // ignore invalid URL
    }
  }
  return '';
}

function buildPackageLaunchSpec(pkg) {
  if (!pkg || typeof pkg !== 'object') return null;
  const identifier = cleanText(pkg.identifier || pkg.name || '', 180);
  if (!identifier) return null;
  const registryType = String(pkg.registryType || pkg.registry_name || '').trim().toLowerCase();
  const runtimeHint = String(pkg.runtimeHint || pkg.runtime_hint || '').trim().toLowerCase();

  let command = '';
  let args = [];
  let displayRuntime = runtimeHint || registryType || 'stdio';

  if (runtimeHint === 'npx' || registryType === 'npm') {
    command = 'npx';
    args = ['-y', identifier];
    displayRuntime = 'npx';
  } else if (runtimeHint === 'uvx' || registryType === 'pypi') {
    command = 'uvx';
    args = [identifier];
    displayRuntime = 'uvx';
  } else if (runtimeHint === 'docker' || registryType === 'oci' || registryType === 'docker') {
    command = 'docker';
    args = ['run', '-i', '--rm', identifier];
    displayRuntime = 'docker';
  } else if (runtimeHint === 'dnx' || registryType === 'nuget') {
    command = 'dnx';
    args = [identifier, '--yes'];
    displayRuntime = 'dnx';
  } else if (runtimeHint) {
    command = runtimeHint;
    args = [identifier];
  } else {
    command = 'npx';
    args = ['-y', identifier];
    displayRuntime = 'npx';
  }

  // Append fixed package arguments if specified cleanly
  const pkgArgs = Array.isArray(pkg.packageArguments) ? pkg.packageArguments : [];
  for (const arg of pkgArgs) {
    if (!arg || typeof arg !== 'object') continue;
    const argName = typeof arg.name === 'string' ? arg.name.trim() : '';
    const argVal = typeof arg.value === 'string'
      ? arg.value.trim()
      : typeof arg.default === 'string'
        ? arg.default.trim()
        : '';
    if (arg.type === 'named' && argName) {
      const flag = argName.startsWith('-') ? argName : `--${argName}`;
      if (argVal && !argVal.includes('{')) {
        args.push(flag, argVal);
      }
    } else if (arg.type === 'positional' && argVal && !argVal.includes('{')) {
      args.push(argVal);
    }
  }

  const envVars = [];
  const rawEnvs = Array.isArray(pkg.environmentVariables)
    ? pkg.environmentVariables
    : Array.isArray(pkg.environment_variables)
      ? pkg.environment_variables
      : [];
  for (const ev of rawEnvs) {
    if (!ev || typeof ev !== 'object') continue;
    const name = cleanText(ev.name || '', 120);
    if (!name) continue;
    envVars.push({
      name,
      description: cleanText(ev.description || '', 200),
      required: Boolean(ev.isRequired ?? ev.is_required ?? false),
      secret: Boolean(ev.isSecret ?? ev.is_secret ?? /token|key|secret|pass|auth/i.test(name)),
      defaultValue: cleanText(ev.default || '', 120),
    });
  }

  return {
    command,
    args,
    runtimeHint: displayRuntime,
    envVars,
  };
}

function buildRemoteSpec(remote) {
  if (!remote || typeof remote !== 'object') return null;
  const url = cleanText(remote.url || '', 300);
  if (!url || !/^https?:\/\//i.test(url)) return null;
  const remoteHeaders = [];
  const rawHeaders = Array.isArray(remote.headers) ? remote.headers : [];
  for (const h of rawHeaders) {
    if (!h || typeof h !== 'object') continue;
    const name = cleanText(h.name || (h.value && /^Bearer\s/i.test(h.value) ? 'Authorization' : ''), 80);
    if (!name) continue;
    remoteHeaders.push({
      name,
      description: cleanText(h.description || '', 200),
      required: Boolean(h.isRequired ?? h.is_required ?? true),
      secret: Boolean(h.isSecret ?? h.is_secret ?? /auth|token|key|secret/i.test(name)),
      valueTemplate: cleanText(h.value || '', 160),
    });
  }
  return {
    remoteUrl: url,
    remoteHeaders,
  };
}

export function normalizeRegistryServerItem(item) {
  const server = item?.server || item || {};
  const id = cleanText(server.name || '', 160);
  if (!id) return null;

  const ghMeta =
    server?._meta?.['io.modelcontextprotocol.registry/publisher-provided']?.github || {};
  const officialMeta =
    item?._meta?.['io.modelcontextprotocol.registry/official'] || {};

  const status = String(officialMeta.status || 'active').toLowerCase();
  if (status === 'deleted' || status === 'deprecated') return null;

  const displayName = cleanText(
    server.title || ghMeta.displayName || ghMeta.name || deriveServerKey(id),
    120,
  );
  const description = cleanText(server.description || '', 280);
  const version = cleanText(server.version || '', 40);
  const repoUrl = cleanText(
    server.repository?.url ||
      (ghMeta.nameWithOwner ? `https://github.com/${ghMeta.nameWithOwner}` : ''),
    240,
  );
  const homepage = cleanText(server.websiteUrl || ghMeta.homepageUrl || repoUrl, 240);
  const author = cleanText(
    (ghMeta.nameWithOwner ? String(ghMeta.nameWithOwner).split('/')[0] : '') ||
      (id.includes('/') ? id.split('/')[0].replace(/^io\.github\./i, '') : ''),
    80,
  );
  const stars = Number.isFinite(Number(ghMeta.stargazerCount))
    ? Math.max(0, Math.floor(Number(ghMeta.stargazerCount)))
    : 0;
  const license = cleanText(ghMeta.license || '', 60);
  const updatedAt = cleanText(
    officialMeta.updatedAt || ghMeta.pushedAt || officialMeta.publishedAt || '',
    40,
  );
  const topics = Array.isArray(ghMeta.topics)
    ? ghMeta.topics.map((t) => cleanText(t, 40)).filter(Boolean)
    : [];

  // Choose preferred package (npm > pypi > oci > nuget > first)
  const packages = Array.isArray(server.packages) ? server.packages : [];
  const pkgRank = (p) => {
    const rt = String(p?.registryType || p?.registry_name || '').toLowerCase();
    const rh = String(p?.runtimeHint || p?.runtime_hint || '').toLowerCase();
    if (rt === 'npm' || rh === 'npx') return 0;
    if (rt === 'pypi' || rh === 'uvx') return 1;
    if (rt === 'oci' || rh === 'docker') return 2;
    if (rt === 'nuget' || rh === 'dnx') return 3;
    return 4;
  };
  const sortedPkgs = [...packages].sort((a, b) => pkgRank(a) - pkgRank(b));
  const pkgSpec = sortedPkgs.map(buildPackageLaunchSpec).find(Boolean) || null;

  // Choose preferred remote (streamable-http > sse > first)
  const remotes = Array.isArray(server.remotes) ? server.remotes : [];
  const remoteRank = (r) => {
    const t = String(r?.type || r?.transport_type || '').toLowerCase();
    if (t.includes('streamable')) return 0;
    if (t.includes('http')) return 1;
    if (t.includes('sse')) return 2;
    return 3;
  };
  const sortedRemotes = [...remotes].sort((a, b) => remoteRank(a) - remoteRank(b));
  const remoteSpec = sortedRemotes.map(buildRemoteSpec).find(Boolean) || null;

  if (!pkgSpec && !remoteSpec) {
    return null;
  }

  const transport =
    pkgSpec && remoteSpec ? 'both' : remoteSpec ? 'http' : 'stdio';
  const runtimeHint =
    pkgSpec?.runtimeHint || (remoteSpec ? 'http' : 'stdio');
  const requiresAuth = Boolean(
    remoteSpec?.remoteHeaders?.some((h) => h.required || h.secret) ||
      pkgSpec?.envVars?.some((e) => e.required || e.secret),
  );

  // Organization-hosted servers map to official curated tier; individual repos map to third-party tier.
  const tier = ghMeta.isInOrganization ? 'official' : 'third-party';
  const categories = classifyMcpServer({ name: id, title: displayName, description, topics });
  const iconUrl = pickGithubIconUrl(server, ghMeta);

  return {
    id,
    serverKey: deriveServerKey(id),
    name: displayName,
    nameZh: '',
    description,
    descriptionZh: '',
    author,
    version,
    stars,
    iconUrl,
    homepage,
    repositoryUrl: repoUrl,
    license,
    updatedAt,
    tier,
    categories,
    transport,
    runtimeHint,
    requiresAuth,
    command: pkgSpec?.command || '',
    args: pkgSpec?.args || [],
    envVars: pkgSpec?.envVars || [],
    remoteUrl: remoteSpec?.remoteUrl || '',
    remoteHeaders: remoteSpec?.remoteHeaders || [],
  };
}

async function fetchJsonWithRetry(url, retries = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'AGY-Dock-MCP-Sync/1.0',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 800 * attempt));
      }
    }
  }
  throw lastErr;
}

async function translateBatchViaGtx(texts) {
  if (texts.length === 0) return [];
  const SEP = '\n[[[AGY_SEP]]]\n';
  const joined = texts.join(SEP);
  const url =
    'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-CN&dt=t&q=' +
    encodeURIComponent(joined);
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 AGY-Dock-Sync/1.0' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`GTX HTTP ${res.status}`);
  const data = await res.json();
  const translated = Array.isArray(data?.[0])
    ? data[0].map((seg) => (Array.isArray(seg) ? String(seg[0] || '') : '')).join('')
    : '';
  const parts = translated.split(/\s*\[\[\[AGY_SEP\]\]\]\s*/);
  if (parts.length !== texts.length) {
    // Fallback to individual translation for mismatched batch
    const results = [];
    for (const text of texts) {
      try {
        const singleUrl =
          'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-CN&dt=t&q=' +
          encodeURIComponent(text);
        const sRes = await fetch(singleUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0 AGY-Dock-Sync/1.0' },
          signal: AbortSignal.timeout(10000),
        });
        if (!sRes.ok) {
          results.push('');
          continue;
        }
        const sData = await sRes.json();
        const sText = Array.isArray(sData?.[0])
          ? sData[0].map((seg) => (Array.isArray(seg) ? String(seg[0] || '') : '')).join('')
          : '';
        results.push(cleanText(sText, 240));
      } catch {
        results.push('');
      }
    }
    return results;
  }
  return parts.map((p) => cleanText(p, 240));
}

async function translateDescriptionsIncrementally(servers, existingById) {
  const pending = [];
  for (const s of servers) {
    if (s.descriptionZh) continue;
    if (!s.description) continue;
    // If already contains CJK characters, reuse directly
    if (/[\u4e00-\u9fff]/.test(s.description)) {
      s.descriptionZh = s.description;
      continue;
    }
    const prev = existingById.get(s.id.toLowerCase());
    if (prev && prev.description === s.description && prev.descriptionZh) {
      s.descriptionZh = prev.descriptionZh;
      continue;
    }
    pending.push(s);
  }

  if (pending.length === 0) {
    console.log('[mcp-sync] 全部中文简介已命中缓存，无需新增翻译');
    return 0;
  }

  if (process.env.MCP_SKIP_TRANSLATE === '1') {
    console.log(`[mcp-sync] 已跳过翻译（待翻译 ${pending.length} 条）`);
    return 0;
  }

  console.log(`[mcp-sync] 开始增量汉化 ${pending.length} 条新 MCP 简介...`);
  const CHUNK_SIZE = 18;
  const CONCURRENCY = 4;
  const chunks = [];
  for (let i = 0; i < pending.length; i += CHUNK_SIZE) {
    chunks.push(pending.slice(i, i + CHUNK_SIZE));
  }

  let translatedCount = 0;
  let consecutiveFailures = 0;

  for (let i = 0; i < chunks.length; i += CONCURRENCY) {
    if (consecutiveFailures >= 6) {
      console.warn('[mcp-sync] 翻译通道连续失败，保留剩余条目英文原简介');
      break;
    }
    const group = chunks.slice(i, i + CONCURRENCY);
    await Promise.all(
      group.map(async (chunk) => {
        try {
          const outputs = await translateBatchViaGtx(chunk.map((item) => item.description));
          consecutiveFailures = 0;
          chunk.forEach((item, idx) => {
            if (outputs[idx]) {
              item.descriptionZh = outputs[idx];
              translatedCount += 1;
            }
          });
        } catch {
          consecutiveFailures += 1;
        }
      }),
    );
    if ((i + CONCURRENCY) % 12 === 0 || i + CONCURRENCY >= chunks.length) {
      console.log(`[mcp-sync] 汉化进度：${translatedCount}/${pending.length}`);
    }
  }

  return translatedCount;
}

function loadJsonSafe(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch {
    // ignore corrupt cache
  }
  return fallback;
}

function writeJsonAtomic(filePath, data) {
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

async function main() {
  const existingCatalog = loadJsonSafe(CATALOG_FILE, { servers: [] });
  const existingById = new Map();
  for (const s of existingCatalog.servers || []) {
    if (s?.id) existingById.set(String(s.id).toLowerCase(), s);
  }

  const overridesDoc = loadJsonSafe(OVERRIDES_FILE, { overrides: {} });
  const overridesMap = new Map();
  for (const [key, val] of Object.entries(overridesDoc.overrides || {})) {
    overridesMap.set(key.toLowerCase(), val);
  }

  const translateOnly = process.argv.includes('--translate-only');
  let servers = [];

  if (translateOnly && Array.isArray(existingCatalog.servers) && existingCatalog.servers.length > 0) {
    console.log(`[mcp-sync] 仅执行增量汉化与分类校验（现有 ${existingCatalog.servers.length} 条）...`);
    servers = existingCatalog.servers;
  } else {
    console.log(`[mcp-sync] 开始拉取 GitHub MCP Registry (${REGISTRY_API_BASE})...`);
    let cursor = null;
    const deduped = new Map();
    let pageCount = 0;
    let totalReported = 0;

    while (pageCount < MAX_PAGES) {
      const url = `${REGISTRY_API_BASE}?limit=${PAGE_LIMIT}${
        cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
      }`;
      const data = await fetchJsonWithRetry(url, 3);
      pageCount += 1;
      const batch = Array.isArray(data?.servers) ? data.servers : [];
      totalReported = Number(data?.metadata?.total || totalReported || 0);

      for (const rawItem of batch) {
        const normalized = normalizeRegistryServerItem(rawItem);
        if (!normalized) continue;
        const key = normalized.id.toLowerCase();
        if (!deduped.has(key)) {
          deduped.set(key, normalized);
        }
      }

      if (pageCount % 5 === 0 || !data?.metadata?.nextCursor || batch.length === 0) {
        console.log(
          `[mcp-sync] 第 ${pageCount} 页完成，已收集 ${deduped.size} 项（官方总计约 ${totalReported || '?'} 项）`,
        );
      }

      cursor = data?.metadata?.nextCursor || data?.metadata?.next_cursor || null;
      if (!cursor || batch.length === 0) break;
    }

    servers = Array.from(deduped.values());
  }

  // Apply manual overrides with highest priority
  for (const s of servers) {
    const ov = overridesMap.get(s.id.toLowerCase());
    if (ov && typeof ov === 'object') {
      if (typeof ov.nameZh === 'string' && ov.nameZh.trim()) s.nameZh = ov.nameZh.trim();
      if (typeof ov.descriptionZh === 'string' && ov.descriptionZh.trim()) {
        s.descriptionZh = ov.descriptionZh.trim();
      }
      if (Array.isArray(ov.categories)) {
        const cleanCats = normalizeCategoryList(ov.categories);
        if (cleanCats.length > 0) s.categories = cleanCats;
      }
      if (ov.tier === 'official' || ov.tier === 'third-party') {
        s.tier = ov.tier;
      }
    }
  }

  await translateDescriptionsIncrementally(servers, existingById);

  // Sort by stars descending, then name ascending
  servers.sort((a, b) => (b.stars - a.stars) || a.name.localeCompare(b.name));

  const officialCount = servers.filter((s) => s.tier === 'official').length;
  const thirdPartyCount = servers.length - officialCount;
  const translatedTotal = servers.filter((s) => Boolean(s.descriptionZh)).length;

  const catalog = {
    schemaVersion: 1,
    source: 'github-mcp-registry',
    registryUrl: 'https://github.com/mcp',
    updatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    totalCount: servers.length,
    officialCount,
    thirdPartyCount,
    servers,
  };

  writeJsonAtomic(CATALOG_FILE, catalog);
  const sizeKb = (fs.statSync(CATALOG_FILE).size / 1024).toFixed(1);
  console.log(
    `[mcp-sync] 完成！共写入 ${servers.length} 个 MCP（官方 ${officialCount} / 第三方 ${thirdPartyCount}，已汉化 ${translatedTotal} 条），文件大小 ${sizeKb} KB -> ${CATALOG_FILE}`,
  );
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((err) => {
    console.error('[mcp-sync] 同步失败:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
