#!/usr/bin/env node
/**
 * GitHub Trending snapshot fetcher — fetch `github.com/trending` (daily chart) → parse → write
 * `web/public/assets/data/gh-trending.json`.
 *
 * ## Why a "build-time snapshot" rather than a direct browser fetch
 *   · github.com responses carry **no CORS** (measured 2026-09-30); a direct browser fetch is always blocked;
 *   · the page is ~650KB of HTML, and not every visitor should have to pull it.
 * So GitHub Actions runs this script daily and commits the parsed result into the repo
 * (`.github/workflows/gh-trending-snapshot.yml`); the build publishes it as-is.
 *
 * ## Failure semantics (this is the design, not a fallback)
 * Cannot fetch / can't parse ≥5 items → **non-zero exit, no file written**. The workflow side "doesn't commit on failure",
 * so the old snapshot in the repo stays as-is — the live site keeps showing the old snapshot and its old fetch time,
 * never filling in incomplete data, and never blanking the page.
 *
 * ## Same parser as the page
 * The parsing logic `parseGhTrending` is imported from `web/public/assets/trend.js` —
 * the board and the fetch script don't each maintain their own regex; a GitHub redesign needs fixing in one place.
 *
 * ## Running manually
 *   npm run snap:gh-trending
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseGhTrending } from '../web/public/assets/trend.js';

const TRENDING_URL = 'https://github.com/trending';
const OUT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data/gh-trending.json'
);
/** Below this count, assume "GitHub redesigned / page structure changed" and refuse to produce a bad snapshot */
const MIN_ENTRIES = 5;

const res = await fetch(TRENDING_URL, {
  headers: {
    accept: 'text/html',
        // Identify ourselves: this is an open-source site's daily snapshot, not an anonymous crawler
    'user-agent': 'trend-site-snapshot/1.0 (+https://github.com/shaowenchen/trending)',
  },
});
if (!res.ok) {
  console.error(`✗ 抓取失败：HTTP ${res.status}（旧快照保留，不提交）`);
  process.exit(1);
}
const html = await res.text();
const entries = parseGhTrending(html);
if (entries.length < MIN_ENTRIES) {
  console.error(`✗ 只解析出 ${entries.length} 条（< ${MIN_ENTRIES}，疑似页面结构变了）—— 旧快照保留，不提交`);
  process.exit(1);
}

const snapshot = {
  source: TRENDING_URL,
    // Fetch time: the page's "build-time snapshot · fetched at …" and fallback logic rely on it; it must be real
  fetchedAt: new Date().toISOString(),
  entries,
};

await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
await fs.writeFile(OUT_PATH, JSON.stringify(snapshot, null, 1) + '\n');

const aiCount = entries.filter((e) => /ai|llm|gpt|agent/i.test(`${e.repo} ${e.desc}`)).length;
console.log(`✓ ${entries.length} 条仓库 · 写入 ${path.relative(process.cwd(), OUT_PATH)} · fetchedAt ${snapshot.fetchedAt}`);
console.log(`  （粗略含 AI 字样的约 ${aiCount} 条；精确过滤由页面按词边界做）`);
