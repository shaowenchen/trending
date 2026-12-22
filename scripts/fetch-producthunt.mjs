#!/usr/bin/env node
/**
 * Product Hunt today's launches snapshot — `web/public/assets/data/producthunt.json`.
 *
 * ## What this board is
 * Product Hunt's daily launch feed (Atom feed, 50 items). It answers "what new products were
 * made today" — every other board is models/evals or hot lists; none had the "new product launches" dimension.
 *
 * ## Data path
 * `https://www.producthunt.com/feed` measured 200 + `application/atom+xml`, no CORS
 * → build-time snapshot.
 *
 * ## An honest note
 * This feed **has no votes/count field** (only id / published / link / title /
 * content / author). So the panel shows no "votes" column, only title + one-line summary + author —
 * inventing a heat number would be worse than showing none.
 *   · The one-line summary is extracted from the first `<p>` of `<content type="html">` (entities already decoded);
 *   · the list is sorted by `published` descending (the feed is already descending; explicit sorting guards against upstream reorder).
 *
 * ## Failure semantics
 * Cannot fetch / fewer than 5 parsed → non-zero exit, no file written, old snapshot kept.
 *
 * ## Run manually
 *   npm run snap:producthunt
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

const OUT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data/producthunt.json'
);
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 trend-snapshot/1.0';
const FEED_URL = 'https://www.producthunt.com/feed';
const LIMIT = 30;
const MIN_ITEMS = 5;

const unescape = (s) =>
  String(s ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** atom → standard entries (exported for tests) */
export function parseProductHunt(xml, limit = LIMIT) {
  const out = [];
  const entries = String(xml ?? '').match(/<entry>([\s\S]*?)<\/entry>/g) || [];
  for (const e of entries.slice(0, limit)) {
    const title = unescape(/<title[^>]*>([\s\S]*?)<\/title>/.exec(e)?.[1] || '').replace(/\s+/g, ' ').trim();
    const url = /<link[^>]*rel="alternate"[^>]*href="([^"]+)"/.exec(e)?.[1] ||
      /<link[^>]*href="([^"]+)"/.exec(e)?.[1] || '';
    if (!title || !url) continue;
    const content = unescape(/<content[^>]*>([\s\S]*?)<\/content>/.exec(e)?.[1] || '');
        // Summary = text of the first <p> in content (the second <p> is the Discussion/Link navigation)
    const firstP = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(content)?.[1] || '';
    const tagline = unescape(firstP.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const author = unescape(/<name>([\s\S]*?)<\/name>/.exec(/<author>([\s\S]*?)<\/author>/.exec(e)?.[1] || '')?.[1] || '').trim();
    out.push({
      title,
      url,
      tagline: tagline.length > 160 ? `${tagline.slice(0, 157)}…` : tagline,
      author,
      time: /<published>([\s\S]*?)<\/published>/.exec(e)?.[1]?.trim() || '',
    });
  }
  out.sort((a, b) => Date.parse(b.time || 0) - Date.parse(a.time || 0));
  return out;
}

async function main() {
  const res = await fetch(FEED_URL, {
    headers: { accept: 'application/atom+xml, application/xml, text/xml, */*', 'user-agent': UA },
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) {
    console.error(`✗ 抓取失败：HTTP ${res.status}（旧快照保留，不写文件）`);
    process.exit(1);
  }
  const items = parseProductHunt(await res.text());
  if (items.length < MIN_ITEMS) {
    console.error(`✗ 只解析出 ${items.length} 条（< ${MIN_ITEMS}）—— 旧快照保留，不写文件`);
    process.exit(1);
  }
  const snapshot = { fetchedAt: new Date().toISOString(), source: FEED_URL, items };
  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
  await fs.writeFile(OUT_PATH, JSON.stringify(snapshot, null, 1) + '\n');
  console.log(`✓ ${items.length} 条 · 最新「${items[0].title}」· 写入 ${path.relative(process.cwd(), OUT_PATH)}`);
}

if (isMain) await main();
