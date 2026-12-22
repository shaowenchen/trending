#!/usr/bin/env node
/**
 * Upstream data-source health check — **real network requests**, not part of `npm test` (tests shouldn't depend on the network).
 *
 * ## Why it is needed
 * The site's key assumption is "the browser can fetch these upstream APIs directly", and that assumption is **decided solely by the
 * upstream's CORS policy**, which may change at any time. Once a source turns off CORS, the page silently
 * loses one block of data (per-panel independent failure is deliberate by design), invisible from inside the site.
 * So we need a check that can be run on demand and **prints** its conclusions.
 *
 * ## How to use
 *   npm run test:live
 * What it does: send one request with `Origin:` to each source, reporting
 *   status code / Content-Type / byte count / **whether there is an access-control-allow-origin** / duration.
 * A final summary line says which sources are usable today and which are not.
 *
 * ## About the eval boards
 * It really pulls all 46 pages, because "is the page count still 46" and "have field names changed"
 * are exactly the drift most worth discovering. Field parsing uses the **same** implementation in
 * web/public/assets/trend.js (normalizeEval), so "N rows parsed" here means the page can show data.
 * The fetch pacing is also the **same** (EVAL_FETCH: 3 concurrent + 350ms between batches) —
 * the health check tests the visitor's real path, and incidentally verifies that this pacing still doesn't hit upstream rate limits
 * (measured 2026-09-30: 8 concurrent requests return 429, see docs/trend-sources.md §2).
 */
import {
  normalizeEval, parseFlatYamlList, bestAiderRows,
  rankPapers, rankRepos, flattenModelsDev, rankSweBench, sweBoardNames,
  openrouterBoard, openrouterNames,
  rankClimbing, rankAuthors, rankPerformance, rankApps, flattenMedia,
  EVAL_FETCH,
} from '../web/public/assets/trend.js';
import { STOCK_BOARDS, normalizeThs, normalizeEm, normalizeBaidu, normalizeXq, XQ_URL } from './fetch-stock-boards.mjs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web/public/assets/data');

/**
 * `ORIGIN` affects only one thing: the request's `Origin:` header. Most HF endpoints **echo** it,
 * while Aider / models.dev / SWE-bench return `*`. So this value can be anything; its purpose is to make the check's
 * output line up with "what the real site sends", for easier log reading.
 * If unset, use the local preview address.
 */
const ORIGIN = process.env.SITE_ORIGIN || 'http://localhost:8788';

const SOURCES = [
  {
    name: 'HF 趋势模型',
    url: 'https://huggingface.co/api/models?sort=trendingScore&direction=-1&limit=50',
    kind: 'json',
  },
  { name: 'HF 最受喜欢', url: 'https://huggingface.co/api/models?sort=likes&direction=-1&limit=50', kind: 'json' },
  { name: 'HF 下载最多', url: 'https://huggingface.co/api/models?sort=downloads&direction=-1&limit=50', kind: 'json' },
  {
    name: 'Aider 编程榜',
    url: 'https://raw.githubusercontent.com/Aider-AI/aider/main/aider/website/_data/polyglot_leaderboard.yml',
    kind: 'yml',
  },
];

/* Sources for panels 6-9. GitHub's anonymous search is limited to 10 requests/minute, so only 1 request is sent here. */
const EXTRA = [
  {
    name: 'HF Spaces 趋势',
    url: 'https://huggingface.co/api/spaces?sort=trendingScore&direction=-1&limit=50',
    check: (d) => `${d.length} 个应用；榜首 ${d[0]?.id}`,
  },
  {
    name: 'HF 数据集趋势',
    url: 'https://huggingface.co/api/datasets?sort=trendingScore&direction=-1&limit=50',
    check: (d) => `${d.length} 个数据集；榜首 ${d[0]?.id}`,
  },
  {
    name: 'HF 每日论文',
    url: 'https://huggingface.co/api/daily_papers?limit=50',
    check: (d) => {
      const rows = rankPapers(d);
      return `${rows.length} 篇；最高赞 ${rows[0]?.votes}（${String(rows[0]?.title).slice(0, 40)}…）`;
    },
  },
  {
    name: 'GitHub 高星项目',
    url: `https://api.github.com/search/repositories?q=${encodeURIComponent(`topic:llm created:>${new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10)}`)}&sort=stars&order=desc&per_page=30`,
    check: (d) => {
      const rows = rankRepos(d.items, 'stargazers_count');
      return `${rows.length} 个仓库；榜首 ${rows[0]?.full_name}`;
    },
  },
];

/** Panel 10: models.dev (4.8MB; only verify it can be flattened, don't print content) */
const MODELS_DEV_URL = 'https://models.dev/api.json';

/** Panel 12: OpenRouter (usage board + model list, see the health-check section below) */
const OR_API = 'https://openrouter.ai/api/frontend/v1';
const OPENROUTER_RANKINGS_URL = `${OR_API}/rankings/models`;
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';

/** Panel 11: SWE-bench (4MB). ★ Key check: upstream hasn't changed the scale of resolved. */
const SWE_BENCH_URL =
  'https://raw.githubusercontent.com/swe-bench/swe-bench.github.io/master/data/leaderboards.json';

const EVAL_ENDPOINT = 'https://datasets-server.huggingface.co/rows';
const EVAL_PAGE = 100;
// Concurrency and inter-batch spacing are not defined locally: use trend.js's EVAL_FETCH (the page's real pacing)
// changing it here does nothing, changing it there this follows automatically — one source of truth for two consumers
const evalUrl = (offset) =>
  `${EVAL_ENDPOINT}?dataset=open-llm-leaderboard%2Fcontents&config=default&split=train&offset=${offset}&length=${EVAL_PAGE}`;

let bad = 0;

/** Send one request with Origin, reporting status/type/size/CORS/duration */
async function probe(name, url, { kind = 'json' } = {}) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      headers: { Origin: ORIGIN, accept: kind === 'yml' ? 'text/plain' : 'application/json' },
    });
    const cors = res.headers.get('access-control-allow-origin');
    const buf = Buffer.from(await res.arrayBuffer());
    const ms = Date.now() - t0;
    const corsOk = Boolean(cors);
    if (!res.ok || !corsOk) bad += 1;
    console.log(
      `  ${res.ok && corsOk ? '✅' : '❌'} ${name.padEnd(16)}` +
        `${res.status} · ${(buf.length / 1024).toFixed(0)}KB · ${ms}ms · ` +
        `CORS: ${cors ?? '（无 —— 浏览器会被拦）'}`
    );
    return { res, buf, cors, ms };
  } catch (e) {
    bad += 1;
    console.log(`  ❌ ${name.padEnd(16)}请求失败：${e.message}`);
    return null;
  }
}

console.log(`\n上游数据源体检（Origin: ${ORIGIN}）\n`);

/* ---------------- Three model boards + Aider ---------------- */

for (const s of SOURCES) {
  const r = await probe(s.name, s.url, { kind: s.kind });
  if (!r || !r.res.ok) continue;
  const text = r.buf.toString('utf8');
  try {
    if (s.kind === 'yml') {
      const rows = bestAiderRows(parseFlatYamlList(text));
      console.log(`     └ 解析出 ${rows.length} 个模型；榜首 ${rows[0]?.model} (${rows[0]?.rate}%)`);
    } else {
      const data = JSON.parse(text);
      console.log(`     └ ${data.length} 个模型；榜首 ${data[0]?.id}`);
    }
  } catch (e) {
    bad += 1;
    console.log(`     └ ❌ 解析失败（上游格式可能已变）：${e.message}`);
  }
}

/* ---------------- Panels 6-9 ---------------- */

console.log('');
for (const src of EXTRA) {
  const r = await probe(src.name, src.url);
  if (!r || !r.res.ok) continue;
  try {
    const d = JSON.parse(r.buf.toString('utf8'));
    console.log(`     └ ${src.check(d)}`);
  } catch (e) {
    bad += 1;
    console.log(`     └ ❌ 解析失败：${e.message}`);
  }
}

/*
 * ---------------- Panel 12: OpenRouter usage board ----------------
 * Both endpoints must be checked, and the point is **the relationship between them**:
 *   · usage board (rankings) — the main data, daily model usage;
 *   · model list (/api/v1/models) — only to get display names.
 * The name coverage rate is the most worthwhile number to print here: the list has only chat models, while usage
 * includes audio/video/embedding, so coverage is the practical metric for "how good this panel looks". If it drops,
 * upstream changed slugs or shrank the list, and on the page it only shows up as "some rows display slugs".
 */
{
  const r = await probe('OpenRouter 用量', OPENROUTER_RANKINGS_URL);
  const rm = await probe('OpenRouter 模型', OPENROUTER_MODELS_URL);
  if (r?.res.ok) {
    try {
      const { rows, date, total } = openrouterBoard(JSON.parse(r.buf.toString('utf8')).data);
      const nameOf = openrouterNames(rm?.res.ok ? JSON.parse(rm.buf.toString('utf8')).data : []);
            // Coverage weights by **usage**, not item count: what readers care about is "are the names of the big items on the board right"
      const tok = (rr) => (nameOf(rr.key) ? rr.tokens : 0);
      const named = rows.reduce((a, rr) => a + tok(rr), 0);
      console.log(
        `     └ ${date.slice(0, 10)} · ${rows.length} 个模型（已合并变体）· 总 ${(total / 1e12).toFixed(0)}T tokens；` +
          `榜首 ${nameOf(rows[0]?.key) ?? rows[0]?.key} (${rows[0]?.share.toFixed(1)}%)`
      );
      console.log(`     └ 名字覆盖率（按用量）：${((named / (total || 1)) * 100).toFixed(1)}%`);
    } catch (e) {
      bad += 1;
      console.log(`     └ ❌ 解析失败（上游格式可能已变）：${e.message}`);
    }
  }
}

/*
 * ---------------- Panels 12-16: OpenRouter's four boards ----------------
 * All go through the api/frontend route, and **their shapes differ** (see docs/trend-sources.md §4).
 * Here we print per board "how many rows parse, who is top", because these boards' most likely failure is
 * "the shape changed but the parser still reads the old shape" — on the page it only shows up as fewer rows, no error.
 */
{
  const eps = [
    ['上升榜 climbing', 'discovery', (d) => rankClimbing(d.data.climbing, 'climbing'), (r) => `${r.slug} +${r.growth.toFixed(1)}%`],
    ['突破榜 breakouts', 'discovery', (d) => rankClimbing(d.data.breakouts, 'breakouts'), (r) => `${r.slug} +${r.growth.toFixed(1)}%`],
    ['厂商份额', 'discovery', (d) => rankAuthors(d.data.authors), (r) => `${r.author} ${r.share.toFixed(1)}%`],
    ['性能（延迟）', 'performance', (d) => rankPerformance(d.data, 'latency'), (r) => `${r.name} ${r.latency}ms`],
    ['性能（吞吐）', 'performance', (d) => rankPerformance(d.data, 'throughput'), (r) => `${r.name} ${r.throughput}tok/s`],
        // The three AA boards were removed 2026-12-21: upstream schema changed to aaData.indexes, old parsing gets 0 rows
    ['应用（本日）', 'apps', (d) => rankApps(d.data.day), (r) => `${r.title} ${(r.tokens / 1e9).toFixed(0)}B`],
    ['图像模型', 'image-output', (d) => flattenMedia(d), (r) => r.slug],
    ['视频模型', 'video-output-hours', (d) => flattenMedia(d), (r) => r.slug],
    ['语音模型', 'stt-transcript-characters', (d) => flattenMedia(d), (r) => r.slug],
  ];
    // Fetch discovery / performance / benchmarks / apps once each to avoid duplicate requests
  const cache = new Map();
  for (const [name, ep, pick, fmt] of eps) {
    if (!cache.has(ep)) cache.set(ep, await probe(`OR ${name}`, `${OR_API}/rankings/${ep}`));
    const r = cache.get(ep);
    if (!r?.res.ok) continue;
    try {
      const rows = pick(JSON.parse(r.buf.toString('utf8')));
      const flag = rows.length ? '✅' : '❌';
      if (!rows.length) bad += 1;
      console.log(`     ${flag} ${name.padEnd(16)} ${rows.length} 行；榜首 ${rows[0] ? fmt(rows[0]) : '—'}`);
    } catch (e) {
      bad += 1;
      console.log(`     ❌ ${name} 解析失败（上游形状可能已变）：${e.message}`);
    }
  }
}

/*
 * ---------------- Stock boards (2026-12-21, 5 snapshots, 3 sources) ----------------
 * These sources **don't use direct browser fetches** (no CORS / require special headers); the snapshots are fetched in Actions,
 * so CORS isn't checked here — only "HTTP works + the **same** normalizer can parse items".
 */
{
  console.log('');
  const fmt = (items) => `${items.length} 条；榜首 ${items[0]?.name}（${items[0]?.changePct ?? '?'}%）`;
    // One representative board per source: Tonghuashun / Eastmoney (popularity + quotes, two hops) / Baidu A-shares
  const checks = [
    ['同花顺热榜', 'https://dq.10jqka.com.cn/fuyao/hot_list_data/out/hot_list/v1/stock?stock_type=a&type=hour&list_type=normal', normalizeThs],
  ];
  for (const [name, url, norm] of checks) {
    try {
      const res = await fetch(url, { headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const items = norm(await res.json());
      if (!items.length) throw new Error('0 条');
      console.log(`  ✅ ${name.padEnd(16)} ${fmt(items)}`);
    } catch (e) {
      bad += 1;
      console.log(`  ❌ ${name.padEnd(16)} ${e.message}`);
    }
  }
    // Xueqiu hot stocks: public SSR page (HTML not JSON), parsed with the same normalizer
  try {
    const res = await fetch(XQ_URL, {
      headers: { accept: 'text/html', 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const items = normalizeXq(await res.text());
    if (!items.length) throw new Error('0 条');
    console.log(`  ✅ 雪球热股榜     ${items.length} 条；榜首 ${items[0]?.name}（热度 ${items[0]?.heat ?? '?'}）`);
  } catch (e) {
    bad += 1;
    console.log(`  ❌ 雪球热股榜     ${e.message}`);
  }
    // Eastmoney: popularity board (POST) + push2 quotes; both hops must work
  try {
    const r1 = await fetch('https://emappdata.eastmoney.com/stockrank/getAllCurrentList', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appId: 'appId01', globalId: '786e4c21-70dc-435a-93bb-38', marketType: '', pageNo: 1, pageSize: 5 }),
    });
    if (!r1.ok) throw new Error(`人气榜 HTTP ${r1.status}`);
    const rankJson = await r1.json();
    const secids = (rankJson?.data || []).map((x) => `${String(x.sc).startsWith('SH') ? '1' : '0'}.${String(x.sc).slice(2)}`).join(',');
    const r2 = await fetch(`https://push2.eastmoney.com/api/qt/ulist.np/get?ut=f057cbcbce2a86e2866ab8877db1d059&fltt=2&invt=2&fields=f14,f3,f12,f2&secids=${secids}`);
    if (!r2.ok) throw new Error(`行情 HTTP ${r2.status}`);
    const items = normalizeEm(rankJson, await r2.json());
    if (!items.length) throw new Error('0 条');
    console.log(`  ✅ 东方财富人气榜   ${fmt(items)}`);
  } catch (e) {
    bad += 1;
    console.log(`  ❌ 东方财富人气榜   ${e.message}`);
  }
    // Baidu Gushitong: same endpoint for all three markets; try one each
  const baiduNow = new Date(Date.now() + 8 * 3600_000);
  const day = baiduNow.toISOString().slice(0, 10).replace(/-/g, '');
  const hour = baiduNow.toISOString().slice(11, 13);
  for (const [label, market] of [['百度股市通 A股', 'ab'], ['百度股市通 港股', 'hk'], ['百度股市通 美股', 'us']]) {
    try {
      const url =
        'https://finance.pae.baidu.com/selfselect/listsugrecomm?bizType=wisexmlnew&dsp=iphone&product=search&style=tablelist' +
        `&market=${market}&type=${encodeURIComponent('今日')}&day=${day}&hour=${hour}&pn=0&rn=12&finClientType=pc`;
      const res = await fetch(url, { headers: { accept: 'application/vnd.finance-web.v1+json', referer: 'https://gushitong.baidu.com/' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const items = normalizeBaidu(await res.json());
      if (!items.length) throw new Error('0 条');
      console.log(`  ✅ ${label.padEnd(16)} ${fmt(items)}`);
    } catch (e) {
      bad += 1;
      console.log(`  ❌ ${label.padEnd(16)} ${e.message}`);
    }
  }
    // Snapshot file existence (all should be present after Actions fetches them)
  for (const b of STOCK_BOARDS) {
    try {
      const j = JSON.parse(await readFile(path.join(DATA_DIR, `${b.key}.json`), 'utf8'));
      if (!Array.isArray(j.items) || !j.items.length) throw new Error('空 items');
      console.log(`  ✅ 快照 ${b.key.padEnd(15)} ${j.items.length} 条 · ${j.fetchedAt}`);
    } catch (e) {
      bad += 1;
      console.log(`  ❌ 快照 ${b.key.padEnd(15)} ${e.message}`);
    }
  }
}

/* ---------------- Panel 10: models.dev (large; measured separately) ---------------- */

{
    // ★ Both of these are now **first-screen** cost (loaded on entering the page), so the duration is worth watching
  const r = await probe('models.dev 模型库', MODELS_DEV_URL);
  if (r && r.res.ok) {
    try {
      const rows = flattenModelsDev(JSON.parse(r.buf.toString('utf8')));
      const dated = rows.filter((x) => x.release);
      console.log(`     └ ${rows.length} 个模型（${dated.length} 个有发布日期）；最新 ${dated[0]?.name} (${dated[0]?.release})`);
    } catch (e) {
      bad += 1;
      console.log(`     └ ❌ 摊平失败：${e.message}`);
    }
  }
}

/* ---------------- Panel 11: SWE-bench ---------------- */

{
  const r = await probe('SWE-bench 官方榜', SWE_BENCH_URL);
  if (r && r.res.ok) {
    try {
      const boards = JSON.parse(r.buf.toString('utf8')).leaderboards;
      const names = sweBoardNames(boards);
      const rows = rankSweBench(boards, 'Verified');
            // Scale guard: official resolved is a 0–100 percentage. If it ever becomes 0–1, this reports it immediately.
      const outOfRange = rows.filter((x) => x.score < 0 || x.score > 100);
      console.log(`     └ 子榜 ${names.join('/')}；Verified 去重后 ${rows.length} 个模型；榜首 ${rows[0]?.model} ${rows[0]?.score}%`);
      if (outOfRange.length) {
        bad += 1;
        console.log(`     └ ❌ resolved 量纲异常（超出 0-100）：${JSON.stringify(outOfRange.slice(0, 3))}`);
      }
    } catch (e) {
      bad += 1;
      console.log(`     └ ❌ 解析失败：${e.message}`);
    }
  }
}

/* ---------------- Eval boards (full pagination) ---------------- */

console.log('');
const t0 = Date.now();
let total = null;
let rows = [];
let failed = 0;

try {
  const first = await probe('评测榜 首页', evalUrl(0));
  if (first?.res.ok) {
    const j = JSON.parse(first.buf.toString('utf8'));
    total = j.num_rows_total;
    rows = j.rows.map((x) => x.row);
    const pageCount = Math.ceil(total / EVAL_PAGE);
    const offsets = [];
    for (let o = EVAL_PAGE; o < pageCount * EVAL_PAGE; o += EVAL_PAGE) offsets.push(o);

    for (let i = 0; i < offsets.length; i += EVAL_FETCH.batch) {
            // Inter-batch spacing matches the page (EVAL_FETCH.batchGapMs) — "batching" without pauses doesn't reduce concurrency
      if (i > 0) await new Promise((r) => setTimeout(r, EVAL_FETCH.batchGapMs));
      const batch = offsets.slice(i, i + EVAL_FETCH.batch);
      const got = await Promise.all(
        batch.map(async (o) => {
          try {
            const res = await fetch(evalUrl(o), { headers: { Origin: ORIGIN, accept: 'application/json' } });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return await res.json();
          } catch {
            failed += 1;
            return null;
          }
        })
      );
      for (const g of got) if (g) rows.push(...g.rows.map((x) => x.row));
    }

    const ok = rows.map(normalizeEval).filter(Boolean);
    const seen = new Map();
    for (const x of ok) {
      const p = seen.get(x.model);
      if (!p || x.score > p.score) seen.set(x.model, x);
    }
    const ranked = [...seen.values()].sort((a, b) => b.score - a.score);
    if (failed) bad += 1;
    console.log(
      `  ${failed ? '⚠️' : '✅'} 评测榜 全量     ${total} 行 / ${pageCount} 页 · ` +
        `${rows.length} 行到手 · ${failed} 页失败 · ${((Date.now() - t0) / 1000).toFixed(1)}s`
    );
    console.log(`     └ 可解析 ${ok.length} 行 / ${ranked.length} 个模型；榜首 ${ranked[0]?.model} (平均 ${ranked[0]?.score.toFixed(1)})`);
  }
} catch (e) {
  bad += 1;
  console.log(`  ❌ 评测榜 失败：${e.message}`);
}

/* ---------------- Conclusion ---------------- */

console.log(
  bad === 0
    ? '\n✅ 全部源今天可用（以上耗时即访客的实测等待）。\n'
    : `\n❌ 有 ${bad} 项异常：页面会对应地少一块数据（每个面板独立失败，不影响其它面板）。\n`
);
process.exitCode = bad === 0 ? 0 : 1;
