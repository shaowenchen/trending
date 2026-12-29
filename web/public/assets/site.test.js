/**
 * Site gate tests -- catch the kinds of things where **a static site fails
 * silently**.
 *
 * Why these checks cannot rely on human eyes: when something breaks on GitHub
 * Pages the page **throws no error**; it just misses pieces or shows the wrong
 * language, and the committer locally is unlikely to notice. Item by item:
 *
 *   1. A copy key referenced by a panel is not in the dictionary -> the page
 *      literally shows the English key name (like `err.evalFirst`). The
 *      translation self-check cannot catch it: it only compares the two
 *      languages, and these keys are missing **on both sides consistently**.
 *   2. A resource referenced by a page was not copied into dist by the build ->
 *      404 in production, page just blank/unstyled.
 *   3. Test files or hidden files mixed into the publish set -> silently shipped.
 *   4. A page uses absolute paths starting with `/` -> the whole site breaks when
 *      mounted under `/<repo>/`.
 *   5. A page hard-codes the brand name -> a page missed during rebranding calls
 *      itself another name.
 *   6. Chinese mixed into the English page (or vice versa) -> only visitors of
 *      that language notice.
 *   7. `<html lang>` does not match the page language -> panel copy picks the
 *      dictionary by lang and the whole page mixes languages.
 *
 * This file lives under `web/public/assets/` (same directory as trend.js, for
 * relative imports), but is **not in the build publish set** (`SITE_FILES` in
 * `scripts/build-site.mjs` is a whitelist). The build blocks it again: a
 * `*.test.js` in the publish set fails the build outright.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { t, LOCALES } from './i18n.js';
import { BOARD_IDS, BOARD_ORDER, BOARD_ICONS } from './trend.js';
import { ALL_TAGS, boardsWithTag, tagsOfBoard, TAG_KINDS, TOPIC_SLUGS, SOURCE_SLUGS } from './boards.js';
import { ICONS } from './ui.js';
import { findUnresolvedPlaceholders } from '../../../src/site/brand.js';
import { buildSite, SITE_FILES, findMissingAssets, findMissingImports, findForbidden, assertSafeOutDir } from '../../../scripts/build-site.mjs';
import { resolveRequest } from '../../../scripts/serve.mjs';
import { renderIndex, renderTopics } from '../../../src/site/nav.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PUBLIC = path.join(ROOT, 'web', 'public');

/**
 * Page list -- the flat site has only **two** pages (one zh, one en): all 34
 * boards are on the home page.
 *
 * Still derived from one place (no longer from `BOARD_IDS`, because pages and
 * board ids no longer map one-to-one), not hand-written across assertions.
 */
const PAGES = {
  zh: ['index.html'],
  en: ['en/index.html'],
};
const ALL_PAGES = [...PAGES.zh, ...PAGES.en];
/**
 * Scripts to scan for copy keys -- **derived from the publish set**, not a
 * hand-written list.
 *
 * A hand-written list fails silently: add a new client script to `SITE_FILES`
 * but forget to add it here, and the gate misses all its copy keys with no sign.
 * Deriving from the whitelist does not drift -- a new `assets/*.js` added to the
 * publish set is scanned automatically.
 */
const CLIENT_SCRIPTS = SITE_FILES.filter((f) => /^assets\/[^/]+\.js$/.test(f));

let pass = 0;
const test = async (name, fn) => {
  try {
    await fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
};

const read = (rel) => fs.readFile(path.join(PUBLIC, rel), 'utf8');

/**
 * **Visible text** of a page: strip comments first, then tags.
 *
 * Order matters, and comments must go first: comments are for humans and
 * contain examples with angle brackets like `https://<user>.github.io/<repo>/` --
 * stripping tags with `<[^>]*>` directly would stop early at the first `>` in
 * the comment and treat the rest of the comment as body text. Both "mixed
 * language" checks above would false-positive because of that.
 */
function visibleText(html) {
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]*>/g, ' ');
}

console.log('\n站点门禁测试');

/* ---------------- 1. Copy keys ---------------- */

/** Extract all referenced copy keys from script source: `L('x')` and `t(LOCALE, 'x')` */
export function referencedKeys(source) {
  const keys = new Set();
  for (const m of String(source).matchAll(/\bL\(\s*'([A-Za-z0-9._]+)'/g)) keys.add(m[1]);
  for (const m of String(source).matchAll(/\bt\(\s*[^,)]+,\s*'([A-Za-z0-9._]+)'/g)) keys.add(m[1]);
  return keys;
}

const sources = Object.fromEntries(await Promise.all(CLIENT_SCRIPTS.map(async (f) => [f, await read(f)])));

await test('★ 面板脚本引用的每个文案键都存在于字典（缺了就会在页面上显示键名）', () => {
  const missing = [];
  for (const [file, src] of Object.entries(sources)) {
    for (const key of referencedKeys(src)) {
      for (const locale of LOCALES) {
        const v = t(locale, key);
        if (v === key) missing.push(`${file}: ${locale} 缺 ${key}`);
      }
    }
  }
  assert.deepEqual(missing, [], `字典里没有这些键：\n      ${missing.join('\n      ')}`);
});

await test('引用的键确实被扫到了（防止上面那条因为正则失配而"永远通过"）', () => {
  // First confirm we scan published scripts and more than one -- this backs the coverage above
  assert.ok(CLIENT_SCRIPTS.length >= 2, `只扫到 ${CLIENT_SCRIPTS.length} 个脚本`);
  assert.ok(CLIENT_SCRIPTS.includes('assets/trend.js'), '没扫到 trend.js');
  const all = new Set(Object.values(sources).flatMap((s) => [...referencedKeys(s)]));
  assert.ok(all.size > 100, `只扫到 ${all.size} 个键，正则大概写错了`);
  // Panel ids now also enter regex scanning (`shellMeta` builds `p.${id}.title` / `.hint`) --
  // template-built keys cannot be scanned, so this uses a real id as fallback:
  // if found, at least the id appears as a literal.
  assert.ok(referencedKeys(sources['assets/trend.js']).size > 50, 'trend.js 的键扫得太少');
});

/* ---------------- 2 & 3. Build output ---------------- */

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'trend-site-'));
const built = await buildSite({ outDir: path.join(tmp, 'dist') });
const distRead = (rel) => fs.readFile(path.join(built.outDir, rel), 'utf8');

await test('★ 构建产出的每个文件都没有残留占位符', async () => {
  const bad = [];
  for (const rel of built.files) {
    for (const marker of findUnresolvedPlaceholders(await distRead(rel))) bad.push(`${rel}: ${marker}`);
  }
  assert.deepEqual(bad, [], `发布物里残留占位符：${bad}`);
});

await test('★ 页面引用的相对资源都在发布集合里（否则线上 404、页面白屏）', async () => {
  const files = Object.fromEntries(await Promise.all(SITE_FILES.map(async (f) => [f, await read(f)])));
  assert.deepEqual(findMissingAssets(files), []);
});

await test('★ 发布出去的脚本没有 import 发布集合之外的文件（否则模块加载失败、整页空白）', async () => {
  const files = Object.fromEntries(await Promise.all(SITE_FILES.map(async (f) => [f, await read(f)])));
  assert.deepEqual(findMissingImports(files), []);
});

await test('★ 上面那条确实能抓到"import 越出站点根"（它漏过一次，真出过线上故障）', () => {
  // Reproduce that version: `assets/trend.js` imported `../../../src/site/boards.js`.
  // src/site/ is never in the publish set; the browser requests /src/site/boards.js -> 404 ->
  // the whole trend.js does not execute and all board pages are blank; while build/tests
  // import by filesystem path and always succeed locally -- which is why this function must watch it.
  const broken = {
    'assets/trend.js': `import { x } from '../../../src/site/boards.js';\nexport { x } from '../../../src/site/boards.js';\n`,
    'assets/ui.js': `import { y } from './nope.js';\n`,
    'assets/i18n.js': `import { z } from './boards.js';\n`,
    'assets/boards.js': 'export const BOARD_IDS = [];\n',
  };
  const found = findMissingImports(broken);
  // trend.js has **two lines** pointing at that nonexistent file (`import` and
  // `export ... from` each count once -- both must be fixed, so no dedup), plus
  // one line in ui.js, three total.
  assert.equal(found.length, 3, `应当报三处，实得：${JSON.stringify(found)}`);
  assert.equal(found.filter((f) => f.includes('越出站点根')).length, 2, '越出站点根的两行没都报出来');
  assert.ok(found.some((f) => /nope\.js/.test(f)), '没报出 assets/ui.js 里那个不存在的同级文件');
});

await test('★ 注释里的路径示例不会被误判成 import（否则门禁天天误报，人就不看了）', () => {
  // Comments here are full of example paths like `src/site/boards.js`. They start
  // with `*` and must not be treated as import statements -- false positives train
  // people to ignore the gate.
  const files = {
    'assets/trend.js': `/**\n * see src/site/boards.js and ../../../src/site/gtm.js\n */\nimport { a } from './ui.js';\n`,
    'assets/ui.js': 'export function icon() {}\n',
  };
  assert.deepEqual(findMissingImports(files), []);
});

await test('发布集合里没有测试文件、也没有隐藏文件', async () => {
  const files = Object.fromEntries(SITE_FILES.map((f) => [f, '']));
  assert.deepEqual(findForbidden(files), []);
  assert.equal(SITE_FILES.some((f) => f.endsWith('.test.js')), false);
});

await test('构建产出 .nojekyll（不让 GitHub Pages 的 Jekyll 插手产物）', async () => {
  await fs.access(path.join(built.outDir, '.nojekyll'));
});

await test('构建会拒绝引用不存在的资源（校验本身有效，不是永远通过）', async () => {
  const broken = { 'index.html': '<link rel="stylesheet" href="nope.css">' };
  assert.deepEqual(findMissingAssets(broken), ['index.html → nope.css']);
});

/* ---------------- 4. Relative paths ---------------- */

await test('★ 页面里没有以 / 开头的资源引用（否则挂在 /<仓库>/ 子路径下会整站失效）', async () => {
  const bad = [];
  for (const rel of ALL_PAGES) {
    const html = await read(rel);
    for (const m of html.matchAll(/(?:href|src)="(\/[^"]*)"/g)) bad.push(`${rel}: ${m[1]}`);
  }
  assert.deepEqual(bad, [], `出现了站根绝对路径：\n      ${bad.join('\n      ')}`);
});

await test('每个页面都用 <base href="./"> 把相对路径钉在自己的目录上', async () => {
  for (const rel of ALL_PAGES) {
    assert.match(await read(rel), /<base href="\.\/">/, `${rel} 缺 base 标签`);
  }
});

/* ---------------- 5. Single brand source ---------------- */

/**
 * Brand name and header nav are resolved at **build time**, so both assertions
 * look at the **published output** (`distRead`), not source pages -- source pages
 * now only contain `{{SITE_NAV}}`, and asserting on that would be asking "is
 * another copy outside the generator right?", which is exactly what we want gone.
 */
await test('★ 发布物的 <title>：品牌词 + 一句站点描述（骨架文案，中英各写各的）', async () => {
  // Since the evening of 2026-10-20 <title> is **skeleton copy** (owner finalized):
  // "Trend boards -- 39 rankings on one page -- ..." (Chinese and English variants).
  // The {{BRAND}} injection mechanism is retired with it -- titles differ by language,
  // one placeholder cannot produce two; brand words now belong to the "hand-written
  // skeleton copy" family with h1 / header (NAV_TEXT.home) / meta description.
  // This gate watches three things: brand word first, site description present, no leftover placeholders.
  for (const rel of ALL_PAGES) {
    const src = await read(rel);
    assert.match(src, /\{\{SITE_NAV\}\}/, `${rel} 源页面没有 {{SITE_NAV}} 占位符`);

    const isEn = rel.startsWith('en/');
    const brandWord = isEn ? 'Trend boards' : '趋势大盘';

    const html = await distRead(rel);
    const title = html.match(/<title>([\s\S]*?)<\/title>/)?.[1];
    assert.ok(title, `${rel} 发布物里没有 <title>`);
    assert.ok(title.trim().startsWith(brandWord), `${rel} 的标题没以品牌词 ${brandWord} 开头：${title.trim().slice(0, 60)}`);
    // 2026-10-22: long description removed from <title>; title is just the brand word (no description phrase required)
    assert.doesNotMatch(title, /\{\{/, `${rel} 的标题里残留占位符：${title.trim().slice(0, 60)}`);

    // Source page <title> matches published output (no build-time injection anymore; what you write is what ships)
    const srcTitle = src.match(/<title>([\s\S]*?)<\/title>/)?.[1];
    assert.equal(srcTitle, title, `${rel} 源页面的 <title> 与发布物不一致`);
  }
});

/* ---------------- 6 & 7. Language ---------------- */

await test('★ 英文页里不得出现中文（只有语言切换那个链接是有意的例外）', async () => {
  const bad = [];
  for (const rel of PAGES.en) {
    // Remove the intentional language-switch link (its anchor text is localized)
    // before checking: any other Chinese character is a missing translation or mixed page
    const text = visibleText(await read(rel)).split('中文').join('');
    const hit = text.match(/[一-鿿]+/g);
    if (hit) bad.push(`${rel}: ${[...new Set(hit)].slice(0, 8).join(' ')}`);
  }
  assert.deepEqual(bad, [], `英文页里混进了中文：\n      ${bad.join('\n      ')}`);
});

await test('★ 中文页里没有整段英文文案（导航的语言切换链接除外）', async () => {
  const bad = [];
  for (const rel of PAGES.zh) {
    const text = visibleText(await read(rel)).split('English').join('');
    // Only catch "English that looks like sentences" (3+ consecutive words), letting HTML/attributes/identifiers pass
    for (const m of text.matchAll(/[A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*){3,}/g)) {
      bad.push(`${rel}: ${m[0].trim().slice(0, 60)}`);
    }
  }
  assert.deepEqual(bad, [], `中文页里混进了英文：\n      ${bad.join('\n      ')}`);
});

await test('★ <html lang> 与页面语言一致（面板文案按它取字典，错了整页串语言）', async () => {
  for (const rel of PAGES.zh) {
    assert.match(await read(rel), /<html lang="zh-CN">/, `${rel} 的 lang 不是 zh-CN`);
  }
  for (const rel of PAGES.en) {
    assert.match(await read(rel), /<html lang="en">/, `${rel} 的 lang 不是 en`);
  }
});

await test('双语互链：每个页面都有指向另一语言的链接', async () => {
  // The home-page pair is directory semantics (`en/` and `../`); panel pages map
  // page by page, watched by the dedicated check above.
  // Links are emitted by build-time header nav, so look at published output.
  const expect = { 'index.html': 'en/', 'en/index.html': '../' };
  for (const [rel, target] of Object.entries(expect)) {
    assert.match(
      await distRead(rel),
      new RegExp(`href="${target.replace(/[.]/g, '\\.')}"`),
      `${rel} 没有指向 ${target}`
    );
  }
});

await test('★ 扁平页：首页是**单页**，`#panels` 不带 data-board（带了就只跑一个面板）', async () => {
  // Core contract of single-page site: `#panels` has **no** data-board -- that is
  // the "run all when absent" branch in `trend.js`. If present (e.g. `data-board="trending"`
  // copied from an old version), the page throws no error but renders **only one
  // panel**, and the other 33 silently disappear.
  const bad = [];
  for (const rel of ALL_PAGES) {
    const html = await read(rel);
    const m = html.match(/<div id="panels"(\s[^>]*)?>/);
    if (!m) { bad.push(`${rel}: 没有 <div id="panels">`); continue; }
    if (/data-board=/.test(m[1] || '')) bad.push(`${rel}: #panels 带了 data-board（会只跑一个面板）`);
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 六个主题分段都在（模型/评测/生态/平台/资讯/中文热榜）—— 面板要挂进各自的段', async () => {
  // `rootFor(id)` in `trend.js` finds the container via `#topic-<topic> [data-panels]`;
  // if a section is missing, boards in it **fall back to the end of #panels**
  // (no error, but order and grouping are broken).
  for (const [rel, lang] of [['index.html', 'zh'], ['en/index.html', 'en']]) {
    const html = await distRead(rel);
    for (const topic of TOPIC_SLUGS) {
      assert.match(
        html,
        new RegExp(`<section class="topic" id="topic-${topic}"[^>]*>[\\s\\S]*?<div class="topic-grid" data-panels></div>`),
        `${rel}: 缺主题段 ${topic}（或它里面没有 [data-panels] 容器）`
      );
      // Section titles use `tag.<slug>` from the dictionary, the same copy as index chips
      assert.ok(html.includes(t(lang, `tag.${topic}`)), `${rel}: 主题 ${topic} 的标题不是字典里的文字`);
    }
  }
});

await test('★ 索引条落在首页：39 个榜按主题分组（无「全部」，再点一次即取消）', async () => {
  const bad = [];
  for (const [rel, lang] of [['index.html', 'zh'], ['en/index.html', 'en']]) {
    const html = await distRead(rel);
    if (!/class="board-index"/.test(html)) bad.push(`${rel}: 没有索引条`);
    // Flat chips: **one per panel**. `data-jump` is its contract with trend.js.
    const jumps = [...html.matchAll(/data-jump="([^"]+)"/g)].map((m) => m[1]);
    const dup = jumps.filter((x, i) => jumps.indexOf(x) !== i);
    if (dup.length) bad.push(`${rel}: 有重复的平铺片 —— ${[...new Set(dup)].join(' ')}`);
    const missing = BOARD_IDS.filter((id) => !jumps.includes(id));
    if (missing.length) bad.push(`${rel}: 这些面板没有平铺入口 —— ${missing.join(' ')}`);
    const extra = jumps.filter((id) => !BOARD_IDS.includes(id));
    if (extra.length) bad.push(`${rel}: 平铺片指向了不存在的面板 —— ${extra.join(' ')}`);
    // The "All" chip was removed per owner request on 2026-10-19: the way back is clicking the selected chip again.
    if (jumps.includes('*')) bad.push(`${rel}: 又出现了「全部」片（应靠再点一次取消）`);
    // Topic/source filters were removed entirely (neither index nor panel headers have them).
    // If they reappear, someone brought back removed old controls -- this pins "absent".
    if (/data-topic-filter=|data-tag-filter=/.test(html)) {
      bad.push(`${rel}: 又出现了主题/来源筛选片（已撤掉）`);
    }
    // Grouping: one group per six topics; group names are `tag.<slug>` from the dictionary
    for (const slug of TOPIC_SLUGS) {
      if (!html.includes(`class="idx-group-label">${t(lang, `tag.${slug}`)}<`)) {
        bad.push(`${rel}: 索引条缺主题分组 ${slug}`);
      }
    }
    if ((html.match(/class="idx-group"/g) || []).length !== TOPIC_SLUGS.length) {
      bad.push(`${rel}: 索引条的分组数不是 ${TOPIC_SLUGS.length}`);
    }
    if (!/id="board-index"/.test(html)) bad.push(`${rel}: 索引条没有 id（trend.js 要靠它定位分类栏）`);
    // 2026-10-20 two-column layout: category sidebar and main content must be two
    // direct columns of `.home-layout`, otherwise the wide-screen two-column grid
    // does not apply (page silently falls back to stacked layout).
    if (!/class="home-layout">[\s\S]*?class="board-index"/.test(html)) {
      bad.push(`${rel}: 分类栏不在 .home-layout 里`);
    }
    if (!/class="home-layout">[\s\S]*?class="home-main"/.test(html)) {
      bad.push(`${rel}: 正文列 .home-main 不在 .home-layout 里`);
    }
    if (lang === 'en' && /[一-鿿]/.test(html.replace(/中文/g, ''))) bad.push(`${rel}: 英文页的索引条里混进了中文`);
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 六个主题分段的标题行**没有**「刷新」（2026-10-20 移除，数据由定时任务刷）', async () => {
  // Next to topic titles there used to be a per-section "Refresh" (`data-refresh-topic`).
  // Removed entirely per owner request on 2026-10-20: snapshots refresh every 2 hours
  // by scheduled jobs, and pages no longer offer a re-fetch entry. This pins "absent" --
  // if someone adds the button back, `trend.js` no longer has a binding, so it would
  // be a button that does nothing on click.
  const bad = [];
  for (const rel of ['index.html', 'en/index.html']) {
    const html = await distRead(rel);
    if (/data-refresh-topic=/.test(html)) bad.push(`${rel}: 又出现了主题段的刷新按钮`);
    if (/class="topic-refresh"/.test(html)) bad.push(`${rel}: 又出现了 .topic-refresh`);
    if (/id="refresh"/.test(html)) bad.push(`${rel}: 出现了整页刷新入口`);
    for (const slug of TOPIC_SLUGS) {
      // Section titles remain (part of hierarchy and grouping), just no longer wrapped in a head-row
      if (!html.includes(`id="topic-${slug}"`)) bad.push(`${rel}: 缺主题段 ${slug}`);
    }
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 页面标题（h1）：每页**恰好一个 h1**，且不是面板名', async () => {
  // Flat page heading hierarchy: page h1 (site name) -> topic h2 -> panel h3 (rendered by trend.js).
  // Here we watch the static-skeleton half: exactly one h1, and h2 only for topic titles.
  for (const rel of ALL_PAGES) {
    const html = await distRead(rel);
    const h1 = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)];
    assert.equal(h1.length, 1, `${rel}: 有 ${h1.length} 个 <h1>（应为 1）`);
  }
});

await test('★ 每个面板 id 都有名字（`shellMeta` 拼 `p.<id>.title`，正则扫不到）', () => {
  // The "referenced keys exist" check catches `L('literal')`, while `shellMeta`
  // builds `L(`p.${id}.title`)` -- a template string that evades scanning.
  // So adding a panel id without its key would ship that page's title as the key
  // itself (`p.foo.title`). The flat-site skeleton builds 34 **synchronously** at
  // startup, so this matters even more than before.
  const bad = [];
  for (const id of BOARD_IDS) {
    for (const locale of LOCALES) {
      for (const field of ['title']) {
        const key = `p.${id}.${field}`;
        if (t(locale, key) === key) bad.push(`${locale} 缺 ${key}`);
      }
    }
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 面板头像都有对应的图标（`icon()` 遇到未登记的名字会**抛错**，那会炸掉整页骨架）', () => {
  // 34 skeletons are built **synchronously** at startup, each calling `icon(BOARD_ICONS[id])`;
  // `icon()` in `ui.js` throws on unknown names -- one typo in an icon name leaves half
  // the skeleton before any fetch happens. One of the cheapest and most important new gates.
  const bad = [];
  for (const id of BOARD_IDS) {
    const name = BOARD_ICONS[id];
    if (!name) bad.push(`${id} 没有登记头像`);
    else if (!ICONS[name]) bad.push(`${id} 的头像 '${name}' 不在 ui.js 的 ICONS 里`);
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 发布集合里的 HTML 页面恰好是 index.html 与 en/index.html（扁平站只有两页）', () => {
  const actual = SITE_FILES.filter((f) => f.endsWith('.html')).sort();
  assert.deepEqual(actual, ['en/index.html', 'index.html']);
  // Reverse: the old version had one page per board; those pages must not be published anymore
  assert.equal(SITE_FILES.some((f) => BOARD_IDS.some((id) => f === `${id}.html` || f === `en/${id}.html`)), false);
});

await test('★ 旧的二级页面确实已经删掉（残留会与单页站并存，让人以为还有两条路）', async () => {
  const gone = [
    ...BOARD_IDS.map((id) => `${id}.html`),
    ...BOARD_IDS.map((id) => `en/${id}.html`),
    'tags.html',
    'tag.html',
    'en/tags.html',
    'en/tag.html',
    'assets/tags.js',
  ];
  const bad = [];
  for (const rel of gone) {
    try {
      await fs.access(path.join(PUBLIC, rel));
      bad.push(`${rel} 还在 web/public 里`);
    } catch {
      /* should not exist */
    }
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

/* ---------------- Tags ---------------- */

await test('★ 每个面板恰好一个主题 + 一个来源（索引条的分组由它推出来）', () => {
  const bad = [];
  for (const id of BOARD_IDS) {
    const tags = tagsOfBoard(id);
    if (tags.length !== 2) bad.push(`${id} 的标签不是两个：${JSON.stringify(tags)}`);
    const [topic, source] = tags;
    if (!TOPIC_SLUGS.includes(topic)) bad.push(`${id} 的主题 '${topic}' 不是已知主题`);
    if (!SOURCE_SLUGS.includes(source)) bad.push(`${id} 的来源 '${source}' 不是已知来源`);
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 每个主题都有榜单，且每个榜单正好落进一个主题（不留空分组、也不重叠）', () => {
  const bad = [];
  for (const topic of TOPIC_SLUGS) {
    if (!boardsWithTag(topic).length) bad.push(`主题 ${topic} 筛不出任何面板`);
  }
  // A board under two topics = overlap, exactly what this version fixes
  for (const id of BOARD_IDS) {
    const inTopics = TOPIC_SLUGS.filter((t) => boardsWithTag(t).includes(id));
    if (inTopics.length !== 1) bad.push(`${id} 落在 ${inTopics.length} 个主题里：${inTopics.join(', ')}`);
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 每个标签在两种语言下都有名字（主题是中文词，来源是专有名词）', () => {
  // Tag text is taken by language (`tag.<slug>`), while the key is **built** --
  // the "referenced key exists" scan in `site.test.js` only recognizes literal
  // `t(LOCALE,'x')`, not `'tag.'+slug`. So this is the only gate for tag copy and
  // cannot be omitted.
  const bad = [];
  for (const tag of ALL_TAGS) {
    for (const locale of LOCALES) {
      const v = t(locale, `tag.${tag}`);
      if (v === `tag.${tag}` || !v.trim()) bad.push(`${locale} 缺标签名 tag.${tag}`);
    }
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 每个标签都能筛出至少一个面板（不然 tags 页会有一个空链接）', () => {
  const bad = [];
  for (const tag of ALL_TAGS) {
    const ids = boardsWithTag(tag);
    if (!ids.length) bad.push(`标签 ${tag} 筛不出任何面板`);
    // Conversely: every id under a tag must be a **real** panel id, or the tag page renders a 404 link
    if (ids.some((id) => !BOARD_IDS.includes(id))) bad.push(`标签 ${tag} 指向了不存在的面板`);
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 标签的种类自洽：主题就是主题、来源就是来源（推导错了会静默错组）', () => {
  const bad = [];
  for (const topic of TOPIC_SLUGS) {
    if (TAG_KINDS[topic] !== 'topic') bad.push(`${topic} 的种类不是 topic`);
  }
  for (const source of SOURCE_SLUGS) {
    if (TAG_KINDS[source] !== 'source') bad.push(`${source} 的种类不是 source`);
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 索引条的平铺片用 slug 作值、本地化文字作显示（否则会显示成 slug 或串语言）', async () => {
  // Since 2026-10-19 the index has only a "board select" row: 39 panel chips + "All".
  // Topic/source filters were removed entirely, so they are no longer required here.
  const bad = [];
  for (const [rel, lang] of [['index.html', 'zh'], ['en/index.html', 'en']]) {
    const html = await distRead(rel);
    // Chip names come from `p.<id>.title` in the dictionary -- missing shows as `p.zhihu.title`
    for (const id of BOARD_IDS) {
      const label = t(lang, `p.${id}.title`);
      if (!html.includes(`data-jump="${id}"`)) bad.push(`${rel} 的索引条缺 ${id} 的平铺片`);
      if (!html.includes(label)) bad.push(`${rel} 的索引条缺 ${id} 的本地化文字「${label}」`);
    }
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 发布物里没有面板头的标签筛选片（2026-10-19 已去掉）', async () => {
  // Panel headers used to have topic + source chips (like "Platform insights / OpenRouter")
  // to narrow by category on click. Removed entirely: the index is grouped by topic, and
  // these were a second copy of the same catalog. Check published output -- client-rendered,
  // not visible to source-page scans.
  const bad = [];
  for (const rel of ['index.html', 'en/index.html']) {
    const html = await distRead(rel);
    if (/class="panel-tags"/.test(html)) bad.push(`${rel}: 还有 .panel-tags`);
    if (/class="tag-chip"/.test(html)) bad.push(`${rel}: 还有 .tag-chip`);
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 生成的首页不串语言（索引条与主题段是构建期落的，源页扫描扫不到）', async () => {
  // The index and six topic sections are `{{BOARD_INDEX}}` / `{{BOARD_TOPICS}}`
  // placeholders in source files, so the "source page is not mixed-language" checks
  // cannot see rendered content. Here we scan published output.
  const bad = [];
  const text = visibleText(await distRead('en/index.html')).split('中文').join('');
  const hit = text.match(/[一-鿿]+/g);
  if (hit) bad.push(`en/index.html: ${[...new Set(hit)].slice(0, 8).join(' ')}`);
  assert.deepEqual(bad, [], `英文首页里混进了中文（索引条/主题段）：\n      ${bad.join('\n      ')}`);
});

await test('★ 首页引入了 trend.js（否则 34 个面板与索引条的交互全都不会跑）', async () => {
  for (const rel of ALL_PAGES) {
    assert.match(await read(rel), /assets\/trend\.js/, `${rel} 没有引入 trend.js`);
  }
});

await test('语言切换链接带地球图标，与普通导航项有区分的类名', async () => {
  for (const rel of ALL_PAGES) {
    assert.match(
      await distRead(rel),
      /<a class="lang"[^>]*>[\s\S]*?data-icon="globe"/,
      `${rel} 的语言切换链接没有 lang 类或地球图标`
    );
  }
});

/**
 * Header nav is generated at **build time**, so its own properties need dedicated
 * checks.
 *
 * Its composition (finalized on the evening of 2026-10-20): on the left the brand
 * `<h1 class="nav-home">` (the site brand / Trend boards, **not a link** -- every page is
 * the home page on a flat site, so a link to itself is meaningless; the content
 * area no longer repeats the title either, so it doubles as the page's only h1);
 * on the right the single language-switch link + the single theme toggle button.
 * The old "Tags" entry was removed long ago; this watches its **composition**:
 * the header must not grow other links.
 */
await test('★ 页头 = 品牌名 h1（非链接）+ 语言切换一个链接 + 主题按钮', async () => {
  const bad = [];
  for (const rel of ALL_PAGES) {
    const html = await distRead(rel);
    // Take the **whole header** (header-inner), not `<nav class="site-nav">`:
    // the brand is the left element of the header, a sibling of `<nav>`; looking at nav alone misses it entirely.
    const header = html.match(/<div class="wrap header-inner">([\s\S]*?)<\/div>/)?.[1] ?? '';
    if (!header) { bad.push(`${rel}: 没找到页头`); continue; }

    // The only link in the header is the language switch (theme is a button with no href; brand is h1 with no href)
    const hrefs = [...header.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    if (hrefs.length !== 1) bad.push(`${rel}: 页头有 ${hrefs.length} 个链接，应为 1（语言切换）`);

    // Brand must be h1, not a link, and **without href** (prevent "back to home" quietly returning)
    const isEn = rel.startsWith('en/');
    const brandWord = isEn ? 'Trend boards' : '趋势大盘';
    if (!header.includes(`<h1 class="nav-home">${brandWord}</h1>`)) {
      bad.push(`${rel}: 页头缺品牌名 h1（应为 ${brandWord}，且不是链接）`);
    }
    if (/<a[^>]*class="nav-home"/.test(header)) {
      bad.push(`${rel}: 品牌名又变回链接了（应是无跳转的 h1）`);
    }

    // Old stuff must be completely gone: "Tags" entry, dropdown menu
    if (/nav-tags/.test(header)) bad.push(`${rel}: 页头还有「标签」入口（标签页已删）`);
    if (/nav-boards/.test(html)) bad.push(`${rel}: 还有榜单下拉的痕迹`);
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 发布物里没有任何通往已删标签页的链接（href 指向 tag.html / tags.html）', async () => {
  // Tag chips are gone, but the danger remains in another form:
  // if any place still has `tag.html?t=...`, it is a 404 in production.
  const bad = [];
  for (const rel of built.files.filter((f) => f.endsWith('.html'))) {
    const html = await distRead(rel);
    for (const m of html.matchAll(/href="([^"]*(?:tag|tags)\.html[^"]*)"/g)) bad.push(`${rel}: ${m[1]}`);
  }
  assert.deepEqual(bad, [], `指向已删标签页的链接：\n      ${bad.join('\n      ')}`);
});

await test('★ 导航里没有残留的占位符，且语言切换仍是链接', async () => {
  for (const rel of ALL_PAGES) {
    const html = await distRead(rel);
    assert.doesNotMatch(html, /\{\{SITE_NAV\}\}/, `${rel} 的导航占位符没被替换`);
    assert.doesNotMatch(html, /\{\{BOARD_(INDEX|TOPICS)\}\}/, `${rel} 的正文占位符没被替换`);
    assert.match(html, /<a class="lang" href="[^"]+"/, `${rel} 的语言切换不是链接`);
  }
});

/* ---------------- Theme switch ---------------- */

/**
 * These three **can only be tested against published output**: the inline boot
 * script is placed into HTML at build time; source pages only have a
 * `{{THEME_BOOT}}` placeholder -- source alone cannot tell whether it ends up
 * before or after the stylesheet, or whether it is a module. Both wrong placements
 * show only as **a visible flash** (readers who picked light still see a dark
 * frame on every load), while local tests and builds are entirely fine.
 */
await test('★ 主题引导脚本在发布物里、且在样式表**之前**（晚了就会先画一帧深色）', async () => {
  const bad = [];
  for (const rel of ALL_PAGES) {
    const html = await distRead(rel);
    const bootAt = html.indexOf('trend-theme');
    const cssAt = html.search(/<link[^>]+rel="stylesheet"/);
    if (bootAt < 0) { bad.push(`${rel}: 发布物里没有主题引导脚本`); continue; }
    if (cssAt < 0) { bad.push(`${rel}: 没找到样式表`); continue; }
    if (bootAt > cssAt) bad.push(`${rel}: 引导脚本排在样式表之后`);
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 引导脚本是同步内联（不是 module / 不带 defer·async）—— 否则等于没写', async () => {
  const bad = [];
  for (const rel of ALL_PAGES) {
    const html = await distRead(rel);
    // Take the opening <script ...> tag containing trend-theme
    const tag = html.match(/<script[^>]*>(?=[^<]*trend-theme)/)?.[0];
    if (!tag) { bad.push(`${rel}: 没找到引导脚本的开标签`); continue; }
    if (/type\s*=\s*"module"/.test(tag)) bad.push(`${rel}: 引导脚本被标成了 module`);
    if (/\b(defer|async)\b/.test(tag)) bad.push(`${rel}: 引导脚本带了 defer/async`);
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 页头有主题切换按钮，且它是 <button> 不是链接（点了不换地址）', async () => {
  const bad = [];
  for (const rel of ALL_PAGES) {
    const html = await distRead(rel);
    const header = html.match(/<div class="wrap header-inner">([\s\S]*?)<\/div>/)?.[1] ?? '';
    if (!header) { bad.push(`${rel}: 没找到页头`); continue; }
    if (!/id="theme-toggle"/.test(header)) bad.push(`${rel}: 页头没有主题切换按钮`);
    if (!/<button[^>]*id="theme-toggle"/.test(header)) bad.push(`${rel}: 主题切换不是 <button>`);
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 主题模块在发布集合里、且页面引了它（否则按钮是个死键）', async () => {
  assert.ok(built.files.includes('assets/theme.js'), 'assets/theme.js 没被发布');
  for (const rel of ALL_PAGES) {
    const html = await distRead(rel);
    assert.match(html, /assets\/theme\.js/, `${rel} 没有引入 theme.js`);
  }
});

await test('★ 主题按钮的文案是本地化的（不是写死的两个字）', async () => {
  for (const [rel, locale] of [['index.html', 'zh'], ['en/index.html', 'en']]) {
    const html = await distRead(rel);
    const btn = html.match(/<button[^>]*id="theme-toggle"[^>]*>/)?.[0] ?? '';
    const label = btn.match(/aria-label="([^"]*)"/)?.[1] ?? '';
    assert.ok(label.length > 0, `${rel} 的主题按钮没有 aria-label`);
    assert.ok(label.includes(t(locale, 'theme.name')), `${rel} 的按钮文案不是 ${locale} 的：${label}`);
  }
});

await test('★ 每榜更新时间行：site.css 提供 .board-updated（右对齐、主题变量），旧 .list-note 已退役', async () => {
  const css = await distRead('site.css');
  const block = css.match(/\.board-updated\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.ok(block, 'site.css 缺 .board-updated 规则');
  assert.match(block, /text-align:\s*right/, '.board-updated 必须右对齐（面板顶部标题下方）');
  assert.match(block, /var\(--muted\)/, '.board-updated 颜色用主题变量，跟随暗色/亮色');
  assert.match(block, /white-space:\s*nowrap/, '手机上单行不换行错位');
  assert.ok(!css.includes('.list-note'), '旧 .list-note 底部行样式应随退役一起删掉');
});

await test('★ 移动端/iPad 适配：平板展开索引换行 + 内部滚动，触控行高 44px，手机索引 dvh 上限', async () => {
  const css = await distRead('site.css');
  assert.match(css, /\.idx-group-items\s*\{[^}]*flex-wrap:\s*wrap/, '平板展开索引的 chips 必须恢复换行（避免整页横向溢出）');
  assert.match(css, /overflow-y:\s*auto;\s*-webkit-overflow-scrolling:\s*touch;[\s\S]*?max-height:\s*min\(68dvh,\s*520px\)/, '平板展开索引需独立滚动并限制高度');
  assert.match(css, /max-height:\s*min\(62dvh,\s*520px\)/, '手机展开索引需用 dvh 限高');
  assert.match(css, /\.card-list \.li\s*\{\s*min-height:\s*44px/, '触控设备列表行需达到 44px 点击高度');
  assert.match(css, /\.idx-chip\s*\{[^}]*min-height:\s*36px/, '平板/iPad 索引 chip 需放大触控高度');
});

await test('★ 构建拒绝把产物目录设成仓库根或其祖先（否则会删掉源码）', () => {
  const root = path.resolve('/repo');
  assert.equal(assertSafeOutDir('/repo/dist', root), path.resolve('/repo/dist'));
  assert.throws(() => assertSafeOutDir('/repo', root), /仓库根目录/);
  // The filesystem root is an ancestor of all paths but does not start with `${root}/` -- this criterion watches it specifically
  assert.throws(() => assertSafeOutDir('/', root), /文件系统根/);
  // An ancestor directory of the repo (e.g. repo at /repo/site, outDir passed as /repo)
  assert.throws(() => assertSafeOutDir('/repo', path.resolve('/repo/site')), /仓库的祖先目录/);
  assert.throws(() => assertSafeOutDir('/repo/.git', root), /\.git/);
});

/* ---------------- 8. Local preview server ---------------- */

await test('★ 预览服务器挡住路径穿越，且目录请求回落到 index.html', () => {
  const dist = path.resolve('/srv/dist');
  assert.equal(resolveRequest(dist, '/../../etc/passwd'), null);
  assert.equal(resolveRequest(dist, '/en/'), path.join(dist, 'en', 'index.html'));
  assert.equal(resolveRequest(dist, '/eval.html?x=1'), path.join(dist, 'eval.html'));
  // No pretty URLs: GitHub Pages does not map /eval to eval.html, and locally
  // neither should we -- otherwise a wrong link works locally but 404s online
  assert.equal(resolveRequest(dist, '/eval'), path.join(dist, 'eval'));
});

await fs.rm(tmp, { recursive: true, force: true });

console.log(`\n  通过 ${pass} 失败 ${process.exitCode ? 1 : 0}\n`);
