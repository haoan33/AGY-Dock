import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CATALOG_FILE = path.resolve(process.env.SKILL_CATALOG_FILE || 'skills-catalog.json');
const OVERRIDES_FILE = path.resolve(process.env.SKILL_OVERRIDES_FILE || 'skill-overrides.json');
const REQUEST_TIMEOUT_MS = Number(process.env.SKILL_REQUEST_TIMEOUT_MS || 20000);

export const OFFICIAL_SKILL_REPOS = [
  {
    repo: 'anthropics/skills',
    vendor: 'Anthropic',
    includePrefixes: ['skills/'],
    excludeSegments: ['.system'],
  },
  {
    repo: 'vercel-labs/agent-skills',
    vendor: 'Vercel',
    includePrefixes: ['skills/'],
    excludeSegments: ['.system'],
  },
  {
    repo: 'openai/skills',
    vendor: 'OpenAI',
    includePrefixes: ['skills/.curated/'],
    excludeSegments: ['.system', '.experimental'],
  },
  {
    repo: 'huggingface/skills',
    vendor: 'Hugging Face',
    includePrefixes: ['skills/'],
    excludeSegments: ['.system'],
  },
  {
    repo: 'google-gemini/gemini-skills',
    vendor: 'Google Gemini',
    includePrefixes: ['skills/'],
    excludeSegments: ['.system'],
  },
];

export const VALID_SKILL_CATEGORY_CODES = [
  'docs',
  'frontend',
  'dev',
  'ai',
  'cloud',
  'design',
  'workflow',
];

const VALID_SKILL_CATEGORY_SET = new Set(VALID_SKILL_CATEGORY_CODES);

const SKILL_CATEGORY_RULES = [
  {
    code: 'docs',
    patterns: [
      /\b(pdf|docx?|word|excel|xlsx?|pptx?|powerpoint|spreadsheet|slides?|presentation|markdown|document|coauthor|writing|comms|copywriting|report|office|notebook)\b/i,
    ],
  },
  {
    code: 'frontend',
    patterns: [
      /\b(react|next\.?js|vue|svelte|frontend|web[\s-]?design|css|tailwind|html|ui|ux|component|responsive|view[\s-]?transition|react[\s-]?native|playwright|browser|web[\s-]?app)\b/i,
    ],
  },
  {
    code: 'design',
    patterns: [
      /\b(figma|design|poster|canvas|brand|theme|typography|visual|art|svg|diagram|chart|mermaid|illustration|aesthetic|color|palette|animation)\b/i,
    ],
  },
  {
    code: 'cloud',
    patterns: [
      /\b(vercel|cloudflare|netlify|aws|sagemaker|azure|gcp|docker|kubernetes|deploy|deployment|serverless|cloud|infra|ci\/cd|github[\s-]?actions|sentry|monitoring)\b/i,
    ],
  },
  {
    code: 'ai',
    patterns: [
      /\b(gemini|hugging[\s-]?face|hf-|llm|model|dataset|lora|gradio|training|fine[\s-]?tun|eval|embedding|rag|prompt|agent|mcp|claude[\s-]?api|openai|speech|vision|live[\s-]?api)\b/i,
    ],
  },
  {
    code: 'workflow',
    patterns: [
      /\b(workflow|plan|goal|coauthor|review|comms|meeting|Linear|jira|notion|slack|product|spec|prd|brainstorm|guide|onboarding|productivity|audit)\b/i,
    ],
  },
  {
    code: 'dev',
    patterns: [
      /\b(code|coding|cli|sdk|api|test|testing|debug|refactor|typescript|javascript|python|rust|aspnet|dotnet|git|github|security|database|sql|postgres|sqlite|package|skill[\s-]?creator|builder)\b/i,
    ],
  },
];

// Hard incompatibility filters: skills locked to another agent's proprietary runtime or macOS-only tooling
const INCOMPATIBLE_PATTERNS = [
  { reason: '仅支持苹果 macOS / Xcode 环境', pattern: /\b(xcodebuild|swiftui|osascript|pbcopy|pbpaste|homebrew\s+only|macos\s+only|apple\s+silicon\s+only)\b/i },
  { reason: '绑定其他工具专属目录或内部命令', pattern: /(?:~\/\.claude\/|\/\.codex\/|\.cursorrules|claude\s+code\s+only|codex\s+only|chatgpt\s+apps\s+sdk)/i },
  { reason: '依赖特定平台内置私有斜杠指令', pattern: /\b(claude-code-plugin|codex-internal|cursor-composer)\b/i },
];

const EXCLUDED_SKILL_SLUGS = new Set([
  // Clearly host-specific or non-Antigravity product internal skills
  'claude-api',
  'chatgpt-apps',
  'academy-guide',
  'discernment-nudge',
]);

function cleanText(raw, maxLen = 280) {
  const str = String(raw || '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return str.length > maxLen ? `${str.slice(0, maxLen - 1)}…` : str;
}

export function parseSkillFrontmatter(content) {
  const text = String(content || '').replace(/^\uFEFF/, '');
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return { name: '', description: '', license: '', body: text };

  const block = match[1];
  const body = text.slice(match[0].length);
  const lines = block.split(/\r?\n/);

  const fields = {};
  let currentKey = '';
  let currentLines = [];

  const flush = () => {
    if (!currentKey) return;
    fields[currentKey] = currentLines.join(' ').replace(/\s+/g, ' ').trim();
    currentKey = '';
    currentLines = [];
  };

  for (const rawLine of lines) {
    const keyMatch = rawLine.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (keyMatch && !rawLine.startsWith(' ') && !rawLine.startsWith('\t')) {
      flush();
      const key = keyMatch[1].toLowerCase();
      let val = keyMatch[2].trim();
      if (val === '>' || val === '>-' || val === '|' || val === '|-') {
        currentKey = key;
        currentLines = [];
      } else {
        val = val.replace(/^["']|["']$/g, '').trim();
        fields[key] = val;
      }
    } else if (currentKey && (/^\s+/.test(rawLine) || rawLine.trim() === '')) {
      if (rawLine.trim()) currentLines.push(rawLine.trim());
    }
  }
  flush();

  return {
    name: cleanText(fields.name || '', 100),
    description: cleanText(fields.description || '', 280),
    license: cleanText(fields.license || '', 80),
    body,
  };
}

export function checkAntigravityCompatibility({ slug, name, description, body, files }) {
  if (!name || !description) {
    return { compatible: false, reason: '缺少标准 name 或 description 字段' };
  }
  if (EXCLUDED_SKILL_SLUGS.has(String(slug || '').toLowerCase())) {
    return { compatible: false, reason: '非通用或特定平台专属技能' };
  }
  const combined = `${name}\n${description}\n${String(body || '').slice(0, 6000)}`;
  for (const rule of INCOMPATIBLE_PATTERNS) {
    if (rule.pattern.test(combined)) {
      return { compatible: false, reason: rule.reason };
    }
  }
  const fileList = Array.isArray(files) ? files : [];
  if (fileList.length > 250) {
    return { compatible: false, reason: '目录文件数量过多（超过 250 个）' };
  }
  const hasScripts = fileList.some((f) =>
    /(^|\/)(scripts|bin)\//i.test(f) || /\.(py|sh|mjs|js|ts|ps1|bat|cmd)$/i.test(f),
  );
  return {
    compatible: true,
    reason: '',
    hasScripts,
    readyToUse: !hasScripts,
  };
}

export function classifySkill({ slug = '', name = '', description = '', vendor = '' }) {
  const hay = `${slug} ${name} ${description} ${vendor}`;
  const matched = [];
  for (const rule of SKILL_CATEGORY_RULES) {
    if (rule.patterns.some((re) => re.test(hay))) {
      matched.push(rule.code);
    }
  }
  if (matched.length === 0) return ['dev'];
  return matched.slice(0, 3);
}

export function normalizeSkillCategories(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const code = item.trim().toLowerCase();
    if (VALID_SKILL_CATEGORY_SET.has(code) && !seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

function buildGithubHeaders() {
  const headers = {
    'User-Agent': 'AGY-Dock-Skill-Sync/1.0',
    Accept: 'application/vnd.github+json',
  };
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  if (token.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }
  return headers;
}

async function fetchJsonWithRetry(url, headers, retries = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 600 * attempt));
    }
  }
  throw lastErr;
}

async function fetchTextWithRetry(url, retries = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'AGY-Dock-Skill-Sync/1.0' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
  throw lastErr;
}

function normalizeAvatarUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    if (u.protocol !== 'https:') return '';
    if (u.hostname.toLowerCase() === 'avatars.githubusercontent.com') {
      u.searchParams.set('s', '72');
      return u.toString();
    }
    return '';
  } catch {
    return '';
  }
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
    const out = [];
    for (const text of texts) {
      try {
        const sRes = await fetch(
          'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-CN&dt=t&q=' +
            encodeURIComponent(text),
          {
            headers: { 'User-Agent': 'Mozilla/5.0 AGY-Dock-Sync/1.0' },
            signal: AbortSignal.timeout(10000),
          },
        );
        if (!sRes.ok) {
          out.push('');
          continue;
        }
        const sData = await sRes.json();
        const sText = Array.isArray(sData?.[0])
          ? sData[0].map((seg) => (Array.isArray(seg) ? String(seg[0] || '') : '')).join('')
          : '';
        out.push(cleanText(sText, 240));
      } catch {
        out.push('');
      }
    }
    return out;
  }
  return parts.map((p) => cleanText(p, 240));
}

async function translateDescriptionsIncrementally(skills, existingById) {
  const pending = [];
  for (const sk of skills) {
    if (sk.descriptionZh) continue;
    const prev = existingById.get(sk.id.toLowerCase());
    if (prev && prev.description === sk.description && prev.descriptionZh) {
      sk.descriptionZh = prev.descriptionZh;
      continue;
    }
    if (sk.description && /[A-Za-z]/.test(sk.description)) {
      pending.push(sk);
    }
  }
  if (pending.length === 0) {
    console.log('[skill-sync] 全部中文简介已命中缓存，无需新增翻译');
    return 0;
  }
  console.log(`[skill-sync] 需要新增中文翻译：${pending.length} 条`);
  const CHUNK_SIZE = 8;
  let translated = 0;
  for (let i = 0; i < pending.length; i += CHUNK_SIZE) {
    const chunk = pending.slice(i, i + CHUNK_SIZE);
    if (i > 0) await new Promise((r) => setTimeout(r, 600));
    try {
      const results = await translateBatchViaGtx(chunk.map((s) => s.description));
      chunk.forEach((s, idx) => {
        if (results[idx]) {
          s.descriptionZh = results[idx];
          translated += 1;
        }
      });
    } catch (err) {
      console.warn('[skill-sync] 批次翻译失败，保留英文简介:', err instanceof Error ? err.message : String(err));
    }
  }
  return translated;
}

function loadJsonSafe(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    // ignore corrupt cache
  }
  return fallback;
}

function writeJsonAtomic(filePath, data) {
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

async function collectSkillsFromRepo(spec, headers) {
  const meta = await fetchJsonWithRetry(`https://api.github.com/repos/${spec.repo}`, headers);
  const branch = String(meta.default_branch || 'main');
  const stars = Number.isFinite(Number(meta.stargazers_count))
    ? Math.max(0, Math.floor(Number(meta.stargazers_count)))
    : 0;
  const iconUrl = normalizeAvatarUrl(meta.owner?.avatar_url || '');
  const updatedAt = cleanText(meta.pushed_at || meta.updated_at || '', 40);
  const repoLicense = cleanText(meta.license?.spdx_id || meta.license?.name || '', 60);

  const tree = await fetchJsonWithRetry(
    `https://api.github.com/repos/${spec.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    headers,
  );
  const blobs = (tree.tree || []).filter((item) => item.type === 'blob' && typeof item.path === 'string');

  const skillMdEntries = blobs.filter((b) => {
    if (!/(^|\/)SKILL\.md$/i.test(b.path)) return false;
    if (!spec.includePrefixes.some((p) => b.path.startsWith(p))) return false;
    const segments = b.path.split('/');
    if (spec.excludeSegments.some((ex) => segments.includes(ex))) return false;
    return true;
  });

  const accepted = [];
  const skipped = [];

  for (const entry of skillMdEntries) {
    const dirPath = entry.path.slice(0, entry.path.lastIndexOf('/'));
    const slug = dirPath.split('/').pop() || '';
    if (!slug || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(slug)) continue;

    const dirPrefix = `${dirPath}/`;
    const dirFiles = blobs
      .filter((b) => b.path.startsWith(dirPrefix) && (b.size ?? 0) <= 2 * 1024 * 1024)
      .map((b) => b.path.slice(dirPrefix.length))
      .filter((rel) => rel && !rel.startsWith('.') && !rel.includes('..'))
      .sort();

    const rawUrl = `https://raw.githubusercontent.com/${spec.repo}/${encodeURIComponent(branch)}/${entry.path}`;
    let mdText = '';
    try {
      mdText = await fetchTextWithRetry(rawUrl);
    } catch (err) {
      skipped.push({ slug, reason: `读取 SKILL.md 失败: ${err.message}` });
      continue;
    }

    const parsed = parseSkillFrontmatter(mdText);
    const check = checkAntigravityCompatibility({
      slug,
      name: parsed.name,
      description: parsed.description,
      body: parsed.body,
      files: dirFiles,
    });
    if (!check.compatible) {
      skipped.push({ slug, reason: check.reason });
      continue;
    }

    const id = `${spec.repo}/${slug}`;
    const categories = classifySkill({
      slug,
      name: parsed.name,
      description: parsed.description,
      vendor: spec.vendor,
    });

    accepted.push({
      id,
      dirName: slug.toLowerCase(),
      name: parsed.name || slug,
      nameZh: '',
      description: parsed.description,
      descriptionZh: '',
      author: spec.vendor,
      repo: spec.repo,
      branch,
      repoPath: dirPath,
      homepage: `https://github.com/${spec.repo}/tree/${encodeURIComponent(branch)}/${dirPath}`,
      stars,
      iconUrl,
      license: parsed.license || repoLicense,
      updatedAt,
      tier: 'official',
      categories,
      hasScripts: check.hasScripts,
      readyToUse: check.readyToUse,
      fileCount: dirFiles.length,
      files: dirFiles,
    });
  }

  console.log(
    `[skill-sync] ${spec.repo}: 收录 ${accepted.length} 个，体检筛除 ${skipped.length} 个` +
      (skipped.length > 0 ? ` (${skipped.map((x) => `${x.slug}:${x.reason}`).join('; ')})` : ''),
  );
  return accepted;
}

async function main() {
  const existingCatalog = loadJsonSafe(CATALOG_FILE, { skills: [] });
  const existingById = new Map();
  for (const s of existingCatalog.skills || []) {
    if (s?.id) existingById.set(String(s.id).toLowerCase(), s);
  }

  const overridesDoc = loadJsonSafe(OVERRIDES_FILE, { overrides: {} });
  const overridesMap = new Map();
  for (const [key, val] of Object.entries(overridesDoc.overrides || {})) {
    overridesMap.set(key.toLowerCase(), val);
  }

  const headers = buildGithubHeaders();
  const deduped = new Map();

  for (const spec of OFFICIAL_SKILL_REPOS) {
    try {
      const items = await collectSkillsFromRepo(spec, headers);
      for (const item of items) {
        // Deduplicate by dirName (higher-priority official repo wins)
        const dirKey = item.dirName.toLowerCase();
        if (!deduped.has(dirKey)) {
          deduped.set(dirKey, item);
        }
      }
    } catch (err) {
      console.error(`[skill-sync] 拉取 ${spec.repo} 失败:`, err instanceof Error ? err.message : String(err));
    }
  }

  const skills = Array.from(deduped.values());

  // Apply manual overrides
  for (const sk of skills) {
    const ov = overridesMap.get(sk.id.toLowerCase());
    if (ov && typeof ov === 'object') {
      if (typeof ov.nameZh === 'string' && ov.nameZh.trim()) sk.nameZh = ov.nameZh.trim();
      if (typeof ov.descriptionZh === 'string' && ov.descriptionZh.trim()) {
        sk.descriptionZh = ov.descriptionZh.trim();
      }
      if (Array.isArray(ov.categories)) {
        const cleanCats = normalizeSkillCategories(ov.categories);
        if (cleanCats.length > 0) sk.categories = cleanCats;
      }
    }
  }

  await translateDescriptionsIncrementally(skills, existingById);

  skills.sort((a, b) => (b.stars - a.stars) || a.name.localeCompare(b.name));

  const translatedCount = skills.filter((s) => Boolean(s.descriptionZh)).length;
  const catalog = {
    schemaVersion: 1,
    source: 'official-vendor-skills',
    updatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    totalCount: skills.length,
    officialCount: skills.length,
    thirdPartyCount: 0,
    skills,
  };

  writeJsonAtomic(CATALOG_FILE, catalog);
  const sizeKb = (fs.statSync(CATALOG_FILE).size / 1024).toFixed(1);
  console.log(
    `[skill-sync] 完成！共写入 ${skills.length} 个官方大厂通用 Skill（已汉化 ${translatedCount} 条），大小 ${sizeKb} KB -> ${CATALOG_FILE}`,
  );
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((err) => {
    console.error('[skill-sync] 同步失败:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
