#!/usr/bin/env node
/**
 * Eastmoney 7x24 finance flash snapshot — `web/public/assets/data/finance-flash.json`.
 *
 * ## What this board is
 * Eastmoney's real-time finance news flash (7×24 快讯): short headlines + summaries around the clock.
 * It adds the "financial news / market flash" dimension the site was missing (the existing news boards are AI-only).
 *
 * ## Data path
 * `newsapi.eastmoney.com/kuaixun/v1/getlist_102_ajaxResult_50_1_.html` returns 50 items wrapped in a JS
 * assignment (`var ajaxResult={...}`); we strip the wrapper and parse JSON. No key, no CORS for a server-side
 * snapshot (build-time snapshot only).
 * Fields kept: title / time / source / url / summary (digest with a leading 【title】 prefix removed and
 * truncated to 100 characters). Time is normalized to an ISO instant with +08:00 (Beijing time).
 *
 * ## Failure semantics
 * Fetch/parse failure or fewer than 5 items → non-zero exit, old snapshot kept, no file written.
 * The schedule is the **fast** group (10–15 min cadence), not the 120 min slow group.
 *
 * ## Run manually
 *   npm run snap:finance-flash
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

const OUT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data/finance-flash.json'
);
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 trend-snapshot/1.0';
export const API_URL = 'https://newsapi.eastmoney.com/kuaixun/v1/getlist_102_ajaxResult_50_1_.html';
const MIN_ITEMS = 5;
export const SUMMARY_MAX = 100;

function normalizeTime(s) {
  const raw = String(s || '').trim();
  const m = raw.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/);
  if (!m) return raw;
  return `${m[1]}T${m[2]}:${m[3] || '00'}+08:00`;
}

function summarize(digest, title) {
  let text = String(digest || '').trim();
  const bracket = text.match(/^【([^】]+)】\s*/);
  if (bracket) {
    const inner = bracket[1].trim();
    if (inner === title || title.includes(inner) || inner.includes(title)) text = text.slice(bracket[0].length);
  }
  text = text.replace(/\s+/g, ' ').trim();
  const chars = [...text];
  if (chars.length > SUMMARY_MAX) return chars.slice(0, SUMMARY_MAX).join('') + '…';
  return text;
}

/** Eastmoney response text (or parsed object) → normalized entries (exported for tests) */
export function normalizeFinanceFlash(input) {
  let data = input;
  if (typeof input === 'string') {
    const m = input.match(/var\s+ajaxResult\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
    if (!m) return [];
    try {
      data = JSON.parse(m[1]);
    } catch {
      return [];
    }
  }
  const list = Array.isArray(data?.LivesList) ? data.LivesList : [];
  const out = [];
  for (const it of list) {
    const title = String(it?.title ?? it?.simtitle ?? '').trim();
    const url = String(it?.url_w ?? it?.url_unique ?? it?.url_m ?? '').trim();
    if (!title || !url) continue;
    out.push({
      rank: out.length + 1,
      title,
      time: normalizeTime(it?.showtime ?? it?.ordertime),
      source: '东方财富',
      url,
      summary: summarize(it?.digest, title),
    });
  }
  return out;
}

async function main() {
  const res = await fetch(API_URL, {
    headers: {
      accept: '*/*',
      'user-agent': UA,
      referer: 'https://kuaixun.eastmoney.com/',
    },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const items = normalizeFinanceFlash(await res.text());
  if (items.length < MIN_ITEMS) throw new Error(`只解析出 ${items.length} 条（< ${MIN_ITEMS}，疑似结构变了）`);
  const snapshot = {
    key: 'finance-flash',
    name: 'finance-flash',
    fetchedAt: new Date().toISOString(),
    items,
  };
  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
  await fs.writeFile(OUT_PATH, JSON.stringify(snapshot, null, 1) + '\n');
  console.log(
    `✓ ${items.length} 条 · 最新「${items[0].title}」${items[0].time} · 写入 ${path.relative(process.cwd(), OUT_PATH)}`
  );
}

if (isMain) {
  await main().catch((e) => {
    console.error(`✗ finance-flash snapshot failed (old snapshot kept, no file written): ${e.message}`);
    process.exitCode = 1;
  });
}
