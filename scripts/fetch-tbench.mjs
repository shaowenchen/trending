#!/usr/bin/env node
/**
 * Terminal-Bench board snapshot — `web/public/assets/data/tbench.json`.
 *
 * ## What this board is
 * Terminal-Bench measures the ability to **get a task done in a real terminal** (install packages, edit config, run
 * commands); it tests the agent, not the bare model. Among the site's eval boards it is the only "terminal/ops" dimension.
 *
 * ## Data path (why it "parses the page" instead of using an API)
 * `www.tbench.ai` has no public API; the data is embedded in the HTML as a Next.js **RSC flight payload**:
 * `self.__next_f.push([1,"…"])`, and the JSON inside the payload is **double-escaped**
 * (`\\"`). Parsing steps:
 *   1. Unescape `\"` back to `"` across the page (the payload is an escaped string in HTML);
 *   2. Find `"rows":[` and bracket-match to extract the array;
 *   3. JSON.parse → per row take metadata.agent_display / model_display / metrics.accuracy.
 *
 * ## Failure semantics (★ a hard requirement of the task spec)
 * On parse failure **keep the previous snapshot and raise a warning** — write no file, but don't blank the page either.
 *   When a page redesign changes the structure, this is the insurance that "the board is still viewable online".
 *
 * ## Run manually
 *   npm run snap:tbench
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

const OUT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data/tbench.json'
);
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 trend-snapshot/1.0';
const PAGE_URL = 'https://www.tbench.ai/leaderboard';
const MIN_ITEMS = 3;

/**
 * Extract leaderboard rows from the page HTML (exported for tests).
 * Returns null when "the data isn't found in the page structure" (the caller keeps the old snapshot based on that).
 */
export function parseTbenchHtml(html) {
  const raw = String(html ?? '');
  if (!raw.includes('__next_f')) return null;
    // The flight payload is `\"`-escaped in the HTML; only after unescaping is it valid JSON text
  const unescaped = raw.replace(/\\"/g, '"').replace(/\\n/g, '\n');
  const start = unescaped.indexOf('"rows":[');
  if (start === -1) return null;
  const arrStart = start + '"rows":'.length;
  let depth = 0;
  let slice = null;
  for (let i = arrStart; i < unescaped.length; i += 1) {
    const c = unescaped[i];
    if (c === '[') depth += 1;
    else if (c === ']') {
      depth -= 1;
      if (depth === 0) {
        slice = unescaped.slice(arrStart, i + 1);
        break;
      }
    }
  }
  if (!slice) return null;
  let rows;
  try {
    rows = JSON.parse(slice);
  } catch {
    return null;
  }
  if (!Array.isArray(rows)) return null;
  const out = [];
  for (const r of rows) {
    const md = r?.metadata || {};
    const metrics = r?.metrics || {};
    const agent = String(md?.agent_display?.label ?? '').trim();
    const model = String(md?.model_display?.label ?? '').trim();
    const acc = Number(metrics?.accuracy);
    if (!agent && !model) continue;
    if (!Number.isFinite(acc)) continue;
    out.push({
      rank: Number.isFinite(Number(r?.rank)) ? Number(r.rank) : out.length + 1,
      agent,
      model,
      org: String(md?.agent_org?.label ?? md?.model_org?.label ?? '').trim(),
            // Upstream accuracy is already a percentage (64.85 = 64.85%); **do not multiply by 100**
      score: Math.round(acc * 100) / 100,
      trials: Number.isFinite(Number(metrics?.n_trials)) ? Number(metrics.n_trials) : null,
      date: String(md?.date ?? '').trim(),
    });
  }
  out.sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9));
  return out;
}

async function main() {
  let html;
  try {
    const res = await fetch(PAGE_URL, {
      headers: { accept: 'text/html', 'user-agent': UA },
      signal: AbortSignal.timeout(30000),
      redirect: 'follow',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    html = await res.text();
  } catch (e) {
    console.error(`✗ 抓取失败：${e.message} —— 旧快照保留，不写文件`);
    process.exit(1);
  }

  const items = parseTbenchHtml(html);
  if (!items) {
    console.error('✗ 页面里没找到 leaderboard 数据（结构可能变了）—— 旧快照保留，不写文件');
    process.exit(1);
  }
  if (items.length < MIN_ITEMS) {
    console.error(`✗ 只解析出 ${items.length} 条（< ${MIN_ITEMS}）—— 旧快照保留，不写文件`);
    process.exit(1);
  }

  const snapshot = { fetchedAt: new Date().toISOString(), source: PAGE_URL, items };
  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
  await fs.writeFile(OUT_PATH, JSON.stringify(snapshot, null, 1) + '\n');
  console.log(
    `✓ ${items.length} 条 · 榜首「${items[0].agent || items[0].model}」${items[0].score}% · 写入 ${path.relative(process.cwd(), OUT_PATH)}`
  );
}

if (isMain) await main();
