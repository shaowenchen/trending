# trending

趋势大盘 —— 纯静态榜单聚合站：模型热度、评测、开源生态、平台洞察、AI 资讯、中文热榜、股票与财经快讯。

- 站点：`web/public/`（中英双语，`/` 与 `/en/`）
- 数据源、端点、字段口径与限制：见 [`docs/trend-sources.md`](docs/trend-sources.md)
- 构建/测试：`npm test`、`npm run build`
- 部署：推送到 `dev` 触发 GitHub Actions 构建并发布到 `pages` 分支（GitHub Pages）

股票财经分类（2026-12-23 新增，同一分类「股票财经」/「Stocks and Finance」）：东方财富 7×24 财经快讯（`financeFlash`，fast 组 15 分钟档）、东方财富龙虎榜（`stockLhb`）、东方财富涨停连板池（`stockZt`）。

更多金融/股票榜（2026-12-23 扩展，同在「股票财经」分类）：行业/概念资金流、全球主要指数、大宗商品与汇率、指数基金排行、财经要闻、Shibor 利率。
