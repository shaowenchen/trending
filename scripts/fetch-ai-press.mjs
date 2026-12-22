#!/usr/bin/env node
/**
 * AI official press snapshot — official blogs of 8 first-party sources → `web/public/assets/data/ai-press.json`.
 *
 * ## Division of labor with the aiNews panel
 *   · aiNews (fetch-ai-news.mjs): aggregator/community sources (HN, dev.to, Substack family, arXiv…)
 *   · aiPress (this script): **first-party sources** — original posts from vendors' and media outlets' official blogs
 *
 * ## Source list and testing (2026-10-01, each verified with curl + parseRssItems)
 *   · OpenAI          openai.com/news/rss.xml            200 RSS (full archive 1240 items, take first 20)
 *   · TechCrunch · AI techcrunch.com/category/…/feed/    200 RSS (19 items)
 *   · Ars Technica    arstechnica.com/ai/feed/           200 RSS (20 items)
 *   · GitHub Blog     github.blog/feed/                  200 RSS (10 items; the AI category feed 404s)
 *   · DeepMind        deepmind.google/blog/rss.xml       200 RSS (100 items, single-line XML)
 *   · Microsoft Research  microsoft.com/en-us/research/feed/ 200 RSS (10 items)
 *   · NVIDIA          blogs.nvidia.com/feed/             200 RSS (18 items)
 *   · The Decoder     thedecoder.com — ❌ **domain listed for sale** (parking page 307 redirects
 *     to forsale.godaddy.com), all feed paths return only a 114B redirect shell → **watch item, not forced in**;
 *     the snapshot's skipped field records this faithfully and it is visible on the page.
 *
 * ## Failure semantics (same discipline as fetch-ai-news.mjs)
 * Per-source fallback: if a source can't be fetched today → keep its previous block and old fetchedAt; only when all fail
 * does it exit non-zero (no commit; the old snapshot is left untouched).
 *
 * ## Run manually
 *   npm run snap:ai-press
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Parsers shared with aiNews (both written against real responses, watched by ainews.test.js)
import { parseRssItems } from './fetch-ai-news.mjs';

/** Only runs the main flow when "run directly" — importing the source list in tests must not trigger fetching */
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

const OUT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data/ai-press.json'
);
const FETCH_TIMEOUT_MS = 25000;
const PER_SOURCE_GAP_MS = 800; // First-party blog RSS feeds are sizable (OpenAI 756KB); one at a time, no rush
const LIMIT = 20;  // Max entries kept per source
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 trend-snapshot/1.0 (+https://github.com/shaowenchen/trending)';

/** First-party sources (all RSS 2.0, each verified parseable on 2026-10-01) */
export const PRESS_SOURCES = [
  { key: 'openai', name: 'OpenAI', url: 'https://openai.com/news/rss.xml' },
  { key: 'techcrunch', name: 'TechCrunch · AI', url: 'https://techcrunch.com/category/artificial-intelligence/feed/' },
  { key: 'arstechnica', name: 'Ars Technica · AI', url: 'https://arstechnica.com/ai/feed/' },
  { key: 'github', name: 'GitHub Blog', url: 'https://github.blog/feed/' },
  { key: 'deepmind', name: 'Google DeepMind', url: 'https://deepmind.google/blog/rss.xml' },
  { key: 'msr', name: 'Microsoft Research', url: 'https://www.microsoft.com/en-us/research/feed/' },
  { key: 'nvidia', name: 'NVIDIA Blog', url: 'https://blogs.nvidia.com/feed/' },
];

/**
 * Watch items — sources the user named that we can't get; record the reason faithfully, don't force them in.
 * The page shows this list in the snapshot note ("Watch items: The Decoder (domain listed for sale)");
 * when one recovers, just move its entry from here into PRESS_SOURCES.
 */
export const PRESS_OBSERVED = [
  {
    key: 'thedecoder',
    name: 'The Decoder',
    reason: '域名已挂牌出售（停靠页 307 → forsale.godaddy.com），全部 feed 路径只回 114B 跳转壳（2026-10-01 实测）',
  },
];

async function fetchOnce(src) {
  const res = await fetch(src.url, {
    headers: { accept: 'application/rss+xml, application/xml, text/xml, */*', 'user-agent': UA },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const items = parseRssItems(await res.text(), LIMIT);
  if (!items.length) throw new Error('解析出 0 条');
  return items;
}

/** One retry: transient glitches (dropped connection / a brief rate limit) account for most failures */
async function fetchSource(src) {
  try {
    return await fetchOnce(src);
  } catch (e) {
    await new Promise((r) => setTimeout(r, 2500));
    return await fetchOnce(src);
  }
}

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
  for (const src of PRESS_SOURCES) {
    const prev = oldBlocks.get(src.key);
    try {
      const items = await fetchSource(src);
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
    console.error(`✗ ${PRESS_SOURCES.length} 个来源全部失败 —— 不写文件、不提交，旧快照原样保留`);
    process.exit(1);
  }

  const snapshot = {
    fetchedAt: new Date().toISOString(),  // File-level time; each source has its own fetchedAt
        // Watch items travel with the snapshot: the page's "Watch items: …" note comes from here, not hard-coded in code
    skipped: PRESS_OBSERVED,
    sources,
  };
  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
  await fs.writeFile(OUT_PATH, JSON.stringify(snapshot, null, 1) + '\n');

  const total = sources.reduce((n, s) => n + s.items.length, 0);
  console.log(`✓ ${okCount}/${PRESS_SOURCES.length} 源更新 · 共 ${total} 条 · 写入 ${path.relative(process.cwd(), OUT_PATH)}`);
  if (PRESS_OBSERVED.length) {
    console.log(`  观察项：${PRESS_OBSERVED.map((x) => `${x.name}（${x.reason.slice(0, 24)}…）`).join(' · ')}`);
  }
}

if (isMain) await main();
