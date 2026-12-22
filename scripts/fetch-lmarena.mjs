#!/usr/bin/env node
/**
 * LMArena arena leaderboard snapshot — `web/public/assets/data/lmarena.json`.
 *
 * ## What this board is
 * LMArena (formerly Chatbot Arena)'s **human blind-test Elo**: real people vote between two anonymous responses,
 * accumulated into a rating. It measures "who is more likable in use", which is **not the same thing** as benchmark-style evals (eval / aaBench)
 * — exactly the piece the site was missing (the model boards had downloads/heat only, no
 * human preference).
 *
 * ## Data paths
 * 1. **Primary**: `datasets-server.huggingface.co/first-rows?dataset=lmarena-ai/leaderboard-dataset&config=text&split=latest`
 *    measured to echo the Origin and allow credentials when given an Origin → the browser can fetch directly (`trend.js` prefers
 *    a direct fetch); the snapshot this script produces is a **fallback**: when upstream glitches or is offline the page still has data.
 *    ★ This endpoint returned HTTP 503 `ResponseNotReady` ("server is busier than usual") for the whole repo on
 *    2026-12-22 — a temporary upstream capacity issue, not a schema/CORS change. It is still tried first (with
 *    retries/backoff and `Retry-After` respect), because when it recovers the browser direct fetch works again.
 * 2. **Fallback**: the official raw parquet file on Hugging Face
 *    `huggingface.co/datasets/lmarena-ai/leaderboard-dataset/resolve/main/text/latest-00000-of-00001.parquet`
 *    (650 KB, HTTP 200 even while datasets-server is 503). Parsed by the zero-dependency `scripts/lib/parquet-lite.mjs`
 *    reader; only `category === 'overall'` rows are kept (the text main board) and sorted by upstream rank.
 * Fields: model_name / organization / license / rating / vote_count / rank / category.
 *
 * ## Scope
 *   Take only the `config=text` / `text/latest` main board (the text board among the 24 sub-boards; multimodal boards come separately);
 *   `rank` comes from upstream, not re-sorted here — upstream has its own tie-handling rules.
 *
 * ## Failure semantics
 * Both paths fail (or fewer than 5 parsed) → non-zero exit, no file written, old snapshot kept.
 *
 * ## Run manually
 *   npm run snap:lma
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readParquet } from './lib/parquet-lite.mjs';

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

const OUT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data/lmarena.json'
);
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 trend-snapshot/1.0';
const API_URL =
  'https://datasets-server.huggingface.co/first-rows?dataset=lmarena-ai%2Fleaderboard-dataset&config=text&split=latest';
const PARQUET_URL =
  'https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset/resolve/main/text/latest-00000-of-00001.parquet';
const MIN_ITEMS = 5;
/** Retry backoff (ms): 4 attempts total for each path */
export const RETRY_DELAYS = [1000, 3000, 8000];
const MAX_RETRY_AFTER_MS = 30000;

/** rows → standard entries (exported for tests) */
export function normalizeLmarena(json) {
  const rows = Array.isArray(json?.rows) ? json.rows : [];
  return normalizeLmarenaRows(rows.map((r) => r?.row || r));
}

/** Flat row objects (first-rows `.row` items or parquet rows) → standard entries (exported for tests) */
export function normalizeLmarenaRows(rows) {
  const out = [];
  for (const row of rows || []) {
    const model = String(row?.model_name ?? '').trim();
    const rating = Number(row?.rating);
    if (!model || !Number.isFinite(rating)) continue;
    out.push({
      rank: Number.isFinite(Number(row?.rank)) ? Number(row.rank) : null,
      model,
      org: String(row?.organization ?? '').trim(),
      license: String(row?.license ?? '').trim(),
      rating: Math.round(rating * 10) / 10,
      votes: Number.isFinite(Number(row?.vote_count)) ? Number(row.vote_count) : null,
      category: String(row?.category ?? '').trim(),
    });
  }
  // Upstream rank may be missing: fall back to sorting by rating descending
  out.sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || b.rating - a.rating);
  return out;
}

/** Parse the official raw parquet buffer into standard entries (text overall board, exported for tests) */
export function normalizeLmarenaParquet(buf) {
  const rows = readParquet(buf).filter((r) => String(r?.category ?? '').trim() === 'overall');
  return normalizeLmarenaRows(rows).slice(0, 100);
}

function retryAfterMs(res) {
  const h = res?.headers?.get?.('retry-after');
  if (!h) return null;
  const sec = Number(h);
  if (Number.isFinite(sec) && sec >= 0) return Math.min(sec * 1000, MAX_RETRY_AFTER_MS);
  const at = Date.parse(h);
  if (Number.isFinite(at)) return Math.min(Math.max(0, at - Date.now()), MAX_RETRY_AFTER_MS);
  return null;
}

async function fetchBufferWithRetry(url, { accept, parseJson = false } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt += 1) {
    let wait = RETRY_DELAYS[attempt];
    try {
      const res = await fetch(url, {
        headers: {
          accept: accept || 'application/json',
          'user-agent': UA,
          referer: 'https://huggingface.co/',
        },
        signal: AbortSignal.timeout(30000),
        redirect: 'follow',
      });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        const ra = retryAfterMs(res);
        if (ra !== null) wait = ra;
        throw err;
      }
      return parseJson ? await res.json() : Buffer.from(await res.arrayBuffer());
    } catch (e) {
      lastErr = e;
      if (attempt < RETRY_DELAYS.length) {
        console.warn(`  ! attempt ${attempt + 1} failed (${e.message}) -- retrying in ${Math.round(wait / 1000)}s`);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }
  throw lastErr || new Error('fetch failed');
}

async function fetchPrimary() {
  const json = await fetchBufferWithRetry(API_URL, { parseJson: true });
  const items = normalizeLmarena(json);
  if (items.length < MIN_ITEMS) throw new Error(`only parsed ${items.length} items (< ${MIN_ITEMS})`);
  return { items, via: 'datasets-server first-rows' };
}

async function fetchFallback() {
  const buf = await fetchBufferWithRetry(PARQUET_URL, { accept: 'application/octet-stream' });
  const items = normalizeLmarenaParquet(buf);
  if (items.length < MIN_ITEMS) throw new Error(`only parsed ${items.length} items (< ${MIN_ITEMS})`);
  return { items, via: 'HF parquet fallback' };
}

async function main() {
  const failures = [];
  let result = null;
  if (process.env.LMA_FORCE_PARQUET !== '1') {
    try {
      result = await fetchPrimary();
    } catch (e) {
      failures.push(`primary: ${e.message}`);
      console.warn(`  ! datasets-server first-rows failed (${e.message}) -- trying parquet fallback`);
    }
  }
  if (!result) {
    try {
      result = await fetchFallback();
    } catch (e) {
      failures.push(`parquet fallback: ${e.message}`);
    }
  }
  if (!result) {
    console.error(`✗ LMArena snapshot failed (old snapshot kept, no file written): ${failures.join('; ')}`);
    process.exitCode = 1;
    return;
  }
  const { items, via } = result;
  if (items.length < MIN_ITEMS) {
    console.error(`✗ only parsed ${items.length} items (< ${MIN_ITEMS}, schema may have changed) -- old snapshot kept`);
    process.exitCode = 1;
    return;
  }
  const snapshot = {
    fetchedAt: new Date().toISOString(),
    source: 'lmarena',
    category: 'text',
    items,
  };
  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
  await fs.writeFile(OUT_PATH, JSON.stringify(snapshot, null, 1) + '\n');
  console.log(
    `✓ ${items.length} items · top「${items[0].model}」${items[0].rating} · via ${via} · wrote ${path.relative(process.cwd(), OUT_PATH)}`
  );
}

if (isMain) await main();
