#!/usr/bin/env node
/**
 * Douyin / Xiaohongshu hot-board snapshot — `web/public/assets/data/video-boards.json`.
 *
 * ## Retested 2026-10-16: the route previously recorded as "can't be done" was found
 * `docs/trend-sources.md` noted before 2026-10-16 that "Douyin/Xiaohongshu have no usable public API"
 * — that test covered Douyin's official endpoint and a batch of mirrors (vvhan/tenapi/oioweb etc.),
 * and they were indeed all down at the time. This time a new batch of mirrors was tested, and **uapis's all-network hot-board aggregate is alive**:
 *   · `GET https://uapis.cn/api/v1/misc/hotboard?type=douyin`       → 200 JSON, 50 items
 *   · `GET https://uapis.cn/api/v1/misc/hotboard?type=xiaohongshu`  → 200 JSON, 20 items
 * It is also an aggregate mirror (upstream is each platform's hot board), not an official endpoint — it may go down again
 * at any time, so the script keeps the same failure semantics (per-source fallback, no file written when all fail), and
 * faithfully records it as a "mirror route" in docs/trend-sources.md.
 * (WeChat Channels was retested too: the official ranking page needs a login state, and uapis/60s/tenapi/RSSHub/
 *  tophub all lack this board — still no usable route; the conclusion is unchanged, see docs.)
 *
 * ## Entry shape
 * uapis gives `{index, title, url, hot_value, extra?, cover?}`:
 *   · `url` is an **in-platform search page** (Douyin `douyin.com/search/…`, Xiaohongshu
 *     `xiaohongshu.com/search_result?keyword=…`) — hot-board entries have no
 *     separate landing page anyway; the search page is where readers actually want to go;
 *   · `hot_value` is a **raw numeric string** for Douyin ("11650725") and a
 *     **coarse string with a unit** for Xiaohongshu ("947.5w") → formatted uniformly into Chinese magnitude text (ten-thousand / hundred-million units)
 *     and put into `extra`; the page shows it like momoyu's "heat text";
 *   · `cover` images are **not** stored: the snapshot should stay small, and the page loads no third-party images.
 *
 * ## Douyin's fallback route
 * The 60s API (`https://60s-api.viki.moe/v2/douyin`) was measured to also have Douyin's hot board
 * (`{title, hot_value(number), link}`). If uapis is down, try it — both are mirrors, and both going down
 * at once is less likely than one. Xiaohongshu has no second provider; uapis is the only route.
 *
 * ## Failure semantics
 * Same as fetch-google-trends.mjs: a board that can't be fetched → recorded in `skipped` (others proceed);
 * only when **all** fail does the script exit non-zero and write nothing, keeping the old snapshot as-is (better old than wrong).
 *
 * ## Run manually
 *   npm run snap:video
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Only runs the main flow when "run directly" — importing the normalizer in tests must not trigger fetching */
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

const OUT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data/video-boards.json'
);

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 trend-snapshot/1.0';

/** Items kept per board. uapis gives 50 for Douyin and 20 for Xiaohongshu — take all, no extra truncation */
const PER_BOARD_LIMIT = Infinity;
/** Below this board count = structure changed / truncated data; refuse to produce (same reason as momoyu's MIN_SOURCES) */
const MIN_BOARDS = 1;
const MIN_ITEMS = 1;

/**
 * Board list. key is the snapshot's `source_key` (BOARD_TAGS in boards.js uses the same slug).
 * fallback is configured only for Douyin — Xiaohongshu was measured to have only uapis as a mirror.
 */
export const BOARDS = [
  {
    key: 'douyin',
    name: '抖音热榜',
    url: 'https://uapis.cn/api/v1/misc/hotboard?type=douyin',
    fallbackUrl: 'https://60s-api.viki.moe/v2/douyin',
  },
  {
    key: 'xiaohongshu',
    name: '小红书热榜',
    url: 'https://uapis.cn/api/v1/misc/hotboard?type=xiaohongshu',
    fallbackUrl: null,
  },
    // ── 2026-10-22 expansion: four more Chinese boards from the same mirror ──
  // This script is no longer only "video platforms" — it is the unified entry for uapis mirror boards
  // (momoyu's aggregation doesn't include these four). All four have a standard structure; no extra parsing.
  { key: 'baidu', name: '百度热搜', url: 'https://uapis.cn/api/v1/misc/hotboard?type=baidu', fallbackUrl: null },
  { key: 'v2ex', name: 'V2EX 热帖', url: 'https://uapis.cn/api/v1/misc/hotboard?type=v2ex', fallbackUrl: null },
  { key: 'qqnews', name: '腾讯新闻热点', url: 'https://uapis.cn/api/v1/misc/hotboard?type=qq-news', fallbackUrl: null },
  { key: 'kuaishou', name: '快手热榜', url: 'https://uapis.cn/api/v1/misc/hotboard?type=kuaishou', fallbackUrl: null },
];

/**
 * Heat value → Chinese magnitude text (ten-thousand / hundred-million units).
 *   · Douyin gives the raw numeric string "11650725" → ten-thousand suffix text;
 *   · Xiaohongshu gives "947.5w" (w = ten-thousand) → ten-thousand suffix text;
 *   · within hundred-million units keep one decimal; under 10,000 give it as-is (hot-board tops never use that tier).
 * Both are **exact values** (not Google-style coarse strings like "2000+"); formatting just changes the notation
 * without losing information — no conflict with "keep the original text, don't parse".
 */
export function formatHotValue(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
    // "947.5w" / "947.5W" → 9475000; plain numbers used directly
  const m = s.match(/^([\d.]+)\s*[wW]$/);
  const n = m ? Number(m[1]) * 1e4 : Number(s.replace(/,/g, ''));
  if (!Number.isFinite(n) || n <= 0) return s;  // If it can't be parsed, keep the original text; don't invent
  if (n >= 1e8) return `${(n / 1e8).toFixed(1)}亿`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)}万`;
  return String(Math.round(n));
}

/** uapis's {list:[…]} / 60s's data array → uniform entries (title/url/extra) */
export function normalizeItems(list) {
  return (Array.isArray(list) ? list : [])
    .slice(0, PER_BOARD_LIMIT)
    .map((x) => {
      const title = String(x?.title || '').trim();
      const url = String(x?.url || x?.link || '').trim();
      return { title, url, extra: formatHotValue(x?.hot_value) };
    })
    .filter((x) => x.title && x.url);
}

async function getJson(url) {
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('json')) throw new Error(`非 JSON 响应（${ct.split(';')[0] || 'unknown'}）—— 上游多半变了`);
  return res.json();
}

/** One board: primary route → fallback route; throw only if both fail */
async function fetchBoard(board) {
  const attempts = [board.url, board.fallbackUrl].filter(Boolean);
  let lastErr;
  for (const url of attempts) {
    try {
      const j = await getJson(url);
      const list = Array.isArray(j) ? j : j.list || j.data || [];
      const items = normalizeItems(list);
      if (items.length < MIN_ITEMS) throw new Error('条目数为 0');
            // 60s entries have no identifier other than url; the same normalize already handles them; here we only look at the result
      return { board, items, fetchedAt: new Date().toISOString() };
    } catch (e) {
      lastErr = e;
      console.warn(`  ✗ ${board.key} ← ${new URL(url).host}  ${e.message}`);
    }
  }
  throw lastErr || new Error('无可用通路');
}

/** Snapshot assembly (exported for tests: give two realistically shaped responses and assert the written shape) */
export function buildSnapshot(blocks, skipped = []) {
  return {
    fetchedAt: new Date().toISOString(),
    skipped,
    sources: blocks.map(({ board, items, fetchedAt }) => ({
      key: board.key,
      name: board.name,
      fetchedAt,
      items,
    })),
  };
}

async function main() {
  const blocks = [];
  const skipped = [];
  for (const board of BOARDS) {
    try {
      const { items, fetchedAt } = await fetchBoard(board);
      blocks.push({ board, items, fetchedAt });
      console.log(`  ✓ ${board.name}  ${items.length} 条 · 榜首「${items[0].title.slice(0, 30)}」`);
    } catch (e) {
      skipped.push({ key: board.key, name: board.name, reason: String(e.message).slice(0, 80) });
      console.warn(`  ✗ ${board.name}  ${e.message}`);
    }
  }

  if (blocks.length < MIN_BOARDS) {
    console.error(`✗ 一个榜都没取到 —— 旧快照保留，不写文件`);
    process.exit(1);
  }

  const snapshot = buildSnapshot(blocks, skipped);
  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
  await fs.writeFile(OUT_PATH, JSON.stringify(snapshot, null, 1) + '\n');
    // ★ 2026-10-19 split by panel: each board writes its own `data/<key>.json` (same convention as fetch-momoyu-hot.mjs).
  //   Note blocks' raw shape is {board, items, fetchedAt} (the key is on board.key).
  const dataDir = path.dirname(OUT_PATH);
  for (const b of blocks) {
    const key = b?.board?.key;
    if (!key || !Array.isArray(b.items)) continue;
    await fs.writeFile(
      path.join(dataDir, `${key}.json`),
      JSON.stringify({ key, name: b.board.name, fetchedAt: b.fetchedAt, items: b.items }, null, 1) + '\n'
    );
  }
  const total = blocks.reduce((n, b) => n + b.items.length, 0);
  console.log(`✓ ${blocks.length} 个榜 · 共 ${total} 条 · 写入 ${path.relative(process.cwd(), OUT_PATH)}`);
  if (skipped.length) console.log(`  跳过：${skipped.map((s) => s.name).join(' · ')}`);
}

if (isMain) await main();
