#!/usr/bin/env node
/**
 * Stock hot-board snapshots — 5 files `web/public/assets/data/stock-*.json` (2026-12-21).
 *
 * ## Background
 * Owner: split the stock boards by source into several boards, giving them their own category (topic `stock`),
 * using **public sources only**. Xueqiu's **hot-stock API** (`stock.xueqiu.com` needs a login token,
 * 400016) isn't publicly accessible, but the public `ai.xueqiu.com/hot/stock` page SSRs the complete
 * hot-stock board (`initStore.rankList`, no login) → connected since 2026-12-21. Futu
 * (webapi `hot-list` code -12006 needs auth) measured inaccessible publicly → not connected.
 * The four connected sources (all keyless):
 *   · Tonghuashun hot board (A-shares) — dq.10jqka.com.cn/fuyao/hot_list_data (hourly popularity board)
 *   · Eastmoney popularity board (A-shares) — emappdata getAllCurrentList + push2 for quotes
 *   · Baidu Gushitong hot search (A-shares ab / HK hk / US us, one board each)
 *   · Xueqiu hot stocks (mixed A/HK/US, 8 items) — ai.xueqiu.com/hot/stock SSR page
 *
 * ## Snapshot shape
 * Same as lmarena / appstore: `{ key, name, fetchedAt, items }`,
 * items are **normalized** entries (the front end's flatten only maps shapes; it no longer parses upstream text).
 *
 * ## Failure semantics (consistent with fetch-live-boards)
 * **One board failing doesn't blow up the whole round**: keep the old snapshot, list it in the log; only if all fail does it exit non-zero.
 *
 * ## Run manually
 *   npm run snap:stock
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

const DATA_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data',
);

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 trend-snapshot/1.0';

const THS_LIMIT = 50;
const EM_PAGE_SIZE = 50;
const BAIDU_LIMIT = 50;

/* ---------------- Xueqiu hot stocks (ai.xueqiu.com/hot/stock public SSR page) ---------------- */

const XQ_URL = 'https://ai.xueqiu.com/hot/stock';

/**
 * `00100` (HK) → `HK00100`; `SH603360` / `SZ300308` already carry prefixes and are kept as-is;
 * US tickers (e.g. `NVDA`) are kept as-is — this is the address format of Xueqiu's quote page `/S/<symbol>`.
 */
export function xqPrefixedSymbol(symbol, exchange) {
  const s = String(symbol || '').trim().toUpperCase();
  if (/^\d{5}$/.test(s)) return `HK${s}`;
  if (/^(SH|SZ|BJ)\d{6}$/.test(s)) return s;
  return s || String(exchange || '').toUpperCase();
}

/** SSR page HTML → entries (exported for tests; `initStore.rankList[]` currently has 8 items) */
export function normalizeXq(html) {
  const m = String(html || '').match(/<script id="initStore">([\s\S]*?)<\/script>/);
  if (!m) return [];
  let raw = m[1].replace(/window\.__INITIAL_STORE__\s*=\s*/, '').trim().replace(/;$/, '');
    // Its JSON contains JS `undefined` (":undefined"); replace with null before parsing
  raw = raw.replace(/:undefined/g, ':null');
  let store;
  try {
    store = JSON.parse(raw).initStore;
  } catch {
    return [];
  }
  const list = Array.isArray(store?.rankList) ? store.rankList : [];
  const out = [];
  for (const s of list) {
    const name = String(s?.name ?? '').trim();
    const code = String(s?.symbol ?? '').trim();
    if (!name || !code) continue;
    const symbol = xqPrefixedSymbol(code, s?.exchange);
    out.push({
      rank: out.length + 1,
      name,
      code,
      symbol,
      exchange: String(s?.exchange ?? '').trim(),
      stockType: Number.isFinite(Number(s?.stock_type)) ? Number(s.stock_type) : null,
      changePct: Number.isFinite(Number(s?.percent)) ? Number(s.percent) : null,
      price: Number.isFinite(Number(s?.current)) ? Number(s.current) : null,
      chg: Number.isFinite(Number(s?.chg)) ? Number(s.chg) : null,
      heat: Number.isFinite(Number(s?.value)) ? Number(s.value) : null,
      heatChange: Number.isFinite(Number(s?.increment)) ? Number(s.increment) : null,
      rankChg: Number.isFinite(Number(s?.rank_change)) ? Number(s.rank_change) : null,
    });
  }
  return out;  // The page itself has only 8 items; no truncation and no inventing
}

async function fetchXq() {
  const res = await fetch(XQ_URL, {
    headers: { accept: 'text/html', 'user-agent': UA },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return normalizeXq(await res.text());
}

/* ---------------- Tonghuashun hot board (A-shares) ---------------- */

const THS_URL =
  'https://dq.10jqka.com.cn/fuyao/hot_list_data/out/hot_list/v1/stock?stock_type=a&type=hour&list_type=normal';

/** Tonghuashun response → entries (exported for tests) */
export function normalizeThs(json) {
  const list = Array.isArray(json?.data?.stock_list) ? json.data.stock_list : [];
  const out = [];
  for (const s of list) {
    const name = String(s?.name ?? '').trim();
    const code = String(s?.code ?? '').trim();
    if (!name || !code) continue;
    out.push({
      rank: Number.isFinite(Number(s?.order)) ? Number(s.order) : null,
      code,
      name,
            // rise_and_fall is a percentage (7.5444 = +7.54%)
      changePct: Number.isFinite(Number(s?.rise_and_fall)) ? Math.round(Number(s.rise_and_fall) * 100) / 100 : null,
            // rate is the popularity value (string "681644.0")
      hot: Number.isFinite(Number(s?.rate)) ? Number(s.rate) : null,
      rankChg: Number.isFinite(Number(s?.hot_rank_chg)) ? Number(s.hot_rank_chg) : null,
      concepts: Array.isArray(s?.tag?.concept_tag) ? s.tag.concept_tag.map(String) : [],
    });
  }
  out.sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9));
  return out.slice(0, THS_LIMIT);
}

/* ---------------- Eastmoney popularity board (A-shares) ---------------- */

const EM_RANK_URL = 'https://emappdata.eastmoney.com/stockrank/getAllCurrentList';
const EM_RANK_PAYLOAD = {
  appId: 'appId01',
  globalId: '786e4c21-70dc-435a-93bb-38',
  marketType: '',
  pageNo: 1,
  pageSize: EM_PAGE_SIZE,
};

/** SH600797 → "1.600797"; SZ→0, BJ→0 (push2's market prefix) */
const emSecid = (sc) => {
  const m = String(sc || '').toUpperCase();
  const num = m.replace(/^(SH|SZ|BJ)/, '');
  if (!/^\d{5,6}$/.test(num)) return null;
  return `${m.startsWith('SH') ? '1' : '0'}.${num}`;
};

/**
 * Popularity board (sc/rk) + push2 quotes (f14 name / f3 change % / f2 latest price) → entries.
 * If the quote API fails, leave name/price blank — the popularity board itself still stands (its measure is rk).
 * Exported for tests.
 */
export function normalizeEm(rankJson, quoteJson) {
  const list = Array.isArray(rankJson?.data) ? rankJson.data : [];
  const quotes = new Map();
  const diff = quoteJson?.data?.diff ?? quoteJson?.data;
  for (const q of Array.isArray(diff) ? diff : []) {
    if (q?.f12) quotes.set(String(q.f12), q);
  }
  const out = [];
  for (const r of list) {
    const sc = String(r?.sc ?? '').trim();
    const secid = emSecid(sc);
    if (!secid || !Number.isFinite(Number(r?.rk))) continue;
    const code = sc.replace(/^(SH|SZ|BJ)/, '');
    const q = quotes.get(code) || {};
    out.push({
      rank: Number(r.rk),
      sc,
      code,
      name: String(q.f14 || '').trim(),
      changePct: Number.isFinite(Number(q.f3)) ? Number(q.f3) : null,
      price: Number.isFinite(Number(q.f2)) ? Number(q.f2) : null,
    });
  }
  out.sort((a, b) => a.rank - b.rank);
  return out.slice(0, EM_PAGE_SIZE);
}

async function fetchEm() {
  const rankRes = await fetch(EM_RANK_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': UA },
    body: JSON.stringify(EM_RANK_PAYLOAD),
    signal: AbortSignal.timeout(30_000),
  });
  if (!rankRes.ok) throw new Error(`人气榜 HTTP ${rankRes.status}`);
  const rankJson = await rankRes.json();
  const list = Array.isArray(rankJson?.data) ? rankJson.data : [];
  if (!list.length) throw new Error('人气榜 0 条');

  const secids = list.map((r) => emSecid(r.sc)).filter(Boolean).join(',');
  let quoteJson = null;
  if (secids) {
    const url =
      'https://push2.eastmoney.com/api/qt/ulist.np/get?ut=f057cbcbce2a86e2866ab8877db1d059&fltt=2&invt=2&fields=f14,f3,f12,f2&secids=' +
      secids;
    try {
      const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': UA }, signal: AbortSignal.timeout(30_000) });
      if (res.ok) quoteJson = await res.json();
    } catch { /* Leave blank when quotes can't be filled in; the popularity board still stands */ }
  }
  return normalizeEm(rankJson, quoteJson);
}

/* ---------------- Baidu Gushitong hot search (ab / hk / us) ---------------- */

/** Baidu response → entries (exported for tests; same shape across the three markets) */
export function normalizeBaidu(json) {
  const body = json?.Result?.list?.body;
  const out = [];
  for (const s of Array.isArray(body) ? body : []) {
    const name = String(s?.name ?? '').trim();
    const code = String(s?.code ?? '').trim();
    if (!name || !code) continue;
        // pxChangeRate is signed text "+10.20%" / "-0.72%"
    const pct = parseFloat(String(s?.pxChangeRate ?? '').replace('%', ''));
    out.push({
      rank: out.length + 1,
      name,
      code,
      changePct: Number.isFinite(pct) ? Math.round(pct * 100) / 100 : null,
      heat: Number.isFinite(Number(s?.heat)) ? Number(s.heat) : null,
      blockName: String(s?.blockName ?? '').trim(),
      exchange: String(s?.exchange ?? '').trim(),
    });
  }
  return out.slice(0, BAIDU_LIMIT);
}

async function fetchBaidu(market) {
    // type=<today> / day / hour takes "today" in Beijing time; without these params the measured response is an empty board
  const now = new Date(Date.now() + 8 * 3600_000);  // UTC+8, independent of the local timezone
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  const hour = now.toISOString().slice(11, 13);
  const url =
    'https://finance.pae.baidu.com/selfselect/listsugrecomm?bizType=wisexmlnew&dsp=iphone&product=search&style=tablelist' +
    `&market=${market}&type=${encodeURIComponent('今日')}&day=${day}&hour=${hour}&pn=0&rn=${BAIDU_LIMIT}&finClientType=pc`;
  const res = await fetch(url, {
    headers: {
      accept: 'application/vnd.finance-web.v1+json',
      referer: 'https://gushitong.baidu.com/',
      'user-agent': UA,
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return normalizeBaidu(await res.json());
}

/* ---------------- Board list: key → fetch function ---------------- */

export const STOCK_BOARDS = [
  { key: 'stock-xq', name: 'xueqiu', fetch: fetchXq },
  { key: 'stock-ths', name: 'ths', fetch: async () => normalizeThs(await getJson(THS_URL)) },
  { key: 'stock-em', name: 'eastmoney', fetch: fetchEm },
  { key: 'stock-baidu-cn', name: 'baidu-cn', fetch: () => fetchBaidu('ab') },
  { key: 'stock-baidu-hk', name: 'baidu-hk', fetch: () => fetchBaidu('hk') },
  { key: 'stock-baidu-us', name: 'baidu-us', fetch: () => fetchBaidu('us') },
];

async function getJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': UA }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const MIN_ITEMS = 5;  // Below this count, treat upstream structure as changed and write no file

async function main() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const results = [];
  let okCount = 0;
  for (const b of STOCK_BOARDS) {
    try {
      const items = await b.fetch();
      if (items.length < MIN_ITEMS) throw new Error(`只解析出 ${items.length} 条（< ${MIN_ITEMS}，疑似结构变了）`);
      const snapshot = { key: b.key, name: b.name, fetchedAt: new Date().toISOString(), items };
      await fs.writeFile(path.join(DATA_DIR, `${b.key}.json`), JSON.stringify(snapshot, null, 1) + '\n');
      okCount += 1;
      results.push(`OK   ${b.key}（${items.length} 条；榜首 ${items[0].name}）`);
    } catch (e) {
      results.push(`FAIL ${b.key}: ${e.message}（保留旧快照）`);
    }
  }
  console.log(results.join('\n'));
  console.log(`\n股票榜快照：成功 ${okCount} / 失败 ${STOCK_BOARDS.length - okCount}`);
  if (okCount === 0) process.exit(1);
}

if (isMain) await main();
