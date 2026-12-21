#!/usr/bin/env node
/**
 * 股票热榜快照 —— 5 份 `web/public/assets/data/stock-*.json`（2026-12-21）。
 *
 * ## 背景
 * owner：股票榜单按来源分成多个榜、单独给一个分类（topic `stock`），
 * 只用**公开来源**。雪球的**热股接口**（`stock.xueqiu.com` 要登录 token，
 * 400016）不可公开访问，但 `ai.xueqiu.com/hot/stock` 公开页 SSR 出完整
 * 热股榜（`initStore.rankList`，免登录）→ 2026-12-21 起接入。富途
 * （webapi `hot-list` code -12006 要鉴权）实测不可公开访问 → 不接。
 * 接入的四个来源（全部无需 key）：
 *   · 同花顺热榜（A股）  —— dq.10jqka.com.cn/fuyao/hot_list_data（小时人气榜）
 *   · 东方财富人气榜（A股）—— emappdata getAllCurrentList + push2 补行情
 *   · 百度股市通热搜（A股 ab / 港股 hk / 美股 us 各一榜）
 *   · 雪球热股榜（A/HK/US 混合 8 条）—— ai.xueqiu.com/hot/stock SSR 页
 *
 * ## 快照形状
 * 与 lmarena / appstore 同一套：`{ key, name, fetchedAt, items }`，
 * items 是**已归一化**的条目（前端 flatten 只做形状映射，不再解析上游文本）。
 *
 * ## 失败语义（与 fetch-live-boards 一致）
 * **单榜失败不炸整轮**：保留旧快照、日志列明；全部失败才非零退出。
 *
 * ## 手动跑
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

/* ---------------- 雪球热股榜（ai.xueqiu.com/hot/stock 公开 SSR 页） ---------------- */

const XQ_URL = 'https://ai.xueqiu.com/hot/stock';

/**
 * `00100`（HK）→ `HK00100`；`SH603360` / `SZ300308` 已带前缀原样保留；
 * 美股 ticker（如 `NVDA`）原样保留 —— 这是雪球行情页 `/S/<symbol>` 的地址格式。
 */
export function xqPrefixedSymbol(symbol, exchange) {
  const s = String(symbol || '').trim().toUpperCase();
  if (/^\d{5}$/.test(s)) return `HK${s}`;
  if (/^(SH|SZ|BJ)\d{6}$/.test(s)) return s;
  return s || String(exchange || '').toUpperCase();
}

/** SSR 页 HTML → 条目（导出给测试；`initStore.rankList[]` 当前固定 8 条） */
export function normalizeXq(html) {
  const m = String(html || '').match(/<script id="initStore">([\s\S]*?)<\/script>/);
  if (!m) return [];
  let raw = m[1].replace(/window\.__INITIAL_STORE__\s*=\s*/, '').trim().replace(/;$/, '');
  // 里面的 JSON 带 JS 的 undefined（":undefined"），解析前替换成 null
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
  return out; // 页面本身只有 8 条，不截断也不臆造
}

async function fetchXq() {
  const res = await fetch(XQ_URL, {
    headers: { accept: 'text/html', 'user-agent': UA },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return normalizeXq(await res.text());
}

/* ---------------- 同花顺热榜（A股） ---------------- */

const THS_URL =
  'https://dq.10jqka.com.cn/fuyao/hot_list_data/out/hot_list/v1/stock?stock_type=a&type=hour&list_type=normal';

/** 同花顺响应 → 条目（导出给测试） */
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
      // rise_and_fall 是百分数（7.5444 = +7.54%）
      changePct: Number.isFinite(Number(s?.rise_and_fall)) ? Math.round(Number(s.rise_and_fall) * 100) / 100 : null,
      // rate 是人气值（字符串 "681644.0"）
      hot: Number.isFinite(Number(s?.rate)) ? Number(s.rate) : null,
      rankChg: Number.isFinite(Number(s?.hot_rank_chg)) ? Number(s.hot_rank_chg) : null,
      concepts: Array.isArray(s?.tag?.concept_tag) ? s.tag.concept_tag.map(String) : [],
    });
  }
  out.sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9));
  return out.slice(0, THS_LIMIT);
}

/* ---------------- 东方财富人气榜（A股） ---------------- */

const EM_RANK_URL = 'https://emappdata.eastmoney.com/stockrank/getAllCurrentList';
const EM_RANK_PAYLOAD = {
  appId: 'appId01',
  globalId: '786e4c21-70dc-435a-93bb-38',
  marketType: '',
  pageNo: 1,
  pageSize: EM_PAGE_SIZE,
};

/** SH600797 → "1.600797"；SZ→0、BJ→0（push2 的市场前缀） */
const emSecid = (sc) => {
  const m = String(sc || '').toUpperCase();
  const num = m.replace(/^(SH|SZ|BJ)/, '');
  if (!/^\d{5,6}$/.test(num)) return null;
  return `${m.startsWith('SH') ? '1' : '0'}.${num}`;
};

/**
 * 人气榜（sc/rk）+ push2 行情（f14 名称 / f3 涨跌幅 / f2 最新价）→ 条目。
 * 行情接口失败时名称/价格留空 —— 人气榜本身仍然成立（榜的口径是 rk）。
 * 导出给测试。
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
    } catch { /* 行情补不上就留空，人气榜仍然成立 */ }
  }
  return normalizeEm(rankJson, quoteJson);
}

/* ---------------- 百度股市通热搜（ab / hk / us） ---------------- */

/** 百度响应 → 条目（导出给测试；三市场同一形状） */
export function normalizeBaidu(json) {
  const body = json?.Result?.list?.body;
  const out = [];
  for (const s of Array.isArray(body) ? body : []) {
    const name = String(s?.name ?? '').trim();
    const code = String(s?.code ?? '').trim();
    if (!name || !code) continue;
    // pxChangeRate 是带符号文本 "+10.20%" / "-0.72%"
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
  // type=今日 / day / hour 按北京时间取"今天"，不带这些参数实测返回空榜
  const now = new Date(Date.now() + 8 * 3600_000); // UTC+8 不依赖本机时区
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

/* ---------------- 榜清单：key → 取数函数 ---------------- */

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

const MIN_ITEMS = 5; // 少于这个数视为上游结构变了，不写文件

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
