/**
 * Pure-logic tests for trend.js.
 *
 * Why only these functions are tested: the rest of trend.js is "fetch data + stuff it into the DOM",
 * while the two pieces that can truly **fail silently with wrong values** are these --
 *   1. the hand-written YAML subset parser (if upstream's format changes it may parse a wrong value instead of erroring)
 *   2. eval-row field extraction and the "take the highest score per model" merge rule
 * So the tests concentrate on these two, using **real upstream response fragments** as fixtures (not made-up samples).
 *
 * Uses a real polyglot_leaderboard.yml fragment: the first 3 elements (including indentation and mixed types).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseFlatYamlList, bestAiderRows, normalizeEval, compact, num, esc, rankBadge, bar,
  normalizePaper, rankPapers, rankRepos, flattenModelsDev, fmtCost,
  rankSweBench, sweBoardNames, applyBoardState,
  cardList,
  openrouterBoard, openrouterNames, openrouterLabel, attachPanel,
  growthPct, rankClimbing, rankAuthors, rankPerformance, rankApps, flattenMedia,
  fetchAllEvalPages, evalBackoffMs, evalRetryWaitMs, EVAL_FETCH,
  parseGhTrending, isAiRepo, isAiText, flattenGhTrending, flattenOrCatalog,
  flattenAiNews, flattenHotList, HOT_LIST_KEYS, snapCacheBust,
  BOARD_IDS, BOARD_ORDER, BOARD_TAGS, BOARD_ICONS, boardFromHash, boardVisible, initialBoard,
  mountBoard,
} from './trend.js';
import { ICONS } from './ui.js';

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

/** Async version of t(): fetch pacing (backoff/retry) must actually be awaited to verify; counting and reporting share one path */
const ta = async (name, fn) => {
  try {
    await fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
};

console.log('\ntrend.js 纯逻辑测试');

/* ---------------- YAML subset parsing ---------------- */

// From https://raw.githubusercontent.com/Aider-AI/aider/main/aider/website/_data/polyglot_leaderboard.yml
// -- a real fragment (measured 2026-09), keeping original indentation and value shapes.
const REAL_YAML = `- dirname: 2025-02-25-20-23-07--gemini-pro
  test_cases: 225
  model: Gemini 2.0 Pro exp-02-05
  edit_format: whole
  commit_hash: 2fccd47
  pass_rate_1: 20.4
  pass_rate_2: 35.6
  pass_num_1: 46
  pass_num_2: 80
  percent_cases_well_formed: 100.0
  error_outputs: 430
  num_malformed_responses: 0
  user_asks: 13
  lazy_comments: 0
  total_tests: 225
  total_cost: 0.0000
  date: 2025-02-25
- dirname: 2025-02-25-20-23-07--o3-mini
  test_cases: 225
  model: o3-mini (high)
  edit_format: diff
  pass_rate_1: 15.1
  pass_rate_2: 61.2
  total_cost: 0.8300
  date: 2025-02-25
# 注释行应被忽略
- dirname: 2025-02-25-20-23-07--deepseek
  model: DeepSeek R1 (via openrouter)
  pass_rate_2: 41.5
  date: 2025-02-26`;

t('解析出正确的元素个数（忽略注释与空行）', () => {
  const items = parseFlatYamlList(REAL_YAML);
  assert.equal(items.length, 3);
});

t('解析出正确的键值（字符串 / 数字 / 带括号与空格的模型名）', () => {
  const [a] = parseFlatYamlList(REAL_YAML);
  assert.equal(a.model, 'Gemini 2.0 Pro exp-02-05');
  assert.equal(a.pass_rate_2, 35.6);
  assert.equal(a.edit_format, 'whole');
  assert.equal(a.date, '2025-02-25'); // Dates stay strings; **no** Date parsing
  assert.equal(a.total_cost, 0);
});

t('去掉引号、识别 null / 布尔', () => {
  const items = parseFlatYamlList(`- a: "带: 冒号的值"\n  b: 'single'\n  c: ~\n  d: null\n  e: true\n  f: 42`);
  assert.deepEqual(items[0], { a: '带: 冒号的值', b: 'single', c: null, d: null, e: true, f: 42 });
});

t('空文本 → 空数组（不是抛错）', () => {
  assert.deepEqual(parseFlatYamlList(''), []);
  assert.deepEqual(parseFlatYamlList('\n# 只有注释\n'), []);
});

t('★ 超出子集的嵌套写法必须抛错，而不是猜一个错值', () => {
  assert.throws(() => parseFlatYamlList('- a:\n    b: 1\n'), /超出最小 YAML 子集/);
});

t('顶层不是 "- " 开头的行 → 抛错', () => {
  assert.throws(() => parseFlatYamlList('model: x\n'), /超出最小 YAML 子集/);
});

/* ---------------- Aider board merge rule ---------------- */

t('同一模型的多行取最高 pass_rate_2，并按分数降序', () => {
  const rows = bestAiderRows([
    { model: 'A', pass_rate_2: 10 },
    { model: 'B', pass_rate_2: 50 },
    { model: 'A', pass_rate_2: 30 }, // Higher → should replace 10
    { model: 'A', pass_rate_2: 20 }, // Lower → should be ignored
  ]);
  assert.deepEqual(
    rows.map((r) => [r.model, r.rate]),
    [['B', 50], ['A', 30]]
  );
});

t('缺 model 或缺 pass_rate_2 的行被丢弃（不让 undefined 参与排序）', () => {
  const rows = bestAiderRows([
    { model: '', pass_rate_2: 99 },
    { model: 'C' },
    { model: 'D', pass_rate_2: 'not-a-number' },
    { model: 'E', pass_rate_2: 12 },
  ]);
  assert.deepEqual(rows.map((r) => r.model), ['E']);
});

/* ---------------- Eval row normalization ---------------- */

// Field names and shapes from datasets-server's real response for open-llm-leaderboard/contents
const EVAL_ROW = {
  eval_name: '01-ai_Yi-1.5-34B_bfloat16',
  fullname: '01-ai/Yi-1.5-34B',
  'Average ⬆️': 25.64649419429311,
  IFEval: 28.411725333226947,
  BBH: 30.1,
  'MATH Lvl 5': 12.3,
  GPQA: 4.5,
  'MMLU-PRO': 40.732121749408975,
  '#Params (B)': 34.389,
  // The Model field is heavy HTML and **should not** be used
  Model: '<a target="_blank" href="https://huggingface.co/01-ai/Yi-1.5-34B">…</a>',
};

t('从真实行里取出干净模型名（用 fullname，不用含 HTML 的 Model）', () => {
  const m = normalizeEval(EVAL_ROW);
  assert.equal(m.model, '01-ai/Yi-1.5-34B');
  assert.ok(!m.model.includes('<a'), '模型名里不该带 HTML');
  assert.equal(m.score, EVAL_ROW['Average ⬆️']);
  assert.equal(m.params, 34.389);
});

t('分数缺失的行返回 null（空值不参与排名）', () => {
  assert.equal(normalizeEval({ fullname: 'x/y' }), null);
  assert.equal(normalizeEval({ fullname: '', 'Average ⬆️': 50 }), null);
  assert.equal(normalizeEval({ fullname: 'x/y', 'Average ⬆️': 'abc' }), null);
});

t('某项子分数缺失时是 null，不是 NaN/0（避免把缺失画成 0 分）', () => {
  const m = normalizeEval({ fullname: 'x/y', 'Average ⬆️': 10, IFEval: 20 });
  assert.equal(m.ifeval, 20);
  assert.equal(m.bbh, null);
  assert.equal(m.gpqa, null);
});

/* ---------------- Display helpers ---------------- */

t('compact：千/百万缩写，边界正确', () => {
  assert.equal(compact(999), '999');
  assert.equal(compact(1500), '1.5k');
  assert.equal(compact(12345), '12k');
  assert.equal(compact(2500000), '2.5M');
  assert.equal(compact('abc'), null);
});

t('num：非数字返回 null（调用方据此显示 —）', () => {
  assert.equal(num('abc'), null);
  assert.equal(num(undefined), null);
  assert.equal(num(1.2345, 1), '1.2');
});

t('esc：上游文本里的尖括号/引号必须转义（模型名可能带奇怪字符）', () => {
  const out = esc('<img src=x onerror=alert(1)>');
  assert.ok(!out.includes('<img'), '未转义 —— 会把上游文本当 HTML 执行');
  assert.ok(out.includes('&lt;img'));
  assert.equal(esc(`a"b'c`), 'a&quot;b&#39;c');
});

/* ---------------- Rank badges and bar charts ---------------- */

t('rankBadge：前三名带奖牌 class，其余只有序号', () => {
  assert.equal(rankBadge(1), '<span class="rank r1">1</span>');
  assert.equal(rankBadge(3), '<span class="rank r3">3</span>');
  assert.equal(rankBadge(4), '<span class="rank">4</span>');
});

t('bar：宽度相对本批最大值，且缺失/零值不会算成 NaN%', () => {
  assert.match(bar(50, 100), /--w:50\.0%/);
  assert.match(bar(100, 100), /--w:100\.0%/);
  // When the max is missing or 0 it should not draw (otherwise widths compute to Infinity/NaN)
  assert.equal(bar(5, 0), '');
  assert.equal(bar(5, null), '');
  assert.equal(bar('abc', 10), '');
  // Tiny values still need a visible bar, hence the 2% floor
  assert.match(bar(0.1, 100), /--w:2\.0%/);
});

/* ---------------- Filtering / sorting (applyBoardState) ---------------- */

const BS_ROWS = [
  { name: 'B', task: 'text', score: 10 },
  { name: 'A', task: 'image', score: 30 },
  { name: 'C', task: 'text', score: null }, // Empty value
  { name: 'D', task: 'image', score: 20 },
];
const BS_COLS = [
  { label: '名', field: 'name', cell: (r) => r.name },
  { label: '任务', field: 'task', cell: (r) => r.task },
  { label: '分', field: 'score', num: true, cell: (r) => r.score },
];

t('applyBoardState：按数值降序', () => {
  const out = applyBoardState(BS_ROWS, BS_COLS, { sort: { index: 2, dir: 'desc' } });
  assert.deepEqual(out.map((r) => r.name), ['A', 'D', 'B', 'C']);
});

t('★ applyBoardState：空值恒排最后，**升序也不例外**', () => {
  // If ascending ignores empty values, C(empty) would jump to the top and readers would see a fake board made of empty values
  const asc = applyBoardState(BS_ROWS, BS_COLS, { sort: { index: 2, dir: 'asc' } });
  assert.deepEqual(asc.map((r) => r.name), ['B', 'D', 'A', 'C'], '升序时空值没有排在最后');
  const desc = applyBoardState(BS_ROWS, BS_COLS, { sort: { index: 2, dir: 'desc' } });
  assert.equal(desc[desc.length - 1].name, 'C', '降序时空值没有排在最后');
});

t('applyBoardState：分组过滤', () => {
  const out = applyBoardState(BS_ROWS, BS_COLS, { group: 'image' }, { groupField: 'task' });
  assert.deepEqual(out.map((r) => r.name).sort(), ['A', 'D']);
  // '*' means no filtering
  assert.equal(applyBoardState(BS_ROWS, BS_COLS, { group: '*' }, { groupField: 'task' }).length, 4);
});

t('applyBoardState：文本搜索（大小写不敏感，只看指定字段）', () => {
  const out = applyBoardState(BS_ROWS, BS_COLS, { q: 'a' }, { searchFields: ['name'] });
  assert.deepEqual(out.map((r) => r.name), ['A']);
  const none = applyBoardState(BS_ROWS, BS_COLS, { q: 'text' }, { searchFields: ['name'] });
  assert.equal(none.length, 0, '搜索不该越过 searchFields 去看别的字段');
});

t('applyBoardState：分组 + 搜索 + 排序可叠加', () => {
  const out = applyBoardState(BS_ROWS, BS_COLS, { group: 'image', q: 'd', sort: { index: 2, dir: 'asc' } }, { groupField: 'task', searchFields: ['name'] });
  assert.deepEqual(out.map((r) => r.name), ['D']);
});

t('applyBoardState：不改原数组（排序是拷贝）', () => {
  const before = BS_ROWS.map((r) => r.name);
  applyBoardState(BS_ROWS, BS_COLS, { sort: { index: 2, dir: 'desc' } });
  assert.deepEqual(BS_ROWS.map((r) => r.name), before, '原数组被排序污染了');
});

t('applyBoardState：空输入与无效 sort 不炸', () => {
  assert.deepEqual(applyBoardState(null, BS_COLS, {}), []);
  assert.deepEqual(applyBoardState([], BS_COLS, { sort: { index: 9, dir: 'desc' } }), []);
  assert.equal(applyBoardState(BS_ROWS, BS_COLS, {}).length, 4);
});

/* ---------------- Daily papers ---------------- */

t('normalizePaper：从 {paper:{…}} 里取出标题/点赞/日期', () => {
  const r = normalizePaper({
    paper: { id: '2609.12345', title: 'A Paper', upvotes: 42, publishedAt: '2026-09-21T00:00:00.000Z' },
    publishedAt: '2026-09-21T00:00:00.000Z',
  });
  assert.equal(r.title, 'A Paper');
  assert.equal(r.votes, 42);
  assert.equal(r.date, '2026-09-21'); // Keep only down to the day
  assert.equal(normalizePaper({ paper: {} }), null); // Drop entries with no title
});

t('rankPapers：按点赞降序，同一标题去重', () => {
  const rows = rankPapers([
    { paper: { title: 'B', upvotes: 5 } },
    { paper: { title: 'A', upvotes: 9 } },
    { paper: { title: 'B', upvotes: 1 } }, // Duplicate titles
  ]);
  assert.deepEqual(rows.map((r) => r.title), ['A', 'B']);
});

/* ---------------- GitHub repo board ---------------- */

t('rankRepos：有当期增量就按增量排，否则退回总星标', () => {
  const withGain = rankRepos(
    [
      { full_name: 'a/x', stargazers_count: 90000, html_url: 'u', description: '' },
      { full_name: 'b/y', stargazers_count: 100, html_url: 'u', description: '' },
    ],
    'stargazers_count'
  );
  // This test's key is total stars, so sort by total stars
  assert.deepEqual(withGain.map((r) => r.full_name), ['a/x', 'b/y']);
});

t('rankRepos：缺 full_name 的条目被丢弃（不让 undefined 进榜）', () => {
  const rows = rankRepos([{ stargazers_count: 5 }, { full_name: 'ok/r', stargazers_count: 1, html_url: 'u' }], 'stargazers_count');
  assert.deepEqual(rows.map((r) => r.full_name), ['ok/r']);
});

/* ---------------- Flattening models.dev ---------------- */

t('flattenModelsDev：把 provider→models 嵌套摊平，并按发布日期降序', () => {
  const rows = flattenModelsDev({
    prov1: { name: 'Prov One', models: { 'x/old': { id: 'x/old', name: 'Old', release_date: '2024-01-01' } } },
    prov2: { name: 'Prov Two', models: { 'y/new': { id: 'y/new', name: 'New', release_date: '2026-05-01', limit: { context: 1000000 }, cost: { input: 1.4, output: 4.4 } } } },
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, 'New'); // Newest first
  assert.equal(rows[0].provider, 'Prov Two');
  assert.equal(rows[0].context, 1000000);
  assert.equal(rows[0].costIn, 1.4);
});

t('flattenModelsDev：没有发布日期的排到最后（不是被当成 1970 排到最前）', () => {
  const rows = flattenModelsDev({
    p: { name: 'P', models: {
      a: { id: 'a', name: 'NoDate' },
      b: { id: 'b', name: 'Dated', release_date: '2025-01-01' },
    } },
  });
  assert.deepEqual(rows.map((r) => r.name), ['Dated', 'NoDate']);
});

t('flattenModelsDev：空输入不炸', () => {
  assert.deepEqual(flattenModelsDev({}), []);
  assert.deepEqual(flattenModelsDev(null), []);
});

t('fmtCost：免费写"免费"，缺失写 —，不堆小数', () => {
  assert.equal(fmtCost(0), '免费');
  assert.equal(fmtCost(NaN), '—');
  assert.equal(fmtCost(0.26), '$0.26');
  assert.equal(fmtCost(4.44), '$4.4');
});

/* ---------------- SWE-bench ---------------- */

// Shapes from swe-bench.github.io/data/leaderboards.json's real response (measured 2026-09)
const SWE_REAL = [
  {
    name: 'Verified',
    results: [
      { model_display: 'Claude 4.5 Opus', resolved: 79.2, date: '2025-12-05', model_org: 'Anthropic', cost: null },
      { model_display: 'Claude 4.5 Opus', resolved: 75.0, date: '2025-11-01', model_org: 'Anthropic' }, // An earlier, lower submission of the same model
      { model_display: 'Doubao-Seed-Code', resolved: 78.8, date: '2025-09-28', model_org: 'ByteDance' },
      { model_display: 'No Score Model', resolved: null }, // No score → drop
      { model_display: 'Claude 4 Sonnet', resolved: 76.8, date: '2025-08-04', model_org: 'Anthropic', cost: 120.5 },
      { agent: 'Only Agent No Model', resolved: 50.0, date: '2025-07-01' }, // No model_display → fall back to agent
    ],
  },
  { name: 'Lite', results: [{ model_display: 'X', resolved: 60.33, date: '2025-01-01' }] },
];

t('★ SWE-bench 的 resolved 直接当百分数用，**不乘 100**', () => {
  // Measured: the official maximum resolved is 79.2 (not 0.792), so it must never be ×100 here
  const rows = rankSweBench(SWE_REAL, 'Verified');
  assert.equal(rows[0].score, 79.2, 'resolved 被换算过了');
  assert.ok(rows.every((r) => r.score >= 0 && r.score <= 100), '有超出 0-100 的解决率');
  // The page writes `num(r.score,1)+'%'`, i.e. 79.2% not 7920%
  assert.equal(`${rows[0].score}%`, '79.2%');
});

t('rankSweBench：同模型取最高分，并按解决率降序', () => {
  const rows = rankSweBench(SWE_REAL, 'Verified');
  const opus = rows.find((r) => r.model === 'Claude 4.5 Opus');
  assert.equal(opus.score, 79.2, '没有取到该模型的最高分（去重逻辑错）');
  assert.deepEqual(
    rows.map((r) => r.model),
    ['Claude 4.5 Opus', 'Doubao-Seed-Code', 'Claude 4 Sonnet', 'Only Agent No Model']
  );
});

t('rankSweBench：无成绩的条目被丢弃（不参与排名）', () => {
  const rows = rankSweBench(SWE_REAL, 'Verified');
  assert.ok(!rows.some((r) => r.model === 'No Score Model'));
});

t('★ rankSweBench：cost 为 null 时是 null，不是 0（同类强制转换坑）', () => {
  const rows = rankSweBench(
    [{ name: 'V', results: [{ model_display: 'A', resolved: 10, cost: null }, { model_display: 'B', resolved: 5, cost: 120.5 }] }],
    'V'
  );
  assert.equal(rows.find((r) => r.model === 'A').cost, null, 'null 的 cost 被转成了 0');
  assert.equal(rows.find((r) => r.model === 'B').cost, 120.5);
});

t('rankSweBench：没有 model_display 时用 agent 兜底', () => {
  const rows = rankSweBench(SWE_REAL, 'Verified');
  assert.ok(rows.some((r) => r.model === 'Only Agent No Model'));
});

t('rankSweBench：指定不存在的子榜时回落到第一个（不返回空）', () => {
  const rows = rankSweBench(SWE_REAL, 'NoSuchBoard');
  assert.ok(rows.length > 0);
});

t('rankSweBench：空输入不炸', () => {
  assert.deepEqual(rankSweBench([], 'Verified'), []);
  assert.deepEqual(rankSweBench(null), []);
  assert.deepEqual(rankSweBench([{ name: 'X' }], 'X'), []); // No results
});

t('sweBoardNames：只取名字，过滤空值', () => {
  assert.deepEqual(sweBoardNames(SWE_REAL), ['Verified', 'Lite']);
  assert.deepEqual(sweBoardNames(null), []);
});

/* ---------------- Board list (first N rows) ---------------- */

const CARD_ROWS = [
  { __rank: 1, model: 'A/big', score: 79.2 },
  { __rank: 2, model: '<img src=x>', score: 50 },
];

t('cardList：有地址的行是整行 <a>（新标签、rel 齐全），带名次', () => {
  const html = cardList(CARD_ROWS, {
    title: (r) => esc(r.model),
    value: (r) => `${r.score}%`,
    meta: (r) => `<span class="tag">x</span>`,
    link: (r) => `https://example.com/${r.model}`,
  });
  assert.equal((html.match(/<a class="li"/g) || []).length, 2);
  assert.equal((html.match(/target="_blank"/g) || []).length, 2);
  assert.equal((html.match(/rel="noopener noreferrer"/g) || []).length, 2);
  assert.match(html, /class="rank r1"/, '名次没进列表行');
});

t('★ cardList：没有地址的行不产出 <a>（不可点的行不该看着可点）', () => {
  // 5 boards have no link at all (aider / newmodels / swebench / orAuthors / orPerf)
  const noLink = cardList(CARD_ROWS, { title: (r) => esc(r.model), value: (r) => `${r.score}%` });
  assert.ok(!noLink.includes('<a '), '没有 link 却产出了链接');
  assert.equal((noLink.match(/<span class="li"/g) || []).length, 2);

  // ★ Decided per row: when link exists but **this row** yields an empty value, it must still fall back to non-clickable --
  //   `orApps` provides exactly `link: (r) => r.url`, and some rows' url is empty.
  //   Deciding per board would produce `<a href="">`, and a click jumps back to the current page.
  const perRow = cardList(CARD_ROWS, {
    title: (r) => esc(r.model),
    link: (r) => (r.__rank === 1 ? 'https://example.com/a' : ''),
  });
  assert.equal((perRow.match(/<a class="li"/g) || []).length, 1, '空 url 的行不该产出链接');
  assert.equal((perRow.match(/<span class="li"/g) || []).length, 1);
  assert.ok(!perRow.includes('href=""'), '产出了空 href');
});

t('★ cardList：地址进的是属性位，必须转义（带引号的 url 会闭合属性）', () => {
  const html = cardList([{ __rank: 1, name: 'X' }], {
    title: (r) => esc(r.name),
    link: () => 'https://x/?a="><img src=x>',
  });
  assert.ok(!html.includes('<img'), '地址里的 HTML 被当结构执行了');
  assert.ok(html.includes('&quot;'), '引号没被转义');
});

t('★ cardList：整行链接里不再套一层 <a>（本站踩过 <a> 套 <a> 撑坏版面）', () => {
  const html = cardList(CARD_ROWS, {
    title: (r) => esc(r.model),
    link: (r) => `https://example.com/${r.model}`,
  });
  // Exactly one <a> per row: the row itself. title / value / meta must never produce <a>
  assert.equal((html.match(/<a /g) || []).length, CARD_ROWS.length);
});

t('★ cardList：标题必须由调用方转义 —— 不转义的 HTML 会被当结构执行', () => {
  // The second row's model is <img src=x>; callers should wrap it in esc()
  const html = cardList(CARD_ROWS, { title: (r) => esc(r.model), value: () => '', meta: () => '' });
  assert.ok(!html.includes('<img'), '列表里出现了未转义的 HTML');
  assert.ok(html.includes('&lt;img'));
});

t('cardList：空数据给一句空态，不是空白', () => {
  assert.match(cardList([], { title: () => '', value: () => '', meta: () => '' }), /没有数据/);
});

/* ---------------- OpenRouter usage board ---------------- */

/**
 * The fixture copies the real row shape (field names match measurements; see docs/trend-sources.md):
 * standard / batch / free of the same model are **three rows**, and dates are `YYYY-MM-DD 00:00:00`.
 */
const OR_ROWS = [
  // Latest day D2
  { date: '2026-09-29 00:00:00', model_permaslug: 'openai/gpt-5-20260901', variant: 'standard', rankingMetricValue: 1000, count: 10 },
  { date: '2026-09-29 00:00:00', model_permaslug: 'openai/gpt-5-20260901', variant: 'batch', rankingMetricValue: 500, count: 5 },
  { date: '2026-09-29 00:00:00', model_permaslug: 'openai/gpt-5-20260901', variant: 'free', rankingMetricValue: 100, count: 3 },
  { date: '2026-09-29 00:00:00', model_permaslug: 'z-ai/glm-5-20260801', variant: 'standard', rankingMetricValue: 800, count: 7 },
  { date: '2026-09-29 00:00:00', model_permaslug: '', variant: 'standard', rankingMetricValue: 999, count: 1 }, // An empty slug that really exists in the data
  // Previous day D1: should not enter the board
  { date: '2026-09-28 00:00:00', model_permaslug: 'openai/gpt-5-20260901', variant: 'standard', rankingMetricValue: 77777, count: 999 },
];

t('★ openrouterBoard：只用最新一天的数据（旧日期不能混进来）', () => {
  const { rows, date, total } = openrouterBoard(OR_ROWS);
  assert.equal(date, '2026-09-29 00:00:00');
  assert.equal(total, 2400, `总量应为 1000+500+100+800，实得 ${total}`);
  assert.equal(rows.length, 2, '应当是 2 个模型（空 slug 那行不算）');
  // 77777 belongs to the previous day: seeing it on any row means the window isn't clamped
  assert.ok(!rows.some((r) => r.tokens === 77777), '混进了旧日期的用量');
});

t('★ openrouterBoard：同一模型的 standard/batch/free 合并成一行（否则榜上会出现带 (batch) 的三份）', () => {
  const { rows } = openrouterBoard(OR_ROWS);
  const gpt = rows.find((r) => r.key === 'openai/gpt-5-20260901');
  assert.ok(gpt, '没找到合并后的模型');
  assert.equal(gpt.tokens, 1000 + 500 + 100, '三个变体的 tokens 应当相加');
  assert.equal(gpt.requests, 10 + 5 + 3, '请求数也应当相加');
  assert.equal(rows.length, 2, '合并后不该有三行同模型的条目');
});

t('★ openrouterBoard：占比按合并后的总量算，且降序', () => {
  const { rows, total } = openrouterBoard(OR_ROWS);
  assert.equal(rows[0].key, 'openai/gpt-5-20260901', '用量最高的排最前');
  assert.ok(Math.abs(rows[0].share - (1600 / total) * 100) < 1e-9, "GPT-5 那一行占 1600/2400");
  const sum = rows.reduce((a, r) => a + r.share, 0);
  assert.ok(Math.abs(sum - 100) < 1e-9, `占比之和应为 100，实得 ${sum}`);
});

t('openrouterBoard：空输入 / 非数组都抛错，不静默返回空榜', () => {
  assert.throws(() => openrouterBoard([]), /没有解析出/);
  assert.throws(() => openrouterBoard(null), /没有解析出/);
  assert.throws(() => openrouterBoard([{ date: '2026-01-01', model_permaslug: '' }]), /没有解析出/);
});

const OR_MODELS = {
  data: [
    { id: 'openai/gpt-5-20260901', name: 'OpenAI: GPT-5', canonical_slug: 'openai/gpt-5-20260901' },
    { id: 'z-ai/glm-5', name: 'Z.ai: GLM 5 (batch)', canonical_slug: 'z-ai/glm-5-20260801' },
    { id: 'qwen/qwen3-8b', name: 'Qwen: Qwen3 8B', canonical_slug: 'qwen/qwen3-8b-20260101' },
  ],
};

t('★ openrouterNames：id 精确命中优先，其次 canonical_slug', () => {
  const nameOf = openrouterNames(OR_MODELS.data);
  assert.equal(nameOf('openai/gpt-5-20260901'), 'OpenAI: GPT-5');
  // The usage row gives z-ai/glm-5-20260801; the catalog id is z-ai/glm-5 and the canonical is the long one
  assert.equal(nameOf('z-ai/glm-5-20260801'), 'Z.ai: GLM 5 (batch)');
});

t('★ openrouterNames：取不到就返回 null（不编名字）', () => {
  const nameOf = openrouterNames(OR_MODELS.data);
  assert.equal(nameOf('typesafe/jev-1.13-20260917'), null);
  assert.equal(nameOf(''), null);
  assert.equal(openrouterNames(undefined)('anything'), null);
});

t('★ openrouterNames：去日期后缀匹配时优先取非 (batch) 的名字', () => {
  // In real data, a given canonical may have only the (batch) row in the catalog;
  // but if both are present, readers should get the base name, not the batch name
  const both = [
    { id: 'x/m-1', name: 'X: M (batch)', canonical_slug: 'x/m-1-20260101' },
    { id: 'x/m-2', name: 'X: M', canonical_slug: 'x/m-20260101' },
  ];
  assert.equal(openrouterNames(both)('x/m-20260101'), 'X: M');
});

t('★ openrouterLabel：有名字用名字，没名字回落成去日期去厂商的 slug', () => {
  const nameOf = openrouterNames(OR_MODELS.data);
  assert.equal(openrouterLabel('openai/gpt-5-20260901', nameOf), 'OpenAI: GPT-5');
  // When no name can be found, at least don't dump the `vendor/` prefix and date on the reader
  assert.equal(openrouterLabel('typesafe/jev-1.13-20260917', nameOf), 'jev-1.13');
});


/* ---------------- OpenRouter's four boards ---------------- */

t('★ growthPct：climbing 是百分数、breakouts 是比率（同一接口里两种单位）', () => {
  // Measured: climbing gives 359.85 (= +359.85%), breakouts gives 3.57 (= +357%).
  // Not distinguishing them would push the whole breakouts board to the bottom of the climbing board, with no page error.
  assert.equal(growthPct(359.85, 'climbing'), 359.85);
  assert.equal(growthPct(3.57, 'breakouts'), 357);
  assert.ok(Math.abs(growthPct(0.65, 'breakouts') - 65) < 1e-9);
  assert.equal(growthPct(null, 'climbing'), null);
  assert.equal(growthPct('abc', 'breakouts'), null);
});

t('★ rankClimbing：按增幅降序（上游给的数组不是排好的）', () => {
  const rows = rankClimbing(
    [
      { variantPermaslug: 'a/x', weeklyTokens: 100, prevWeeklyTokens: 10, changePercent: 10 },
      { variantPermaslug: 'b/y', weeklyTokens: 200, prevWeeklyTokens: 1, changePercent: 50 },
    ],
    'climbing'
  );
  assert.deepEqual(rows.map((r) => r.slug), ['b/y', 'a/x']);
  assert.equal(rows[0].growth, 50);
});

t('rankClimbing：空 slug / 无用量 / 无增幅的行被丢掉', () => {
  const rows = rankClimbing(
    [
      { variantPermaslug: '', weeklyTokens: 100, changePercent: 9 },
      { variantPermaslug: 'a/x', weeklyTokens: 0, changePercent: 9 },
      { variantPermaslug: 'b/y', weeklyTokens: 5, changePercent: null },
      { variantPermaslug: 'c/z', weeklyTokens: 5, changePercent: 1 },
    ],
    'climbing'
  );
  assert.deepEqual(rows.map((r) => r.slug), ['c/z']);
  assert.deepEqual(rankClimbing(null, 'climbing'), []);
});

t('★ rankAuthors：share 是比例、changePercent 是比率（与 climbing 又不同）', () => {
  const rows = rankAuthors([
    { author: 'deepseek', weeklyTokens: 100, share: 0.2272, changePercent: 0.0289 },
    { author: 'openai', weeklyTokens: 50, share: 0.1, changePercent: -0.5 },
  ]);
  assert.equal(rows[0].author, 'deepseek', '按用量降序');
  assert.ok(Math.abs(rows[0].share - 22.72) < 1e-9, 'share 要转成百分数');
  assert.ok(Math.abs(rows[0].growth - 2.89) < 1e-9, 'changePercent 是比率 → 2.89%');
  assert.ok(rows[1].growth < 0);
});

t('★ rankPerformance：延迟越小越前、吞吐越大越前（两个视角方向相反）', () => {
  const data = [
    { slug: 'a', name: 'A', request_count: 10, p50_latency: 900, p50_throughput: 20 },
    { slug: 'b', name: 'B', request_count: 20, p50_latency: 200, p50_throughput: 80 },
  ];
  assert.deepEqual(rankPerformance(data, 'latency').map((r) => r.slug), ['b', 'a']);
  assert.deepEqual(rankPerformance(data, 'throughput').map((r) => r.slug), ['b', 'a']);
  // Constructed the other way around: high latency but also high throughput, so the two views should give different orders
  const data2 = [
    { slug: 'fast', p50_latency: 100, p50_throughput: 10 },
    { slug: 'big', p50_latency: 5000, p50_throughput: 900 },
  ];
  assert.equal(rankPerformance(data2, 'latency')[0].slug, 'fast');
  assert.equal(rankPerformance(data2, 'throughput')[0].slug, 'big');
});

t('rankPerformance：缺失的延迟/吞吐是 null，不是 0（否则会排到榜首）', () => {
  const rows = rankPerformance([{ slug: 'a', p50_latency: null, p50_throughput: undefined }], 'latency');
  assert.equal(rows[0].latency, null);
  assert.equal(rows[0].throughput, null);
});

t('rankApps：按 token 降序，取 app.title 与链接', () => {
  const rows = rankApps([
    { app: { title: 'X', slug: 'x', origin_url: 'https://x' }, total_tokens: '100', total_requests: 5 },
    { app: { title: 'Y', slug: 'y' }, total_tokens: '900', total_requests: 1 },
  ]);
  assert.deepEqual(rows.map((r) => r.title), ['Y', 'X']);
  assert.equal(rows[1].url, 'https://x');
});

t('★ flattenMedia：video/stt 多套一层 data.data（按同一种形状解析只会出一行）', () => {
  const inner = { data: [{ x: '2026-09-28', ys: { 'a/one': 5, 'b/two': 9, Others: 100 } }] };
  // Image is {data:[…]}, video/speech are {data:{data:[…]}}
  assert.deepEqual(flattenMedia({ data: inner.data }).map((r) => r.slug), ['b/two', 'a/one']);
  assert.deepEqual(flattenMedia(inner).map((r) => r.slug), ['b/two', 'a/one']);
});

t('flattenMedia：Others 是合计桶、不是模型，且取最后一个时间点', () => {
  const rows = flattenMedia({
    data: [
      { x: 'd1', ys: { 'a/one': 1 } },
      { x: 'd2', ys: { 'a/one': 7, Others: 99 } },
    ],
  });
  assert.deepEqual(rows.map((r) => r.slug), ['a/one']);
  assert.equal(rows[0].value, 7, '应当取最后一个点');
  assert.equal(rows[0].at, 'd2');
});

t('flattenMedia：空输入不炸', () => {
  assert.deepEqual(flattenMedia(null), []);
  assert.deepEqual(flattenMedia({}), []);
  assert.deepEqual(flattenMedia({ data: [] }), []);
});

/* ---------------- cardList optional fields (real bug reproduced) ---------------- */

/**
 * ★ This group targets a real bug: a board without `cfg.meta` (the removed aaBench) threw
 * `cfg.meta is not a function` during rendering, turning the whole panel into "read failed".
 *
 * The cause was code that looked like a null check but called first: `cfg.value(r) ? … : ''`
 * -- `cfg.meta(r)` ran before the `?`. The detail path (still there then) used
 * `cfg.card.meta ? … : ''` (existence check first), so the two sides disagreed, and "omitting meta"
 * was fine in one place and crashed in the other.
 */
t('★ cardList：没有 meta 时不能抛错（它就是那个真实故障）', () => {
  const html = cardList([{ __rank: 1, name: 'X' }], {
    title: (r) => esc(r.name),
    value: (r) => r.name,
    // Deliberately gives no meta -- exactly what aaBench looked like back then
  });
  assert.ok(html.includes('X'), '列表没渲染出来');
  assert.ok(!html.includes('li-meta'), '没有 meta 就不该产出那块 DOM');
});

t('★ cardList：没有 value 时也不能抛错', () => {
  const html = cardList([{ __rank: 1, name: 'X' }], { title: (r) => esc(r.name) });
  assert.ok(html.includes('X'));
  assert.ok(!html.includes('li-val'));
});

t('cardList：title 是必需的（缺了就该炸，而不是渲染一行空白）', () => {
  assert.throws(() => cardList([{ name: 'X' }], {}), /is not a function/);
});

t('cardList：meta 返回空串时不产出那块 DOM（空标签会占位但没内容）', () => {
  const html = cardList([{ __rank: 1, name: 'X' }], { title: (r) => esc(r.name), meta: () => '' });
  assert.ok(!html.includes('li-meta'));
});

/* ---------------- Panel mounting: the same id must be replaced in place ---------------- */

/**
 * A fake container that's real enough -- implements only the few methods attachPanel uses.
 *
 * Why it's worth these ten-some lines: that bug (switching sub-boards becoming "appending") **only shows up by actually
 * walking through DOM behavior**, and this site's tests don't run a browser. This fake container implements `querySelector` /
 * `appendChild` / `replaceWith` / `children` with real semantics, so
 * "after clicking, the container should hold exactly 1 panel" can be asserted.
 */
function fakeRoot() {
  // Implements only the methods attachPanel uses, with semantics matching the real DOM:
  // `replaceWith` = **the new element takes the old element's place** (the old element is removed).
  const root = {
    _children: [],
    get children() { return this._children; },
    querySelector(sel) {
      const m = /^#(.+)$/.exec(sel);
      return m ? this._children.find((c) => c.id === m[1]) || null : null;
    },
    appendChild(el) { this._children.push(el); return el; },
  };
  // ★ The element's id must be `panel-<id>` (matching `el.id = \`panel-${id}\`` in panel()),
  // otherwise attachPanel's `#panel-<id>` lookup fails and the test "always takes the append branch" while pretending to pass.
  root.newPanel = (id, content = `panel:${id}`) => ({
    id: `panel-${id}`,
    className: 'panel',
    datasetBoard: id,
    innerHTML: content,
    replaceWith(next) {
      const i = root._children.indexOf(this);
      if (i >= 0) root._children[i] = next; // The new element stays where the old one was
    },
  });
  return root;
}

t('★ attachPanel：同 id 再挂一次是**替换**，不是追加（切子榜曾因此看起来没反应）', () => {
  const root = fakeRoot();
  attachPanel(root, root.newPanel('orApps'), 'orApps');
  assert.equal(root.children.length, 1, '第一次挂载后面板数应为 1');

  // Simulates "clicking a sub-board chip": the loader is called again, mounting another panel with the same id
  const next = root.newPanel('orApps');
  next.innerHTML = 'panel:orApps:week';
  attachPanel(root, next, 'orApps');

  assert.equal(root.children.length, 1, '不该出现两个同 id 的面板（旧的那个会留在页面上）');
  assert.equal(root.children[0].innerHTML, 'panel:orApps:week', '应当是新的那份内容');
});

t('★ attachPanel：不同 id 是**追加**（一个页面上可以并排多个面板）', () => {
  const root = fakeRoot();
  attachPanel(root, root.newPanel('a'), 'a');
  attachPanel(root, root.newPanel('b'), 'b');
  assert.equal(root.children.length, 2);
});

t('attachPanel：替换时**保持原来的位置**（否则面板会被挪到列表末尾）', () => {
  const root = fakeRoot();
  attachPanel(root, root.newPanel('a'), 'a');
  attachPanel(root, root.newPanel('b'), 'b');
  attachPanel(root, root.newPanel('a'), 'a'); // Remount a
  assert.deepEqual(root.children.map((c) => c.datasetBoard), ['a', 'b'], 'a 不该被挪到 b 后面');
});

/* ---------------- Source-level gate: the only entry point for panel mounting ---------------- */

/*
 * `panel()` used to call `panelsRoot.appendChild(el)` unconditionally, and the path for **switching sub-boards** is
 * "call the loader again" (chip click → loadOrApps('week')), so every switch **stuffed another panel with the same id**
 * into `#panels`: the old one stays in the DOM showing old data,
 * and the new one sits below. No page error, no exception; readers just feel "clicking does nothing".
 *
 * The three attachPanel tests above watch that function itself; this one watches **its only caller** --
 * if anyone changes `panel()` back to `appendChild`, the whole fix is void while the function tests stay green.
 * So this reads the source directly, pinning "panel() must mount via attachPanel".
 */
t('★ panel() 只能经由 attachPanel 挂载（改回 appendChild 会让切子榜重新变成追加）', () => {
  const src = readFileSync(new URL('./trend.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('function panel({'));
  const end = body.indexOf('\n}\n', body.indexOf('attachPanel(rootFor(id), el, id)'));
  assert.ok(end > 0, '没找到 panel() 的函数体 —— 上面的切片定位已失效，请同步本条');
  const fn = body.slice(0, end);
  // ★ The mount container is `rootFor(id)` (the panel's **topic section** on the flat page), not `panelsRoot` --
  //   the flat site lays panels out by topic section, and `rootFor` falls back to `panelsRoot` when no section is found.
  assert.match(fn, /attachPanel\(rootFor\(id\), el, id\)/, 'panel() 不再经由 attachPanel 挂载');
  // Counter-check: the function body must no longer contain direct element/HTML insertion into the container
  assert.doesNotMatch(
    fn,
    /(panelsRoot|root)\.(appendChild|insertAdjacent|innerHTML)/,
    'panel() 里出现了绕过 attachPanel 的直接挂载'
  );
});

/* ---------------- Source-level gate: the detail layer is gone ---------------- */

/*
 * The eighth round on 2026-10-12 changed "card → open detail overlay" to "list row → straight to the source",
 * so `openDetail` / `detailFromCols` / `detailRow` and the `[data-card]` click binding were all removed,
 * along with `.detail*` in `site.css`.
 *
 * This pins "don't let it grow back": a lone `<dialog id="detail">` and a click binding
 * can each "look like a small feature" and be added back, but then there would be two entry points
 * to the original page (row + overlay), while the overlay's fields and the list row are the same data -- two places to maintain will inevitably drift.
 * If it's really wanted again, that should be an **explicit product decision** with these assertions and the README updated together, not slipped back in.
 */
t('★ 详情层已删除：trend.js 里不该再有 openDetail / detailFromCols / data-card', () => {
  const src = readFileSync(new URL('./trend.js', import.meta.url), 'utf8');
  // Look at **code** only: these names in comments are legitimate (explaining "why this was deleted" should be
  // written in comments), so block comments and whole-line // comments are stripped before asserting.
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /\bopenDetail\b/, 'openDetail 又回来了（列表行已直达来源，不需要浮层）');
  assert.doesNotMatch(code, /\bdetailFromCols\b/, 'detailFromCols 又回来了');
  assert.doesNotMatch(code, /\bdetailRow\b/, 'detailRow 又回来了');
  assert.doesNotMatch(code, /data-card/, 'data-card 点击绑定又回来了（行本身现在带 href）');
  // Counter-check: stripping comments didn't empty the file (if the regex is wrong, the assertions above would "always pass")
  assert.ok(code.includes('export function cardList'), '剥注释后找不到 cardList —— 上面的正则大概写错了');
});

/* ---------------- Eval board fetch pacing (backoff / retry / rate limiting, fetch stubbed) ---------------- */

/*
 * Measured 2026-09-30: datasets-server rate-limits anonymous requests "per second". The old implementation's 8 concurrent
 * bursts across 46 pages hit 429 (locally 46 bursts = 44×200 + 2×429; headless loading of the real page also saw 13/46 pages
 * fail, and even failing to get the first page → the whole panel errors).
 * So the fetch layer became "low concurrency + spaced batches + exponential backoff". This section watches three things:
 *   1. the backoff sequence itself (evalBackoffMs);
 *   2. the production parameters haven't quietly been changed back to "high-concurrency bursts" (EVAL_FETCH);
 *   3. retry behavior: a single 429 on the first page can be recovered, unrecoverable pages count as failed without sinking the whole board.
 * fetch is stubbed and injected delay is 0 -- tests don't hit the network or really wait out backoff (see the FAST policy).
 */

t('evalBackoffMs：指数放大且封顶 5s（800ms → 1.6s → 3.2s → 5s）', () => {
  assert.equal(evalBackoffMs(1), 800);
  assert.equal(evalBackoffMs(2), 1600);
  assert.equal(evalBackoffMs(3), 3200);
  assert.equal(evalBackoffMs(4), 5000, '封顶 5s：再失败的页不值得让访客等更久');
  assert.equal(evalBackoffMs(5), 5000);
  assert.equal(evalBackoffMs(9), 5000);
  assert.equal(evalBackoffMs(2, 100), 200, '基数可注入（测试与 live-check 用）');
});

t('★ evalRetryWaitMs：429 走长退避（等桶回填），其它失败走短退避', () => {
  // 429 means "the bucket was drained", and measured refill takes 60–70s -- second-scale retries just hit it again
  assert.equal(evalRetryWaitMs(429, null, 1), 25000);
  assert.equal(evalRetryWaitMs(429, null, 2), 50000);
  assert.equal(evalRetryWaitMs(429, null, 3), 60000, '封顶 60s');
  // If upstream explicitly says Retry-After, obey upstream, whatever the status code
  assert.equal(evalRetryWaitMs(429, 8000, 1), 8000);
  assert.equal(evalRetryWaitMs(503, 12000, 2), 12000);
  // Normal failures (5xx / network layer status=null): short backoff is enough
  assert.equal(evalRetryWaitMs(503, null, 1), 800);
  assert.equal(evalRetryWaitMs(503, null, 2), 1600);
  assert.equal(evalRetryWaitMs(null, null, 2), 1600, '网络层错误（Failed to fetch）同短退避');
  // The base is injectable: tests and live-check run fast with zero waits
  assert.equal(evalRetryWaitMs(429, null, 1, { rateLimitUnitMs: 0, backoffMs: 0 }), 0);
});

t('★ EVAL_FETCH：线上策略钉在"低并发 + 批间错峰 + 429 长退避"（改回连发就会再撞限流）', () => {
  assert.ok(EVAL_FETCH.batch >= 1 && EVAL_FETCH.batch <= 3, `batch=${EVAL_FETCH.batch}，并发不得超过 3（datasets-server 实测限流）`);
  assert.ok(EVAL_FETCH.batchGapMs >= 500, `batchGapMs=${EVAL_FETCH.batchGapMs}，批间错峰不得低于 500ms`);
  assert.ok(EVAL_FETCH.attempts >= 2, '单页至少重试一次');
  assert.ok(EVAL_FETCH.firstAttempts >= EVAL_FETCH.attempts, '首页尝试次数 ≥ 普通页（它决定总页数）');
  assert.ok(EVAL_FETCH.rateLimitUnitMs >= 20000, `rateLimitUnitMs=${EVAL_FETCH.rateLimitUnitMs}，429 的退避单位不得低于 20s（实测桶回填要 60–70s）`);
});

/** Response stub for datasets-server /rows: total rows, rowsPerPage rows per page, model names carrying the page offset */
const evalPageStub = (offset, { total = 250, rowsPerPage = 2 } = {}) => ({
  ok: true,
  status: 200,
  headers: { get: () => null },
  json: async () => ({
    num_rows_total: total,
    rows: Array.from({ length: rowsPerPage }, (_, i) => ({
      row: { fullname: `org/m${offset}-${i}`, 'Average ⬆️': String(50 + i) },
    })),
  }),
});

const http429 = { ok: false, status: 429, headers: { get: () => null }, json: async () => ({}) };

/** Temporarily swap out global fetch, restore after the run (tests don't hit the network) */
const withFetchStub = async (stub, fn) => {
  const orig = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    return await fn();
  } finally {
    globalThis.fetch = orig;
  }
};

const offsetOf = (url) => Number(new URL(url).searchParams.get('offset'));

// Zero-delay policy: real pacing (350ms batch gap / 600ms backoff) shouldn't make tests sit idle
const FAST = { batch: 2, batchGapMs: 0, attempts: 3, firstAttempts: 3, backoffMs: 0, rateLimitUnitMs: 0 };

await ta('fetchAllEvalPages：按页取全量（offset 0/100/200，行全到手、零失败）', async () => {
  const calls = [];
  await withFetchStub(async (url) => {
    const off = offsetOf(url);
    calls.push(off);
    return evalPageStub(off);
  }, async () => {
    const { rows, failed, pageCount, total } = await fetchAllEvalPages(null, FAST);
    assert.equal(total, 250);
    assert.equal(pageCount, 3);
    assert.equal(failed, 0);
    assert.equal(rows.length, 6, '3 页 × 每页 2 行');
    assert.deepEqual([...new Set(calls)].sort((a, b) => a - b), [0, 100, 200], '每页恰好取一次');
  });
});

await ta('fetchAllEvalPages：第一页 429 一次 → 听 Retry-After 退避后救回（首页决定总页数）', async () => {
  let firstCalls = 0;
  await withFetchStub(async (url) => {
    const off = offsetOf(url);
    if (off === 0 && firstCalls++ === 0) {
      // Retry-After is in seconds; a tiny value just to take the "obey upstream" branch without really waiting 1 second
      return { ...http429, headers: { get: () => '0.05' } };
    }
    return evalPageStub(off);
  }, async () => {
    const { rows, failed } = await fetchAllEvalPages(null, FAST);
    assert.equal(failed, 0);
    assert.equal(rows.length, 6);
    assert.equal(firstCalls, 2, '第一页恰好试了两次');
  });
});

await ta('fetchAllEvalPages：一页始终 429 → 计入 failed，其余页照常到手', async () => {
  await withFetchStub(async (url) => {
    const off = offsetOf(url);
    if (off === 100) return http429;
    return evalPageStub(off);
  }, async () => {
    const { rows, failed } = await fetchAllEvalPages(null, FAST);
    assert.equal(failed, 1);
    assert.equal(rows.length, 4, '丢的那页算失败，另外两页的 4 行还在');
  });
});

await ta('fetchAllEvalPages：第一页重试耗尽 → 抛"第一页就没取到"（没总数宁可明说）', async () => {
  await withFetchStub(async () => http429, async () => {
    await assert.rejects(() => fetchAllEvalPages(null, FAST), /第一页/);
  });
});

await ta('fetchAllEvalPages：onProgress 逐批推进（done 单调不减、末批收口）', async () => {
  const events = [];
  await withFetchStub(async (url) => evalPageStub(offsetOf(url), { total: 450 }), async () => {
    await fetchAllEvalPages((e) => events.push(e), FAST);
    assert.deepEqual(events.map((e) => e.done), [1, 3, 5], '首页 1 页 + 每批 2 页，共 5 页');
    assert.ok(events.every((e) => e.total === 5));
  });
});


/* ---------------- GitHub Trending (build-time snapshot + original order, no more AI filtering) ---------------- */

/*
 * The fixture is taken from the real github.com/trending page on 2026-10-01 (the raw text of two articles).
 * To keep the test file from being stuffed with 10KB of icons, only three **parse-irrelevant** omissions were made:
 * the octicon <svg>…</svg> markup, the data-hydro-click JSON payload, and the language swatch's style.
 * The markup the parser reads (h2 link / p.col-9 description / numbers after stargazers·forks links /
 * "N stars today" / programmingLanguage) is all kept verbatim.
 */
const GH_ARTICLE_VOICESTUDIO = `<article class="Box-row"> <div class="float-right d-flex"> <div data-view-component="true" class="BtnGroup d-flex"> <a href="/login?return_to=%2Fdebpalash%2FVoiceStudio" rel="nofollow" data-hydro-click="{…}" data-hydro-click-hmac="…" aria-label="You must be signed in to star a repository" data-view-component="true" class="tooltipped tooltipped-sw btn-sm btn"> <svg>…</svg><svg>…</svg> <span data-view-component="true" class="d-none d-md-inline"> Star </span> </a></div> </div> <h2 class="h3 lh-condensed"> <a data-hydro-click="{…}" data-hydro-click-hmac="…" href="/debpalash/VoiceStudio" data-view-component="true" class="Link"><svg>…</svg> <span data-view-component="true" class="text-normal"> debpalash / </span> VoiceStudio</a> </h2> <p class="col-9 color-fg-muted my-1 tmp-pr-4"> VoiceStudio is the open-source, fully-local ElevenLabs alternative — voice cloning, voice design, video dubbing, dictation, transcription &amp; audiobook creation in 646 languages. </p> <div class="f6 color-fg-muted mt-2"> <span class="tmp-mr-3 d-inline-block ml-0 tmp-ml-0"> <span class="repo-language-color"></span> <span itemprop="programmingLanguage">Python</span> </span> <a href="/debpalash/VoiceStudio/stargazers" data-view-component="true" class="tmp-mr-3 Link Link--muted d-inline-block"><svg>…</svg> 50,428</a> <a href="/debpalash/VoiceStudio/forks" data-view-component="true" class="tmp-mr-3 Link Link--muted d-inline-block"><svg>…</svg> 5,597</a> <span data-view-component="true" class="tmp-mr-3 d-inline-block"> Built by <a class="d-inline-block" data-hydro-click="{…}" data-hydro-click-hmac="…" data-hovercard-type="user" data-hovercard-url="/users/debpalash/hovercard" data-octo-click="hovercard-link-click" data-octo-dimensions="link_type:self" href="/debpalash"><img class="avatar mb-1 avatar-user" src="https://avatars.githubusercontent.com/u/4178343?s=40&amp;v=4" width="20" height="20" alt="@debpalash" /></a> <a class="d-inline-block" data-hydro-click="{…}" data-hydro-click-hmac="…" data-hovercard-type="user" data-hovercard-url="/users/claude/hovercard" data-octo-click="hovercard-link-click" data-octo-dimensions="link_type:self" href="/claude"><img class="avatar mb-1 avatar-user" src="https://avatars.githubusercontent.com/u/81847?s=40&amp;v=4" width="20" height="20" alt="@claude" /></a> <a class="d-inline-block" data-hydro-click="{…}" data-hydro-click-hmac="…" data-hovercard-type="user" data-hovercard-url="/users/kevin9327/hovercard" data-octo-click="hovercard-link-click" data-octo-dimensions="link_type:self" href="/kevin9327"><img class="avatar mb-1 avatar-user" src="https://avatars.githubusercontent.com/u/5299031?s=40&amp;v=4" width="20" height="20" alt="@kevin9327" /></a> <a class="d-inline-block" data-hydro-click="{…}" data-hydro-click-hmac="…" data-hovercard-type="user" data-hovercard-url="/users/jaketame/hovercard" data-octo-click="hovercard-link-click" data-octo-dimensions="link_type:self" href="/jaketame"><img class="avatar mb-1 avatar-user" src="https://avatars.githubusercontent.com/u/1787973?s=40&amp;v=4" width="20" height="20" alt="@jaketame" /></a> <a class="d-inline-block" data-hydro-click="{…}" data-hydro-click-hmac="…" data-hovercard-type="user" data-hovercard-url="/users/velixio/hovercard" data-octo-click="hovercard-link-click" data-octo-dimensions="link_type:self" href="/velixio"><img class="avatar mb-1 avatar-user" src="https://avatars.githubusercontent.com/u/270455167?s=40&amp;v=4" width="20" height="20" alt="@velixio" /></a> </span> <span data-view-component="true" class="d-inline-block float-sm-right"> <svg>…</svg> 3,483 stars today </span> </div> </article>`;
const GH_ARTICLE_CLAUDE_SKILLS = `<article class="Box-row"> <div class="float-right d-flex"> <div data-view-component="true" class="BtnGroup d-flex"> <a href="/login?return_to=%2FComposioHQ%2Fawesome-claude-skills" rel="nofollow" data-hydro-click="{…}" data-hydro-click-hmac="…" aria-label="You must be signed in to star a repository" data-view-component="true" class="tooltipped tooltipped-sw btn-sm btn"> <svg>…</svg><svg>…</svg> <span data-view-component="true" class="d-none d-md-inline"> Star </span> </a></div> </div> <h2 class="h3 lh-condensed"> <a data-hydro-click="{…}" data-hydro-click-hmac="…" href="/ComposioHQ/awesome-claude-skills" data-view-component="true" class="Link"><svg>…</svg> <span data-view-component="true" class="text-normal"> ComposioHQ / </span> awesome-claude-skills</a> </h2> <p class="col-9 color-fg-muted my-1 tmp-pr-4"> A curated list of awesome Claude Skills, resources, and tools for customizing Claude AI workflows </p> <div class="f6 color-fg-muted mt-2"> <span class="tmp-mr-3 d-inline-block ml-0 tmp-ml-0"> <span class="repo-language-color"></span> <span itemprop="programmingLanguage">Python</span> </span> <a href="/ComposioHQ/awesome-claude-skills/stargazers" data-view-component="true" class="tmp-mr-3 Link Link--muted d-inline-block"><svg>…</svg> 76,124</a> <a href="/ComposioHQ/awesome-claude-skills/forks" data-view-component="true" class="tmp-mr-3 Link Link--muted d-inline-block"><svg>…</svg> 8,880</a> <span data-view-component="true" class="tmp-mr-3 d-inline-block"> Built by <a class="d-inline-block" data-hydro-click="{…}" data-hydro-click-hmac="…" data-hovercard-type="user" data-hovercard-url="/users/Prat011/hovercard" data-octo-click="hovercard-link-click" data-octo-dimensions="link_type:self" href="/Prat011"><img class="avatar mb-1 avatar-user" src="https://avatars.githubusercontent.com/u/67639393?s=40&amp;v=4" width="20" height="20" alt="@Prat011" /></a> <a class="d-inline-block" data-hydro-click="{…}" data-hydro-click-hmac="…" data-hovercard-type="user" data-hovercard-url="/users/sohamganatra/hovercard" data-octo-click="hovercard-link-click" data-octo-dimensions="link_type:self" href="/sohamganatra"><img class="avatar mb-1 avatar-user" src="https://avatars.githubusercontent.com/u/7982102?s=40&amp;v=4" width="20" height="20" alt="@sohamganatra" /></a> <a class="d-inline-block" data-hydro-click="{…}" data-hydro-click-hmac="…" data-hovercard-type="user" data-hovercard-url="/users/claude/hovercard" data-octo-click="hovercard-link-click" data-octo-dimensions="link_type:self" href="/claude"><img class="avatar mb-1 avatar-user" src="https://avatars.githubusercontent.com/u/81847?s=40&amp;v=4" width="20" height="20" alt="@claude" /></a> <a class="d-inline-block" data-hydro-click="{…}" data-hydro-click-hmac="…" data-hovercard-type="user" data-hovercard-url="/users/sanjay3290/hovercard" data-octo-click="hovercard-link-click" data-octo-dimensions="link_type:self" href="/sanjay3290"><img class="avatar mb-1 avatar-user" src="https://avatars.githubusercontent.com/u/24948667?s=40&amp;v=4" width="20" height="20" alt="@sanjay3290" /></a> <a class="d-inline-block" data-hydro-click="{…}" data-hydro-click-hmac="…" data-hovercard-type="user" data-hovercard-url="/users/mellson/hovercard" data-octo-click="hovercard-link-click" data-octo-dimensions="link_type:self" href="/mellson"><img class="avatar mb-1 avatar-user" src="https://avatars.githubusercontent.com/u/167574?s=40&amp;v=4" width="20" height="20" alt="@mellson" /></a> </span> <span data-view-component="true" class="d-inline-block float-sm-right"> <svg>…</svg> 123 stars today </span> </div> </article>`;

t('★ parseGhTrending：从真实页面片段解析出仓库/描述/语言/星标（含 &amp; 还原）', () => {
  const rows = parseGhTrending(GH_ARTICLE_VOICESTUDIO + GH_ARTICLE_CLAUDE_SKILLS);
  assert.equal(rows.length, 2);
  const v = rows[0];
  assert.equal(v.repo, 'debpalash/VoiceStudio');
  assert.equal(v.lang, 'Python');
  assert.equal(v.stars, 50428);
  assert.equal(v.forks, 5597);
  assert.equal(v.starsToday, 3483);
  assert.ok(v.desc.includes('voice cloning'), '描述应保留原文');
  assert.ok(v.desc.includes('&') && !v.desc.includes('&amp;'), 'HTML 实体要还原');
  assert.equal(rows[1].repo, 'ComposioHQ/awesome-claude-skills');
  assert.equal(rows[1].starsToday, 123);
});

t('parseGhTrending：缺描述/缺语言/缺"今日星"的条目不炸，字段是空与 null', () => {
  const minimal =
    '<article class="Box-row">' +
    '<h2 class="h3 lh-condensed"> <a data-hydro-click="{…}" href="/o/r" class="Link">o / r</a> </h2>' +
    '<div class="f6 color-fg-muted mt-2">' +
    '<a href="/o/r/stargazers" class="Link Link--muted"><svg>…</svg> 1,234</a>' +
    '</div> </article>';
  const rows = parseGhTrending(minimal);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].repo, 'o/r');
  assert.equal(rows[0].desc, '');
  assert.equal(rows[0].lang, '');
  assert.equal(rows[0].stars, 1234);
  assert.equal(rows[0].forks, null);
  assert.equal(rows[0].starsToday, null, '没有"今日星"就是 null，不是 0');
});

t('parseGhTrending：h2 链接不是仓库形态（登录页/带查询串）的条目被丢弃', () => {
  const bad =
    '<article class="Box-row"><h2><a href="/login?return_to=x">Star</a></h2></article>' +
    '<article class="Box-row"><h2><a href="/some/deep/path/file">Not a repo</a></h2></article>';
  assert.equal(parseGhTrending(bad).length, 0);
  assert.equal(parseGhTrending('').length, 0, '空输入不炸');
});

t('★ isAiRepo：词边界匹配 —— storage 里的 rag、html 里的 ml、array 里的 ai 都不命中', () => {
  // Real entry
  assert.equal(isAiRepo({ repo: 'debpalash/VoiceStudio', desc: 'voice cloning, dictation, transcription' }), true);
  assert.equal(isAiRepo({ repo: 'ComposioHQ/awesome-claude-skills', desc: 'A curated list of awesome Claude Skills' }), true);
  assert.equal(isAiRepo({ repo: 'firebase/firebase-ios-sdk', desc: 'Firebase SDK for Apple App Development' }), false);
  assert.equal(isAiRepo({ repo: 'NawfalMotii79/PLFM_RADAR', desc: 'low-cost 10.5 GHz PLFM phased array RADAR system' }), false);
  // False-positive guards (these are all high-frequency non-AI words in real trending)
  assert.equal(isAiRepo({ repo: 'a/storage-engine', desc: 'fast storage with drag-and-drop' }), false, 'drag 里的 rag 不算 RAG');
  assert.equal(isAiRepo({ repo: 'a/html-renderer', desc: 'streaming html to ml dataset? no' }), false);
  assert.equal(isAiRepo({ repo: 'a/array-utils', desc: 'bit array helpers' }), false, 'array 里的 ai');
  // Word boundaries match correctly
  assert.equal(isAiRepo({ repo: 'a/rag', desc: '' }), true);
  assert.equal(isAiRepo({ repo: 'a/app', desc: 'RAG pipeline with embeddings' }), true);
  assert.equal(isAiRepo({ repo: 'openai/cool', desc: '' }), true);
});

t('flattenGhTrending：快照 JSON → 面板行（数字归一、保留 ai 标记、空仓库名剔除）', () => {
  const snap = {
    source: 'https://github.com/trending',
    fetchedAt: '2026-10-01T01:02:30.141Z',
    entries: [
      { repo: 'a/ai-tool', desc: 'llm stuff', lang: 'Rust', stars: '12,682', forks: 1547, starsToday: '1,281' },
      { repo: '', desc: 'x' }, // Empty repo: dropped
      { repo: 'b/plain', desc: 'a plain todo app', stars: 'abc' }, // Non-numeric stars → null; description contains no AI words
      'not-an-object',
    ],
  };
  const rows = flattenGhTrending(snap);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].stars, 12682, '"12,682" → 12682');
  assert.equal(rows[0].starsToday, 1281);
  assert.equal(rows[0].ai, true, 'ai 标记仍要算出来（别的逻辑可能引用）');
  assert.equal(rows[1].stars, null);
  assert.equal(rows[1].ai, false);
  assert.equal(flattenGhTrending(null).length, 0, '空输入不炸');
});

t('★ flattenGhTrending：**保持快照原顺序**（= GitHub 趋势排名），一条不丢', () => {
  // 2026-10-28: this board changed to "show all repos in GitHub's original order", so two things are pinned here:
  //   1) no AI filtering (non-AI repos must be in the results too); 2) order matches entries exactly.
  const entries = [
    { repo: 'z/last-by-stars', desc: 'plain tool', stars: 10, starsToday: 1 },
    { repo: 'a/first-by-stars', desc: 'popular llm thing', stars: 99999, starsToday: 5000 },
    { repo: 'm/middle', desc: 'unrelated', stars: 500, starsToday: 20 },
  ];
  const rows = flattenGhTrending({ entries });
  assert.deepEqual(rows.map((r) => r.repo), ['z/last-by-stars', 'a/first-by-stars', 'm/middle'],
    '顺序必须与 entries 一致（不按星标/今日星重排）');
  assert.equal(rows.length, 3, '非 AI 仓库不得被过滤');
});

t('★ 源码门禁：loadGhTrending 不再按 ai 过滤，也不再默认排序', () => {
  const src = readFileSync(new URL('./trend.js', import.meta.url), 'utf8');
  const start = src.indexOf('async function loadGhTrending(');
  assert.ok(start > -1, '找不到 loadGhTrending');
  const block = src.slice(start, src.indexOf('function ', start + 10) > -1 ? src.indexOf('function ', start + 10) : start + 4000);
  assert.ok(!/filter\(\s*\(?\s*r\s*\)?\s*=>\s*r\.ai/.test(block), 'loadGhTrending 里不应再按 r.ai 过滤');
  assert.ok(/defaultSort:\s*null/.test(block), '必须 defaultSort: null 才能保持 GitHub 原顺序');
});

/* ---------------- OpenRouter model catalog ---------------- */

// Real entry (the first, gpt-6.1-sol-pro, from /api/v1/models on 2026-09-30), keeping only fields the panel reads
const OR_CATALOG_ROW = {
  id: 'openai/gpt-6.1-sol-pro',
  name: 'OpenAI: GPT-6.1 Sol Pro',
  canonical_slug: 'openai/gpt-6.1-sol-pro-20260929',
  created: 1790702886,
  context_length: 1050000,
  architecture: { modality: 'text+image+file->text' },
  pricing: { prompt: '0.000002', completion: '0.00001' },
};

t('★ flattenOrCatalog：真实条目 —— 每 token 美元 → 每百万 token 美元', () => {
  const rows = flattenOrCatalog({ data: [OR_CATALOG_ROW] });
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.id, 'openai/gpt-6.1-sol-pro');
  assert.equal(r.vendor, 'openai', '厂商取 id 的前半段');
  assert.equal(r.context, 1050000);
  assert.equal(r.costIn, 2, '"0.000002"/token → $2/M tokens');
  assert.equal(r.costOut, 10, '"0.00001"/token → $10/M tokens');
  assert.equal(r.modality, 'text+image+file->text');
  assert.equal(r.slug, 'openai/gpt-6.1-sol-pro-20260929');
  assert.match(r.release, /^\d{4}-\d{2}-\d{2}$/, 'created（unix 秒）→ YYYY-MM-DD');
});

t('flattenOrCatalog：免费是 0、缺价是 null、没上线日期排最后', () => {
  const rows = flattenOrCatalog({
    data: [
      { id: 'inclusionai/ling-3.0-flash-sante:free', name: 'Ling 3.0 (free)', created: 1788545946, context_length: 128000, pricing: { prompt: '0', completion: '0' } },
      { id: 'x/no-price', name: 'No Price' },
      { id: 'x/old', name: 'Old', created: 1000000000 },
    ],
  });
  const free = rows.find((r) => r.id.includes(':free'));
  assert.equal(free.costIn, 0, '免费是 0（页面显示"免费"），不是 null');
  assert.equal(free.costOut, 0);
  const noprice = rows.find((r) => r.id === 'x/no-price');
  assert.equal(noprice.costIn, null, '缺价是 null（排序时恒在最后，不冒充 0 价）');
  assert.equal(noprice.release, '');
  assert.equal(noprice.context, null);
  // Sort: dated ones descending, undated last
  assert.equal(rows[rows.length - 1].id, 'x/no-price');
  assert.ok(rows[0].release >= rows[1].release);
  assert.equal(flattenOrCatalog({}).length, 0, '空输入不炸');
  assert.equal(flattenOrCatalog(null).length, 0);
});


/* ---------------- AI news / momoyu (pure logic of snapshot panels) ---------------- */

t('★ isAiText：中文子串 + 英文词边界一起管（中文热榜与 ghTrending 共用）', () => {
  // Chinese (CJK has no word boundaries, so plain substrings)
  assert.equal(isAiText('如何评价 10 月 1 号发布的 Gemini 4 Argon'), true, 'Gemini');
  assert.equal(isAiText(' OpenAI 发布新模型'), true);
  assert.equal(isAiText('通用大模型刷屏'), true, '中文关键词"大模型"');
  assert.equal(isAiText('买不到票被迫买长乘短'), false, '无关中文不命中');
  assert.equal(isAiText('国庆出游计划'), false);
  // English word-boundary guards (same standard as isAiRepo)
  assert.equal(isAiText('fast storage with drag-and-drop'), false);
  assert.equal(isAiText('RAG pipeline with embeddings'), true);
});

t('flattenAiNews：快照 → 行（坏条目剔除、score 缺失为 null、来源名兜底 key）', () => {
  const snap = {
    fetchedAt: '2026-10-01T03:48:02.000Z',
    sources: [
      { key: 'hn', name: 'Hacker News · AI', fetchedAt: '2026-10-01T03:47:00.000Z', items: [
        { title: 't1', url: 'https://a/1', time: '2026-10-01T00:00:00Z', score: 88, author: 'alice' },
        { title: '', url: 'https://a/2' },            // No title → dropped
        { title: 't3', url: '' },                     // No link → dropped
      ] },
      { key: 'arxiv', fetchedAt: '2026-10-01T03:47:30.000Z', items: [   // No name → use key
        { title: 't4', url: 'http://arxiv.org/abs/1', time: '', score: 'x' },
      ] },
      'not-a-block',
    ],
  };
  const rows = flattenAiNews(snap);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].source, 'Hacker News · AI');
  assert.equal(rows[0].score, 88);
  assert.equal(rows[1].source, 'arxiv', '来源名缺失时兜底用 key');
  assert.equal(rows[1].score, null, '非数字分数是 null（排序时恒在最后）');
  assert.equal(flattenAiNews(null).length, 0, '空输入不炸');
});

t('flattenHotList：快照 → 行（AI 标记在客户端算、extra 保留原文、空标题剔除）', () => {
  const snap = {
    fetchedAt: '2026-10-01T03:50:00.000Z',
    sources: [
      { key: 'zhihu', name: '知乎热榜', fetchedAt: '2026-10-01T02:00:15.000Z', items: [
        { title: '如何评价 10 月 1 号发布的 Gemini 4 Argon', url: 'https://zhihu/q1', extra: '105 万' },
        { title: '张本智和被文春爆出私下频繁搭讪女性', url: 'https://zhihu/q2', extra: '79 万' },
        { title: ' ', url: 'https://zhihu/q3' },       // Empty title → dropped
      ] },
    ],
  };
  const rows = flattenHotList(snap);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].ai, true, '标题含 Gemini → AI');
  assert.equal(rows[1].ai, false);
  assert.equal(rows[0].extra, '105 万', '热度文字保留原文，不解析成数字');
  assert.equal(flattenHotList(null).length, 0, '空输入不炸');
});

t('★ flattenHotList 的 keys 过滤：13 块单榜面板各取各的块，共用同一份全量快照', () => {
  const snap = {
    sources: [
      { key: 'zhihu', name: '知乎热榜', items: [{ title: 't1', url: 'u1' }] },
      { key: 'weibo', name: '微博热搜', items: [{ title: 't2', url: 'u2' }] },
      { key: 'zhidemai', name: '值得买', items: [{ title: 't3', url: 'u3' }] },
    ],
  };
  assert.equal(flattenHotList(snap, ['zhihu']).length, 1, '只留知乎块');
  assert.equal(flattenHotList(snap, ['weibo'])[0].source, '微博热搜');
  assert.equal(flattenHotList(snap, ['nonexistent']).length, 0, '键不存在 → 空（面板报"没有解析出新闻"）');
  assert.equal(flattenHotList(snap).length, 3, '不传 keys = 全量');
});

t('★ HOT_LIST_KEYS：13 个中文热榜面板成员（用户返修：每个榜一个独立面板）', () => {
  assert.equal(HOT_LIST_KEYS.length, 13, '13 个都拆，一个不少（含值得买）');
  assert.equal(new Set(HOT_LIST_KEYS).size, 13, '键不得重复');
  // Aligned with the aggregate snapshot's source_keys (13 measured 2026-10-01; pipeline in scripts/fetch-momoyu-hot.mjs)
  for (const k of ['zhihu', 'douban', 'weibo', 'toutiao', 'hupu', 'bilibili', 'itzhijia',
                   'zhongguancun', 'aifaner', 'csdn', 'huxiu', 'zhidemai', 'juejin']) {
    assert.ok(HOT_LIST_KEYS.includes(k), `${k} 应在 13 榜成员里`);
  }
});

/* ---------------- Flat page: grouping, lazy-load gate, filtering (pure-logic parts) ---------------- */

/*
 * The flat site changed "one panel per page" to "34 panels on one page", which added several properties **that only hold
 * on the flat page**: panels grouped by topic, loaded on scroll, narrowed by filtering. Here we watch the part of them
 * **that doesn't touch the DOM** (the rest relies on `site.test.js`'s static gates and local headless tests).
 */

t('★ BOARD_ORDER：恰好 34 个面板、不重不漏，且按主题分段连续（与骨架铺法同源）', () => {
  assert.equal(BOARD_ORDER.length, BOARD_IDS.length, 'BOARD_ORDER 应恰好覆盖全部面板');
  assert.equal(new Set(BOARD_ORDER).size, BOARD_IDS.length, '不得出现重复面板');
  // Every panel gets laid out (not one may be missing), and the order is "by topic, BOARD_IDS within a section"
  const sortedA = [...BOARD_IDS].sort();
  const sortedB = [...BOARD_ORDER].sort();
  assert.deepEqual(sortedB, sortedA, 'BOARD_ORDER 与 BOARD_IDS 应是同一集合');
});

t('★ 主题分段：每个面板恰好落进一个主题段（分段重叠会让它被铺两次）', () => {
  const topicOf = (id) => BOARD_TAGS[id]?.topic;
  for (const id of BOARD_IDS) {
    assert.ok(topicOf(id), `${id} 没有主题 —— rootFor() 找不到它的段`);
  }
  // Adjacent same-topic → contiguous sections (`BOARD_ORDER` is flatMap(boardsWithTag), naturally so)
  const seq = BOARD_ORDER.map(topicOf);
  const runs = seq.filter((v, i) => v !== seq[i - 1]);
  assert.equal(new Set(runs).size, runs.length, '同一主题的段应当连着，不该来回跳');
});

t('★ 面板头像都能被 ui.js 渲染（未知名字会让 icon() 抛错，整页骨架同步建时会炸）', () => {
  for (const id of BOARD_IDS) {
    const name = BOARD_ICONS[id];
    assert.ok(name, `${id} 没登记头像`);
    assert.ok(ICONS[name], `${id} 的头像 '${name}' 不在 ICONS 里 —— icon() 会 throw`);
  }
});

t('★ 源码级：默认选中微博、启动只拉那一个面板', () => {
  // Semantic change 2026-10-20 (owner): **"Weibo hot searches" selected by default**; the daily view (quote +
  // this day in history) is reserved for the "deselect" case. After the left/right split the right column holds one board at a time,
  // so startup should fetch only the selected one -- other panels fetch when selected.
  // This watches two regressions:
  //  1) someone changes startAll back to "for (id) startLoader(id)" / reintroduces observePending(wantedIds)
  //     → on page entry it starts fetching a dozen sources at once (models.dev 4.8MB, SWE-bench 4MB, eval board 46 pages).
  //  2) someone removes #daily's show/hide from applyFilter → the daily view or panels cover each other.
  const src = readFileSync(new URL('./trend.js', import.meta.url), 'utf8');
  const boot = src.slice(src.indexOf('function startAll()'));
  assert.ok(!/observePending\(wantedIds\)/.test(boot), 'startAll 又开始预载全部面板了');
  // The flat-page branch **only** fetches the selected one (the single-panel page's for loop is SINGLE_BOARD-only)
  assert.match(boot, /filter\.board !== '\*'\) startLoader\(filter\.board\)/, '默认选中态没有走单面板加载');
  assert.match(src, /dailyEl\.hidden = !showDaily/, 'applyFilter 没有维护 #daily 的显隐');
  assert.match(src, /panelsRoot\.hidden = showDaily/, 'applyFilter 没有维护 #panels 的显隐');
  assert.match(src, /function mountDaily\(/, '没有 mountDaily（每日视图空壳）');
  assert.match(src, /function startLoader\(/, '没有 startLoader');
  assert.match(src, /BOARD_LOADERS\[id\]\(\)/, 'startLoader 没调 loader —— 上面的切片可能失效了');
  // The refresh button was removed: no more click binding on topic sections, and no observer should remain
  assert.ok(!/wireTopicRefresh|data-refresh-topic/.test(src), 'trend.js 里还留着刷新按钮的绑定');
  assert.ok(!/observePending/.test(src), 'trend.js 里还留着 IntersectionObserver 那套（分栏后不再按滚动加载）');
});

t('★ boardVisible：索引条「只看这一个」的语义', () => {
  const all = { board: '*' };
  // No filtering → everything visible
  assert.equal(boardVisible('trending', all), true);
  assert.equal(boardVisible('weibo', all), true);
  // Index strip clicked a board → only it remains (the other 38 are hidden)
  assert.equal(boardVisible('weibo', { board: 'weibo' }), true);
  assert.equal(boardVisible('trending', { board: 'weibo' }), false);
  // A missing board is treated as "all" -- the page must never be hidden empty
  assert.equal(boardVisible('trending', {}), true);
  // ★ The old tag dimension is gone: even if a caller still passes tag, it must not narrow anymore
  //   (otherwise leftover calls would quietly hide half the page, with no control on the UI to undo it)
  assert.equal(boardVisible('stockThs', { board: '*', tag: 'stock' }), true);
  assert.equal(boardVisible('weibo', { board: '*', tag: 'models' }), true);
  // Unknown id → invisible (no throw)
  assert.equal(boardVisible('nope', all), false);
});

t('★ initialBoard：进页面默认选中「微博热搜」', () => {
  // Semantic change 2026-10-20 (owner): on page entry there is a board to look at -- Weibo hot searches is selected by default;
  // **only deselecting** (clicking the same chip again) lands on the daily view (quote + this day in history).
  // The function signature is kept (export name and call sites untouched); the answer is always 'weibo'.
  assert.equal(initialBoard(BOARD_ORDER), 'weibo');
  assert.equal(initialBoard(['nope', 'weibo', 'zhihu']), 'weibo');
  assert.equal(initialBoard(['weibo']), 'weibo');
  assert.equal(initialBoard([]), 'weibo');
  assert.equal(initialBoard(undefined), 'weibo');
  // The default must be a real panel (otherwise applyFilter hides the whole page empty, with no scaffolding to show)
  assert.ok(BOARD_IDS.includes(initialBoard(BOARD_ORDER)), '默认选中的 id 不在 BOARD_IDS 里');
});

t('★ boardFromHash：URL hash → 选中态（刷新/分享链接的定位依据）', () => {
  // Valid panel ids: recognized with and without #
  assert.equal(boardFromHash('#weibo'), 'weibo');
  assert.equal(boardFromHash('zhihu'), 'zhihu');
  // The daily view has its own anchor
  assert.equal(boardFromHash('#daily'), '*');
  // Old-style #panel-<id> deep links stay backward compatible
  assert.equal(boardFromHash('#panel-douyin'), 'douyin');
  // Empty / bare # / unrecognized → null (caller falls back to the default board, no guessing)
  assert.equal(boardFromHash(''), null);
  assert.equal(boardFromHash('#'), null);
  assert.equal(boardFromHash('#not-a-board'), null);
  assert.equal(boardFromHash('#panel-'), null);
  assert.equal(boardFromHash(undefined), null);
  // The return value must be in the real panel set (when not daily)
  const b = boardFromHash('#ghTrending');
  assert.ok(BOARD_IDS.includes(b), '解析结果不在 BOARD_IDS 里');
});

/* ---------- 2026-10-21 JSON cache busting: snapCacheBust + build-time wiring ---------- */

t('snapCacheBust：未落版本号（本地直开源码）时 URL 原样返回', () => {
  const saved = globalThis.__TREND_DATA_V__;
  delete globalThis.__TREND_DATA_V__;
  try {
    const u = 'https://example.com/trend/assets/data/trending.json';
    assert.equal(snapCacheBust(u), u);
  } finally {
    if (saved !== undefined) globalThis.__TREND_DATA_V__ = saved;
  }
});

t('snapCacheBust：版本号为纯数字时给站内快照拼 ?v=（数据一更新 URL 必变）', () => {
  const saved = globalThis.__TREND_DATA_V__;
  globalThis.__TREND_DATA_V__ = '1790000000000';
  try {
    assert.equal(
      snapCacheBust('https://example.com/trend/assets/data/trending.json'),
      'https://example.com/trend/assets/data/trending.json?v=1790000000000');
  } finally {
    if (saved === undefined) delete globalThis.__TREND_DATA_V__;
    else globalThis.__TREND_DATA_V__ = saved;
  }
});

t('snapCacheBust：外部源与已带查询串的一律不碰', () => {
  const saved = globalThis.__TREND_DATA_V__;
  globalThis.__TREND_DATA_V__ = '1790000000000';
  try {
    const hf = 'https://huggingface.co/api/models?sort=trendingScore&limit=50';
    assert.equal(snapCacheBust(hf), hf, '外部源不该拼版本号');
    const q = 'https://example.com/trend/assets/data/eval.json?x=1';
    assert.equal(snapCacheBust(q), q, '已带查询串的不该再拼');
    assert.equal(snapCacheBust(null), null, '非字符串原样返回');
  } finally {
    if (saved === undefined) delete globalThis.__TREND_DATA_V__;
    else globalThis.__TREND_DATA_V__ = saved;
  }
});

t('snapCacheBust：占位符泄漏（非纯数字）时不拼参数，宁可缓存也不发坏 URL', () => {
  const saved = globalThis.__TREND_DATA_V__;
  globalThis.__TREND_DATA_V__ = '{{DATA_V}}';
  try {
    const u = 'https://example.com/trend/assets/data/trending.json';
    assert.equal(snapCacheBust(u), u);
  } finally {
    if (saved === undefined) delete globalThis.__TREND_DATA_V__;
    else globalThis.__TREND_DATA_V__ = saved;
  }
});

t('接线：cachedJson 的 fetch 走 snapCacheBust（源码级）', () => {
  const src = readFileSync(new URL('./trend.js', import.meta.url), 'utf8');
  assert.match(src, /fetch\(snapCacheBust\(url\)/, 'cachedJson 没走 snapCacheBust');
});

t('接线：两个源页面都有 DATA_V 落值脚本，build-site 负责替换（源码级）', () => {
  const zh = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const en = readFileSync(new URL('../en/index.html', import.meta.url), 'utf8');
  const boot = /window\.__TREND_DATA_V__="\{\{DATA_V\}\}"/;
  assert.match(zh, boot, '中文页缺 DATA_V 落值脚本');
  assert.match(en, boot, '英文页缺 DATA_V 落值脚本');
  const bs = readFileSync(new URL('../../../scripts/build-site.mjs', import.meta.url), 'utf8');
  assert.match(bs, /\\{\\{DATA_V\\}\\}/, 'build-site 没有替换 DATA_V 占位符');
  assert.match(bs, /fetchedAt/, 'build-site 的版本号没取自 fetchedAt');
});

/* ---------------- Per-board updated line (one line at the top-right of the panel) ---------------- */

/**
 * 2026-12-22 requirement: each board's "data updated at {time}" (st.updated; the time comes from that board's own
 * snapshot's fetchedAt) must appear at the **top of the panel** -- below the title, above the data list, right-aligned.
 *
 * mountBoard only depends on the panel handle (`p.el` queries + `p.body`), no real DOM needed,
 * so a minimal fake handle can drive the whole thing.
 */
t('★ mountBoard：更新时间行 board-updated 在列表上方（面板顶部），不在底部', () => {
  let out = '';
  const p = {
    el: { querySelector: () => null, querySelectorAll: () => [] },
    body: (html) => { out = html; },
  };
  mountBoard(p, {
    rows: [{ title: 'a' }, { title: 'b' }],
    cols: [],
    note: '数据更新于 2026-12-21 22:23',
    card: { title: (r) => r.title },
  });
  const at = out.indexOf('class="board-updated"');
  const listAt = out.indexOf('class="card-list"');
  assert.ok(at > -1, '没有渲染 board-updated 行');
  assert.ok(listAt > at, '更新时间行必须排在数据列表之前（标题下方、列表上方）');
  assert.match(out, /class="board-updated">数据更新于 2026-12-21 22:23</, 'note 原文要落进行里');
  assert.ok(!out.includes('list-note'), '底部的 list-note 行应已退役，不能两头重复');
});

t('★ mountBoard：loader 没给 note 时不渲染更新时间行（不拿"现在"冒充新鲜度）', () => {
  let out = '';
  const p = {
    el: { querySelector: () => null, querySelectorAll: () => [] },
    body: (html) => { out = html; },
  };
  mountBoard(p, {
    rows: [{ title: 'a' }],
    cols: [],
    card: { title: (r) => r.title },
  });
  assert.ok(!out.includes('board-updated'), '没有抓取时刻就不该出现更新时间行');
  assert.match(out, /class="card-list"/, '列表本身照常渲染');
});

t('★ mountBoard：note 走 esc 转义（防注入），且时间来自 cfg.note（loader 已取该榜 fetchedAt）', () => {
  let out = '';
  const p = {
    el: { querySelector: () => null, querySelectorAll: () => [] },
    body: (html) => { out = html; },
  };
  mountBoard(p, {
    rows: [{ title: 'a' }],
    cols: [],
    note: '数据更新于 <img src=x onerror=alert(1)>',
    card: { title: (r) => r.title },
  });
  assert.ok(!out.includes('<img src=x'), 'note 里的标签必须被转义');
  assert.match(out, /board-updated">数据更新于 &lt;img/, '转义后的原文落进行里');
});

t('★ 源码门禁：mountBoard 把 note 拼在 body 头部（head + list），.list-note 已退役', () => {
  const src = readFileSync(new URL('./trend.js', import.meta.url), 'utf8');
  assert.match(src, /p\.body\(head \+ list\)/, 'note 行必须拼在列表前面');
  assert.ok(!src.includes('list-note'), 'trend.js 里不应再渲染 list-note');
});

console.log(`\n  通过 ${pass} 失败 ${process.exitCode ? 1 : 0}\n`);
