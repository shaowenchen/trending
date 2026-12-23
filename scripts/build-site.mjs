#!/usr/bin/env node
/**
 * Build: copy the **files to publish** from `web/public/` to `dist/`, resolving `{{…}}` placeholders.
 *
 * ## Why this step exists (GitHub Pages can serve the repo directory directly)
 * Two reasons, neither of which is "we wanted a build step":
 *
 *  1. **Placeholders must be resolved.** The GTM container ID (`src/site/gtm.js`) has one source of truth,
 *     and the page writes `{{GTM}}`; the same goes for the theme bootstrap, navigation, index bar, and topic
 *     sections (their own `{{…}}` placeholders). The site is pure static, with no "request time", so
 *     replacement can only happen at the build step. An unresolved `{{XXX}}` in published HTML is a defect
 *     (visitors see the literal), and the build fails for it. (The brand word used to be `{{BRAND}}`; from
 *     the evening of 2026-10-20 the title/header switched to per-language skeleton copy, retiring that
 *     placeholder — see the top of `src/site/brand.js`.)
 *
 *  2. **The publish set must be a whitelist.** `web/public/assets/` holds both runtime scripts and
 *     `*.test.js`. With an "exclude" rule (copy everything, drop tests), a future `foo.local.js`, `.DS_Store`,
 *     or draft page would **silently go live**. A whitelist fails as "a new file isn't published" (visible);
 *     an exclusion list fails as "something that shouldn't be published is published" (invisible). This picks the former.
 *
 * ## Why write `.nojekyll`
 * GitHub Pages runs Jekyll by default. This site doesn't need it and doesn't want it: the pages are **hand-written**,
 * and an extra transform we can't control would make "what you see opening dist locally" differ from "what actually runs online".
 * An empty `.nojekyll` makes Pages publish dist/ as-is.
 * (The Actions path (upload-pages-artifact) already packages as-is; this file is a fallback for
 *  publishing directly from a branch — neither path should let Jekyll interfere.)
 *
 * ## Validation (non-zero exit on failure; don't ship a broken artifact)
 *   · any `{{…}}` placeholder left in a published file → fail;
 *   · any relative asset (css / js) referenced by a page but not in the publish set → fail
 *     (this is the most typical cause of a blank static site: a wrong path or an uncopied file looks fine
 *      locally, 404s online, and the page says nothing);
 *   · a published script `import`ing a file outside the publish set → fail
 *     (same idea, another resolution chain: besides HTML `href`/`src`, an ES module keeps fetching
 *      along imports. This one was missed once, see `findMissingImports`);
 *   · any `*.test.js` in the publish set → fail.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BRAND, findUnresolvedPlaceholders } from '../src/site/brand.js';
import { injectGtm } from '../src/site/gtm.js';
// Theme bootstrap script (the synchronous inline script in head): its body comes from
// bootSnippet() in assets/theme.js, sharing the same localStorage key as the theme module — see that file's header.
import { injectThemeBoot } from '../src/site/theme-boot.js';
// The sources of truth for panel ids and tags live under `web/public/assets/` — the browser can only get files in the publish set,
// so they must be somewhere the browser can reach; importing them across directories from Node is fine (see that file's header).
import { injectNav, injectIndex, injectTopics } from '../src/site/nav.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Publish set — a **whitelist**, relative to `web/public/`.
 *
 * After the flat-site change there are only **two pages**: `index.html` (Chinese) and `en/index.html` (English).
 * All 34 boards are laid out on these two pages (`trend.js` builds skeletons at runtime + lazy loads);
 * the old 34×2 board pages and `tags.html` / `tag.html` have been removed.
 *
 * This list must **match the source directory exactly** — omit one and it 404s online (e.g. a snapshot
 * JSON that isn't published); list a nonexistent file and the build fails reading it
 * (`site.test.js` has another assertion comparing the two).
 */
export const SITE_FILES = [
  'index.html',
  'site.css',
  'en/index.html',
    // ★ 2026-10-19 mobile tab adaptation: full favicon set + PWA manifest (referenced by the head of both the home and en pages)
  'favicon.svg',
  'favicon-32.png',
  'favicon-48.png',
  'apple-touch-icon.png',
  'icon-512.png',
  'manifest.webmanifest',
  'assets/trend.js',
  'assets/boards.js',
  'assets/ui.js',
  'assets/i18n.js',
    // Theme switch (three states + header button). ★ It must be in the publish set: `index.html` has
  // `<script src="assets/theme.js" type="module">`, and `findMissingAssets`
  // validates against that src — omitting it is not "one feature missing", it is **a hard build failure**.
  'assets/theme.js',
    // 2026-10-19 daily view: quote library (synchronous import, must ship with the page) + on-this-day snapshot
  'assets/quotes.js',
  'assets/data/onthisday.json',
  'assets/data/onthisday-en.json',
    // Build-time snapshots (generated and committed by scripts/fetch-*.mjs; being in the whitelist means a missing file
  // fails the build instead of quietly 404ing online)
  'assets/data/gh-trending.json',
  'assets/data/ai-news.json',
  'assets/data/ai-press.json',
  'assets/data/cn-hot.json',
    // 2026-10-16: snapshots for three new boards
  'assets/data/hn-top.json',
  'assets/data/wiki-attention.json',
  'assets/data/google-trends.json',
    // Video/lifestyle hot-board snapshots (Douyin/Xiaohongshu via the uapis mirror, see fetch-video-boards.mjs)
  'assets/data/video-boards.json',
    // 2026-10-22: four Chinese boards from the uapis mirror (split snapshots)
  'assets/data/baidu.json',
  'assets/data/v2ex.json',
  'assets/data/qqnews.json',
  'assets/data/kuaishou.json',
    // 2026-10-28: snapshots for 5 new boards
  'assets/data/lmarena.json',
  'assets/data/wiki-top.json',
  'assets/data/appstore.json',
  'assets/data/tbench.json',
  'assets/data/producthunt.json',
    // ★ 2026-10-19 per-panel split snapshots (loadHotList lazy-loads per panel; missing = build failure)
  'assets/data/aifaner.json',
  'assets/data/bilibili.json',
  'assets/data/csdn.json',
  'assets/data/douban.json',
  'assets/data/douyin.json',
  'assets/data/hupu.json',
  'assets/data/huxiu.json',
  'assets/data/itzhijia.json',
  'assets/data/juejin.json',
  'assets/data/toutiao.json',
  'assets/data/weibo.json',
  'assets/data/xiaohongshu.json',
  'assets/data/zhidemai.json',
  'assets/data/zhihu.json',
  'assets/data/zhongguancun.json',
    // 2026-10-20 per-board snapshots (the 18 boards formerly "fetched live on the page" are now all in-site, generated by fetch-live-boards.mjs)
  'assets/data/trending.json',
  'assets/data/liked.json',
  'assets/data/downloaded.json',
  'assets/data/spaces.json',
  'assets/data/datasets.json',
  'assets/data/papers.json',
  'assets/data/newmodels.json',
  'assets/data/swebench.json',
  'assets/data/aider.json',
  'assets/data/repos.json',
  'assets/data/eval.json',
  'assets/data/openrouter.json',
  'assets/data/orCatalog.json',
  'assets/data/orTrends.json',
  'assets/data/orAuthors.json',
  'assets/data/orPerf.json',
  'assets/data/orApps.json',
    // 2026-12-21: stock board snapshots (generated by fetch-stock-boards.mjs, topic 'stock')
  'assets/data/stock-ths.json',
  'assets/data/stock-em.json',
  'assets/data/stock-baidu-cn.json',
    // 2026-12-23: finance board snapshots (7x24 finance flash + LHB + limit-up pool)
  'assets/data/finance-flash.json',
  'assets/data/stock-lhb.json',
  'assets/data/stock-zt.json',
    // 2026-12-23: extended finance boards (fund flows / global indices / commodities+FX / funds / news / rates)
  'assets/data/stock-industry-flow.json',
  'assets/data/stock-concept-flow.json',
  'assets/data/global-indices.json',
  'assets/data/commodities-fx.json',
  'assets/data/fund-etf.json',
  'assets/data/finance-news.json',
  'assets/data/rates.json',
];

/* ================================================================== */
/* Validation */
/* ================================================================== */

/** Find leftover placeholder markers. Returns a list of `[filename, marker]`. */
export function findPlaceholders(files) {
  const bad = [];
  for (const [rel, text] of Object.entries(files)) {
    for (const marker of findUnresolvedPlaceholders(text)) bad.push([rel, marker]);
  }
  return bad;
}

/**
 * Find relative resources referenced by pages that are **not in the publish set**.
 *
 * Skip these (they are not "files that must exist"):
 *   · absolute URLs, protocol-relative URLs, anchors, `mailto:` and similar protocol links;
 *   · `<base href>` — it points to a **directory**, not a resource;
 *   · template placeholders (`{{…}}`, resolved only at build time).
 *
 * References that point to a **directory** (`./`, `../`, `en/`) resolve to that directory's
 * `index.html` per static hosting directory semantics — i.e. "which file does clicking this link open".
 * This is why the language-switch link (`../` in `en/index.html`) gets validated: one wrong level is a 404.
 */
export function findMissingAssets(files) {
  const have = new Set(Object.keys(files));
  const missing = [];
  for (const [rel, text] of Object.entries(files)) {
    if (!rel.endsWith('.html')) continue;
    const dir = path.posix.dirname(rel);
        // <base href> points to a directory, so it is not part of the "does this resource exist" check
    const html = String(text).replace(/<base\b[^>]*>/gi, '');
    for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const raw = m[1].trim();
      if (!raw || /^(https?:)?\/\//.test(raw) || raw.startsWith('#') || /^[a-z]+:/i.test(raw)) continue;
      if (raw.includes('{{')) continue;
      const clean = raw.split(/[?#]/)[0];
      if (!clean) continue;
      const target = resolvePage(dir, clean);
      if (target === null) continue;  // Escapes the site root: handled by the server rule, ignored here
      if (have.has(target)) continue;
      missing.push(`${rel} → ${raw}`);
    }
  }
  return missing;
}

/**
 * Which file a relative reference under `dir` ultimately opens.
 * Directory references get `index.html`; escaping the site root (`../../x`) returns null.
 */
function resolvePage(dir, ref) {
  const joined = path.posix.normalize(path.posix.join(dir === '.' ? '' : dir, ref));
  if (joined.startsWith('..')) return null;
  const isDirRef = ref.endsWith('/') || joined === '.' || joined === '';
  const file = isDirRef ? path.posix.join(joined, 'index.html') : joined;
  const norm = path.posix.normalize(file).replace(/^\.\//, '');
  return norm === '.' ? 'index.html' : norm;
}

/** Things that must not appear in the publish set */
export function findForbidden(files) {
  return Object.keys(files).filter((f) => f.endsWith('.test.js') || path.basename(f).startsWith('.'));
}

/**
 * Find **client scripts** in published output whose import/export targets are not published files.
 *
 * ## Why this check must exist on its own (it was missed once and blanked the whole site)
 * `findMissingAssets` above only looks at HTML `href` / `src`. But ES module `import` is **another**
 * resolution chain: the browser gets an `assets/*.js` and keeps fetching its dependencies by
 * their specifiers — if that file is not in the publish set, it 404s.
 *
 * What it looked like in practice: `assets/trend.js` once had
 * `import { BOARD_IDS } from '../../../src/site/boards.js'`.
 * `src/site/` was never in the publish set, so the browser requested
 * `https://<domain>/src/site/boards.js` → 404 → **the whole module did not execute**,
 * and every board page was blank. Yet locally everything passed: the build, tests, and CI all
 * imported that file by **filesystem path**, where it exists.
 *
 * So this recomputes from the **published artifact** perspective: specifiers must resolve relative to this file
 * and land inside the publish set. Escaping the site root (`../../..`) always counts as an error — resolvable
 * locally, guaranteed 404 online.
 *
 * Only import/export statements at line start are recognized (this project's imports are single-line, at line start).
 * Examples inside comments won't be misjudged: JSDoc lines start with `*`.
 */
export function findMissingImports(files) {
  const have = new Set(Object.keys(files));
  const missing = [];
  for (const [rel, text] of Object.entries(files)) {
    if (!rel.endsWith('.js')) continue;
    const dir = path.posix.dirname(rel);
    for (const m of String(text).matchAll(/^[ \t]*(?:import|export)\s[^\n]*?['"]([^'"]+)['"]/gm)) {
      const raw = m[1];
      if (!raw.startsWith('.')) continue;  // Bare specifiers: shouldn't appear in a dependency-free site, but not this check's concern
      const target = path.posix.normalize(path.posix.join(dir === '.' ? '' : dir, raw));
      if (target.startsWith('..')) {
        missing.push(`${rel} → ${raw}（越出站点根，浏览器取不到）`);
      } else if (!have.has(target)) {
        missing.push(`${rel} → ${raw}`);
      }
    }
  }
  return missing;
}

/* ================================================================== */
/* Build */
/* ================================================================== */

/**
 * A safeguard before building: the output directory must be **a subdirectory that can be safely cleared**.
 *
 * Why bother: below there is `fs.rm(outDir, {recursive:true})` — passing the repo root (or an ancestor)
 * as outDir would **delete the source**, and you'd only notice after it finished. Scripts like this are
 * usually called by CI or with someone else's arguments, and a single wrong argument must not cause
 * irreversible damage.
 */
export function assertSafeOutDir(outDir, repoRoot) {
  const out = path.resolve(outDir);
  const root = path.resolve(repoRoot);
  if (out === root) throw new Error(`拒绝构建：产物目录不能是仓库根目录（${out}）`);
    // The filesystem root (`/`) is an ancestor of **every** path but does not start with `${root}/` —
  // check it separately, or `outDir='/'` would run straight into fs.rm and wipe the whole disk.
  // (The test is "its parent is itself"; true for both `/` and Windows `C:\`.)
  if (path.dirname(out) === out) throw new Error(`拒绝构建：产物目录不能是文件系统根（${out}）`);
  if (root.startsWith(out + path.sep)) throw new Error(`拒绝构建：产物目录不能是仓库的祖先目录（${out}）`);
  if (path.basename(out) === '.git') throw new Error('拒绝构建：产物目录不能是 .git');
  return out;
}

/**
 * Read the publish set → resolve placeholders → validate → write into outDir.
 *
 * Order is brand then gtm: neither references the other, but the GTM step validates the container ID shape,
 * so running it later lets more common problems such as "brand name not replaced" surface first.
 * @returns {Promise<{outDir:string, files:string[]}>}
 */
export async function buildSite({ srcDir = path.join(ROOT, 'web', 'public'), outDir = path.join(ROOT, 'dist'), repoRoot = ROOT } = {}) {
  const safeOut = assertSafeOutDir(outDir, repoRoot);
  const files = {};
    // ★ Data version (2026-10-21 JSON cache busting): scan the snapshot directory for the millisecond timestamp of
  //   the newest `fetchedAt` across all `assets/data/*.json`. Data unchanged = v unchanged
  //   (returning visitors keep the cache); any snapshot update = v changes (?v= is a new URL that busts the cache).
  //   When the directory is missing or no fetchedAt can be read, fall back to build time (prefer busting once too often).
  let dataV = 0;
  try {
    const dataDir = path.join(srcDir, 'assets', 'data');
    for (const name of await fs.readdir(dataDir)) {
      if (!name.endsWith('.json')) continue;
      try {
        const j = JSON.parse(await fs.readFile(path.join(dataDir, name), 'utf8'));
        const t = Date.parse((j && j.fetchedAt) || '');
        if (Number.isFinite(t) && t > dataV) dataV = t;
      } catch { /* One corrupt snapshot doesn't drag down the overall version */ }
    }
  } catch { /* Snapshot directory missing → fall back to build time */ }
  if (!dataV) dataV = Date.now();
  for (const rel of SITE_FILES) {
    const buf = await fs.readFile(path.join(srcDir, rel), 'utf8');
        // ★ Placeholders are replaced only in **HTML**. This used to run over every published file, so
    //   `{{SITE_NAV}}` appearing in a `site.css` comment **as documentation** was substituted with the whole navigation HTML —
    //   leaving a piece of seemingly broken CSS in the artifact. Naive string replacement doesn't know "this is only a comment",
    //   so it is restricted by file type, and the explanatory text no longer spells out placeholder literals.
    if (!rel.endsWith('.html')) {
      files[rel] = buf;
      continue;
    }
        // The flat site has only two pages, but still two levels — "Chinese page at the root, English page under `en/`" —
    // so the same navigation must be emitted with two sets of relative paths. See `src/site/nav.js`.
    const isEn = rel === 'en/index.html' || rel.startsWith('en/');
    const lang = isEn ? 'en' : 'zh';
    let out = injectNav(buf, lang, isEn ? '../' : '');
        // Home page body: the sticky index bar + six topic-section skeletons, all resolved at build time
    // (the sources of truth are `boards.js` panel/topic lists + `i18n.js` copy, one place each)
    out = injectTopics(injectIndex(out, lang), lang);
        // Theme bootstrap script (the synchronous inline script in head). ★ It must sit in this chain with brand/gtm
    // and be resolved: miss it and `{{THEME_BOOT}}` remains in the artifact — the placeholder gate below would fail,
    // rather than shipping a literal to visitors (this is the benefit of the whitelist + gate).
    out = injectThemeBoot(out);
        // ★ 2026-10-19 CSS cache busting: append a content version to the stylesheet reference. For a static site + CDN,
    //   `site.css` without a version parameter leaves returning visitors' browsers on cached old styles (mobile
    //   adaptation changes invisible). Uses site.css's mtime in seconds as ?v=, changing automatically each build.
    const cssStat = await fs.stat(path.join(ROOT, 'web', 'public', 'site.css'));
        // Relative references come in two forms: the home page's `site.css`, the English page's `../site.css` — both need the version
    const cssV = Math.floor(cssStat.mtimeMs / 1000);
    out = out.replace(
      /(href=)(["'])site\.css\2/g,
      `$1$2site.css?v=${cssV}$2`).replace(
      /(href=)(["'])\.\.\/site\.css\2/g,
      `$1$2../site.css?v=${cssV}$2`);
        // ★ 2026-10-21 JSON cache busting (owner's suggestion): data snapshot JSON is cached by browsers/CDN, so
    //   returning visitors may not see the update every 2 hours. The HTML emits
    //   `window.__TREND_DATA_V__` as **the millisecond timestamp of the newest fetchedAt across all snapshots**:
    //   data unchanged = v unchanged (cache kept); data changes = v changes (the new ?v= URL trend.js builds
    //   necessarily busts the cache). When no fetchedAt can be read, fall back to build time (prefer busting once too often).
    out = out.replace(/\{\{DATA_V\}\}/g, String(dataV));
    files[rel] = injectGtm(out);
  }

  const problems = [];
  for (const [rel, marker] of findPlaceholders(files)) {
    problems.push(`${rel} 残留占位符 ${marker}`);
  }
  for (const f of findForbidden(files)) problems.push(`${f} 不该被发布（测试文件 / 隐藏文件）`);
  for (const m of findMissingAssets(files)) problems.push(`引用的资源不在发布集合里：${m}`);
  for (const m of findMissingImports(files)) problems.push(`脚本 import 的文件不在发布集合里：${m}`);
  if (problems.length) {
    throw new Error(`构建校验未通过：\n  · ${problems.join('\n  · ')}`);
  }

  await fs.rm(safeOut, { recursive: true, force: true });
  for (const [rel, text] of Object.entries(files)) {
    const target = path.join(safeOut, rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, text);
  }
    // See the file header: don't let Jekyll touch the artifact
  await fs.writeFile(path.join(safeOut, '.nojekyll'), '');

  return { outDir: safeOut, files: Object.keys(files) };
}

/* CLI */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { outDir, files } = await buildSite();
    const rel = path.relative(ROOT, outDir) || outDir;
    console.log(`\n  构建完成 · ${BRAND} · ${files.length} 个文件 → ${rel}/`);
    for (const f of files) console.log(`    ${f}`);
    console.log('  （+ .nojekyll）\n');
  } catch (e) {
    console.error(`\n  ✗ ${e.message}\n`);
    process.exitCode = 1;
  }
}
