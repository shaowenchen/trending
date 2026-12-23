/**
 * Bilingual dictionary -- **the single source for all visitor-facing copy**.
 *
 * ## Why not "Chinese/English strings scattered in pages + a toggle"
 * The page skeleton is **hand-written static files** (`web/public/*.html`),
 * while panel copy is all rendered by the client (`trend.js`). If each kept its
 * own copy, the English site would inevitably end up half-translated
 * ("English header + Chinese panels"), and the two sides would drift further
 * apart over time. So panel copy always comes from here; fixed skeleton copy is
 * kept bilingual by hand.
 *
 * ## Why English is a separate directory (/en/) instead of a toggle button
 * A client-side toggle has only one URL, so search engines index only one
 * language and English long-tail traffic is lost. Separate URLs let both
 * languages be indexed and let hreflang declare "these two addresses are the
 * same page in two languages" (avoiding duplicate content).
 * Query-param style like `?lang=en` is **not** used -- it would be treated as a
 * parameter variant of the same page.
 *
 * ## Why skeleton copy is not in the dictionary
 * There is no server here; skeleton copy is **written directly in each page
 * file** (each language's copy is its own, never stuffing both languages into
 * one page and hiding one with CSS). The dictionary keeps only the keys the
 * **client** needs.
 *
 * ## Conventions
 * - Dotted hierarchical keys; both languages **must have identical keys**, and
 *   missing keys fail tests directly.
 * - Chinese is the "source", English the translation; both are for **visitors**;
 *   comments never enter the dictionary.
 * - Strings here **contain no HTML**. Interpolation uses `{name}` placeholders
 *   replaced by `t()`.
 */

export const LOCALES = ['zh', 'en'];
export const DEFAULT_LOCALE = 'zh';

/**
 * ★ About hreflang: this site has **no** hreflang (nor canonical / og:url),
 * intentionally removed, not forgotten:
 *
 *   Addresses in those tags **must be absolute URLs**, and absolute URLs can
 *   only come from "where it is deployed". This site is pure static with
 *   relative paths (see README "Why everything is relative"), and nothing knows
 *   whether the site is mounted at `https://<user>.github.io/<repo>/` or at a
 *   custom domain root -- hard-coding one would pin the site to one address.
 *
 * The cost is explicit: there is **no** search-engine translation declaration
 * between the two language versions, so structurally similar Chinese and English
 * pages could be treated as duplicate content. What it buys is "deploy at
 * another address without changing code". To bring it back properly, read a
 * `SITE_URL` environment variable at build time and inject it, rather than
 * hard-coding the domain in code.
 */

const zh = {
  // -- Panel titles --
  'p.trending.title': '正在流行的模型',
  'p.liked.title': '最受喜欢的模型',
  'p.downloaded.title': '下载最多的模型',
  'p.eval.title': '开源模型评测榜',
  'p.aider.title': '编程能力榜',
  'p.spaces.title': '正在流行的 AI 应用',
  'p.datasets.title': '正在流行的数据集',
  'p.papers.title': '每日论文热榜',
  'p.aiNews.title': 'AI 新闻热点',
  'p.aiPress.title': 'AI 官方要闻',
  'p.repos.title': '高星 AI 开源项目',
  'p.zhihu.title': '知乎热榜',
  'p.csdn.title': 'CSDN 热榜',
  'p.juejin.title': '掘金热榜',
  'p.itzhijia.title': 'IT之家热榜',
  'p.huxiu.title': '虎嗅热榜',
  'p.aifaner.title': '爱范儿热榜',
  'p.zhongguancun.title': '中关村在线热榜',
  'p.bilibili.title': 'B站热榜',
  'p.weibo.title': '微博热搜',
  'p.toutiao.title': '今日头条热榜',
  'p.hupu.title': '虎扑步行街热榜',
  'p.douban.title': '豆瓣热话',
  'p.zhidemai.title': '值得买热榜',
  // Video/lifestyle hot lists (uapis mirror snapshots; see fetch-video-boards.mjs).
  'p.douyin.title': '抖音热榜',
  'p.xiaohongshu.title': '小红书热榜',
  'p.baidu.title': '百度热搜',
  'p.v2ex.title': 'V2EX 热帖',
  'p.qqnews.title': '腾讯新闻热点',
  'p.kuaishou.title': '快手热榜',
  // -- 2026-10-28: five new boards --
  'p.lmarena.title': 'LMArena 竞技场榜',
  'p.tbench.title': 'Terminal-Bench 终端任务榜',
  'p.wikiTop.title': '维基百科全球热词',
  'p.appStore.title': 'App Store 中国区免费榜',
  'p.productHunt.title': 'Product Hunt 今日新品',
  'p.stockThs.title': '同花顺 A 股热榜',
  'p.stockEm.title': '东方财富 A 股人气榜',
  'p.stockBaiduCn.title': '百度股市通 A 股热搜',
  'p.stockLhb.title': '东方财富龙虎榜',
  'p.stockZt.title': '东方财富涨停连板池',
  'p.financeFlash.title': '东方财富 7×24 快讯',
  'p.stockIndustryFlow.title': '同花顺行业资金流',
  'p.stockConceptFlow.title': '同花顺概念资金流',
  'p.globalIndices.title': '全球主要指数',
  'p.commoditiesFx.title': '大宗商品与汇率',
  'p.fundEtf.title': '指数基金排行',
  'p.financeNews.title': '东方财富财经要闻',
  'p.rates.title': 'Shibor 利率',
  'p.ghTrending.title': 'GitHub Trending',
  'p.newmodels.title': '最新发布的模型',
  'p.openrouter.title': 'OpenRouter 模型用量榜',
  'p.orCatalog.title': 'OpenRouter 模型库',
  'p.orTrends.title': 'OpenRouter 上升榜',
  'p.orTrends.climbing': '上升榜',
  'p.orTrends.breakouts': '突破榜',
  'p.orAuthors.title': 'OpenRouter 厂商份额',
  'p.orPerf.title': 'OpenRouter 性能榜',
  'p.orPerf.latency': '延迟',
  'p.orPerf.throughput': '吞吐',
  'p.orApps.title': 'OpenRouter 应用榜',
  'p.orApps.day': '应用 · 本日',
  'p.orApps.week': '应用 · 本周',
  'p.orApps.image': '图像模型',
  'p.orApps.video': '视频模型',
  'p.orApps.audio': '语音模型',
  'p.swebench.title': 'SWE-bench',

  // -- 2026-10-16: three new boards --
  'p.hnTop.title': 'Hacker News 首页',
  'p.wikiAttention.title': '维基百科 AI 词条关注度',
  'p.googleTrends.title': 'Google 搜索趋势',

  // -- Tags (`boards.js` slugs -> visitor-facing text) --
  // Slugs go into URLs (`tag.html?t=models`, shared by both languages); here
  // only **display text** lives, so the Chinese site shows the localized
  // Chinese label and the English site shows "Models" while the URL stays the same.
  // The four topic categories do not overlap and each board has exactly one --
  // see BOARD_TAGS in `boards.js`.
  'tag.models': '模型榜',
  'tag.benchmarks': '评测榜',
  'tag.ecosystem': '社区生态',
  'tag.platform': '平台洞察',
  'tag.news': '资讯',
  'tag.cn-hot': '中文热榜',
  'tag.stock': '股票财经',
  'tag.huggingface': 'HuggingFace',
  'tag.aider': 'Aider',
  'tag.github': 'GitHub',
  'tag.models-dev': 'models.dev',
  'tag.openrouter': 'OpenRouter',
  'tag.swe-bench': 'SWE-bench',
  // Both news boards are multi-source aggregates with no single outlet -- a separate source tag
  'tag.aggregator': '多源聚合',
  // HN front-page live is a single source (Hacker News itself)
  'tag.hackernews': 'Hacker News',
  // Sources of the two public-attention boards
  'tag.wikipedia': '维基百科',
  'tag.google': 'Google',
  // Platforms of the 13 Chinese hot lists (clicking filters to that one board)
  'tag.zhihu': '知乎',
  'tag.csdn': 'CSDN',
  'tag.juejin': '掘金',
  'tag.itzhijia': 'IT之家',
  'tag.huxiu': '虎嗅',
  'tag.aifaner': '爱范儿',
  'tag.zhongguancun': '中关村在线',
  'tag.bilibili': 'B站',
  'tag.weibo': '微博',
  'tag.toutiao': '今日头条',
  'tag.hupu': '虎扑',
  'tag.douban': '豆瓣',
  'tag.zhidemai': '值得买',
  'tag.douyin': '抖音',
  'tag.xiaohongshu': '小红书',
  'tag.baidu': '百度',
  'tag.v2ex': 'V2EX',
  'tag.qqnews': '腾讯新闻',
  'tag.kuaishou': '快手',
  'tag.lmarena': 'LMArena',
  'tag.tbench': 'Terminal-Bench',
  'tag.appstore': 'App Store',
  'tag.producthunt': 'Product Hunt',
  'tag.ths': '同花顺',
  'tag.eastmoney': '东方财富',
  'tag.chinamoney': '中国货币网',
  'tag.baidugushitong': '百度股市通',

  // -- Column / field names --
  'col.rank': '#',
  'col.model': '模型',
  'col.app': '应用',
  'col.dataset': '数据集',
  'col.paper': '论文',
  'col.repo': '仓库',
  'col.task': '任务',
  'col.sdk': 'SDK',
  'col.lang': '语言',
  'col.org': '机构',
  'col.provider': '服务商',
  'col.date': '日期',
  'col.release': '发布日期',
  'col.submitted': '提交日期',
  'col.avg': '平均',
  'col.score': '解决率',
  'col.rate': '通过率',
  'col.params': '参数(B)',
  'col.context': '上下文',
  'col.priceIn': '输入价',
  'col.priceOut': '输出价',
  'col.cost': '成本',
  'col.votes': '点赞',
  'col.likes': '喜欢',
  'col.downloads': '下载',
  // OpenRouter panel only: the only board measured by **token usage**
  'col.orTokens': 'Token 用量',
  'col.orShare': '占比',
  'col.orRequests': '请求数',
  'col.orGrowth': '周环比',
  'col.orWeekTokens': '本周 token',
  'col.orPrevWeek': '上周 token',
  'col.orLatency': '延迟',
  'col.orThroughput': '吞吐',
  'col.orReqCount': '请求数',
  'col.orProvider': '最快 provider',
  'col.stars': '总星标',
  'col.title': '标题',
  'col.source': '来源',
  'col.hot': '热度',
  'col.starsToday': '今日新增星',
  // Columns for the three boards added 2026-10-16
  'col.comments': '评论',
  'col.views': '浏览量',
  // Column names for the five boards added 2026-10-28
  'col.elo': 'Elo 分',
  'col.agent': 'Agent',
  'col.trials': '试验数',
  'col.developer': '开发者',
  'col.genre': '分类',
  'col.tagline': '一句话简介',
  'col.author': '作者',
  'col.keyword': '热搜词',
  'col.news': '相关新闻',
  'col.wikiTrend': '7 日走势',
  'col.desc': '描述',
  'col.modality': '模态',
  'col.gained': '本期新增',
  'col.trending': '趋势分',
  'col.weekStars': '本周新增星标',
  'col.change': '涨跌幅',
  'col.popularity': '人气',
  'col.stockPrice': '最新价',
  'col.netBuy': '净买额',
  'col.buy': '买入',
  'col.sell': '卖出',
  'col.reason': '上榜原因',
  'col.limitUp': '连板',
  'col.industry': '行业',
  'col.sealTime': '封板时间',
  'col.time': '时间',
  'col.last': '最新',
  'col.index': '指数',
  'col.inflow': '流入',
  'col.outflow': '流出',
  'col.netAmount': '净额',
  'col.companies': '公司家数',
  'col.leader': '领涨股',
  'col.leaderChange': '领涨股涨幅',
  'col.term': '期限',
  'col.ratePct': '利率',
  'col.changeBp': '变动 bp',
  'col.nav': '单位净值',
  'col.return1m': '近1月',
  'col.return1y': '近1年',

  // -- Interactive controls --
  'ui.search': '搜索…',
  'ui.searchModels': '按模型名搜索…',
  // OpenRouter panel: the part the catalog (/api/v1/models, 464 chat models)
  // does not cover; usage rows (audio/video/embedding etc.) have no display
  // name and can only show the slug -- label it so readers do not think that row
  // was always written that way
  'ui.orSlugOnly': '无显示名',
  'ui.orImages': '张图像',
  'ui.orHours': '小时视频',
  'ui.orChars': '字符',
  'ui.searchApps': '按应用名搜索…',
  'ui.searchDatasets': '按数据集名搜索…',
  'ui.searchPapers': '按标题搜索…',
  'ui.searchModelsProviders': '按模型或服务商搜索…',
  'ui.searchModelsOrgs': '按模型或机构搜索…',
  'ui.searchRepos': '按仓库名或描述搜索…',
  'ui.searchNews': '按标题或来源搜索…',
  // HN front page: distinguish external links from self posts (Ask/Show HN have no external URL; destination is the discussion page)
  'ui.hnExternal': '外链',
  'ui.hnDiscuss': '讨论',
  // Google Trends: mainland China is not a region (geo=CN returned 400 in testing); note it so readers do not think it is missing
  'ui.allSources': '全部来源',
  'ui.allGroups': '全部分组',
  'ui.allTasks': '全部任务',
  'ui.allSdks': '全部 SDK',
  'ui.allLangs': '全部语言',
  'ui.allOrgs': '全部机构',
  'ui.allProviders': '全部服务商',
  'ui.noData': '没有数据',
  'ui.loading': '加载中…',
  // Footer nav for single-panel pages (generated by trend.js, not in the page skeleton)
  'ui.boardNav': '切换面板',
  'ui.boardTags': '本页标签：',
  'ui.sortHint': '点击排序',
  'ui.free': '免费',

  // -- Theme switch (tri-state of the header button) --
  // Tri-state, not two-state: see the top of assets/theme.js -- "follow system"
  // must be a state you can return to, not the residue of "never chose".
  'theme.name': '主题',
  'theme.system': '跟随系统',
  'theme.light': '亮色',
  'theme.dark': '暗色',
  'theme.hint': '主题：{next}（点一下切换）',

  // -- Lists and status --
  'ui.loaded': '{n} 个',

  // -- Panel status --
  'st.fetching': '正在拉取…',
  'st.fetchingPages': '正在按页拉取全量成绩（限速拉取，首次约需 30–60 秒）…',
  'st.progress': '已取 {got} 行 · {done}/{total} 页',
  'st.progressFailed': '已取 {got} 行 · {done}/{total} 页 · {failed} 页失败',
  'st.evalDonePartial': '{n} 个模型 · 覆盖 {pages} 页（{failed} 页失败，可能不完整）· 抓取于 {time}',
  // Fallback-to-stale-snapshot note when the upstream is entirely unreachable: honestly state "when it was fetched and how many"; never pass it off as new data
  'st.evalStale': '本次没取到（{msg}）—— 显示 {time} 抓取的旧快照：{n} 个模型，可能不完整',
  // The unified bottom line (per owner request 2026-10-21: less info at the
  // bottom). The old string "N items - build snapshot - fetched at ... - item
  // links point to the source platform / source ..." is retired -- the list
  // itself shows the count.
  'st.updated': '数据更新于 {time}',
  'st.staleSnap': '本次没取到（{msg}）—— 显示 {time} 抓取的旧快照，可能已过时',
  'st.pressSkipped': '观察项：{names}',
  'st.failed': '读取失败：{msg}',
  // Daily view added 2026-10-19 (the default landing when no board is selected: a quote + on this day)
  'daily.quoteTitle': '名人名言',
  'daily.next': '换一句',
  'daily.historyTitle': '历史上的今天',
  'daily.historyNote': '图文快照 · {date} · 来源维基百科',
  'daily.empty': '今天的数据还没抓到。',
  'daily.pickHint': '请从上方索引选择一个榜单 →',
  'st.bigDataHint': '点击下方按钮加载（该源数据较大，避免进页面就拉）',
  'st.loadingBig': '正在拉取 {size} 数据…',
  // OpenRouter status line (data updates daily; readers need to tell "which day this board is from")
  'st.orTotal': '{date} 全平台 token 用量 {total}',
  'st.loadSwe': '加载 SWE-bench 榜',
  'st.loadModels': '加载最新发布模型',
  'st.rateLimited': '（上游接口不可用、跨域被拦或限流）',
  'st.distinct': '同模型取最高分',

  // -- Errors --
  'err.notArray': '上游返回的不是数组',
  'err.noItems': '上游返回结构里没有 items',
  'err.noRows': '返回结构里没有 rows',
  'err.noBoard': '没有解析出任何有效成绩',
  'err.noModels': '没有解析出任何模型',
  'err.noPapers': '没有解析出任何论文',
  'err.noRepos': '没有解析出任何仓库',
  'err.noNews': '快照里没有解析出新闻',
  'err.noBoardRows': '子榜 {name} 里没有解析出成绩',
  'err.yamlSubset': '第 {line} 行超出最小 YAML 子集：{text}',
  'err.yamlNested': '第 {line} 行是嵌套映射（键 {key} 没有值），超出最小 YAML 子集',
  'err.yamlIndent': '第 {line} 行缩进过深（疑似嵌套映射），超出最小 YAML 子集',
  'err.yamlNotKV': '第 {line} 行不是 "键: 值"：{text}',
  'err.yamlChanged': '（上游改了写法，本面板需同步）',
  'err.evalFirst': '评测榜第一页就没取到，无法得知总页数（与其显示一个残榜，不如明说拿不到）',
  'err.noBoards': '返回结构里没有子榜',
  'st.ghLimit': '（GitHub 匿名搜索限流 10 次/分钟，等一分钟或换个网络再试）',
  'st.retry': '，可点下方按钮重试',
  'st.retryRefresh': '，可用页面底部的「刷新数据」重试',
  // ★ These five keys were originally **referenced only by trend.js and missing
  //   from the dictionary**: the lookup returned the key name itself, meaning
  //   production error messages once literally showed strings like
  //   "err.evalFirst". The translation self-check (both languages have the same
  //   keys) cannot catch it -- both were missing "consistently".
  //   web/public/assets/site.test.js now has an assertion that "every referenced
  //   key exists", so this kind of omission surfaces locally instead of users
  //   seeing English key names.
  'err.init': '面板初始化失败：{msg}',
  // ★ This is almost always a **stale cache**: when the page ships with new code
  //   but the script is still from the previous build, you get "the page names a
  //   panel the old script does not know". So put the most likely cause first
  //   and give an action the **reader can take themselves** -- the old wording
  //   only meant something to developers.
  'err.unknownBoard':
    '本页面指名了一个不存在的面板：{id}。\n（最可能是页面脚本是旧缓存 —— 刷新一下本页（Cmd/Ctrl+Shift+R）多半就好；若仍然如此，则是页面上的 data-board 写错、或面板 id 改过而白名单/导航没跟着改）',

  // -- Keys removed in this version (kept as a comment so "where did the old copy go" has an answer) --
  // There used to be site.* / nav.* / hero.title|sub|refresh|enter / home.* /
  // footer.sources keys serving only the **page skeleton**. This site's skeleton
  // is hand-written static files (no injection layer outside the build), so
  // those keys had no callers and were removed under the existing rule "no dead
  // keys in the dictionary".
  // 2026-10-20: hero.refreshing and ui.refresh were removed together with the
  // topic-section "Refresh" button (data is refreshed by scheduled jobs every
  // 2 hours; pages no longer offer a re-fetch entry).
};

const en = {
  'p.trending.title': 'Trending models',
  'p.liked.title': 'Most-liked models',
  'p.downloaded.title': 'Most-downloaded models',
  'p.eval.title': 'Open-model evaluation board',
  'p.aider.title': 'Coding ability',
  'p.spaces.title': 'Trending AI apps',
  'p.datasets.title': 'Trending datasets',
  'p.papers.title': 'Daily paper leaderboard',
  'p.aiNews.title': 'AI news roundup',
  'p.aiPress.title': 'AI official news',
  'p.repos.title': 'Top-starred AI projects',
  'p.zhihu.title': 'Zhihu hot list',
  'p.csdn.title': 'CSDN hot list',
  'p.juejin.title': 'Juejin hot list',
  'p.itzhijia.title': 'ITHome hot list',
  'p.huxiu.title': 'Huxiu hot list',
  'p.aifaner.title': 'Ifanr hot list',
  'p.zhongguancun.title': 'ZOL hot list',
  'p.bilibili.title': 'Bilibili hot list',
  'p.weibo.title': 'Weibo trending',
  'p.toutiao.title': 'Toutiao hot list',
  'p.hupu.title': 'Hupu hot list',
  'p.douban.title': 'Douban hot topics',
  'p.zhidemai.title': 'Smzdm hot deals',
  // Video / lifestyle hot lists (uapis mirror snapshot; see fetch-video-boards.mjs)
  'p.douyin.title': 'Douyin hot list',
  'p.xiaohongshu.title': 'Xiaohongshu hot list',
  'p.baidu.title': 'Baidu hot searches',
  'p.v2ex.title': 'V2EX hot topics',
  'p.qqnews.title': 'Tencent News trending',
  'p.kuaishou.title': 'Kuaishou hot list',
  'p.lmarena.title': 'LMArena leaderboard',
  'p.tbench.title': 'Terminal-Bench leaderboard',
  'p.wikiTop.title': 'Wikipedia most-read',
  'p.appStore.title': 'App Store China top free',
  'p.productHunt.title': 'Product Hunt today',
  'p.stockThs.title': 'THS 10jqka A-share hot list',
  'p.stockEm.title': 'Eastmoney A-share popularity',
  'p.stockBaiduCn.title': 'Baidu Gushitong A-share trending',
  'p.stockLhb.title': 'Eastmoney Dragon-Tiger list',
  'p.stockZt.title': 'Eastmoney limit-up ladder',
  'p.financeFlash.title': 'Eastmoney 7x24 finance flash',
  'p.stockIndustryFlow.title': 'THS industry fund flow',
  'p.stockConceptFlow.title': 'THS concept fund flow',
  'p.globalIndices.title': 'Global market indices',
  'p.commoditiesFx.title': 'Commodities and FX',
  'p.fundEtf.title': 'Index fund ranking',
  'p.financeNews.title': 'Eastmoney finance headlines',
  'p.rates.title': 'Shibor rates',
  'p.ghTrending.title': 'GitHub Trending',
  'p.newmodels.title': 'Latest model releases',
  'p.openrouter.title': 'OpenRouter model usage',
  'p.orCatalog.title': 'OpenRouter model catalog',
  'p.orTrends.title': 'OpenRouter fastest climbers',
  'p.orTrends.climbing': 'Climbing',
  'p.orTrends.breakouts': 'Breakouts',
  'p.orAuthors.title': 'OpenRouter vendor share',
  'p.orPerf.title': 'OpenRouter performance',
  'p.orPerf.latency': 'Latency',
  'p.orPerf.throughput': 'Throughput',
  'p.orApps.title': 'OpenRouter app usage',
  'p.orApps.day': 'Apps · day',
  'p.orApps.week': 'Apps · week',
  'p.orApps.image': 'Image models',
  'p.orApps.video': 'Video models',
  'p.orApps.audio': 'Speech models',
  'p.swebench.title': 'SWE-bench',

  // ── Three boards added 2026-10-16 ──
  'p.hnTop.title': 'Hacker News front page',
  'p.wikiAttention.title': 'Wikipedia attention on AI topics',
  'p.googleTrends.title': 'Google search trends',

  // ── Tag labels (slug → what the visitor reads; see the zh block above) ──
  'tag.models': 'Models',
  'tag.benchmarks': 'Benchmarks',
  'tag.ecosystem': 'Ecosystem',
  'tag.platform': 'Platform',
  'tag.news': 'News',
  'tag.cn-hot': 'Chinese hot lists',
  'tag.stock': 'Stocks and Finance',
  'tag.huggingface': 'HuggingFace',
  'tag.aider': 'Aider',
  'tag.github': 'GitHub',
  'tag.models-dev': 'models.dev',
  'tag.openrouter': 'OpenRouter',
  'tag.swe-bench': 'SWE-bench',
  'tag.aggregator': 'Multi-source',
  // HN front page is a single source (Hacker News itself)
  'tag.hackernews': 'Hacker News',
  // The two general-public attention boards
  'tag.wikipedia': 'Wikipedia',
  'tag.google': 'Google',
  'tag.zhihu': 'Zhihu',
  'tag.csdn': 'CSDN',
  'tag.juejin': 'Juejin',
  'tag.itzhijia': 'ITHome',
  'tag.huxiu': 'Huxiu',
  'tag.aifaner': 'Ifanr',
  'tag.zhongguancun': 'ZOL',
  'tag.bilibili': 'Bilibili',
  'tag.weibo': 'Weibo',
  'tag.toutiao': 'Toutiao',
  'tag.hupu': 'Hupu',
  'tag.douban': 'Douban',
  'tag.zhidemai': 'Smzdm',
  'tag.douyin': 'Douyin',
  'tag.xiaohongshu': 'Xiaohongshu',
  'tag.baidu': 'Baidu',
  'tag.v2ex': 'V2EX',
  'tag.qqnews': 'Tencent News',
  'tag.kuaishou': 'Kuaishou',
  'tag.lmarena': 'LMArena',
  'tag.tbench': 'Terminal-Bench',
  'tag.appstore': 'App Store',
  'tag.producthunt': 'Product Hunt',
  'tag.ths': 'THS 10jqka',
  'tag.eastmoney': 'Eastmoney',
  'tag.chinamoney': 'ChinaMoney',
  'tag.baidugushitong': 'Baidu Gushitong',

  'col.rank': '#',
  'col.model': 'Model',
  'col.app': 'App',
  'col.dataset': 'Dataset',
  'col.paper': 'Paper',
  'col.repo': 'Repo',
  'col.task': 'Task',
  'col.sdk': 'SDK',
  'col.lang': 'Language',
  'col.org': 'Org',
  'col.provider': 'Provider',
  'col.date': 'Date',
  'col.release': 'Released',
  'col.submitted': 'Submitted',
  'col.avg': 'Average',
  'col.score': 'Resolved',
  'col.rate': 'Pass rate',
  'col.params': 'Params (B)',
  'col.context': 'Context',
  'col.priceIn': 'Input $',
  'col.priceOut': 'Output $',
  'col.cost': 'Cost',
  'col.votes': 'Upvotes',
  'col.likes': 'Likes',
  'col.downloads': 'Downloads',
  // OpenRouter board only: the one board measured in **tokens consumed**
  'col.orTokens': 'Tokens',
  'col.orShare': 'Share',
  'col.orRequests': 'Requests',
  'col.orGrowth': 'WoW change',
  'col.orWeekTokens': 'tokens this week',
  'col.orPrevWeek': 'tokens last week',
  'col.orLatency': 'Latency',
  'col.orThroughput': 'Throughput',
  'col.orReqCount': 'Requests',
  'col.orProvider': 'fastest provider',
  'col.stars': 'Stars',
  'col.title': 'Title',
  'col.source': 'Source',
  'col.hot': 'Score',
  'col.starsToday': 'Stars today',
  // Columns for the three boards added 2026-10-16
  'col.comments': 'Comments',
  'col.views': 'Views',
  'col.elo': 'Elo',
  'col.agent': 'Agent',
  'col.trials': 'Trials',
  'col.developer': 'Developer',
  'col.genre': 'Genre',
  'col.tagline': 'Tagline',
  'col.author': 'Author',
  'col.keyword': 'Search term',
  'col.news': 'Related news',
  'col.wikiTrend': '7-day trend',
  'col.desc': 'Description',
  'col.modality': 'Modality',
  'col.gained': 'Gained',
  'col.trending': 'Trending',
  'col.weekStars': 'Stars this week',
  'col.change': 'Change',
  'col.popularity': 'Popularity',
  'col.stockPrice': 'Price',
  'col.netBuy': 'Net buy',
  'col.buy': 'Buy',
  'col.sell': 'Sell',
  'col.reason': 'Reason',
  'col.limitUp': 'Streak',
  'col.industry': 'Industry',
  'col.sealTime': 'Seal time',
  'col.time': 'Time',
  'col.last': 'Last',
  'col.index': 'Index',
  'col.inflow': 'Inflow',
  'col.outflow': 'Outflow',
  'col.netAmount': 'Net',
  'col.companies': 'Companies',
  'col.leader': 'Leader',
  'col.leaderChange': 'Leader chg',
  'col.term': 'Term',
  'col.ratePct': 'Rate',
  'col.changeBp': 'Change bp',
  'col.nav': 'NAV',
  'col.return1m': '1M',
  'col.return1y': '1Y',

  'ui.search': 'Search…',
  'ui.searchModels': 'Search models…',
  // OpenRouter board: usage rows the model catalogue (464 chat models) does not
  // cover — audio/video/embedding — have no display name, so they show a slug.
  'ui.orSlugOnly': 'slug only',
  'ui.orImages': 'images',
  'ui.orHours': 'video hours',
  'ui.orChars': 'characters',
  'ui.searchApps': 'Search apps…',
  'ui.searchDatasets': 'Search datasets…',
  'ui.searchPapers': 'Search titles…',
  'ui.searchModelsProviders': 'Search models or providers…',
  'ui.searchModelsOrgs': 'Search models or orgs…',
  'ui.searchRepos': 'Search repo name or description…',
  'ui.searchNews': 'Search headlines or sources…',
  // HN front page: tell external links from self-posts (Ask/Show HN have no
  // external URL, so the row points at the discussion page)
  'ui.hnExternal': 'Link',
  'ui.hnDiscuss': 'Discussion',
  // Google Trends: mainland China has no region here (geo=CN returns 400),
  // say so instead of letting readers think we simply missed it
  'ui.allSources': 'All sources',
  'ui.allGroups': 'All groups',
  'ui.allTasks': 'All tasks',
  'ui.allSdks': 'All SDKs',
  'ui.allLangs': 'All languages',
  'ui.allOrgs': 'All orgs',
  'ui.allProviders': 'All providers',
  'ui.noData': 'No data',
  'ui.loading': 'Loading…',
  // Footer navigation on single-board pages (built by trend.js)
  'ui.boardNav': 'Switch board',
  'ui.boardTags': 'Tags on this board:',
  'ui.sortHint': 'Click to sort',
  'ui.free': 'Free',

  // Theme toggle (three states on the header button)
  'theme.name': 'Theme',
  'theme.system': 'system',
  'theme.light': 'light',
  'theme.dark': 'dark',
  'theme.hint': 'Theme: {next} (click to switch)',

  'ui.loaded': '{n} models',

  'st.fetching': 'Loading…',
  'st.fetchingPages': 'Fetching all scores page by page (rate-limited; first visit may take 30–60 s)…',
  'st.progress': '{got} rows · {done}/{total} pages',
  'st.progressFailed': '{got} rows · {done}/{total} pages · {failed} failed',
  'st.evalDonePartial': '{n} models · {pages} pages ({failed} failed, may be incomplete) · fetched {time}',
  // Shown when the upstream is unreachable and we fall back to the last snapshot
  'st.evalStale': 'Fetch failed ({msg}) — showing the snapshot fetched {time}: {n} models, may be incomplete',
  // The panel footer is this single line (2026-10-21, owner: keep the bottom lean).
  'st.updated': 'Data updated {time}',
  'st.staleSnap': 'Fetch failed ({msg}) — showing the snapshot fetched {time}, may be out of date',
  'st.pressSkipped': 'watch list: {names}',
  'st.failed': 'Failed: {msg}',
  // Daily view (the default landing when no board is selected: quotes + on this day)
  'daily.quoteTitle': 'Quotes',
  'daily.next': 'Another one',
  'daily.historyTitle': 'On this day',
  'daily.historyNote': 'snapshot · {date} · source: Wikipedia',
  'daily.empty': 'Today\'s data is not fetched yet.',
  'daily.pickHint': 'Select a board from the index above →',
  'st.bigDataHint': 'Click the button below to load (large payload — kept out of first paint)',
  'st.loadingBig': 'Fetching {size}…',
  // OpenRouter status line: the data is daily, so the reader needs to know which day they see
  'st.orTotal': '{total} tokens across OpenRouter on {date}',
  'st.loadSwe': 'Load SWE-bench board',
  'st.loadModels': 'Load latest releases',
  'st.rateLimited': '(source unavailable, blocked by CORS, or rate-limited)',
  'st.distinct': 'best score per model',

  'err.notArray': 'Source did not return an array',
  'err.noItems': 'Source response has no items',
  'err.noRows': 'Response has no rows',
  'err.noBoard': 'No valid scores parsed',
  'err.noModels': 'No models parsed',
  'err.noPapers': 'No papers parsed',
  'err.noRepos': 'No repositories parsed',
  'err.noNews': 'No news items parsed from the snapshot',
  'err.noBoardRows': 'No scores parsed from the {name} board',
  'err.yamlSubset': 'Line {line} is outside the minimal YAML subset: {text}',
  'err.yamlNested': 'Line {line} is a nested mapping ({key} has no value), outside the minimal YAML subset',
  'err.yamlIndent': 'Line {line} is indented too deep (looks nested), outside the minimal YAML subset',
  'err.yamlNotKV': 'Line {line} is not "key: value": {text}',
  'err.yamlChanged': '(the source changed its format — this panel needs updating)',
  'err.evalFirst':
    'The first page of the evaluation board could not be fetched, so the total page count is unknown (better to say so than to show a truncated board).',
  'err.noBoards': 'Response has no sub-boards',
  'st.ghLimit': '(GitHub anonymous search is limited to 10 req/min — wait a minute or switch network)',
  'st.retry': ', or click the button below to retry',
  'st.retryRefresh': ', or retry with the Refresh button at the bottom of the page',
  'err.init': 'Panel failed to initialise: {msg}',
  'err.unknownBoard':
    'This page names a board that does not exist: {id}.\n(Most likely the page script is a stale cache — a hard refresh (Cmd/Ctrl+Shift+R) usually fixes it. If not, the page\'s data-board is misspelled, or a board id changed without updating the whitelist and navigation.)',
};

export const DICT = { zh, en };

/**
 * Look up one copy string and replace `{name}` placeholders.
 *
 * On a missing key, **returns the key name itself** (e.g. `p.eval.title`) instead
 * of an empty string or undefined: an empty string yields a title that looks fine
 * but is blank, while the key name makes the missing entry obvious. Tests also
 * assert both languages have identical keys, so this path normally is not hit.
 */
export function t(locale, key, vars = {}) {
  const dict = DICT[locale] || DICT[DEFAULT_LOCALE];
  const s = dict[key] ?? DICT[DEFAULT_LOCALE][key] ?? key;
  return String(s).replace(/\{(\w+)\}/g, (_, k) => (vars[k] === undefined ? `{${k}}` : String(vars[k])));
}

/** All keys for one language (used by tests to align the two languages) */
export function keysOf(locale) {
  return Object.keys(DICT[locale] || {});
}

/**
 * Display text for a tag slug in the current language.
 *
 * On a missing key `t()` returns `tag.<slug>` itself (missing entry is obvious,
 * not blank) -- `site.test.js` has another assertion that every slug has a name
 * in both languages.
 */
export function tagLabel(slug, locale = DEFAULT_LOCALE) {
  return t(locale, `tag.${slug}`);
}
