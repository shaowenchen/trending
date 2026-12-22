#!/usr/bin/env node
/**
 * Snapshot "should it refresh" decision — for CI, and for humans.
 *
 * ## Why it is needed (a real incident on 2026-10-20)
 * The workflow used to refresh snapshots only on `schedule` / `workflow_dispatch`; pushes only deployed.
 * But GitHub's cron **doesn't guarantee punctuality, and under load an entire trigger can be dropped** — measured:
 * a `23 * {}` cadence missed three rounds in a row (no runs at 00:23 / 02:23 / 04:23Z), so the page
 * showed a 4-hour-old snapshot with `fetched at 08:00` not moving.
 *
 * So the refresh condition became "**refresh when the data is old enough**" rather than "only scheduled tasks refresh":
 *   · the normal scheduled path is unchanged (once every 2 hours);
 *   · any push becomes a fallback — when cron is dropped, the next code push fills in the old data;
 *   · when data is fresh, a push **does nothing**, avoiding hitting upstream repeatedly (owner's request).
 * This also breaks the "refresh → commit → push → deploy again" chain at the second step: the second round
 * sees the just-written new timestamp and skips directly, so there is no self-loop.
 *
 * ## Measure: take the **newest** fetchedAt across all snapshots
 * It answers "when was this pipeline's last successful fetch", which is exactly what we need to judge.
 * We can't use the oldest: different upstreams' timestamps come from different sources (Weibo etc. use the site's create_time,
 * which may lag by hours), and using it as the benchmark would judge "should refresh" every round.
 *
 * ## Grouping (2026-10-21): judge age separately for hot boards and heavy boards
 * Different boards' "how fresh should it be" differs by orders of magnitude: minute-level boards like Weibo/Douyin are "slow" at 2 hours;
 * while eval (46 rate-limited pages) / swebench (4MB) / full HF hitting upstream every 15 minutes is harassment.
 * So `--group fast|slow` is supported:
 *   · fast — cn-hot.json + video-boards.json + finance-flash.json (momoyu's 15 boards + Douyin/Xiaohongshu + 7x24 finance flash),
 *     threshold 20 minutes;
 *   · slow — all other snapshots, threshold 120 minutes;
 *   · no argument — all snapshots, 90 minutes (the manual `npm run snap:age` measure, unchanged).
 * Output: `stale=true|false` is written to `$GITHUB_OUTPUT` (just printed locally),
 * and exit code 0 means "needs refresh", 1 means "still fresh" — convenient for use outside `if:` too.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
import { HOT_LIST_KEYS } from '../web/public/assets/trend.js';
import { BOARDS as VIDEO_BOARDS } from './fetch-video-boards.mjs';
import { SITE_FILES } from './build-site.mjs';

const DATA_DIR = path.join(ROOT, 'web', 'public', 'assets', 'data');

/**
 * Threshold for "old". Scheduled tasks run once every 2 hours, so:
 *   · 90 minutes — sits between two normal refreshes; the normal path never triggers it (previous round just fetched),
 *     only a "missed round" makes it stale. 30 minutes of margin covers common cron delays.
 *   · Overridable with `SNAP_MAX_AGE_MINUTES` (temporarily lower/raise it for emergencies).
 */
const MAX_AGE_MIN = Number(process.env.SNAP_MAX_AGE_MINUTES || 90);

// ── fast group file list: **derived from the two fast scripts' exports** (single source of truth) ──
// When adding a split file (e.g. momoyu adds a source), changing HOT_LIST_KEYS in trend.js /
// BOARDS in fetch-video-boards makes the list follow automatically — otherwise a new file falls into
// the slow group and pollutes age judgment (the slow group's "newest file age" gets pressed to 0, so snap:slow never triggers,
// encountered in testing 2026-10-21).
const FAST_FILES = [
  'cn-hot.json',                                              // fetch-momoyu-hot (aggregate)
  'video-boards.json',                                  // fetch-video-boards (aggregate)
  'finance-flash.json',                                  // fetch-finance-flash (7x24 flash, 10-15 min cadence)
  ...HOT_LIST_KEYS.map((k) => `${k}.json`),                // momoyu 13 boards split
  ...VIDEO_BOARDS.map((b) => `${b.key}.json`),          // Douyin/Xiaohongshu split
];

/** Group definitions: group name → [file list, threshold minutes]. fast = minute-level hot boards; slow = all the rest. */
const GROUPS = {
  fast: { files: FAST_FILES, maxAge: Number(process.env.SNAP_FAST_MAX_AGE_MINUTES || 10) },
  slow: { files: null, maxAge: Number(process.env.SNAP_SLOW_MAX_AGE_MINUTES || 120) },  // null = all except fast
};

const args = process.argv.slice(2);
const groupArg = args.includes('--group') ? args[args.indexOf('--group') + 1] : null;
if (groupArg && !GROUPS[groupArg]) {
  console.error(`未知分组：${groupArg}（可用：${Object.keys(GROUPS).join(' / ')}）`);
  process.exit(2);
}
const GROUP = groupArg ? GROUPS[groupArg] : null;
const maxAge = GROUP ? GROUP.maxAge : MAX_AGE_MIN;

/** Newest fetchedAt in the given file set (= last successful fetch time); null if missing/all corrupt */
const now = Date.now();
/** Which snapshot files required by the publish set are missing on disk (missing = should refresh, else the build fails) */
async function missingSnapshots() {
  const expected = SITE_FILES.filter((f) => f.startsWith('assets/data/')).map((f) => path.basename(f));
  const have = new Set(await readdir(DATA_DIR));
  return expected.filter((f) => !have.has(f));
}

async function latestFetchedAt() {
  let newest = null;
  let files = (await readdir(DATA_DIR)).filter((f) => f.endsWith('.json'));
  if (GROUP) {
    files = GROUP.files ? files.filter((f) => GROUP.files.includes(f)) : files.filter((f) => !GROUPS.fast.files.includes(f));
  }
  for (const f of files) {
    try {
      const j = JSON.parse(await readFile(path.join(DATA_DIR, f), 'utf8'));
      const t = Date.parse(j?.fetchedAt ?? '');
            // A future timestamp = a timezone-parsing accident (a site timestamp without a timezone, etc.); it must not press age into
      // negative numbers and make the whole group "always fresh" — just leave it out of the calculation
      if (Number.isFinite(t) && t <= now + 5 * 60000 && (newest === null || t > newest)) newest = t;
    } catch {
            // Corrupt files don't take part: unreadable is "unknown", not "very old"
    }
  }
  return newest;
}

const newest = await latestFetchedAt();
const missing = await missingSnapshots();
const ageMin = newest === null ? Infinity : Math.round((now - newest) / 60000);
// ★ Group thresholds (the previous version changed only the display, not the decision — 31>20 still judged 'fresh').
// A **missing snapshot file** (a new board launched, file not yet fetched) also counts as "should refresh" — otherwise judging "fresh" by time
// would skip the fetch, and the build would fail on reading a nonexistent file (thought of ahead of the 2026-12-21 stock board launch).
const stale = newest === null || missing.length > 0 || ageMin > maxAge;

const when = newest === null ? '没有任何可读快照' : `${new Date(newest).toISOString()}（${ageMin} 分钟前）`;
console.log(`快照最新时刻：${when}`);
if (missing.length) console.log(`缺快照文件：${missing.join('、')}（按"该刷"处理）`);
console.log(`判定：${stale ? '需要刷新' : '仍然新鲜'}（${groupArg ? `组 ${groupArg} · ` : ''}阈值 ${maxAge} 分钟）`);

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `stale=${stale}\nage_minutes=${ageMin}\n`);
} else if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `快照最新时刻：${when}\n\n判定：${stale ? '需要刷新' : '仍然新鲜'}\n`);
}

process.exit(stale ? 0 : 1);
