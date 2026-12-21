#!/usr/bin/env node
/**
 * 2026-12-21 股票榜（topic 'stock'，5 快照 3 来源）的解析器测试。
 *
 * fixture 全部取自当日真实响应（只裁条数，字段逐字保留）。盯的是最容易
 * 静默坏掉的地方：
 *   · 同花顺：rise_and_fall 百分数 → changePct；rate 字符串人气值；
 *   · 东方财富：sc（SZ002467）→ secid 前缀（SH→1 其余→0）；行情缺失时留空不冒充；
 *   · 百度：pxChangeRate 文本 "+10.20%" → 数字；空名/空代码剔除；
 *   · 前端 flatten：链接拼装（同花顺 stockpage / 东财 quote / 百度 gushitong）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STOCK_BOARDS, normalizeThs, normalizeEm, normalizeBaidu, normalizeXq, xqPrefixedSymbol } from '../../../scripts/fetch-stock-boards.mjs';
import { flattenStockThs, flattenStockEm, flattenStockBaidu, flattenStockXq, stockDelta } from './trend.js';
import { BOARD_IDS, BOARD_TAGS, TOPIC_SLUGS, SOURCE_SLUGS, BOARD_ICONS } from './boards.js';

let pass = 0;
const t = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

console.log('\n股票榜解析器测试（2026-12-21）');

/* ---------------- 同花顺 ---------------- */

t('★ normalizeThs：真实响应 → 条目（rise_and_fall 百分数 / rate 字符串人气）', () => {
  const json = {
    status_code: 0,
    data: {
      stock_list: [
        { market: 33, code: '002268', rate: '681644.0', rise_and_fall: 7.5444, name: '电科网安', hot_rank_chg: 0, tag: { concept_tag: ['数字货币', '跨境支付(CIPS)'] }, order: 1 },
        { market: 33, code: '002086', rate: '611235.0', rise_and_fall: -6.9355, name: '东方海洋', hot_rank_chg: 3, tag: { concept_tag: ['预制菜'] }, order: 2 },
        { code: '', name: '坏行' }, // 无代码 → 丢
      ],
    },
  };
  const items = normalizeThs(json);
  assert.equal(items.length, 2);
  assert.equal(items[0].rank, 1);
  assert.equal(items[0].changePct, 7.54, '百分数四舍五入到 2 位');
  assert.equal(items[0].hot, 681644, '字符串人气值转数字');
  assert.deepEqual(items[0].concepts, ['数字货币', '跨境支付(CIPS)']);
  assert.equal(items[1].changePct, -6.94);
});

t('normalizeThs：空输入不炸、上限 50 条', () => {
  assert.deepEqual(normalizeThs(null), []);
  assert.deepEqual(normalizeThs({ data: {} }), []);
  const many = { data: { stock_list: Array.from({ length: 80 }, (_, i) => ({ code: `1${i}`, name: `n${i}`, order: i + 1, rise_and_fall: 1, rate: '1' })) } };
  assert.equal(normalizeThs(many).length, 50);
});

/* ---------------- 东方财富 ---------------- */

t('★ normalizeEm：人气榜 + push2 行情 → 条目（sc 前缀 / 名字连接）', () => {
  const rankJson = { data: [
    { sc: 'SH601360', rk: 1 },
    { sc: 'SZ002467', rk: 2 },
    { sc: 'BADCODE', rk: 3 }, // 非法 sc → 丢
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

/* ---------------- 百度股市通 ---------------- */

t('★ normalizeBaidu：真实响应 → 条目（"+10.20%" 文本 → 数字，rank 自排）', () => {
  const json = { ResultCode: '0', Result: { list: { headers: [], body: [
    { name: '江淮汽车', pxChangeRate: '-0.72%', heat: '1938000', blockName: '商用车', code: '600418', exchange: 'SH' },
    { name: '协鑫集成', pxChangeRate: '+10.20%', heat: '1269000', blockName: '光伏设备', code: '002506', exchange: 'SZ' },
    { name: '', code: '000001' }, // 空名 → 丢
  ] } } };
  const items = normalizeBaidu(json);
  assert.equal(items.length, 2);
  assert.equal(items[0].rank, 1, 'rank 按返回顺序自排');
  assert.equal(items[0].changePct, -0.72);
  assert.equal(items[1].changePct, 10.2);
  assert.equal(items[0].heat, 1938000);
  assert.equal(items[1].blockName, '光伏设备');
});

t('normalizeBaidu：空输入不炸', () => {
  assert.deepEqual(normalizeBaidu(null), []);
  assert.deepEqual(normalizeBaidu({ Result: {} }), []);
});

/* ---------------- 前端 flatten：链接与形状 ---------------- */

const snap = (items) => ({ key: 'k', name: 'k', fetchedAt: '2026-12-21T00:00:00.000Z', items });

t('flattenStockThs：拼同花顺行情页链接', () => {
  const rows = flattenStockThs(snap([{ rank: 1, code: '002268', name: '电科网安', changePct: 7.54, hot: 681644, rankChg: 0, concepts: ['数字货币'] }]));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, 'https://stockpage.10jqka.com.cn/002268/');
  assert.deepEqual(rows[0].concepts, ['数字货币']);
});

/* ---------------- 雪球（2026-12-21，公开 SSR 页） ---------------- */

t('★ normalizeXq：真实 SSR 页（含 :undefined）→ 8 条（HK 补前缀 / A 股保留 / 美股原样）', () => {
  const html =
    '<script id="initStore">window.__INITIAL_STORE__ = {"initStore":{"rankList":[' +
    '{"type":10,"code":"NVDA","name":"英伟达","value":6406,"increment":131,"rank_change":0,"symbol":"NVDA","percent":2.5,"current":141.22,"chg":3.45,"exchange":"NASDAQ","stock_type":0},' +
    '{"type":10,"code":"00100","name":"MINIMAX-W","value":4845,"increment":-35,"rank_change":0,"symbol":"00100","percent":13.16,"current":247.6,"chg":28.8,"exchange":"HK","stock_type":30},' +
    '{"type":10,"code":"SH603360","name":"百傲化学","value":4184,"increment":-16,"rank_change":0,"symbol":"SH603360","percent":9.97,"current":13.13,"chg":1.19,"exchange":"SH","stock_type":11},' +
    '{"code":"","name":"坏行"}' +
    '],"page":undefined,"isLogin":undefined}};</script>';
  const items = normalizeXq(html);
  assert.equal(items.length, 3, '空 symbol 的行被剔除');
  assert.equal(items[0].symbol, 'NVDA', '美股 ticker 原样');
  assert.equal(items[1].symbol, 'HK00100', '5 位数字补 HK 前缀');
  assert.equal(items[2].symbol, 'SH603360', 'A 股已带前缀保留');
  assert.equal(items[1].exchange, 'HK');
  assert.equal(items[1].changePct, 13.16);
  assert.equal(items[1].price, 247.6);
  assert.equal(items[1].heat, 4845);
  assert.equal(items[1].heatChange, -35);
  assert.equal(items[0].rank, 1);
});

t('normalizeXq：结构变了 / 没有 initStore / JSON 坏 → 空数组（保留旧快照的语义）', () => {
  assert.deepEqual(normalizeXq('<html>页面改版</html>'), []);
  assert.deepEqual(normalizeXq(''), []);
  assert.deepEqual(normalizeXq('<script id="initStore">window.__INITIAL_STORE__ = {坏 JSON};</script>'), []);
});

t('xqPrefixedSymbol：SZ / 纯数字 5 位 / 空', () => {
  assert.equal(xqPrefixedSymbol('SZ300308', 'SZ'), 'SZ300308');
  assert.equal(xqPrefixedSymbol('300308', 'SZ'), '300308', '非 5 位数字不臆造前缀');
  assert.equal(xqPrefixedSymbol('09888', 'HK'), 'HK09888');
});

t('flattenStockXq：拼雪球行情页链接（xueqiu.com/S/<symbol>）', () => {
  const rows = flattenStockXq(snap([{ rank: 1, name: 'MINIMAX-W', symbol: 'HK00100', exchange: 'HK', changePct: 13.16, price: 247.6, heat: 4845, heatChange: -35, rankChg: 0 }]));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, 'https://xueqiu.com/S/HK00100');
  assert.equal(rows[0].heatChange, -35);
});

t('flattenStockEm：sc → quote.eastmoney 链接', () => {
  const rows = flattenStockEm(snap([{ rank: 1, sc: 'SH601360', code: '601360', name: '三六零', changePct: 10.05, price: 8.76 }]));
  assert.equal(rows[0].url, 'https://quote.eastmoney.com/sh601360.html');
});

t('flattenStockBaidu：market 前缀进链接（ab/hk/us）', () => {
  const it = { rank: 1, code: '09888', name: '百度集团-W', changePct: 4.24, heat: 951000, blockName: '媒体及娱乐' };
  assert.equal(flattenStockBaidu(snap([it]), 'ab')[0].url, 'https://gushitong.baidu.com/stock/ab-09888');
  assert.equal(flattenStockBaidu(snap([it]), 'hk')[0].url, 'https://gushitong.baidu.com/stock/hk-09888');
  assert.equal(flattenStockBaidu(snap([it]), 'us')[0].url, 'https://gushitong.baidu.com/stock/us-09888');
});

t('★ stockDelta：涨跌用颜色 + 箭头双通道，空值不冒充', () => {
  assert.ok(stockDelta(7.54).includes('delta stock-delta up') && stockDelta(7.54).includes('▲'));
  assert.ok(stockDelta(-6.94).includes('delta stock-delta down') && stockDelta(-6.94).includes('▼'));
  assert.ok(stockDelta(0).includes('stock-delta flat'));
  assert.ok(stockDelta(null).includes('—'));
});

/* ---------------- 面板清单对齐 ---------------- */

t('★ 六张股票榜都有：id / topic=stock / 来源 / 图标 / 快照 key', () => {
  const stockIds = BOARD_IDS.filter((id) => BOARD_TAGS[id]?.topic === 'stock');
  assert.deepEqual(stockIds, ['stockXq', 'stockThs', 'stockEm', 'stockBaiduCn', 'stockBaiduHk', 'stockBaiduUs']);
  assert.ok(TOPIC_SLUGS.includes('stock'), "TOPIC_SLUGS 缺 'stock'");
  for (const s of ['ths', 'eastmoney', 'baidugushitong', 'xueqiu']) {
    assert.ok(SOURCE_SLUGS.includes(s), `SOURCE_SLUGS 缺 '${s}'`);
  }
  assert.ok(!SOURCE_SLUGS.includes('baidu') || SOURCE_SLUGS.indexOf('baidugushitong') !== SOURCE_SLUGS.indexOf('baidu'), 'baidugushitong 与 baidu 是两个 slug');
  for (const id of stockIds) assert.ok(BOARD_ICONS[id], `${id} 缺图标`);
  assert.deepEqual(STOCK_BOARDS.map((b) => b.key), ['stock-xq', 'stock-ths', 'stock-em', 'stock-baidu-cn', 'stock-baidu-hk', 'stock-baidu-us']);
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
