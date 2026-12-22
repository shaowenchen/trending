#!/usr/bin/env node
/**
 * On-this-day snapshot — Wikimedia REST API → `web/public/assets/data/onthisday.json`
 * (used by the Chinese site) and `onthisday-en.json` (used by the English site).
 *
 * ## Source
 * `GET https://api.wikimedia.org/feed/v1/wikipedia/{zh|en}/onthisday/events/MM/DD`
 * (with a UA carrying contact info — Wikimedia's etiquette requirement; browser fetch can't set a UA, so build-time fetch only)
 *
 * ## Scope
 * · "Today" is computed by **Asia/Shanghai** date (the audience is mainly Chinese-speaking; Actions' cron is UTC,
 *   and after UTC 16:00 it is already Beijing's "tomorrow", so using UTC directly would be off by a day).
 * · Per language, prefer events **with an image**, up to 12 items (the page is a "text + image" card; image-less events have low value);
 *   keep the API's returned order (roughly chronological).
 * · Trim each to {year, text, link, thumb, thumbTitle}: thumb is the first thumbnail in that event's pages.
 * · Both languages fail → non-zero exit, no file written (same failure semantics as other fetch-* scripts: better old than wrong).
 *
 * ## Run manually
 *   npm run snap:onthisday
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
const HERE = path.dirname(fileURLToPath(import.meta.url));

const UA = 'trend-site/1.0 (https://github.com/shaowenchen/trending; contact: shaowenchen@users.noreply.github.com)';
const MAX_EVENTS = 12;

/** Today's MM/DD in Beijing time */
function cstToday() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);  // Fixed UTC+8 offset (China has no daylight saving)
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return { m, d, iso: `${now.getUTCFullYear()}-${m}-${d}` };
}

async function fetchLang(lang, { m, d }) {
  const url = `https://api.wikimedia.org/feed/v1/wikipedia/${lang}/onthisday/events/${m}/${d}`;
  const res = await fetch(url, { headers: { 'User-Agent': UA, accept: 'application/json' } });
  if (!res.ok) throw new Error(`${lang} → HTTP ${res.status}`);
  const data = await res.json();
  const events = Array.isArray(data?.events) ? data.events : [];
    // With images first; keep order for ties
  const withImg = [];
  const noImg = [];
  for (const e of events) {
    const page = (e.pages || []).find((p) => p?.thumbnail?.source);
    const item = {
      year: e.year ?? null,
      text: (e.text || '').trim(),
      link: page?.content_urls?.desktop?.page || (e.pages || [])[0]?.content_urls?.desktop?.page || null,
      thumb: page?.thumbnail?.source || null,
      thumbW: page?.thumbnail?.width || null,
      thumbH: page?.thumbnail?.height || null,
      thumbTitle: page?.normalizedtitle || page?.title || null,
    };
    (item.thumb ? withImg : noImg).push(item);
  }
  return withImg.slice(0, MAX_EVENTS).concat(withImg.length >= MAX_EVENTS ? [] : noImg.slice(0, MAX_EVENTS - withImg.length));
}

/**
 * Traditional → Simplified conversion: the Chinese Wikipedia feed API returns **Traditional** (the wiki's own content is mostly Traditional),
 * while the site's Chinese page is Simplified (owner's request 2026-10-20: on-this-day should switch with the page into
 * **English and Simplified Chinese**). api.wikimedia.org doesn't recognize the `zh-cn` variant (404), so
 * zh.wikipedia's action=parse + variant=zh-cn is used to convert each item, stripping the HTML shell.
 * If one item fails, keep the Traditional original — Traditional truth is better than no event.
 */
async function toSimplified(text) {
  if (!text) return text;
  try {
    const u = new URL('https://zh.wikipedia.org/w/api.php');
    u.searchParams.set('action', 'parse');
    u.searchParams.set('text', text);
    u.searchParams.set('variant', 'zh-cn');
    u.searchParams.set('contentmodel', 'wikitext');
    u.searchParams.set('prop', 'text');
    u.searchParams.set('disablelimitreport', '1');
    u.searchParams.set('format', 'json');
    u.searchParams.set('formatversion', '2');
    const res = await fetch(u, { headers: { 'User-Agent': UA, accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const html = data?.parse?.text || '';
    const m = /<p[^>]*>([\s\S]*?)<\/p>/.exec(html);
    const plain = (m ? m[1] : html)
      .replace(/<[^>]+>/g, '')            // Strip inner tags (event text occasionally carries links/italics)
      .replace(/\s+/g, ' ')
      .trim();
    return plain || text;
  } catch {
    return text;
  }
}

async function main() {
  const today = cstToday();
  const out = {
    date: today.iso,                    // Which "today" the snapshot was fetched for (for front-end display)
    fetchedAt: new Date().toISOString(),
  };
  const failures = [];
  for (const [lang, file] of [['zh', 'onthisday.json'], ['en', 'onthisday-en.json']]) {
    try {
      let events = await fetchLang(lang, today);
      if (!events.length) throw new Error(`${lang} 空事件列表`);
      if (lang === 'zh') {
                // Traditional → Simplified (see the toSimplified comment); serial with 150ms gaps, a bit polite to the wiki API
        for (const e of events) {
          e.text = await toSimplified(e.text);
          if (e.thumbTitle) e.thumbTitle = await toSimplified(e.thumbTitle);
          await new Promise((r) => setTimeout(r, 150));
        }
      }
      const target = path.resolve(HERE, '../web/public/assets/data', file);
      await fs.writeFile(target, JSON.stringify({ ...out, lang, events }, null, 1) + '\n');
      console.log(`✓ ${lang} · ${events.length} 条（带图 ${events.filter((e) => e.thumb).length}）· ${today.iso} → ${file}`);
    } catch (e) {
      failures.push(e.message);
    }
  }
  if (failures.length === 2) {
    console.error(`✗ 两语言都失败：${failures.join(' / ')} —— 旧快照保留`);
    process.exit(1);
  }
  if (failures.length) console.error(`  ⚠ ${failures.join(' / ')}（另一语言成功，照常发布）`);
}

if (isMain) await main();
