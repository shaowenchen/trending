#!/usr/bin/env node
/**
 * AI news snapshot — 8 sources → `web/public/assets/data/ai-news.json`.
 *
 * ## Sources and shape (all tested 2026-10-01)
 *   · Hacker News · AI   hn.algolia.com/api/v1/search (query=AI OR LLM OR GPT,
 *                        points>50, last 7 days; CORS actually works, but snapshotted anyway for consistency)
 *   · dev.to · AI        dev.to/api/articles?tag=ai&top=7 (high heat in the last 7 days)
 *   · TechCrunch · AI    RSS (no CORS → build-time fetch only)
 *   · The Verge · AI     RSS (same)
 *   · Latent Space       substack RSS (same)
 *   · Interconnects      substack RSS (same)
 *   · arXiv · cs.AI      Atom (latest submissions)
 *   · lobste.rs · AI     /t/ai.json (ai tag subscription; the ai tag is sparse in the top list, so a subscription is more reliable)
 *
 * ## Failure semantics (same discipline as ghTrending)
 * **Per-source independence**: if a source can't be fetched/parsed today → keep that source's **previous** block
 * (its old fetchedAt preserved as-is), while other sources update as usual. Only when all sources fail does the script exit non-zero
 * (no commit; the old file is left untouched). The page notes "oldest source fetched at …" so readers can see how
 * old the oldest block is — no faking freshness.
 *
 * ## Run manually
 *   npm run snap:ai-news
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Only runs the main flow when "run directly" — importing the parsers in tests must not trigger fetching */
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

const OUT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data/ai-news.json'
);
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 trend-snapshot/1.0';
const FETCH_TIMEOUT_MS = 25000;
const PER_SOURCE_GAP_MS = 600;  // Different hosts are also handled one at a time: snapshots are a once-a-day job, a few hundred milliseconds don't matter
 // Max entries kept per source (keeps snapshot size in check while the page still has enough information)
const LIMIT = 20;  // Max entries kept per source (keeps snapshot size in check while the page still has enough information)

/* ---------------- Parsers (exported for tests; all written against real responses) ---------------- */

const stripCdata = (s) => String(s ?? '').replace(/^\s*<!\[CDATA\[/, '').replace(/\]\]>\s*$/, '').trim();

/**
 * Restore XML entities (`&amp;` must come last, or `&amp;lt;` gets wrongly split into `&lt;`).
 * Without restoring, page titles would show a literal "&amp;" — the CDATA
 * assertion in the snapshot tests targets exactly this.
 */
const unescapeXml = (s) =>
  String(s ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
/** Fold newlines and runs of whitespace in titles (arXiv titles are wrapped across lines) */
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** RSS 2.0 (TechCrunch / The Verge / substack family) → [{title, url, time, author}] */
export function parseRssItems(xml, limit = LIMIT) {
  const out = [];
  const items = String(xml || '').match(/<item[\s>][\s\S]*?<\/item>/g) || [];
  for (const it of items.slice(0, limit)) {
    const title = oneLine(unescapeXml(stripCdata(/<title>([\s\S]*?)<\/title>/.exec(it)?.[1])));
    const url = stripCdata(/<link>([\s\S]*?)<\/link>/.exec(it)?.[1]);
    if (!title || !url) continue;
    out.push({
      title,
      url,
      time: stripCdata(/<pubDate>([\s\S]*?)<\/pubDate>/.exec(it)?.[1]) || '',
      author: oneLine(unescapeXml(stripCdata(/<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/.exec(it)?.[1] || ''))),
    });
  }
  return out;
}

/**
 * Atom (arXiv / The Verge) → [{title, url, time, author}].
 * Prefer `<link href>` for the link (Verge's `<id>` is a tag URI like `tag:theverge.com,…`,
 * not an openable address); fall back to `<id>` when there is no link (arXiv's id happens to be its abs page).
 */
export function parseAtomEntries(xml, limit = LIMIT) {
  const out = [];
  const entries = String(xml || '').match(/<entry>([\s\S]*?)<\/entry>/g) || [];
  for (const e of entries.slice(0, limit)) {
    const title = oneLine(unescapeXml(stripCdata(/<title[^>]*>([\s\S]*?)<\/title>/.exec(e)?.[1])));
    const url =
      stripCdata(/<link[^>]*href="([^"]+)"[^>]*\/>?/.exec(e)?.[1]) ||
      stripCdata(/<id>([\s\S]*?)<\/id>/.exec(e)?.[1]);
    if (!title || !url) continue;
    out.push({
      title,
      url,
      time:
        stripCdata(/<published>([\s\S]*?)<\/published>/.exec(e)?.[1]) ||
        stripCdata(/<updated>([\s\S]*?)<\/updated>/.exec(e)?.[1]) ||
        '',
      author: oneLine(unescapeXml(stripCdata(/<name>([\s\S]*?)<\/name>/.exec(e)?.[1] || ''))),
    });
  }
  return out;
}

/** HN Algolia hit → standard entry (link points to the HN discussion page, where the comments and context are) */
export function normalizeHn(json, limit = LIMIT) {
  return (json?.hits || []).slice(0, limit).map((h) => ({
    title: String(h.title || ''),
    url: h.objectID ? `https://news.ycombinator.com/item?id=${h.objectID}` : '',
    time: String(h.created_at || ''),
    score: Number.isFinite(Number(h.points)) ? Number(h.points) : null,
    author: String(h.author || ''),
  })).filter((x) => x.title && x.url);
}

/** dev.to article → standard entry (score uses positive_reactions_count) */
export function normalizeDevTo(json, limit = LIMIT) {
  return (Array.isArray(json) ? json : []).slice(0, limit).map((a) => ({
    title: String(a.title || ''),
    url: String(a.url || ''),
    time: String(a.published_at || ''),
    score: Number.isFinite(Number(a.positive_reactions_count)) ? Number(a.positive_reactions_count) : null,
    author: String(a.user?.username || ''),
  })).filter((x) => x.title && x.url);
}

/** lobste.rs (/t/ai.json) → standard entry (falls back to the site page when the external link is missing) */
export function normalizeLobsters(json, limit = LIMIT) {
  return (Array.isArray(json) ? json : []).slice(0, limit).map((x) => ({
    title: String(x.title || ''),
    url: String(x.url || x.short_id_url || ''),
    time: String(x.created_at || ''),
    score: Number.isFinite(Number(x.score)) ? Number(x.score) : null,
    author: String(x.submitter_user?.username || ''),
  })).filter((x) => x.title && x.url);
}

/* ---------------- Source list ---------------- */

/**
 * HN query: **time descending** + points>10.
 * Why not "last 7 days + points>50": in testing a particular week could have none at all (AI hit rate
 * ~1 per week at 50 points) — an empty window makes the source absent all day. Taking by time order with a 10-point quality floor
 * keeps results always fresh and never empty.
 */
const HN_URL = () => {
  const q = encodeURIComponent('AI OR LLM OR GPT');
  return `https://hn.algolia.com/api/v1/search_by_date?query=${q}&tags=story&numericFilters=points%3E10&hitsPerPage=${LIMIT}`;
};

export const NEWS_SOURCES = [
  { key: 'hn', name: 'Hacker News · AI', url: HN_URL(), kind: 'hn' },
  { key: 'devto', name: 'dev.to · AI', url: `https://dev.to/api/articles?tag=ai&top=7&per_page=${LIMIT}`, kind: 'devto' },
  { key: 'techcrunch', name: 'TechCrunch · AI', url: 'https://techcrunch.com/category/artificial-intelligence/feed/', kind: 'rss' },
  { key: 'theverge', name: 'The Verge · AI', url: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml', kind: 'atom' },
  { key: 'latentspace', name: 'Latent Space', url: 'https://www.latent.space/feed', kind: 'rss' },
  { key: 'interconnects', name: 'Interconnects', url: 'https://www.interconnects.ai/feed', kind: 'rss' },
  {
    key: 'arxiv',
    name: 'arXiv · cs.AI',
    url: `https://export.arxiv.org/api/query?search_query=cat:cs.AI&sortBy=submittedDate&sortOrder=descending&max_results=${LIMIT}`,
    kind: 'atom',
  },
  { key: 'lobsters', name: 'lobste.rs · AI', url: 'https://lobste.rs/t/ai.json', kind: 'lobsters' },
    // ── Chinese AI / tech media (added 2026-10-22) ──
  // The first 8 sources are all English (HN / dev.to / TechCrunch / Verge / two Substacks / arXiv /
  // lobste.rs), so Chinese readers see no native-language first-hand reporting on this board — add three.
  // All three use standard RSS 2.0 (`<item>`) and share parseRssItems; no new parser needed.
  { key: 'qbitai', name: '量子位', url: 'https://www.qbitai.com/feed', kind: 'rss' },
  { key: 'infoq', name: 'InfoQ 中文', url: 'https://www.infoq.cn/feed', kind: 'rss' },
  { key: 'sspai', name: '少数派', url: 'https://sspai.com/feed', kind: 'rss' },
];

async function fetchOnce(src) {
  const res = await fetch(src.url, {
    headers: {
      accept:
        src.kind === 'rss' || src.kind === 'atom'
          ? 'application/xml, application/rss+xml, text/xml, */*'
          : 'application/json',
            // ★ Chinese sites (QbitAI / InfoQ) return **200 + an empty body** for requests with no UA —
      //   no error, 0 items parsed, easily mistaken for "this source has no content". Send a browser UA uniformly.
      'user-agent': UA,
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  switch (src.kind) {
    case 'hn':
      return normalizeHn(JSON.parse(text));
    case 'devto':
      return normalizeDevTo(JSON.parse(text));
    case 'lobsters':
      return normalizeLobsters(JSON.parse(text));
    case 'rss':
      return parseRssItems(text);
    case 'atom':
      return parseAtomEntries(text);
    default:
      throw new Error(`unknown kind ${src.kind}`);
  }
}

/** One retry: transient glitches (dropped connection / a brief rate limit) account for most failures; wait 2s and try again */
async function fetchSource(src) {
  try {
    return await fetchOnce(src);
  } catch (e) {
    await new Promise((r) => setTimeout(r, 2000));
    return await fetchOnce(src);
  }
}

/* ---------------- Main flow: update per source + keep old on failure ---------------- */

async function readOldSnapshot() {
  try {
    return JSON.parse(await fs.readFile(OUT_PATH, 'utf8'));
  } catch {
    return null;  // First run: no old snapshot
  }
}

async function main() {
  const old = await readOldSnapshot();
  const oldBlocks = new Map((old?.sources || []).map((s) => [s.key, s]));

  const sources = [];
  let okCount = 0;
  for (const src of NEWS_SOURCES) {
    const prev = oldBlocks.get(src.key);
    try {
      const items = await fetchSource(src);
      if (!items.length) throw new Error('解析出 0 条');
      sources.push({ key: src.key, name: src.name, fetchedAt: new Date().toISOString(), items });
      okCount += 1;
      console.log(`  ✓ ${src.name.padEnd(18)} ${items.length} 条`);
    } catch (e) {
      if (prev?.items?.length) {
                // Per-source fallback: sources that can't be fetched today keep their previous block and its old time — never fill in an empty block
        sources.push(prev);
        console.log(`  ⚠ ${src.name.padEnd(18)} 抓取失败（${e.message}）→ 保留 ${prev.items.length} 条旧快照（${prev.fetchedAt}）`);
      } else {
        console.log(`  ✗ ${src.name.padEnd(18)} 抓取失败且无旧快照可回退：${e.message}`);
      }
    }
    await new Promise((r) => setTimeout(r, PER_SOURCE_GAP_MS));
  }

  if (okCount === 0) {
    console.error('✗ 8 个来源全部失败 —— 不写文件、不提交，旧快照原样保留');
    process.exit(1);
  }

  const snapshot = {
        // File-level time = this build-time fetch moment; each source has its own fetchedAt (the page labels by the "oldest source")
    fetchedAt: new Date().toISOString(),
    sources,
  };
  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
  await fs.writeFile(OUT_PATH, JSON.stringify(snapshot, null, 1) + '\n');

  const total = sources.reduce((n, s) => n + s.items.length, 0);
  console.log(`✓ ${okCount}/${NEWS_SOURCES.length} 源更新 · 共 ${total} 条 · 写入 ${path.relative(process.cwd(), OUT_PATH)}`);
}

if (isMain) await main();
