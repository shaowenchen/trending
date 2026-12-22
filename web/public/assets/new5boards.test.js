#!/usr/bin/env node
/**
 * Parser tests for the 5 boards added 2026-10-28.
 *
 * Fixtures are all from real responses that day (only item count trimmed; fields
 * kept verbatim). It targets the three spots most likely to fail silently:
 *   - LMArena: fall back to rating order when rank is missing; round rating to 1 decimal;
 *   - Wikipedia top reads: non-article pages (main page / Special: / Wikipedia:) must be dropped;
 *   - App Store: feed.results -> items; drop entries missing name/url;
 *   - Terminal-Bench: double-escaped RSC flight payload parsing + return null on shape change;
 *   - Product Hunt: tagline from the first <p> of content; handling missing vote counts.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeLmarena, normalizeLmarenaParquet, RETRY_DELAYS as LMA_RETRY_DELAYS } from '../../../scripts/fetch-lmarena.mjs';
import { runGroup, SNAPSHOT_GROUPS } from '../../../scripts/run-snapshots.mjs';
import { readParquet } from '../../../scripts/lib/parquet-lite.mjs';
import { isArticleTitle, normalizeWikiTop } from '../../../scripts/fetch-wiki-top.mjs';
import { normalizeAppStore, RETRY_DELAYS } from '../../../scripts/fetch-appstore.mjs';
import { parseTbenchHtml } from '../../../scripts/fetch-tbench.mjs';
import { parseProductHunt } from '../../../scripts/fetch-producthunt.mjs';
import { flattenLmarena, flattenWikiTop, flattenAppStore, flattenTbench, flattenProductHunt } from './trend.js';

let pass = 0;
const t = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

console.log('\n新增 5 榜的解析器测试（2026-10-28）');

const LMA_PARQUET_FIXTURE = Buffer.from(
  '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QUtBQXdBQmdBRkFBZ0FDZ0FBQUFBQkJBQU1BQUFBQ0FBSUFBQUFCQUFJQUFBQUJBQUFBQXNBQUFBa0FnQUE0QUVBQUxRQkFBQjhBUUFBUkFFQUFBd0JBQURZQUFBQXBBQUFBSFFBQUFCRUFBQUFCQUFBQUJqKy8vOEFBQUVGRUFBQUFDd0FBQUFFQUFBQUFBQUFBQmdBQUFCc1pXRmtaWEppYjJGeVpGOXdkV0pzYVhOb1gyUmhkR1VBQUFBQUdQNy8vMVQrLy84QUFBRUZFQUFBQUJ3QUFBQUVBQUFBQUFBQUFBZ0FBQUJqWVhSbFoyOXllUUFBQUFCRS92Ly9nUDcvL3dBQUFRTVFBQUFBR0FBQUFBUUFBQUFBQUFBQUJBQUFBSEpoYm1zQUFBQUFDdi8vL3dBQUFnQ3Mvdi8vQUFBQkF4QUFBQUFjQUFBQUJBQUFBQUFBQUFBS0FBQUFkbTkwWlY5amIzVnVkQUFBT3YvLy93QUFBZ0RjL3YvL0FBQUJBeEFBQUFBY0FBQUFCQUFBQUFBQUFBQUlBQUFBZG1GeWFXRnVZMlVBQUFBQWF2Ly8vd0FBQWdBTS8vLy9BQUFCQXhBQUFBQWdBQUFBQkFBQUFBQUFBQUFNQUFBQWNtRjBhVzVuWDNWd2NHVnlBQUFBQUo3Ly8vOEFBQUlBUVAvLy93QUFBUU1RQUFBQUlBQUFBQVFBQUFBQUFBQUFEQUFBQUhKaGRHbHVaMTlzYjNkbGNnQUFBQURTLy8vL0FBQUNBSFQvLy84QUFBRURFQUFBQUNBQUFBQUVBQUFBQUFBQUFBWUFBQUJ5WVhScGJtY0FBQUFBQmdBSUFBWUFCZ0FBQUFBQUFnQ28vLy8vQUFBQkJSQUFBQUFZQUFBQUJBQUFBQUFBQUFBSEFBQUFiR2xqWlc1elpRQ1UvLy8vMFAvLy93QUFBUVVRQUFBQUlBQUFBQVFBQUFBQUFBQUFEQUFBQUc5eVoyRnVhWHBoZEdsdmJnQUFBQURFLy8vL0VBQVVBQWdBQmdBSEFBd0FBQUFRQUJBQUFBQUFBQUVGRUFBQUFDQUFBQUFFQUFBQUFBQUFBQW9BQUFCdGIyUmxiRjl1WVcxbEFBQUVBQVFBQkFBQUFBQUFBQUE9ABggcGFycXVldC1jcHAtYXJyb3cgdmVyc2lvbiAyNy4wLjAZvBwAABwAABwAABwAABwAABwAABwAABwAABwAABwAABwAAAAvCQAAUEFSMQ==',
  'base64'
);

/* ---------------- LMArena ---------------- */

t('★ normalizeLmarena：真实 first-rows → 条目（rank/rating/votes 取到）', () => {
  const json = { rows: [{ row: { model_name: 'Gemini 4 Argon (High)', organization: 'google', license: 'Proprietary', rating: 1525.7265, vote_count: 10083, rank: 1, category: 'overall' } }] };
  const rows = normalizeLmarena(json);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].model, 'Gemini 4 Argon (High)');
  assert.equal(rows[0].rating, 1525.7, 'rating 取整到 1 位');
  assert.equal(rows[0].votes, 10083);
  assert.equal(rows[0].org, 'google');
});

t('normalizeLmarena：缺 rank 时按 rating 降序；缺 model/rating 的剔除', () => {
  const rows = normalizeLmarena({ rows: [
    { row: { model_name: 'A', rating: 100 } },
    { row: { model_name: 'B', rating: 200 } },
    { row: { model_name: '', rating: 300 } },
    { row: { model_name: 'C' } },
  ] });
  assert.deepEqual(rows.map((r) => r.model), ['B', 'A'], '按 rating 降序，坏条目剔除');
  assert.equal(rows[0].rank, null, '没有 rank 就是 null，不编造');
});

t('★ normalizeLmarenaParquet：HF 原始 parquet（text/latest）能解析出 overall 主榜', () => {
  const rows = readParquet(LMA_PARQUET_FIXTURE);
  assert.equal(rows.length, 7, 'small fixture has 7 encoded rows');
  const items = normalizeLmarenaParquet(LMA_PARQUET_FIXTURE);
  assert.deepEqual(items.map((r) => r.model), ['Model A', 'Model B', 'Model C', 'Model D', 'Model E'], '只保留 category=overall，并按 rank 排序');
  assert.equal(items[0].rank, 1);
  assert.equal(items[0].rating, 1500.1, 'rating rounded to 1 decimal');
  assert.equal(items[0].votes, 100);
  assert.equal(items[0].org, 'org-a');
  assert.ok(items.every((r) => r.category === 'overall'));
});

t('readParquet：非 parquet 输入直接抛错（不会静默出空榜）', () => {
  assert.throws(() => readParquet(Buffer.from('not a parquet file')), /PAR1/);
});

t('★ LMArena RETRY_DELAYS：上游 503 瞬断/限流必须有 ≥3 次退避重试', () => {
  assert.ok(LMA_RETRY_DELAYS.length >= 3, `retry count ${LMA_RETRY_DELAYS.length} < 3`);
  assert.ok(LMA_RETRY_DELAYS.every((d) => d > 0), 'backoff must be positive');
});

t('★ runGroup：单榜失败不中断同组其余榜，并在摘要里点名失败项', () => {
  const calls = [];
  const logs = [];
  const warns = [];
  const res = runGroup('fast', {
    run: (script) => { calls.push(script); return script !== 'snap:video'; },
    log: (m) => logs.push(m),
    warn: (m) => warns.push(m),
  });
  assert.deepEqual(calls, SNAPSHOT_GROUPS.fast, 'must continue after a failed step');
  assert.deepEqual(res.failed, ['snap:video']);
  assert.equal(res.ok, SNAPSHOT_GROUPS.fast.length - 1);
  assert.ok(logs.some((l) => l.includes(`${SNAPSHOT_GROUPS.fast.length - 1}/${SNAPSHOT_GROUPS.fast.length} succeeded`)), 'summary includes success count');
  assert.ok(warns.some((w) => w.includes('snap:video') && w.includes('::warning::')), 'warning names failed board');
});

t('★ runGroup：整组全失败才非零（partial success 允许 CI 提交其余快照）', () => {
  const res = runGroup('fast', { run: () => false, log: () => {}, warn: () => {} });
  assert.equal(res.ok, 0);
  assert.equal(res.failed.length, SNAPSHOT_GROUPS.fast.length);
});

t('flattenLmarena（trend.js 侧）：与抓取脚本同一套字段口径', () => {
  const rows = flattenLmarena({ items: [{ rank: 2, model: 'X', org: 'o', rating: 1200.456, votes: 5 }, { rank: 1, model: 'Y', rating: 1300 }] });
  assert.deepEqual(rows.map((r) => r.model), ['Y', 'X'], '按 rank 升序');
  assert.equal(rows[1].rating, 1200.5);
});

/* ---------------- Wikipedia top ---------------- */

t('★ isArticleTitle：首页/特殊页/名字空间页必须剔除', () => {
  for (const bad of ['Main_Page', 'Special:Search', 'Wikipedia:Featured_pictures', 'Portal:Current_events', 'File:Foo.jpg', 'Category:2026', 'Wikipedia:首页', '首页', 'メインページ']) {
    assert.equal(isArticleTitle(bad), false, `${bad} 不该算条目`);
  }
  for (const good of ['基利安·麥巴比', 'Python', '2026_Israeli_legislative_election']) {
    assert.equal(isArticleTitle(good), true, `${good} 应算条目`);
  }
});

t('normalizeWikiTop：过滤后保留下划线原文、限制条数、带语种标签', () => {
  const json = { items: [{ articles: [
    { article: 'Main_Page', views: 999 },
    { article: 'Python_(programming_language)', views: 100 },
    { article: 'Special:Search', views: 50 },
    { article: '习近平', views: 80 },
  ] }] };
  const rows = normalizeWikiTop(json, '中文维基');
  assert.deepEqual(rows.map((r) => r.title), ['Python (programming language)', '习近平'], '去掉导航页，下划线换空格');
  assert.equal(rows[0].lang, '中文维基');
  assert.equal(rows[0].views, 100);
});

t('flattenWikiTop：按浏览量降序，缺失 views 排最后', () => {
  const snap = { sources: [
    { name: '中文维基', items: [{ title: 'a', views: 10 }, { title: 'b', views: 30 }] },
    { name: '英文维基', items: [{ title: 'c', views: 20 }, { title: 'd', views: null }] },
  ] };
  assert.deepEqual(flattenWikiTop(snap).map((r) => r.title), ['b', 'c', 'a', 'd']);
});

/* ---------------- App Store ---------------- */

t('★ normalizeAppStore：feed.results → 条目；缺 name/url 剔除；rank 连续', () => {
  const json = { feed: { results: [
    { name: '抖音商城', artistName: 'Beijing Douyin', genres: [{ name: '购物' }], url: 'https://apps.apple.com/cn/app/id1', releaseDate: '2019-11-08' },
    { name: '', artistName: 'x', url: 'https://x' },
    { name: '红果短剧', artistName: 'ByteDance', genres: [{ name: '娱乐' }], url: 'https://apps.apple.com/cn/app/id2' },
  ] } };
  const rows = normalizeAppStore(json);
  assert.equal(rows.length, 2, '空名字剔除');
  assert.deepEqual(rows.map((r) => r.rank), [1, 2], 'rank 连续');
  assert.equal(rows[0].genres[0], '购物');
});

t('★ RETRY_DELAYS：App Store 端点偶发 502，必须有 ≥3 次重试', () => {
  assert.ok(RETRY_DELAYS.length >= 3, `重试次数 ${RETRY_DELAYS.length} 少于 3`);
  assert.ok(RETRY_DELAYS.every((d) => d > 0), '退避必须为正');
});

t('flattenAppStore：名称/开发者/分类/链接都在', () => {
  const rows = flattenAppStore({ items: [{ rank: 1, name: 'A', developer: 'D', genres: ['购物'], url: 'u' }] });
  assert.equal(rows[0].name, 'A');
  assert.equal(rows[0].developer, 'D');
  assert.deepEqual(rows[0].genres, ['购物']);
});

/* ---------------- Terminal-Bench ---------------- */

t('★ parseTbenchHtml：RSC flight payload（双重转义）能解析出 agent/score/trials', () => {
  // Real shape: the flight parameter is a **JS string literal**, whose content
  // is the JSON text -- so the page shows \" (two layers), not \\\" (three layers).
  const flightText =
    '{"rows":' +
    JSON.stringify([
      { rank: 1, metadata: { agent_display: { label: 'Claude Code' }, model_display: { label: 'Opus 5.5' }, agent_org: { label: 'Anthropic' }, date: '2026-09-22' }, metrics: { accuracy: 64.85, n_trials: 330 } },
      { rank: 2, metadata: { agent_display: { label: 'Codex' }, model_display: { label: 'GPT-6' }, agent_org: { label: 'OpenAI' } }, metrics: { accuracy: 61.2, n_trials: 200 } },
    ]) +
    '}';
  const html = `<script>self.__next_f.push([1,${JSON.stringify(flightText)}])</script>`;
  const rows = parseTbenchHtml(html);
  assert.ok(rows, '应能解析');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].agent, 'Claude Code');
  assert.equal(rows[0].model, 'Opus 5.5');
  assert.equal(rows[0].score, 64.85, 'accuracy 已是百分数，不乘 100');
  assert.equal(rows[0].trials, 330);
});

t('★ parseTbenchHtml：页面结构变化时返回 null（调用方据此保留旧快照）', () => {
  assert.equal(parseTbenchHtml('<html>no data here</html>'), null);
  assert.equal(parseTbenchHtml('<script>self.__next_f.push([1,"x"])</script>'), null, '有 flight 但没有 rows');
  assert.equal(parseTbenchHtml(''), null);
});

t('parseTbenchHtml：没有 accuracy 的行剔除', () => {
  const flightText = '{"rows":' + JSON.stringify([{ rank: 1, metadata: { agent_display: { label: 'A' } }, metrics: {} }]) + '}';
  const html = `<script>self.__next_f.push([1,${JSON.stringify(flightText)}])</script>`;
  assert.deepEqual(parseTbenchHtml(html), []);
});

/* ---------------- Product Hunt ---------------- */

t('★ parseProductHunt：tagline 取 content 第一个 <p>，作者/时间/链接都在', () => {
  const xml = `<feed><entry>
    <id>tag:www.producthunt.com,2005:Post/1</id>
    <published>2026-10-27T23:46:15-07:00</published>
    <link rel="alternate" type="text/html" href="https://www.producthunt.com/products/opera"/>
    <title>WebAI by Opera</title>
    <content type="html">&lt;p&gt;Let websites use AI running on your computer&lt;/p&gt;&lt;p&gt;&lt;a href="x"&gt;Discussion&lt;/a&gt;&lt;/p&gt;</content>
    <author><name>Zac Zuo</name></author>
  </entry></feed>`;
  const rows = parseProductHunt(xml);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, 'WebAI by Opera');
  assert.equal(rows[0].tagline, 'Let websites use AI running on your computer', '只取第一段，不带 Discussion');
  assert.equal(rows[0].author, 'Zac Zuo');
  assert.ok(rows[0].url.startsWith('https://www.producthunt.com/'));
});

t('parseProductHunt：缺 title/link 的条目剔除；空输入不炸', () => {
  assert.deepEqual(parseProductHunt('<feed></feed>'), []);
  const rows = parseProductHunt('<feed><entry><title>只有标题</title></entry></feed>');
  assert.deepEqual(rows, [], '没有 link 的条目不该进榜');
});

t('flattenProductHunt：忠实转述，不编造热度数字', () => {
  const rows = flattenProductHunt({ items: [{ title: 'P', url: 'u', tagline: 't', author: 'a' }] });
  assert.equal(rows[0].title, 'P');
  assert.equal(rows[0].rank, 1);
  assert.ok(!('votes' in rows[0]), '不该凭空补一个 votes 字段');
});

/* ---------------- Gates ---------------- */

t('★ snap:fast/slow/all 走容错 runner（失败不再用 && 中断后续榜单）', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
  assert.match(pkg.scripts['snap:fast'], /run-snapshots\.mjs fast/);
  assert.match(pkg.scripts['snap:slow'], /run-snapshots\.mjs slow/);
  assert.match(pkg.scripts['snap:all'], /run-snapshots\.mjs all/);
});

t('★ 五个新抓取脚本都有直跑守卫（import 不产生网络副作用）', () => {
  for (const f of ['fetch-lmarena.mjs', 'fetch-wiki-top.mjs', 'fetch-appstore.mjs', 'fetch-tbench.mjs', 'fetch-producthunt.mjs']) {
    assert.match(readFileSync(new URL(`../../../scripts/${f}`, import.meta.url), 'utf8'), /if \(isMain\)/, `${f} 缺直跑守卫`);
  }
});

console.log(`\n  通过 ${pass} 失败 ${process.exitCode ? 1 : 0}\n`);
