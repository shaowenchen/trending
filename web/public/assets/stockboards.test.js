#!/usr/bin/env node
/**
 * Parser tests for the 2026-12-21 stock boards (topic 'stock', 5 snapshots, 3 sources).
 *
 * Fixtures are all from real responses that day (only item count trimmed; fields
 * kept verbatim). It targets the spots most likely to fail silently:
 *   - Tonghuashun: rise_and_fall percent -> changePct; rate string popularity value;
 *   - Eastmoney: sc (SZ002467) -> secid prefix (SH->1, others->0); leave blank when quote missing, never fake;
 *   - Baidu: pxChangeRate text "+10.20%" -> number; drop empty name/code;
 *   - Frontend flatten: link assembly (Tonghuashun stockpage / Eastmoney quote / Baidu gushitong).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STOCK_BOARDS, normalizeThs, normalizeEm, normalizeBaidu } from '../../../scripts/fetch-stock-boards.mjs';
import { flattenStockThs, flattenStockEm, flattenStockBaidu, stockDelta } from './trend.js';
import { BOARD_IDS, BOARD_TAGS, TOPIC_SLUGS, SOURCE_SLUGS, BOARD_ICONS } from './boards.js';

let pass = 0;
const t = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

console.log('\n股票榜解析器测试（2026-12-21）');

/* ---------------- Tonghuashun ---------------- */

t('★ normalizeThs：真实响应 → 条目（只保留人气/概念，丢弃易缺失的涨跌幅）', () => {
  const json = {
    status_code: 0,
    data: {
      stock_list: [
        { market: 33, code: '002268', rate: '681644.0', rise_and_fall: 7.5444, name: '电科网安', hot_rank_chg: 0, tag: { concept_tag: ['数字货币', '跨境支付(CIPS)'] }, order: 1 },
        { market: 33, code: '002086', rate: '611235.0', rise_and_fall: -6.9355, name: '东方海洋', hot_rank_chg: 3, tag: { concept_tag: ['预制菜'] }, order: 2 },
        { code: '', name: '坏行' }, // missing code -> drop
      ],
    },
  };
  const items = normalizeThs(json);
  assert.equal(items.length, 2);
  assert.equal(items[0].rank, 1);
  assert.equal(items[0].hot, 681644, '字符串人气值转数字');
  assert.deepEqual(items[0].concepts, ['数字货币', '跨境支付(CIPS)']);
  assert.ok(!('changePct' in items[0]), '涨跌幅字段已去掉');
});

t('normalizeThs：空输入不炸、上限 50 条', () => {
  assert.deepEqual(normalizeThs(null), []);
  assert.deepEqual(normalizeThs({ data: {} }), []);
  const many = { data: { stock_list: Array.from({ length: 80 }, (_, i) => ({ code: `1${i}`, name: `n${i}`, order: i + 1, rise_and_fall: 1, rate: '1' })) } };
  assert.equal(normalizeThs(many).length, 50);
});

/* ---------------- Eastmoney ---------------- */

t('★ normalizeEm：人气榜 + push2 行情 → 条目（sc 前缀 / 名字连接）', () => {
  const rankJson = { data: [
    { sc: 'SH601360', rk: 1 },
    { sc: 'SZ002467', rk: 2 },
    { sc: 'BADCODE', rk: 3 }, // invalid sc -> drop
  ] };
  const quoteJson = { data: { diff: [
    { f2: 8.76, f3: 10.05, f12: '601360', f14: '三六零' },
    { f2: 8.23, f3: 6.47, f12: '002467', f14: '二六三' },
  ] } };
  const items = normalizeEm(rankJson, quoteJson);
  assert.equal(items.length, 2);
  assert.equal(items[0].name, '三六零', 'f12=code 连接到行情');
  assert.equal(items[0].price, 8.76);
  assert.equal(items[1].changePct, 6.47);
});

t('★ normalizeEm：行情接口失败时名字留空、涨跌幅 null（不冒充 0）', () => {
  const items = normalizeEm({ data: [{ sc: 'SZ002467', rk: 1 }] }, null);
  assert.equal(items.length, 1);
  assert.equal(items[0].name, '');
  assert.equal(items[0].changePct, null);
  assert.equal(items[0].price, null);
});

/* ---------------- Baidu Stock ---------------- */

t('★ normalizeBaidu：真实响应 → 条目（只保留热度/行业，丢弃易缺失的涨跌幅）', () => {
  const json = { ResultCode: '0', Result: { list: { headers: [], body: [
    { name: '江淮汽车', pxChangeRate: '-0.72%', heat: '1938000', blockName: '商用车', code: '600418', exchange: 'SH' },
    { name: '协鑫集成', pxChangeRate: '+10.20%', heat: '1269000', blockName: '光伏设备', code: '002506', exchange: 'SZ' },
    { name: '', code: '000001' }, // empty name -> drop
  ] } } };
  const items = normalizeBaidu(json);
  assert.equal(items.length, 2);
  assert.equal(items[0].rank, 1, 'rank 按返回顺序自排');
  assert.ok(!('changePct' in items[0]), '涨跌幅字段已去掉');
  assert.equal(items[0].heat, 1938000);
  assert.equal(items[1].blockName, '光伏设备');
});

t('normalizeBaidu：空输入不炸', () => {
  assert.deepEqual(normalizeBaidu(null), []);
  assert.deepEqual(normalizeBaidu({ Result: {} }), []);
});

/* ---------------- Frontend flatten: links and shape ---------------- */

const snap = (items) => ({ key: 'k', name: 'k', fetchedAt: '2026-12-21T00:00:00.000Z', items });

t('flattenStockThs：拼同花顺行情页链接', () => {
  const rows = flattenStockThs(snap([{ rank: 1, code: '002268', name: '电科网安', changePct: 7.54, hot: 681644, rankChg: 0, concepts: ['数字货币'] }]));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, 'https://stockpage.10jqka.com.cn/002268/');
  assert.deepEqual(rows[0].concepts, ['数字货币']);
  assert.ok(!('changePct' in rows[0]), '涨跌幅字段已去掉');
});

t('flattenStockEm：sc → quote.eastmoney 链接', () => {
  const rows = flattenStockEm(snap([{ rank: 1, sc: 'SH601360', code: '601360', name: '三六零', changePct: 10.05, price: 8.76 }]));
  assert.equal(rows[0].url, 'https://quote.eastmoney.com/sh601360.html');
});

t('flattenStockBaidu：A 股前缀进链接（ab），无涨跌幅字段', () => {
  const it = { rank: 1, code: '601288', name: '农业银行', heat: 3146287, blockName: '国有大型银行Ⅱ' };
  const row = flattenStockBaidu(snap([it]), 'ab')[0];
  assert.equal(row.url, 'https://gushitong.baidu.com/stock/ab-601288');
  assert.equal(row.heat, 3146287);
  assert.ok(!('changePct' in row));
});

t('★ stockDelta：涨跌用颜色 + 箭头双通道，空值不冒充', () => {
  assert.ok(stockDelta(7.54).includes('delta stock-delta up') && stockDelta(7.54).includes('▲'));
  assert.ok(stockDelta(-6.94).includes('delta stock-delta down') && stockDelta(-6.94).includes('▼'));
  assert.ok(stockDelta(0).includes('stock-delta flat'));
  assert.ok(stockDelta(null).includes('—'));
});

/* ---------------- Panel list alignment ---------------- */

t('★ 十三张股票财经榜都有：id / topic=stock / 来源 / 图标 / 快照 key', () => {
  const stockIds = BOARD_IDS.filter((id) => BOARD_TAGS[id]?.topic === 'stock');
  assert.deepEqual(stockIds, ['stockThs', 'stockIndustryFlow', 'stockConceptFlow', 'stockEm', 'stockLhb', 'stockZt', 'financeFlash', 'globalIndices', 'commoditiesFx', 'fundEtf', 'financeNews', 'stockBaiduCn', 'rates']);
  assert.ok(TOPIC_SLUGS.includes('stock'), "TOPIC_SLUGS 缺 'stock'");
  for (const s of ['ths', 'eastmoney', 'chinamoney', 'baidugushitong']) {
    assert.ok(SOURCE_SLUGS.includes(s), `SOURCE_SLUGS 缺 '${s}'`);
  }
  assert.ok(!SOURCE_SLUGS.includes('baidu') || SOURCE_SLUGS.indexOf('baidugushitong') !== SOURCE_SLUGS.indexOf('baidu'), 'baidugushitong 与 baidu 是两个 slug');
  for (const id of stockIds) assert.ok(BOARD_ICONS[id], `${id} 缺图标`);
  assert.deepEqual(STOCK_BOARDS.map((b) => b.key), ['stock-ths', 'stock-em', 'stock-baidu-cn', 'stock-lhb', 'stock-zt']);
});

t('★ 已移除：雪球热股榜与百度港股/美股热搜（id/标签/来源/图标/i18n/快照）', () => {
  for (const id of ['stockXq', 'stockBaiduHk', 'stockBaiduUs']) {
    assert.ok(!BOARD_IDS.includes(id), `${id} 仍在 BOARD_IDS`);
    assert.ok(!Object.prototype.hasOwnProperty.call(BOARD_TAGS, id), `${id} 仍在 BOARD_TAGS`);
    assert.ok(!Object.prototype.hasOwnProperty.call(BOARD_ICONS, id), `${id} 仍在 BOARD_ICONS`);
  }
  assert.ok(!SOURCE_SLUGS.includes('xueqiu'), 'xueqiu 来源标签应已移除');
  const i18n = readFileSync(new URL('./i18n.js', import.meta.url), 'utf8');
  assert.ok(!i18n.includes('stockXq') && !i18n.includes('stockBaiduHk') && !i18n.includes('stockBaiduUs'), 'i18n.js 里还有被移除榜的文案');
  assert.ok(!i18n.includes('雪球热股榜') && !i18n.includes('百度股市通港股热搜') && !i18n.includes('百度股市通美股热搜'));
});

t('★ 股票财经分类按来源聚在一起（同来源面板连续相邻）', () => {
  const ids = BOARD_IDS.filter((id) => BOARD_TAGS[id]?.topic === 'stock');
  const sources = ids.map((id) => BOARD_TAGS[id].source);
  const runs = sources.filter((v, i) => i === 0 || v !== sources[i - 1]);
  assert.equal(new Set(runs).size, runs.length, `同来源应连续，当前来源顺序：${sources.join(' → ')}`);
  assert.deepEqual([...new Set(sources)], ['ths', 'eastmoney', 'baidugushitong', 'chinamoney']);
});

t('aaBench 已全部移除（id / 标签 / 图标 / i18n）', () => {
  assert.ok(!BOARD_IDS.includes('aaBench'));
  assert.ok(!Object.prototype.hasOwnProperty.call(BOARD_TAGS, 'aaBench'));
  assert.ok(!Object.prototype.hasOwnProperty.call(BOARD_ICONS, 'aaBench'));
  assert.ok(!SOURCE_SLUGS.includes('artificial-analysis'));
  const i18n = readFileSync(new URL('./i18n.js', import.meta.url), 'utf8');
  assert.ok(!i18n.includes('aaBench'), 'i18n.js 里还有 aaBench 文案');
  const boards = readFileSync(new URL('./boards.js', import.meta.url), 'utf8');
  assert.ok(!boards.includes('aaBench'), 'boards.js 里还有 aaBench');
});

t('★ 抓取脚本有直跑守卫（import 不产生网络副作用）', () => {
  assert.match(readFileSync(new URL('../../../scripts/fetch-stock-boards.mjs', import.meta.url), 'utf8'), /if \(isMain\)/, '缺直跑守卫');
});

console.log(`\n${pass} 项通过`);
