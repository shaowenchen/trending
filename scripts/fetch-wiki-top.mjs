#!/usr/bin/env node
/**
 * Wikipedia "global hot terms" snapshot — `web/public/assets/data/wiki-top.json`.
 *
 * ## Division of labor with the site's `wikiAttention`
 * `wikiAttention` is views of **hand-picked AI articles** (answers "how much is this AI article read").
 * This one is **Wikipedia's official daily all-site read top** (answers "what the world is looking up right now") — the former is
 * a topic slice, the latter a panorama of general attention. Both share one upstream, but the measures differ completely.
 *
 * ## Data path
 * `wikimedia.org/api/rest_v1/metrics/pageviews/top/{zh,en}.wikipedia/all-access/{Y}/{M}/{D}`
 * measured `access-control-allow-origin: *` → the browser can fetch directly (`trend.js` prefers a direct fetch);
 * this snapshot is a fallback.
 *   · Fetch **the previous UTC day** (today's data isn't finalized yet);
 *   · take the top 20 each for zh and en, merge into one panel, each item with a language label.
 *
 * ## Filtering
 * Wikipedia's top board is mixed with many non-article pages: `Main_Page`, `Special:*`, `Wikipedia:*`,
 * `Portal:*`, `File:*`, `Help:*`, and the main page in each language's spelling (e.g. the localized Wikipedia: main page).
 * These aren't "what people are looking up" and are all removed.
 *
 * ## Failure semantics
 * One language fails → skip it and record skipped; both languages fail → non-zero exit, no file written.
 *
 * ## Run manually
 *   npm run snap:wiki-top
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

const OUT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data/wiki-top.json'
);
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 trend-snapshot/1.0';
const PER_LANG = 20;
const MIN_TOTAL = 5;

/** The two languages, zh and en (order = the order in the panel) */
export const WIKI_TOP_LANGS = [
  { code: 'zh', label: '中文维基' },
  { code: 'en', label: '英文维基' },
];

/** Non-article pages: navigation, special, namespace pages, and the various main-page spellings */
const SKIP_RE =
  /^(Main_Page|Special:|Wikipedia:|Portal:|File:|Help:|Template:|Category:|Talk:|User:|MediaWiki:|Draft:|Module:|Book:|TimedText:)/;

/** Determine whether an item is a "real article" (exported for tests) */
export function isArticleTitle(title) {
  const t = String(title ?? '').trim();
  if (!t) return false;
  if (SKIP_RE.test(t)) return false;
    // Main-page spellings across languages: the localized Wikipedia: variants (Chinese, Japanese, Russian, ...)
  if (/^(首页|首頁|メインページ|대문|Заглавная_страница|Hauptseite|Portada|Accueil)$/.test(t)) return false;
  return t.includes('_') || t.length > 1;  // Single-word titles also count (e.g. "Python")
}

/** Upstream response → standard entries (exported for tests) */
export function normalizeWikiTop(json, langLabel, limit = PER_LANG) {
  const items = json?.items?.[0]?.articles;
  const rows = Array.isArray(items) ? items : [];
  return rows
    .filter((a) => isArticleTitle(a?.article))
    .slice(0, limit)
    .map((a) => ({
      title: String(a.article).replace(/_/g, ' '),
      views: Number.isFinite(Number(a.views)) ? Number(a.views) : null,
      lang: langLabel,
      url: `https://${a.article ? '' : ''}`,  // Filled in by the caller per language
      article: String(a.article),
    }));
}

function ymd(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())}`;
}

/**
 * Wikimedia pageviews' finalization delay measured at **T+2** (T-1 often returns 404 "we either do not
 * have data for those date(s)"), not the T+1 a comment earlier assumed. Step back day by day to a day with data,
 * at most RETRY_DAYS days, so the whole workflow doesn't go red just because one day's data isn't finalized.
 */
const RETRY_DAYS = 3;

async function fetchDay(code, day) {
  const url = `https://wikimedia.org/api/rest_v1/metrics/pageviews/top/${code}.wikipedia/all-access/${day}`;
  const res = await fetch(url, {
    headers: { accept: 'application/json', 'user-agent': UA },
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function main() {
  const blocks = [];
  const skipped = [];
  let day = '';
  for (const { code, label } of WIKI_TOP_LANGS) {
    let rows = null;
    let lastErr = null;
    for (let offset = 1; offset <= RETRY_DAYS; offset++) {
      const cand = ymd(new Date(Date.now() - offset * 24 * 3600 * 1000));
      try {
        const json = await fetchDay(code, cand);
        const parsed = normalizeWikiTop(json, label);
        if (!parsed.length) throw new Error('过滤后 0 条');
        rows = parsed;
        if (cand !== day) {
          if (!day) day = cand;
          else console.warn(`  ! ${label} 与其他语种日期不同（${cand} vs ${day}）`);
        }
        console.log(`  · ${label} 使用 ${cand} 的数据（回退 ${offset} 天）`);
        break;
      } catch (e) {
        lastErr = e;
                // Only a 404 (that day not finalized) is worth stepping back for; other errors abandon that language directly
        if (e.status && e.status !== 404) break;
      }
    }
    if (rows) {
            // Article addresses are assembled per language (spaces in the title go back to underscores)
      for (const r of rows) {
        r.url = `https://${code}.wikipedia.org/wiki/${encodeURIComponent(r.article)}`;
        r.project = code;
      }
      blocks.push({ key: code, name: label, items: rows });
      console.log(`  ✓ ${label}  ${rows.length} 条 · 榜首「${rows[0].title}」${rows[0].views} 次`);
    } else {
      skipped.push({ key: code, name: label, reason: String(lastErr?.message || 'unknown').slice(0, 80) });
      console.warn(`  ✗ ${label}  ${lastErr?.message}`);
    }
  }
  const total = blocks.reduce((n, b) => n + b.items.length, 0);
  if (total < MIN_TOTAL) {
    console.error(`✗ 只取到 ${total} 条（< ${MIN_TOTAL}）—— 旧快照保留，不写文件`);
    process.exit(1);
  }
  const snapshot = {
    fetchedAt: new Date().toISOString(),
    date: day,
    skipped,
        // Same shape as other multi-source snapshots on the site (sources/items); the page uses the same flattening function
    sources: blocks.map((b) => ({ key: b.key, name: b.name, fetchedAt: new Date().toISOString(), items: b.items })),
  };
  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
  await fs.writeFile(OUT_PATH, JSON.stringify(snapshot, null, 1) + '\n');
  console.log(`✓ ${blocks.length} 个语种 · 共 ${total} 条 · 数据日期 ${day} · 写入 ${path.relative(process.cwd(), OUT_PATH)}`);
}

if (isMain) await main();
