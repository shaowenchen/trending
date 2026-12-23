/**
 * Panel ids -- **single source of truth**; the publish set, header/footer nav,
 * and tests all derive from it.
 *
 * ## Why it lives in `assets/` (and not `src/site/`)
 * This list has **four** consumers: three run in Node, one runs in the browser:
 *
 *   - `assets/trend.js` (browser, ES module, imports it);
 *   - `assets/site.test.js` (Node) derives the page list from it;
 *   - `scripts/build-site.mjs` (Node) derives the publish set from it;
 *   - `src/site/nav.js` (build time) renders the header from it.
 *
 * The browser consumer is decisive: **the browser only gets files in the
 * publish set**. With it here, `trend.js` can import it via the sibling
 * relative path `./boards.js`; if it lived under `src/site/`, the `../../..`
 * import in `trend.js` would resolve online to
 * `https://<domain>/src/site/boards.js` -- a nonexistent URL, so **the whole
 * module fails to load** and the page shows nothing but blank (neither build nor
 * tests can see it, because they import by file path and always work locally).
 *
 * The two Node consumers importing `assets/` across directories is fine, but
 * not the reverse, so the truth can only live where the browser can reach it.
 *
 * Changing an id = changing the address: `site.test.js` asserts that "pages and
 * ids line up exactly".
 */
export const BOARD_IDS = [
  'trending',
  'liked',
  'downloaded',
  'eval',
  'aider',
  'spaces',
  'datasets',
  'papers',
  'aiNews',
  'aiPress',
  'repos',
  'ghTrending',
  'zhihu',
  'csdn',
  'juejin',
  'itzhijia',
  'huxiu',
  'aifaner',
  'zhongguancun',
  'bilibili',
  'weibo',
  'toutiao',
  'hupu',
  'douban',
  'zhidemai',
  'newmodels',
  'openrouter',
  'orCatalog',
  'orTrends',
  'orAuthors',
  'orPerf',
  'orApps',
  'swebench',
  // -- 2026-10-16: three new boards --
  // The order is the order within each topic section (`BOARD_ORDER` keeps
  // `BOARD_IDS` order inside a section).
  // Each is deliberately placed at the **end** of its topic section: they are
  // supplementary dimensions and should not push existing boards down (keeping
  // the order readers already know).
  'hnTop',         // News: HN front page live (different scope from the HN source in aiNews; see trend.js)
  'wikiAttention', // Platform insights: public attention for Wikipedia AI articles (the only public-attention metric)
  'googleTrends',  // Platform insights: Google daily search trends (by region)
  // -- 2026-10-16 (evening): two new video/lifestyle boards --
  // Both belong to the Chinese hot-list section (cn-hot), from a separate mirror
  // snapshot (video-boards.json, not the momoyu aggregate) -- the route is the
  // uapis mirror, at the same level as the 13 Chinese hot lists' momoyu:
  // "build-time snapshot + per-source fallback". WeChat Channels still has no
  // usable route (retest notes in docs/trend-sources.md), so there is no third
  // panel.
  'douyin',
  'xiaohongshu',
  // -- 2026-10-22: four Chinese boards via the uapis mirror (same video-boards.json) --
  'baidu',
  'v2ex',
  'qqnews',
  'kuaishou',
  // -- 2026-10-28: five new boards --
  'lmarena',      // Eval: human blind-test Elo
  'tbench',       // Eval: terminal tasks (agent capability)
  'wikiTop',      // Platform insights: Wikipedia official daily site-wide top reads (zh+en merged)
  'appStore',     // Platform insights: App Store China free chart (real downloads)
  'productHunt',  // Ecosystem: daily new products
  // -- 2026-12-21/23: stock + finance boards (topic `stock` 股票财经) --
  // Ordered by **source** so boards from the same source stay together in the
  // index bar and panel section: Tonghuashun → Eastmoney → Baidu Gushitong → ChinaMoney.
  // Tonghuashun (ths)
  'stockThs',          // Tonghuashun A-share hot list (hourly popularity)
  'stockIndustryFlow', // THS industry fund flow (50 rows)
  'stockConceptFlow',  // THS concept fund flow (50 rows)
  // Eastmoney
  'stockEm',           // Eastmoney A-share popularity
  'stockLhb',          // Eastmoney Dragon-Tiger list (LHB) ranked by net buy
  'stockZt',           // Eastmoney limit-up / consecutive-board pool
  'financeFlash',      // Eastmoney 7x24 finance flash (fast refresh group)
  'globalIndices',     // Eastmoney major global indices (13 rows)
  'commoditiesFx',     // Eastmoney commodities + USDCNH + dollar index (7 rows)
  'fundEtf',           // TTJJ index fund ranking (50 rows)
  'financeNews',       // Eastmoney finance headlines (30 rows)
  // Baidu Gushitong
  'stockBaiduCn',      // Baidu Stock A-share hot searches
  // ChinaMoney
  'rates',             // ChinaMoney Shibor rates (8 tenors + daily change)
];

/**
 * The two tags for each board -- **topic** (what kind of board it is) and
 * **source** (where the data comes from).
 *
 * ## Why tags live in **this** file
 * Tags appear in three places, and all three must agree:
 *   - panel header and footer on the board page (rendered by `trend.js`, client);
 *   - the `tags.html` / `tag.html` pages (generated at **build time**, same path
 *     via `src/site/nav.js`);
 *   - tests (Node).
 * Same reasoning as `BOARD_IDS`: there can only be one source of truth, or a
 * "missing tag on the page" error happens silently -- the page is just missing a
 * row, with no error.
 *
 * ## Two fields, both required
 *   - **topic**: the **category**. Each board has **exactly one**, and the six
 *     categories do not overlap -- so "click a topic tag" equals "view that
 *     category"; filtering is the categorization.
 *     (Old tags were not like this: `Models` appeared on more than half the
 *     boards, so clicking it was almost "view all".)
 *     `site.test.js` has an assertion for "exactly one, and a known topic".
 *   - **source**: where the data comes from. It is also **credibility**
 *     information -- the board's scope is defined by the source.
 *
 * ## Why values are slugs, not display text
 * Tag values go into URLs (`tag.html?t=models`). Slugs are shared by both
 * languages, so URLs stay stable, bookmarkable, and shareable; **display text**
 * comes from `tag.<slug>` in `i18n.js` based on the page language (Chinese
 * "Model Boards", English `Models`). If display text were the value, URLs
 * would change with language, and `tag.html?t=<localized label>` would be
 * broken on the English site. Kind detection (topic / source) is in `TAG_KINDS`.
 */
export const BOARD_TAGS = {
  // Model boards -- model heat, popularity, downloads, new releases, usage, catalog
  trending: { topic: 'models', source: 'huggingface' },
  liked: { topic: 'models', source: 'huggingface' },
  downloaded: { topic: 'models', source: 'huggingface' },
  newmodels: { topic: 'models', source: 'models-dev' },
  openrouter: { topic: 'models', source: 'openrouter' },
  orCatalog: { topic: 'models', source: 'openrouter' },
  // Eval boards -- score-driven boards (human eval / real coding tasks)
  eval: { topic: 'benchmarks', source: 'huggingface' },
  aider: { topic: 'benchmarks', source: 'aider' },
  swebench: { topic: 'benchmarks', source: 'swe-bench' },
  // Ecosystem -- things that grow around models
  spaces: { topic: 'ecosystem', source: 'huggingface' },
  datasets: { topic: 'ecosystem', source: 'huggingface' },
  papers: { topic: 'ecosystem', source: 'huggingface' },
  repos: { topic: 'ecosystem', source: 'github' },
  ghTrending: { topic: 'ecosystem', source: 'github' },
  // Platform insights -- trends observed on one platform (usage, share, performance, apps)
  orTrends: { topic: 'platform', source: 'openrouter' },
  orAuthors: { topic: 'platform', source: 'openrouter' },
  orPerf: { topic: 'platform', source: 'openrouter' },
  orApps: { topic: 'platform', source: 'openrouter' },
  // News -- news snapshots. Both boards are **multi-source aggregates** (8
  // aggregator sources / 8 first-party outlets), so the source is "aggregator",
  // not any single outlet.
  aiNews: { topic: 'news', source: 'aggregator' },
  aiPress: { topic: 'news', source: 'aggregator' },
  // HN front page live: single source (Hacker News itself), so the source is
  // it, not 'aggregator' (the label for multi-source platters like aiNews/aiPress)
  hnTop: { topic: 'news', source: 'hackernews' },
  // The two public-attention boards: source is each platform itself
  wikiAttention: { topic: 'platform', source: 'wikipedia' },
  googleTrends: { topic: 'platform', source: 'google' },
  // Chinese hot lists -- 13 platform hot lists from the same aggregate snapshot,
  // but **each counts as its own source** (so "click Weibo" filters to just the
  // Weibo board, not all 13 together)
  zhihu: { topic: 'cn-hot', source: 'zhihu' },
  csdn: { topic: 'cn-hot', source: 'csdn' },
  juejin: { topic: 'cn-hot', source: 'juejin' },
  itzhijia: { topic: 'cn-hot', source: 'itzhijia' },
  huxiu: { topic: 'cn-hot', source: 'huxiu' },
  aifaner: { topic: 'cn-hot', source: 'aifaner' },
  zhongguancun: { topic: 'cn-hot', source: 'zhongguancun' },
  bilibili: { topic: 'cn-hot', source: 'bilibili' },
  weibo: { topic: 'cn-hot', source: 'weibo' },
  toutiao: { topic: 'cn-hot', source: 'toutiao' },
  hupu: { topic: 'cn-hot', source: 'hupu' },
  douban: { topic: 'cn-hot', source: 'douban' },
  zhidemai: { topic: 'cn-hot', source: 'zhidemai' },
  // Video/lifestyle hot lists: same section as the 13 Chinese hot lists
  // (cn-hot), but from an independent mirror (uapis aggregate), not the momoyu
  // snapshot -- see scripts/fetch-video-boards.mjs
  douyin: { topic: 'cn-hot', source: 'douyin' },
  xiaohongshu: { topic: 'cn-hot', source: 'xiaohongshu' },
  baidu: { topic: 'cn-hot', source: 'baidu' },
  v2ex: { topic: 'cn-hot', source: 'v2ex' },
  qqnews: { topic: 'cn-hot', source: 'qqnews' },
  kuaishou: { topic: 'cn-hot', source: 'kuaishou' },
  lmarena: { topic: 'benchmarks', source: 'lmarena' },
  tbench: { topic: 'benchmarks', source: 'tbench' },
  wikiTop: { topic: 'platform', source: 'wikipedia' },
  appStore: { topic: 'platform', source: 'appstore' },
  productHunt: { topic: 'ecosystem', source: 'producthunt' },
  // Stock boards -- each source is its own board (same logic as Chinese hot lists: clicking "Tonghuashun" shows only that one)
  stockThs: { topic: 'stock', source: 'ths' },
  stockEm: { topic: 'stock', source: 'eastmoney' },
  stockBaiduCn: { topic: 'stock', source: 'baidugushitong' },
  stockLhb: { topic: 'stock', source: 'eastmoney' },
  stockZt: { topic: 'stock', source: 'eastmoney' },
  // 2026-12-23: financial news flash (Eastmoney 7x24) lives in the same `stock` topic as the stock boards
  financeFlash: { topic: 'stock', source: 'eastmoney' },
  stockIndustryFlow: { topic: 'stock', source: 'ths' },
  stockConceptFlow: { topic: 'stock', source: 'ths' },
  globalIndices: { topic: 'stock', source: 'eastmoney' },
  commoditiesFx: { topic: 'stock', source: 'eastmoney' },
  fundEtf: { topic: 'stock', source: 'eastmoney' },
  financeNews: { topic: 'stock', source: 'eastmoney' },
  rates: { topic: 'stock', source: 'chinamoney' },
};

/**
 * Topic categories -- **order is display order** (`tags.html` grouping and
 * `tag.html` ordering both follow it). Six non-overlapping categories; each
 * board lands in exactly one: the first four are AI-related, the last two are
 * news and Chinese hot lists.
 */
export const TOPIC_SLUGS = ['models', 'benchmarks', 'ecosystem', 'platform', 'news', 'cn-hot', 'stock'];

/**
 * Data sources -- order is display order: first the AI board sources, then the
 * platforms of the 13 Chinese hot lists (they come from the same aggregate
 * snapshot, but each counts as its own source -- so "click Weibo" filters to
 * just that board). Kept separate from topics so "browse by source" and "browse
 * by topic" are two visible paths.
 */
export const SOURCE_SLUGS = [
  'huggingface',
  'aider',
  'github',
  'models-dev',
  'openrouter',
  'swe-bench',
  'aggregator',
  // Source of the HN front-page live board (single source, distinct from the 'aggregator' multi-source platter)
  'hackernews',
  // Sources of the two public-attention boards
  'wikipedia',
  'google',
  'zhihu',
  'csdn',
  'juejin',
  'itzhijia',
  'huxiu',
  'aifaner',
  'zhongguancun',
  'bilibili',
  'weibo',
  'toutiao',
  'hupu',
  'douban',
  'zhidemai',
  // Two sources for video/lifestyle hot lists (independent mirror snapshots; see fetch-video-boards.mjs)
  'douyin',
  'xiaohongshu',
  // -- 2026-10-22: four Chinese boards via the uapis mirror (same video-boards.json) --
  'baidu',
  'v2ex',
  'qqnews',
  'kuaishou',
  // -- 2026-10-28: **source** slugs for new boards (★ not panel ids) --
  // wikiTop's source is the existing 'wikipedia', so no duplicate entry.
  'lmarena',      // LMArena arena (human blind-test Elo)
  'tbench',       // Terminal-Bench (terminal tasks)
  'appstore',     // App Store China free chart
  'producthunt',  // Product Hunt daily new products
  // -- 2026-12-21: source slugs for stock boards (★ not panel ids; 'baidu' is
  // taken by Baidu Hot Searches, so Baidu Stock uses 'baidugushitong') --
  'ths',            // Tonghuashun
  'eastmoney',      // Eastmoney
  'chinamoney',     // ChinaMoney (Shibor)
  'baidugushitong', // Baidu Stock
];

/**
 * All tags -- topics first, then sources. The order is stable so pages render
 * directly from it without sorting each time, and it will not shuffle between
 * builds due to Map iteration-order trivia.
 */
export const ALL_TAGS = [...TOPIC_SLUGS, ...SOURCE_SLUGS];

/** Which kind each tag belongs to -- **derived** from the two lists above, no hand-written second source of truth to drift. */
export const TAG_KINDS = Object.fromEntries([
  ...TOPIC_SLUGS.map((slug) => [slug, 'topic']),
  ...SOURCE_SLUGS.map((slug) => [slug, 'source']),
]);

/** Tags under one kind, in `ALL_TAGS` order (keeps page ordering stable) */
export function tagsOfKind(kind) {
  return ALL_TAGS.filter((tag) => (TAG_KINDS[tag] || 'topic') === kind);
}

/** Board ids under one tag (in `BOARD_IDS` order, keeping page ordering stable) */
export function boardsWithTag(tag) {
  return BOARD_IDS.filter((id) => {
    const t = BOARD_TAGS[id];
    return !!t && (t.topic === tag || t.source === tag);
  });
}

/**
 * A board's own tags -- **topic first, source second** (that is the display
 * order on cards). It is the inverse of `boardsWithTag`, used by `trend.js` to
 * render tag chips in the panel header/footer.
 */
export function tagsOfBoard(id) {
  const t = BOARD_TAGS[id];
  return t ? [t.topic, t.source] : [];
}

/**
 * Panel icons -- same source as the inline SVG icon table in `assets/ui.js`
 * (values are keys of `ICONS`).
 *
 * ## Why it lives **here** (instead of staying in `src/site/nav.js`)
 * After the flat site, `trend.js` needs to **pre-build skeletons** in the
 * browser (each panel's icon must exist first so the lazy-load observer has
 * something to watch), and `icon()` in `ui.js` **throws directly** on an
 * unregistered icon name (see `ui.js`). The icon name thus became the truth for
 * "will panel rendering crash?". There can only be one truth: it used to live
 * in `src/site/nav.js` (build time), unreachable by the browser, so a second
 * `BOARD_ICONS` was kept there for the tags pages -- the two would drift sooner
 * or later (change one icon on one side -> a panel ships as "unknown icon: xxx").
 * After moving here, `nav.js` imports the same file across directories; there
 * is no second copy.
 *
 * When adding a panel, add an entry here: a missing entry silently falls back to
 * `'box'` (the skeleton does not crash, but the icon is wrong).
 */
export const BOARD_ICONS = {
  trending: 'trending',
  liked: 'heart',
  downloaded: 'download',
  eval: 'trophy',
  aider: 'code',
  spaces: 'cube',
  datasets: 'layers',
  papers: 'file',
  aiNews: 'file',
  aiPress: 'file',
  repos: 'star',
  ghTrending: 'trending',
  zhihu: 'file',
  csdn: 'code',
  juejin: 'code',
  itzhijia: 'monitor',
  huxiu: 'file',
  aifaner: 'monitor',
  zhongguancun: 'monitor',
  bilibili: 'monitor',
  weibo: 'trending',
  toutiao: 'trending',
  hupu: 'trending',
  douban: 'star',
  zhidemai: 'star',
  newmodels: 'box',
  openrouter: 'bolt',
  orCatalog: 'database',
  orTrends: 'trending',
  orAuthors: 'database',
  orPerf: 'bolt',
  orApps: 'cube',
  swebench: 'code',
  // The three boards added 2026-10-16. ★ A missing entry **silently** falls
  // back to 'box' (skeleton fine, icon wrong), so these three got clear icons:
  //   hnTop        -- trending (front-page ranking, same shape as weibo/toutiao)
  //   wikiAttention-- file (encyclopedia article; same "document" notion as papers/aiNews)
  //   googleTrends -- trending (search trends, same as above)
  // Deliberately **not** 'globe': that is reserved for the language switch (the
  // header link); reusing it for a panel icon would make the globe symbol mean
  // two things at once.
  hnTop: 'trending',
  wikiAttention: 'file',
  googleTrends: 'trending',
  // Video/lifestyle hot lists: douyin uses 'bolt' (the "fast" of short video) --
  // 'trending' is already used by 7 boards but the meaning (heat rising) also
  // fits; xhs uses 'heart' (lifestyle / recommendations).
  // Deliberately not 'monitor': that is "news site" semantics (IT Home / Aifaner
  // group), which short-video platforms are not.
  douyin: 'bolt',
  xiaohongshu: 'heart',
  // Baidu: search (use 'search' instead of file? no such icon -> use 'trending')
  baidu: 'trending',
  v2ex: 'code',
  qqnews: 'monitor',
  kuaishou: 'bolt',
  // 2026-10-28
  lmarena: 'trophy',       // arena ranking
  tbench: 'code',          // terminal tasks
  wikiTop: 'file',         // encyclopedia article
  appStore: 'download',    // download chart
  productHunt: 'star',     // new products
  // 2026-12-21 stock boards: heat-board semantics all fit; distinct icons avoid a
  // same-icon wall in one section (ths popularity/trending, em market/bolt,
  // Baidu A-share monitor)
  stockThs: 'trending',
  stockEm: 'bolt',
  stockBaiduCn: 'monitor',
  // 2026-12-23: LHB (ranking), limit-up ladder (trending), finance flash (bolt/realtime)
  stockLhb: 'trophy',
  stockZt: 'trending',
  financeFlash: 'bolt',
  // 2026-12-23 extended finance boards
  stockIndustryFlow: 'database',
  stockConceptFlow: 'layers',
  globalIndices: 'trending',
  commoditiesFx: 'box',
  fundEtf: 'star',
  financeNews: 'file',
  rates: 'monitor',
};

/**
 * **Display order** of panels on the page -- grouped into the six topics (in
 * `TOPIC_SLUGS` order), with `BOARD_IDS` order inside each section. The flat
 * site skeleton renders in this order, so same-category boards sit together,
 * while `BOARD_IDS` itself does not need reordering for layout (it is also the
 * stable list for other consumers).
 *
 * It is **derived**, not a hand-written second copy: add an id to `BOARD_IDS`
 * and a topic in `BOARD_TAGS`, and it appears in that section automatically
 * (`site.test.js` asserts "every id appears exactly once").
 */
export const BOARD_ORDER = TOPIC_SLUGS.flatMap((topic) => boardsWithTag(topic));
