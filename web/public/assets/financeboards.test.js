#!/usr/bin/env node
/**
 * Parser tests for the 2026-12-23 finance boards:
 *   - financeFlash (Eastmoney 7x24 flash): JS wrapper parsing, summary truncation, Beijing-time -> ISO;
 *   - stockLhb (Eastmoney Dragon-Tiger list): latest trade date filter + net-buy sorting;
 *   - stockZt (Eastmoney limit-up pool): seal time parsing / streak / industry.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeLhb, normalizeZt, formatSealTime, STOCK_BOARDS } from '../../../scripts/fetch-stock-boards.mjs';
import { SUMMARY_MAX, normalizeFinanceFlash } from '../../../scripts/fetch-finance-flash.mjs';
import { flattenStockLhb, flattenStockZt, flattenFinanceFlash, fmtCny, stockDelta } from './trend.js';
import { BOARD_IDS, BOARD_TAGS, TOPIC_SLUGS, SOURCE_SLUGS, BOARD_ICONS } from './boards.js';

let pass = 0;
const t = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

console.log('\n金融榜解析器测试（2026-12-23）');

/* ---------------- financeFlash ---------------- */

t('★ normalizeFinanceFlash：剥掉 var ajaxResult= 包装，标题/时间/来源/外链/摘要都在', () => {
  const raw =
    'var ajaxResult={"rc":1,"LivesList":[' +
    '{"id":"1","title":"OpenAI为ChatGPT新增金融服务功能",' +
    '"digest":"【OpenAI为ChatGPT新增金融服务功能】OpenAI表示，已对ChatGPT进行升级。",' +
    '"showtime":"2026-12-23 03:25:06","url_w":"https://finance.eastmoney.com/a/1.html"},' +
    '{"id":"2","title":"","digest":"x","showtime":"2026-12-23 03:00:00","url_w":"https://x"},' +
    '{"id":"3","title":"无链接","digest":"y","showtime":"2026-12-23 02:00:00","url_w":""}' +
    ']};';
  const items = normalizeFinanceFlash(raw);
  assert.equal(items.length, 1, '空标题/空链接剔除');
  assert.equal(items[0].rank, 1);
  assert.equal(items[0].title, 'OpenAI为ChatGPT新增金融服务功能');
  assert.equal(items[0].source, '东方财富');
  assert.equal(items[0].url, 'https://finance.eastmoney.com/a/1.html');
  assert.equal(items[0].time, '2026-12-23T03:25:06+08:00', '北京时间补 +08:00 时区');
  assert.equal(items[0].summary, 'OpenAI表示，已对ChatGPT进行升级。', '去掉重复的【标题】前缀');
});

t('★ normalizeFinanceFlash：摘要短截断（100 字符 + 省略号），畸形输入不炸', () => {
  const long = '一'.repeat(SUMMARY_MAX + 20);
  const items = normalizeFinanceFlash({ LivesList: [
    { title: 'T', digest: long, showtime: '2026-12-23 03:25:06', url_w: 'https://x' },
  ] });
  assert.equal([...items[0].summary].length, SUMMARY_MAX + 1, '截断到 100 字 + 省略号');
  assert.ok(items[0].summary.endsWith('…'));
  assert.deepEqual(normalizeFinanceFlash('not js'), []);
  assert.deepEqual(normalizeFinanceFlash(null), []);
  assert.deepEqual(normalizeFinanceFlash({ LivesList: 'bad' }), []);
});

t('flattenFinanceFlash：面板行字段与链接', () => {
  const rows = flattenFinanceFlash({ items: [
    { rank: 1, title: 'T', time: '2026-12-22T19:25:06.000Z', source: '东方财富', url: 'https://u', summary: 'S' },
    { title: '', url: 'https://bad' },
  ] });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, 'T');
  assert.equal(rows[0].source, '东方财富');
  assert.equal(rows[0].summary, 'S');
  assert.equal(rows[0].url, 'https://u');
});

t('★ fetch-finance-flash 导出与 normalize 一致，脚本有直跑守卫', () => {
  const raw = 'var ajaxResult={"LivesList":[{"title":"T","digest":"D","showtime":"2026-12-23 03:25:06","url_w":"https://u"}]};';
  assert.equal(normalizeFinanceFlash(raw).length, 1);
  const src = readFileSync(new URL('../../../scripts/fetch-finance-flash.mjs', import.meta.url), 'utf8');
  assert.match(src, /if \(isMain\)/);
  assert.match(src, /getlist_102_ajaxResult_50_1_/);
});

/* ---------------- LHB ---------------- */

t('★ normalizeLhb：按净买额降序、rank 重排，字段成套', () => {
  const json = { success: true, result: { data: [
    { SECURITY_CODE: '000078', SECURITY_NAME_ABBR: 'ST海王', MARKET: 'SZ', CHANGE_RATE: 2.6316, CLOSE_PRICE: 3.51,
      BILLBOARD_NET_AMT: -8072335.54, BILLBOARD_BUY_AMT: 100, BILLBOARD_SELL_AMT: 200, EXPLANATION: '日振幅值达到15%的前5只证券', EXPLAIN: '普通席位卖出' },
    { SECURITY_CODE: '000678', SECURITY_NAME_ABBR: '襄阳轴承', MARKET: 'SZ', CHANGE_RATE: 6.6489, CLOSE_PRICE: 20.05,
      BILLBOARD_NET_AMT: 250321410.49, BILLBOARD_BUY_AMT: 456352497.13, BILLBOARD_SELL_AMT: 206031086.64, EXPLANATION: '日换手率达到20%的前5只证券', EXPLAIN: '普通席位买入，成功率39.98%' },
    { SECURITY_CODE: '', SECURITY_NAME_ABBR: '坏行', MARKET: 'SZ', BILLBOARD_NET_AMT: 1 },
  ] } };
  const rows = normalizeLhb(json);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.name), ['襄阳轴承', 'ST海王']);
  assert.deepEqual(rows.map((r) => r.rank), [1, 2]);
  assert.equal(rows[0].sc, 'SZ000678');
  assert.equal(rows[0].changePct, 6.65);
  assert.equal(rows[0].netBuy, 250321410.49);
  assert.equal(rows[0].buy, 456352497.13);
  assert.equal(rows[0].sell, 206031086.64);
  assert.equal(rows[0].reason, '日换手率达到20%的前5只证券');
  assert.equal(rows[0].explain, '普通席位买入，成功率39.98%');
  assert.deepEqual(normalizeLhb(null), []);
});

t('★ LHB 抓取：按最近交易日过滤、净买额排序、带 UA/Referer（源码门禁）', () => {
  const src = readFileSync(new URL('../../../scripts/fetch-stock-boards.mjs', import.meta.url), 'utf8');
  assert.match(src, /sortColumns:\s*'BILLBOARD_NET_AMT'/);
  assert.match(src, /filter:\s*`\(TRADE_DATE='\$\{tradeDate\}'\)`/);
  assert.match(src, /referer:\s*'https:\/\/data\.eastmoney\.com\/'/);
  assert.match(src, /'user-agent':\s*UA/);
});

t('flattenStockLhb：拼东方财富行情链接，fmtCny 格式化金额', () => {
  const rows = flattenStockLhb({ items: [
    { rank: 1, code: '000678', name: '襄阳轴承', sc: 'SZ000678', changePct: 6.65, netBuy: 250321410.49, buy: 456352497.13, sell: 206031086.64, reason: '换手率' },
  ] });
  assert.equal(rows[0].url, 'https://quote.eastmoney.com/sz000678.html');
  assert.equal(fmtCny(250321410.49), '2.50亿');
  assert.equal(fmtCny(-8072335.54), '-807万');
  assert.equal(fmtCny(null), '—');
  assert.ok(stockDelta(6.65).includes('stock-delta up'));
  assert.ok(stockDelta(-2.1).includes('stock-delta down'));
});

/* ---------------- ZT ---------------- */

t('★ normalizeZt：名称/涨跌幅/连板数/行业/封板时间，sc 按市场前缀', () => {
  const json = { data: { tc: 2, qdate: 20261222, pool: [
    { c: '000573', m: 0, n: '粤宏远Ａ', zdp: 10.0358428959, lbc: 4, fbt: 92500, hybk: '房地产开' },
    { c: '603360', m: 1, n: '百傲化学', zdp: -100, lbc: 2, fbt: 0, hybk: '农化制品' },
    { c: '', n: '坏行' },
  ] } };
  const rows = normalizeZt(json);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, '粤宏远Ａ');
  assert.equal(rows[0].sc, 'SZ000573');
  assert.equal(rows[0].changePct, 10.04);
  assert.equal(rows[0].limitUp, 4);
  assert.equal(rows[0].industry, '房地产开');
  assert.equal(rows[0].sealTime, '09:25:00');
  assert.equal(rows[1].sc, 'SH603360');
  assert.equal(rows[1].sealTime, '');
  assert.equal(formatSealTime(100000), '10:00:00');
  assert.equal(formatSealTime(null), '');
  assert.deepEqual(normalizeZt(null), []);
});

t('★ ZT 抓取：传北京时间交易日 date、排序 fbt:asc、失败保留旧快照（源码门禁）', () => {
  const src = readFileSync(new URL('../../../scripts/fetch-stock-boards.mjs', import.meta.url), 'utf8');
  assert.match(src, /getTopicZTPool/);
  assert.match(src, /url\.searchParams\.set\('date',\s*date\)/);
  assert.match(src, /url\.searchParams\.set\('sort',\s*'fbt:asc'\)/);
  assert.match(src, /涨停池 \$\{date\} 无数据/);
});

t('flattenStockZt：拼东方财富行情链接', () => {
  const rows = flattenStockZt({ items: [
    { rank: 1, code: '000573', name: '粤宏远Ａ', sc: 'SZ000573', changePct: 10.04, limitUp: 4, industry: '房地产开', sealTime: '09:25:00' },
  ] });
  assert.equal(rows[0].url, 'https://quote.eastmoney.com/sz000573.html');
  assert.equal(rows[0].limitUp, 4);
  assert.equal(rows[0].sealTime, '09:25:00');
});

/* ---------------- Wiring ---------------- */

t('★ 新榜注册：三个新榜统一挂 stock 分类（股票财经），图标/标签齐全', () => {
  assert.ok(TOPIC_SLUGS.includes('stock'));
  assert.ok(!TOPIC_SLUGS.includes('finance'), '股票与财经数据放同一分类，不再单独建 finance 主题');
  assert.ok(SOURCE_SLUGS.includes('eastmoney'));
  assert.equal(BOARD_TAGS.stockLhb.topic, 'stock');
  assert.equal(BOARD_TAGS.stockLhb.source, 'eastmoney');
  assert.equal(BOARD_TAGS.stockZt.topic, 'stock');
  assert.equal(BOARD_TAGS.financeFlash.topic, 'stock');
  assert.equal(BOARD_TAGS.financeFlash.source, 'eastmoney');
  for (const id of ['stockLhb', 'stockZt', 'financeFlash']) {
    assert.ok(BOARD_IDS.includes(id), `${id} 未登记`);
    assert.ok(BOARD_ICONS[id], `${id} 缺图标`);
  }
  assert.deepEqual(STOCK_BOARDS.map((b) => b.key).slice(-2), ['stock-lhb', 'stock-zt']);
});

t('★ 快照流水线：financeFlash 在 fast 高频组（不在 slow），新快照在发布白名单', () => {
  const runner = readFileSync(new URL('../../../scripts/run-snapshots.mjs', import.meta.url), 'utf8');
  const age = readFileSync(new URL('../../../scripts/snapshot-age.mjs', import.meta.url), 'utf8');
  const build = readFileSync(new URL('../../../scripts/build-site.mjs', import.meta.url), 'utf8');
  const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
  const fastLine = runner.split('\n').find((l) => l.includes('fast:')) || '';
  assert.ok(fastLine.includes('snap:finance-flash'), 'fast 组缺 finance-flash');
  const slowBlock = runner.slice(runner.indexOf('slow:'), runner.indexOf('all:'));
  assert.ok(!slowBlock.includes('snap:finance-flash'), 'finance-flash 不能进 slow 组');
  assert.ok(age.includes("'finance-flash.json'"), 'snapshot-age 的 FAST_FILES 缺 finance-flash');
  for (const f of ['finance-flash.json', 'stock-lhb.json', 'stock-zt.json']) {
    assert.ok(build.includes(`assets/data/${f}`), `发布白名单缺 ${f}`);
    assert.ok(pkg.scripts['snap:finance-flash'] || f !== 'finance-flash.json');
  }
  assert.match(pkg.scripts['snap:finance-flash'], /fetch-finance-flash\.mjs/);
});

console.log(`\n  通过 ${pass} 失败 ${process.exitCode ? 1 : 0}\n`);
