/**
 * Dictionary self-check -- the only reason this file exists is to **catch missing translations before commit**.
 *
 * The most common failure mode of a bilingual site is not a crash but "Chinese
 * lines mixed into the English page": the page looks fine, only English users
 * notice. And once it ships, nobody goes back to check.
 * So here we assert key by key that both sides have values and the English side
 * really is not Chinese.
 */
import assert from 'node:assert/strict';
import { LOCALES, DEFAULT_LOCALE, DICT, t, keysOf } from './i18n.js';

let pass = 0;
const t_ = (name, fn) => {
  try {
    fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
};

console.log('\ni18n 字典测试');

const zhKeys = keysOf('zh');
const enKeys = keysOf('en');

t_('★ 两种语言的键完全一致（缺一个键就是一处漏翻译）', () => {
  const missingEn = zhKeys.filter((k) => !enKeys.includes(k));
  const missingZh = enKeys.filter((k) => !zhKeys.includes(k));
  assert.deepEqual(missingEn, [], `en 缺这些键：${missingEn}`);
  assert.deepEqual(missingZh, [], `zh 缺这些键：${missingZh}`);
});

t_('★ 每个键在两种语言下都非空', () => {
  for (const locale of LOCALES) {
    for (const k of keysOf(locale)) {
      const v = t(locale, k);
      assert.ok(v && v.length > 0, `${locale} 的 ${k} 是空的`);
      assert.notEqual(v, k, `${locale} 的 ${k} 取不到值（返回了键名本身）`);
    }
  }
});

t_('★ 英文侧不得含中日韩字符（漏译会在这里现形）', () => {
  // No exceptions in this version: nav.langSwitch (the language-switch link on
  // the English page), previously allowed, is now in the page skeleton and no
  // longer goes through the dictionary -- so the English side should have **zero
  // Chinese characters**.
  const bad = [];
  for (const k of enKeys) {
    const v = t('en', k);
    if (/[一-鿿぀-ヿ]/.test(v)) bad.push(`${k} = ${v}`);
  }
  assert.deepEqual(bad, [], `英文里混进了中文：\n      ${bad.join('\n      ')}`);
});

t_('语言切换标签已移出字典：双语链接现在写在页面骨架里', () => {
  // Not "a key was deleted casually", but this key **must not** come back: if it
  // did, the page skeleton would again depend on runtime copy injection, which
  // this pure-static site does not have.
  assert.equal(t('zh', 'nav.langSwitch'), 'nav.langSwitch');
  assert.equal(t('en', 'nav.langSwitch'), 'nav.langSwitch');
});

t_('LOCALES 恰好是 zh/en，默认语言是 zh', () => {
  assert.deepEqual(LOCALES, ['zh', 'en']);
  assert.equal(DEFAULT_LOCALE, 'zh');
  // This used to assert HREFLANG had zh/en keys. This site has no hreflang
  // (pure static, no absolute URL available), and that constant was deleted
  // along with the comment -- see the note in i18n.js.
});

t_('t()：插值替换，未提供的占位符原样保留（便于发现问题）', () => {
  assert.equal(t('zh', 'st.progress', { got: 1, done: 2, total: 3 }), '已取 1 行 · 2/3 页');
  assert.equal(t('en', 'st.progress', { got: 1, done: 2, total: 3 }), '1 rows · 2/3 pages');
  // Missing variables keep {name} instead of becoming "undefined"
  assert.match(t('zh', 'st.progress', { got: 1 }), /\{done\}/);
});

t_('t()：未知语言回落到默认语言；未知键返回键名', () => {
  assert.equal(t('fr', 'nav.home'), t('zh', 'nav.home'));
  assert.equal(t('en', 'no.such.key'), 'no.such.key');
});

t_('全部插值占位符在两种语言下**同名同数**（不然替换会漏）', () => {
  const vars = (s) => [...new Set((s.match(/\{(\w+)\}/g) || []))].sort();
  const bad = [];
  for (const k of zhKeys) {
    const a = vars(t('zh', k));
    const b = vars(t('en', k));
    if (a.length !== b.length || a.some((x, i) => x !== b[i])) {
      bad.push(`${k}: zh${JSON.stringify(a)} vs en${JSON.stringify(b)}`);
    }
  }
  assert.deepEqual(bad, [], `占位符不一致：\n      ${bad.join('\n      ')}`);
});

t_('字典里没有不再被引用的骨架键（服务端注入那一层已经不存在）', () => {
  // site.* / nav.* / hero.* / home.* only served the server-rendered page
  // skeleton; this site's skeleton is hand-written static files, so these keys
  // have no callers and would be dead keys.
  // (The last client caller of `hero.*`, `hero.refreshing`, was removed with the
  //  refresh button on 2026-10-20 -- so there should now be zero hero.* keys.)
  const ORPHAN_PREFIXES = ['site.', 'nav.', 'home.', 'hero.'];
  const dead = zhKeys.filter((k) => ORPHAN_PREFIXES.some((p) => k.startsWith(p)));
  assert.deepEqual(dead, [], `页面已不存在却仍有这些键：${dead}`);
});

t_('★ 面向用户的**名称**里不许出现括号（中英都算）', () => {
  // 2026-10-28 owner rule: category/board names carry no parentheses (both full-width
  // and half-width count). Qualifiers in parentheses belong in hint/description,
  // not in the title -- the name says "what is it called", the parenthetical
  // says "what it is"; mixing them reads wordily and takes title width.
  // This checks three key groups: panel names `p.<id>.title`, topic/source tags
  // `tag.*`, and daily section titles.
  const NAME_RE = /(^p\.[A-Za-z0-9]+\.title$)|(^tag\.[A-Za-z0-9-]+$)|(^daily\.[A-Za-z]+Title$)/;
  const bad = [];
  for (const locale of LOCALES) {
    for (const key of keysOf(locale)) {
      if (!NAME_RE.test(key)) continue;
      const val = t(locale, key);
      if (/[（(]/.test(val) || /[)）]/.test(val)) bad.push(`${locale} ${key} = ${val}`);
    }
  }
  assert.deepEqual(bad, [], `名称里还有括号（应移到 hint）：\n      ${bad.join('\n      ')}`);
});

console.log(`\n  通过 ${pass} 失败 ${process.exitCode ? 1 : 0}\n`);
