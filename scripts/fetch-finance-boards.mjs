#!/usr/bin/env node
/**
 * Extended finance snapshots (topic `stock`, 股票财经) — 7 files:
 *   stock-industry-flow.json / stock-concept-flow.json  (THS fund flow, 50 rows each)
 *   global-indices.json                                  (Eastmoney major indices, 13 rows)
 *   commodities-fx.json                                  (Eastmoney commodities + USDCNH + dollar index, 7 rows)
 *   fund-etf.json                                        (Eastmoney/TTJJ index fund ranking, 50 rows)
 *   finance-news.json                                    (Eastmoney finance headlines, 30 rows)
 *   rates.json                                           (ChinaMoney Shibor, 8 tenors + daily change)
 *
 * All sources are public/keyless and fetched as build-time snapshots. One board failing keeps its
 * old snapshot and does not abort the others; only when every board fails does the script exit non-zero.
 *
 * Run manually: npm run snap:finance-boards
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

const DATA_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data'
);
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 trend-snapshot/1.0';
const MIN_ITEMS = 5;

async function fetchText(url, { referer, encoding = 'utf-8', accept = 'text/html' } = {}) {
  const res = await fetch(url, {
    headers: { accept, 'user-agent': UA, ...(referer ? { referer } : {}) },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (encoding === 'gbk') return new TextDecoder('gbk').decode(await res.arrayBuffer());
  return res.text();
}

async function fetchJson(url, referer) {
  const text = await fetchText(url, { referer, accept: 'application/json' });
  return JSON.parse(text);
}

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[,%]/g, '').trim());
  return Number.isFinite(n) ? n : null;
}

function round2(v) {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
}

function cstDate(offsetDays = 0, d = new Date()) {
  const ms = d.getTime() + 8 * 3600_000 - offsetDays * 86400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function normalizeBeijingTime(s) {
  const raw = String(s || '').trim();
  const m = raw.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/);
  if (!m) return raw;
  return `${m[1]}T${m[2]}:${m[3] || '00'}+08:00`;
}

function truncate(text, max) {
  const chars = [...String(text || '').replace(/\s+/g, ' ').trim()];
  return chars.length > max ? chars.slice(0, max).join('') + '…' : chars.join('');
}

/* ---------------- THS industry / concept fund flow (HTML table, GBK) ---------------- */

export function normalizeThsFundFlow(html) {
  const rows = [...String(html || '').matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
  const out = [];
  for (const m of rows) {
    const cells = [...m[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) =>
      c[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim()
    );
    if (cells.length < 11 || !/^\d+$/.test(cells[0])) continue;
    const name = cells[1];
    if (!name) continue;
    const pct = numOrNull(cells[3]);
    out.push({
      rank: Number(cells[0]),
      name,
      index: numOrNull(cells[2]),
      changePct: pct === null ? null : round2(pct),
      inflow: numOrNull(cells[4]),
      outflow: numOrNull(cells[5]),
      net: numOrNull(cells[6]),
      companies: numOrNull(cells[7]),
      leader: cells[8],
      leaderChangePct: round2(numOrNull(cells[9])),
      leaderPrice: numOrNull(cells[10]),
    });
  }
  return out.slice(0, 50);
}

async function fetchThsFundFlow(kind) {
  const slug = kind === 'concept' ? 'gnzjl' : 'hyzjl';
  const html = await fetchText(`https://data.10jqka.com.cn/funds/${slug}/`, {
    referer: 'https://data.10jqka.com.cn/funds/',
    encoding: 'gbk',
  });
  return normalizeThsFundFlow(html);
}

/* ---------------- Eastmoney quotes: global indices / commodities + FX ---------------- */

const EM_QUOTE_URL =
  'https://push2.eastmoney.com/api/qt/ulist.np/get?ut=f057cbcbce2a86e2866ab8877db1d059&fltt=2&invt=2&fields=f12,f14,f2,f3,f4&secids=';

export function normalizeEastmoneyQuotes(json) {
  const diff = json?.data?.diff;
  const out = [];
  for (const x of Array.isArray(diff) ? diff : []) {
    const code = String(x?.f12 ?? '').trim();
    const name = String(x?.f14 ?? '').trim();
    if (!code || !name) continue;
    const price = Number(x?.f2);
    const changePct = Number(x?.f3);
    const change = Number(x?.f4);
    out.push({
      rank: out.length + 1,
      code,
      name,
      price: Number.isFinite(price) ? price : null,
      changePct: Number.isFinite(changePct) ? round2(changePct) : null,
      change: Number.isFinite(change) ? change : null,
    });
  }
  return out;
}

const GLOBAL_INDEX_SECIDS =
  '1.000001,0.399001,0.399006,1.000300,100.HSI,100.DJIA,100.NDX,100.SPX,100.N225,100.KS11,100.FTSE,100.GDAXI,100.FCHI';
const COMMODITY_FX_SECIDS =
  '101.GC00Y,102.CL00Y,101.SI00Y,101.HG00Y,102.NG00Y,133.USDCNH,100.UDI';

async function fetchQuotes(secids) {
  return normalizeEastmoneyQuotes(
    await fetchJson(EM_QUOTE_URL + secids, 'https://quote.eastmoney.com/')
  );
}

/* ---------------- Fund ranking (Eastmoney / TTJJ index funds) ---------------- */

export function normalizeFundEtfRank(text) {
  const m = String(text || '').match(/var\s+rankData\s*=\s*\{[\s\S]*?datas:\s*\[([\s\S]*?)\],\s*allRecords:/);
  if (!m) return [];
  const tokens = m[1].match(/"(?:\\.|[^"\\])*"/g) || [];
  const out = [];
  for (const token of tokens) {
    let row;
    try {
      row = JSON.parse(token).split(',');
    } catch {
      continue;
    }
    const code = String(row[0] || '').trim();
    const name = String(row[1] || '').trim();
    if (!code || !name) continue;
    out.push({
      rank: out.length + 1,
      code,
      name,
      date: String(row[3] || '').trim(),
      nav: numOrNull(row[4]),
      dailyPct: round2(numOrNull(row[6])),
      return1m: round2(numOrNull(row[8])),
      return1y: round2(numOrNull(row[11])),
    });
  }
  return out.slice(0, 50);
}

async function fetchFundEtf() {
  const url =
    'https://fund.eastmoney.com/data/rankhandler.aspx?op=ph&dt=kf&ft=zs&rs=&gs=0&sc=1nzf&st=desc' +
    `&sd=${cstDate(30)}&ed=${cstDate(0)}&qdii=&tabSubtype=,,,,,&pi=1&pn=50&dx=1&v=0.123`;
  const text = await fetchText(url, { referer: 'https://fund.eastmoney.com/data/fundranking.html' });
  return normalizeFundEtfRank(text);
}

/* ---------------- Eastmoney finance headlines ---------------- */

export function normalizeFinanceNews(json) {
  const list = Array.isArray(json?.data?.list) ? json.data.list : [];
  const out = [];
  for (const it of list) {
    const title = String(it?.title ?? '').trim();
    const url = String(it?.uniqueUrl ?? it?.url ?? '').trim();
    if (!title || !url) continue;
    let summary = String(it?.summary ?? '').trim();
    const bracket = summary.match(/^【([^】]+)】\s*/);
    if (bracket && (bracket[1] === title || title.includes(bracket[1]) || bracket[1].includes(title))) {
      summary = summary.slice(bracket[0].length);
    }
    out.push({
      rank: out.length + 1,
      title,
      time: normalizeBeijingTime(it?.showTime),
      source: String(it?.mediaName ?? '').trim() || '东方财富',
      url,
      summary: truncate(summary, 120),
    });
  }
  return out.slice(0, 30);
}

async function fetchFinanceNews() {
  const url =
    'https://np-listapi.eastmoney.com/comm/web/getNewsByColumns?client=web&biz=web_news_col&column=345' +
    '&order=1&needInteractData=0&page_index=1&page_size=30&req_trace=1';
  return normalizeFinanceNews(await fetchJson(url, 'https://finance.eastmoney.com/'));
}

/* ---------------- ChinaMoney Shibor ---------------- */

const SHIBOR_TERMS = ['ON', '1W', '2W', '1M', '3M', '6M', '9M', '1Y'];

export function normalizeShibor(json) {
  const records = Array.isArray(json?.records) ? json.records : [];
  if (!records.length) return [];
  const latest = records[0] || {};
  const prev = records[1] || null;
  const date = String(latest.showDateCN ?? '').trim();
  const out = [];
  for (const term of SHIBOR_TERMS) {
    const rate = Number(latest[term]);
    if (!Number.isFinite(rate)) continue;
    const prevRate = prev ? Number(prev[term]) : NaN;
    const changeBp = Number.isFinite(prevRate)
      ? Math.round((rate - prevRate) * 100 * 100) / 100
      : null;
    out.push({
      rank: out.length + 1,
      term,
      date,
      rate: Math.round(rate * 10000) / 10000,
      changeBp,
    });
  }
  return out;
}

async function fetchRates() {
  const url =
    'https://www.chinamoney.com.cn/ags/ms/cm-u-bk-shibor/ShiborHis?lang=CN' +
    `&startDate=${cstDate(10)}&endDate=${cstDate(0)}`;
  return normalizeShibor(await fetchJson(url, 'https://www.chinamoney.com.cn/'));
}

/* ---------------- Board list ---------------- */

export const FINANCE_BOARDS = [
  { key: 'stock-industry-flow', name: 'ths-industry-flow', fetch: () => fetchThsFundFlow('industry') },
  { key: 'stock-concept-flow', name: 'ths-concept-flow', fetch: () => fetchThsFundFlow('concept') },
  { key: 'global-indices', name: 'eastmoney-indices', fetch: () => fetchQuotes(GLOBAL_INDEX_SECIDS) },
  { key: 'commodities-fx', name: 'eastmoney-commodities-fx', fetch: () => fetchQuotes(COMMODITY_FX_SECIDS) },
  { key: 'fund-etf', name: 'ttjj-fund-rank', fetch: fetchFundEtf },
  { key: 'finance-news', name: 'eastmoney-news', fetch: fetchFinanceNews },
  { key: 'rates', name: 'chinamoney-shibor', fetch: fetchRates },
];

async function main() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const results = [];
  let okCount = 0;
  for (const b of FINANCE_BOARDS) {
    try {
      const items = await b.fetch();
      if (items.length < MIN_ITEMS) throw new Error(`只解析出 ${items.length} 条（< ${MIN_ITEMS}，疑似结构变了）`);
      const snapshot = { key: b.key, name: b.name, fetchedAt: new Date().toISOString(), items };
      await fs.writeFile(path.join(DATA_DIR, `${b.key}.json`), JSON.stringify(snapshot, null, 1) + '\n');
      okCount += 1;
      const top = items[0]?.name || items[0]?.title || items[0]?.term || '';
      results.push(`OK   ${b.key}（${items.length} 条；榜首 ${top}）`);
    } catch (e) {
      results.push(`FAIL ${b.key}: ${e.message}（保留旧快照）`);
    }
  }
  console.log(results.join('\n'));
  console.log(`\n金融扩展榜快照：成功 ${okCount} / 失败 ${FINANCE_BOARDS.length - okCount}`);
  if (okCount === 0) process.exit(1);
}

if (isMain) await main();
