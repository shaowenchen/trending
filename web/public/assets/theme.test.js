/**
 * Pure logic tests for theme switching (`assets/theme.js`).
 *
 * This file touches neither real DOM nor real storage: `theme.js` read/write
 * functions all fall back to follow-system when unavailable, so we can run the
 * module-level exports directly -- same approach as `ui.test.js` (zero deps, no jsdom).
 *
 * ## Why it is worth testing (breakage throws no error)
 * Three ways this chain can **fail silently**, none producing a page error:
 *   1) **cycle broken** -- clicking does not advance, or tri-state becomes two-state
 *      and "follow system" can never be reached again;
 *   2) **key name drift** -- the inline boot script (in head) and `theme.js` must
 *      use the same localStorage key; mismatch only shows as "choice not remembered";
 *   3) **boot script is no longer synchronous inline** -- became `type="module"` or
 *      moved after the stylesheet; shows as "picked light, but still flashes dark on
 *      every load".
 * The first two are tested here; the third is tested in `site.test.js` against
 * the **published output** (the only place you can see whether the script is
 * before or after the stylesheet).
 */
import assert from 'node:assert/strict';
import {
  THEME_BTN_ID,
  THEME_CYCLE,
  THEME_ICON,
  THEME_KEY,
  THEME_TEXT_KEY,
  bootSnippet,
  nextTheme,
  normalizeTheme,
  readTheme,
  writeTheme,
} from './theme.js';
import { ICONS } from './ui.js';
import { LOCALES, t } from './i18n.js';

let pass = 0;
const test = (name, fn) => {
  try {
    fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
};

console.log('\ntheme.js 测试（主题切换）');

/* ---------------- Tri-state cycle ---------------- */

test('★ 三态：system → light → dark → system 能转回来', () => {
  assert.deepEqual(THEME_CYCLE, ['system', 'light', 'dark']);
  assert.equal(nextTheme('system'), 'light');
  assert.equal(nextTheme('light'), 'dark');
  // ★ This one is key: three clicks must return to the origin, or "follow system" becomes unreachable
  assert.equal(nextTheme('dark'), 'system');
  assert.equal(nextTheme(nextTheme(nextTheme('system'))), 'system');
});

test('nextTheme：非法/缺失的当前值一律当作"跟随系统"，而不是死循环或返回 undefined', () => {
  for (const bad of [null, undefined, '', 'Light', 'DARK', 'auto', 0, {}]) {
    assert.equal(nextTheme(bad), 'light', `${JSON.stringify(bad)} 的下一个应是 light`);
  }
});

test('normalizeTheme：只有三个合法值能通过，其余回落跟随系统', () => {
  for (const v of THEME_CYCLE) assert.equal(normalizeTheme(v), v);
  for (const bad of [null, undefined, '', 'light ', 'Light', 'auto', 'darkmode']) {
    assert.equal(normalizeTheme(bad), 'system', `${JSON.stringify(bad)} 应回落 system`);
  }
});

/* ---------------- Every state has an icon and copy ---------------- */

test('★ 三态各有图标，且都是 ui.js 里现成的键（未登记的名字会让 icon() 抛错）', () => {
  for (const theme of THEME_CYCLE) {
    const name = THEME_ICON[theme];
    assert.ok(name, `${theme} 缺图标`);
    assert.ok(ICONS[name], `${theme} 的图标 ${name} 不在 ICONS 里`);
  }
  // The three icons differ -- if identical, switching shows no change (feel like "clicked, nothing happened")
  const used = THEME_CYCLE.map((x) => THEME_ICON[x]);
  assert.equal(new Set(used).size, used.length, '三态用了重复的图标');
});

test('★ 三态各有文案，两种语言都非空且不含未替换的键名', () => {
  for (const theme of THEME_CYCLE) {
    const key = THEME_TEXT_KEY[theme];
    for (const loc of LOCALES) {
      const v = t(loc, key);
      assert.notEqual(v, key, `${loc} 缺 ${key}`);
      assert.ok(String(v).trim().length > 0, `${loc} 的 ${key} 是空的`);
    }
  }
});

test('主题的名称与提示文案在两种语言下都在', () => {
  for (const key of ['theme.name', 'theme.hint']) {
    for (const loc of LOCALES) assert.notEqual(t(loc, key), key, `${loc} 缺 ${key}`);
  }
  // The hint must accept the next state name -- otherwise hover cannot say what clicking will become
  assert.match(t('zh', 'theme.hint', { next: '亮色' }), /亮色/);
  assert.match(t('en', 'theme.hint', { next: 'light' }), /light/);
});

/* ---------------- Storage (no localStorage in Node, perfect for testing fallback) ---------------- */

test('★ 存储不可用时读回落"跟随系统"、写不抛错（隐私模式/阻止 Cookie 的浏览器）', () => {
  // Node has no localStorage; if the implementation puts property access outside try, this throws directly
  assert.equal(readTheme(), 'system');
  assert.doesNotThrow(() => writeTheme('dark'));
  assert.doesNotThrow(() => writeTheme('system'));
});

/* ---------------- Boot script ---------------- */

test('★ 引导脚本用的键与 theme.js 是同一个（键名漂移会让选择"记不住"）', () => {
  const src = bootSnippet();
  assert.ok(
    src.includes(JSON.stringify(THEME_KEY)),
    `引导脚本里没有 ${JSON.stringify(THEME_KEY)}：${src}`
  );
});

test('★ 引导脚本只认 light/dark —— "跟随系统"就是什么都不写', () => {
  const src = bootSnippet();
  assert.match(src, /'light'/);
  assert.match(src, /'dark'/);
  // 'system' must not appear: it would write a state CSS does not know into
  // data-theme, blocking the media query via :not([data-theme]) and killing system preference
  assert.ok(!src.includes("'system'"), `引导脚本不该处理 system：${src}`);
  assert.ok(!src.includes('data-theme="system"'), '不该写出 data-theme="system"');
});

test('★ 引导脚本整段包 try（存储被拦时静默跳过，而不是让页面脚本报错）', () => {
  const src = bootSnippet();
  assert.match(src, /^try\{/, '开头不是 try{');
  assert.match(src, /catch\(e\)\{\}$/, '结尾不是 catch(e){}');
});

test('★ 引导脚本不含 import/export/await（它必须是同步内联脚本，不能是 module）', () => {
  const src = bootSnippet();
  for (const bad of [/\bimport\b/, /\bexport\b/, /\bawait\b/]) {
    assert.doesNotMatch(src, bad, `引导脚本里出现了 ${bad}`);
  }
});

test('按钮 id 是固定值（构建期落的 HTML 与运行时按 id 找按钮，两边要对上）', () => {
  assert.equal(THEME_BTN_ID, 'theme-toggle');
});

console.log(`\n  通过 ${pass} 失败 ${process.exitCode ? 1 : 0}\n`);
