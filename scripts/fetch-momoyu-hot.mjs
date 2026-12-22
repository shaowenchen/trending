#!/usr/bin/env node
/**
 * Momoyu hot-board snapshot — momoyu.cc aggregate boards → `web/public/assets/data/cn-hot.json` (★ the published URL never contains the aggregator's name; engineering notes are in this comment and docs).
 *
 * ## Source (tested 2026-10-01)
 * `GET https://momoyu.cc/api/hot/list?type=0` (with a browser UA) → 200 JSON:
 * 13 sources (Zhihu hot / Weibo hot search / Douban hot topics / Hupu Bxj / …) each with its own items
 * ({title, extra, link}) and **create_time (the site's own fetch time)**.
 * The response **has no CORS** → a direct browser fetch can't work; build-time snapshot only.
 *
 * ## Scope
 *   · Keep at most the top 20 per source (keeps snapshot size in check; a hot board's information density is concentrated at the top anyway);
 *   · each source block's fetchedAt uses **the site's create_time** (the data's real fetch time,
 *     more honest than our fetch time);
 *   · AI filtering is **not** done here: the page filters with word-boundary keywords (isAiText),
 *     and the "all / AI only" toggle is the reader's choice.
 *
 * ## Failure semantics
 * Cannot fetch / too few parsed → non-zero exit, no file written, old snapshot kept as-is (better old than wrong).
 *
 * ## Run manually
 *   npm run snap:momoyu
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Only runs the main flow when "run directly" — importing the parser in tests must not trigger fetching */
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

const API_URL = 'https://momoyu.cc/api/hot/list?type=0';
const OUT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data/cn-hot.json'
);
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 trend-snapshot/1.0';
/**
 * How many items to keep per source. **0 = no truncation; take whatever the site gives** (since 2026-10-12).
 *
 * It used to be 20, on the reasoning "a hot board's information density is concentrated at the top". But that was an **invisible
 * drop**: the site's own boards have 30–100 items (measured: Bilibili 100, Hupu 60, Weibo 52),
 * and after cutting the tail there was no hint on the page — readers saw a "full list (20 items)" that was actually
 * truncated by us, while questions like "who is #30" used to be answerable.
 * Now the whole snapshot is about 180KB (13 sources, ~470 items), a single request's worth; not worth losing data for.
 * To actually trim again, change it back to a number (`slice` is still there, just with the cap at `Infinity`).
 */
const PER_SOURCE_LIMIT = Infinity;
const MIN_SOURCES = 3;  // Below this count = structure changed / truncated data; refuse to produce
const MIN_ITEMS = 1;

/**
 * Momoyu response → snapshot structure (exported for tests).
 * data: [{ id, sort, name, source_key, icon_color, data: [{id, title, extra, link}], create_time }]
 */
export function normalizeMomoyu(json) {
  const blocks = Array.isArray(json?.data) ? json.data : [];
  const sources = [];
  for (const b of blocks) {
    const name = String(b?.name || '').trim();
    if (!name) continue;
    const items = (Array.isArray(b?.data) ? b?.data : []).slice(0, PER_SOURCE_LIMIT)
      .map((x) => ({
        title: String(x?.title || '').trim(),
        url: String(x?.link || ''),
                // extra is the site's "heat" text (e.g. '552w' / '59 replies'); keep the original text, don't parse it as a number
        extra: String(x?.extra || '').trim(),
      }))
      .filter((x) => x.title && x.url);
    if (items.length < MIN_ITEMS) continue;
    sources.push({
      key: String(b?.source_key || name),
      name,
            // The site's fetch time (data freshness is based on it, closer to the truth than "when we pulled it")
      fetchedAt: String(b?.create_time || ''),
      items,
    });
  }
  return sources;
}

async function main() {
const res = await fetch(API_URL, {
  headers: { accept: 'application/json', 'user-agent': UA },
  signal: AbortSignal.timeout(25000),
});
if (!res.ok) {
  console.error(`✗ 抓取失败：HTTP ${res.status}（旧快照保留，不提交）`);
  process.exit(1);
}
const json = await res.json();
if (json?.status !== 100000) {
  console.error(`✗ 站方返回 status=${json?.status}（非成功码）—— 旧快照保留`);
  process.exit(1);
}
const sources = normalizeMomoyu(json);
if (sources.length < MIN_SOURCES) {
  console.error(`✗ 只解析出 ${sources.length} 个来源（< ${MIN_SOURCES}，疑似结构变了）—— 旧快照保留`);
  process.exit(1);
}

const snapshot = {
    // ★ Don't write the aggregator's address: this JSON is published as-is online (visible in devtools),
  // and the page should not show the aggregator's name; the pipeline's real provenance is recorded in the repo's docs
  fetchedAt: new Date().toISOString(),  // This build-time fetch moment (each source has its own site time)
  sources,
};
await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
await fs.writeFile(OUT_PATH, JSON.stringify(snapshot, null, 1) + '\n');

// ★ 2026-10-19 split by panel: each source writes its own `data/<key>.json` (shape = that source block itself:
//   {key, name, fetchedAt, items}). The front end's loadHotList lazy-loads each file per panel,
//   no longer pulling the whole aggregation for one board. The aggregate cn-hot.json is still published (it is the public read-only API).
const dataDir = path.dirname(OUT_PATH);
for (const s of sources) {
  if (!s?.key || !Array.isArray(s.items)) continue;
  await fs.writeFile(
    path.join(dataDir, `${s.key}.json`),
    JSON.stringify(s, null, 1) + '\n'
  );
}

const total = sources.reduce((n, s) => n + s.items.length, 0);
console.log(`✓ ${sources.length} 个来源 · 共 ${total} 条 · 写入 ${path.relative(process.cwd(), OUT_PATH)}`);
console.log(`  来源：${sources.map((s) => s.name).join(' · ')}`);
console.log(`  ✓ 按面板拆分：${sources.length} 份 data/<key>.json`);
}

if (isMain) await main();
