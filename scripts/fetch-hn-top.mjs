#!/usr/bin/env node
/**
 * Hacker News front page snapshot — `web/public/assets/data/hn-top.json`.
 *
 * ## Data source (2026-12-24: switched to the official Firebase API)
 * `https://hacker-news.firebaseio.com/v0/topstories.json` returns the ranked front-page story IDs;
 * each item is then read from `https://hacker-news.firebaseio.com/v0/item/<id>.json`.
 * The official API has open CORS (`*`) and no key/rate-limit issues for a build-time snapshot.
 * The earlier Algolia mirror (`hn.algolia.com/api/v1/search?tags=front_page`) was replaced because the
 * official feed is the cleanest source for HN's own rank order and avoids dependence on a third party.
 *
 * ## Scope (different from the site's aiNews HN source)
 * `aiNews` searches HN by AI keywords (`search_by_date?query=AI OR LLM OR GPT`), while this board is the
 * **whole front page** — what HN's tech community is upvoting right now (often includes non-AI posts).
 *
 * ## Failure semantics
 * Cannot fetch / fewer than 5 valid stories → non-zero exit, **no file written**, old snapshot kept as-is.
 *
 * ## Run manually
 *   npm run snap:hn
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

const OUT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data/hn-top.json'
);

const TOP_URL = 'https://hacker-news.firebaseio.com/v0/topstories.json';
const ITEM_URL = (id) => `https://hacker-news.firebaseio.com/v0/item/${id}.json`;
const UA = 'trend-snapshot/1.0 (https://github.com/shaowenchen/trending; mail@chenshaowen.com)';
const LIMIT = 30;
const MIN_ITEMS = 5;

function toIso(unixSeconds) {
  const n = Number(unixSeconds);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : '';
}

/**
 * Official HN item objects → snapshot entries (exported for tests).
 *
 * ★ Self posts (Ask HN / Show HN) have no `url`; their correct address is the HN discussion page
 *   (`news.ycombinator.com/item?id=<id>`). Keep `external` empty for them so the page marks "discussion".
 * ★ `score` / `descendants` may be missing/null on brand-new items: keep null instead of pretending 0.
 */
export function normalizeHn(items) {
  const list = Array.isArray(items) ? items : [];
  const out = [];
  for (const h of list) {
    if (!h || (h.type && h.type !== 'story')) continue;
    const title = String(h?.title || '').trim();
    if (!title) continue;
    const id = h?.id === null || h?.id === undefined ? '' : String(h.id).trim();
    const hnUrl = id ? `https://news.ycombinator.com/item?id=${id}` : '';
    const external = String(h?.url || '').trim();
    const url = external || hnUrl;
    if (!url) continue;
    const rawPoints = h?.score;
    const rawComments = h?.descendants;
    const points = rawPoints === null || rawPoints === undefined || rawPoints === '' ? null : Number(rawPoints);
    const comments = rawComments === null || rawComments === undefined || rawComments === '' ? null : Number(rawComments);
    out.push({
      title,
      url,
      external,
      hnUrl,
      points: Number.isFinite(points) ? points : null,
      comments: Number.isFinite(comments) ? comments : null,
      author: String(h?.by || ''),
      time: toIso(h?.time),
      rank: out.length + 1,
    });
  }
  return out;
}

async function fetchItem(id) {
  try {
    const res = await fetch(ITEM_URL(id), {
      headers: { accept: 'application/json', 'user-agent': UA },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function main() {
  const res = await fetch(TOP_URL, {
    headers: { accept: 'application/json', 'user-agent': UA },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    console.error(`✗ 抓取失败：HTTP ${res.status}（旧快照保留，不写文件）`);
    process.exit(1);
  }
  const ids = await res.json();
  if (!Array.isArray(ids)) {
    console.error('✗ topstories 不是数组（结构变了）—— 旧快照保留');
    process.exit(1);
  }
  const topIds = ids.slice(0, LIMIT);
  const itemObjs = await Promise.all(topIds.map((id) => fetchItem(String(id))));
  const items = normalizeHn(itemObjs);
  if (items.length < MIN_ITEMS) {
    console.error(`✗ 只解析出 ${items.length} 条（< ${MIN_ITEMS}，疑似结构变了）—— 旧快照保留`);
    process.exit(1);
  }
  const snapshot = { fetchedAt: new Date().toISOString(), items };
  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
  await fs.writeFile(OUT_PATH, JSON.stringify(snapshot, null, 1) + '\n');
  console.log(
    `✓ ${items.length} 条 · 榜首「${items[0].title.slice(0, 40)}」(${items[0].points} 分) · 写入 ${path.relative(process.cwd(), OUT_PATH)}`
  );
}

if (isMain) await main();
