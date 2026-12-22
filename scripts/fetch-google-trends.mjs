#!/usr/bin/env node
/**
 * Google Search Trends snapshot — `web/public/assets/data/google-trends.json`.
 *
 * ## What this board is
 * Google's official **Daily Search Trends**. It is the site's only
 * **search-engine attention** measure: other boards measure "who is using what"; this one measures
 * **"what the world is searching for right now"**. The user's requested "google keywords" is this.
 *
 * ## Why it must be snapshotted
 * Measured: `trends.google.com/trending/rss` returns **no `access-control-*`
 * headers** (and sends `cross-origin-resource-policy: same-site`) — a direct browser fetch is always blocked.
 * So it follows the same path as GitHub Trending: fetch at build time → write JSON → the page reads the snapshot.
 *
 * ## Three facts about the endpoint (measured)
 *   · `?geo=<region code>` gets that region's daily chart, **10 items at a time** (Google only gives 10);
 *   · the response is RSS 2.0, with traffic in the **namespaced tag** `<ht:approx_traffic>`
 *     (forms like `2000+` / `100K+`, a **coarse string**, not an exact number);
 *   · `geo=CN` returns **400**; for Chinese-language regions use HK / TW (their content is indeed Chinese).
 *
 * ## Relevance filtering: filter by **region language**, not by AI keywords
 * The value of this board is "what the general public is searching", and forcing AI keywords would filter out 90% of items,
 * leaving what isn't a real trend. So no AI filter; instead **one panel per region**:
 * readers switch to the region they want (the same interaction as OpenRouter's sub-views).
 * CN's absence from `REGIONS` is a fact, not an omission — the endpoint doesn't have it.
 *
 * ## Failure semantics
 * A region that can't be fetched → skip it (other regions proceed); only when **all** fail does the script exit non-zero and write nothing.
 * On partial success the snapshot records `skipped`, and the page notes which region is missing.
 *
 * ## Run manually
 *   npm run snap:trends
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

const OUT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data/google-trends.json'
);

const UA = 'trend-snapshot/1.0 (https://github.com/shaowenchen/trending; mail@chenshaowen.com)';

/**
 * Which regions to fetch. ★ Order = the switch-chip order in the panel: the ones the tech crowd watches most first,
 * then Chinese-language regions (HK/TW/SG, where readers look when they want Chinese content), finally other major regions.
 *
 * ★ **No CN**: `geo=CN` measures 400 — Google Trends has no mainland China region.
 * Rather than forcing one (which can't be made up), say clearly in the panel note that mainland China has no such region.
 */
export const REGIONS = [
  { code: 'US', label: '美国' },
  { code: 'GB', label: '英国' },
  { code: 'JP', label: '日本' },
  { code: 'HK', label: '中国香港' },
  { code: 'TW', label: '中国台湾' },
  { code: 'SG', label: '新加坡' },
  { code: 'DE', label: '德国' },
  { code: 'FR', label: '法国' },
  { code: 'IN', label: '印度' },
  { code: 'KR', label: '韩国' },
];

const MIN_REGIONS = 3;  // Below this count = structure changed / rate limited; refuse to produce
const MIN_ITEMS = 3;      // A region below this count gets dropped

/** RSS entity restoration (Google titles contain &amp; / &#39;) */
function unescapeXml(s) {
  return String(s)
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

/**
 * Parse the Google Trends RSS.
 *
 * ★ Hand-written regex instead of an XML library: this site has zero dependencies, and this feed's shape is very simple
 * (flat items, no nesting, CDATA not even necessarily used). `ainews.test.js` already has a
 * similar RSS/Atom parser; this is its minimal subset for **this** feed.
 * If upstream changes, the `MIN_ITEMS` / `MIN_REGIONS` gates make the script exit non-zero
 * rather than silently producing an empty snapshot.
 */
export function parseTrendsRss(xml, region) {
  const items = [];
  for (const m of String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const body = m[1];
    const pick = (re) => {
      const mm = body.match(re);
      return mm ? unescapeXml(mm[1].trim()) : '';
    };
    const title = pick(/<title>([\s\S]*?)<\/title>/);
    if (!title) continue;
        // Traffic: '2000+' / '100K+' — upstream gives only this granularity, **keep the original text**;
    // parsing it into a number would fake precision (we only know "at least 2000")
    const traffic = pick(/<ht:approx_traffic>([\s\S]*?)<\/ht:approx_traffic>/);
    const pubDate = pick(/<pubDate>([\s\S]*?)<\/pubDate>/);
    const picture = pick(/<ht:picture>([\s\S]*?)<\/ht:picture>/);
        // Related news: take the first one, giving each item a "where to click to read more" landing point
    const newsTitle = pick(/<ht:news_item_title>([\s\S]*?)<\/ht:news_item_title>/);
    const newsUrl = pick(/<ht:news_item_url>([\s\S]*?)<\/ht:news_item_url>/);
    const newsSource = pick(/<ht:news_item_source>([\s\S]*?)<\/ht:news_item_source>/);
    items.push({
      title,
      traffic,
      pubDate,
      picture,
      newsTitle,
      newsUrl,
      newsSource,
      region,
      rank: items.length + 1,
    });
  }
  return items;
}

async function fetchRegion(region) {
  const url = `https://trends.google.com/trending/rss?geo=${encodeURIComponent(region)}`;
  const res = await fetch(url, {
    headers: { accept: 'application/rss+xml, application/xml, text/xml', 'user-agent': UA },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const items = parseTrendsRss(await res.text(), region);
  if (items.length < MIN_ITEMS) throw new Error(`只解析出 ${items.length} 条`);
  return items;
}

async function main() {
  const blocks = [];
  const skipped = [];
  for (const { code, label } of REGIONS) {
    try {
      const items = await fetchRegion(code);
      blocks.push({ region: code, label, items });
      console.log(`  ✓ ${code} ${label}  ${items.length} 条 · 榜首「${items[0].title.slice(0, 30)}」`);
    } catch (e) {
      skipped.push({ region: code, label, reason: String(e.message).slice(0, 80) });
      console.warn(`  ✗ ${code} ${label}  ${e.message}`);
    }
  }

  if (blocks.length < MIN_REGIONS) {
    console.error(`✗ 只取到 ${blocks.length} 个区域（< ${MIN_REGIONS}）—— 旧快照保留，不写文件`);
    process.exit(1);
  }

  const snapshot = {
    fetchedAt: new Date().toISOString(),
    skipped,
        // Same shape as other snapshots (sources/items); the page can use the same flattening logic
    sources: blocks.map((b) => ({
      key: b.region,
      name: b.label,
      fetchedAt: b.items[0]?.pubDate ? new Date(b.items[0].pubDate).toISOString() : new Date().toISOString(),
      items: b.items.map((it) => ({
        title: it.title,
                // No item-level URL (the feed's <link> is the feed itself) — use "search for this term" as the landing point,
        // which is what readers actually want to do when they click
        url: `https://trends.google.com/trends/explore?q=${encodeURIComponent(it.title)}&geo=${encodeURIComponent(b.region)}`,
        extra: it.traffic,
        newsTitle: it.newsTitle,
        newsUrl: it.newsUrl,
        newsSource: it.newsSource,
      })),
    })),
  };
  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
  await fs.writeFile(OUT_PATH, JSON.stringify(snapshot, null, 1) + '\n');
  const total = blocks.reduce((n, b) => n + b.items.length, 0);
  console.log(`✓ ${blocks.length} 个区域 · 共 ${total} 条 · 写入 ${path.relative(process.cwd(), OUT_PATH)}`);
  if (skipped.length) console.log(`  跳过：${skipped.map((s) => s.region).join(' · ')}`);
}

if (isMain) await main();
