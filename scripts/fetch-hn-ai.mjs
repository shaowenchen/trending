#!/usr/bin/env node
/**
 * Hacker News AI / LLM / Agent newest discussions snapshot — `web/public/assets/data/hn-ai.json`.
 *
 * ## Data source
 * hnrss.org filtered RSS: `https://hnrss.org/newest?q=AI+OR+LLM+OR+Agent&count=30`
 * (the HN official Firebase API has no keyword search; hnrss provides the filtered newest feed,
 * 30 items, with article link / HN comments link / points / comment count / author / pubDate).
 *
 * ## Shape
 * Same item shape as `hn-top.json` so the front end reuses `flattenHnTop`: title/url/external/hnUrl/
 * points/comments/author/time/rank. Newest first (feed order); self posts fall back to the HN discussion URL.
 *
 * ## Failure semantics
 * Fetch/parse failure or fewer than 5 entries → non-zero exit, old snapshot kept, no file written.
 *
 * ## Run manually
 *   npm run snap:hn-ai
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

const OUT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../web/public/assets/data/hn-ai.json'
);
const UA = 'trend-snapshot/1.0 (https://github.com/shaowenchen/trending; mail@chenshaowen.com)';
export const RSS_URL = 'https://hnrss.org/newest?q=AI+OR+LLM+OR+Agent&count=30';
const MIN_ITEMS = 5;

function xmlUnescape(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function tag(item, name) {
  const m = item.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  if (!m) return '';
  let v = m[1].trim();
  if (v.startsWith('<![CDATA[') && v.endsWith(']]>')) v = v.slice(9, -3).trim();
  return xmlUnescape(v);
}

function isoDate(s) {
  const t = Date.parse(String(s || '').trim());
  return Number.isFinite(t) ? new Date(t).toISOString() : '';
}

/** hnrss XML → normalized entries (exported for tests) */
export function normalizeHnRss(xml) {
  const text = String(xml || '');
  const blocks = [...text.matchAll(/<item>([\s\S]*?)<\/item>/gi)].map((m) => m[1]);
  const out = [];
  for (const block of blocks) {
    const title = tag(block, 'title');
    if (!title) continue;
    const link = tag(block, 'link');
    const comments = tag(block, 'comments');
    const guid = tag(block, 'guid');
    const desc = tag(block, 'description');
    const hnUrl = comments || (/^https?:\/\/news\.ycombinator\.com\/item\?id=/.test(link) ? link : '');
    const external = link && !/^https?:\/\/news\.ycombinator\.com\/item\?id=/.test(link) ? link : '';
    const url = external || hnUrl || (/^https?:\/\//.test(guid) && !guid.includes('news.ycombinator.com/item?id=') ? guid : '');
    if (!url) continue;
    const pMatch = desc.match(/Points:\s*(\d+)/i);
    const cMatch = desc.match(/#\s*Comments:\s*(\d+)/i);
    out.push({
      title,
      url,
      external,
      hnUrl,
      points: pMatch ? Number(pMatch[1]) : null,
      comments: cMatch ? Number(cMatch[1]) : null,
      author: tag(block, 'dc:creator'),
      time: isoDate(tag(block, 'pubDate')),
      rank: out.length + 1,
    });
  }
  return out;
}

async function fetchRss() {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const res = await fetch(RSS_URL, {
        headers: { accept: 'application/rss+xml, application/xml, text/xml', 'user-agent': UA },
        signal: AbortSignal.timeout(25000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (e) {
      lastErr = e;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  throw lastErr || new Error('fetch failed');
}

async function main() {
  const items = normalizeHnRss(await fetchRss());
  if (items.length < MIN_ITEMS) throw new Error(`只解析出 ${items.length} 条（< ${MIN_ITEMS}，疑似结构变了）`);
  const snapshot = { fetchedAt: new Date().toISOString(), items };
  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
  await fs.writeFile(OUT_PATH, JSON.stringify(snapshot, null, 1) + '\n');
  console.log(
    `✓ ${items.length} 条 · 最新「${items[0].title.slice(0, 40)}」(${items[0].points ?? '?'} 分) · 写入 ${path.relative(process.cwd(), OUT_PATH)}`
  );
}

if (isMain) {
  await main().catch((e) => {
    console.error(`✗ hn-rss snapshot failed (old snapshot kept): ${e.message}`);
    process.exitCode = 1;
  });
}
