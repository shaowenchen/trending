/**
 * Pure logic tests for ui.js: icon table + placeholder fill-in.
 *
 * The theme toggle button was removed per owner request on 2026-09-23 and added
 * back on 2026-10-16 (tri-state: system / light / dark). Its logic is not in this
 * file -- it is in `theme.test.js`.
 * Only icons remain here: they are the graphic source for all panels, buttons,
 * and the theme button, so `theme.test.js` imports `ICONS` from this file to
 * verify the three theme icons exist.
 *
 * This file touches no real DOM: `injectIcons()` takes a root parameter, and the
 * test passes a minimal stub, so the fill-in itself can be verified without jsdom
 * (zero deps).
 */
import assert from 'node:assert/strict';
import { ICONS, icon, injectIcons } from './ui.js';

let pass = 0;
const t = (name, fn) => {
  try {
    fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
};

console.log('\nui.js 测试（图标）');

t('每个图标都渲染出成对的 svg 标签与 currentColor', () => {
  for (const name of Object.keys(ICONS)) {
    const svg = icon(name);
    assert.match(svg, /^<svg /, `${name} 不是 svg 开头`);
    assert.match(svg, /<\/svg>$/, `${name} 没有闭合`);
    // Follows theme color: no need for a second set per icon when recoloring
    assert.match(svg, /stroke="currentColor"/, `${name} 没跟随主题色`);
    // Outline style requires fill=none, otherwise it becomes a solid black block covering the background
    assert.match(svg, /fill="none"/, `${name} 缺 fill=none`);
    assert.ok(!svg.includes('undefined'), `${name} 里有 undefined`);
  }
});

t('每个图标都有无障碍标签（读屏器要念得出名字）', () => {
  for (const [name, it] of Object.entries(ICONS)) {
    assert.ok(it.label && it.label.length > 0, `${name} 缺 label`);
  }
});

t('未知图标名应当抛错，而不是静默渲染空白', () => {
  assert.throws(() => icon('no-such-icon'), /未知图标/);
});

t('图标名唯一可查（表里没有重复键，count 与实际条目一致）', () => {
  const names = Object.keys(ICONS);
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.length >= 11, `图标太少（${names.length}）—— 面板图标是否被误删？`);
});

/* ---------------- Placeholder fill-in ---------------- */

/** Minimal DOM stub: implements only the two methods injectIcons uses */
const stub = (name, extra = {}) => ({
  attrs: { 'data-icon': name },
  html: '',
  getAttribute(k) { return this.attrs[k]; },
  insertAdjacentHTML(_pos, h) { this.html = h; },
  ...extra,
});

t('injectIcons：把 [data-icon] 占位换成真实 svg，并返回替换数', () => {
  const el = stub('trophy');
  const n = injectIcons({ querySelectorAll: () => [el] });
  assert.equal(n, 1);
  assert.match(el.html, /<svg/);
  assert.match(el.html, /<svg/, '没产出 svg');
});

t('injectIcons：未知图标名跳过，不抛错也不产空白 svg', () => {
  const el = stub('no-such-icon');
  const n = injectIcons({ querySelectorAll: () => [el] });
  assert.equal(n, 0, '未知图标不该被计入');
  assert.equal(el.html, '', '未知图标不该产出任何东西');
});

t('injectIcons：没有占位时是 0，不报错（首页之外也可能调用）', () => {
  assert.equal(injectIcons({ querySelectorAll: () => [] }), 0);
});

console.log(`\n  通过 ${pass} 失败 ${process.exitCode ? 1 : 0}\n`);
