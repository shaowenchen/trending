#!/usr/bin/env node
/**
 * Hacker News front page snapshot — `web/public/assets/data/hn-top.json`.
 *
 * ## What this board is (different from the site's aiNews HN source)
 * The `aiNews` panel already has an HN source, but it is **searched by AI keywords**
 * (`search_by_date?query=AI OR LLM OR GPT`). This one is `tags=front_page`
 * — what HN's **whole front page** is upvoting right now. They overlap, but are not the same thing:
 * the former answers "what is the AI crowd talking about"; the latter answers "what is the tech community talking about today" (which often includes
 * things unrelated to AI that are well worth a look — that is its value).
 *
 * ## Why snapshots (there is CORS anyway)
 * `hn.algolia.com` measured to echo Origin in `access-control-allow-origin`; the browser **can** fetch it directly.
 * It is still a snapshot to keep the same measure as other "community heat" panels on the site:
 *   · one build-time request, friendliest to Algolia (it's their public test endpoint and shouldn't be hit by every visitor);
 *   · the "fetched at …" label matches other snapshots;
 *   · front-page rank changes slowly (tens of minutes), and an up-to-24h lag is labelled honestly.
 * To switch to a direct fetch later, delete this script and let `trend.js` fetch that URL directly —
 * the endpoint is the same, and CORS is measured as working.
 *
 * ## Failure semantics
 * Cannot fetch / fewer than 5 hits → non-zero exit, **no file written**, old snapshot kept as-is.
 *
 * ## Run manually
 *   npm run snap:hn
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

const OUT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data/hn-top.json'
);

/** Fetch a full 50 front-page items at once — the front page itself has about 30; the surplus covers items that get dropped */
const API_URL = 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=50';

const UA = 'trend-snapshot/1.0 (https://github.com/shaowenchen/trending; mail@chenshaowen.com)';

const MIN_ITEMS = 5;  // Below this count = structure changed / truncated data; refuse to produce

/**
 * Algolia hit → snapshot entry.
 *
 * ★ Three things that must be handled (all verified against real responses):
 *   1. `url` may be null (Ask HN / Show HN **self-posts** have no external link) —
 *      the correct address for these is the HN discussion page, not an empty string. And the page
 *      should not show a link that "looks clickable and jumps back to this page".
 *   2. `title` may be null (a very few items only have `story_title`) — drop untitled items.
 *   3. `points` / `num_comments` may be null (new items not computed yet) —
 *      keep them null rather than pretending with 0 (0 points and "not counted yet" are two different things on a board).
 */
export function normalizeHn(json) {
  const hits = Array.isArray(json?.hits) ? json.hits : [];
  const out = [];
  for (const h of hits) {
    const title = String(h?.title || h?.story_title || '').trim();
    if (!title) continue;
    const objectID = String(h?.objectID || '').trim();
        // Self-post (no url) → point to the HN discussion page; items with neither have nowhere to go, so drop them
    const external = String(h?.url || '').trim();
    const hnUrl = objectID ? `https://news.ycombinator.com/item?id=${objectID}` : '';
    const url = external || hnUrl;
    if (!url) continue;
    const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
    const points = num(h?.points);
    const comments = num(h?.num_comments);
    out.push({
      title,
      url,
            // Original URL (empty for self-posts) — the page uses it to distinguish "external link" from "discussion"
      external,
      hnUrl,
      points: Number.isFinite(points) ? points : null,
      comments: Number.isFinite(comments) ? comments : null,
      author: String(h?.author || ''),
      time: String(h?.created_at || ''),
            // Algolia's default order **is** front-page rank; passing an explicit index is more stable than relying on array order
      rank: out.length + 1,
    });
  }
  return out;
}

async function main() {
  const res = await fetch(API_URL, {
    headers: { accept: 'application/json', 'user-agent': UA },
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) {
    console.error(`✗ 抓取失败：HTTP ${res.status}（旧快照保留，不写文件）`);
    process.exit(1);
  }
  const json = await res.json();
  const items = normalizeHn(json);
  if (items.length < MIN_ITEMS) {
    console.error(`✗ 只解析出 ${items.length} 条（< ${MIN_ITEMS}，疑似结构变了）—— 旧快照保留`);
    process.exit(1);
  }
  const snapshot = { fetchedAt: new Date().toISOString(), items };
  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
  await fs.writeFile(OUT_PATH, JSON.stringify(snapshot, null, 1) + '\n');
  console.log(`✓ ${items.length} 条 · 榜首「${items[0].title.slice(0, 40)}」(${items[0].points} 分) · 写入 ${path.relative(process.cwd(), OUT_PATH)}`);
}

if (isMain) await main();
