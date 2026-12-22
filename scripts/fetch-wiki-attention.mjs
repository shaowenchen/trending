#!/usr/bin/env node
/**
 * Wikipedia AI-article attention snapshot — `web/public/assets/data/wiki-attention.json`.
 *
 * ## What this board is (unlike any other board on the site)
 * Every other board measures **tech-circle heat**: model downloads, eval scores, token usage, GitHub stars.
 * This one measures **general-public attention** — how many people actually opened a given AI article today.
 * A ChatGPT article with 56k views and its HN score today are two independent things.
 *
 * ## Why it must be snapshotted
 * Wikimedia's pageviews API **does** have CORS (measured `access-control-allow-origin: *`),
 * but two reasons force build-time only:
 *   1. It requires a User-Agent **with contact info**, and a browser can't send a custom UA
 *      (`User-Agent` is a forbidden header; can't be set in fetch);
 *   2. Requests without a UA measured **403**, so the direct-browser route is dead.
 *
 * ## Two endpoints used together
 *   · `.../metrics/pageviews/top/<proj>/all-access/<Y>/<M>/<D>` — each language's
 *     **daily top1000** (one request, ~55KB). Gives absolute views but **no history**,
 *     so "how much it rose" has to be computed with the next endpoint.
 *   · `.../metrics/pageviews/per-article/<proj>/all-access/user/<article>/daily/<from>/<to>`
 *     — per-article daily series. Fetched only for our **AI articles** (about a dozen), to compute the 7-day trend.
 *
 * ## Why fetch per language (rather than only English)
 * "AI attention" is a different thing in different languages: Chinese Wikipedia watches Claude / "Artificial intelligence",
 * Japanese watches Anthropic. Taking only en would drop the non-English world's attention wholesale.
 * `PROJECTS` is those 8 languages — one request each, 9 total (including the retry mentioned below).
 *
 * ## Scope (don't invent numbers)
 *   · `views` is **yesterday's** (UTC) absolute views — pageviews data is complete only T+1,
 *     today's can't be fetched (measured 404);
 *   · `trend` is the ratio "last 7-day average ÷ previous 7-day average", given only when **both sides have data**,
 *     otherwise null (the page shows "—", not 0, and no made-up 1.0);
 *   · the article whitelist `AI_ARTICLES` is **written per language**: Wikipedia article names aren't universal
 *     (Chinese and Japanese each have a localized title; Russian is Cyrillic),
 *     and guessing cross-language correspondences would surely be wrong, so they are listed one by one.
 *
 * ## Failure semantics
 * A language that can't be fetched → skip it (others proceed); only when **all** fail does it exit non-zero and write nothing,
 * keeping the old snapshot as-is. On partial success the snapshot records `skipped` faithfully, and the page names the missing languages.
 *
 * ## Run manually
 *   npm run snap:wiki
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

const OUT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data/wiki-attention.json'
);

/**
 * Wikimedia requires a UA with contact info — this is not politeness, it is a **hard requirement**:
 * without one it returns 403 (measured). So the contact info here is real.
 */
const UA = 'trend-snapshot/1.0 (https://github.com/shaowenchen/trending; mail@chenshaowen.com)';

const API = 'https://wikimedia.org/api/rest_v1/metrics/pageviews';

/**
 * Which languages to fetch. Order = snapshot order = the order of the page's group dropdown (English first, largest volume).
 * These 8 were measured to **all have a top1000 and AI article hits** (other languages either have little data
 * or what hit was irrelevant).
 */
export const PROJECTS = [
  'en.wikipedia',
  'zh.wikipedia',
  'ja.wikipedia',
  'de.wikipedia',
  'fr.wikipedia',
  'es.wikipedia',
  'ru.wikipedia',
  'ko.wikipedia',
];

/**
 * Per-language AI article whitelist — **the 7-day trend is computed only for these** (a trend needs one more request,
 * can't be done for all of top1000). They are also one of the signals for "what counts as AI", see `isAiArticle`.
 *
 * ★ Listed by hand per language, no cross-language mapping: Wikipedia article names aren't universal, guessing mappings is always wrong.
 * If a language has no corresponding article (e.g. Korean Wikipedia has no standalone large-model article), don't list it —
 * one fewer is better than listing a nonexistent article (the latter makes the trend query spin on nothing).
 */
export const AI_ARTICLES = {
  'en.wikipedia': ['ChatGPT', 'Artificial_intelligence', 'OpenAI', 'Anthropic', 'Claude_(language_model)', 'Gemini_(chatbot)', 'DeepSeek', 'Large_language_model'],
  'zh.wikipedia': ['ChatGPT', '人工智能', 'OpenAI', 'Anthropic', 'Claude_(语言模型)', 'DeepSeek', '大型语言模型', '生成式人工智慧'],
  'ja.wikipedia': ['ChatGPT', '人工知能', 'OpenAI', 'Anthropic', '大規模言語モデル'],
  'de.wikipedia': ['ChatGPT', 'Künstliche_Intelligenz', 'OpenAI', 'Anthropic', 'Großes_Sprachmodell'],
  'fr.wikipedia': ['ChatGPT', 'Intelligence_artificielle', 'OpenAI', 'Anthropic', 'Grand_modèle_de_langage'],
  'es.wikipedia': ['ChatGPT', 'Inteligencia_artificial', 'OpenAI', 'Anthropic', 'Modelo_grande_de_lenguaje'],
  'ru.wikipedia': ['ChatGPT', 'Искусственный_интеллект', 'OpenAI', 'Anthropic', 'Большая_языковая_модель'],
  'ko.wikipedia': ['ChatGPT', '인공지능', 'OpenAI', 'Anthropic', '거대 언어 모델'],
};

/**
 * For non-whitelisted articles, titles hitting these roots also count as AI (each language has its own root list).
 *
 * ★ Why **roots** rather than whole words: Wikipedia article names inflect words (Intelligence /
 * Inteligencia / Искусственный), and whole-word matching would miss most.
 * ★ Why **word boundaries**: `Mai_68` (French May events) contains "ai", and `Claude_Nougaro`
 * (a French singer) is a person's name — both were measured in the fr board, and both were misjudged by naive substring matching.
 */
const AI_ROOTS = [
    // Latin / English-French-German-Spanish
  'intelligen', 'chatgpt', 'openai', 'anthropic', 'claude_(', 'gemini_(', 'deepseek',
  'llama', 'machine_learning', 'neural_net', 'large_language', 'generative_ai',
    // Chinese
  '人工智能', '大模型', '生成式', '深度学习', '大語言模型', '大型語言模型',
    // Japanese
  '人工知能', '大規模言語', '生成ai',
    // Russian / Korean
  'искусственн', 'нейронн', '인공지능', '거대언어', '언어모델',
];

/** Known **false positives** (actually encountered in testing): root hits that are not actually AI. Excluded one by one. */
const AI_EXCLUDE = [
  'Claude_Nougaro',              // fr: French singer Claude Nougaro (the claude outside "claude_(")
  'Claude_Monet',                  // painter
  'Claude_Debussy',              // composer
  'Mai_68',                              // fr: the May events ("ai" substring)
    // ru: the standalone adjective "Искусственный" ("artificial") with no noun — it was indeed in the board,
  // but clicking it shows a disambiguation page, not an AI topic. Excluded by **exact equality**,
  // so "Искусственный_интеллект" isn't excluded along with it.
  'Искусственный',
];

/**
 * Is the title AI-related?
 *
 * Three steps, in a meaningful order:
 *   1. **Exact whitelist hit** → yes (articles we know for sure are relevant);
 *   2. **Known false positives** → no (encountered in testing: singer, painter, May events…);
 *   3. **Root match, but only before the first comma** → descriptive Wikipedia titles look like
 *      "Порнография, сгенерированная искусственным интеллектом" (pornography generated by AI) — the AI root is in
 *      the **qualifying clause after the comma**, while the topic is actually "pornography".
 *      Derivative/mention-only entries like this stay off the board; "Искусственный интеллект" and "Artificial
 *      intelligence" have their subject at the start and pass naturally.
 */
export function isAiArticle(title, project) {
  const t = String(title || '');
  if (!t) return false;
  if ((AI_ARTICLES[project] || []).includes(t)) return true;
  if (AI_EXCLUDE.includes(t)) return false;
  if (AI_EXCLUDE.some((x) => x.endsWith('_') && t.startsWith(x))) return false;
    // Only before the first comma — after the comma is a qualifying/descriptive clause, not the article's topic
  const head = t.split(',')[0];
  const low = head.toLowerCase().replace(/-/g, '_');
  return AI_ROOTS.some((r) => low.includes(r));
}

/** Turn a project name into a display name (`zh.wikipedia` → `zh`) — the page groups by it */
export function projectLabel(project) {
  return String(project || '').replace(/\.wikipedia$/, '') || '?';
}

/** YYYY/MM/DD */
const ymd = (d) => `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`;
/** YYYYMMDD (the per-article endpoint wants this format) */
const ymdCompact = (d) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;

const daysAgo = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return d; };

async function getJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return res.json();
}

/**
 * Fetch one language's **yesterday top1000** and filter for AI articles.
 * If yesterday isn't found, step back a day (data completes T+1; across time zones or upstream delay yesterday may not be complete yet).
 */
export async function fetchTop(project, { backDays = 3 } = {}) {
  let lastErr = null;
  for (let back = 1; back <= backDays; back += 1) {
    const day = daysAgo(back);
    try {
      const j = await getJson(`${API}/top/${project}/all-access/${ymd(day)}`);
      const arts = j?.items?.[0]?.articles;
      if (!Array.isArray(arts) || !arts.length) throw new Error('top 里没有 articles');
      return { date: ymd(day).replaceAll('/', '-'), articles: arts };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('top 取不到');
}

/**
 * One article's 7-day trend: last 7-day average ÷ previous 7-day average.
 * Both sides need data to give a value — a new article (no first half) returns null rather than using 0 as a denominator to invent ∞.
 */
export async function fetchTrend(project, article) {
  const from = ymdCompact(daysAgo(15));
  const to = ymdCompact(daysAgo(1));
  try {
    const j = await getJson(`${API}/per-article/${project}/all-access/user/${encodeURIComponent(article)}/daily/${from}/${to}`);
    const items = (j?.items || []).map((x) => ({ ts: String(x.timestamp).slice(0, 8), views: Number(x.views) || 0 }));
    if (items.length < 10) return null;  // Fewer than 14 days: can't compute two 7-day windows
    items.sort((a, b) => a.ts.localeCompare(b.ts));
    const recent = items.slice(-7);
    const prev = items.slice(-14, -7);
    const avg = (xs) => xs.reduce((s, x) => s + x.views, 0) / (xs.length || 1);
    const a = avg(recent);
    const b = avg(prev);
    if (!(b > 0)) return null;  // No data in the previous week → no ratio
    return { recentAvg: Math.round(a), prevAvg: Math.round(b), ratio: a / b };
  } catch {
    return null;  // A failed per-article trend doesn't affect this board (views is still a real value)
  }
}

/**
 * Flatten the per-language top results into rows.
 * `trends` is `{ '<project>|<article>': {ratio, recentAvg, prevAvg} }`,
 * queried only for whitelisted articles, so missing keys are normal (those rows have trend null).
 */
export function flattenWiki(blocks, trends = {}) {
  const out = [];
  for (const b of blocks) {
    for (const a of b.articles || []) {
      if (!isAiArticle(a.article, b.project)) continue;
      const t = trends[`${b.project}|${a.article}`] || null;
      out.push({
        project: projectLabel(b.project),
        article: String(a.article || ''),
        views: Number(a.views) || 0,
                // Board date (languages may fall on different days: if a language had no data yesterday, it stepped back a day)
        date: b.date,
        trend: t ? Number(t.ratio.toFixed(3)) : null,
        recentAvg: t ? t.recentAvg : null,
        prevAvg: t ? t.prevAvg : null,
      });
    }
  }
  return out;
}

/** Article's readable title: replace underscores with spaces, strip disambiguation parentheses */
export function wikiTitle(article) {
  return String(article || '').replaceAll('_', ' ').replace(/\s*\([^)]*\)\s*$/, '').trim();
}

/** Article address (Wikipedia URL form: underscores become spaces + encodeURI) */
export function wikiUrl(project, article) {
  const proj = String(project || '').replace(/\.wikipedia$/, '');
  const lang = proj.includes('.') ? proj.split('.')[0] : proj;
  return `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(String(article || '').replaceAll(' ', '_'))}`;
}

async function main() {
  const blocks = [];
  const skipped = [];
  for (const project of PROJECTS) {
    try {
      const top = await fetchTop(project);
      blocks.push({ project, ...top });
      console.log(`  ✓ ${project}  ${top.date}  top${top.articles.length}`);
    } catch (e) {
      skipped.push({ project: projectLabel(project), reason: String(e.message).slice(0, 120) });
      console.warn(`  ✗ ${project}  ${e.message}`);
    }
  }

  if (!blocks.length) {
    console.error('✗ 所有语种都取不到 —— 旧快照保留，不写文件');
    process.exit(1);
  }

    // Trend computed only for **whitelisted articles** (one request each). Upper bound is 8 languages × 8 articles = 64 requests,
  // but actually far less (many articles aren't in the day's top1000; filter first, then query).
  const trends = {};
  for (const b of blocks) {
    const want = (AI_ARTICLES[b.project] || []).filter((a) => (b.articles || []).some((x) => x.article === a));
    for (const article of want) {
      const t = await fetchTrend(b.project, article);
      if (t) trends[`${b.project}|${article}`] = t;
    }
  }

  const rows = flattenWiki(blocks, trends);
  if (!rows.length) {
    console.error('✗ 一个 AI 条目都没解析出来（疑似判据失效）—— 旧快照保留');
    process.exit(1);
  }

  const snapshot = {
    fetchedAt: new Date().toISOString(),
        // Each language's own data date (they may differ) — the page labels by it, not pretending it's the same "today"
    dates: [...new Set(rows.map((r) => r.date))].sort(),
    skipped,
    sources: blocks.map((b) => ({ key: projectLabel(b.project), name: projectLabel(b.project), fetchedAt: b.date, items: rows.filter((r) => r.project === projectLabel(b.project)).map((r) => ({ title: r.article, extra: '', url: wikiUrl(b.project, r.article), views: r.views, trend: r.trend })) })),
  };
  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
  await fs.writeFile(OUT_PATH, JSON.stringify(snapshot, null, 1) + '\n');
  console.log(`✓ ${blocks.length} 个语种 · 共 ${rows.length} 条 AI 词条 · 写入 ${path.relative(process.cwd(), OUT_PATH)}`);
  if (skipped.length) console.log(`  跳过：${skipped.map((s) => s.project).join(' · ')}`);
}

if (isMain) await main();
