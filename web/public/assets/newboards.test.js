#!/usr/bin/env node
/**
 * Fetcher/flattener tests for the three new boards (added 2026-10-16).
 *
 * Covers the three pieces of logic **most likely to fail silently**; fixtures are
 * all from real responses that day (only item count trimmed, fields kept verbatim):
 *   - `normalizeHn` in `fetch-hn-top.mjs`: self posts (no url) must fall back to
 *     the discussion page instead of yielding an empty link ("looks clickable, jumps
 *     back to this page");
 *   - `isAiArticle` in `fetch-wiki-attention.mjs`: root matching hit three kinds
 *     of false positives in testing (French singer Claude Nougaro, May 68, Russian
 *     adjective "Искусственный"); all must be excluded while real AI articles are
 *     not hurt;
 *   - `parseTrendsRss` in `fetch-google-trends.mjs`: traffic is in the **namespaced
 *     tag** `<ht:approx_traffic>` and is a coarse string like '2000+' (not parsed
 *     as a number).
 *
 * Two other gates: scripts must have a **direct-run guard** (import causes no
 * network side effects), plus the two pure flatteners on the trend.js side.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeHn } from '../../../scripts/fetch-hn-top.mjs';
import { normalizeHnRss, RSS_URL as HN_AI_RSS_URL } from '../../../scripts/fetch-hn-ai.mjs';
import { AI_ARTICLES, PROJECTS, isAiArticle, wikiTitle, wikiUrl } from '../../../scripts/fetch-wiki-attention.mjs';
import { REGIONS, parseTrendsRss } from '../../../scripts/fetch-google-trends.mjs';
import { flattenHnTop, flattenWikiAttention, flattenGoogleTrends } from './trend.js';
import { SOURCE_SLUGS } from './boards.js';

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

console.log('\n新榜抓取器测试（2026-10-16）');

/* ---------------- HN front page ---------------- */

/** Real official Firebase item shape (2026-12-24; fields kept verbatim) */
const HN_HIT = {
  id: 50107379, type: 'story', title: 'Muse Spark Open',
  url: 'https://research.meta.ai/blog/muse-spark-open',
  score: 631, descendants: 360, by: 'bigwheels', time: 1792086459,
};

t('★ normalizeHn：官方 Firebase item —— 外链、分数、评论、作者都取到', () => {
  const rows = normalizeHn([HN_HIT]);
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.title, 'Muse Spark Open');
  assert.equal(r.url, 'https://research.meta.ai/blog/muse-spark-open');
  assert.equal(r.points, 631);
  assert.equal(r.comments, 360);
  assert.equal(r.author, 'bigwheels');
  assert.equal(r.time, '2026-10-15T17:47:39.000Z');
  assert.equal(r.rank, 1, '名次从 1 开始');
});

t('★ normalizeHn：自帖（无 url）回落到 HN 讨论页，不产出空链接', () => {
  const ask = { id: 50100000, type: 'story', title: 'Ask HN: how do you test this?', by: 'someone', descendants: 12, time: 1792086459 };
  const rows = normalizeHn([ask]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, 'https://news.ycombinator.com/item?id=50100000');
  assert.equal(rows[0].external, '', 'external 是空的（页面据此标"讨论"）');
  assert.equal(rows[0].points, null, '缺失的分数不能被当成 0');
});

t('normalizeHn：没有标题的条目剔除；连讨论页地址都凑不出的也剔除；非 story 剔除', () => {
  const rows = normalizeHn([
    { title: null, url: 'https://x.example/1', id: 1 },
    { title: '有标题但什么都没有', id: null },
    { id: 2, type: 'comment', title: 'comment', by: 'a' },
  ]);
  assert.equal(rows.length, 0);
});

t('normalizeHn：坏输入不炸（null / 非数组）', () => {
  assert.deepEqual(normalizeHn(null), []);
  assert.deepEqual(normalizeHn('nope'), []);
  assert.deepEqual(normalizeHn({ hits: 'nope' }), []);
});

t('★ normalizeHnRss：hnrss newest 过滤源 → 同形条目（外链/讨论页/分数/评论/作者/时间）', () => {
  const xml = `<rss><channel>
  <item><title><![CDATA[Solar-powered Tesla V100 AI API]]></title>
    <link>https://thelogygames.com/ai/</link>
    <comments>https://news.ycombinator.com/item?id=51032192</comments>
    <description><![CDATA[<p>Article URL: <a href="https://thelogygames.com/ai/">x</a></p><p>Points: 12</p><p># Comments: 3</p>]]></description>
    <pubDate>Thu, 24 Dec 2026 02:22:09 +0000</pubDate><dc:creator>MisterWiFi</dc:creator>
  </item>
  <item><title><![CDATA[Ask HN: self post]]></title>
    <link>https://news.ycombinator.com/item?id=51000000</link>
    <comments>https://news.ycombinator.com/item?id=51000000</comments>
    <description><![CDATA[Points: 1 # Comments: 0]]></description>
    <pubDate>Thu, 24 Dec 2026 01:00:00 +0000</pubDate><dc:creator>asker</dc:creator>
  </item>
  </channel></rss>`;
  const rows = normalizeHnRss(xml);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].title, 'Solar-powered Tesla V100 AI API');
  assert.equal(rows[0].url, 'https://thelogygames.com/ai/');
  assert.equal(rows[0].external, 'https://thelogygames.com/ai/');
  assert.equal(rows[0].hnUrl, 'https://news.ycombinator.com/item?id=51032192');
  assert.equal(rows[0].points, 12);
  assert.equal(rows[0].comments, 3);
  assert.equal(rows[0].author, 'MisterWiFi');
  assert.equal(rows[0].time, '2026-12-24T02:22:09.000Z');
  assert.equal(rows[1].external, '', 'HN 自帖没有外链');
  assert.equal(rows[1].url, 'https://news.ycombinator.com/item?id=51000000');
  assert.match(HN_AI_RSS_URL, /hnrss\.org\/newest\?q=AI\+OR\+LLM\+OR\+Agent/);
  assert.deepEqual(normalizeHnRss(''), []);
  assert.deepEqual(normalizeHnRss(null), []);
});

t('★ flattenHnTop（trend.js 侧）：按 HN 名次排，不依赖数组顺序', () => {
  const snap = { items: [
    { title: 'B', url: 'https://b.example', rank: 2, points: 5, comments: 1, external: 'https://b.example', hnUrl: 'https://news.ycombinator.com/item?id=2' },
    { title: 'A', url: 'https://a.example', rank: 1, points: 9, comments: 2, external: 'https://a.example', hnUrl: 'https://news.ycombinator.com/item?id=1' },
  ] };
  assert.deepEqual(flattenHnTop(snap).map((r) => r.title), ['A', 'B']);
  assert.deepEqual(flattenHnTop(null), []);
});

/* ---------------- Wikipedia attention ---------------- */

t('★ isAiArticle：真 AI 词条命中（含各语种）', () => {
  const cases = [
    ['ChatGPT', 'en.wikipedia'], ['Artificial_intelligence', 'en.wikipedia'],
    ['人工智能', 'zh.wikipedia'], ['大型语言模型', 'zh.wikipedia'],
    ['人工知能', 'ja.wikipedia'], ['Künstliche_Intelligenz', 'de.wikipedia'],
    ['Intelligence_artificielle', 'fr.wikipedia'], ['Искусственный_интеллект', 'ru.wikipedia'],
    ['인공지능', 'ko.wikipedia'], ['Anthropic', 'zh.wikipedia'],
  ];
  for (const [title, proj] of cases) {
    assert.ok(isAiArticle(title, proj), `${proj} 的「${title}」应判为 AI`);
  }
});

t('★ isAiArticle：实测撞到过的三类误报必须排掉', () => {
  // 1) Person name (the French board really has singer Claude Nougaro)
  assert.equal(isAiArticle('Claude_Nougaro', 'fr.wikipedia'), false);
  assert.equal(isAiArticle('Claude_Monet', 'fr.wikipedia'), false);
  // 2) Substring false positive ("ai" inside Mai_68)
  assert.equal(isAiArticle('Mai_68', 'fr.wikipedia'), false);
  // 3) The Russian **adjective** "Искусственный" ("man-made", exactly the disambiguation page)
  assert.equal(isAiArticle('Искусственный', 'ru.wikipedia'), false);
  // 4) Qualifier clause after a comma: the topic is adult content, not AI
  assert.equal(isAiArticle('Порнография,_сгенерированная_искусственным_интеллектом', 'ru.wikipedia'), false);
});

t('★ isAiArticle：③④ 排掉的同时，白名单与"主角在开头"的条目不能被误伤', () => {
  // The adjective in Искусственный интеллект is **at the start and followed by a noun** -- must still pass
  assert.ok(isAiArticle('Искусственный_интеллект', 'ru.wikipedia'));
  // Whitelisted entries always pass (even if shaped unusually)
  for (const [proj, arts] of Object.entries(AI_ARTICLES)) {
    for (const a of arts) assert.ok(isAiArticle(a, proj), `${proj} 白名单条目「${a}」被误伤`);
  }
});

t('isAiArticle：空标题 / 非 AI 词条返回 false，不炸', () => {
  assert.equal(isAiArticle('', 'en.wikipedia'), false);
  assert.equal(isAiArticle(null, 'en.wikipedia'), false);
  assert.equal(isAiArticle('Sydney_Sweeney', 'en.wikipedia'), false);
  assert.equal(isAiArticle('何詩蓓', 'zh.wikipedia'), false);
});

t('wikiTitle / wikiUrl：下划线换空格、去掉消歧义后缀、地址按语种拼', () => {
  assert.equal(wikiTitle('Claude_(语言模型)'), 'Claude');
  assert.equal(wikiTitle('Artificial_intelligence'), 'Artificial intelligence');
  assert.equal(wikiUrl('zh.wikipedia', 'Claude_(语言模型)'), 'https://zh.wikipedia.org/wiki/Claude_(%E8%AF%AD%E8%A8%80%E6%A8%A1%E5%9E%8B)');
  assert.equal(wikiUrl('en.wikipedia', 'ChatGPT'), 'https://en.wikipedia.org/wiki/ChatGPT');
});

t('★ PROJECTS：8 个语种、不重复，且每个都有白名单（没有白名单就只靠词根，容易误判）', () => {
  assert.equal(new Set(PROJECTS).size, PROJECTS.length, '语种重复');
  assert.ok(PROJECTS.length >= 5, `语种太少（${PROJECTS.length}）`);
  for (const p of PROJECTS) assert.ok(Array.isArray(AI_ARTICLES[p]) && AI_ARTICLES[p].length, `${p} 缺白名单`);
});

t('★ flattenWikiAttention（trend.js 侧）：按浏览量降序，trend 缺失保留 null', () => {
  const snap = { sources: [
    { key: 'en', name: 'en', fetchedAt: '2026-10-14', items: [
      { title: 'ChatGPT', url: 'https://en.wikipedia.org/wiki/ChatGPT', views: 56162, trend: 0.95 },
      { title: 'OpenAI', url: 'u2', views: 8941, trend: null },
    ] },
    { key: 'zh', name: 'zh', fetchedAt: '2026-10-14', items: [
      { title: '人工智能', url: 'u3', views: 670, trend: 1.002 },
    ] },
  ] };
  const rows = flattenWikiAttention(snap);
  assert.deepEqual(rows.map((r) => r.views), [56162, 8941, 670]);
  assert.equal(rows[1].trend, null, '没有走势就是 null，不是 1.0');
  // Display title has the disambiguation suffix stripped
  const withParen = flattenWikiAttention({ sources: [{ key: 'zh', name: 'zh', items: [{ title: 'Claude_(语言模型)', url: 'u', views: 775 }] }] });
  assert.equal(withParen[0].label, 'Claude');
});

/* ---------------- Google Trends ---------------- */

/** Real feed fragment (first US item captured 2026-10-16; namespaced tags kept verbatim) */
const GT_ITEM = `
		<title>sydney sweeney</title>
		<ht:approx_traffic>2000+</ht:approx_traffic>
		<description/>
		<link>https://trends.google.com/trending/rss?geo=US</link>
		<pubDate>Thu, 15 Oct 2026 19:10:00 -0700</pubDate>
		<ht:picture>https://encrypted-tbn3.gstatic.com/images?q=tbn:abc</ht:picture>
		<ht:picture_source>Fox News</ht:picture_source>
		<ht:news_item>
			<ht:news_item_title>Sydney Sweeney ditches signature blonde locks</ht:news_item_title>
			<ht:news_item_url>https://www.foxnews.com/entertainment/sydney-sweeney</ht:news_item_url>
			<ht:news_item_source>Fox News</ht:news_item_source>
		</ht:news_item>`;

t('★ parseTrendsRss：命名空间标签里的热度要取到，且保留原文（"2000+" 不解析成 2000）', () => {
  const rows = parseTrendsRss(`<rss><channel><item>${GT_ITEM}</item></channel></rss>`, 'US');
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.title, 'sydney sweeney');
  assert.equal(r.traffic, '2000+', '粗粒度热度必须保留原文');
  assert.equal(r.region, 'US');
  assert.equal(r.rank, 1);
  assert.ok(r.newsTitle.length > 0 && r.newsUrl.startsWith('https://'), '相关新闻取到');
  assert.match(r.pubDate, /2026/);
});

t('parseTrendsRss：条数即名次（1,2,3…），无标题的条目剔除，空输入不炸', () => {
  const xml = `<rss><channel>
    <item><title>a</title><ht:approx_traffic>100+</ht:approx_traffic></item>
    <item><ht:approx_traffic>100+</ht:approx_traffic></item>
    <item><title>b</title><ht:approx_traffic>200+</ht:approx_traffic></item>
  </channel></rss>`;
  const rows = parseTrendsRss(xml, 'HK');
  assert.deepEqual(rows.map((r) => r.title), ['a', 'b']);
  assert.deepEqual(rows.map((r) => r.rank), [1, 2]);
  assert.deepEqual(parseTrendsRss('', 'US'), []);
});

t('parseTrendsRss：XML 实体要还原（Google 的标题里有 &amp; / &#39;）', () => {
  const rows = parseTrendsRss('<rss><channel><item><title>AT&amp;T &#39;down&#39;</title><ht:approx_traffic>100+</ht:approx_traffic></item></channel></rss>', 'US');
  assert.equal(rows[0].title, "AT&T 'down'");
});

t('★ REGIONS：不含 CN（端点对 geo=CN 返回 400，这是事实不是遗漏）', () => {
  const codes = REGIONS.map((r) => r.code);
  assert.ok(!codes.includes('CN'), '不该列 CN：Google 趋势没有中国大陆区域');
  assert.equal(new Set(codes).size, codes.length, '区域码重复');
  // Chinese content requested by the user: HK / TW must be present
  assert.ok(codes.includes('HK') && codes.includes('TW'), '缺中文区域（HK/TW）');
  for (const r of REGIONS) assert.ok(r.label, `${r.code} 缺显示名`);
});

t('★ flattenGoogleTrends（trend.js 侧）：只取选中区域的块；地区不存在时返回空', () => {
  const snap = { sources: [
    { key: 'US', name: '美国', items: [{ title: 'x', url: 'u', extra: '2000+' }] },
    { key: 'HK', name: '中国香港', items: [{ title: '何詩蓓', url: 'u2', extra: '100+' }, { title: 'y', url: 'u3', extra: '' }] },
  ] };
  assert.deepEqual(flattenGoogleTrends(snap, 'HK').map((r) => r.title), ['何詩蓓', 'y']);
  assert.deepEqual(flattenGoogleTrends(snap, 'US').map((r) => r.rank), [1]);
  assert.deepEqual(flattenGoogleTrends(snap, 'CN'), [], '没有的区块返回空（不炸）');
  assert.deepEqual(flattenGoogleTrends(null, 'US'), []);
});

/* ---------------- Douyin / Xiaohongshu (2026-10-16 evening, uapis mirror route) ---------------- */

import { BOARDS, formatHotValue, normalizeItems, buildSnapshot } from '../../../scripts/fetch-video-boards.mjs';

/** Real response fragment (from uapis 2026-10-16; field names kept verbatim, only 2 items kept) */
const UAPIS_DOUYIN = {
  type: 'douyin', update_time: '2026-10-16T10:19:45.410Z',
  list: [
    { index: 1, title: '英雄联盟S16世界赛开赛', url: 'https://www.douyin.com/search/%E8%8B%B1%E9%9B%84%E8%81%94%E7%9B%9F', hot_value: '11650725', extra: {} },
    { index: 2, title: '没有链接的坏行', url: '', hot_value: '1' },
  ],
};
/** Xiaohongshu hot_value is a string with a unit ("947.5w"), unlike Douyin raw numbers */
const UAPIS_XHS = {
  type: 'xiaohongshu', update_time: '2026-10-16T08:51:59.754Z',
  list: [
    { index: 1, title: '用万能旅行拍照姿势美美出片', url: 'https://www.xiaohongshu.com/search_result?keyword=x', hot_value: '947.5w', cover: 'https://picasso-static.example/x.jpg' },
  ],
};

t('★ formatHotValue：抖音原始数字 → 中文量级；小红书 "947.5w" → "947.5万"', () => {
  assert.equal(formatHotValue('11650725'), '1165.1万');
  assert.equal(formatHotValue('947.5w'), '947.5万');
  assert.equal(formatHotValue('947.5W'), '947.5万', '大小写 w 都认');
  assert.equal(formatHotValue('123456789'), '1.2亿', '过亿进亿档');
  assert.equal(formatHotValue('9999'), '9999', '不足一万原样给');
  assert.equal(formatHotValue('2000+'), '2000+', '解析不了的保留原文，不硬造');
  assert.equal(formatHotValue(''), '');
  assert.equal(formatHotValue(null), '');
  assert.equal(formatHotValue('abc'), 'abc', '非数字保留原文');
});

t('★ normalizeItems：标题/链接双全的留下，坏行（无 url）剔除；不炸', () => {
  const rows = normalizeItems(UAPIS_DOUYIN.list);
  assert.equal(rows.length, 1, '无 url 的条目剔除 —— 空链接比少一条更糟');
  assert.equal(rows[0].title, '英雄联盟S16世界赛开赛');
  assert.equal(rows[0].extra, '1165.1万');
  assert.equal(normalizeItems(UAPIS_XHS.list)[0].extra, '947.5万');
  assert.deepEqual(normalizeItems(null), []);
  assert.deepEqual(normalizeItems('nope'), []);
});

t('★ buildSnapshot：与 cn-hot.json 同形（sources/key/name/fetchedAt/items），页面才能共用 loadHotList', () => {
  const snap = buildSnapshot([
    { board: BOARDS[0], items: normalizeItems(UAPIS_DOUYIN.list), fetchedAt: '2026-10-16T10:19:45.410Z' },
    { board: BOARDS[1], items: normalizeItems(UAPIS_XHS.list), fetchedAt: '2026-10-16T08:51:59.754Z' },
  ], []);
  assert.equal(snap.sources.length, 2);
  assert.equal(snap.sources[0].key, 'douyin');
  assert.equal(snap.sources[0].name, '抖音热榜');
  assert.equal(snap.sources[1].key, 'xiaohongshu');
  assert.ok(snap.sources[0].items[0].url.startsWith('https://www.douyin.com'));
  // Align with flattenHotList consumption contract: title/url/extra trio
  for (const s of snap.sources) for (const it of s.items) {
    assert.ok(it.title && it.url, '条目必须有标题与链接');
    assert.equal(typeof it.extra, 'string');
  }
});

t('★ BOARDS：key 与 boards.js 的来源 slug 对齐（面板/标签/索引都靠它）', () => {
  // 2026-10-22: expanded from 2 to 6 (Baidu / V2EX / QQ News / Kuaishou from the same mirror)
  assert.deepEqual(BOARDS.map((b) => b.key), ['douyin', 'xiaohongshu', 'baidu', 'v2ex', 'qqnews', 'kuaishou']);
  assert.ok(BOARDS.every((b) => b.url.startsWith('https://')), '端点必须是 https');
  // Every key must be a real source in boards.js
  for (const b of BOARDS) assert.ok(SOURCE_SLUGS.includes(b.key), `${b.key} 不在 SOURCE_SLUGS 里`);
});

/* ---------------- Gates ---------------- */

t('★ 新抓取脚本都有直跑守卫（import 不产生网络副作用）', () => {
  for (const f of ['fetch-hn-top.mjs', 'fetch-hn-ai.mjs', 'fetch-wiki-attention.mjs', 'fetch-google-trends.mjs', 'fetch-video-boards.mjs']) {
    assert.match(
      readFileSync(new URL(`../../../scripts/${f}`, import.meta.url), 'utf8'),
      /if \(isMain\)/,
      `${f} 缺直跑守卫`
    );
  }
});

console.log(`\n  通过 ${pass} 失败 ${process.exitCode ? 1 : 0}\n`);
