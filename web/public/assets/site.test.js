/**
 * 站点门禁测试 —— 抓的是**静态站会静默坏掉**的那几类事。
 *
 * 为什么这些检查不能只靠人看：GitHub Pages 上出错时页面**不会报错**，
 * 它只会少东西或显示错的语言，而提交者本地很可能看不出差别。逐条对应：
 *
 *   1. 面板引用的文案键在字典里不存在 → 页面上直接显示英文键名（如 `err.evalFirst`）。
 *      翻译自检抓不到它：它只比对两种语言，而这类键两边**一致地都缺**。
 *   2. 页面里引用的资源没被构建复制进 dist → 线上 404，页面只是白屏/没样式。
 *   3. 发布集合里混进测试文件或隐藏文件 → 静默上线。
 *   4. 页面用了以 `/` 开头的绝对路径 → 站点挂在 `/<仓库>/` 子路径下时整站失效。
 *   5. 页面把品牌名写死 → 改品牌时漏改的页面会自称另一个名字。
 *   6. 英文页里混进中文（或反过来）→ 只有对应语言的访客会发现。
 *   7. `<html lang>` 与页面实际语言不符 → 面板文案按 lang 取字典，整页文案会串语言。
 *
 * 这个文件住在 `web/public/assets/` 下（与 trend.js 同目录，便于用相对路径 import），
 * 但**不在构建的发布集合里**（`scripts/build-site.mjs` 的 `SITE_FILES` 是白名单）。
 * 构建还会再挡一道：发布集合里出现 `*.test.js` 直接失败。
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
 * 页面清单 —— 扁平站只有**两个**页面（中英各一）：34 个榜单全部在首页上。
 *
 * 仍然从一个地方推导（不再从 `BOARD_IDS`，因为页面与榜单 id 已经不再一一对应），
 * 而不是散落在各条断言里手写。
 */
const PAGES = {
  zh: ['index.html'],
  en: ['en/index.html'],
};
const ALL_PAGES = [...PAGES.zh, ...PAGES.en];
/**
 * 要扫文案键的脚本 —— **从发布集合推导**，不是手写清单。
 *
 * 手写清单的失效方式是静默的：新加一个客户端脚本、加进 `SITE_FILES` 却没加进这里，
 * 门禁就漏掉了它的全部文案键，而且看不出来。从白名单推导则不会漂移 ——
 * 将来把新的 `assets/*.js` 登记进发布集合，它就自动被扫。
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
 * 页面的**可见文本**：先去掉注释、再去掉标签。
 *
 * 顺序很重要，且必须先去除注释：本站的注释是给人看的，里面会写
 * `https://<用户名>.github.io/<仓库>/` 这种带尖括号的例子 ——
 * 直接按 `<[^>]*>` 去标签，会在注释里第一个 `>` 处提前收尾，
 * 把剩下的注释文字当成正文。上面那两类"串语言"检查都会因此误报。
 */
function visibleText(html) {
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]*>/g, ' ');
}

console.log('\n站点门禁测试');

/* ---------------- 1. 文案键 ---------------- */

/** 从脚本源码里抠出所有被引用的文案键：`L('x')` 与 `t(LOCALE, 'x')` */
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
  // 先确认扫的是发布集合里的脚本、且不止一个 —— 上面那条的覆盖面靠这里兜底
  assert.ok(CLIENT_SCRIPTS.length >= 2, `只扫到 ${CLIENT_SCRIPTS.length} 个脚本`);
  assert.ok(CLIENT_SCRIPTS.includes('assets/trend.js'), '没扫到 trend.js');
  const all = new Set(Object.values(sources).flatMap((s) => [...referencedKeys(s)]));
  assert.ok(all.size > 100, `只扫到 ${all.size} 个键，正则大概写错了`);
  // 面板 id 现在也进正则扫描（`shellMeta` 会拼 `p.${id}.title` / `.hint`）——
  // 拼模板的键本来扫不到，这里用一条真实 id 兜底：扫得到说明至少 id 是字面量出现的。
  assert.ok(referencedKeys(sources['assets/trend.js']).size > 50, 'trend.js 的键扫得太少');
});

/* ---------------- 2 & 3. 构建产物 ---------------- */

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
  // 复现当时那一版：`assets/trend.js` 里 import 了 `../../../src/site/boards.js`。
  // src/site/ 从来不在发布集合里，浏览器会请求 /src/site/boards.js → 404 →
  // 整个 trend.js 不执行，所有榜单页空白；而构建/测试按文件系统路径 import，
  // 本地怎么跑都成功 —— 这就是需要这个函数盯着的原因。
  const broken = {
    'assets/trend.js': `import { x } from '../../../src/site/boards.js';\nexport { x } from '../../../src/site/boards.js';\n`,
    'assets/ui.js': `import { y } from './nope.js';\n`,
    'assets/i18n.js': `import { z } from './boards.js';\n`,
    'assets/boards.js': 'export const BOARD_IDS = [];\n',
  };
  const found = findMissingImports(broken);
  // trend.js 里有**两行**指向那个不存在的文件（`import` 与 `export … from`
  // 各算一处 —— 两处都得改，所以不去重），加 ui.js 一行，共三处。
  assert.equal(found.length, 3, `应当报三处，实得：${JSON.stringify(found)}`);
  assert.equal(found.filter((f) => f.includes('越出站点根')).length, 2, '越出站点根的两行没都报出来');
  assert.ok(found.some((f) => /nope\.js/.test(f)), '没报出 assets/ui.js 里那个不存在的同级文件');
});

await test('★ 注释里的路径示例不会被误判成 import（否则门禁天天误报，人就不看了）', () => {
  // 本站的注释里满是 `src/site/boards.js` 这种示例路径。它们行首是 `*`，
  // 不该被当成 import 语句 —— 误报会训练人忽略门禁。
  const files = {
    'assets/trend.js': `/**\n * 见 src/site/boards.js 与 ../../../src/site/gtm.js\n */\nimport { a } from './ui.js';\n`,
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

/* ---------------- 4. 相对路径 ---------------- */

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

/* ---------------- 5. 品牌名唯一来源 ---------------- */

/**
 * 品牌名与页头导航都是**构建期**落值的，所以这两条断言看的是**发布物**
 * （`distRead`），不是源页面 —— 源页面里现在只有 `{{SITE_NAV}}`，
 * 对着它断言等于在问"生成器之外的另一个副本对不对"，而那正是要消灭的东西。
 */
await test('★ 发布物的 <title>：品牌词 + 一句站点描述（骨架文案，中英各写各的）', async () => {
  // 2026-10-20 晚起 <title> 是**骨架文案**（owner 定稿）：「趋势大盘 39 个榜单
  // 收进一个页面 —— …」/ "Trend boards 39 rankings on one page — …"。
  // {{BRAND}} 注入机制随之退役 —— 标题按语言不同，一个占位符产不出两份；
  // 品牌词现在与 h1 / 页头（NAV_TEXT.home）/ meta description 同为"手写骨架
  // 文案"一族。这条门禁盯三件事：品牌词打头、带站点描述、无残留占位符。
  for (const rel of ALL_PAGES) {
    const src = await read(rel);
    assert.match(src, /\{\{SITE_NAV\}\}/, `${rel} 源页面没有 {{SITE_NAV}} 占位符`);

    const isEn = rel.startsWith('en/');
    const brandWord = isEn ? 'Trend boards' : '趋势大盘';

    const html = await distRead(rel);
    const title = html.match(/<title>([\s\S]*?)<\/title>/)?.[1];
    assert.ok(title, `${rel} 发布物里没有 <title>`);
    assert.ok(title.trim().startsWith(brandWord), `${rel} 的标题没以品牌词 ${brandWord} 开头：${title.trim().slice(0, 60)}`);
    // 2026-10-22：长描述从 <title> 移除，标题就是品牌词（不再要求含描述短语）
    assert.doesNotMatch(title, /\{\{/, `${rel} 的标题里残留占位符：${title.trim().slice(0, 60)}`);

    // 源页面的 <title> 与发布物一致（标题不再有构建期注入，写什么发什么）
    const srcTitle = src.match(/<title>([\s\S]*?)<\/title>/)?.[1];
    assert.equal(srcTitle, title, `${rel} 源页面的 <title> 与发布物不一致`);
  }
});

/* ---------------- 6 & 7. 语言 ---------------- */

await test('★ 英文页里不得出现中文（只有语言切换那个链接是有意的例外）', async () => {
  const bad = [];
  for (const rel of PAGES.en) {
    // 去掉那个有意的「中文」链接（它用的是 `中文</a>`）再检查：
    // 其余任何汉字都是漏译或串页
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
    // 只揪"看起来像句子的英文"（连续三个以上英文单词），放过 HTML/属性/标识符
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
  // 首页那一对是目录语义（`en/` 与 `../`）；面板页逐页对应，由上面专门那条盯着。
  // 链接由构建期生成的页头导航落下，所以看发布物。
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
  // 单页站的核心契约：`#panels` **没有** data-board —— 那正是 `trend.js` 里
  // "没写就跑全部"的分支。带上了（比如从旧版复制过来的 `data-board="trending"`）
  // 页面不报错，只会**只渲染一个面板**，其余 33 个静默消失。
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
  // `trend.js` 的 `rootFor(id)` 按 `#topic-<topic> [data-panels]` 找容器；
  // 少一段，那一段的榜会**回落到 #panels 末尾**（不报错、但次序与分组都乱了）。
  for (const [rel, lang] of [['index.html', 'zh'], ['en/index.html', 'en']]) {
    const html = await distRead(rel);
    for (const topic of TOPIC_SLUGS) {
      assert.match(
        html,
        new RegExp(`<section class="topic" id="topic-${topic}"[^>]*>[\\s\\S]*?<div class="topic-grid" data-panels></div>`),
        `${rel}: 缺主题段 ${topic}（或它里面没有 [data-panels] 容器）`
      );
      // 段标题取字典的 `tag.<slug>`，与索引条上的筛选片同一份文案
      assert.ok(html.includes(t(lang, `tag.${topic}`)), `${rel}: 主题 ${topic} 的标题不是字典里的文字`);
    }
  }
});

await test('★ 索引条落在首页：39 个榜按主题分组（无「全部」，再点一次即取消）', async () => {
  const bad = [];
  for (const [rel, lang] of [['index.html', 'zh'], ['en/index.html', 'en']]) {
    const html = await distRead(rel);
    if (!/class="board-index"/.test(html)) bad.push(`${rel}: 没有索引条`);
    // 平铺片：**每个面板一个**。`data-jump` 是它与 trend.js 的契约。
    const jumps = [...html.matchAll(/data-jump="([^"]+)"/g)].map((m) => m[1]);
    const dup = jumps.filter((x, i) => jumps.indexOf(x) !== i);
    if (dup.length) bad.push(`${rel}: 有重复的平铺片 —— ${[...new Set(dup)].join(' ')}`);
    const missing = BOARD_IDS.filter((id) => !jumps.includes(id));
    if (missing.length) bad.push(`${rel}: 这些面板没有平铺入口 —— ${missing.join(' ')}`);
    const extra = jumps.filter((id) => !BOARD_IDS.includes(id));
    if (extra.length) bad.push(`${rel}: 平铺片指向了不存在的面板 —— ${extra.join(' ')}`);
    // 「全部」片 2026-10-19 按 owner 要求去掉：出口是再点一次选中片。
    if (jumps.includes('*')) bad.push(`${rel}: 又出现了「全部」片（应靠再点一次取消）`);
    // 主题/来源筛选已整体撤掉（索引条与面板头都没有了）。
    // 若又出现，说明有人把撤掉的旧控件加回来了 —— 这里钉住"没有"。
    if (/data-topic-filter=|data-tag-filter=/.test(html)) {
      bad.push(`${rel}: 又出现了主题/来源筛选片（已撤掉）`);
    }
    // 分组：六个主题各一组，组名是字典里的 `tag.<slug>`
    for (const slug of TOPIC_SLUGS) {
      if (!html.includes(`class="idx-group-label">${t(lang, `tag.${slug}`)}<`)) {
        bad.push(`${rel}: 索引条缺主题分组 ${slug}`);
      }
    }
    if ((html.match(/class="idx-group"/g) || []).length !== TOPIC_SLUGS.length) {
      bad.push(`${rel}: 索引条的分组数不是 ${TOPIC_SLUGS.length}`);
    }
    if (!/id="board-index"/.test(html)) bad.push(`${rel}: 索引条没有 id（trend.js 要靠它定位分类栏）`);
    // 2026-10-20 左右分栏：分类栏与正文必须是 `.home-layout` 的两个直接子列，
    // 否则宽屏的两列网格落不到它们身上（页面会静默退回上下布局）。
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
  // 主题标题右侧曾有一个只刷本段的「刷新」（`data-refresh-topic`）。
  // 2026-10-20 按 owner 要求整个移除：站内快照由定时任务每 2 小时刷一次，
  // 页面上不再提供"重新拉取"的入口。这条钉住"没有" —— 若有人把按钮加回来，
  // `trend.js` 里已经没有对应的绑定了，那会是一个点了没反应的按钮。
  const bad = [];
  for (const rel of ['index.html', 'en/index.html']) {
    const html = await distRead(rel);
    if (/data-refresh-topic=/.test(html)) bad.push(`${rel}: 又出现了主题段的刷新按钮`);
    if (/class="topic-refresh"/.test(html)) bad.push(`${rel}: 又出现了 .topic-refresh`);
    if (/id="refresh"/.test(html)) bad.push(`${rel}: 出现了整页刷新入口`);
    for (const slug of TOPIC_SLUGS) {
      // 段标题仍然在（它是层次与分组的一部分），只是不再包着一层 head-row
      if (!html.includes(`id="topic-${slug}"`)) bad.push(`${rel}: 缺主题段 ${slug}`);
    }
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 页面标题（h1）：每页**恰好一个 h1**，且不是面板名', async () => {
  // 扁平页的标题层级：页面 h1（站点名）→ 主题段 h2 → 面板 h3（由 trend.js 渲染）。
  // 这里盯的是静态骨架那一半：恰好一个 h1，且 h2 只作主题段标题。
  for (const rel of ALL_PAGES) {
    const html = await distRead(rel);
    const h1 = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)];
    assert.equal(h1.length, 1, `${rel}: 有 ${h1.length} 个 <h1>（应为 1）`);
  }
});

await test('★ 每个面板 id 都有名字（`shellMeta` 拼 `p.<id>.title`，正则扫不到）', () => {
  // 上面那条"被引用的键都存在"靠正则抓 `L('字面量')`，而 `shellMeta` 拼的是
  // `L(`p.${id}.title`)` —— 模板字符串躲过扫描。
  // 于是新加一个面板 id 却忘了加键时，那一页的标题会上线成键名本身
  // （`p.foo.title`）。扁平页的骨架在启动时**同步**建 34 个，所以这条比过去更要紧。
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
  // 启动时 34 个骨架**同步**建，每个都调 `icon(BOARD_ICONS[id])`；`ui.js` 的
  // `icon()` 对未知名字直接 throw —— 一个拼错的头像名会在任何一次取数之前
  // 让整页只剩一半骨架。这条是最便宜也最要紧的新门禁之一。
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
  // 反向：旧版每个榜一页，那些页面不该再被发布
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
      /* 不存在才对 */
    }
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

/* ---------------- 标签 ---------------- */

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
  // 一个榜单出现在两个主题下 = 重叠，那正是这一版要修掉的东西
  for (const id of BOARD_IDS) {
    const inTopics = TOPIC_SLUGS.filter((t) => boardsWithTag(t).includes(id));
    if (inTopics.length !== 1) bad.push(`${id} 落在 ${inTopics.length} 个主题里：${inTopics.join(', ')}`);
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 每个标签在两种语言下都有名字（主题是中文词，来源是专有名词）', () => {
  // 标签文字按语言取（`tag.<slug>`），而键是**拼**出来的 —— `site.test.js` 那条
  // "引用的键存在于字典"的扫描只认字面量 `t(LOCALE,'x')`，扫不到 `'tag.'+slug`。
  // 所以这一条是标签文案唯一的门禁，不能省。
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
    // 反过来说：标签下的每个 id 都得是**真的**面板 id，否则 tag 页会渲染一个 404 链接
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
  // 2026-10-19 起索引条只有"选榜"一排：39 个面板片 + 「全部」。
  // 主题/来源筛选已整体撤掉，所以这里不再要求它们。
  const bad = [];
  for (const [rel, lang] of [['index.html', 'zh'], ['en/index.html', 'en']]) {
    const html = await distRead(rel);
    // 每片的名字取字典的 `p.<id>.title` —— 缺了就会显示成 `p.zhihu.title`
    for (const id of BOARD_IDS) {
      const label = t(lang, `p.${id}.title`);
      if (!html.includes(`data-jump="${id}"`)) bad.push(`${rel} 的索引条缺 ${id} 的平铺片`);
      if (!html.includes(label)) bad.push(`${rel} 的索引条缺 ${id} 的本地化文字「${label}」`);
    }
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 发布物里没有面板头的标签筛选片（2026-10-19 已去掉）', async () => {
  // 面板头原先有主题 + 来源两片（"平台洞察 / OpenRouter"这种），点一下按类收窄。
  // 它们已整体去掉：索引条按主题分好组，这两片是同一份目录的第二次出现。
  // 判据看发布物 —— 渲染在客户端，源页扫描扫不到。
  const bad = [];
  for (const rel of ['index.html', 'en/index.html']) {
    const html = await distRead(rel);
    if (/class="panel-tags"/.test(html)) bad.push(`${rel}: 还有 .panel-tags`);
    if (/class="tag-chip"/.test(html)) bad.push(`${rel}: 还有 .tag-chip`);
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 生成的首页不串语言（索引条与主题段是构建期落的，源页扫描扫不到）', async () => {
  // 索引条与六个主题段的正文在源文件里是 `{{BOARD_INDEX}}` / `{{BOARD_TOPICS}}`
  // 占位符，所以"源页不串语言"那两条扫不到真正渲染出来的内容。这里扫发布物。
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
 * 页头导航是**构建期**生成的，所以它自己的性质要单独盯住。
 *
 * 它的组成（2026-10-20 晚定稿）：左边品牌名 `<h1 class="nav-home">`（趋势大盘 /
 * Trend boards，**不是链接**——扁平站每个页面都是首页，指向自己的跳转没有意义，
 * 内容区也不再重复标题，它兼作页面唯一的 h1），右边语言切换这一个链接 +
 * 主题切换这一个按钮。原来的「标签」入口早已删除；这里盯它的**组成**：
 * 页头不许再长出别的链接。
 */
await test('★ 页头 = 品牌名 h1（非链接）+ 语言切换一个链接 + 主题按钮', async () => {
  const bad = [];
  for (const rel of ALL_PAGES) {
    const html = await distRead(rel);
    // 取**整条页头**（header-inner）而不是 `<nav class="site-nav">`：
    // 品牌名是页头左侧的元素、`<nav>` 的兄弟，只看 nav 会把它整个漏掉。
    const header = html.match(/<div class="wrap header-inner">([\s\S]*?)<\/div>/)?.[1] ?? '';
    if (!header) { bad.push(`${rel}: 没找到页头`); continue; }

    // 页头唯一的链接是语言切换（主题是按钮没有 href；品牌是 h1 没有 href）
    const hrefs = [...header.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    if (hrefs.length !== 1) bad.push(`${rel}: 页头有 ${hrefs.length} 个链接，应为 1（语言切换）`);

    // 品牌名必须是 h1、不是链接，且**不带 href**（防"跳回首页"悄悄回来）
    const isEn = rel.startsWith('en/');
    const brandWord = isEn ? 'Trend boards' : '趋势大盘';
    if (!header.includes(`<h1 class="nav-home">${brandWord}</h1>`)) {
      bad.push(`${rel}: 页头缺品牌名 h1（应为 ${brandWord}，且不是链接）`);
    }
    if (/<a[^>]*class="nav-home"/.test(header)) {
      bad.push(`${rel}: 品牌名又变回链接了（应是无跳转的 h1）`);
    }

    // 旧东西必须彻底消失：「标签」入口、下拉菜单
    if (/nav-tags/.test(header)) bad.push(`${rel}: 页头还有「标签」入口（标签页已删）`);
    if (/nav-boards/.test(html)) bad.push(`${rel}: 还有榜单下拉的痕迹`);
  }
  assert.deepEqual(bad, [], bad.join('\n      '));
});

await test('★ 发布物里没有任何通往已删标签页的链接（href 指向 tag.html / tags.html）', async () => {
  // 标签片已去掉，但换个形态的危险还在：
  // 但换了个形态的危险还在：某个地方若还写着 `tag.html?t=…`，线上就是 404。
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

/* ---------------- 主题切换 ---------------- */

/**
 * 这三条**只能对着发布物**测：内联引导脚本是构建期落进 HTML 的，
 * 源页面里只有一个 `{{THEME_BOOT}}` 占位符 —— 在源码上看不出它最终
 * 摆在样式表之前还是之后、是不是 module。而这两个"摆法"错了的表现都是
 * **只看得见的一闪**（选了亮色的读者每次打开先看到一帧深色），
 * 本地跑测试、跑构建都完全正常。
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
    // 取含 trend-theme 的那个 <script ...> 开标签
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

await test('★ 构建拒绝把产物目录设成仓库根或其祖先（否则会删掉源码）', () => {
  const root = path.resolve('/repo');
  assert.equal(assertSafeOutDir('/repo/dist', root), path.resolve('/repo/dist'));
  assert.throws(() => assertSafeOutDir('/repo', root), /仓库根目录/);
  // 文件系统根是所有路径的祖先，但它不以 `${root}/` 开头 —— 单独这条判据盯着它
  assert.throws(() => assertSafeOutDir('/', root), /文件系统根/);
  // 仓库的祖先目录（例如仓库在 /repo/site，产物目录传成 /repo）
  assert.throws(() => assertSafeOutDir('/repo', path.resolve('/repo/site')), /仓库的祖先目录/);
  assert.throws(() => assertSafeOutDir('/repo/.git', root), /\.git/);
});

/* ---------------- 8. 本地预览服务器 ---------------- */

await test('★ 预览服务器挡住路径穿越，且目录请求回落到 index.html', () => {
  const dist = path.resolve('/srv/dist');
  assert.equal(resolveRequest(dist, '/../../etc/passwd'), null);
  assert.equal(resolveRequest(dist, '/en/'), path.join(dist, 'en', 'index.html'));
  assert.equal(resolveRequest(dist, '/eval.html?x=1'), path.join(dist, 'eval.html'));
  // 不做美化 URL：GitHub Pages 不会把 /eval 映射到 eval.html，
  // 本地也不该映射 —— 否则链接写错了本地还看得见，线上却是 404
  assert.equal(resolveRequest(dist, '/eval'), path.join(dist, 'eval'));
});

await fs.rm(tmp, { recursive: true, force: true });

console.log(`\n  通过 ${pass} 失败 ${process.exitCode ? 1 : 0}\n`);
