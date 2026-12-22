/**
 * Per-board snapshots: put all 18 "fetched live on the page" boards into in-site data/<key>.json (2026-10-20).
 *
 * Background: of the site's 39 boards, half used in-site snapshots (Chinese hot boards / news / HN…), and half fetched
 * upstream APIs directly in the browser (HuggingFace / OpenRouter / models.dev / GitHub…). Owner's decision:
 * **every small category is its own JSON data source, all updated on a schedule** — so this script
 * also fetches the directly-fetched half at build time; all 39 boards are now `data/<key>.json`.
 *
 * Output shape matches the hot-board split: `{ key, name, fetchedAt, payload }`,
 * payload = the upstream response as-is (multi-endpoint boards = array/object composed as the loader needs),
 * and the front end's trend.js uses `boardData(key)` to prefer the snapshot, falling back to a live fetch only when the file is missing.
 *
 * Fault tolerance: **one board failing doesn't blow up the whole round** — keep the old file (the site always has a "last success"
 * snapshot) and list it in the log; only if all fail does it exit non-zero (so Actions can see it).
 *
 * The eval boards are special: 46 pages, rate-limit sensitive, with their own pacing function; since 2026-10-20 they are recrawled every round (2 hours)
 * like the rest of the site (the 110-minute freshness window only blocks duplicate rounds right after a push/dispatch).
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'web', 'public', 'assets', 'data');
const UA = 'trend-site/1.0 (https://github.com/shaowenchen/trending; contact: shaowenchen@users.noreply.github.com)';
const EVAL_SNAPSHOT_MS = 110 * 60 * 1000;  // Aligned with the site-wide 2-hour cadence (owner, 2026-10-20): eval boards are recrawled every round too

const HF = 'https://huggingface.co/api';
const OR_FE = 'https://openrouter.ai/api/frontend/v1';
const OR_V1 = 'https://openrouter.ai/api/v1';
const EVAL_ENDPOINT = 'https://datasets-server.huggingface.co/rows';
const EVAL_DS = 'open-llm-leaderboard%2Fcontents';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/*
 * Upstream request count (including retries): the log faithfully reports "how many fetches, how many unique endpoints" —
 *   once()'s deduplication is evidenced by these two numbers (v1/models requested by 4 boards is still hit only once).
 */
let reqCount = 0;
const reqUrls = new Set();

async function fetchOk(url, { headers = {}, timeout = 60_000, accept = 'application/json' } = {}) {
  reqCount += 1;
  reqUrls.add(url);
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept, ...headers },
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

async function getJson(url, opts = {}) {
  const res = await fetchOk(url, opts);
  return res.json();
}

const ghHeaders = () =>
  process.env.GITHUB_TOKEN
    ? { headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } }
    : {};

const isoDaysAgo = (days) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

/* ---------- Eval boards: pagination + rate-limit pacing (mirrors the front end's empirically calibrated EVAL_FETCH) ---------- */

async function fetchEvalPages() {
  const PAGE = 100;

    // Single-page fetch: normal failures use a short backoff (from 800ms); 429 uses a long backoff (25s × count, bucket refills in ~60-70s).
  // The first page goes the same way — it decides the whole panel's fate, so give it two extra tries (firstAttempts=5).
  const getPage = async (i, attempts) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await getJson(
          `${EVAL_ENDPOINT}?dataset=${EVAL_DS}&config=default&split=train&offset=${i * PAGE}&length=${PAGE}`,
          { timeout: 90_000 },
        );
      } catch (e) {
        const rateLimited = /429/.test(String(e.message));
        if (attempt >= attempts) throw e;
        await sleep(rateLimited ? Math.min(25_000 * attempt, 60_000) : 800 * 2 ** (attempt - 1));
      }
    }
  };

  const first = await getPage(0, 5);
  const total = Number(first?.num_rows_total) || 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE));
    // Same shape as the front end's fetchAllEvalPages: store the "inner row" (the layer holding fullname / Average ⬆️ etc.),
  // not datasets-server's {row_idx, row} wrapper — normalizeEval
  // only recognizes the inner shape; storing the wrapper zeroes out every row on the snapshot path and silently falls back
  // to a live fetch (lesson from testing on 2026-10-20).
  const rows = [...(first?.rows ?? []).map((x) => x.row)];

    // 3 concurrent per batch, 700ms between batches; 3 attempts per page (including the first)
  for (let start = 1; start < pageCount; start += 3) {
    const batch = [];
    for (let i = start; i < Math.min(start + 3, pageCount); i++) {
      batch.push(getPage(i, 3).catch(() => null));
    }
    const parts = await Promise.all(batch);
    for (const part of parts) if (Array.isArray(part?.rows)) rows.push(...part.rows.map((x) => x.row));
    await sleep(700);
  }
  if (!rows.length) throw new Error('eval: 0 rows');
  return rows;
}

/*
 * ---------- Board definitions: key → fetch function (payload goes to the front end as-is for parsing) ----------
 *
 * ★ Each upstream **endpoint is fetched only once and fanned out to multiple categories** (owner's request, 2026-10-20):
 * OpenRouter's 5 endpoints are shared by 6 boards (v1/models by 4 boards, discovery by 2), and `once()` memoizes by endpoint name
 * — the first call really fetches, later ones reuse the same Promise (failures reused too: don't let 4 boards each retry and hit the
 * same endpoint 4 times). Same pattern as momoyu (1 aggregate API → 13 JSON files).
 * (2026-12-21: the benchmarks endpoint was removed along with the aaBench board — upstream's schema changed to
 * aaData.indexes, and live parsing returned 0 rows.)
 */

const upstream = new Map();  // Endpoint name → in-flight/completed Promise
function once(name, fn) {
  if (!upstream.has(name)) {
    upstream.set(
      name,
      (async () => fn())().catch((e) => {
                // Cache failures too: boards depending on the same endpoint get the same failure instead of re-hitting upstream
        upstream.set(name, Promise.reject(e));
        throw e;
      }),
    );
  }
  return upstream.get(name);
}

// OpenRouter shared endpoints (6)
const orModels = () => once('or-models', () => getJson(`${OR_V1}/models`));
const orRankings = () => once('or-rankings', () => getJson(`${OR_FE}/rankings/models`));
const orDiscovery = () => once('or-discovery', () => getJson(`${OR_FE}/rankings/discovery`));
const orPerfRank = () => once('or-perf', () => getJson(`${OR_FE}/rankings/performance`));
const orAppsRank = () => once('or-apps', () => getJson(`${OR_FE}/rankings/apps`));

const BOARDS = {
  trending: () => getJson(`${HF}/models?sort=trendingScore&direction=-1&limit=50`),
  liked: () => getJson(`${HF}/models?sort=likes&direction=-1&limit=50`),
  downloaded: () => getJson(`${HF}/models?sort=downloads&direction=-1&limit=50`),
  spaces: () => getJson(`${HF}/spaces?sort=trendingScore&direction=-1&limit=50`),
  datasets: () => getJson(`${HF}/datasets?sort=trendingScore&direction=-1&limit=50`),
  papers: () => getJson(`${HF}/daily_papers?limit=50`),
  newmodels: () => getJson('https://models.dev/api.json', { timeout: 120_000 }),
  swebench: () =>
    getJson(
      'https://raw.githubusercontent.com/swe-bench/swe-bench.github.io/master/data/leaderboards.json',
      { timeout: 120_000 },
    ),
    // Aider: upstream is YAML text; payload stores the raw text (the front end has its own minimal YAML parser)
  aider: async () => (await fetchOk(
    'https://raw.githubusercontent.com/Aider-AI/aider/main/aider/website/_data/polyglot_leaderboard.yml',
    { accept: 'text/plain' },
  )).text(),
    // GitHub rising-stars board: query exactly matches the front end's GH_QUERIES.week (created:>7 days ago)
  repos: async () => {
    const q = `topic:llm created:>${isoDaysAgo(7)}`;
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=30`;
    return getJson(url, ghHeaders());
  },
    // ↓ OpenRouter group: 5 endpoints × 6 boards, sharing the once() cache
  openrouter: async () => [await orRankings(), await orModels()],
  orCatalog: orModels,
  orTrends: async () => [await orDiscovery(), await orModels()],
  orAuthors: orDiscovery,
  orPerf: orPerfRank,
  orApps: async () => [await orAppsRank(), await orModels()],
};

/* eval doesn't enter the regular BOARDS rotation: 7-day window + rate-limit pacing handled separately */
async function evalRowsIfNeeded() {
  const file = path.join(DATA_DIR, 'eval.json');
  let fresh = false;
  try {
    const old = JSON.parse(await readFile(file, 'utf8'));
    fresh = Boolean(old?.fetchedAt && Date.now() - Date.parse(old.fetchedAt) < EVAL_SNAPSHOT_MS);
  } catch { /* File missing/corrupt → needs refetching */ }
  if (fresh) return { key: 'eval', skipped: '110 分钟窗口内，本轮跳过' };
  const rows = await fetchEvalPages();
  return { key: 'eval', payload: rows };
}

/* ---------- Main flow ---------- */

await mkdir(DATA_DIR, { recursive: true });

const results = [];
for (const [key, fn] of Object.entries(BOARDS)) {
  try {
    const payload = await fn();
    if (payload === undefined || payload === null) throw new Error('空响应');
    await writeFile(
      path.join(DATA_DIR, `${key}.json`),
      JSON.stringify({ key, name: key, fetchedAt: new Date().toISOString(), payload }, null, 1),
    );
    results.push(`OK   ${key} (${typeof payload === 'string' ? `${payload.length}B 文本` : Array.isArray(payload) ? `数组×${payload.length}` : '对象'})`);
  } catch (e) {
    results.push(`FAIL ${key}: ${e.message}（保留旧快照）`);
  }
}

try {
  const r = await evalRowsIfNeeded();
  if (r.payload) {
    await writeFile(
      path.join(DATA_DIR, 'eval.json'),
      JSON.stringify({ key: 'eval', name: 'eval', fetchedAt: new Date().toISOString(), payload: r.payload }, null, 1),
    );
    results.push(`OK   eval (${r.payload.length} 行原始数据)`);
  } else {
    results.push(`SKIP eval（${r.skipped}）`);
  }
} catch (e) {
  results.push(`FAIL eval: ${e.message}（保留旧快照）`);
}

console.log(results.join('\n'));
const okCount = results.filter((r) => r.startsWith('OK')).length;
const failCount = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n逐榜快照：成功 ${okCount} / 失败 ${failCount} / 跳过 ${results.length - okCount - failCount}｜上游 HTTP 请求 ${reqCount} 次 / 唯一端点 ${reqUrls.size} 个（once() 去重，OpenRouter 6 端点扇出 7 榜）`);
if (okCount === 0) process.exit(1);
