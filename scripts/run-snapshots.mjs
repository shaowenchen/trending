#!/usr/bin/env node
/**
 * Snapshot group runner — isolates per-board failures so one failing upstream
 * never aborts the rest of a scheduled refresh.
 *
 * Why it exists: `npm run snap:slow` used to be a long `a && b && c && ...` chain.
 * With `&&`, the first failing board (e.g. LMArena HTTP 503 on 2026-12-22) aborts
 * every later board in the same round, and the workflow stops before committing
 * the snapshots that *did* refresh. This runner invokes each script in turn,
 * keeps going on failure, and prints a summary that names exactly which boards
 * failed (old snapshots stay in place for those boards).
 *
 * Exit semantics: non-zero only when **every** board in the group failed.
 * A partial success exits 0 so CI still commits the refreshed snapshots, while
 * the summary (and a ::warning:: line in Actions) calls out the failures.
 *
 * Usage:
 *   node scripts/run-snapshots.mjs fast|slow|all
 */
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const SNAPSHOT_GROUPS = {
  fast: ['snap:momoyu', 'snap:video', 'snap:finance-flash'],
  slow: [
    'snap:gh-trending', 'snap:ai-news', 'snap:ai-press', 'snap:hn', 'snap:hn-ai', 'snap:wiki',
    'snap:trends', 'snap:onthisday', 'snap:live', 'snap:lma', 'snap:wiki-top',
    'snap:appstore', 'snap:tbench', 'snap:producthunt', 'snap:stock',
    'snap:finance-boards',
  ],
  all: [
    'snap:gh-trending', 'snap:ai-news', 'snap:ai-press', 'snap:momoyu', 'snap:hn', 'snap:hn-ai',
    'snap:wiki', 'snap:trends', 'snap:video', 'snap:onthisday', 'snap:live',
    'snap:lma', 'snap:wiki-top', 'snap:appstore', 'snap:tbench', 'snap:producthunt',
    'snap:stock', 'snap:finance-boards', 'snap:finance-flash',
  ],
};

/** Run one npm script; returns true on exit code 0. */
export function runStep(script) {
  const res = spawnSync('npm', ['run', script], { stdio: 'inherit', shell: process.platform === 'win32' });
  return res.status === 0;
}

export { runStep as defaultRunStep };

/**
 * Run every script in the group, continue on failure, print the summary.
 * Returns { ok, failed, total } (exported for tests with an injectable runner).
 */
export function runGroup(group, { run = runStep, log = console.log, warn = console.warn } = {}) {
  const scripts = SNAPSHOT_GROUPS[group];
  if (!scripts) throw new Error(`unknown snapshot group: ${group} (available: ${Object.keys(SNAPSHOT_GROUPS).join(', ')})`);
  const failed = [];
  for (const script of scripts) {
    log(`\n==> ${script}`);
    if (!run(script)) failed.push(script);
  }

  const ok = scripts.length - failed.length;
  log(`\nSnapshot group "${group}": ${ok}/${scripts.length} succeeded`);
  if (failed.length) {
    const msg = `Snapshot failures (old snapshots kept): ${failed.join(', ')}`;
    log(`Failed: ${failed.join(', ')}`);
    warn(`::warning::${msg}`);
  }
  return { ok, failed, total: scripts.length };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const group = process.argv[2] || 'all';
  if (!SNAPSHOT_GROUPS[group]) {
    console.error(`unknown snapshot group: ${group} (available: ${Object.keys(SNAPSHOT_GROUPS).join(', ')})`);
    process.exit(2);
  }
  const { ok } = runGroup(group);
  if (ok === 0) process.exit(1);
}
