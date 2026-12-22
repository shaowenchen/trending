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
 * ## Data path
 * `datasets-server.huggingface.co/first-rows?dataset=lmarena-ai/leaderboard-dataset`
 * measured to echo the Origin and allow credentials when given an Origin → the browser can fetch directly (`trend.js` prefers
 * a direct fetch); the snapshot this script produces is a **fallback**: when upstream glitches or is offline the page still has data.
 * Fields: model_name / organization / license / rating / vote_count / rank / category.
 *
 * ## Scope
 *   Take only the `config=text` main board (the text board among the 24 sub-boards; multimodal boards come separately);
 *   `rank` comes from upstream, not re-sorted here — upstream has its own tie-handling rules.
 *
 * ## Failure semantics
 * Cannot fetch / fewer than 5 parsed → non-zero exit, no file written, old snapshot kept.
 *
 * ## Run manually
 *   npm run snap:lma
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

const OUT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data/lmarena.json'
);
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 trend-snapshot/1.0';
const API_URL =
  'https://datasets-server.huggingface.co/first-rows?dataset=lmarena-ai%2Fleaderboard-dataset&config=text&split=latest';
const MIN_ITEMS = 5;

/** rows → standard entries (exported for tests) */
export function normalizeLmarena(json) {
  const rows = Array.isArray(json?.rows) ? json.rows : [];
  const out = [];
  for (const r of rows) {
    const row = r?.row || r;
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

async function main() {
  const res = await fetch(API_URL, {
    headers: { accept: 'application/json', 'user-agent': UA },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    console.error(`✗ 抓取失败：HTTP ${res.status}（旧快照保留，不写文件）`);
    process.exit(1);
  }
  const items = normalizeLmarena(await res.json());
  if (items.length < MIN_ITEMS) {
    console.error(`✗ 只解析出 ${items.length} 条（< ${MIN_ITEMS}，疑似结构变了）—— 旧快照保留`);
    process.exit(1);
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
    `✓ ${items.length} 条 · 榜首「${items[0].model}」${items[0].rating} 分 · 写入 ${path.relative(process.cwd(), OUT_PATH)}`
  );
}

if (isMain) await main();
