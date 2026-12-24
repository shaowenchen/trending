# 趋势数据源：实测可用性

> 站点的一切榜单数据都由**访客的浏览器直接向上游接口**请求。
> 本站（GitHub Pages）**根本没有服务端**，所以没有转发、也没有缓存 ——
> 这是纯粹的静态托管事实，而不是一条设计取舍。
>
> 因此每个源能否用，**只由上游的 CORS 策略决定** —— 没有 CORS 头，浏览器就会拦掉响应，
> 无论我们的代码怎么写。
>
> 本文记录每个源的**实测结论与原始命令**。这类"当时是怎么确认的"信息最容易丢，
> 而丢了之后下一个人会重新踩一遍。核对日期：**2026-09-23**（全部为当日实测）。

---

## 1. 结论表

| 面板 | 端点 | 状态 | CORS | 结论 |
|---|---|---|---|---|
| 🔥 正在流行 | `huggingface.co/api/models?sort=trendingScore&direction=-1&limit=50` | 200 JSON | `https://<站点域名>`（回显 Origin） | ✅ 可直连 |
| ❤️ 最受喜欢 | 同上 `sort=likes` | 200 JSON | 同上 | ✅ 可直连 |
| ⬇️ 下载最多 | 同上 `sort=downloads` | 200 JSON | 同上 | ✅ 可直连 |
| 🏆 开源模型评测榜 | `datasets-server.huggingface.co/rows?dataset=open-llm-leaderboard%2Fcontents&config=default&split=train&offset=&length=` | 200 JSON | 同上 | ✅ 可直连（分页，见 §2） |
| 🧑‍💻 编程能力榜 | `raw.githubusercontent.com/Aider-AI/aider/main/aider/website/_data/polyglot_leaderboard.yml` | 200 text | `*` | ✅ 可直连 |
| 正在流行的 AI 应用 | `huggingface.co/api/spaces?sort=trendingScore` | 200 JSON | 回显 Origin | ✅ 可直连 |
| 正在流行的数据集 | `huggingface.co/api/datasets?sort=trendingScore` | 200 JSON | 回显 Origin | ✅ 可直连 |
| 每日论文热榜 | `huggingface.co/api/daily_papers?limit=50` | 200 JSON | 回显 Origin | ✅ 可直连 |
| 高星 AI 开源项目 | `api.github.com/search/repositories?q=topic:llm…` | 200 JSON | `*` | ✅ 可直连，**但匿名限流 10 次/分钟** |
| 最新发布的模型 | `models.dev/api.json` | 200 JSON | `*` | ✅ 可直连，**4.8MB / 8000+ 个模型 → 进页面即加载** |
| SWE-bench | `raw.githubusercontent.com/swe-bench/swe-bench.github.io/master/data/leaderboards.json` | 200 JSON | `*` | ✅ 可直连，**4MB → 进页面即加载** |
| 🗂️ OpenRouter 模型库 | `openrouter.ai/api/v1/models` | 200 JSON（0.76MB，464 个模型） | `*` | ✅ 可直连（见 §7） |
| 📈 GitHub Trending | `github.com/trending` | 200 **HTML**（650KB） | **无** | ❌ 无 CORS → **构建期快照**（见 §8） |
| 📰 AI 新闻（8 源） | HN·Algolia / dev.to / TechCrunch / The Verge / Latent Space / Interconnects / arXiv / lobste.rs | 全 200 | 2 源 ✓ / 6 源 无 | 📸 全部**构建期快照**（见 §9） |
| 📣 AI 官方要闻（8 家一手） | openai.com/news 等 7 家 RSS | 全 200 | 无（快照） | 📸 **构建期快照**（见 §10）；The Decoder ❌ 域名挂牌出售（观察项） |
| 🔥 科技热榜 | `momoyu.cc/api/hot/list`（8 榜子集） | 200 JSON | **无** | ❌ 无 CORS → **构建期快照**（见 §9） |
| 🀄 中文热榜 | `momoyu.cc/api/hot/list`（4 榜子集） | 200 JSON | **无** | ❌ 无 CORS → **构建期快照**（见 §9） |
| 📰 Hacker News 首页 | `hacker-news.firebaseio.com/v0/topstories.json` + `/item/<id>.json`（2026-12-24 切到官方 API） | 200 JSON | `*` | ✅ 构建期快照（见 §11） |
| 📰 Hacker News AI 讨论 | `hnrss.org/newest?q=AI+OR+LLM+OR+Agent&count=30` | 200 RSS | 无 | 📸 构建期快照（`hnAI`，见 §11） |
| 👀 维基百科 AI 关注度 | `wikimedia.org/api/rest_v1/metrics/pageviews/{top,per-article}/…` | 200 JSON | `*` | ⚠️ CORS 通，但要求带联系方式的 **User-Agent**（浏览器设不了这个 forbidden header，无 UA 实测 403）→ **构建期快照**（见 §12） |
| 🔍 Google 搜索趋势 | `trends.google.com/trending/rss?geo=<区域>` | 200 **RSS** | **无** | ❌ 无 CORS（且 `cross-origin-resource-policy: same-site`）→ **构建期快照**（见 §13） |
| ❌ LMArena 官方榜 | 无可用的公开 JSON；`lmarena.ai/*` | — | **无** | ❌ **做不了**（见 §3） |
| 🔢 OpenRouter 用量榜 | `openrouter.ai/api/frontend/v1/rankings/models` + `openrouter.ai/api/v1/models`（名字） | 200 JSON | `*` | ✅ 可直连（见 §4；上一版曾误判为"没有排名"） |
| ❌ Artificial Analysis | 猜测端点 | 401 | 无 | ❌ 需要 API key |
| ❌ `/orderby`、`/filter`（datasets-server） | — | 404 / 500 | — | ❌ 不可用（见 §2） |

**复核方式**（一条命令看全部，含耗时）：
```bash
npm run test:live
```
它会对每个源发一个带 `Origin:` 的请求，打印状态码 / 类型 / 大小 / **CORS 头** / 耗时，
末尾给结论行。**这是"今天还能不能用"的唯一权威口径。**

---

## 2. 评测榜的两条硬约束（决定了实现为什么这么绕）

数据源是 HuggingFace 上的 `open-llm-leaderboard/contents`，**4576 行真实评测成绩**
（IFEval / BBH / MATH Lvl 5 / GPQA / MMLU-PRO / 平均分 / 参数量）。

约束来自实测：

1. **一页最多 100 条**。`length=500` → `422 Parameter 'length' must not be greater than 100`。
   所以全量要 **46 页**（`ceil(4576/100)`）。
2. **分页按 `eval_name` 字母序，不是按分数**。实测首页五条是
   `0-hero_Matter-0.2-7B-DPO_bfloat16`、`01-ai_Yi-1.5-34B_bfloat16` … 一眼可见是名字排序。
   ⇒ **"榜"必须自己取全量再排序**，服务端不会按分数给你。
3. **匿名请求限流是"突发容量 + 慢回填"的令牌桶（2026-09-30 校准）**：
   - 桶满时 46 页 8 并发连发也能全 200（实测 11.9s）—— **坏掉的是半空的桶**；
   - 本机 46 连发 8 并发（桶已被当天测试耗过）：44×200 + 2×429；
   - 无头浏览器加载真实页面：一次 **13/46 页失败**（只剩 71% 覆盖），
     另一次**连第一页都没拿到** → 整块面板报错；
   - 桶被 46 连发耗尽后**每 10s 探测一次**：+10s…+60s 全 429，**+70s 才恢复 200**
     （回填以分钟计，不是秒）；
   - 旧实现失败后**立刻原样重发** —— 对 429 恰好是再撞一次限流。

还试过但**不可用**的两条捷径：

- `datasets-server` 的 `/orderby` 端点 → **404 Not Found**；
- `/filter?where="Average ⬆️">60` → **500 `the dataset index is loading`**
  （这个数据集 2025-03 后已归档，索引起不来）。

**因此实现是**（2026-09-30 起按第 3 条约束重做取数节奏）：

- **3 并发 + 批间 700ms 错峰**拉完 46 页（`web/public/assets/trend.js` 的 `EVAL_FETCH`），
  持续 ~1.2 请求/秒：桶满时 ~35s 拉完全量，也不再触发限流；
- **退避按失败类型分**（`evalRetryWaitMs`）：普通失败（网络/5xx）短退避
  （800ms → 1.6s → 3.2s，封顶 5s，最多 3 次；第一页 5 次）；**429 走长退避**
  （25s × 次数，封顶 60s —— 等的是桶回填，秒级重试只会连环再撞）；
  上游 429 响应带的 `Retry-After` 优先于自家估算；
- 合并后按平均分降序。**零缺页**的结果缓存进 `sessionStorage`（TTL 10 分钟）；
  部分成功**不进**缓存（否则一次 71% 覆盖会在缓存期内被当成完整榜反复展示）；
- **localStorage 快照**：数据源 2025-03 已归档、内容不再变，所以"每台浏览器
  每 7 天拉一次全量"是常态（7 天内直接用快照并如实标注抓取时刻）；上游整个
  读不动时回退快照（不限龄、标旧时刻），不给空面板。"刷新数据"会强制重拉。
- `live-check.mjs` 与页面共用同一份 `EVAL_FETCH` —— 体检跑的就是访客的真实节奏。

> **数据时效性提醒**：该数据集最后更新于 2025-03（榜单本身已归档），所以"评测榜"的分数
> 反映的是那时的开源模型。这是**上游的事实**，本站不做二次加工，也不掩饰。

---

## 2.5 SWE-bench（唯一"权威榜"里能直连的）

`www.swebench.com` 本身是 Next.js 渲染的 HTML、**没有 CORS**，但它把数据存在自己的
GitHub 仓库里，而 `raw.githubusercontent.com` 对任何仓库都返回 `CORS: *` —— 所以能直连。

- 数据：`data/leaderboards.json`（**4MB**，5 个子榜 Multilingual / Test / Verified / Lite / Multimodal）。
  文件里带**逐题明细**的长数组，所以体积大，实测约 1 秒。它曾与 models.dev 一起做成
  "点击才加载"，现已改成**进页面即加载**：这一页只有这一张榜，读者点进来就是要看它，
  多一次点击只是一步多余的仪式。代价是首屏等 1 秒 —— 与"打开一个空页面再点一下"
  相比，那是划算的。
- 取第一个 **Verified** 子榜（最常被引用），同模型的多次提交按**最高分**去重。
- ★ **量纲坑**：`resolved` 是**已经在 0–100 的百分数**（Verified 最高 79.2；若按 0–1 比例
  解释则不可能超过 1）。展示时直接用，**绝不能再 ×100**。
  `trend.test.js` 与 `live-check.mjs` 各有一道守卫盯着这个口径。
- 另一个坑：官方数据里确实存在 `resolved: null` 的条目，而 `Number(null)` 是 `0`
  且 `isFinite(0)` 为真 —— 直接用 `Number()` 判断会把"没有成绩"当成 **0 分**混进榜。
  代码里显式先挡 `null/undefined/''`，同样有测试。

## 3. 为什么没有 LMArena（Arena）榜

owner 明确点名过要 Arena 榜，但它**在这条"前端直连"的路线上做不了**：

- `lmarena.ai/leaderboard` 是**服务端渲染的 HTML**（页面里没有公开 JSON 端点），
  且响应**不带 `access-control-allow-origin`** —— 浏览器直连必被拦；
- 猜测过的端点（`lmarena.ai/api/leaderboard`、`storage.googleapis.com/arena-external-data/leaderboard.json`）
  分别**无响应 / 404**；
- 它发布在 HF 上的数据（如 `lmarena-ai/arena-human-preference-55k`）是**人类偏好原始对局**，
  不是榜单分数，前端拿它算不出 Arena Elo（且要读庞大数据集）。

**要接 Arena 就得加一层服务端代理**，那会破坏"前端直拉原生接口"这个前提。
owner 的决定（2026-09-23）：**先不放**。

---

## 4. OpenRouter 用量榜（2026-09-30 补上，推翻了上一版的结论）

上一版这里写的是"OpenRouter 能取但没有排名"，理由是 `/api/v1/models` 里没有排名字段。
**那个结论对，但这个判断错了**：排名不在 `api/v1` 里，而在它站内榜单用的
`api/frontend` 那一路。把 `/rankings` 页面的请求扒出来就看到了：

```
https://openrouter.ai/api/frontend/v1/rankings/models     ← 用量榜（主数据）
https://openrouter.ai/api/v1/models                       ← 模型清单（只为拿显示名）
```

两个都是 200、CORS `*`、**无需鉴权**（`/api/v1/models/user` 才要 key）。
榜单页自己的代码是 `/api/frontend/*`，但那个前缀是我试出来的 ——
所以找这类端点时的做法是"看它站内页面的请求"，不是猜路径。

### 数据形状（实测，不是猜的）

`rankings/models` 返回 `{data: [...]}`，每行是**某个模型某一天**的用量：

| 字段 | 含义 |
|---|---|
| `date` | 日粒度，`"2026-09-29 00:00:00"`；窗口 **7 天** |
| `model_permaslug` | **模型身份**（`deepseek/deepseek-v4.1-flash-20260910`） |
| `variant` | `standard` / `batch` / `free` |
| `variant_permaslug` | 上面两者拼起来（`…-20260910:batch`） |
| `rankingMetricValue` | 该日 token 用量；**恰好等于** `total_prompt_tokens + total_completion_tokens`（602/602 行相等） |
| `count` | 请求数 |

### 三个必须处理的地方（都踩过）

1. **同一模型是好几行。** `standard` / `batch` / `free` 各一行，按行排会得到
   "GPT-5.6 Luna"、"GPT-5.6 Luna (batch)"这种把同一个模型拆成三份的榜。
   所以按 `model_permaslug` 合并 —— 合并后也**顺带解决了**名字里的 `(batch)` 后缀
   （清单里带 `(batch)` 的那条是另一个 id，见第 3 点）。
2. **有 1 行 `model_permaslug` 是空串**（不是模型，是"未归属"的合计），要丢掉。
3. **接口不带显示名。** 名字只能靠 `/api/v1/models` 连接，三级匹配：
   `id` 精确 → `canonical_slug` 精确 → 去掉 `-YYYYMMDD` 后缀后相等。
   清单**只有对话模型**（464 个），而用量里含音频/视频/embedding/rerank，
   所以必然有一部分解析不到 —— 实测**按用量加权的覆盖率 97.7%**，
   落到 slug 的那 2.3% 在页面上标一个「无显示名」标签，**不编名字**。

两个请求合计约 1.1MB、一次往返，所以进页面就拉（与 SWE-bench / models.dev 现在的处理一致）。

`?order=top-weekly` 之类的排序参数确实被忽略（上一版测的没错），
但那是 `api/v1` 的老结论，与用量榜无关。

### `rankings/` 下还有 15 个端点（2026-09-30 实测，全部 CORS `*`）

把它们全挖出来之后，OpenRouter 能做的**不止一张榜**。同一个 `/rankings` 页面背后：

| 端点 | 内容 | 做成哪张榜 |
|---|---|---|
| `discovery` | `climbing`(8) / `breakouts`(8) / `authors`(8) / `modelOfWeek` / `totals`(548) / `routerTokens` / `videoRequests` | 上升榜、厂商份额 |
| `performance` | 190 个模型的 p50 延迟 / 吞吐 / 请求量 / 最快 provider | 性能榜 |
| `benchmarks` | Artificial Analysis 的评测分（2026-12-21 起 schema 已改为 `aaData.indexes`，旧解析 0 行） | ~~AA 评测榜~~ **已移除**（2026-12-21；`aaBench` 榜与快照一并删除，见 §16） |
| `apps` | 按 **agent 应用**归因的用量，`day` / `week` 两窗口 | 应用榜 |
| `image-output` / `video-output-hours` / `stt-transcript-characters` | 图像 / 视频 / 语音模型的用量序列 | 多模态用量 |
| `models` | 按天的模型用量（7 天） | 模型用量榜（本站已有的那张） |
| `programming-language` / `natural-language` | 按编程语言 / 自然语言的 token 序列 | 未做（与模型榜重叠） |
| `session-cost` / `task-spend` | 按 harness / 任务类别的花费 | 未做（偏费用，与榜的取向不同） |
| `context-length` / `model-rankings-chart` / `modality-chart` / `modality-models` / `rerank-documents` | 曲线与分布数据 | 未做（前两个要参数） |

★ **`changePercent` 在同一接口里有两套单位**（这是本轮最容易踩的坑）：
`climbing` 给的是**百分数**（359.85 = +359.85%），`breakouts` 给的是**比率**
（3.57 = +357%），`authors` 的也是比率（0.0289 = +2.9%）。
数值看着差不多，乘 100 之后差两个数量级 —— 混排会让突破榜整条沉到上升榜末尾，
而页面上**不会报错**。所以换算集中在 `growthPct(v, kind)` 一处做，
`trend.test.js` 有一条断言把它钉住。

★ **两个多模态端点多套一层**：`image-output` 是 `{data:[{x,ys}]}`，而
`video-output-hours` / `stt-transcript-characters` 是 `{data:{data:[{x,ys}]}}`。
按同一种形状解析的话，后两个只会得到一行（把 `data` 当模型映射，取到 `cachedAt`
这种键），页面上表现为"只有一个模型的榜"。另外 `Others` 是上游的**合计桶**，
不是模型，要排除。

---

## 5. 实测耗时（2026-09-23，`npm run test:live` 原始输出）

```bash
npm run test:live
```

下面是当时的一次原始输出（含耗时）：

```
✅ HF 趋势模型     200 · 27KB · 698ms · CORS: https://<站点域名>
✅ HF 最受喜欢     200 · 25KB · 343ms · CORS: https://<站点域名>
✅ HF 下载最多     200 · 28KB · 334ms · CORS: https://<站点域名>
✅ Aider 编程榜    200 · 45KB · 408ms · CORS: *
✅ 评测榜 全量     4576 行 / 46 页 · 4576 行到手 · 0 页失败 · 7.8s
   └ 可解析 4576 行 / 4497 个模型；榜首 MaziyarPanahi/calme-3.2-instruct-78b (平均 52.1)
```

即访客首次打开 `/eval.html`（无缓存）大约需要 **8 秒左右**才把评测榜填满，
上面其余几个源在 **1 秒内**就上屏（一个面板一页之后，访客一般只会等自己看的那一个）。
第二次打开走 `sessionStorage` 缓存，即时。

---

## 6. 失败时的表现（刻意如此）

每个面板**独立**取数、独立渲染、独立报错：

- 某个源没有 CORS 或挂掉 → **只有那个面板**显示"读取失败：<具体错误>"，其余照常；
- 评测榜部分页失败 → 显示"N 个模型 · 覆盖 M 页（K 页失败，结果可能不完整）"，
  **不假装完整**；
- Aider 榜的 YAML 若被上游改成超出最小子集的写法 → 明确报"上游改了写法，本面板需同步"，
  **绝不猜一个错值**（有测试盯着这条：`web/public/assets/trend.test.js`）。

这是本项目的既有取向：**宁可不显示，也不静默出错值**。

---

## 7. OpenRouter 模型库（2026-10-01 新增）

`openrouter.ai/api/v1/models` —— 全部可路由模型的目录（464 个，0.76MB JSON）。
与用量榜（§4）互补：那边回答"谁在被用"，这边回答"有什么可用的、多少钱"。

- **CORS `*`**（2026-09-30 实测，`access-control-allow-origin: *`），浏览器直连可行；
  站点本来就在客户端拉它（用量榜取模型名），不是新通道。
- 字段：`id` / `name` / `created`（unix 秒）/ `context_length` /
  `architecture.modality` / `pricing.prompt|completion`（**每 token 美元的字符串**，
  `"0.000002"` → 换算成 $2/M tokens 展示）/ `canonical_slug`。
- 0.76MB 与 models.dev（4.8MB）/ SWE-bench（4MB）同属"进页面就拉"的量级，
  且 `cache-control: max-age=120` 有边缘缓存。
- 失败回退：localStorage 里留一份最后一次成功抓取的快照（标旧时刻），不给空面板。
- 侦察清单（`~/.hermes/workspace/ai-trend-scout/候选-2026-09-30.md`）建议
  "构建期快照取子集"；本站改为**浏览器直连**：CORS 通、体积可承受、
  目录是近实时更新的 —— 构建期快照会把"近实时"变成"上次部署时"，反而更差。

## 8. GitHub Trending 每日榜（2026-10-01 新增，唯一的构建期快照源）

`github.com/trending` —— GitHub 官方每日趋势榜。

- **为什么必须快照**：页面响应**不带 CORS**（2026-09-30 实测），浏览器直连做不了；
  650KB 的 HTML 也不该让每个访客拖一遍。
- **管道**：`scripts/fetch-gh-trending.mjs` 抓 HTML → `parseGhTrending()`（与页面
  **同一份**实现，住在 `trend.js`）→ 落 `assets/data/gh-trending.json`
  （含 `fetchedAt`）→ `.github/workflows/gh-trending-snapshot.yml` 每日 00:30（UTC+8）
  跑一次，有变化才提交（提交触发 Pages 部署）。
- **失败语义**：抓不到 / 解析 < 5 条 → 非零退出、**不提交** → 仓库里的旧快照
  原样保留，页面继续显示旧快照与它的旧抓取时刻。宁可旧，不可错。
- **AI 过滤**：默认只看 AI 相关（关键词表 + 词边界匹配，`isAiRepo`），
  可切全部。词边界是硬要求：storage 里的 rag、html 里的 ml、array 里的 ai
  都不该命中（有测试盯着）。
- 解析依赖的标记（h2 链接 / `p.col-9` 描述 / stargazers·forks 链接 / "N stars today" /
  `programmingLanguage`）均取自 2026-10-01 的真实页面；GitHub 改版时解析条目骤减，
  抓取脚本按"少于 5 条"拒绝提交 —— 门禁在 CI 侧。

---

---

## 9. AI 新闻（8 源）与 摸摸鱼热榜（2026-10-01 新增，构建期快照）

用户确认的方案：**全部快照**（含 CORS 可直连的 2 源）—— 对上游最友好
（每天每源 1 个请求），"抓取于 …"标注统一，新闻时效损失 ≤24h 如实可见。

### AI 新闻 8 源（`scripts/fetch-ai-news.mjs`，快照 `assets/data/ai-news.json`）

| 源 | 端点 | 形状 | 备注 |
|---|---|---|---|
| Hacker News · AI | `hn.algolia.com/api/v1/search_by_date?query=AI OR LLM OR GPT&numericFilters=points>10` | JSON | ★ 不用"近 7 天+points>50"：实测会整周空窗；按时间序+10 分线永不空 |
| dev.to · AI | `dev.to/api/articles?tag=ai&top=7` | JSON | 反应数当热度 |
| TechCrunch · AI | `…/category/artificial-intelligence/feed/` | RSS | ⚠️ 会 429（当日实测），逐源回退兜住 |
| The Verge · AI | `…/rss/ai-artificial-intelligence/index.xml` | **Atom** | ★ 根元素是 Atom；链接在 `<link href>`（`<id>` 是 tag: URI）；`<title type="html">` 带属性 |
| Latent Space | `latent.space/feed` | RSS(substack) | 1.4MB 全量 feed，只取前 20 |
| Interconnects | `interconnects.ai/feed` | RSS(substack) | 同上 |
| arXiv · cs.AI | `export.arxiv.org/api/query?cat:cs.AI` | Atom | ⚠️ 限流狠（当日连打几次后冷却 10 分钟+）；链接回落 `<id>`（abs 页） |
| lobste.rs · AI | `lobste.rs/t/ai.json` | JSON | ★ 最热榜里 ai 标签稀疏，用**标签订阅**才稳定 |

实测落选：量子位 403、机器之心 /rss 返回 HTML 壳（RSS 已下线）、Reddit
top.json 拦截、VentureBeat 稳定 429、smol.ai /rss 404。

失败语义：**逐源回退** —— 某源当天抓不到，保留它上次的块与旧 `fetchedAt`；
8 源全失败才非零退出不提交。页面标注"最老来源抓取于 …"（标最旧比标最新诚实）。
解析器有真实 fixture 测试（`ainews.test.js`），含 XML 实体还原（`&amp;` → `&`，
不还原页面上会显示字面量）。

### 中文热榜 ×13（zhihu / csdn / juejin / itzhijia / huxiu / aifaner / zhongguancun / bilibili / weibo / toutiao / hupu / douban / zhidemai）

- 数据管道（工程记录，**仅存于仓库**，发布物与 README 不出现聚合站名）：
  `GET momoyu.cc/api/hot/list?type=0`（带浏览器 UA）→ 200 JSON，13 榜各带
  条目与**站方 create_time**（2026-10-01 复测条数：知乎30 / 豆瓣40 / 微博51 /
  头条50 / 虎扑60 / B站100 / IT之家12 / 中关村在线17 / 爱范儿19 / CSDN30 /
  虎嗅22 / 值得买10 / 掘金20）。响应无 CORS → 只能快照。
  抓取脚本 `scripts/fetch-momoyu-hot.mjs` → 快照 `assets/data/cn-hot.json`
  （文件名中性：发布 URL 里不出现聚合站名；JSON 里也不写 source 字段）。
- **面板形态（用户返修定的）**：每个榜**独立面板/路由**（13 页，中英各一），
  从同一份全量快照里取自己 source_key 的块（`HOT_LIST_KEYS` 是成员真值）。
  每页的快照声明用**该榜块内的站方时刻**；条目链接指向原平台，如实呈现。
- **"仅 AI"过滤保留**：全站一致的过滤能力，成本为零（标记在摊平时已算好）；
  娱乐向榜单上命中少本身就是真实信号，不藏。
- 口径：**每榜全量**（2026-10-12 起不再截断；原来是前 20 条，见下）；
  `extra` 是站方热度文字（'552 万'），保留原文不解析成数字。
  站方的榜本身 12–100 条不等（IT之家 12、B站 100），截断会在页面上表现为
  "完整列表（20 条）"，而读者无从知道后面还有 —— 那是看不见的丢数据。
  全量后快照约 85KB / 471 条，仍是一次请求的量。

## 10. AI 官方要闻（2026-10-01 新增，8 家一手信源，构建期快照）

用户点名的一手信源与逐源实测（`scripts/fetch-ai-press.mjs`，快照
`assets/data/ai-press.json`；解析器与 §9 同一份，`parseRssItems`）：

| 信源 | 实测端点 | HTTP | 条目 | 备注 |
|---|---|---|---|---|
| OpenAI | `openai.com/news/rss.xml` | 200 RSS | 1240（全量档案） | /blog/rss.xml 同内容；只取前 20 |
| TechCrunch · AI | `techcrunch.com/category/artificial-intelligence/feed/` | 200 RSS | 19 | ⚠️ 会 429（§9 已知），逐源回退兜住 |
| Ars Technica | `arstechnica.com/ai/feed/` | 200 RSS | 20 | AI 频道 feed |
| GitHub Blog | `github.blog/feed/` | 200 RSS | 10 | AI 分类 feed **404**，用主 feed |
| Google DeepMind | `deepmind.google/blog/rss.xml` | 200 RSS | 100 | 单行 XML（按行统计会误判"1 条"） |
| 微软研究院 | `microsoft.com/en-us/research/feed/` | 200 RSS | 10 | blogs.microsoft.com/ai/feed 已 **410 Gone**（博客合并） |
| NVIDIA | `blogs.nvidia.com/feed/` | 200 RSS | 18 | 主 feed 本就 AI 为主 |
| ❌ The Decoder | `thedecoder.com`（/feed、/rss、/rss.xml 全试） | 200**壳** | 0 | **域名已挂牌出售**：114B 停靠跳转页 307 → `forsale.godaddy.com/forsale/thedecoder.com`（GoDaddy/Afternic）→ **观察项**，如实显示在面板上，不硬上 |

口径：每源前 20 条，按时间倒序混合，条目标来源；官方 RSS 没有统一的热度
口径，**不硬造一列**（面板不带热度列，列表主数值是发布时间）。
失败语义与 §9 相同（逐源回退、全失败不提交）；观察项清单（`PRESS_OBSERVED`）
跟着快照走，页面显示"观察项：The Decoder"。

---

## 11. Hacker News 首页 / AI 讨论（2026-10-16 新增；2026-12-24 切到官方 API + 新增 hnrss AI 榜）

**2026-12-24 更新**：`hnTop` 数据源从 Algolia 镜像切到 **HN 官方 Firebase API**：
`https://hacker-news.firebaseio.com/v0/topstories.json` 取前 30 个 story id，再并发取 `/v0/item/<id>.json`；
官方 API `CORS: *`、免 key，字段 score/descendants/by/time/url 直接对应快照；仍走构建期快照（30 个详情请求放 CI 一次完成，
不给访客浏览器添负担）。原 Algolia 说明保留如下供参考。

~~`hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=50`~~ —— 旧 Algolia 首页源。

- **CORS 实测是通的**（`access-control-allow-origin` 回显 Origin）。之所以仍然
  走构建期快照，**不是为了绕过 CORS**，而是三条工程理由：
  ① 一次构建期请求对 Algolia 最友好 —— 这是他们的公开测试端点，不该被每个访客打；
  ② "抓取于 …"的标注与站内其它快照榜一致；
  ③ 首页排名变化慢（几十分钟量级），≤24h 的时效损失如实标注即可。
  **要改成浏览器直连只需两步**：删掉快照、让 `trend.js` 直接 fetch 同一个 URL
  （`normalizeHn` 可以直接复用）。这是站内唯一"能直连却选择快照"的源，
  所以这里写清楚，免得后人以为判断错了。
- 实测一次返回 **30 条**（首页本身约 30 条）。
- ★ **自帖没有 `url`**：Ask HN / Show HN 这类条目的 `url` 是 `null`，
  正确地址是 HN 讨论页（`news.ycombinator.com/item?id=<objectID>`）。
  不处理的话页面上会出现一个"看着能点、点了跳回本页"的空链接。
  页面给这类行标「讨论」、外链标「外链」，读者一眼知道点过去是评论区还是原文。
- ★ **`points` / `num_comments` 可能是 `null`**（新条目还没算出来）——
  保留为 `null` 而不是填 0：0 分与"还没统计"在榜上是两件事。
  空值排序由 `applyBoardState` 统一处理（空的恒排最后）。
- 与 §9 的 `aiNews` 里那个 HN 源**不是同一件事**：那个是
  `search_by_date?query=AI OR LLM OR GPT&numericFilters=points>10`（按 AI 关键词搜），
  这一张是**整个首页**。两者会重叠，但回答的问题不同（"AI 圈在聊什么" vs
  "技术社区今天在聊什么"）。

## 12. 维基百科 AI 词条关注度（2026-10-16 新增，构建期快照）

`wikimedia.org/api/rest_v1/metrics/pageviews/…` —— 两个端点合起来用。

- **CORS 是 `*`（实测通）**，但这条路仍然走不通浏览器直连：wikimedia 要求一个
  **带联系方式的 `User-Agent`**，而 `User-Agent` 是浏览器的 forbidden header
  （`fetch` 里设不了）。实测无 UA 请求 → **403**。所以必须构建期抓。
- 两个端点：
  | 端点 | 给什么 | 用途 |
  |---|---|---|
  | `top/<proj>/all-access/<Y>/<M>/<D>` | 该语种**当日 top1000**（约 55KB） | 拿到 AI 词条的绝对浏览量 |
  | `per-article/<proj>/all-access/user/<article>/daily/<from>/<to>` | 单条目按天序列 | 只对**白名单条目**算 7 日走势 |
- ★ **数据是 T+1 的**：当日取不到（实测 404），所以脚本从"昨天"往前退最多 3 天
  （`fetchTop` 的 `backDays`），各语种可能落到不同的日子 —— 快照里 `dates` 如实
  列出全部日期，页面标"数据日期 2026-10-14 / 2026-10-15"，**不假装是同一个今天**。
- **8 个语种**（`PROJECTS`：en/zh/ja/de/fr/es/ru/ko）：只取英文会把非英语世界的
  注意力整块丢掉 —— 中文维基看的是 Claude / 人工智能，日文看 Anthropic。
- 口径：
  - `views` 是**绝对浏览量**（UTC 前一日）；
  - `trend` 是"最近 7 日均值 ÷ 前 7 日均值"，**两边都有数据**才给，否则 `null`
    （页面显示 `—`，不拿 1.0 冒充"持平"）。
- ★ **AI 判据踩过三类误报**（`isAiArticle` 用词根匹配就必须排掉它们）：
  ① `Claude_Nougaro`（fr，法国歌手）、`Claude_Monet`（画家）—— 人名；
  ② `Mai_68`（fr，五月风暴）—— "ai" 子串误伤；
  ③ `Искусственный`（ru，单独的形容词"人造的"，实为消歧义页）与
     `Порнография,_сгенерированная_искусственным_интеллектом`（AI 词根在**逗号
     之后的限定从句**里，主题不是 AI）。
  处理：词根只匹配**第一个逗号之前**那段 + 一张精确的排除表 + 每语种一份白名单。
  `newboards.test.js` 有断言把这三类钉住（同时断言真 AI 词条不被误伤）。
- 每语种一份白名单（`AI_ARTICLES`）是**手列**的，不做跨语言映射：维基条目名不通用
  （中文「人工智能」/ 日文「人工知能」/ 俄文西里尔），猜映射必错。

## 13. Google 搜索趋势（2026-10-16 新增，构建期快照）

`trends.google.com/trending/rss?geo=<区域>` —— Google 官方**每日搜索趋势**。
用户点名要的"google 关键字"就是它。

- **无 CORS**：响应里没有任何 `access-control-*` 头，且带
  `cross-origin-resource-policy: same-site` → 浏览器直连必被拦。构建期快照。
- 实测三个事实：
  - `?geo=<区域码>` 取该区域日榜，**一次给 10 条**（Google 就只给 10 条，没有分页）；
  - 热度在**命名空间标签** `<ht:approx_traffic>` 里，形如 `2000+` / `100K+` ——
    **粗粒度字符串**，不是精确数字。保留原文，**不解析成数字**（解析了就是假装精确：
    我们只知道"至少 2000"）；
  - **`geo=CN` → 400**：Google 趋势没有中国大陆区域。中文内容用 HK / TW / SG
    （实测这三区的内容确实是中文的）。面板上写明了这件事，读者找不到 CN 时有答案。
- **10 个区域**（`REGIONS`：US/GB/JP/HK/TW/SG/DE/FR/IN/KR），做成子视图可切。
- 条目**没有条目级原文地址**（feed 的 `<link>` 是这份 feed 自己）—— 落点用
  "在 Google 上搜这个词"（`trends.google.com/trends/explore?q=<词>&geo=<区>`），
  那正是读者点进去想做的事。相关新闻取第一条（`<ht:news_item_*>`）。
- **不做 AI 过滤**：这张榜的价值就是"大众在搜什么"，硬套 AI 关键词会把 90% 的条目
  筛掉、剩下的反而不是真实趋势。想看哪个地区由读者切。

### 实测落选（同日）

> 2026-10-16 晚复测：**抖音与小红书找到了活的镜像通路，已接入**（见 §14）。
> 下表保留当日的落选记录 —— 那次测的官方端点与 vvhan/tenapi/oioweb 等一批
> 聚合至今仍是死的，只是"换一批镜像"这件事真的发生了。

| 候选 | 结果 |
|---|---|
| 抖音热榜 | ~~无可用公开接口~~ → **2026-10-16 晚已接入**：官方端点仍连不上、上表那批聚合仍挂，但 uapis / 60s API 两个镜像实测可用（见 §14） |
| 小红书 | ~~同上~~ → **2026-10-16 晚已接入**：uapis 镜像可用（见 §14） |
| 微信视频号 | **仍无通路**（2026-10-16 晚复测）：官方排行页要登录态，uapis 无此榜、60s 无此路由、tenapi 502、vvhan/pearktrue 域名解析失败、RSSHub 公共实例超时、tophub 安全验证 403 |
| OpenAlex 高引论文 | 200 且 CORS `*`，但 `concepts.id` 过滤返回的是噪声（Environmental Science、IEEE TMI 之类），**不可靠** → 不做 |
| Semantic Scholar | 429（无 key 时限流极严） → 不做 |
| GitHub 新星榜 | **已存在**：`repos` 面板的"本周"视图就是 `created:>7天前` 按星标排，不重复做 |
| 今日头条 | **已存在**：13 个中文热榜里的 `toutiao` |

## 14. 抖音 / 小红书热榜（2026-10-16 晚新增，构建期快照，镜像通路）

`scripts/fetch-video-boards.mjs` → `assets/data/video-boards.json`。

### 通路：uapis 镜像（不是官方接口）

- `GET https://uapis.cn/api/v1/misc/hotboard?type=douyin` → 200 JSON，**50 条**；
- `GET https://uapis.cn/api/v1/misc/hotboard?type=xiaohongshu` → 200 JSON，**20 条**；
- 抖音有**备援**：60s API `https://60s-api.viki.moe/v2/douyin`（同榜，形状略异）。
  小红书没有第二家镜像 —— 单点，挂了就整榜跳过（页面显示"跳过"）。

### 三个实测事实

- **条目没有落地页**：抖音/小红书热榜的 `url` 都是**站内搜索页**
  （`douyin.com/search/…` / `xiaohongshu.com/search_result?keyword=…`）。
  这是数据本来的样子 —— 热榜条目是"话题"，不是"某条内容"。面板 hint 里写明了。
- **热度口径不同形**：抖音给**原始数字串**（"11650725"），小红书给**带单位串**
  （"947.5w"）。都是精确数值（不是 Google 那种 "2000+" 粗粒度），统一格式化成
  中文量级（"1165.1万"）再进 `extra`；解析不了的**保留原文**，不硬造。
- **封面图不收**：响应里有 `cover`，快照不要它 —— 体积与"页面不加载第三方图"
  的一致取向。

### 视频号：仍然做不了（2026-10-16 晚复测）

- 官方 `channels.weixin.qq.com` 排行页**要登录态**（接口返回 HTML 壳）；
- uapis 无此榜（hotboard 全类型枚举里没有）、60s 无此路由、tenapi 502、
  vvhan / pearktrue 域名已不解析、RSSHub 公共实例连接超时、tophub 安全验证 403。
- 结论与此前一致：**没有可用的公开数据通路**。若将来出现稳定镜像，
  接法与本次完全相同（`BOARDS` 里加一项即可）。

## 15. 2026-10-28 新增 5 榜（LMArena / 维基热词 / App Store / Terminal-Bench / Product Hunt）

| 榜 | 端点 | 通路 | 口径与坑 |
|---|---|---|---|
| LMArena 竞技场 | `datasets-server.huggingface.co/first-rows?dataset=lmarena-ai/leaderboard-dataset&config=text&split=latest`（主）→ `huggingface.co/datasets/lmarena-ai/leaderboard-dataset/resolve/main/text/latest-00000-of-00001.parquet`（备） | **前端直连**（带 Origin 时回显该 Origin，主端点 503 时前端回退快照）+ 构建期快照兜底 | 人类盲测 Elo；只取 `config=text` 主榜（24 子榜里的文本榜）；字段 model_name/organization/license/rating/vote_count/rank；`rank` 用上游的，缺失时按 rating 降序兜底；2026-12-22 datasets-server 对全库返回 503 `ResponseNotReady`（上游容量/临时故障，非 schema/反爬），抓取脚本带 4 次退避重试并尊重 Retry-After，失败后切换官方 raw parquet（零依赖 `scripts/lib/parquet-lite.mjs` 解析，筛 `category=overall`） |
| 维基百科全球热词 | `wikimedia.org/api/rest_v1/metrics/pageviews/top/{zh,en}.wikipedia/all-access/{Y}/{M}/{D}` | **前端直连**（CORS `*`；浏览器自带 UA 才能过——curl 无 UA 实测 403）+ 快照兜底 | 取**前一日 UTC**（当日未结算）；中英各取前 20，**分段展示、段内各自编号**——英文维基体量约中文一个量级，混排会把中文 20 条全挤出可见区；过滤 `Main_Page` / `Special:*` / `Wikipedia:*` / `Portal:*` / `File:*` / `Category:*` 与各语言首页写法 |
| App Store 中国区免费榜 | `rss.applemarketingtools.com/api/v2/cn/apps/top-free/25/apps.json` | **构建期快照**（无 CORS） | 25 条；★ 端点**偶发 502**（Apple 边缘节点抖动）→ 抓取带 2s/5s/10s 退避重试（共 4 次尝试）；只收 name/artistName/genres/url，**不收图标** |
| Terminal-Bench | `www.tbench.ai/leaderboard` | **构建期快照 + RSC flight 解析** | 数据在 Next.js flight payload（`self.__next_f.push([1,"…"])`，双重转义 `\"`）里；解析步骤：还原转义 → 找 `"rows":[` 做括号配对 → JSON.parse；字段 metadata.agent_display/model_display + metrics.accuracy/n_trials（accuracy 已是百分数**不乘 100**）；★ **解析失败保留上一快照并告警**，不让页面变空 |
| Product Hunt 今日新品 | `www.producthunt.com/feed` | **构建期快照**（atom，无 CORS） | 50 条取前 30；该 feed **没有 votes 字段** → 面板不显示热度数字（硬造比不显示更糟）；一句话简介从 `<content>` 的第一个 `<p>` 提取，第二个 `<p>` 是 Discussion/Link 导航 |

五张榜的分工：LMArena 补"人类偏好"（评测段原来只有跑分）、Terminal-Bench 补"终端/运维"能力、维基热词补"大众注意力全景"（`wikiAttention` 只是 AI 词条切片）、App Store 补"真实下载行为"、Product Hunt 补"新产品发布"。

### 2026-10-28 变更：GitHub Trending 去掉 AI 过滤

- 面板改为**全部仓库、GitHub 原顺序**（趋势排名 1..N），`defaultSort: null` ——
  按 starsToday 排序会把"GitHub 认为的趋势"换成"我们算的热度"，那就不是这个榜了；
- 标题去掉「（AI 过滤）」，hint 改为「github.com/trending 每日榜构建期快照，按 GitHub 趋势排名」；
- `ai` 字段仍在（`flattenGhTrending` 照常计算，别处可能引用），但**不参与本榜展示与过滤**；
- 抓取端核查：`parseGhTrending` **不截断、不重排**（article → 条目一一对应）。
  实测当日页面本身只有 **11 条**（curl 与真实浏览器 headless 均 11 条、前 3 名一致，
  `since=daily` 11 / `weekly` 13），所以"条数少"是上游当日的实际情况，不是我们截的。

## 16. 2026-12-21 股票榜（topic `stock`，5 快照 3 来源）与 AA 榜移除

### 移除：Artificial Analysis 评测榜（`aaBench`）

上游 `openrouter.ai/api/frontend/v1/rankings/benchmarks` 的 schema 已变为
`aaData.indexes`（旧三键 intelligence/coding/agentic 消失），线上解析 0 行，
页面长期空榜 → 整榜移除（面板 / 标签 / 图标 / i18n / 快照 aaBench.json /
抓取与体检引用全部清掉）。swebench / eval / aider / lmarena / tbench 等其他评测榜保留。

### 新增：股票榜（全部**构建期快照**，`scripts/fetch-stock-boards.mjs`）

| 榜 | 端点 | 实测 | 口径与坑 |
|---|---|---|---|
| 同花顺 A 股热榜 | `dq.10jqka.com.cn/fuyao/hot_list_data/out/hot_list/v1/stock?stock_type=a&type=hour&list_type=normal` | 200 JSON，100 条取前 50 | `data.stock_list[]`：`order` 排名 / `code` / `name` / `rise_and_fall`（**百分数** 7.5444=+7.54%）/ `rate` 人气（字符串）/ `tag.concept_tag` 概念 |
| 东方财富 A 股人气榜 | `emappdata.eastmoney.com/stockrank/getAllCurrentList`（POST，pageSize 50）→ `push2.eastmoney.com/api/qt/ulist.np/get`（f14/f3/f12/f2 补名称/涨跌幅/最新价） | 两跳均 200 | `sc`（如 SZ002467）→ secid 前缀 **SH→1、SZ/BJ→0**；行情失败时名称/价格留空，人气榜仍然成立 |
| 百度股市通 A/HK/US 热搜 | `finance.pae.baidu.com/selfselect/listsugrecomm?…&market=ab|hk|us&type=今日&day=…&hour=…&rn=50` | 三市场均 200，各 50 条 | 头要 `Accept: application/vnd.finance-web.v1+json` + `Referer: gushitong.baidu.com`；`pxChangeRate` 是带符号文本 "+10.20%"；`heat` 综合热度 |
| 雪球热股榜 | `ai.xueqiu.com/hot/stock`（公开 SSR 页，桌面 UA） | 200 HTML，`initStore.rankList[]` 固定 8 条 | JSON 里带 JS 的 `undefined`（解析前 `:undefined`→`:null`）；HK 的 symbol 是 5 位数字（补 `HK` 前缀）、A 股已带 `SH/SZ`、美股 ticker 原样；A/HK/US 混合榜，只展示页面公开的 8 条 |

**为什么不接富途**：公开 webapi `hot-list` code -12006 需鉴权，不是公开来源。
雪球的**接口**（`stock.xueqiu.com/v5/stock/hot_stock/list.json`，400016 需登录）也不可用，
但 `ai.xueqiu.com/hot/stock` 公开 SSR 页免登录给出完整热股榜 → 2026-12-21 起接入。
失败语义：单榜失败保留旧快照、日志列明；全部失败才非零退出（与 fetch-live-boards 一致）。

## 17. 2026-12-23 金融扩展：7×24 财经快讯、龙虎榜、涨停连板池

新增 3 个榜：`financeFlash`、`stockLhb`、`stockZt` 均挂在同一 `stock` 分类（展示名「股票财经」/「Stocks and Finance」，来源 eastmoney）。
均为**构建期快照**、免 key；前端复用现有快照面板与涨红跌绿配色（`stockDelta`）。

| 榜 | 端点 | 实测 | 口径与坑 |
|---|---|---|---|
| 东方财富 7×24 财经快讯（`financeFlash`） | `newsapi.eastmoney.com/kuaixun/v1/getlist_102_ajaxResult_50_1_.html` | 200，`LivesList` 50 条；2026-12-23 03:39 抓取，最新 03:31:38。字段：`title` / `digest` / `showtime` / `url_w` | 返回是 `var ajaxResult={...}`，解析前剥前缀；快照字段归一为 `rank/title/time/source/url/summary`；`source` 固定 `东方财富`；`showtime` 北京无时区时间补 `+08:00` 存 ISO；`digest` 去掉重复的 `【标题】` 前缀后截断到 100 字（加 `…`）。失败或 <5 条保留旧快照。**刷新放 fast 组**（`snapshot-age` FAST_FILES 含 `finance-flash.json`，`run-snapshots.mjs` fast 含 `snap:finance-flash`），不放 120 分钟 slow 组 |
| 东方财富龙虎榜（`stockLhb`） | `datacenter-web.eastmoney.com/api/data/v1/get`，reportName=`RPT_DAILYBILLBOARD_DETAILSNEW`；先 `sortColumns=TRADE_DATE&sortTypes=-1&pageSize=1` 取最近交易日，再 `filter=(TRADE_DATE='YYYY-MM-DD')&sortColumns=BILLBOARD_NET_AMT&sortTypes=-1&pageSize=50` | 200，2026-12-22 共 77 条，取净买额前 50；榜首 襄阳轴承 +2.50 亿 | 必须带 `UA` + `Referer: https://data.eastmoney.com/`；不传日期会返回历史数据（且 `NET_BUY_AMT` 不存在，排序列是 `BILLBOARD_NET_AMT`）；`filter` 日期需从最近交易日查询动态取得（12-23 凌晨过滤 12-23 返回 9201 空）；字段归一 `code/name/sc/changePct/price/netBuy/buy/sell/reason/explain/rank` |
| 东方财富涨停/连板池（`stockZt`） | `push2ex.eastmoney.com/getTopicZTPool?ut=7eea3edcaed734bea9cbfc24409ed989&dpt=wz.ztzt&Pageindex=0&pagesize=100&sort=fbt:asc&date=YYYYMMDD` | 200，2026-12-23 03:39 传 `date=20261223` 返回 `qdate=20261222`、`tc=32`（32 只涨停股） | `date` 按北京时间当前日期生成 `YYYYMMDD`；上游对交易日会映射到最近交易日，非交易日返回 `tc=0`/空 pool → 抛错保留旧快照；`m=1` 沪市 / `m=0` 深市拼 `sc`；`lbc` 连板数、`hybk` 行业、`fbt` 整数 `HHMMSS`（`92500`→`09:25:00`，`0`→空）；`zdp` 为百分数，四舍五入 2 位；字段归一 `rank/code/name/sc/changePct/limitUp/industry/sealTime` |

流水线与配置：
- `scripts/fetch-stock-boards.mjs`：`STOCK_BOARDS` 增 `stock-lhb` / `stock-zt`（单榜失败保留旧快照，全部失败才非零）；
- `scripts/fetch-finance-flash.mjs`：独立快讯抓取（`npm run snap:finance-flash`），写 `web/public/assets/data/finance-flash.json`；
- `scripts/build-site.mjs` 发布白名单增 3 个快照；`scripts/snapshot-age.mjs` fast 组增 `finance-flash.json`（fast 阈值 10 分钟，配合 15 分钟兜底 dispatch ≈15 分钟刷新）；`scripts/run-snapshots.mjs` fast/all 增 `snap:finance-flash`，slow 不含；
- 股票与财经数据统一放 `stock` 分类（zh「股票财经」/ en「Stocks and Finance」），不单独建 `finance` 主题；`financeFlash`、`stockLhb`、`stockZt` 均挂 `stock`；前端 `flattenStockLhb`/`flattenStockZt`/`flattenFinanceFlash` + `fmtCny` 格式化金额。

### 2026-12-23 移除：雪球热股榜、百度股市通港股/美股热搜

按 owner 令移除 `stockXq`（雪球热股榜）、`stockBaiduHk`（百度港股热搜）、`stockBaiduUs`（百度美股热搜）：
面板 id / BOARD_TAGS / 图标 / i18n 文案 / 快照文件（`stock-xq.json`、`stock-baidu-hk.json`、`stock-baidu-us.json`）/
`fetch-stock-boards.mjs` 与 `live-check.mjs` 中对应抓取全部清理；`xueqiu` 来源标签移除，`baidugushitong` 仅保留 A 股。
`stock` 主题现保留 6 榜：`stockThs`、`stockEm`、`stockBaiduCn`、`stockLhb`、`stockZt`、`financeFlash`。

## 18. 2026-12-23 金融数据扩展（资金流 / 全球指数 / 商品汇率 / 要闻）

在 `stock`（股票财经）分类下新增 7 个构建期快照榜，脚本 `scripts/fetch-finance-boards.mjs`（`npm run snap:finance-boards`，slow 组；单榜失败保留旧快照、全部失败才非零）：

| 榜 | 端点 | 实测 | 口径与坑 |
|---|---|---|---|
| 同花顺行业资金流（`stockIndustryFlow`） | `data.10jqka.com.cn/funds/hyzjl/` | 200 HTML（GBK，~57KB），50 行：电子化学品/银行/贵金属…；字段：板块名、行业指数、涨跌幅、流入(亿)、流出(亿)、净额(亿)、公司家数、领涨股、领涨股涨幅/价 | 页面是 GBK HTML 表格（用 TextDecoder('gbk') 解码后解析 `<tr>/<td>`）；`/ajax/1/` 接口有 401 反爬，base 页可抓；字段单位已是亿元；解析失败/条数不足保留旧快照 |
| 同花顺概念资金流（`stockConceptFlow`） | `data.10jqka.com.cn/funds/gnzjl/` | 200 HTML（GBK，~58KB），50 行：光刻机/中报预增… | 同上，同一解析器，仅 URL 不同 |
| 全球主要指数（`globalIndices`） | `push2.eastmoney.com/api/qt/ulist.np/get?...&secids=1.000001,0.399001,0.399006,1.000300,100.HSI,100.DJIA,100.NDX,100.SPX,100.N225,100.KS11,100.FTSE,100.GDAXI,100.FCHI` | 200，13 条：上证/深证/创业板/沪深300 + 恒生/道指/纳指/标普/日经/KOSPI/富时/DAX/CAC40；字段 code/name/price/changePct/change | 固定 secid 白名单；`ulist.np/get` 免 key 稳定（`clist/get` 本机空响应）；无交易时段字段，快照时间用 fetchedAt |
| 大宗商品与汇率（`commoditiesFx`） | 同上 `secids=101.GC00Y,102.CL00Y,101.SI00Y,101.HG00Y,102.NG00Y,133.USDCNH,100.UDI` | 200，7 条：COMEX 黄金/白银/铜、NYMEX 原油、天然气、美元兑离岸人民币、美元指数 | 同上；所有价格/涨跌幅随上游，外汇仅拿到 USDCNH 与美元指数（其他货币对需另找源） |
| 东方财富财经要闻（`financeNews`） | `np-listapi.eastmoney.com/comm/web/getNewsByColumns?client=web&biz=web_news_col&column=345&order=1&needInteractData=0&page_index=1&page_size=30&req_trace=1` | 200，30 条，最新 2026-12-23 06:59:42；字段 title/time/source(mediaName)/url/summary | 与 `financeFlash` 同形（标题+时间+来源+外链+摘要截断 120 字）；时间归一 +08:00 ISO；摘要去重复标题前缀；需要 UA + Referer |

### 2026-12-23（续）· 去掉不完整的涨跌幅字段

owner 反馈："财经数据，有部分缺失，比如涨跌幅度，这些可以去掉了"。`stockThs`（同花顺 A 股热榜）与 `stockBaiduCn`（百度 A 股热搜）
是热度榜，快照在开盘前抓取时涨跌幅全为 `0.00%`（上游未开盘/缺失），因此去掉这两榜的 `changePct` 字段：
抓取归一化不再输出 `changePct`，前端主指标改为 `hot`（人气）/ `heat`（热度），`stockBaiduCard` 以热度为主值、行业为标签；
`stockEm`/`stockLhb`/`stockZt`/行业与概念资金流等有真实涨跌幅的榜保持不变。

### 2026-12-23（续）· 移除 Shibor 利率榜

按 owner 令移除 `rates`（Shibor 利率）：删除面板/图标/来源 `chinamoney`/i18n 文案（`p.rates.title`、`tag.chinamoney`、`col.term`/`col.ratePct`/`col.changeBp`）、
`flattenRates`/`rateDelta`、`scripts/fetch-finance-boards.mjs` 的 Shibor 抓取、快照 `rates.json` 与发布白名单、相关测试；
股票财经分类保留 12 榜（同花顺 3 / 东方财富 8 / 百度股市通 1）。

### 2026-12-23（续）· 移除指数基金排行

按 owner 令移除 `fundEtf`（指数基金排行）：删除面板/图标/i18n 文案（`p.fundEtf.title`、`col.nav`/`col.return1m`/`col.return1y`）、
`flattenFundEtf`、`fetch-finance-boards.mjs` 的基金抓取、快照 `fund-etf.json` 与发布白名单、相关测试；股票财经分类保留 11 榜。

### 2026-12-24 新增：Hacker News AI 讨论（`hnAI`）与 Reddit 实测

- `hnAI`（topic `news`，来源 hackernews）用 `https://hnrss.org/newest?q=AI+OR+LLM+OR+Agent&count=30`（hnrss 过滤 RSS）：
  实测 200，30 条；解析 title/link/comments/description(Points/# Comments)/pubDate/dc:creator，快照形状与 `hn-top.json` 相同
  （`title/url/external/hnUrl/points/comments/author/time/rank`），前端复用 `flattenHnTop` 与同一面板；抓取带 3 次重试，失败保留旧快照。
- hnRSS `?q=` 直接带 `+` 组合关键词；hnrss.org 偶发 502，重试可恢复（实测一次 502 后 200）。
- **Reddit RSS 实测不可用**：`www.reddit.com/r/LocalLLaMA/hot/.rss`、`/r/MachineLearning/hot/.rss` 从本机与 GitHub Actions 均返回
  404（rss.reddit.com Not Found）/429 / 403 Blocked / 超时；old.reddit、api.reddit.com、reddit JSON、常见代理也均失败。
  因此本次不接入 Reddit（避免定时快照持续失败/空榜）；若后续有可用 RSShub 自建或 Reddit OAuth 凭据再补。
