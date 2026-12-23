/**
 * Trend dashboard -- client data layer.
 *
 * ## Why everything runs in the browser
 * Board data is **requested directly by the browser from public upstream APIs**; the server only serves static pages.
 * The cost is that whether CORS succeeds is up to upstream, so every source must have been tested for real (see docs/trend-sources.md).
 *
 * ## Three design constraints
 *  1. **One broken panel must not take down the page**: each panel fetches, renders, and shows its own error.
 *  2. **Never fail silently**: when data is unavailable, say which source and what error, and on partial success
 *     "fetched N/M pages" -- this project's historical lesson is that "silent degradation" is the hardest bug to track down.
 *  3. **Don't guess data**: fields the source lacks are not shown; no unit conversion.
 *
 * ## Why the eval leaderboard is so convoluted (important)
 * `datasets-server/rows` has two hard constraints, found by measurement:
 *   - at most 100 rows per page (length=500 → 422); 4576 rows total = 46 pages;
 *   - pagination is **alphabetical by eval_name**, not by score -- so the "leaderboard" must fetch everything and sort itself.
 * So this fetches 46 pages concurrently (in batches, to avoid hammering connections), merges them, and sorts by Average descending.
 * Results go into sessionStorage (TTL 10 minutes); otherwise every page visit would make 46 requests.
 *
 * ## Why a hand-written minimal YAML parser instead of a dependency
 * This site has zero external dependencies (an established rule; see README). Aider's board is YAML, but in a very simple shape --
 * a flat array whose elements are scalar maps, with no nesting/anchors/multiline blocks. So the parser only needs this subset.
 * If upstream starts using syntax beyond that subset, this panel **fails loudly and affects only itself** instead of silently producing wrong values.
 */

import { icon } from './ui.js';
import { t } from './i18n.js';
import { QUOTES } from './quotes.js';

/**
 * The current page's language.
 *
 * Why read <html lang> instead of deriving it from the URL: the language is decided **server-side** (/en/* is English),
 * and the client just follows. Reading lang ensures both sides say the same thing -- if the client derived it itself,
 * any rule drift would produce "English header + Chinese panels".
 */
export const LOCALE =
  typeof document === 'undefined'
    ? 'zh' // Node (tests/build scripts) has no DOM; the default language is fine
    : String(document.documentElement.getAttribute('lang') || 'zh').toLowerCase().startsWith('en')
      ? 'en'
      : 'zh';

/** One localized string for the current language (all panel copy goes through here) */
const L = (key, vars) => t(LOCALE, key, vars);

/* ================================================================== */
/* Small utility helpers                                                        */
/* ================================================================== */

const $ = (sel, root = document) => root.querySelector(sel);

/** Format a number for readability; non-numbers return null (callers use that to hide the field) */
export function num(v, digits = 2) {
  const n = typeof v === 'number' ? v : parseFloat(v);
  if (!Number.isFinite(n)) return null;
  return n.toLocaleString('en-US', { maximumFractionDigits: digits });
}

/**
 * Format a timestamp as a dated moment like "Sep 30, 14:30", used to label a snapshot's capture time.
 * Only down to the minute: a leaderboard is "this batch of data", not "this second's data"; more precision would only be false precision.
 */
export function fmtStamp(ts) {
  return new Date(ts).toLocaleString(LOCALE === 'en' ? 'en-US' : 'zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Abbreviate large numbers: 12345 → 12.3k */
export function compact(v) {
  const n = typeof v === 'number' ? v : parseFloat(v);
  if (!Number.isFinite(n)) return null;
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(1)}M`;
}

/** Escape: model names/descriptions come from upstream; inserting them into the DOM raw would execute their markup as HTML */
export function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Fetch JSON with caching.
 * Why not use fetch's cache option: that is the HTTP cache, controlled by upstream response headers;
 * what we want is "don't re-fetch 46 pages during this page visit in this session", so we store it ourselves.
 *
 * ★ This version adds one more catch: the **property access itself** on `sessionStorage` throws
 * SecurityError in some browsers (when cookies/site data are fully blocked, e.g. Chrome with "block all cookies",
 * embedded WebViews, or some private modes). The old code had this access outside the try,
 * so a storage policy alone could kill the whole page script at evaluation time -- and it's only a cache; it shouldn't have that power.
 * The storage layer degrades wholesale to "always miss" (hit the network every time); everything else works as usual.
 */
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_PREFIX = 'trend-panel-cache:';
const cacheKey = (k) => `${CACHE_PREFIX}${k}`;

/** Get a cache entry (returned together with its write time t, for labels like "fetched at HH:MM"); expired/error returns null */
function readCacheEntry(key, ttl) {
  try {
    const raw = sessionStorage.getItem(cacheKey(key));
    if (!raw) return null;
    const { t, v } = JSON.parse(raw);
    return Date.now() - t < ttl ? { t, v } : null;
  } catch {
    return null;
  }
}

function readCache(key, ttl) {
  return readCacheEntry(key, ttl)?.v ?? null;
}

function writeCache(key, value) {
  try {
    sessionStorage.setItem(cacheKey(key), JSON.stringify({ t: Date.now(), v: value }));
  } catch {
    /* If it can't be stored, so be it (quota/private mode/storage disabled); it doesn't affect this render */
  }
}

/**
 * Clear this page's cache (diagnostic use; the refresh button on the page was removed 2026-10-20). Returns how many entries were cleared.
 * Only clears the 10-minute sessionStorage cache; **snapshots in localStorage are not cleared** --
 * snapshots are the fallback when "upstream is unreadable", and refreshing wants new data, not to throw away the only old data.
 */
export function clearCache() {
  let n = 0;
  try {
    for (const k of Object.keys(sessionStorage)) {
      if (k.startsWith(CACHE_PREFIX)) {
        sessionStorage.removeItem(k);
        n += 1;
      }
    }
  } catch {
    /* No cache to clear when storage is unavailable -- panels hit the network every time anyway */
  }
  return n;
}

/* ── localStorage snapshot layer: fallback for "upstream is unreadable", longer-lived than sessionStorage ──
 *
 * The two storage layers have different jobs:
 *   - sessionStorage cache (the group above) = a **fresh cache** of "don't re-fetch within these 10 minutes";
 *     losing it when the tab closes is fine -- just fetch again;
 *   - localStorage snapshot = the **record** of "this browser's last successful fetch",
 *     which survives tab switches and browser restarts -- the value of a fallback is precisely that it's still there.
 *
 * A snapshot always carries its write time (t), and the UI labels it honestly ("fetched at ..."): old data shows an old time
 * and never poses as new. If it can't be stored (private mode/quota full), treat it as no fallback; this render is unaffected.
 */
const SNAP_PREFIX = 'trend-snap:';

/** Read a snapshot (returned with its write time); too old/missing/storage unavailable returns null */
function readSnapshot(key, maxAgeMs = Number.MAX_SAFE_INTEGER) {
  try {
    const raw = localStorage.getItem(SNAP_PREFIX + key);
    if (!raw) return null;
    const { t, v } = JSON.parse(raw);
    return Date.now() - t < maxAgeMs ? { t, v } : null;
  } catch {
    return null;
  }
}

function writeSnapshot(key, v) {
  try {
    localStorage.setItem(SNAP_PREFIX + key, JSON.stringify({ t: Date.now(), v }));
  } catch {
    /* If it can't be stored there is no fallback; this render is unaffected */
  }
}

/**
 * The **force refetch** flag for "refresh data" -- since 2026-10-20 the page no longer has a refresh button
 * (a scheduled job refreshes in-site snapshots every 2 hours), so this flag and `clearCache()` remain as
 * a **diagnostic back door**: manually set `trend-force-refetch=1` in sessionStorage and
 * the next eval board load skips the 7-day snapshot and fetches upstream directly. No button calls it, so it takes no UI space.
 */
const FORCE_KEY = 'trend-force-refetch';

function forceRefetch() {
  try {
    if (sessionStorage.getItem(FORCE_KEY)) {
      sessionStorage.removeItem(FORCE_KEY);
      return true;
    }
  } catch {
    /* If it can't be read, treat it as unset -- at worst this load isn't forced; it cannot error */
  }
  return false;
}

/**
 * 2026-10-21 JSON cache busting (proposed by owner): in-site data snapshots get cached by browsers/CDNs,
 * so after data updates every 2 hours, returning visitors may keep getting the old JSON. All references under `assets/data/`
 * uniformly get `?v=<data version>` appended: build-site writes the version at build time (the millisecond timestamp of the
 * newest `fetchedAt` among all snapshots) -- if data doesn't change, v doesn't change (returning visitors keep their cache); if data changes,
 * v must change (a new URL necessarily busts the cache). External sources and URLs that already have a query string are left alone.
 * The version is read from the global **at call time**: in built output an inline HTML script sets
 * `window.__TREND_DATA_V__` first, and the module loads after it; when unbuilt/placeholder leaked, return the URL as-is.
 */
export function snapCacheBust(url) {
  if (typeof url !== 'string') return url;
  const raw = (typeof globalThis !== 'undefined' && globalThis.__TREND_DATA_V__) || '';
  const v = /^\d+$/.test(String(raw)) ? String(raw) : '';
  if (!v || !url.includes('/assets/data/') || url.includes('?')) return url;
  return `${url}?v=${v}`;
}

async function cachedJson(key, url, { ttl = CACHE_TTL_MS } = {}) {
  const hit = readCache(key, ttl);
  if (hit !== null) return hit;
  const res = await fetch(snapCacheBust(url), { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  const v = await res.json();
  writeCache(key, v);
  return v;
}

/**
 * Per-board in-site snapshots take priority (owner decision 2026-10-20: **one independent json per category, all refreshed on a schedule**).
 *
 * The 39 boards' data files are uniformly `./data/<key>.json` (`{key, name, fetchedAt, payload}`,
 * refreshed in scheduled jobs by `scripts/fetch-live-boards.mjs` + the various fetch-* scripts). Here we read
 * the in-site snapshot first; only when the file is missing/corrupt do we fall back to `liveFallback()` (direct online fetch) -- if local dev
 * never ran the snapshot scripts, or an upstream just changed address, the panel doesn't just go empty.
 *
 * Snapshot TTL is relaxed to 6 hours: the scheduled job refreshes files every 2 hours, so the browser needn't
 * re-fetch the same file every 10 minutes (newmodels 4.8MB / swebench 4MB would burn traffic at the default TTL).
 */
async function boardData(key, liveFallback) {
  try {
    const snap = await cachedJson(`pb-${key}`, new URL(`./data/${key}.json`, import.meta.url).href, {
      ttl: 6 * 60 * 60 * 1000,
    });
    if (snap && snap.payload !== undefined) return snap.payload;
  } catch {
    /* No in-site snapshot → direct online fetch as fallback */
  }
  if (typeof liveFallback === 'function') return liveFallback();
  throw new Error(L('err.noBoard'));
}

/**
 * The capture time of the per-board in-site snapshot (`fetchedAt`), used for the bottom "data updated at".
 * It uses **the same cache key** as boardData (`pb-<key>`) -- the second call hits the cache and
 * doesn't re-request; an expired cache only re-reads the same static file without hitting upstream.
 * If unreadable (no snapshot / missing field), return null: the caller then omits that line --
 * better absent than passing "now" off as the data's freshness.
 */
async function snapTime(key) {
  try {
    const snap = await cachedJson(`pb-${key}`, new URL(`./data/${key}.json`, import.meta.url).href);
    const t = Date.parse(snap?.fetchedAt);
    return Number.isFinite(t) ? t : null;
  } catch {
    return null;
  }
}

/* ================================================================== */
/* Panel scaffolding                                                    */
/* ================================================================== */

/**
 * Panel container.
 *
 * Why check `typeof document` here: this file is also imported by Node tests
 * (to test the two pure-logic pieces, YAML parsing and page merging). Touching `document` at top level would stop tests
 * from even loading the module, so the "two most error-prone parts" would go untested.
 */
const panelsRoot = typeof document === 'undefined' ? null : document.querySelector('#panels');

/**
 * All panel ids -- **the page-address contract**.
 *
 * Each panel id is three things at once: a DOM contract (`#panel-<id>`), the `data-jump` value on
 * index-strip chips, and a key in `BOARD_ICONS`.
 * Changing an id = changing the address; it must be changed together with the publish set and header nav (`site.test.js` watches it).
 *
 * The truth lives in `./boards.js` (a sibling file): the browser only gets files in the publish set,
 * so it must live under `assets/` for `trend.js` to import it. The three consumers running in Node
 * (build script, site tests, header generator) can import it across directories, but not the reverse.
 * Re-exporting it here lets tests keep taking it from the same place (and saves existing users of
 * `./trend.js` from changing their imports).
 */
export { BOARD_IDS, BOARD_TAGS, BOARD_ICONS, BOARD_ORDER } from './boards.js';
import { BOARD_IDS, BOARD_TAGS, BOARD_ICONS, BOARD_ORDER, TOPIC_SLUGS } from './boards.js';

/**
 * Which panel this page should run: the one named by `data-board`; **if absent, all of them**.
 *
 * After the flat site, **the home page is exactly the "no `data-board`" case** -- one page holds all 34 panels.
 * So this fallback went from "the path for when the attribute was forgotten" to the main path: absent → run all (slower but correct),
 * unknown name → hard error (see the error in startAll; silent blank is the failure this site least wants).
 * The order panels run in comes from `BOARD_ORDER` (grouped by topic), not `BOARD_IDS` (that's the stable list).
 */
const requestedBoard = String(panelsRoot?.dataset?.board || '').trim();
const wantedIds = requestedBoard ? BOARD_IDS.filter((id) => id === requestedBoard) : BOARD_ORDER;

/**
 * Single-panel page: this page has only one panel, so that panel is the page's main content --
 * its title is promoted to `<h1>` (one h1 per page, and no duplicate hero title).
 * That way "what the panel is called" still has one source, `i18n.js`, with not a word repeated in page files.
 *
 * After the flat site, "single-panel page" no longer exists (the home page holds them all), but the `data-board` entry remains:
 * `trend.js` still supports "run only one panel", and tests use it to verify how scaffolding is laid out.
 */
const SINGLE_BOARD = Boolean(requestedBoard);

/**
 * Which container a panel should be mounted into.
 *
 * The flat page splits `#panels` into 6 **topic sections** (`<div class="topic-grid" data-panels>` inside
 * `<section class="topic" id="topic-<slug>">`). A panel mounts into its own topic's section, so
 * "boards of the same kind sit together". `attachPanel`'s "replace in place for the same id" therefore takes effect
 * **within the section** -- switching sub-boards leaves the panel in place instead of jumping to another section.
 *
 * When the topic container isn't found, fall back to `panelsRoot`: that's the single-panel page and Node test case
 * (no topic sections, just one container).
 */
function rootFor(id) {
  const topic = BOARD_TAGS[id]?.topic;
  const grid = topic ? $(`#topic-${topic} [data-panels]`) : null;
  return grid || panelsRoot;
}

/**
 * Get an existing panel handle (the handle for `#panel-<id>`), or null if absent.
 * The handle's shape matches what `panel()` returns, so the loader doesn't care whether the panel was
 * "just created" or "created during scaffolding".
 */
function panelHandle(el) {
  return {
    el,
    status: (text, kind = '') => {
      const p = $('.panel-status', el);
      if (!p) return;
      p.textContent = text;
      // The spinner shows only while it's still working; it stops when a result or an error arrives 
      p.className = `panel-status ${kind}${kind ? '' : ' loading'}`;
      p.hidden = !text;
    },
    body: (html) => {
      const b = $('.panel-body', el);
      if (b) b.innerHTML = html;
    },
  };
}

/**
 * Ensure a panel's scaffolding exists and return its handle.
 *
 * ## Why it's needed (a core piece of the flat site)
 * Lazy loading wants "scaffolding first, then observe, fetch when scrolled to". But today the panel shell is created
 * **inside** the loader -- leaving nothing to observe. So at startup we `ensurePanel` a block of scaffolding for each panel
 * (synchronous, zero network); the observer watches those blocks; on scroll it calls the loader, which fills the
 * same block (`ensurePanel` is idempotent: if `#panel-<id>` exists, return it as-is).
 *
 * ## Why the loader also calls it
 * Sub-board switching works by "calling the loader again" (chip click → `loadRepos('month')`). On that path the
 * scaffolding is already there, and `ensurePanel` returns it directly, so **no rebuild, no re-layout** -- exactly the behavior
 * the `attachPanel` "replace in place for the same id" fix wanted to preserve (see those tests).
 */
function ensurePanel(meta) {
  const existing = panelsRoot?.querySelector?.(`#panel-${meta.id}`);
  if (existing) return panelHandle(existing);
  return panel(meta);
}

/** Loading skeleton: lay down a few gray bars so people know "content will be here" and roughly the shape of a table */
function skeleton(lines = 5) {
  return `<div class="skeleton" aria-hidden="true">${'<span></span>'.repeat(lines)}</div>`;
}

/**
 * The panel scaffolding's **icon is the only required piece of information** -- it must be placed when scaffolding is built,
 * otherwise the lazy-loading observer has nothing to watch and the panel stays a row of gray bars.
 *
 * Icon names used to be literals in each loader (`panel({ iconName: 'trophy' })`).
 * After the flat site, scaffolding has to be built **before the loader**, so the icon became the truth for "will rendering blow up"
 * (`icon()` in `ui.js` **throws** on an unregistered name), which is why it moved into
 * `boards.js` (`BOARD_ICONS`) -- where panel ids and labels have their truth,
 * and where the browser can reach it. Titles and descriptions are still set by the loader during fill-in.
 *
 * When an id is missing from the registry, fall back to `'box'`: `icon('box')` is a valid icon, so scaffolding won't blow up;
 * the real icon is overwritten by the loader's `ensurePanel`.
 */
function shellMeta(id) {
  return {
    id,
    iconName: BOARD_ICONS[id] || 'box',
    title: L(`p.${id}.title`),
  };
}

/**
 * Mount a newly created panel into a container -- **replace in place if the same id already exists**.
 *
 * ★ This was a real bug: `panel()` called `appendChild` unconditionally, so "switching sub-boards"
 * (a chip click re-calls the loader) wasn't a switch but **appending another panel with the same id**,
 * with the old one still in the DOM -- readers still saw the old data, as if "clicking did nothing".
 * No page error, and the browser doesn't point out two elements with the same id either.
 *
 * Extracting it into its own function made it testable: it only needs something "parent-like" (`querySelector`
 * / `appendChild` / `replaceWith`), not a whole fake DOM.
 */
export function attachPanel(root, el, id) {
  const existing = root.querySelector(`#panel-${id}`);
  // Replace in place rather than "remove then append": the latter moves the panel to the end of the list,
  // and on multi-panel pages the order changing would be baffling.
  if (existing) existing.replaceWith(el);
  else root.appendChild(el);
  return el;
}

/**
 * Create a panel and return its handle.
 * The panel appears as "loading" first and is replaced when filled -- avoiding a blank page waiting on the slowest source.
 *
 * ★ Mounting **only goes through `attachPanel`** (`trend.test.js` has a source-level assertion watching this):
 * calling `panelsRoot.appendChild` directly would turn "switch sub-board" back into "append another panel with the same id".
 */
function panel({ id, iconName, title }) {
  const el = document.createElement('section');
  el.className = 'panel';
  el.id = `panel-${id}`;
  // When the whole page has only this panel (a `data-board` page), its title is the page's title -- h1 carries it 
  // (one h1 per page; screen readers can also announce immediately what page this is).
  // On the flat page it isn't: the page h1 is the site title and topic sections are h2, so the panel falls to h3,
  // keeping the hierarchy consistent (`site.css`'s `.panel-head :is(h1, h3)` is the other half).
  const heading = SINGLE_BOARD ? 'h1' : 'h3';
  el.innerHTML = `
    <header class="panel-head">
      <${heading}><span class="panel-icon">${icon(iconName)}</span>${esc(title)}</${heading}>
    </header>
    <p class="panel-status loading" aria-live="polite">${L('ui.loading')}</p>
    <div class="panel-body">${skeleton()}</div>`;
  attachPanel(rootFor(id), el, id);
  return {
    el,
    status: (text, kind = '') => {
      const p = $('.panel-status', el);
      p.textContent = text;
      // The spinner shows only while it's still working; it stops when a result or an error arrives 
      p.className = `panel-status ${kind}${kind ? '' : ' loading'}`;
      p.hidden = !text;
    },
    body: (html) => {
      $('.panel-body', el).innerHTML = html;
    },
  };
}

/* ================================================================== */
/* Board list (top N)                                                  */
/* ================================================================== */

/**
 * Board list: show the top N (default 20) in one view, **one row per entry, following momoyu.cc's form**.
 *
 * Why no more card grid: cards are "cards inside a card" -- the panel is already a card with a background,
 * and putting a ring of bordered round cards inside means that with 34 panels per page the visual weight is all in "frames",
 * while the title a card can hold is only a small part. The momoyu.cc version is a **single-column borderless list**:
 * rank / title / value in three columns + 12px row spacing; row height itself separates, and information density is much higher.
 *
 * ## When a row is a link
 * **Per row** (not once for the whole board): `cfg.link` is provided and **this row** yields a non-empty address → the whole row is
 * `<a target="_blank">`; otherwise it's a non-clickable `<span>`. Two reasons:
 *   - 5 boards (aider / newmodels / swebench / orAuthors / orPerf) can't get a decent original-page address from their data --
 *     those boards have no `link` at all;
 *   - while `orApps` provides `link: (r) => r.url`, and **some rows**' url is empty.
 * Deciding per board would produce `<a href="">` in the second case: it looks clickable and jumps back to this page.
 * Better one link fewer than one fake link.
 *
 * ## ★ `href` must be escaped -- it goes into an **attribute** position
 * Links used to appear only in `openDetail` copy and `<a href>`, via `esc(link)`;
 * now it comes straight from upstream raw URLs (`r.url` / `r.html_url` without `encodeURI`),
 * so a single `"` closes the attribute and injects tags into the row. So here it's **unconditionally `esc(href)`**.
 *
 * ## ★ value / meta are still **optional**; the null check must come before the call
 * Earlier this was `cfg.value(r) ? … : ''` -- it looked like a null check but **called first, checked after**:
 * a board without `meta` would throw `cfg.meta is not a function` right here, turning the whole panel into
 * "read failed" (the aaBench board removed earlier). Now both sides agree: **check the function exists first, then call**.
 *
 * `title` is still required -- a row without a title is meaningless; missing it should blow up in development,
 * not render a blank row.
 *
 * ## Escaping is the caller's job (same convention as table())
 * `title` / `value` / `meta` output lands in HTML as-is; each loader already wraps it in `esc()`.
 * Here we **don't wrap again**: wrapping would also escape the `<span class="v-num">` deliberately kept in config.
 * One live constraint follows: these three functions' output **must not contain `<a>`** (the site once broke the whole grid
 * by nesting `<a>` inside `<a>`), so when the whole row is a link there is no nested layer.
 */
export function cardList(rows, cfg) {
  if (!rows.length) return `<p class="empty">${L('ui.noData')}</p>`;
  const items = rows
    .map((r, i) => {
      const value = cfg.value ? cfg.value(r) : '';
      const meta = cfg.meta ? cfg.meta(r) : '';
      const inner =
        rankBadge(r.__rank ?? i + 1) +
        `<span class="li-title">${cfg.title(r)}</span>` +
        (value ? `<span class="li-val">${value}</span>` : '') +
        (meta ? `<span class="li-meta">${meta}</span>` : '');
      const href = cfg.link ? cfg.link(r) : null;
      // Empty string / null / undefined all fall back to a non-clickable <span>
      return href
        ? `<li><a class="li" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${inner}</a></li>`
        : `<li><span class="li">${inner}</span></li>`;
    })
    .join('');
  return `<ul class="card-list">${items}</ul>`;
}

/**
 * Extract a row's value for comparison.
 * Prefer `col.value(row)` (a separate value function for rendering, avoiding HTML parsing for sorting),
 * otherwise use `row[col.field]`.
 */
function cellValue(col, row) {
  return col.value ? col.value(row) : row[col.field];
}

/**
 * On a batch of rows: "group filter → text search → sort".
 *
 * Extracted as a pure function because 11 panels all need these three, with different data shapes
 * (models/apps/datasets/papers/repos/scores). One implementation keeps the rules from differing per panel --
 * especially the "empty values always sort last" rule below, which hand-writing per site would inevitably miss somewhere.
 *
 * ★ Empty values always sort last (in both ascending and descending order): otherwise, ascending would bunch "no data" at the top,
 * and what readers see is a fake leaderboard made of empty values.
 */
export function applyBoardState(rows, cols, state, { searchFields = [], groupField = null } = {}) {
  let out = Array.isArray(rows) ? rows : [];

  if (groupField && state.group && state.group !== '*') {
    out = out.filter((r) => String(r?.[groupField] ?? '') === state.group);
  }

  const q = String(state.q || '').trim().toLowerCase();
  if (q) {
    const fields = searchFields.length ? searchFields : ['id', 'name', 'model', 'title', 'full_name'];
    out = out.filter((r) => fields.some((f) => String(r?.[f] ?? '').toLowerCase().includes(q)));
  }

  if (state.sort && cols[state.sort.index]) {
    const col = cols[state.sort.index];
    const dir = state.sort.dir === 'asc' ? 1 : -1;
    out = [...out].sort((a, b) => {
      const va = cellValue(col, a);
      const vb = cellValue(col, b);
      const ea = va === null || va === undefined || va === '';
      const eb = vb === null || vb === undefined || vb === '';
      if (ea && eb) return 0;
      if (ea) return 1; // Empty values always go last
      if (eb) return -1;
      const na = typeof va === 'number' ? va : Number(va);
      const nb = typeof vb === 'number' ? vb : Number(vb);
      if (Number.isFinite(na) && Number.isFinite(nb)) return (na - nb) * dir;
      return String(va).localeCompare(String(vb)) * dir;
    });
  }
  return out;
}

/**
 * Attach a filterable/sortable board to a panel.
 *
 * State (search term, group, sort) lives in the closure; each change re-renders only the panel body
 * and **re-binds** events -- because the DOM was replaced wholesale. This is the site's single board-rendering entry point.
 */
export function mountBoard(p, cfg) {
  const state = { q: '', group: '*', sort: cfg.defaultSort || null };
  const baseRows = cfg.rows;

  const draw = () => {
    let rows = applyBoardState(baseRows, cfg.cols, state, cfg);
    // transform is applied **after** "filter + sort" -- rank badges must be recomputed in the currently shown order,
    // otherwise after filtering half away the numbers still sit at their original positions (1,3,7,…)
    if (cfg.transform) rows = cfg.transform(rows);
    const shown = cfg.limit ? rows.slice(0, cfg.limit) : rows;
    // Default is **the first 50 rows** (owner request 2026-10-19: "by default give the first 50 or
    // some number"). Most upstream sources already only fetch 50 (the three HF boards, papers, datasets,
    // spaces, eval); a few fetch 30/40 -- give as many as there are, no more collapsing.
    const limit = cfg.cardLimit ?? 50;
    // ── List area: only the first N rows, not expanded ──
    // The list is taken **after filtering/sorting**, so what you see while searching is exactly the matching rows.
    // Since 2026-10-19 there is no "full list" collapsed section: with 39 panels per page, an expanded section doubles
    // the height of every block, making skimming harder; defaulting to the first 50 rows (some boards 30–60) already covers
    // the "seeing the top few is enough" usage for the vast majority of readers.
    const list = cfg.card ? cardList(shown.slice(0, limit), cfg.card) : '';
    // The updated-at line (2026-12-22 requirement): moved from the bottom to the **top of the panel** -- below the title,
    // on the right above the list (`.board-updated`, right-aligned). The copy is still the loader's
    // `st.updated` ("data updated at {time}"), with the time taken from **that board's own** `fetchedAt`.
    // If the loader gives no note (capture time unavailable), don't show this line:
    // better absent than passing "now" off as the data's freshness.
    const note = cfg.note || '';
    const head = note ? `<p class="board-updated">${esc(note)}</p>` : '';

    p.body(head + list);

    // The row itself already carries href at render time (boards with addresses make the whole row an <a>), so no click binding is needed here --
    // the old "click a card for details" went away with the detail layer (rows go straight to the source, one click fewer).
    // Re-bind (the DOM was replaced). Search is debounced ~120ms: on the flat page "redraw on every keystroke"
    // could mean re-sorting tens of thousands of rows (`eval`) per keypress, and typing would stutter.
    const q = p.el.querySelector('[data-q]');
    if (q) {
      let timer = null;
      q.addEventListener('input', () => {
        state.q = q.value;
        const pos = q.selectionStart;
        clearTimeout(timer);
        timer = setTimeout(() => {
          draw();
          // Preserve focus and cursor position, or focus is lost with every character typed
          const nq = p.el.querySelector('[data-q]');
          if (nq) {
            nq.focus();
            try { nq.setSelectionRange(pos, pos); } catch { /* If the type isn't supported, so be it */ }
          }
        }, 120);
      });
    }
    const g = p.el.querySelector('[data-group]');
    if (g) g.addEventListener('change', () => { state.group = g.value; draw(); });
    for (const th of p.el.querySelectorAll('th[data-sort]')) {
      const idx = Number(th.getAttribute('data-sort'));
      const toggle = () => {
        const cur = state.sort;
        // Clicking the same column again → reverse; switching columns → start descending (the board most often wants "the biggest")
        state.sort = cur && cur.index === idx
          ? { index: idx, dir: cur.dir === 'desc' ? 'asc' : 'desc' }
          : { index: idx, dir: 'desc' };
        draw();
      };
      th.addEventListener('click', toggle);
      th.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
      });
    }
  };

  draw();
}

/**
 * Rank badge. The top three use medal colors -- the most important information on a "leaderboard" shouldn't require counting yourself.
 * Besides color there is the number itself, so information isn't conveyed by color alone (color-blind friendly).
 */
export function rankBadge(n) {
  const cls = n <= 3 ? ` r${n}` : '';
  return `<span class="rank${cls}">${n}</span>`;
}

/**
 * Mini bar chart: width relative to **the maximum among the currently displayed rows**.
 * It expresses "relative height", not an absolute scale -- comparable within a table, not across tables.
 * That's enough to "see the gaps at a glance", and needs no axes.
 */
export function bar(value, max) {
  const v = Number(value);
  const m = Number(max);
  if (!Number.isFinite(v) || !Number.isFinite(m) || m <= 0) return '';
  const pct = Math.max(2, Math.min(100, (v / m) * 100)); // Minimum 2%: even a 0 score must show its bar
  return `<span class="bar" aria-hidden="true"><i style="--w:${pct.toFixed(1)}%"></i></span>`;
}

/** Model name → HuggingFace page link (model names have the [org/name] form) */
const hfLink = (id) => `<a href="https://huggingface.co/${encodeURI(id)}" target="_blank" rel="noopener noreferrer">${esc(id)}</a>`;

/* ================================================================== */
/* Boards 1-3: HuggingFace model boards (trending / likes / downloads)                  */
/* ================================================================== */

const HF_MODELS = 'https://huggingface.co/api/models';

/** The three rankings share one renderer, differing only in sort and that "one key number" */
function modelBoardCols(metric) {
  return [
    { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
    { label: L('col.model'), field: 'id', cell: (r) => hfLink(r.id) },
    {
      label: L('col.task'),
      field: 'pipeline_tag',
      cls: 'col-2',
      cell: (r) => (r.pipeline_tag ? `<span class="tag">${esc(r.pipeline_tag)}</span>` : ''),
    },
    {
      // Table headers use an icon + visually hidden text: the icon saves space, the text lets screen readers announce them
      html: `${icon(metric.icon)}<span class="sr-only">${esc(metric.label)}</span>`,
      num: true,
      field: metric.field,
      cell: (r) => `${bar(r[metric.field], metric.max)}${compact(r[metric.field]) ?? '—'}`,
    },
    {
      html: `${icon('heart')}<span class="sr-only">${L('col.likes')}</span>`,
      num: true,
      cls: 'col-2',
      field: 'likes',
      cell: (r) => compact(r.likes) ?? '—',
    },
    {
      html: `${icon('download')}<span class="sr-only">${L('col.downloads')}</span>`,
      num: true,
      cls: 'col-2',
      field: 'downloads',
      cell: (r) => compact(r.downloads) ?? '—',
    },
  ];
}

/** Rank badges must be recomputed **after filtering/sorting**, or after filtering half away the numbers are still original */
function withRank(rows) {
  return rows.map((r, i) => ({ ...r, __rank: i + 1 }));
}

async function loadModelBoard({ id, iconName, title, sort, metric }) {
  const p = ensurePanel({ id, iconName, title });
  try {
    const url = `${HF_MODELS}?sort=${sort}&direction=-1&limit=50`;
    const [data, updated] = await Promise.all([boardData(id, () => cachedJson(`hf-${sort}`, url)), snapTime(id)]);
    if (!Array.isArray(data)) throw new Error(L('err.notArray'));
    p.status('', 'ok');
    const max = Math.max(...data.map((r) => Number(r[metric.field]) || 0), 0);
    mountBoard(p, {
      rows: data,
      cols: modelBoardCols({ ...metric, max }),
      defaultSort: { index: 3, dir: 'desc' },
      searchFields: ['id'],
      groupField: 'pipeline_tag',
      groupLabel: L('ui.allTasks'),
      placeholder: L('ui.searchModels'),
      // The row itself must carry the rank: numbers must follow after reordering
      transform: withRank,
      note: updated ? L('st.updated', { time: fmtStamp(updated) }) : '',
      card: {
        title: (r) => esc(r.id),
        value: (r) => `<span class="v-num">${compact(r[metric.field]) ?? '—'}</span> <span class="v-unit">${esc(metric.label)}</span>`,
        meta: (r) =>
          (r.pipeline_tag ? `<span class="tag">${esc(r.pipeline_tag)}</span>` : '') +
          `<span class="tag">${icon('heart')}${compact(r.likes) ?? '0'}</span>` +
          `<span class="tag">${icon('download')}${compact(r.downloads) ?? '0'}</span>`,
        link: (r) => `https://huggingface.co/${encodeURI(r.id)}`,
      },
    });
  } catch (e) {
    p.status(L('st.failed', { msg: e.message }), 'err');
    p.body('');
  }
}

/* ================================================================== */
/* Board 4: HuggingFace open-model eval board                                   */
/* ================================================================== */

const EVAL_DS = 'open-llm-leaderboard%2Fcontents';
const EVAL_ENDPOINT = 'https://datasets-server.huggingface.co/rows';
const EVAL_PAGE = 100;
const EVAL_TOP = 50;

/**
 * Fetch pacing -- **lower concurrency + spaced batches + tiered backoff**, all parameters calibrated from measurements on 2026-09-30:
 *
 * datasets-server for anonymous IPs is a token bucket of "burst capacity + slow refill":
 *   - when the bucket is full, 46 pages at 8 concurrent can all return 200 (measured 11.9s);
 *   - after earlier requests drain the bucket, 429 `Too Many Requests` persists **about 60–70 seconds** before refilling
 *     (measured: after 46 bursts, probing every 10s, +10s…+60s all 429, +70s back to 200);
 *   - the old implementation used 8 concurrent and **immediately resent the same request** on failure, causing chained 429s on a half-empty bucket:
 *     production actually saw 13/46 pages fail (71% coverage) and "couldn't even get the first page".
 *
 * So the policy is: 3 concurrent + 700ms between batches (~1.2 requests/sec sustained, ~35s for the full set when the bucket is full);
 * normal failures use short backoff (starting at 800ms, growing exponentially); **429 gets its own long backoff** (25s × attempt count, capped at 60s --
 * waiting for the bucket to refill, not for the network to recover; short backoff just hits it again).
 * `live-check.mjs` reuses this policy, so the health check runs at the visitor's real pacing.
 */
export const EVAL_FETCH = {
  batch: 3, // Pages fetched per batch
  batchGapMs: 700, // Pause between batches: rate limiting counts requests per second, so back-to-back sending means concurrency was never lowered
  attempts: 3, // Attempts per page (including the first)
  firstAttempts: 5, // The first page decides the total page count and the whole panel's fate, so give it two extra chances
  backoffMs: 800, // Backoff base for normal failures (network jitter/5xx): 800ms → 1.6s → 3.2s… capped at 5s
  rateLimitUnitMs: 25000, // Backoff unit for 429: 25s × attempt count, capped at 60s (waiting for bucket refill; see evalRetryWaitMs)
};

/** The eval board snapshot's "direct-use window": the data source was archived in 2025-03, so the snapshot is the latest full set;
 *  snapshots within 7 days are used directly without hitting upstream for 46 requests (see loadEvalBoard). */
const EVAL_SNAPSHOT_MS = 7 * 24 * 60 * 60 * 1000;

const evalRowsUrl = (offset) =>
  `${EVAL_ENDPOINT}?dataset=${EVAL_DS}&config=default&split=train&offset=${offset}&length=${EVAL_PAGE}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** How long to wait before retrying after the nth failure (normal failures): base grows as a power of 2, capped at 5s. Pure function, tests watch it */
export function evalBackoffMs(attempt, base = EVAL_FETCH.backoffMs) {
  return Math.min(base * 2 ** (attempt - 1), 5000);
}

/**
 * How long to wait before retrying after the nth failure (**by failure type**):
 *   - upstream 429 with Retry-After → do what upstream says (it knows better than our guess);
 *   - 429 without one → `rateLimitUnitMs` × attempt count, capped at 60s. **It's not a network problem,
 *     it's the bucket needing to refill**: measured, a drained bucket takes ~60–70s to recover; retrying every second just hits it again;
 *   - other failures (network jitter / 5xx / parse errors) → short backoff (evalBackoffMs) is enough.
 * Pure function; the `pacing` parameter lets tests inject zero waits; browsers always use the EVAL_FETCH defaults.
 */
export function evalRetryWaitMs(status, retryAfterMs, attempt, pacing = EVAL_FETCH) {
  if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) return retryAfterMs;
  if (status === 429) return Math.min((pacing.rateLimitUnitMs ?? 0) * attempt, 60000);
  return evalBackoffMs(attempt, pacing.backoffMs);
}

/** One raw row → the fields we need to display; rows missing a score return null (keep nulls out of sorting) */
export function normalizeEval(row) {
  const model = String(row.fullname || '').trim();
  if (!model) return null;
  const score = parseFloat(row['Average ⬆️']);
  if (!Number.isFinite(score)) return null;
  const f = (k) => {
    const v = parseFloat(row[k]);
    return Number.isFinite(v) ? v : null;
  };
  return {
    model,
    score,
    ifeval: f('IFEval'),
    bbh: f('BBH'),
    math: f('MATH Lvl 5'),
    gpqa: f('GPQA'),
    mmlupro: f('MMLU-PRO'),
    params: f('#Params (B)'),
  };
}

/** Fetch one page of raw scores; returns null if retries are exhausted (a single failed page shouldn't make the whole board vanish) */
async function fetchEvalPage(offset, attempts = EVAL_FETCH.attempts, pacing = EVAL_FETCH) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let status = null; // This round's failed HTTP status (null for network-layer errors)
    let retryAfterMs = null; // On upstream 429 it says clearly "how soon to come back"
    try {
      const res = await fetch(evalRowsUrl(offset), { headers: { accept: 'application/json' } });
      status = res.status;
      if (!res.ok) {
        const ra = Number(res.headers?.get?.('retry-after'));
        if (Number.isFinite(ra) && ra > 0) retryAfterMs = Math.min(ra * 1000, 60000);
        throw new Error(`HTTP ${res.status}`);
      }
      const j = await res.json();
      if (!Array.isArray(j?.rows)) throw new Error(L('err.noRows'));
      return j;
    } catch (e) {
      // Backoff duration differs by failure type (see evalRetryWaitMs): 429 waits for bucket refill, others for the network to recover.
      // The old implementation retried the same request immediately on failure -- for 429 that's exactly hitting the rate limit again
      if (attempt === attempts) return null;
      await sleep(evalRetryWaitMs(status, retryAfterMs, attempt, pacing));
    }
  }
  return null; // The loop shouldn't reach here normally; this line is for people reading the code
}

/**
 * Fetch the full set (first page probes the total → remaining pages in paced batches).
 *
 * Why the first page must come first: **the page count is only known after `num_rows_total` arrives**
 * (46 isn't hardcoded; it changes as upstream adds models). If the first page fails, fail explicitly --
 * without a total there's no way to judge "what fraction was fetched", and better to say it failed than show a partial board.
 *
 * The `policy` parameter is for tests and `live-check.mjs` (pass zero delay to run fast);
 * in the browser the EVAL_FETCH defaults above always apply.
 */
export async function fetchAllEvalPages(onProgress, policy = EVAL_FETCH) {
  const first = await fetchEvalPage(0, policy.firstAttempts, policy);
  if (!first) throw new Error(L('err.evalFirst'));

  const total = Number.isFinite(first.num_rows_total) ? first.num_rows_total : null;
  const pageCount = total ? Math.ceil(total / EVAL_PAGE) : 1;
  const rows = [...first.rows.map((x) => x.row)];
  let failed = 0;

  const rest = [];
  for (let o = EVAL_PAGE; o < pageCount * EVAL_PAGE; o += EVAL_PAGE) rest.push(o);

  onProgress?.({ done: 1, total: pageCount, got: rows.length, failed });

  for (let i = 0; i < rest.length; i += policy.batch) {
    // Batch spacing: rate limiting counts requests per second, so seamless back-to-back batches equal no reduced concurrency
    if (i > 0) await sleep(policy.batchGapMs);
    const batch = rest.slice(i, i + policy.batch);
    const results = await Promise.all(batch.map((o) => fetchEvalPage(o, policy.attempts, policy)));
    for (const r of results) {
      if (r) rows.push(...r.rows.map((x) => x.row));
      else failed += 1;
    }
    onProgress?.({ done: 1 + Math.min(i + policy.batch, rest.length), total: pageCount, got: rows.length, failed });
  }
  return { rows, failed, total, pageCount };
}

function evalBoardCols(max) {
  return [
    { label: '#', sortable: false, cell: (r) => rankBadge(r.rank) },
    { label: L('col.model'), field: 'model', cell: (r) => hfLink(r.model) },
    { label: L('col.avg'), num: true, field: 'score', cell: (r) => `${bar(r.score, max)}${num(r.score, 1) ?? '—'}` },
    // The following columns collapse on narrow screens (`.col-2` in site.css): horizontally scrolling 9 columns on a phone is hard to use,
    // keeping "which model, what score" readable as the priority
    { label: L('col.params'), num: true, cls: 'col-2', field: 'params', cell: (r) => num(r.params, 1) ?? '—' },
    { label: 'IFEval', num: true, cls: 'col-2', field: 'ifeval', cell: (r) => num(r.ifeval, 1) ?? '—' },
    { label: 'BBH', num: true, cls: 'col-2', field: 'bbh', cell: (r) => num(r.bbh, 1) ?? '—' },
    { label: 'MATH', num: true, cls: 'col-2', field: 'math', cell: (r) => num(r.math, 1) ?? '—' },
    { label: 'GPQA', num: true, cls: 'col-2', field: 'gpqa', cell: (r) => num(r.gpqa, 1) ?? '—' },
    { label: 'MMLU-PRO', num: true, cls: 'col-2', field: 'mmlupro', cell: (r) => num(r.mmlupro, 1) ?? '—' },
  ];
}

/** Eval board: rank must be recomputed in the current order every time */
function rankEvalRows(rows) {
  return rows.map((r, i) => ({ ...r, rank: i + 1 }));
}

/** Mounting the eval board: limit uses EVAL_TOP, and put scope like "how many pages covered" in the description */
function mountEvalBoard(p, models, note) {
  mountBoard(p, {
    rows: models,
    cols: evalBoardCols(Math.max(...models.map((r) => r.score), 0)),
    defaultSort: { index: 2, dir: 'desc' },
    limit: EVAL_TOP,
    searchFields: ['model'],
    placeholder: L('ui.searchModels'),
    transform: rankEvalRows,
    note,
    card: {
      title: (r) => esc(r.model),
      value: (r) => `<span class="v-num">${num(r.score, 1)}</span> <span class="v-unit">${L('col.avg')}</span>`,
      meta: (r) =>
        (r.params ? `<span class="tag">${num(r.params, 1)}B</span>` : '') +
        `<span class="tag">IFEval ${num(r.ifeval, 1) ?? '—'}</span>` +
        `<span class="tag">MMLU-PRO ${num(r.mmlupro, 1) ?? '—'}</span>`,
      link: (r) => `https://huggingface.co/${encodeURI(r.model)}`,
    },
  });
}

async function loadEvalBoard() {
  const p = ensurePanel(shellMeta('eval'));

  // ★ Per-board in-site snapshot (2026-10-20): data/eval.json is refreshed by a scheduled job (the data source was archived
  //   in 2025-03, so the script side only refetches when older than the 7-day window). With it, upstream doesn't get 46 rate-limit-sensitive requests;
  //   normalize + dedupe by model name (keeping the higher-scoring version) is the same logic as the direct-fetch path.
  try {
    const snap = await cachedJson('pb-eval', new URL('./data/eval.json', import.meta.url).href, {
      ttl: 6 * 60 * 60 * 1000,
    });
    const rawRows = snap?.payload;
    if (Array.isArray(rawRows) && rawRows.length) {
      const seen = new Map();
      for (const row of rawRows) {
        const m = normalizeEval(row);
        if (!m) continue;
        const prev = seen.get(m.model);
        if (!prev || m.score > prev.score) seen.set(m.model, m);
      }
      const models = [...seen.values()];
      if (models.length) {
        p.status('', 'ok');
        mountEvalBoard(
          p,
          models,
          L('st.updated', { time: fmtStamp(snap?.fetchedAt ? Date.parse(snap.fetchedAt) : Date.now()) }),
        );
        return;
      }
    }
  } catch {
    /* No in-site snapshot → the original chain (this browser's cache → localStorage snapshot → direct fetch) */
  }

  // Use readCacheEntry()/readSnapshot() rather than touching storage directly: when storage is disabled it must degrade to
  // "no cache" instead of crashing the whole panel (it's only a cache; it shouldn't have that power)
  const cached = readCacheEntry('eval-board', CACHE_TTL_MS);
  if (cached && Array.isArray(cached.v) && cached.v.length) {
    p.status('', 'ok');
    mountEvalBoard(p, cached.v, L('st.updated', { time: fmtStamp(cached.t) }));
    return;
  }

  // Snapshots within 7 days are used directly (unless "refresh data" forced a refetch): the data source was archived in 2025-03,
  // so the snapshot is the latest full set -- rather than hitting upstream with 46 rate-limit-sensitive requests on every page visit,
  // make "each browser fetches the full set once every 7 days" the normal case. Label the time honestly.
  const forced = forceRefetch();
  const snap = readSnapshot('eval-board', EVAL_SNAPSHOT_MS);
  if (!forced && snap && Array.isArray(snap.v) && snap.v.length) {
    p.status('', 'ok');
    mountEvalBoard(p, snap.v, L('st.updated', { time: fmtStamp(snap.t) }));
    return;
  }

  p.status(L('st.fetchingPages'));
  const seen = new Map(); // Dedupe by model name: the same model may have several precision versions; keep the higher-scoring one
  let lastStatus = '';
  try {
    const { rows, failed, pageCount } = await fetchAllEvalPages(({ done, total, got, failed }) => {
      const s = failed
        ? L('st.progressFailed', { got, done, total, failed })
        : L('st.progress', { got, done, total });
      if (s !== lastStatus) {
        lastStatus = s;
        p.status(s);
      }
    });

    for (const row of rows) {
      const m = normalizeEval(row);
      if (!m) continue;
      const prev = seen.get(m.model);
      if (!prev || m.score > prev.score) seen.set(m.model, m);
    }
    const models = [...seen.values()];
    if (!models.length) throw new Error(L('err.noBoard'));

    // Only a complete result with **zero missing pages** enters the 10-minute cache; partial success does not --
    // otherwise a 71% coverage fetch would be shown repeatedly as a complete board for the cache's lifetime
    if (!failed) writeCache('eval-board', models);
    // The snapshot (localStorage) is written regardless of completeness: it is only a fallback and the source of the 7-day direct-use window
    writeSnapshot('eval-board', models);

    // The bottom line matches other boards: it only says "data updated at {time}" (2026-10-21).
    // "N pages failed, may be incomplete" is about **this fetch**, so it goes in the status line (top, warning color),
    // not in the permanent bottom.
    p.status(
      failed ? L('st.evalDonePartial', { n: models.length, pages: pageCount, failed, time: fmtStamp(Date.now()) }) : '',
      failed ? 'warn' : 'ok'
    );
    mountEvalBoard(p, models, L('st.updated', { time: fmtStamp(Date.now()) }));
  } catch (e) {
    // Nothing at all was fetched: fall back to the "last successful fetch" snapshot (possibly older than 7 days, time still labeled honestly),
    // rather than giving an empty panel a dry error message -- don't fabricate data, but don't make the reader's trip pointless either
    const last = readSnapshot('eval-board');
    if (last && Array.isArray(last.v) && last.v.length) {
      p.status('', 'warn');
      mountEvalBoard(p, last.v, L('st.evalStale', { msg: e.message, time: fmtStamp(last.t), n: last.v.length }));
      return;
    }
    p.status(L('st.failed', { msg: e.message }), 'err');
    p.body('');
  }
}

/* ================================================================== */
/* Board 5: Aider coding ability board (YAML subset)                                */
/* ================================================================== */

const AIDER_URL =
  'https://raw.githubusercontent.com/Aider-AI/aider/main/aider/website/_data/polyglot_leaderboard.yml';

/**
 * Minimal YAML subset parser.
 *
 * Only recognizes this shape (how Aider's leaderboard actually looks):
 *   - dirname: xxx
 *     model: Gemini 2.0 Pro
 *     pass_rate_2: 35.6
 *     date: 2025-02-25
 * i.e. **a flat array whose elements are "key: scalar value"**. No nesting, anchors, multiline blocks, or inline arrays.
 *
 * ## Nesting must throw rather than keep parsing (tests watch this)
 * A nested mapping (`- a:` followed by a more deeply indented `b: 1` on the next line) means `{a: {b: 1}}` in YAML,
 * but this parser's "read key: value line by line" would **silently flatten** it to `{a: null, b: 1}` --
 * the key remains while its value hangs in the wrong place, with nothing visibly wrong on the page. So indentation is compared explicitly:
 * if a continuation line's key is indented deeper than this element's key, it's nesting and throws.
 * Better that this panel reports "upstream format changed" than shows a quietly misplaced value.
 */
export function parseFlatYamlList(text) {
  const items = [];
  let cur = null;
  let keyIndent = null; // This element's key indentation column (used to detect nesting)
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (/^\s*#/.test(raw) || /^\s*$/.test(raw) || /^---\s*$/.test(raw)) continue;

    // Top-level array element: starts with "- " (after "-" may be a key, or nothing)
    const newItem = /^(\s*)-\s*(.*)$/.exec(raw);
    if (newItem) {
      cur = {};
      items.push(cur);
      const indentAfterDash = newItem[1].length + 2; // "- " takes two columns
      keyIndent = indentAfterDash;
      const rest = newItem[2].trim();
      if (rest) {
        const kv = /^([^:]+):\s*(.*)$/.exec(rest);
        if (!kv) throw new Error(L('err.yamlNotKV', { line: i + 1, text: raw.trim() }));
        // "- key:" with nothing after it = the value is on the next, more deeply indented line (nesting) → throw right away
        if (kv[2].trim() === '') {
          throw new Error(L('err.yamlNested', { line: i + 1, key: kv[1].trim() }));
        }
        cur[kv[1].trim()] = scalar(kv[2]);
      }
      continue;
    }

    const kv = /^(\s+)([^:]+):\s*(.*)$/.exec(raw);
    if (kv && cur) {
      // Deeper indent than this element's key → this is nesting, not a sibling key
      if (keyIndent !== null && kv[1].length > keyIndent) {
        throw new Error(L('err.yamlIndent', { line: i + 1 }));
      }
      if (kv[3].trim() === '') {
        throw new Error(L('err.yamlNested', { line: i + 1, key: kv[2].trim() }));
      }
      cur[kv[2].trim()] = scalar(kv[3]);
      continue;
    }
    throw new Error(L('err.yamlSubset', { line: i + 1, text: raw.trim().slice(0, 60) }));
  }
  return items;
}

/** Scalar conversion: strip quotes, recognize numbers/booleans/null. **No** date parsing (keeps the raw string) */
function scalar(s) {
  let v = String(s ?? '').trim();
  if (/^".*"$/.test(v) || /^'.*'$/.test(v)) return v.slice(1, -1);
  if (v === '' || v === '~' || v === 'null') return null;
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(v)) return parseFloat(v);
  return v;
}

/**
 * Each model in Aider's board has **multiple rows** (different attempts/dates of the same model, one row each),
 * and each model's highest pass_rate_2 is taken as its score.
 */
export function bestAiderRows(entries) {
  const best = new Map();
  for (const e of entries) {
    const model = String(e.model || '').trim();
    const rate = parseFloat(e.pass_rate_2);
    if (!model || !Number.isFinite(rate)) continue;
    const prev = best.get(model);
    if (!prev || rate > prev.rate) best.set(model, { model, rate, date: e.date ?? null });
  }
  return [...best.values()].sort((a, b) => b.rate - a.rate);
}

async function loadAiderBoard() {
  const p = ensurePanel(shellMeta('aider'));
  try {
    // The payload of the in-site snapshot data/aider.json is the raw YAML text (the frontend has its own minimal YAML parser)
    const [yml, updated] = await Promise.all([
      boardData('aider', async () => {
        const res = await fetch(AIDER_URL, { headers: { accept: 'text/plain' } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      }),
      snapTime('aider'),
    ]);
    const rows = bestAiderRows(parseFlatYamlList(yml));
    if (!rows.length) throw new Error(L('err.noBoard'));
    p.status('', 'ok');
    mountBoard(p, {
      rows,
      note: updated ? L('st.updated', { time: fmtStamp(updated) }) : '',
      cols: [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        { label: L('col.model'), field: 'model', cell: (r) => esc(r.model) },
        { label: L('col.rate'), num: true, field: 'rate', cell: (r) => `${num(r.rate, 1)}%` },
        { label: L('col.date'), field: 'date', cell: (r) => esc(r.date ?? '—') },
      ],
      defaultSort: { index: 2, dir: 'desc' },
      searchFields: ['model'],
      placeholder: L('ui.searchModels'),
      transform: withRank,
      card: {
        title: (r) => esc(r.model),
        value: (r) => `<span class="v-num">${num(r.rate, 1)}%</span> <span class="v-unit">${L('col.rate')}</span>`,
        meta: (r) => (r.date ? `<span class="tag">${esc(r.date)}</span>` : ''),
      },
    });
  } catch (e) {
    p.status(
      L('st.failed', { msg: e.message }) + (/YAML|行|Line/.test(e.message) ? L('err.yamlChanged') : L('st.rateLimited')),
      'err'
    );
    p.body('');
  }
}

/* ================================================================== */
/* Board 6: HF Spaces trending (AI apps board)                                   */
/* ================================================================== */

async function loadSpaces() {
  const p = ensurePanel(shellMeta('spaces'));
  try {
    const [data, updated] = await Promise.all([
      boardData('spaces', () => cachedJson('hf-spaces', `${HF_MODELS.replace('/models', '/spaces')}?sort=trendingScore&direction=-1&limit=50`)),
      snapTime('spaces'),
    ]);
    if (!Array.isArray(data)) throw new Error(L('err.notArray'));
    const max = Math.max(...data.map((r) => Number(r.trendingScore) || 0), 0);
    p.status('', 'ok');
    mountBoard(p, {
      rows: data,
      cols: [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        { label: L('col.app'), field: 'id', cell: (r) => hfLink(r.id).replace('huggingface.co/', 'huggingface.co/spaces/') },
        { label: L('col.sdk'), field: 'sdk', cls: 'col-2', cell: (r) => (r.sdk ? `<span class="tag">${esc(r.sdk)}</span>` : '') },
        {
          html: `${icon('trending')}<span class="sr-only">${L('col.trending')}</span>`,
          num: true,
          field: 'trendingScore',
          cell: (r) => `${bar(r.trendingScore, max)}${compact(r.trendingScore) ?? '—'}`,
        },
        { html: `${icon('heart')}<span class="sr-only">${L('col.likes')}</span>`, num: true, cls: 'col-2', field: 'likes', cell: (r) => compact(r.likes) ?? '—' },
      ],
      defaultSort: { index: 3, dir: 'desc' },
      searchFields: ['id'],
      groupField: 'sdk',
      groupLabel: L('ui.allSdks'),
      placeholder: L('ui.searchApps'),
      transform: withRank,
      note: updated ? L('st.updated', { time: fmtStamp(updated) }) : '',
      card: {
        title: (r) => esc(r.id),
        value: (r) => `<span class="v-num">${compact(r.trendingScore) ?? '—'}</span> <span class="v-unit">${L('col.trending')}</span>`,
        meta: (r) =>
          (r.sdk ? `<span class="tag">${esc(r.sdk)}</span>` : '') +
          `<span class="tag">${icon('heart')}${compact(r.likes) ?? '0'}</span>`,
        link: (r) => `https://huggingface.co/spaces/${encodeURI(r.id)}`,
      },
    });
  } catch (e) {
    p.status(L('st.failed', { msg: e.message }), 'err');
    p.body('');
  }
}

/* ================================================================== */
/* Board 7: HF datasets trending                                                 */
/* ================================================================== */

async function loadDatasets() {
  const p = ensurePanel(shellMeta('datasets'));
  try {
    const [data, updated] = await Promise.all([
      boardData('datasets', () => cachedJson('hf-datasets', `${HF_MODELS.replace('/models', '/datasets')}?sort=trendingScore&direction=-1&limit=50`)),
      snapTime('datasets'),
    ]);
    if (!Array.isArray(data)) throw new Error(L('err.notArray'));
    const max = Math.max(...data.map((r) => Number(r.trendingScore) || 0), 0);
    p.status('', 'ok');
    mountBoard(p, {
      rows: data,
      cols: [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        { label: L('col.dataset'), field: 'id', cell: (r) => hfLink(r.id).replace('huggingface.co/', 'huggingface.co/datasets/') },
        {
          html: `${icon('trending')}<span class="sr-only">${L('col.trending')}</span>`,
          num: true,
          field: 'trendingScore',
          cell: (r) => `${bar(r.trendingScore, max)}${compact(r.trendingScore) ?? '—'}`,
        },
        { html: `${icon('heart')}<span class="sr-only">${L('col.likes')}</span>`, num: true, cls: 'col-2', field: 'likes', cell: (r) => compact(r.likes) ?? '—' },
        { html: `${icon('download')}<span class="sr-only">${L('col.downloads')}</span>`, num: true, cls: 'col-2', field: 'downloads', cell: (r) => compact(r.downloads) ?? '—' },
      ],
      defaultSort: { index: 2, dir: 'desc' },
      searchFields: ['id'],
      placeholder: L('ui.searchDatasets'),
      transform: withRank,
      note: updated ? L('st.updated', { time: fmtStamp(updated) }) : '',
      card: {
        title: (r) => esc(r.id),
        value: (r) => `<span class="v-num">${compact(r.trendingScore) ?? '—'}</span> <span class="v-unit">${L('col.trending')}</span>`,
        meta: (r) =>
          `<span class="tag">${icon('heart')}${compact(r.likes) ?? '0'}</span>` +
          `<span class="tag">${icon('download')}${compact(r.downloads) ?? '0'}</span>`,
        link: (r) => `https://huggingface.co/datasets/${encodeURI(r.id)}`,
      },
    });
  } catch (e) {
    p.status(L('st.failed', { msg: e.message }), 'err');
    p.body('');
  }
}

/* ================================================================== */
/* Board 8: HF daily papers (hot list)                                           */
/* ================================================================== */

/** A paper entry → the fields we need to display. upvotes is the "heat" signal; without it the entry isn't ranked. */
export function normalizePaper(entry) {
  const p = entry?.paper || {};
  const title = String(p.title || entry?.title || '').trim();
  if (!title) return null;
  const votes = Number(p.upvotes);
  return {
    id: p.id ?? null,
    title,
    votes: Number.isFinite(votes) ? votes : 0,
    date: String(p.publishedAt || entry?.publishedAt || '').slice(0, 10),
    summary: String(p.summary || entry?.summary || '').trim(),
  };
}

export function rankPapers(entries) {
  const seen = new Map();
  for (const e of entries) {
    const r = normalizePaper(e);
    if (!r) continue;
    if (!seen.has(r.title)) seen.set(r.title, r);
  }
  return [...seen.values()].sort((a, b) => b.votes - a.votes);
}

async function loadPapers() {
  const p = ensurePanel(shellMeta('papers'));
  try {
    const [data, updated] = await Promise.all([
      boardData('papers', () => cachedJson('hf-papers', 'https://huggingface.co/api/daily_papers?limit=50')),
      snapTime('papers'),
    ]);
    if (!Array.isArray(data)) throw new Error(L('err.notArray'));
    const rows = rankPapers(data);
    if (!rows.length) throw new Error(L('err.noPapers'));
    const max = Math.max(...rows.map((r) => r.votes), 0);
    p.status('', 'ok');
    mountBoard(p, {
      rows,
      cols: [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        {
          label: L('col.paper'),
          field: 'title',
          cell: (r) =>
            `<a href="https://huggingface.co/papers/${encodeURIComponent(r.id || '')}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a>`,
        },
        { label: L('col.date'), cls: 'col-2', field: 'date', cell: (r) => esc(r.date || '—') },
        {
          html: `${icon('heart')}<span class="sr-only">${L('col.votes')}</span>`,
          num: true,
          field: 'votes',
          cell: (r) => `${bar(r.votes, max)}${compact(r.votes) ?? '0'}`,
        },
      ],
      defaultSort: { index: 3, dir: 'desc' },
      limit: 30,
      searchFields: ['title'],
      placeholder: L('ui.searchPapers'),
      transform: withRank,
      note: updated ? L('st.updated', { time: fmtStamp(updated) }) : '',
      card: {
        title: (r) => esc(r.title),
        value: (r) => `<span class="v-num">${compact(r.votes) ?? '0'}</span> <span class="v-unit">${L('col.votes')}</span>`,
        meta: (r) => (r.date ? `<span class="tag">${esc(r.date)}</span>` : ''),
        link: (r) => `https://huggingface.co/papers/${encodeURIComponent(r.id || '')}`,
      },
    });
  } catch (e) {
    p.status(L('st.failed', { msg: e.message }), 'err');
    p.body('');
  }
}

/* ================================================================== */
/* Board 9: GitHub high-star AI projects (switchable by time range / language)                   */
/* ================================================================== */

// Only one query is left: the time-range switch was removed (2026-10-19). The object shape is kept so that
// "switch to monthly / all-star boards" only changes this one place.
const GH_QUERIES = {
  week: { labelKey: 'col.weekStars', q: 'topic:llm created:>@WEEK@' },
};

const isoDaysAgo = (days) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

/**
 * Keep only real AI repos and sort them.
 * Why not use the order GitHub returns: its `sort=stars` is meaningless for "added this week"
 * (it sorts by total stars, always the same big repos), while a hot board wants the **period's** gain.
 * So sort by the period's index, and show the period's gain separately from total stars.
 */
export function rankRepos(items, metricKey) {
  const rows = (items || [])
    .filter((r) => r && typeof r.full_name === 'string')
    .map((r) => ({
      full_name: r.full_name,
      html_url: r.html_url,
      description: String(r.description || '').trim(),
      stars: Number(r.stargazers_count) || 0,
      gained: Number(r[metricKey]) || 0, // Stars gained this period (GitHub only provides it in date-filtered searches)
      lang: r.language || null,
      created: String(r.created_at || '').slice(0, 10),
    }));
  // Sort by the period's gain if present, otherwise fall back to total stars
  const useGained = rows.some((r) => r.gained > 0);
  return rows.sort((a, b) => (useGained ? b.gained - a.gained : b.stars - a.stars));
}

async function loadRepos() {
  const range = 'week'; // This is the only view left: the time-range switch was removed (2026-10-19)
  const p = ensurePanel(shellMeta('repos'));
  try {
    const q = GH_QUERIES[range].q.replace('@WEEK@', isoDaysAgo(7)).replace('@MONTH@', isoDaysAgo(30));
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=30`;
    const [data, updated] = await Promise.all([
      boardData('repos', () => cachedJson(`gh-${range}`, url)),
      snapTime('repos'),
    ]);
    if (!Array.isArray(data?.items)) throw new Error(L('err.noItems'));
    const rows = rankRepos(data.items, 'stargazers_count');
    if (!rows.length) throw new Error(L('err.noRepos'));
    p.status('', 'ok');

    mountBoard(p, {
      rows,
      cols: [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        { label: L('col.repo'), field: 'full_name', cell: (r) => `<a href="${esc(r.html_url)}" target="_blank" rel="noopener noreferrer">${esc(r.full_name)}</a>` },
        { label: L('col.lang'), cls: 'col-2', field: 'lang', cell: (r) => (r.lang ? `<span class="tag">${esc(r.lang)}</span>` : '') },
        { html: `${icon('star')}<span class="sr-only">${L('col.stars')}</span>`, num: true, field: 'stars', cell: (r) => compact(r.stars) ?? '—' },
      ],
      defaultSort: { index: 3, dir: 'desc' },
      searchFields: ['full_name', 'description'],
      groupField: 'lang',
      groupLabel: L('ui.allLangs'),
      placeholder: L('ui.searchRepos'),
      transform: withRank,
      note: updated ? L('st.updated', { time: fmtStamp(updated) }) : '',
      card: {
        title: (r) => esc(r.full_name),
        value: (r) => `<span class="v-num">${compact(r.stars) ?? '—'}</span> <span class="v-unit">${L('col.stars')}</span>`,
        meta: (r) =>
          (r.lang ? `<span class="tag">${esc(r.lang)}</span>` : '') +
          `<span class="tag">${esc(r.created)}</span>`,
        link: (r) => r.html_url,
      },
    });
  } catch (e) {
    p.status(L('st.failed', { msg: e.message }) + L('st.ghLimit'), 'err');
    p.body('');
  }
}

/* ================================================================== */
/* Board 9.5: GitHub Trending daily board (build-time snapshot, AI keyword filter)         */
/* ================================================================== */

/**
 * Snapshot URL: resolved relative to **this module** (import.meta.url), not the page -- the Chinese page is at `/`,
 * the English page at `/en/`, so the same relative path resolves to different directories on the two sides; pinned to the script itself,
 * both pages get `assets/data/gh-trending.json`.
 *
 * Why a snapshot instead of direct browser fetch: github.com's page responses **have no CORS**
 * (measured 2026-09-30), so a direct browser fetch is always blocked; and a 650KB HTML page isn't something to
 * drag along on every visit. Snapshots are generated at **build time** by `scripts/fetch-gh-trending.mjs`
 * (GitHub Actions runs daily); if fetching fails nothing is committed and the old snapshot stays as-is --
 * the page keeps showing the old snapshot and its capture time, never padding with partial data.
 */
const GH_TRENDING_SNAP_URL = new URL('./data/gh-trending.json', import.meta.url).href;

/** Tiny HTML entity decoder (for things like &amp; in descriptions; five entries cover GitHub's output) */
function unescapeHtml(s) {
  return String(s)
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'");
}

/** "1,281" → 1281; "abc"/missing → null (empty values always sort last, never masquerading as 0 stars) */
const intOrNull = (s) => {
  const n = parseInt(String(s ?? '').replace(/,/g, ''), 10);
  return Number.isFinite(n) ? n : null;
};

/**
 * Parse github.com/trending's HTML → structured entries.
 * The page and the CI fetch script use **the same** implementation (the script imports the export here),
 * so a field mismatch is fixed in one place. The markup relied on all comes from the real page on 2026-09-30;
 * if GitHub redesigns, entries parsed here drop sharply, and the fetch script refuses to commit at "fewer than 5 entries" --
 * bad snapshots can't enter the repo; the gate is on the CI side, not left to human eyes.
 */
export function parseGhTrending(html) {
  const out = [];
  const articles = String(html || '').match(/<article class="Box-row">[\s\S]*?<\/article>/g) || [];
  for (const a of articles) {
    // Repo: the link in h2 (the first <a> in an article is the "sign in to star" button pointing to /login, not wanted)
    const repo = /<h2[^>]*>\s*<a[^>]*href="\/([^"]+)"/.exec(a)?.[1];
    if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) continue;
    out.push({
      repo,
      desc: unescapeHtml(/<p class="col-9[^"]*">([\s\S]*?)<\/p>/.exec(a)?.[1] ?? '').trim(),
      lang: /itemprop="programmingLanguage">([^<]+)</.exec(a)?.[1]?.trim() || '',
      stars: intOrNull(/\/stargazers"[^>]*>[\s\S]*?<\/svg>\s*([\d,]+)/.exec(a)?.[1]),
      forks: intOrNull(/\/forks"[^>]*>[\s\S]*?<\/svg>\s*([\d,]+)/.exec(a)?.[1]),
      starsToday: intOrNull(/([\d,]+)\s+stars today/.exec(a)?.[1]),
    });
  }
  return out;
}

/**
 * AI keywords -- whether a trending repo is AI-related. **Word-boundary** matching:
 * rag inside "storage", ai inside "detail", ml inside "html" should not match.
 * The tradeoff is **better to miss than to over-include**: vague words (smart / data / app) stay out of the list --
 * pulling unrelated repos into the "AI only" view hurts this board's credibility more than missing an edge repo.
 */
const AI_KEYWORDS = [
  'ai', 'agi', 'llm', 'llms', 'gpt', 'chatgpt', 'claude', 'gemini', 'deepseek',
  'qwen', 'mistral', 'llama', 'kimi', 'doubao', 'openai', 'anthropic', 'copilot',
  'genai', 'generative ai', 'agent', 'agents', 'agentic', 'mcp', 'autogen',
  'crewai', 'langchain', 'langgraph', 'llamaindex', 'rag', 'embedding', 'embeddings',
  'vector database', 'transformer', 'transformers', 'diffusion', 'stable diffusion',
  'comfyui', 'midjourney', 'sdxl', 'vllm', 'ollama', 'llama.cpp', 'gguf',
  'lora', 'fine-tuning', 'finetuning', 'fine-tune', 'whisper', 'tts', 'asr',
  'speech recognition', 'voice cloning', 'text-to-speech', 'text to speech',
  'speech to text', 'ocr', 'nlp', 'machine learning', 'deep learning',
  'neural network', 'neural networks', 'yolo', 'multimodal', 'text-to-image',
  'text to image', 'image generation', 'video generation', 'chatbot', 'chatbots',
  'inference', 'tokenizer', 'quantization', 'mlops', 'semantic search',
  'knowledge graph', 'large language model', 'foundation model', 'foundation models',
];
const AI_RE = new RegExp(`(?:^|[^a-z0-9])(?:${AI_KEYWORDS.join('|')})(?:[^a-z0-9]|$)`, 'i');

/**
 * Chinese AI keywords -- CJK has no word boundaries, so plain substring matching works (there's no "LLM"
 * nested inside another word" problem). Word choice is still better missing than over-including: words like 'smart'/'model' that would misfire on their own stay out.
 */
const AI_TEXT_ZH_RE =
  /大模型|人工智能|智能体|深度学习|机器学习|神经网络|文生图|图生视频|语音识别|自动驾驶|多模态|生成式|AIGC|文心|通义|混元|豆包|智谱|开源模型|大语言模型/i;

/** Whether a piece of text is AI-related (Chinese and English together: English word boundaries + Chinese substrings). Shared by GitHub Trending and the Chinese hot lists */
export function isAiText(text) {
  const s = String(text ?? '');
  return AI_TEXT_ZH_RE.test(s) || AI_RE.test(s);
}

/** Whether a trending entry is AI-related: repo name + description together */
export function isAiRepo(entry) {
  return isAiText(`${entry?.repo ?? ''} ${entry?.desc ?? ''}`);
}

/** Snapshot JSON → panel rows (number normalization, AI flag, empty repo names dropped) */
export function flattenGhTrending(snap) {
  const entries = Array.isArray(snap?.entries) ? snap.entries : [];
  const rows = [];
  for (const e of entries) {
    const repo = String(e?.repo || '').trim();
    if (!repo) continue;
    rows.push({
      repo,
      desc: String(e?.desc || '').trim(),
      lang: String(e?.lang || '').trim(),
      // The snapshot is generated by CI with parseGhTrending (numbers), yet intOrNull still runs here:
      // hand-fixed/old-snapshot strings like "12,682" get normalized too; bad values are always null, never masquerading as 0
      stars: intOrNull(e?.stars),
      forks: intOrNull(e?.forks),
      starsToday: intOrNull(e?.starsToday),
      ai: isAiRepo(e),
    });
  }
  return rows;
}

/**
 * Panel: GitHub Trending daily board -- **all repos, GitHub's original order** (changed 2026-10-28)
 *
 * This board used to show only repos matching AI keywords (titled "AI filtered"). The owner asked to change it to
 * "display all repos directly in GitHub's own trending order":
 *   - no more filtering -- the `ai` field is still computed by flattenGhTrending (other logic may reference it),
 *     but **does not take part in this board's display or ordering**;
 *   - **no re-sorting** -- `defaultSort: null`, so array order is snapshot order, which is GitHub's
 *     page ranking 1..N. Sorting by starsToday would replace "what GitHub thinks is trending"
 *     with "the heat we computed", and that isn't this board anymore.
 */
async function loadGhTrending() {
  const p = ensurePanel(shellMeta('ghTrending'));
  try {
    // The snapshot is small (tens of KB); a 10-minute session cache is plenty -- the data only updates daily anyway
    const snap = await cachedJson('gh-trending', GH_TRENDING_SNAP_URL);
    const fetchedAt = Date.parse(snap?.fetchedAt);
    const rows = flattenGhTrending(snap);
    if (!rows.length) throw new Error(L('err.noRepos'));
    p.status('', 'ok');
    mountBoard(p, {
      rows,
      cols: [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        {
          label: L('col.repo'),
          field: 'repo',
          cell: (r) => `<a href="https://github.com/${encodeURI(r.repo)}" target="_blank" rel="noopener noreferrer">${esc(r.repo)}</a>`,
        },
        { label: L('col.starsToday'), num: true, field: 'starsToday', cell: (r) => compact(r.starsToday) ?? '—' },
        { label: L('col.stars'), num: true, cls: 'col-2', field: 'stars', cell: (r) => compact(r.stars) ?? '—' },
        { label: L('col.lang'), cls: 'col-2', field: 'lang', cell: (r) => (r.lang ? `<span class="tag">${esc(r.lang)}</span>` : '—') },
        { label: L('col.desc'), field: 'desc', cell: (r) => esc(r.desc) || '—' },
      ],
      // ★ No sorting: array order = snapshot order = GitHub page's trending ranking 1..N
      defaultSort: null,
      searchFields: ['repo', 'desc', 'lang'],
      groupField: 'lang',
      groupLabel: L('ui.allLangs'),
      placeholder: L('ui.searchRepos'),
      transform: withRank,
      // Snapshot declaration: this was captured at build time, and when -- every board must be able to answer both
      note: L('st.updated', { time: fmtStamp(Number.isFinite(fetchedAt) ? fetchedAt : Date.now()) }),
      card: {
        title: (r) => esc(r.repo),
        value: (r) => `<span class="v-num">+${compact(r.starsToday) ?? '—'}</span> <span class="v-unit">${L('col.starsToday')}</span>`,
        meta: (r) =>
          (r.lang ? `<span class="tag">${esc(r.lang)}</span>` : '') +
          `<span class="tag">${icon('star')}${compact(r.stars) ?? '—'}</span>`,
        link: (r) => `https://github.com/${r.repo}`,
      },
    });
  } catch (e) {
    p.status(L('st.failed', { msg: e.message }), 'err');
    p.body('');
  }
}

/* ================================================================== */
/* Board 9.6: AI news hotspots (8-source build-time snapshot) and 13 Chinese hot lists (aggregate snapshot)    */
/* ================================================================== */

/**
 * The three snapshot URLs: resolved relative to **this module** (same reason as ghTrending -- Chinese and English pages
 * are in different directories, and pinning to the script makes both pages fetch the same file).
 * Generated at build time by the fetch scripts under scripts/ (engineering notes on the pipeline are in the repo's docs),
 * refreshed daily by `.github/workflows/refresh-snapshots.yml`; a failed fetch commits nothing,
 * and the old snapshot stays as-is (the page keeps showing it and its capture time).
 */
const AI_NEWS_SNAP_URL = new URL('./data/ai-news.json', import.meta.url).href;
const AI_PRESS_SNAP_URL = new URL('./data/ai-press.json', import.meta.url).href;
const CN_HOT_SNAP_URL = new URL('./data/cn-hot.json', import.meta.url).href;
// Douyin / Xiaohongshu: separate mirror snapshots (uapis aggregate, see fetch-video-boards.mjs).
// Same shape as cn-hot.json ({fetchedAt, sources:[{key,name,fetchedAt,items}]}),
// so the panels go through the same loadHotList, just with different URLs and cache keys.
const VIDEO_SNAP_URL = new URL('./data/video-boards.json', import.meta.url).href;

/** AI news snapshot → panel rows (bad entries dropped; missing score is null, empty values always sort last) */
export function flattenAiNews(snap) {
  const out = [];
  for (const s of snap?.sources || []) {
    for (const it of s?.items || []) {
      const title = String(it?.title || '').trim();
      const url = String(it?.url || '').trim();
      if (!title || !url) continue;
      out.push({
        title,
        url,
        source: String(s.name || s.key || ''),
        time: String(it.time || ''),
        score: Number.isFinite(Number(it.score)) ? Number(it.score) : null,
        author: String(it.author || ''),
      });
    }
  }
  return out;
}

/**
 * The shared skeleton for news panels: aiNews (aggregate/community sources) and aiPress (primary sources) have the same shape
 * (both {fetchedAt, sources:[{key,name,fetchedAt,items}]}), differing only in panel identity and
 * snapshot URL -- extracted into a factory to avoid two 100-line copies (the way copies rot is
 * changing one side and forgetting the other).
 */
async function mountNewsPanel({ id, iconName, snapUrl, cacheKey, showScore = true }) {
  const p = ensurePanel({ id, iconName, title: L(`p.${id}.title`) });
  try {
    const snap = await cachedJson(cacheKey, snapUrl);
    const rows = flattenAiNews(snap);
    if (!rows.length) throw new Error(L('err.noNews'));
    // Label the capture time of the "oldest source": when a source is down, readers can see how old the oldest block is --
    // more honest than labeling "newest" (the snapshot's value is for the reader to judge, not the writer)
    const times = (snap.sources || []).map((x) => Date.parse(x.fetchedAt)).filter(Number.isFinite);
    const oldest = times.length ? Math.min(...times) : Date.now();
    // Observation items (what a primary source can't provide, carried faithfully with the snapshot): aiPress uses it, aiNews doesn't
    const skipped = (snap.skipped || []).map((x) => x.name).filter(Boolean);
    const note =
      L('st.updated', { time: fmtStamp(oldest) }) +
      (skipped.length ? ` · ${L('st.pressSkipped', { names: skipped.join(' / ') })}` : '');
    p.status('', 'ok');
    mountBoard(p, {
      rows,
      cols: [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        {
          label: L('col.title'),
          field: 'title',
          cell: (r) => `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a>`,
        },
        { label: L('col.source'), cls: 'col-2', field: 'source', cell: (r) => `<span class="tag">${esc(r.source)}</span>` },
        { label: L('col.date'), cls: 'col-2', field: 'time', cell: (r) => (r.time ? fmtStamp(Date.parse(r.time)) : '—') },
        // Primary blogs have no unified heat metric (official RSS carries no view/like counts) -- aiPress doesn't show this column,
        // fabricating a metric would be making up data
        ...(showScore
          ? [{ label: L('col.hot'), num: true, cls: 'col-2', field: 'score', cell: (r) => compact(r.score) ?? '—' }]
          : []),
      ],
      defaultSort: { index: 3, dir: 'desc' },
      searchFields: ['title', 'source'],
      groupField: 'source',
      groupLabel: L('ui.allSources'),
      placeholder: L('ui.searchNews'),
      transform: withRank,
      note,
      card: {
        title: (r) => esc(r.title),
        value: (r) =>
          showScore
            ? `<span class="v-num">${compact(r.score) ?? '—'}</span> <span class="v-unit">${L('col.hot')}</span>`
            : `<span class="v-num">${r.time ? fmtStamp(Date.parse(r.time)) : '—'}</span>`,
        meta: (r) =>
          `<span class="tag">${esc(r.source)}</span>` +
          (r.time ? `<span class="tag">${fmtStamp(Date.parse(r.time))}</span>` : ''),
        link: (r) => r.url,
      },
    });
  } catch (e) {
    p.status(L('st.failed', { msg: e.message }), 'err');
    p.body('');
  }
}

/** Panel: AI news hotspots (8 aggregate/community sources, with heat metrics) */
function loadAiNews() {
  return mountNewsPanel({ id: 'aiNews', iconName: 'file', snapUrl: AI_NEWS_SNAP_URL, cacheKey: 'ai-news' });
}

/** Panel: AI official news (8 primary sources, no heat metric but an observation-item declaration) */
function loadAiPress() {
  return mountNewsPanel({ id: 'aiPress', iconName: 'file', snapUrl: AI_PRESS_SNAP_URL, cacheKey: 'ai-press', showScore: false });
}

/**
 * Chinese hot-list snapshot → panel rows (the AI flag is computed client-side; "all / AI only" is toggled by the reader).
 * `allowedKeys`: keep only blocks for these source_keys -- the 13 single-board panels share the same
 * full snapshot and each takes its own block; we don't fetch a separate copy per panel (engineering notes on the fetch pipeline
 * are in the repo's scripts/ and docs/trend-sources.md §9).
 */
export function flattenHotList(snap, allowedKeys = null) {
  const allow = Array.isArray(allowedKeys) ? new Set(allowedKeys) : null;
  const out = [];
  for (const s of snap?.sources || []) {
    if (allow && !allow.has(s.key)) continue;
    for (const it of s?.items || []) {
      const title = String(it?.title || '').trim();
      if (!title) continue;
      out.push({
        title,
        url: String(it?.url || ''),
        source: String(s.name || ''),
        // The source's heat text ('5.52M' / '59 replies'): keep the original text, don't parse it into a number
        extra: String(it?.extra || '').trim(),
        ai: isAiText(title),
      });
    }
  }
  return out;
}

/**
 * The 13 Chinese hot-list panel members (the shape the user settled after rework: **one independent panel/route per board**).
 * Order = the jump order in the home index strip: tech/developer communities first, then site-wide hot searches, then promo boards.
 * The truth is only here: BOARD_IDS / pages / home index strip / BOARD_LOADERS all derive from it;
 * missing one blows up in site.test.js's alignment assertions.
 */
export const HOT_LIST_KEYS = [
  'zhihu', 'csdn', 'juejin', 'itzhijia', 'huxiu', 'aifaner', 'zhongguancun', 'bilibili',
  'weibo', 'toutiao', 'hupu', 'douban', 'zhidemai',
];

/** Each board's panel icon (src/site/nav.js's BOARD_ICONS uses the same mapping) */
export const HOT_LIST_ICONS = {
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
};

/**
 * A single hot-list panel: take this one source_key's block from the same full snapshot.
 * The 13 panels share the same shape (columns / search / AI toggle / snapshot declaration) and this one loader --
 * same reason as mountNewsPanel: shape-identical panels get one implementation, preventing copy drift.
 *
 * The snapshot declaration uses **the source's own capture time inside that board's block** (closer to
 * "when this list is from" than the whole snapshot's capture time). Entry links point to the original platform, presented as-is.
 *
 * `snapUrl` / `cacheKey`: by default read momoyu's 13-source aggregate snapshot; the Douyin / Xiaohongshu
 * panels pass separate mirror snapshots (video-boards.json, see fetch-video-boards.mjs)
 * -- the panel shape is identical, only the data file differs, so they join the same loader instead of another copy.
 */
async function loadHotList(key, snapUrl = CN_HOT_SNAP_URL, cacheKey = `cn-hot-${key}`) {
  // ★ Split per panel on 2026-10-19: each board has its own `data/<key>.json` (shape = the source block itself
  //   {key, name, fetchedAt, items}), no longer pulling the whole aggregate snapshot to view one board.
  //   Fallback chain: split file → old aggregate file (when the split file doesn't exist on an old deployment, take the same-key
  //   block from sources) -- both paths go through `cachedJson(cacheKey)`; the cache key doesn't change, so the cache naturally reuses.
  const perBoardUrl = new URL(`./data/${key}.json`, import.meta.url).href;
  // Always shows all entries (the "AI only" toggle was removed)
  const view = 'all';
  // The icon prefers `BOARD_ICONS` from `boards.js` (the same one used at scaffolding time),
  // falling back only when missing to `HOT_LIST_ICONS` (the legacy table for the 13 Chinese hot lists) and `'monitor'`.
  const p = ensurePanel({
    id: key,
    iconName: BOARD_ICONS[key] || HOT_LIST_ICONS[key] || 'monitor',
    title: L(`p.${key}.title`),
  });
  try {
    let block = null;
    try {
      // Keep the cache key separate from the aggregate (`pb-` prefix): avoids an aggregate object cached earlier being hit as a split file
      block = await cachedJson(`pb-${key}`, perBoardUrl);
      if (!block || !Array.isArray(block.items)) block = null;
    } catch { block = null; }
    if (!block) {
      // Fallback: find the same-key block in the aggregate snapshot (split file missing / old deployment)
      const snap = await cachedJson(cacheKey, snapUrl);
      block = (snap?.sources || []).find((x) => x.key === key) || null;
    }
    const all = flattenHotList({ sources: block ? [block] : [] });
    if (!all.length) throw new Error(L('err.noNews'));
    const rows = view === 'ai' ? all.filter((r) => r.ai) : all;
    if (!rows.length) throw new Error(L('err.noNews'));
    const blockTime = Date.parse(block?.fetchedAt || '');
    p.status('', 'ok');
    mountBoard(p, {
      rows,
      cols: [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        {
          label: L('col.title'),
          field: 'title',
          cell: (r) => (r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a>` : esc(r.title)),
        },
        { label: L('col.hot'), field: 'extra', cell: (r) => (r.extra ? `<span class="tag">${esc(r.extra)}</span>` : '—') },
      ],
      defaultSort: null,
      searchFields: ['title'],
      placeholder: L('ui.searchNews'),
      transform: withRank,
      note: L('st.updated', { time: fmtStamp(Number.isFinite(blockTime) ? blockTime : Date.now()) }),
      card: {
        title: (r) => esc(r.title),
        value: (r) => `<span class="v-num">${esc(r.extra) || '—'}</span>`,
        meta: () => '',
        link: (r) => r.url || null,
      },
    });
  } catch (e) {
    p.status(L('st.failed', { msg: e.message }), 'err');
    p.body('');
  }
}

/* ================================================================== */
/* Board 9.7: three boards added 2026-10-16                                    */
/*  · hnTop         -- Hacker News front page live (build-time snapshot)                */
/*  · wikiAttention -- public attention for Wikipedia AI articles (build-time snapshot)         */
/*  · googleTrends  -- Google daily search trends, by region (build-time snapshot)          */
/*                                                                     */
/* All three use **build-time snapshots**, but for different reasons (not "too lazy to fetch directly"):             */
/*  · hnTop: hn.algolia.com's CORS is **open**, measured; the browser can fetch directly. It still     */
/*    uses a snapshot to keep the same scope as the site's other community heat boards (one fetch is friendliest to Algolia,     */
/*    and the labeling stays consistent). To switch to direct fetch, just delete the snapshot and fetch the same URL here.         */
/*  · wikiAttention: wikimedia requires a **User-Agent** with contact info,       */
/*    and `User-Agent` is a forbidden header in browsers (can't be set in fetch) --      */
/*    without a UA, measured 403. So direct browser fetch is **dead**; it can only be captured at build time.        */
/*  · googleTrends: the `trends.google.com/trending/rss` response has **no         */
/*    `access-control-*` headers** (plus `cross-origin-resource-policy: same-site`), */
/*    so a direct browser fetch is always blocked.                                                */
/* ================================================================== */

const HN_TOP_SNAP_URL = new URL('./data/hn-top.json', import.meta.url).href;
const WIKI_SNAP_URL = new URL('./data/wiki-attention.json', import.meta.url).href;
const GOOGLE_TRENDS_SNAP_URL = new URL('./data/google-trends.json', import.meta.url).href;

/**
 * HN snapshot → panel rows.
 *
 * ★ Self posts (Ask/Show HN) have no external link, so `external` is empty -- those rows point to the HN discussion page.
 * The page gives them a distinguishing tag ("discussion") so readers know the click goes to comments, not the original.
 */
export function flattenHnTop(snap) {
  return (snap?.items || [])
    .map((it) => {
      const title = String(it?.title || '').trim();
      if (!title) return null;
      const external = String(it?.external || '').trim();
      const hnUrl = String(it?.hnUrl || '').trim();
      const url = external || hnUrl;
      if (!url) return null;
      const points = it?.points === null || it?.points === undefined ? null : Number(it.points);
      const comments = it?.comments === null || it?.comments === undefined ? null : Number(it.comments);
      return {
        title,
        url,
        external,
        hnUrl,
        points: Number.isFinite(points) ? points : null,
        comments: Number.isFinite(comments) ? comments : null,
        author: String(it?.author || ''),
        time: String(it?.time || ''),
        rank: Number(it?.rank) || 0,
      };
    })
    .filter(Boolean)
    // Sort by HN's front-page rank (the snapshot already has rank; doesn't rely on array order)
    .sort((a, b) => a.rank - b.rank);
}

/** Panel: Hacker News front page live (build-time snapshot, 30 entries at a time) */
async function loadHnTop() {
  const p = ensurePanel(shellMeta('hnTop'));
  try {
    const snap = await cachedJson('hn-top', HN_TOP_SNAP_URL);
    const fetchedAt = Date.parse(snap?.fetchedAt);
    const rows = flattenHnTop(snap);
    if (!rows.length) throw new Error(L('err.noNews'));
    p.status('', 'ok');
    mountBoard(p, {
      rows,
      cols: [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        {
          label: L('col.title'),
          field: 'title',
          cell: (r) => `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a>`,
        },
        { label: L('col.hot'), num: true, field: 'points', cell: (r) => compact(r.points) ?? '—' },
        { label: L('col.comments'), num: true, cls: 'col-2', field: 'comments', cell: (r) => compact(r.comments) ?? '—' },
        {
          label: L('col.source'),
          cls: 'col-2',
          field: 'external',
          // Self posts have no external link -- so this column isn't empty; it says "discussion" plainly
          cell: (r) => `<span class="tag">${esc(r.external ? L('ui.hnExternal') : L('ui.hnDiscuss'))}</span>`,
        },
      ],
      defaultSort: null, // Default is HN's front-page rank, no re-sorting (that's what "front page live" means)
      searchFields: ['title', 'author'],
      placeholder: L('ui.searchNews'),
      transform: withRank,
      note: L('st.updated', { time: fmtStamp(Number.isFinite(fetchedAt) ? fetchedAt : Date.now()) }),
      card: {
        title: (r) => esc(r.title),
        value: (r) => `<span class="v-num">${compact(r.points) ?? '—'}</span> <span class="v-unit">${L('col.hot')}</span>`,
        meta: (r) =>
          `<span class="tag">${icon('file')}${compact(r.comments) ?? '0'}</span>` +
          (r.author ? `<span class="tag">${esc(r.author)}</span>` : ''),
        link: (r) => r.url,
      },
    });
  } catch (e) {
    p.status(L('st.failed', { msg: e.message }), 'err');
    p.body('');
  }
}

/**
 * Wiki snapshot → panel rows. The snapshot is split into blocks by language (`sources`), one block per language.
 * The `views` / `trend` in entries are computed by the fetcher (see `scripts/fetch-wiki-attention.mjs`).
 */
export function flattenWikiAttention(snap) {
  const out = [];
  for (const s of snap?.sources || []) {
    for (const it of s?.items || []) {
      const title = String(it?.title || '').trim();
      if (!title) continue;
      const views = Number(it?.views);
      const trend = it?.trend === null || it?.trend === undefined ? null : Number(it.trend);
      out.push({
        project: String(s.key || ''),
        projectName: String(s.name || ''),
        article: title,
        // Display title: underscores to spaces, drop the disambiguation suffix ('Claude_(language model)' → 'Claude')
        label: String(title).replaceAll('_', ' ').replace(/\s*\([^)]*\)\s*$/, '').trim(),
        url: String(it?.url || ''),
        views: Number.isFinite(views) ? views : null,
        trend: Number.isFinite(trend) ? trend : null,
        date: String(s.fetchedAt || ''),
      });
    }
  }
  // Descending by views (when ordering across languages, English boards are an order of magnitude larger than small languages -- that's real,
  // and readers can narrow using the "language" grouping)
  return out.sort((a, b) => (b.views ?? -1) - (a.views ?? -1));
}

/** Panel: Wikipedia AI article attention (grouped by language) */
async function loadWikiAttention() {
  const p = ensurePanel(shellMeta('wikiAttention'));
  try {
    const snap = await cachedJson('wiki-attention', WIKI_SNAP_URL);
    const rows = flattenWikiAttention(snap);
    if (!rows.length) throw new Error(L('err.noRows'));
    const skipped = (snap?.skipped || []).map((x) => x.project).filter(Boolean);
    p.status('', 'ok');
    mountBoard(p, {
      rows,
      cols: [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        {
          label: L('col.title'),
          field: 'label',
          cell: (r) => (r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.label)}</a>` : esc(r.label)),
        },
        { label: L('col.lang'), cls: 'col-2', field: 'projectName', cell: (r) => `<span class="tag">${esc(r.projectName)}</span>` },
        { label: L('col.views'), num: true, field: 'views', cell: (r) => compact(r.views) ?? '—' },
        {
          label: L('col.wikiTrend'),
          num: true,
          cls: 'col-2',
          field: 'trend',
          // Without a trend value, show '—' (don't pass 1.0 off as "flat": that would be making it up)
          cell: (r) => (r.trend === null ? '—' : `${r.trend >= 1 ? '↑' : '↓'}${num(Math.abs(r.trend - 1) * 100, 0)}%`),
        },
      ],
      defaultSort: { index: 3, dir: 'desc' },
      searchFields: ['label', 'article', 'projectName'],
      groupField: 'projectName',
      groupLabel: L('ui.allLangs'),
      placeholder: L('ui.searchNews'),
      transform: withRank,
      note:
        L('st.updated', {
          time: fmtStamp(Number.isFinite(Date.parse(snap?.fetchedAt)) ? Date.parse(snap.fetchedAt) : Date.now()),
        }) +
        (skipped.length ? ` · ${L('st.pressSkipped', { names: skipped.join(' / ') })}` : ''),
      card: {
        title: (r) => esc(r.label),
        value: (r) => `<span class="v-num">${compact(r.views) ?? '—'}</span> <span class="v-unit">${L('col.views')}</span>`,
        meta: (r) => `<span class="tag">${esc(r.projectName)}</span>${r.trend === null ? '' : `<span class="tag">${r.trend >= 1 ? '↑' : '↓'}${num(Math.abs(r.trend - 1) * 100, 0)}%</span>`}`,
        link: (r) => r.url,
      },
    });
  } catch (e) {
    p.status(L('st.failed', { msg: e.message }), 'err');
    p.body('');
  }
}

/**
 * Google Trends snapshot → panel rows (**only the currently selected region**).
 *
 * Same pattern as the 13 Chinese hot-list panels: one snapshot, each taking its own block,
 * no separate fetch per region. The difference is that "which region" is a **sub-view switch chip**
 * (the 13 hot lists are independent panels because each is its own "board"; this is ten region views of the same board,
 * and readers usually only care about their own).
 */
export function flattenGoogleTrends(snap, region) {
  const block = (snap?.sources || []).find((s) => s.key === region);
  if (!block) return [];
  return (block.items || [])
    .map((it, i) => {
      const title = String(it?.title || '').trim();
      if (!title) return null;
      return {
        title,
        url: String(it?.url || ''),
        // Upstream only gives coarse text like '2000+' / '100K+' -- keep the original text, don't parse it into a number
        traffic: String(it?.extra || ''),
        newsTitle: String(it?.newsTitle || ''),
        newsUrl: String(it?.newsUrl || ''),
        newsSource: String(it?.newsSource || ''),
        region,
        rank: i + 1,
      };
    })
    .filter(Boolean);
}

/** Panel: Google daily search trends (region switch) */
async function loadGoogleTrends() {
  // Only the US region is taken (the region switch was removed; mainland China has no such region, geo=CN measured 400)
  const region = 'US';
  const p = ensurePanel(shellMeta('googleTrends'));
  try {
    const snap = await cachedJson('google-trends', GOOGLE_TRENDS_SNAP_URL);
    const rows = flattenGoogleTrends(snap, region);
    if (!rows.length) throw new Error(L('err.noRows'));
    const fetchedAt = Date.parse(snap?.fetchedAt);
    const skipped = (snap?.skipped || []).map((x) => x.region).filter(Boolean);
    // Region switch chips: order follows the snapshot's sources order (the fetch script's REGIONS order)
    const views = Object.fromEntries((snap?.sources || []).map((s) => [s.key, s.name]));
    p.status('', 'ok');
    mountBoard(p, {
      rows,
      cols: [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        {
          label: L('col.keyword'),
          field: 'title',
          // No per-entry source address -- the destination is "search this term on Google", which is what the reader wants to do anyway
          cell: (r) => (r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a>` : esc(r.title)),
        },
        { label: L('col.hot'), field: 'traffic', cell: (r) => (r.traffic ? `<span class="tag">${esc(r.traffic)}</span>` : '—') },
        {
          label: L('col.news'),
          cls: 'col-2',
          field: 'newsTitle',
          cell: (r) => (r.newsUrl ? `<a href="${esc(r.newsUrl)}" target="_blank" rel="noopener noreferrer">${esc(r.newsTitle || r.newsSource)}</a>` : '—'),
        },
      ],
      defaultSort: null, // Default is Google's rank (heat is coarse-grained anyway, so sorting is meaningless)
      searchFields: ['title', 'newsTitle', 'newsSource'],
      placeholder: L('ui.searchNews'),
      transform: withRank,
      note:
        L('st.updated', { time: fmtStamp(Number.isFinite(fetchedAt) ? fetchedAt : Date.now()) }) +
        (skipped.length ? ` · ${L('st.pressSkipped', { names: skipped.join(' / ') })}` : ''),
      card: {
        title: (r) => esc(r.title),
        value: (r) => `<span class="v-num">${esc(r.traffic) || '—'}</span>`,
        meta: (r) => (r.newsSource ? `<span class="tag">${esc(r.newsSource)}</span>` : ''),
        link: (r) => r.url,
      },
    });
  } catch (e) {
    p.status(L('st.failed', { msg: e.message }), 'err');
    p.body('');
  }
}

/* ================================================================== */
/* Board 10: latest released models (models.dev, large → click to load)             */
/* ================================================================== */

const MODELS_DEV_URL = 'https://models.dev/api.json';

/**
 * Flatten models.dev's `provider → models` nested structure into a model array.
 *
 * Why this source deserves special handling: it is the **only** source with `release_date`,
 * so it can power a "latest releases" board found nowhere else. The cost is 4.8MB,
 * so it loads on click rather than on page entry.
 */
export function flattenModelsDev(json) {
  const out = [];
  for (const [pid, prov] of Object.entries(json || {})) {
    for (const [mid, m] of Object.entries(prov?.models || {})) {
      if (!m || !m.id) continue;
      out.push({
        id: m.id,
        name: String(m.name || m.id),
        provider: String(prov.name || pid),
        release: String(m.release_date || ''),
        context: Number(m.limit?.context) || null,
        costIn: Number(m.cost?.input ?? NaN),
        costOut: Number(m.cost?.output ?? NaN),
        reasoning: Boolean(m.reasoning),
        openWeights: Boolean(m.open_weights),
      });
    }
  }
  // Descending by release date; undated models go last (not treated as 1970 and put at the top)
  return out.sort((a, b) => {
    if (!a.release && !b.release) return a.name.localeCompare(b.name);
    if (!a.release) return 1;
    if (!b.release) return -1;
    return b.release.localeCompare(a.release);
  });
}

/** Price formatting: $/million tokens; two significant digits are enough, no pile of decimals */
export function fmtCost(v) {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return L('ui.free');
  return `$${v < 1 ? v.toFixed(2) : v.toFixed(1)}`;
}

async function loadNewModels() {
  const p = ensurePanel(shellMeta('newmodels'));
  // ★ Fetch on page entry (4.8MB) -- same reasoning as SWE-bench: this page has only this one board,
  // one more click is just one more step.
  p.status(L('st.loadingBig', { size: '4.8MB' }), 'loading');
  p.body(skeleton(6));
  {
    try {
      const [json, updated] = await Promise.all([
      boardData('newmodels', () => cachedJson('models-dev', MODELS_DEV_URL)),
      snapTime('newmodels'),
    ]);
      const allRows = flattenModelsDev(json);
      if (!allRows.length) throw new Error(L('err.noModels'));
      // Only show models with a release date (that's the point of the "latest releases" board)
      const rows = allRows.filter((r) => r.release);
        p.status('', 'ok');
      mountBoard(p, {
        rows,
        cols: [
          { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
          { label: L('col.model'), field: 'name', cell: (r) => esc(r.name) },
          { label: L('col.provider'), cls: 'col-2', field: 'provider', cell: (r) => `<span class="tag">${esc(r.provider)}</span>` },
          { label: L('col.release'), field: 'release', cell: (r) => esc(r.release) },
          { label: L('col.context'), num: true, cls: 'col-2', field: 'context', cell: (r) => compact(r.context) ?? '—' },
          // Price sorting must put "no price" last: applyBoardState already does (empty values always last)
          { label: L('col.priceIn'), num: true, cls: 'col-2', field: 'costIn', cell: (r) => fmtCost(r.costIn) },
          { label: L('col.priceOut'), num: true, cls: 'col-2', field: 'costOut', cell: (r) => fmtCost(r.costOut) },
        ],
        defaultSort: { index: 3, dir: 'desc' },
        limit: 40,
        searchFields: ['name', 'provider'],
        groupField: 'provider',
        groupLabel: L('ui.allProviders'),
        placeholder: L('ui.searchModelsProviders'),
        transform: withRank,
        note: updated ? L('st.updated', { time: fmtStamp(updated) }) : '',
        card: {
          title: (r) => esc(r.name),
          value: (r) => `<span class="v-num">${esc(r.release)}</span> <span class="v-unit">${L('col.release')}</span>`,
          meta: (r) =>
            `<span class="tag">${esc(r.provider)}</span>` +
            `<span class="tag">${compact(r.context) ?? '—'} ${L('col.context')}</span>` +
            `<span class="tag">${L('col.priceIn')} ${fmtCost(r.costIn)}</span>`,
        },
      });
    } catch (e) {
      p.status(L('st.failed', { msg: e.message }) + L('st.retryRefresh'), 'err');
      p.body('');
    }
  }
}

/* ================================================================== */
/* Board 11: SWE-bench (real code-fixing ability)                                */
/* ================================================================== */

/**
 * The data is `data/leaderboards.json` in the `swe-bench.github.io` repo (via raw.githubusercontent,
 * CORS `*`). The file is **4MB**, and it stuffs each submission's **per-task details** into the same file
 * (long arrays like `resolved_instances` / `costs_to_complete`) -- we only use the summary fields.
 * So it's handled like models.dev: **click to load**, taking only the fields we need.
 *
 * ★ Unit trap (confirmed by measurement): `resolved` is **already a percentage on 0–100** (the Verified sub-board maxes at 79.2,
 * which would be impossible if interpreted as a 0–1 ratio). So on display **use it directly, don't ×100 again**.
 * Tests watch this trap: see "SWE-bench's resolved is not multiplied by 100" in trend.test.js.
 */

const SWE_BENCH_URL =
  'https://raw.githubusercontent.com/swe-bench/swe-bench.github.io/master/data/leaderboards.json';

/** Which sub-board to use (there are only 5 in the 4MB; take the one whose name is clearest) */
export const DEFAULT_SWE_BOARD = 'Verified';

/**
 * Take the top batch from one sub-board.
 *
 * Dedupe rule: the same model may have **multiple submissions** (different dates/agents), and the leaderboard site's raw list is ordered by
 * submission time, so the same model can occupy several rows. Here we take each **model name**'s **highest score**,
 * because readers want "how much this model can do", not "who submitted again when".
 */
/** Which sub-boards actually exist in the data (for UI switch items, in data order) */
export function sweBoardNames(boards) {
  return (boards || []).map((b) => String(b?.name || '')).filter(Boolean);
}

export function rankSweBench(boards, boardName = DEFAULT_SWE_BOARD) {
  const board = (boards || []).find((b) => b?.name === boardName) || (boards || [])[0];
  if (!board || !Array.isArray(board.results)) return [];
  const best = new Map();
  for (const r of board.results) {
    // ★ Must guard against null/undefined/empty string before Number():
    // `Number(null)` is 0 and `Number.isFinite(0)` is true -- using Number directly
    // would let "no score" entries sneak into the board as **0 points** (measured: the official data really has resolved:null entries).
    const raw = r?.resolved;
    if (raw === null || raw === undefined || raw === '') continue;
    const score = Number(raw);
    if (!Number.isFinite(score)) continue; // Non-numbers are likewise dropped and don't take part in ranking
    const model = String(r.model_display || r.agent || '').trim();
    if (!model) continue;
    const row = {
      model,
      // resolved is already a percentage (0–100), **no conversion**
      score,
      date: String(r.date || '').slice(0, 10),
      // The same trap: Number(null) === 0, so guard null/empty string first
      cost: r.cost === null || r.cost === undefined || r.cost === '' ? null : Number(r.cost),
      org: String(r.model_org || r.agent_org || '').trim(),
    };
    const prev = best.get(model);
    if (!prev || row.score > prev.score) best.set(model, row);
  }
  return [...best.values()].sort((a, b) => b.score - a.score);
}

async function loadSweBench(boardName = DEFAULT_SWE_BOARD) {
  // Sub-board switching was removed: always shows DEFAULT_SWE_BOARD
  const p = ensurePanel(shellMeta('swebench'));

  // ★ Fetch on page entry (4MB). It used to be "click to load", but that button was **a redundant ritual** --
  // this page has only this one board; a reader who clicked in is here to see it, and one more click is just one more step.
  // The cost is a 4MB wait for the first screen (~1–2 seconds), so the status line says what is being fetched and how big it is.

  // Loaded: offer sub-board switching (5 sub-boards) and render
  const render = (boards, current, updated) => {
    const rows = rankSweBench(boards, current);
    p.status('', 'ok');
    mountBoard(p, {
      rows,
      cols: [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        { label: L('col.model'), field: 'model', cell: (r) => esc(r.model) },
        { label: L('col.org'), cls: 'col-2', field: 'org', cell: (r) => (r.org ? `<span class="tag">${esc(r.org)}</span>` : '') },
        // resolved is already a 0–100 percentage, **not multiplied by 100**
        { label: L('col.score'), num: true, field: 'score', cell: (r) => `${bar(r.score, rows[0].score)}${num(r.score, 1)}%` },
        { label: L('col.cost'), num: true, cls: 'col-2', field: 'cost', cell: (r) => (Number.isFinite(r.cost) ? `$${num(r.cost, 0)}` : '—') },
        { label: L('col.submitted'), cls: 'col-2', field: 'date', cell: (r) => esc(r.date || '—') },
      ],
      defaultSort: { index: 3, dir: 'desc' },
      limit: 40,
      searchFields: ['model', 'org'],
      groupField: 'org',
      groupLabel: L('ui.allOrgs'),
      placeholder: L('ui.searchModelsOrgs'),
      transform: withRank,
      note: updated ? L('st.updated', { time: fmtStamp(updated) }) : '',
      card: {
        title: (r) => esc(r.model),
        value: (r) => `<span class="v-num">${num(r.score, 1)}%</span> <span class="v-unit">${L('col.score')}</span>`,
        meta: (r) =>
          (r.org ? `<span class="tag">${esc(r.org)}</span>` : '') +
          (r.date ? `<span class="tag">${esc(r.date)}</span>` : '') +
          (Number.isFinite(r.cost) ? `<span class="tag">$${num(r.cost, 0)}</span>` : ''),
      },
    });
  };

  const run = async (which) => {
    p.status(L('st.loadingBig', { size: '4MB' }), 'loading');
    p.body(skeleton(6));
    try {
      const [json, updated] = await Promise.all([
        boardData('swebench', () => cachedJson('swe-bench', SWE_BENCH_URL)),
        snapTime('swebench'),
      ]);
      const boards = json?.leaderboards;
      if (!Array.isArray(boards)) throw new Error(L('err.noBoards'));
      if (!rankSweBench(boards, which).length) throw new Error(L('err.noBoardRows', { name: which }));
      render(boards, which, updated);
    } catch (e) {
      // There's no "retry button" anymore: the retry path is "refresh data" at the page bottom (clears cache then redraws)
      p.status(L('st.failed', { msg: e.message }) + L('st.retryRefresh'), 'err');
      p.body('');
    }
  };

  run(boardName);
}

/* ================================================================== */
/* Panel: OpenRouter model usage board                                          */
/* ================================================================== */

const OPENROUTER_RANKINGS_URL = 'https://openrouter.ai/api/frontend/v1/rankings/models';
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';

/**
 * OpenRouter's usage board -- **data shape and scope** (measured 2026-09-30, see docs/trend-sources.md)
 *
 * The API gives **raw usage by day**: `{data: [{date, model_permaslug, variant,
 * total_prompt_tokens, total_completion_tokens, count, ...}]}`,
 * a 7-day window, ~600 rows. Field meanings (not guessed; all confirmed by measurement):
 *
 *   - `model_permaslug` is the **model identity**; `standard` / `batch` / `free` of the same model
 *     are **three rows**, and ranking them as three models is wrong (entries like "(batch)" would show up on the board).
 *     So below we merge by model_permaslug -- after merging, there's naturally no "(batch)"-suffixed name problem either.
 *   - `rankingMetricValue` happens to equal `total_prompt_tokens + total_completion_tokens`
 *     (602/602 rows equal, measured). The scope is **daily token usage**, not "request count",
 *     and not OpenRouter's leaderboard-page "share" percentage.
 *   - The API **carries no model display name**; names are fetched separately (see openrouterNames).
 *
 * Take the snapshot of the latest day: `date` is day-granularity; multiple appearances on the same day are "multiple samples within a day",
 * and today each model has exactly one row per day, so "take the max per day" is safe.
 */
export function openrouterBoard(rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) throw new Error(L('err.noBoard'));

  const latest = list.reduce((m, r) => (String(r.date) > m ? String(r.date) : m), '');
  const byModel = new Map();
  for (const r of list) {
    if (String(r.date) !== latest) continue; // Only the latest day
    const key = String(r.model_permaslug || r.variant_permaslug || '').trim();
    if (!key) continue; // Measured: 1 row has an empty slug (not a model, it's the "unattributed" total)
    const tokens = Number(r.rankingMetricValue ?? 0) || 0;
    const reqs = Number(r.count ?? 0) || 0;
    const cur = byModel.get(key) || { key, tokens: 0, requests: 0 };
    // Multiple variants of the same model (standard/batch/free) are summed here -- that's merging exactly those three rows
    cur.tokens += tokens;
    cur.requests += reqs;
    byModel.set(key, cur);
  }

  const out = [...byModel.values()];
  if (!out.length) throw new Error(L('err.noBoard'));
  const sum = out.reduce((a, r) => a + r.tokens, 0) || 1;
  for (const r of out) r.share = (r.tokens / sum) * 100;
  // Descending: the first screen of the board should be the highest ones
  out.sort((a, b) => b.tokens - a.tokens || a.key.localeCompare(b.key));
  return { rows: out, date: latest, total: sum };
}

/**
 * Names for usage rows -- joined with `/api/v1/models`.
 *
 * Why not just show the slug: it's common for the board to show things like `typesafe/jev-1.13-20260917`,
 * while the catalog gives `Typesafe: Jev 1.13`.
 *
 * Three match levels (measured coverage in docs/trend-sources.md):
 *   1. exact `id` match;
 *   2. exact `canonical_slug` match;
 *   3. strip the usage row's date suffix (`-20260910`) and compare with the canonical_slug stripped likewise.
 *
 * **null means it really isn't there**; the caller falls back to the slug -- don't invent a name.
 * The catalog has only 464 models (OpenRouter's chat model directory), while usage includes audio/video/
 * embedding models **not in that directory**, so a small fraction will inevitably not resolve.
 */
export function openrouterNames(models) {
  const byId = new Map();
  const byCanon = new Map();
  for (const m of Array.isArray(models) ? models : []) {
    if (!m?.id) continue;
    byId.set(String(m.id), m);
    if (m.canonical_slug) byCanon.set(String(m.canonical_slug), m);
  }
  const stripDate = (s) => String(s).replace(/-\d{8}$/, '');
  const cache = new Map();
  return (slug) => {
    if (cache.has(slug)) return cache.get(slug);
    const name =
      byId.get(slug)?.name ??
      byCanon.get(slug)?.name ??
      // Strip the date suffix and match once more; prefer the base name over the `(batch)` row
      (() => {
        const want = stripDate(slug);
        let hit = null;
        for (const [k, m] of byCanon) {
          if (stripDate(k) === want) {
            if (!/\(batch\)/i.test(m.name)) return m.name;
            hit = hit || m.name;
          }
        }
        return hit;
      })() ??
      null;
    cache.set(slug, name);
    return name;
  };
}

/** Display name for a usage row: prefer the catalog name, fall back to the slug's owner/model segments */
export function openrouterLabel(slug, nameOf) {
  const name = nameOf?.(slug);
  if (name) return name;
  // Fallback: `vendor/model-20260910` → strip vendor prefix and date; what remains is the name
  const tail = String(slug).split('/').slice(1).join('/') || String(slug);
  return tail.replace(/-\d{8}$/, '');
}

async function loadOpenRouter() {
  const p = ensurePanel(shellMeta('openrouter'));
  p.status(L('st.loadingBig', { size: '420KB + 760KB' }), 'loading');
  try {
    // Two data sets: the usage board (main data) + the model catalog (only for names)
    const [rankings, models] = await boardData('openrouter', () =>
      Promise.all([
        cachedJson('openrouter-rankings', OPENROUTER_RANKINGS_URL),
        cachedJson('openrouter-models', OPENROUTER_MODELS_URL),
      ]));
    const updated = await snapTime('openrouter');
    const nameOf = openrouterNames(models?.data);
    const { rows, date, total } = openrouterBoard(rankings?.data);
    const day = date.slice(0, 10); // '2026-09-29 00:00:00' → '2026-09-29'

    const withNames = rows.map((r) => ({
      ...r,
      label: openrouterLabel(r.key, nameOf),
      named: Boolean(nameOf(r.key)),
    }));

    p.status('', 'ok');
    mountBoard(p, {
      rows: withNames,
      // The data is a day window (day); use it honestly for "data updated at"
      note: L('st.updated', { time: fmtStamp(Date.parse(day) || Date.now()) }),
      cols: [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        {
          label: L('col.model'),
          field: 'label',
          cell: (r) =>
            // Clicking a name goes to the model page on OpenRouter; those without a name use the slug as link text
            `<a href="https://openrouter.ai/${encodeURI(r.key)}" target="_blank" rel="noopener noreferrer">${esc(r.label)}</a>`,
        },
        {
          label: L('col.orTokens'),
          num: true,
          field: 'tokens',
          cell: (r) => `${bar(r.tokens, withNames[0]?.tokens)}${compact(r.tokens) ?? '—'}`,
        },
        {
          label: L('col.orShare'),
          num: true,
          cls: 'col-2',
          field: 'share',
          cell: (r) => `${num(r.share, 1)}%`,
        },
        {
          label: L('col.orRequests'),
          num: true,
          cls: 'col-2',
          field: 'requests',
          cell: (r) => compact(r.requests) ?? '—',
        },
      ],
      defaultSort: { index: 2, dir: 'desc' },
      searchFields: ['label', 'key'],
      placeholder: L('ui.searchModels'),
      transform: withRank,
      card: {
        title: (r) => esc(r.label),
        value: (r) =>
          `<span class="v-num">${num(r.share, 1)}%</span> <span class="v-unit">${L('col.orShare')}</span>`,
        meta: (r) =>
          `<span class="tag">${compact(r.tokens) ?? '—'} tokens</span>` +
          `<span class="tag">${compact(r.requests) ?? '—'} ${L('col.orRequests')}</span>` +
          // Rows with no catalog name get a slug tag: neither hidden nor falsely claimed to have a name
          (r.named ? '' : `<span class="tag">${L('ui.orSlugOnly')}</span>`),
        link: (r) => `https://openrouter.ai/${encodeURI(r.key)}`,
      },
    });
    // The total goes in the panel status line: it's half of the fact that "this is the whole-site picture"
    p.status(L('st.orTotal', { total: compact(total) ?? '—', date: day }), 'ok');
  } catch (e) {
    p.status(L('st.failed', { msg: e.message }), 'err');
    p.body('');
  }
}

/* ================================================================== */
/* Panel: OpenRouter's four boards (climbing / authors / performance / apps)              */
/* ================================================================== */

const OR_API = 'https://openrouter.ai/api/frontend/v1';

/**
 * `changePercent` for `climbing` / `breakouts` has **different units** (measured; must be handled separately)
 *
 * In the same response: `climbing` gives a **percentage** (359.85 = +359.85%),
 * `breakouts` gives a **ratio** (3.57 = +357%). The numbers look similar, but after multiplying by 100 they differ
 * by two orders of magnitude -- mixed together in ranking, the breakouts board would be pushed to the bottom of the climbing board,
 * with no page error, just "why are all the breakouts so small?".
 *
 * So each sub-board carries a unit marker: `kind` is a percentage only for `climbing`, the rest are ratios.
 * For evidence, look at both distributions: climbing is tens to hundreds, breakouts 0.0x~3.5 -- very different magnitudes.
 */
export function growthPct(v, kind) {
  // ★ Guard empty values before Number(): `Number(null)` and `Number('')` are both **0** (finite),
  // direct conversion turns "upstream gave no change" into "change 0%", so those rows sneak into the board pretending to have data.
  // A legitimate result is 0 (really no change), but that's **upstream giving 0**, not "not given".
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return kind === 'climbing' ? n : n * 100;
}

/** Climbing board rows: shared by climbing / breakouts; the only difference is changePercent's unit */
export function rankClimbing(list, kind) {
  const rows = (Array.isArray(list) ? list : [])
    .map((r) => ({
      slug: String(r.variantPermaslug || ''),
      tokens: Number(r.weeklyTokens) || 0,
      prev: Number(r.prevWeeklyTokens) || 0,
      // Unit conversion is done once here; downstream only deals with % (see growthPct's note)
      growth: growthPct(r.changePercent, kind),
    }))
    .filter((r) => r.slug && r.growth !== null && r.tokens > 0);
  // Descending by change -- the array upstream gives is **not** sorted by change (measured: breakouts is scrambled)
  rows.sort((a, b) => b.growth - a.growth || b.tokens - a.tokens);
  return rows;
}

/**
 * Provider (organization) share.
 * `share` from upstream is a 0–1 ratio (0.2272 = 22.7%), while `changePercent` is a **ratio**
 * (0.0289 = +2.9%, note not 289%) -- a different unit from climbing again, confirmed by measurement.
 */
export function rankAuthors(list) {
  return (Array.isArray(list) ? list : [])
    .map((a) => ({
      author: String(a.author || ''),
      tokens: Number(a.weeklyTokens) || 0,
      share: Number(a.share) * 100,
      growth: Number(a.changePercent) * 100,
    }))
    .filter((a) => a.author)
    .sort((a, b) => b.tokens - a.tokens);
}

/** Performance board: latency and throughput views, each sorted by "smaller/larger is better" */
export function rankPerformance(list, view) {
  const rows = (Array.isArray(list) ? list : [])
    .map((r) => ({
      slug: String(r.slug || r.id || ''),
      name: String(r.name || ''),
      author: String(r.author || ''),
      requests: Number(r.request_count) || 0,
      latency: Number.isFinite(r.p50_latency) ? Number(r.p50_latency) : null,
      throughput: Number.isFinite(r.p50_throughput) ? Number(r.p50_throughput) : null,
      provider: view === 'throughput' ? r.best_throughput_provider : r.best_latency_provider,
      price: view === 'throughput' ? r.best_throughput_price : r.best_latency_price,
      providers: Number(r.provider_count) || 0,
    }))
    .filter((r) => r.slug);
  // Latency: fast first (ascending); throughput: fast first (descending). Rows missing values go to the caller's "empty last" handling
  if (view === 'throughput') rows.sort((a, b) => (b.throughput ?? -1) - (a.throughput ?? -1));
  else rows.sort((a, b) => (a.latency ?? Infinity) - (b.latency ?? Infinity));
  return rows;
}

/** Apps board: day / week windows, sorted by token usage */
export function rankApps(list) {
  return (Array.isArray(list) ? list : [])
    .map((r) => ({
      title: String(r.app?.title || ''),
      slug: String(r.app?.slug || ''),
      url: r.app?.origin_url || r.app?.main_url || '',
      source: r.app?.source_code_url || '',
      categories: Array.isArray(r.app?.categories) ? r.app.categories.join(' · ') : '',
      tokens: Number(r.total_tokens) || 0,
      requests: Number(r.total_requests) || 0,
    }))
    .filter((r) => r.title)
    .sort((a, b) => b.tokens - a.tokens);
}

/**
 * Multimodal usage board: image / video / speech endpoints.
 *
 * ★ The shapes **aren't quite the same** (confirmed by measurement): all three are `{x, ys}` time series,
 * but `video-output-hours` and `stt-transcript-characters` have **one extra wrapper** --
 * `{data:{data:[…]}}` instead of `{data:[…]}`. Parsing them with the same shape,
 * the last two would yield only one row (treating `data` as a model map and picking up keys like `cachedAt`),
 * looking on the page like "a board with only one model", with no error.
 *
 * Take the **last point** as the current value; `Others` is upstream's total bucket (not a model), excluded.
 */
export function flattenMedia(json, { exclude = ['Others'] } = {}) {
  const series = Array.isArray(json?.data) ? json.data : json?.data?.data;
  const last = Array.isArray(series) && series.length ? series[series.length - 1] : null;
  const rows = [];
  for (const [slug, v] of Object.entries(last?.ys || {})) {
    if (!slug || exclude.includes(slug)) continue;
    const value = Number(v) || 0;
    if (value > 0) rows.push({ slug, value, at: String(last.x || '') });
  }
  return rows.sort((a, b) => b.value - a.value);
}

/** Small name-lookup helper: all four OpenRouter boards need display names, and share one lookup */
function orNameOf(models) {
  return openrouterNames(models?.data);
}

/** Panel: OpenRouter climbing board (climbing / breakouts sub-boards) */
async function loadOrTrends() {
  const view = 'climbing'; // Sub-board switching was removed
  const p = ensurePanel(shellMeta('orTrends'));
  try {
    // ★ The payload itself is an array (live fallback's Promise.all produces [disc, models])
    //    -- destructuring one more level would misalign disc/models/time (disc would get the whole array).
    //    First take [payload, updated], then split payload into disc/models.
    const [orPayload, updated] = await Promise.all([
      boardData('orTrends', () =>
        Promise.all([
          cachedJson('or-discovery', `${OR_API}/rankings/discovery`),
          cachedJson('openrouter-models', OPENROUTER_MODELS_URL),
        ])),
      snapTime('orTrends'),
    ]);
    const [disc, models] = orPayload;
    const nameOf = orNameOf(models);
    const rows = rankClimbing(disc?.data?.[view], view).map((r) => ({
      ...r,
      label: openrouterLabel(r.slug, nameOf),
      named: Boolean(nameOf(r.slug)),
    }));
    if (!rows.length) throw new Error(L('err.noBoard'));
    p.status('', 'ok');
    mountBoard(p, {
      rows,
      cols: [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        {
          label: L('col.model'),
          field: 'label',
          cell: (r) => `<a href="https://openrouter.ai/${encodeURI(r.slug)}" target="_blank" rel="noopener noreferrer">${esc(r.label)}</a>`,
        },
        {
          label: L('col.orGrowth'),
          num: true,
          field: 'growth',
          cell: (r) => `<span class="v-num">+${num(r.growth, r.growth >= 10 ? 0 : 1)}%</span>`,
        },
        { label: L('col.orWeekTokens'), num: true, cls: 'col-2', field: 'tokens', cell: (r) => compact(r.tokens) ?? '—' },
        { label: L('col.orPrevWeek'), num: true, cls: 'col-2', field: 'prev', cell: (r) => compact(r.prev) ?? '—' },
      ],
      defaultSort: { index: 2, dir: 'desc' },
      searchFields: ['label', 'slug'],
      placeholder: L('ui.searchModels'),
      transform: withRank,
      note: updated ? L('st.updated', { time: fmtStamp(updated) }) : '',
      card: {
        title: (r) => esc(r.label),
        value: (r) => `<span class="v-num">+${num(r.growth, r.growth >= 10 ? 0 : 1)}%</span> <span class="v-unit">${L('col.orGrowth')}</span>`,
        meta: (r) => `<span class="tag">${compact(r.tokens) ?? '—'} ${L('col.orWeekTokens')}</span>`,
        link: (r) => `https://openrouter.ai/${encodeURI(r.slug)}`,
      },
    });
  } catch (e) {
    p.status(L('st.failed', { msg: e.message }), 'err');
    p.body('');
  }
}

/** Panel: OpenRouter provider share */
async function loadOrAuthors() {
  const p = ensurePanel(shellMeta('orAuthors'));
  try {
    const [disc, updated] = await Promise.all([
      boardData('orAuthors', () => cachedJson('or-discovery', `${OR_API}/rankings/discovery`)),
      snapTime('orAuthors'),
    ]);
    const rows = rankAuthors(disc?.data?.authors);
    if (!rows.length) throw new Error(L('err.noBoard'));
    p.status('', 'ok');
    mountBoard(p, {
      rows,
      cols: [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        { label: L('col.org'), field: 'author', cell: (r) => esc(r.author) },
        { label: L('col.orShare'), num: true, field: 'share', cell: (r) => `${num(r.share, 1)}%` },
        { label: L('col.orWeekTokens'), num: true, field: 'tokens', cell: (r) => compact(r.tokens) ?? '—' },
        {
          label: L('col.orGrowth'),
          num: true,
          cls: 'col-2',
          field: 'growth',
          cell: (r) => (r.growth === null ? '—' : `${r.growth > 0 ? '+' : ''}${num(r.growth, 1)}%`),
        },
      ],
      defaultSort: { index: 2, dir: 'desc' },
      searchFields: ['author'],
      placeholder: L('ui.search'),
      transform: withRank,
      note: updated ? L('st.updated', { time: fmtStamp(updated) }) : '',
      card: {
        title: (r) => esc(r.author),
        value: (r) => `<span class="v-num">${num(r.share, 1)}%</span> <span class="v-unit">${L('col.orShare')}</span>`,
        meta: (r) =>
          `<span class="tag">${compact(r.tokens) ?? '—'} ${L('col.orWeekTokens')}</span>` +
          `<span class="tag">${r.growth > 0 ? '+' : ''}${num(r.growth, 1)}%</span>`,
      },
    });
  } catch (e) {
    p.status(L('st.failed', { msg: e.message }), 'err');
    p.body('');
  }
}

/** Panel: OpenRouter performance board (latency / throughput sub-boards) */
async function loadOrPerformance() {
  const view = 'latency'; // Sub-board switching was removed
  const p = ensurePanel(shellMeta('orPerf'));
  try {
    const [data, updated] = await Promise.all([
      boardData('orPerf', () => cachedJson('or-performance', `${OR_API}/rankings/performance`)),
      snapTime('orPerf'),
    ]);
    const rows = rankPerformance(data?.data, view);
    if (!rows.length) throw new Error(L('err.noBoard'));
    p.status('', 'ok');
    const field = view === 'throughput' ? 'throughput' : 'latency';
    const unit = view === 'throughput' ? 'tok/s' : 'ms';
    mountBoard(p, {
      rows,
      cols: [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        { label: L('col.model'), field: 'name', cell: (r) => esc(r.name || r.slug) },
        { label: L('col.org'), cls: 'col-2', field: 'author', cell: (r) => (r.author ? `<span class="tag">${esc(r.author)}</span>` : '') },
        {
          label: view === 'throughput' ? L('col.orThroughput') : L('col.orLatency'),
          num: true,
          field,
          cell: (r) => (r[field] === null ? '—' : `${num(r[field], 0)} ${unit}`),
        },
        { label: L('col.orReqCount'), num: true, cls: 'col-2', field: 'requests', cell: (r) => compact(r.requests) ?? '—' },
        { label: L('col.orProvider'), cls: 'col-2', field: 'provider', cell: (r) => (r.provider ? `<span class="tag">${esc(r.provider)}</span>` : '') },
      ],
      defaultSort: { index: 3, dir: view === 'throughput' ? 'desc' : 'asc' },
      searchFields: ['name', 'slug', 'author'],
      placeholder: L('ui.searchModels'),
      transform: withRank,
      note: updated ? L('st.updated', { time: fmtStamp(updated) }) : '',
      card: {
        title: (r) => esc(r.name || r.slug),
        value: (r) =>
          r[field] === null
            ? '—'
            : `<span class="v-num">${num(r[field], 0)}</span> <span class="v-unit">${unit}</span>`,
        meta: (r) =>
          (r.provider ? `<span class="tag">${esc(r.provider)}</span>` : '') +
          `<span class="tag">${compact(r.requests) ?? '—'} ${L('col.orReqCount')}</span>`,
      },
    });
  } catch (e) {
    p.status(L('st.failed', { msg: e.message }), 'err');
    p.body('');
  }
}

/* ================================================================== */
/* Panel: OpenRouter model catalog (full catalog: price / context / modalities / launch date)  */
/* ================================================================== */

/**
 * `/api/v1/models` (~762KB, ~460 models) → panel rows.
 * Price is converted from "dollars per token" (string) to "dollars per million tokens" (number):
 * `"0.000002"` → 2 (fmtCost shows `$2`, 0 shows "free").
 * Missing fields are always null -- empty values always sort last, never masquerading as 0 points / 0 price / 0 context.
 */
export function flattenOrCatalog(json) {
  const perM = (v) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n * 1e6 : null;
  };
  const out = [];
  for (const m of json?.data || []) {
    if (!m?.id) continue;
    out.push({
      id: String(m.id),
      name: String(m.name || m.id),
      vendor: String(m.id).split('/')[0] || '',
      release: Number.isFinite(Number(m.created)) ? new Date(m.created * 1000).toISOString().slice(0, 10) : '',
      context: Number(m.context_length) || null,
      costIn: perM(m.pricing?.prompt),
      costOut: perM(m.pricing?.completion),
      modality: String(m.architecture?.modality || ''),
      slug: String(m.canonical_slug || m.id),
    });
  }
  // Descending by launch date; undated models go last (same convention as flattenModelsDev: don't treat missing dates as 1970)
  return out.sort((a, b) => {
    if (!a.release && !b.release) return a.name.localeCompare(b.name);
    if (!a.release) return 1;
    if (!b.release) return -1;
    return b.release.localeCompare(a.release);
  });
}

/** Mounting the model catalog: fresh data and fallback snapshot share one config, differing only in the "snapshot declaration" line */
function mountOrCatalog(p, rows, note) {
  mountBoard(p, {
    rows,
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      {
        label: L('col.model'),
        field: 'name',
        cell: (r) => `<a href="https://openrouter.ai/${encodeURI(r.slug)}" target="_blank" rel="noopener noreferrer">${esc(r.name)}</a>`,
      },
      { label: L('col.provider'), cls: 'col-2', field: 'vendor', cell: (r) => `<span class="tag">${esc(r.vendor)}</span>` },
      { label: L('col.release'), field: 'release', cell: (r) => esc(r.release) || '—' },
      { label: L('col.context'), num: true, cls: 'col-2', field: 'context', cell: (r) => compact(r.context) ?? '—' },
      { label: L('col.priceIn'), num: true, cls: 'col-2', field: 'costIn', cell: (r) => fmtCost(r.costIn) },
      { label: L('col.priceOut'), num: true, cls: 'col-2', field: 'costOut', cell: (r) => fmtCost(r.costOut) },
      { label: L('col.modality'), cls: 'col-2', field: 'modality', cell: (r) => esc(r.modality) || '—' },
    ],
    defaultSort: { index: 3, dir: 'desc' },
    limit: 60,
    searchFields: ['name', 'id', 'vendor'],
    groupField: 'vendor',
    groupLabel: L('ui.allProviders'),
    placeholder: L('ui.searchModelsProviders'),
    transform: withRank,
    note,
    card: {
      title: (r) => esc(r.name),
      value: (r) => `<span class="v-num">${esc(r.release) || '—'}</span> <span class="v-unit">${L('col.release')}</span>`,
      meta: (r) =>
        `<span class="tag">${esc(r.vendor)}</span>` +
        `<span class="tag">${compact(r.context) ?? '—'} ${L('col.context')}</span>` +
        `<span class="tag">${L('col.priceIn')} ${fmtCost(r.costIn)}</span>`,
      link: (r) => `https://openrouter.ai/${encodeURI(r.slug)}`,
    },
  });
}

/**
 * Panel: OpenRouter model catalog. Complements the "usage board" -- that one answers "who is being used",
 * this one answers "what is available and how much does it cost". Direct browser fetch (CORS `*`, measured 2026-09-30),
 * 762KB is the same "fetch on page entry" order of magnitude as models.dev (4.8MB) / SWE-bench (4MB).
 */
async function loadOrCatalog() {
  const p = ensurePanel(shellMeta('orCatalog'));
  p.status(L('st.loadingBig', { size: '0.76MB' }), 'loading');
  p.body(skeleton(6));
  try {
    // Shares one cache key with the other OpenRouter panels: browsing the whole group in one tab fetches once
    const json = await boardData('orCatalog', () => cachedJson('openrouter-models', OPENROUTER_MODELS_URL));
    const rows = flattenOrCatalog(json);
    if (!rows.length) throw new Error(L('err.noModels'));
    writeSnapshot('or-catalog', rows);
    // Capture time: the cache entry carries its write time t -- on a cache hit it's the original fetch time,
    // on a miss it's just now (cachedJson just wrote it); either way it tells the truth
    const entry = readCacheEntry('openrouter-models', CACHE_TTL_MS);
    p.status('', 'ok');
    mountOrCatalog(p, rows, L('st.updated', { time: fmtStamp(entry?.t ?? Date.now()) }));
  } catch (e) {
    // Upstream unreadable: fall back to this browser's last successful fetch snapshot (label the time honestly, don't fake new data)
    const snap = readSnapshot('or-catalog');
    if (snap && Array.isArray(snap.v) && snap.v.length) {
      p.status('', 'warn');
      mountOrCatalog(p, snap.v, L('st.staleSnap', { msg: e.message, time: fmtStamp(snap.t) }));
      return;
    }
    p.status(L('st.failed', { msg: e.message }), 'err');
    p.body('');
  }
}

/** Panel: OpenRouter apps board + multimodal usage (three sub-boards) */
async function loadOrApps() {
  const view = 'day'; // Sub-board switching was removed
  const p = ensurePanel(shellMeta('orApps'));
  const views = { day: 'p.orApps.day', week: 'p.orApps.week', image: 'p.orApps.image', video: 'p.orApps.video', audio: 'p.orApps.audio' };
  try {
    const isMedia = view === 'image' || view === 'video' || view === 'audio';
    const url = isMedia
      ? `${OR_API}/rankings/${view === 'image' ? 'image-output' : view === 'video' ? 'video-output-hours' : 'stt-transcript-characters'}`
      : `${OR_API}/rankings/apps`;
    // ★ Same as orTrends: the payload is an array; take the whole first, then split (see there).
    const [appsPayload, updated] = await Promise.all([
      boardData('orApps', () => Promise.all([cachedJson(`or-${view}`, url), cachedJson('openrouter-models', OPENROUTER_MODELS_URL)])),
      snapTime('orApps'),
    ]);
    const [raw, models] = appsPayload;
    const nameOf = orNameOf(models);
    // The three units differ: images per image, video per **hour** (upstream gives hours), speech per character
    const mediaUnit = view === 'image' ? L('ui.orImages') : view === 'video' ? L('ui.orHours') : L('ui.orChars');

    let rows;
    let cols;
    let card;
    if (isMedia) {
      rows = flattenMedia(raw).map((r) => ({
        ...r,
        label: openrouterLabel(r.slug, nameOf),
      }));
      cols = [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        { label: L('col.model'), field: 'label', cell: (r) => esc(r.label) },
        { label: mediaUnit, num: true, field: 'value', cell: (r) => num(r.value, 0) },
      ];
      card = {
        title: (r) => esc(r.label),
        value: (r) => `<span class="v-num">${num(r.value, 0)}</span> <span class="v-unit">${mediaUnit}</span>`,
      };
    } else {
      rows = rankApps(raw?.data?.[view]);
      cols = [
        { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
        {
          label: L('col.app'),
          field: 'title',
          cell: (r) => (r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a>` : esc(r.title)),
        },
        { label: L('col.orTokens'), num: true, field: 'tokens', cell: (r) => compact(r.tokens) ?? '—' },
        { label: L('col.orRequests'), num: true, cls: 'col-2', field: 'requests', cell: (r) => compact(r.requests) ?? '—' },
        { label: L('col.task'), cls: 'col-2', field: 'categories', cell: (r) => (r.categories ? `<span class="tag">${esc(r.categories)}</span>` : '') },
      ];
      card = {
        title: (r) => esc(r.title),
        value: (r) => `<span class="v-num">${compact(r.tokens) ?? '—'}</span> <span class="v-unit">${L('col.orTokens')}</span>`,
        meta: (r) => `<span class="tag">${compact(r.requests) ?? '—'} ${L('col.orRequests')}</span>`,
        link: (r) => r.url,
      };
    }
    if (!rows.length) throw new Error(L('err.noBoard'));
    p.status('', 'ok');
    mountBoard(p, {
      rows,
      cols,
      defaultSort: { index: 2, dir: 'desc' },
      searchFields: isMedia ? ['label', 'slug'] : ['title', 'categories'],
      placeholder: isMedia ? L('ui.searchModels') : L('ui.searchApps'),
      transform: withRank,
      note: updated ? L('st.updated', { time: fmtStamp(updated) }) : '',
      card,
    });
  } catch (e) {
    p.status(L('st.failed', { msg: e.message }), 'err');
    p.body('');
  }
}

/* ================================================================== */
/* Startup                                                                */
/* ================================================================== */

/**
 * Panel registry -- keys are ids from `BOARD_IDS`, values are start functions.
 *
 * A **map** rather than an array: panel pages name which to run by id; an array could only be indexed,
 * and "the 5th one" would silently misalign as soon as someone reorders (running another panel, no page error).
 */
/* ================================================================== */
/* Panel: 5 boards added 2026-10-28                                            */
/* ================================================================== */

const LMA_SNAP_URL = new URL('./data/lmarena.json', import.meta.url).href;
const WIKI_TOP_SNAP_URL = new URL('./data/wiki-top.json', import.meta.url).href;
const APPSTORE_SNAP_URL = new URL('./data/appstore.json', import.meta.url).href;
const TBENCH_SNAP_URL = new URL('./data/tbench.json', import.meta.url).href;
const PHUNT_SNAP_URL = new URL('./data/producthunt.json', import.meta.url).href;
const STOCK_THS_SNAP_URL = new URL('./data/stock-ths.json', import.meta.url).href;
const STOCK_EM_SNAP_URL = new URL('./data/stock-em.json', import.meta.url).href;
const STOCK_BAIDU_CN_SNAP_URL = new URL('./data/stock-baidu-cn.json', import.meta.url).href;
const STOCK_LHB_SNAP_URL = new URL('./data/stock-lhb.json', import.meta.url).href;
const STOCK_ZT_SNAP_URL = new URL('./data/stock-zt.json', import.meta.url).href;
const FINANCE_FLASH_SNAP_URL = new URL('./data/finance-flash.json', import.meta.url).href;
const STOCK_INDUSTRY_FLOW_SNAP_URL = new URL('./data/stock-industry-flow.json', import.meta.url).href;
const STOCK_CONCEPT_FLOW_SNAP_URL = new URL('./data/stock-concept-flow.json', import.meta.url).href;
const GLOBAL_INDICES_SNAP_URL = new URL('./data/global-indices.json', import.meta.url).href;
const COMMODITIES_FX_SNAP_URL = new URL('./data/commodities-fx.json', import.meta.url).href;
const FUND_ETF_SNAP_URL = new URL('./data/fund-etf.json', import.meta.url).href;
const FINANCE_NEWS_SNAP_URL = new URL('./data/finance-news.json', import.meta.url).href;
const RATES_SNAP_URL = new URL('./data/rates.json', import.meta.url).href;

/** LMArena direct URL (datasets-server echoes Origin, so the browser can fetch directly) */
const LMA_API =
  'https://datasets-server.huggingface.co/first-rows?dataset=lmarena-ai%2Fleaderboard-dataset&config=text&split=latest';

/**
 * LMArena snapshot → panel rows (exported for tests: same field scope as the fetch script).
 * Upstream `rank` is the rank within the text board; when rank is missing, fall back to rating descending.
 */
export function flattenLmarena(snap) {
  const items = Array.isArray(snap?.items) ? snap.items : [];
  return items
    .filter((x) => x?.model && Number.isFinite(Number(x.rating)))
    .map((x) => ({
      rank: Number.isFinite(Number(x.rank)) ? Number(x.rank) : null,
      model: String(x.model),
      org: String(x.org || ''),
      license: String(x.license || ''),
      rating: Math.round(Number(x.rating) * 10) / 10,
      votes: Number.isFinite(Number(x.votes)) ? Number(x.votes) : null,
    }))
    .sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || b.rating - a.rating);
}

/** Wiki snapshot → panel rows (zh+en merged, each with a lang tag) */
export function flattenWikiTop(snap) {
  const out = [];
  for (const src of snap?.sources || []) {
    for (const it of src?.items || []) {
      const title = String(it?.title || '').trim();
      if (!title) continue;
      out.push({
        title,
        url: String(it?.url || ''),
        views: Number.isFinite(Number(it?.views)) ? Number(it.views) : null,
        lang: String(src?.name || it?.lang || ''),
      });
    }
  }
  return out.sort((a, b) => (b.views ?? -1) - (a.views ?? -1));
}

/** App Store snapshot → panel rows */
export function flattenAppStore(snap) {
  const items = Array.isArray(snap?.items) ? snap.items : [];
  return items
    .filter((x) => x?.name)
    .map((x, i) => ({
      rank: Number.isFinite(Number(x.rank)) ? Number(x.rank) : i + 1,
      name: String(x.name),
      developer: String(x.developer || ''),
      genres: Array.isArray(x.genres) ? x.genres : [],
      url: String(x.url || ''),
    }));
}

/** Terminal-Bench snapshot → panel rows */
export function flattenTbench(snap) {
  const items = Array.isArray(snap?.items) ? snap.items : [];
  return items
    .filter((x) => Number.isFinite(Number(x.score)))
    .map((x, i) => ({
      rank: Number.isFinite(Number(x.rank)) ? Number(x.rank) : i + 1,
      agent: String(x.agent || ''),
      model: String(x.model || ''),
      org: String(x.org || ''),
      score: Number(x.score),
      trials: Number.isFinite(Number(x.trials)) ? Number(x.trials) : null,
      label: String(x.agent || x.model || ''),
    }))
    .sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9));
}

/** Product Hunt snapshot → panel rows */
export function flattenProductHunt(snap) {
  const items = Array.isArray(snap?.items) ? snap.items : [];
  return items
    .filter((x) => x?.title && x?.url)
    .map((x, i) => ({
      rank: i + 1,
      title: String(x.title),
      tagline: String(x.tagline || ''),
      author: String(x.author || ''),
      url: String(x.url),
      time: String(x.time || ''),
    }));
}

/* ---------------- 2026-12-21 stock boards (topic 'stock', six boards from four public sources) ---------------- */


/** Change-percent card value: color + arrow dual channel (.delta.up/.down in site.css); empty shows — */
export function stockDelta(pct) {
  if (!Number.isFinite(pct)) return '<span class="v-num">—</span>';
  // .stock-delta follows A-share convention colors (site.css): up red / down green / flat gray, stock boards only
  const cls = pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
  const arrow = pct > 0 ? '▲' : pct < 0 ? '▼' : '';
  return `<span class="delta stock-delta ${cls}">${arrow} ${pct > 0 ? '+' : ''}${pct.toFixed(2)}%</span>`;
}

/** Tonghuashun snapshot → panel rows */
export function flattenStockThs(snap) {
  const items = Array.isArray(snap?.items) ? snap.items : [];
  return items
    .filter((x) => x?.name && x?.code)
    .map((x, i) => ({
      rank: Number.isFinite(Number(x.rank)) ? Number(x.rank) : i + 1,
      name: String(x.name),
      code: String(x.code),
      hot: Number.isFinite(Number(x.hot)) ? Number(x.hot) : null,
      rankChg: Number.isFinite(Number(x.rankChg)) ? Number(x.rankChg) : null,
      concepts: Array.isArray(x.concepts) ? x.concepts : [],
      url: `https://stockpage.10jqka.com.cn/${x.code}/`,
    }));
}

/** Eastmoney snapshot → panel rows */
export function flattenStockEm(snap) {
  const items = Array.isArray(snap?.items) ? snap.items : [];
  return items
    .filter((x) => x?.name && x?.code)
    .map((x, i) => ({
      rank: Number.isFinite(Number(x.rank)) ? Number(x.rank) : i + 1,
      name: String(x.name),
      code: String(x.code),
      sc: String(x.sc || ''),
      changePct: Number.isFinite(Number(x.changePct)) ? Number(x.changePct) : null,
      price: Number.isFinite(Number(x.price)) ? Number(x.price) : null,
      url: x.sc ? `https://quote.eastmoney.com/${String(x.sc).toLowerCase()}.html` : '',
    }));
}

/** Baidu Stock snapshot → panel rows (ab/hk/us markets share one shape; market only affects the link prefix) */
export function flattenStockBaidu(snap, market) {
  const items = Array.isArray(snap?.items) ? snap.items : [];
  return items
    .filter((x) => x?.name && x?.code)
    .map((x, i) => ({
      rank: Number.isFinite(Number(x.rank)) ? Number(x.rank) : i + 1,
      name: String(x.name),
      code: String(x.code),
      heat: Number.isFinite(Number(x.heat)) ? Number(x.heat) : null,
      blockName: String(x.blockName || ''),
      url: `https://gushitong.baidu.com/stock/${market}-${x.code}`,
    }));
}

/** Eastmoney LHB snapshot → panel rows (net buy / buy / sell are raw CNY amounts) */
export function flattenStockLhb(snap) {
  const items = Array.isArray(snap?.items) ? snap.items : [];
  const numOrNull = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  return items
    .filter((x) => x?.name && x?.code)
    .map((x, i) => ({
      rank: Number.isFinite(Number(x.rank)) ? Number(x.rank) : i + 1,
      name: String(x.name),
      code: String(x.code),
      sc: String(x.sc || ''),
      changePct: numOrNull(x.changePct),
      price: numOrNull(x.price),
      netBuy: numOrNull(x.netBuy),
      buy: numOrNull(x.buy),
      sell: numOrNull(x.sell),
      reason: String(x.reason || ''),
      explain: String(x.explain || ''),
      url: x.sc ? `https://quote.eastmoney.com/${String(x.sc).toLowerCase()}.html` : '',
    }));
}

/** Eastmoney limit-up pool snapshot → panel rows */
export function flattenStockZt(snap) {
  const items = Array.isArray(snap?.items) ? snap.items : [];
  const numOrNull = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  return items
    .filter((x) => x?.name && x?.code)
    .map((x, i) => ({
      rank: Number.isFinite(Number(x.rank)) ? Number(x.rank) : i + 1,
      name: String(x.name),
      code: String(x.code),
      sc: String(x.sc || ''),
      changePct: numOrNull(x.changePct),
      limitUp: numOrNull(x.limitUp),
      industry: String(x.industry || ''),
      sealTime: String(x.sealTime || ''),
      url: x.sc ? `https://quote.eastmoney.com/${String(x.sc).toLowerCase()}.html` : '',
    }));
}

/** Eastmoney 7x24 finance flash snapshot → panel rows (newest first as returned by the API) */
export function flattenFinanceFlash(snap) {
  const items = Array.isArray(snap?.items) ? snap.items : [];
  return items
    .filter((x) => x?.title && x?.url)
    .map((x, i) => ({
      rank: Number.isFinite(Number(x.rank)) ? Number(x.rank) : i + 1,
      title: String(x.title),
      time: String(x.time || ''),
      source: String(x.source || ''),
      url: String(x.url),
      summary: String(x.summary || ''),
    }));
}

/** THS industry/concept fund flow snapshot → panel rows (amounts already in 100M CNY) */
export function flattenThsFundFlow(snap) {
  const items = Array.isArray(snap?.items) ? snap.items : [];
  const numOrNull = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  return items
    .filter((x) => x?.name)
    .map((x, i) => ({
      rank: Number.isFinite(Number(x.rank)) ? Number(x.rank) : i + 1,
      name: String(x.name),
      index: numOrNull(x.index),
      changePct: numOrNull(x.changePct),
      inflow: numOrNull(x.inflow),
      outflow: numOrNull(x.outflow),
      net: numOrNull(x.net),
      companies: numOrNull(x.companies),
      leader: String(x.leader || ''),
      leaderChangePct: numOrNull(x.leaderChangePct),
      leaderPrice: numOrNull(x.leaderPrice),
      url: '',
    }));
}

/** Eastmoney global index / commodity / FX quote snapshot → panel rows */
export function flattenMarketQuotes(snap) {
  const items = Array.isArray(snap?.items) ? snap.items : [];
  const numOrNull = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  return items
    .filter((x) => x?.name && x?.code)
    .map((x, i) => ({
      rank: Number.isFinite(Number(x.rank)) ? Number(x.rank) : i + 1,
      code: String(x.code),
      name: String(x.name),
      price: numOrNull(x.price),
      changePct: numOrNull(x.changePct),
      change: numOrNull(x.change),
      url: '',
    }));
}

/** TTJJ index fund ranking snapshot → panel rows */
export function flattenFundEtf(snap) {
  const items = Array.isArray(snap?.items) ? snap.items : [];
  const numOrNull = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  return items
    .filter((x) => x?.name && x?.code)
    .map((x, i) => ({
      rank: Number.isFinite(Number(x.rank)) ? Number(x.rank) : i + 1,
      code: String(x.code),
      name: String(x.name),
      date: String(x.date || ''),
      nav: numOrNull(x.nav),
      dailyPct: numOrNull(x.dailyPct),
      return1m: numOrNull(x.return1m),
      return1y: numOrNull(x.return1y),
      url: `https://fund.eastmoney.com/${x.code}.html`,
    }));
}

/** Eastmoney finance headlines snapshot → panel rows */
export function flattenFinanceNews(snap) {
  const items = Array.isArray(snap?.items) ? snap.items : [];
  return items
    .filter((x) => x?.title && x?.url)
    .map((x, i) => ({
      rank: Number.isFinite(Number(x.rank)) ? Number(x.rank) : i + 1,
      title: String(x.title),
      time: String(x.time || ''),
      source: String(x.source || ''),
      url: String(x.url),
      summary: String(x.summary || ''),
    }));
}

/** Shibor rates snapshot → panel rows */
export function flattenRates(snap) {
  const items = Array.isArray(snap?.items) ? snap.items : [];
  return items
    .filter((x) => x?.term)
    .map((x, i) => ({
      rank: Number.isFinite(Number(x.rank)) ? Number(x.rank) : i + 1,
      term: String(x.term),
      date: String(x.date || ''),
      rate: Number.isFinite(Number(x.rate)) ? Number(x.rate) : null,
      changeBp: Number.isFinite(Number(x.changeBp)) ? Number(x.changeBp) : null,
    }));
}

/** Signed 100M-unit amount: +10.96亿 / -0.87亿 */
export function fmtYi(v) {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return `${n > 0 ? '+' : ''}${n.toFixed(2)}亿`;
}

/** Basis-point change with stock up/down colors (A-share convention: up red, down green) */
export function rateDelta(bp) {
  if (!Number.isFinite(bp)) return '<span class="v-num">—</span>';
  const cls = bp > 0 ? 'up' : bp < 0 ? 'down' : 'flat';
  const arrow = bp > 0 ? '▲' : bp < 0 ? '▼' : '';
  return `<span class="delta stock-delta ${cls}">${arrow} ${bp > 0 ? '+' : ''}${bp.toFixed(2)} bp</span>`;
}

/** Format a CNY amount compactly for stock cards: 2.5e8 -> "2.50亿", 1.2e4 -> "1万" */
export function fmtCny(v) {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 1e8) return `${(n / 1e8).toFixed(2)}亿`;
  if (abs >= 1e4) return `${(n / 1e4).toFixed(0)}万`;
  return num(n, 0) ?? '—';
}

/** Column definitions for stock boards (for sorting): name / change percent / heat or popularity; the last two fields have different names per source */
function stockCols(hotField, hotLabel) {
  return [
    { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
    { label: L('col.title'), field: 'name', cell: (r) => (r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.name)} <span class="tag">${esc(r.code)}</span></a>` : esc(r.name)) },
    { label: L('col.change'), num: true, field: 'changePct', cell: (r) => stockDelta(r.changePct) },
    { label: hotLabel, num: true, cls: 'col-2', field: hotField, cell: (r) => (compact(r[hotField]) ?? '—') },
  ];
}

/** Shared card for Baidu Stock's three boards (industry sector + overall heat as tags, change percent as the big number) */
function stockBaiduCard() {
  return {
    title: (r) => `${esc(r.name)} <span class="tag">${esc(r.code)}</span>`,
    value: (r) => `<span class="v-num">${compact(r.heat) ?? '—'}</span> <span class="v-unit">${L('col.hot')}</span>`,
    meta: (r) => (r.blockName ? `<span class="tag">${esc(r.blockName)}</span>` : ''),
    link: (r) => r.url,
  };
}

/**
 * Panel scaffolding: these boards are all "one URL, one snapshot"; shapes differ but the rendering pattern is the same
 * (list + "data updated at" at the bottom), closed over by a small factory to avoid 5 copies.
 */
function mountSnapshotPanel({ id, iconName, key, url, rows, baseNote, card, cols, limit }) {
  return async function load() {
    const p = ensurePanel({ id, iconName, title: L(`p.${id}.title`) });
    try {
      const snap = await cachedJson(`pb-${key}`, url);
      const list = rows(snap);
      if (!list.length) throw new Error(L('err.noRows'));
      const updated = snapTime ? Date.parse(snap?.fetchedAt) : null;
      p.status('', 'ok');
      mountBoard(p, {
        rows: list,
        cols,
        note: Number.isFinite(updated) ? L('st.updated', { time: fmtStamp(updated) }) : '',
        limit: limit || 50,
        transform: withRank,
        defaultSort: null,
        card,
      });
      return true;
    } catch (e) {
      p.status(L('st.failed', { msg: e.message }), 'err');
      p.body('');
      return false;
    }
  };
}

/** LMArena: direct fetch preferred (HF datasets-server echoes Origin), fall back to snapshot on failure */
async function loadLmarena() {
  const p = ensurePanel({ id: 'lmarena', iconName: 'trophy', title: L('p.lmarena.title') });
  let rows = [];
  let updated = null;
  let live = false;
  try {
    const res = await fetch(LMA_API, { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    rows = flattenLmarena({ items: normalizeLmarenaLive(await res.json()) });
    updated = Date.now();
    live = true;
  } catch {
    try {
      const snap = await cachedJson('pb-lmarena', LMA_SNAP_URL);
      rows = flattenLmarena(snap);
      updated = Date.parse(snap?.fetchedAt);
    } catch (e) {
      p.status(L('st.failed', { msg: e.message }), 'err');
      p.body('');
      return;
    }
  }
  if (!rows.length) {
    p.status(L('err.noRows'), 'err');
    p.body('');
    return;
  }
  p.status('', 'ok');
  mountBoard(p, {
    rows,
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      { label: L('col.model'), field: 'model', cell: (r) => esc(r.model) },
      { label: L('col.org'), cls: 'col-2', field: 'org', cell: (r) => (r.org ? `<span class="tag">${esc(r.org)}</span>` : '—') },
      { label: L('col.elo'), num: true, field: 'rating', cell: (r) => `<span class="v-num">${num(r.rating, 1)}</span>` },
      { label: L('col.votes'), num: true, cls: 'col-2', field: 'votes', cell: (r) => (compact(r.votes) ?? '—') },
    ],
    limit: 50,
    transform: withRank,
    note: Number.isFinite(updated) ? L('st.updated', { time: fmtStamp(updated) }) : '',
    card: {
      title: (r) => esc(r.model),
      value: (r) => `<span class="v-num">${num(r.rating, 1)}</span> <span class="v-unit">Elo</span>`,
      meta: (r) => (r.org ? `<span class="tag">${esc(r.org)}</span>` : '') + (r.votes ? `<span class="tag">${compact(r.votes)} 票</span>` : ''),
    },
  });
  void live;
}

/** first-rows from the direct fetch → items shaped like the snapshot (reuses the fetch script's scope) */
function normalizeLmarenaLive(json) {
  const rows = Array.isArray(json?.rows) ? json.rows : [];
  return rows
    .map((r) => {
      const row = r?.row || r;
      const rating = Number(row?.rating);
      if (!row?.model_name || !Number.isFinite(rating)) return null;
      return {
        rank: Number.isFinite(Number(row?.rank)) ? Number(row.rank) : null,
        model: String(row.model_name),
        org: String(row?.organization || ''),
        license: String(row?.license || ''),
        rating: Math.round(rating * 10) / 10,
        votes: Number.isFinite(Number(row?.vote_count)) ? Number(row.vote_count) : null,
      };
    })
    .filter(Boolean);
}

/** Wiki global top terms: direct fetch preferred (wikimedia CORS *, browser's own UA), fall back to snapshot on failure */
async function loadWikiTop() {
  const p = ensurePanel({ id: 'wikiTop', iconName: 'file', title: L('p.wikiTop.title') });
  const LANGS = [{ code: 'zh', label: '中文维基' }, { code: 'en', label: '英文维基' }];
  const day = wikiTopDay();
  const sources = [];
  for (const { code, label } of LANGS) {
    try {
      const url = `https://wikimedia.org/api/rest_v1/metrics/pageviews/top/${code}.wikipedia/all-access/${day}`;
      const res = await fetch(url, { headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = wikiTopRows(await res.json(), code, label);
      if (rows.length) sources.push({ key: code, name: label, items: rows });
    } catch {
      /* Single-language direct fetch failed: leave it to the snapshot fallback */
    }
  }
  let updated = Date.now();
  if (!sources.length) {
    try {
      const snap = await cachedJson('pb-wikiTop', WIKI_TOP_SNAP_URL);
      for (const src of snap?.sources || []) sources.push(src);
      updated = Date.parse(snap?.fetchedAt);
    } catch (e) {
      p.status(L('st.failed', { msg: e.message }), 'err');
      p.body('');
      return;
    }
  }
  // ★ Segmented: take the top 20 Chinese and top 20 English, numbered separately within each segment (2026-10-28)
  //   English Wikipedia's view counts are an order of magnitude higher than Chinese; mixing them would push all 20 Chinese entries past row 40,
  //   leaving only one of the "two boards" visible -- so segment by language, sorted by views descending within each segment.
  const grouped = new Map();
  for (const src of sources) {
    const list = (src.items || [])
      .map((it) => ({ ...it, lang: src.name }))
      .sort((a, b) => (b.views ?? -1) - (a.views ?? -1))
      .slice(0, 20);
    grouped.set(src.name, list);
  }
  const rows = [];
  for (const list of grouped.values()) {
    list.forEach((r, i) => rows.push({ ...r, __rank: i + 1 }));
  }
  if (!rows.length) {
    p.status(L('err.noRows'), 'err');
    p.body('');
    return;
  }
  p.status('', 'ok');
  mountBoard(p, {
    rows,
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      { label: L('col.title'), field: 'title', cell: (r) => (r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a>` : esc(r.title)) },
      { label: L('col.lang'), cls: 'col-2', field: 'lang', cell: (r) => `<span class="tag">${esc(r.lang)}</span>` },
      { label: L('col.views'), num: true, field: 'views', cell: (r) => compact(r.views) ?? '—' },
    ],
    limit: 40,
    // Ranks are assigned by the segmentation logic above; withRank no longer overwrites them
    note: Number.isFinite(updated) ? L('st.updated', { time: fmtStamp(updated) }) : '',
    card: {
      title: (r) => esc(r.title),
      value: (r) => `<span class="v-num">${compact(r.views) ?? '—'}</span> <span class="v-unit">${L('col.views')}</span>`,
      meta: (r) => `<span class="tag">${esc(r.lang)}</span>`,
      link: (r) => r.url || null,
    },
  });
}

/** Previous day in UTC (Wikipedia's current-day data isn't settled yet), format Y/M/D */
function wikiTopDay() {
  const d = new Date(Date.now() - 24 * 3600 * 1000);
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}/${p2(d.getUTCMonth() + 1)}/${p2(d.getUTCDate())}`;
}

/** Direct wiki response → entries (same filtering as the fetch script: drop main page/special pages) */
function wikiTopRows(json, code, label, limit = 20) {
  const articles = json?.items?.[0]?.articles;
  if (!Array.isArray(articles)) return [];
  const skip = /^(Main_Page|Special:|Wikipedia:|Portal:|File:|Help:|Template:|Category:|Talk:|User:|MediaWiki:|Draft:|Module:|Book:|TimedText:)/;
  const home = /^(首页|首頁|メインページ|대문|Заглавная_страница|Hauptseite|Portada|Accueil)$/;
  return articles
    .filter((a) => {
      const t = String(a?.article || '').trim();
      return t && !skip.test(t) && !home.test(t);
    })
    .slice(0, limit)
    .map((a) => ({
      title: String(a.article).replace(/_/g, ' '),
      views: Number.isFinite(Number(a.views)) ? Number(a.views) : null,
      lang: label,
      url: `https://${code}.wikipedia.org/wiki/${encodeURIComponent(String(a.article))}`,
    }));
}

const BOARD_LOADERS = {
  trending: () =>
    loadModelBoard({
      id: 'trending',
      iconName: 'trending',
      title: L('p.trending.title'),
      sort: 'trendingScore',
      metric: { label: L('col.trending'), field: 'trendingScore', icon: 'trending' },
    }),
  liked: () =>
    loadModelBoard({
      id: 'liked',
      iconName: 'heart',
      title: L('p.liked.title'),
      sort: 'likes',
      metric: { label: L('col.likes'), field: 'likes', icon: 'heart' },
    }),
  downloaded: () =>
    loadModelBoard({
      id: 'downloaded',
      iconName: 'download',
      title: L('p.downloaded.title'),
      sort: 'downloads',
      metric: { label: L('col.downloads'), field: 'downloads', icon: 'download' },
    }),
  eval: () => loadEvalBoard(),
  aider: () => loadAiderBoard(),
  spaces: () => loadSpaces(),
  datasets: () => loadDatasets(),
  papers: () => loadPapers(),
  aiNews: () => loadAiNews(),
  aiPress: () => loadAiPress(),
  repos: () => loadRepos('week'),
  ghTrending: () => loadGhTrending(),
  zhihu: () => loadHotList('zhihu'),
  csdn: () => loadHotList('csdn'),
  juejin: () => loadHotList('juejin'),
  itzhijia: () => loadHotList('itzhijia'),
  huxiu: () => loadHotList('huxiu'),
  aifaner: () => loadHotList('aifaner'),
  zhongguancun: () => loadHotList('zhongguancun'),
  bilibili: () => loadHotList('bilibili'),
  weibo: () => loadHotList('weibo'),
  toutiao: () => loadHotList('toutiao'),
  hupu: () => loadHotList('hupu'),
  douban: () => loadHotList('douban'),
  zhidemai: () => loadHotList('zhidemai'),
  newmodels: () => loadNewModels(),
  openrouter: () => loadOpenRouter(),
  orCatalog: () => loadOrCatalog(),
  orTrends: () => loadOrTrends(),
  orAuthors: () => loadOrAuthors(),
  orPerf: () => loadOrPerformance(),
  orApps: () => loadOrApps(),
  swebench: () => loadSweBench(),
  // Three boards added 2026-10-16 (all three use build-time snapshots for different reasons; see each comment block)
  hnTop: () => loadHnTop(),
  wikiAttention: () => loadWikiAttention(),
  googleTrends: () => loadGoogleTrends(),
  // Video/lifestyle hot lists: same loader as the 13 Chinese hot lists, reading separate mirror snapshots
  douyin: () => loadHotList('douyin', VIDEO_SNAP_URL, 'video-douyin'),
  xiaohongshu: () => loadHotList('xiaohongshu', VIDEO_SNAP_URL, 'video-xiaohongshu'),
  // 2026-10-22: four Chinese boards from the uapis mirror (same video-boards.json)
  baidu: () => loadHotList('baidu', VIDEO_SNAP_URL, 'video-baidu'),
  v2ex: () => loadHotList('v2ex', VIDEO_SNAP_URL, 'video-v2ex'),
  qqnews: () => loadHotList('qqnews', VIDEO_SNAP_URL, 'video-qqnews'),
  kuaishou: () => loadHotList('kuaishou', VIDEO_SNAP_URL, 'video-kuaishou'),
  // 5 boards added 2026-10-28
  lmarena: () => loadLmarena(),
  tbench: mountSnapshotPanel({
    id: 'tbench',
    iconName: 'code',
    key: 'tbench',
    url: TBENCH_SNAP_URL,
    rows: flattenTbench,
    limit: 50,
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      { label: L('col.agent'), field: 'label', cell: (r) => esc(r.label) },
      { label: L('col.model'), cls: 'col-2', field: 'model', cell: (r) => esc(r.model || '—') },
      { label: L('col.org'), cls: 'col-2', field: 'org', cell: (r) => (r.org ? `<span class="tag">${esc(r.org)}</span>` : '—') },
      { label: L('col.score'), num: true, field: 'score', cell: (r) => `<span class="v-num">${num(r.score, 1)}%</span>` },
      { label: L('col.trials'), num: true, cls: 'col-2', field: 'trials', cell: (r) => (compact(r.trials) ?? '—') },
    ],
    card: {
      title: (r) => esc(r.label),
      value: (r) => `<span class="v-num">${num(r.score, 1)}%</span> <span class="v-unit">${L('col.score')}</span>`,
      meta: (r) => (r.model ? `<span class="tag">${esc(r.model)}</span>` : '') + (r.trials ? `<span class="tag">${compact(r.trials)} trials</span>` : ''),
    },
  }),
  wikiTop: () => loadWikiTop(),
  appStore: mountSnapshotPanel({
    id: 'appStore',
    iconName: 'download',
    key: 'appstore',
    url: APPSTORE_SNAP_URL,
    rows: flattenAppStore,
    limit: 50,
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      { label: L('col.app'), field: 'name', cell: (r) => (r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.name)}</a>` : esc(r.name)) },
      { label: L('col.developer'), cls: 'col-2', field: 'developer', cell: (r) => esc(r.developer || '—') },
      { label: L('col.genre'), cls: 'col-2', field: 'genres', cell: (r) => (r.genres.length ? `<span class="tag">${esc(r.genres[0])}</span>` : '—') },
    ],
    card: {
      title: (r) => esc(r.name),
      value: (r) => `<span class="v-num">#${r.rank}</span>`,
      meta: (r) => (r.developer ? `<span class="tag">${esc(r.developer)}</span>` : '') + (r.genres[0] ? `<span class="tag">${esc(r.genres[0])}</span>` : ''),
      link: (r) => r.url || null,
    },
  }),
  productHunt: mountSnapshotPanel({
    id: 'productHunt',
    iconName: 'star',
    key: 'producthunt',
    url: PHUNT_SNAP_URL,
    rows: flattenProductHunt,
    limit: 50,
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      { label: L('col.title'), field: 'title', cell: (r) => `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a>` },
      { label: L('col.tagline'), cls: 'col-2', field: 'tagline', cell: (r) => esc(r.tagline || '—') },
      { label: L('col.author'), cls: 'col-2', field: 'author', cell: (r) => esc(r.author || '—') },
    ],
    card: {
      title: (r) => esc(r.title),
      value: (r) => '',
      meta: (r) => (r.tagline ? `<span class="tag">${esc(r.tagline)}</span>` : '') + (r.author ? `<span class="tag">${esc(r.author)}</span>` : ''),
      link: (r) => r.url,
    },
  }),
  // ── 2026-12-21 stock boards (topic 'stock'): all use build-time snapshots (upstream has no CORS or
  // requires special headers, so direct browser fetch isn't possible); fetch-stock-boards.mjs captures on a schedule ──
  stockThs: mountSnapshotPanel({
    id: 'stockThs',
    iconName: 'trending',
    key: 'stock-ths',
    url: STOCK_THS_SNAP_URL,
    rows: flattenStockThs,
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      { label: L('col.title'), field: 'name', cell: (r) => (r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.name)} <span class="tag">${esc(r.code)}</span></a>` : esc(r.name)) },
      { label: L('col.popularity'), num: true, field: 'hot', cell: (r) => (compact(r.hot) ?? '—') },
    ],
    card: {
      title: (r) => `${esc(r.name)} <span class="tag">${esc(r.code)}</span>`,
      value: (r) => `<span class="v-num">${compact(r.hot) ?? '—'}</span> <span class="v-unit">${L('col.popularity')}</span>`,
      meta: (r) => r.concepts.slice(0, 2).map((c) => `<span class="tag">${esc(c)}</span>`).join(''),
      link: (r) => r.url,
    },
  }),
  stockEm: mountSnapshotPanel({
    id: 'stockEm',
    iconName: 'bolt',
    key: 'stock-em',
    url: STOCK_EM_SNAP_URL,
    rows: flattenStockEm,
    cols: stockCols('price', L('col.stockPrice')),
    card: {
      title: (r) => `${esc(r.name)} <span class="tag">${esc(r.code)}</span>`,
      value: (r) => stockDelta(r.changePct),
      meta: (r) => (r.price !== null ? `<span class="tag">¥ ${num(r.price, 2)}</span>` : ''),
      link: (r) => r.url,
    },
  }),
  stockBaiduCn: mountSnapshotPanel({
    id: 'stockBaiduCn',
    iconName: 'monitor',
    key: 'stock-baidu-cn',
    url: STOCK_BAIDU_CN_SNAP_URL,
    rows: (snap) => flattenStockBaidu(snap, 'ab'),
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      { label: L('col.title'), field: 'name', cell: (r) => (r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.name)} <span class="tag">${esc(r.code)}</span></a>` : esc(r.name)) },
      { label: L('col.hot'), num: true, field: 'heat', cell: (r) => (compact(r.heat) ?? '—') },
      { label: L('col.genre'), cls: 'col-2', field: 'blockName', cell: (r) => esc(r.blockName || '—') },
    ],
    card: stockBaiduCard(),
  }),
  // ── 2026-12-23: LHB / limit-up pool / finance flash; all build-time snapshots (same pipeline) ──
  stockLhb: mountSnapshotPanel({
    id: 'stockLhb',
    iconName: 'trophy',
    key: 'stock-lhb',
    url: STOCK_LHB_SNAP_URL,
    rows: flattenStockLhb,
    limit: 50,
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      { label: L('col.title'), field: 'name', cell: (r) => (r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.name)} <span class="tag">${esc(r.code)}</span></a>` : esc(r.name)) },
      { label: L('col.change'), num: true, field: 'changePct', cell: (r) => stockDelta(r.changePct) },
      { label: L('col.netBuy'), num: true, field: 'netBuy', cell: (r) => fmtCny(r.netBuy) },
      { label: L('col.buy'), num: true, cls: 'col-2', field: 'buy', cell: (r) => fmtCny(r.buy) },
      { label: L('col.sell'), num: true, cls: 'col-2', field: 'sell', cell: (r) => fmtCny(r.sell) },
      { label: L('col.reason'), cls: 'col-2', field: 'reason', cell: (r) => esc(r.reason || '—') },
    ],
    card: {
      title: (r) => `${esc(r.name)} <span class="tag">${esc(r.code)}</span>`,
      value: (r) => stockDelta(r.changePct),
      meta: (r) =>
        (r.netBuy !== null ? `<span class="tag">${L('col.netBuy')} ${esc(fmtCny(r.netBuy))}</span>` : '') +
        (r.buy !== null ? `<span class="tag">${L('col.buy')} ${esc(fmtCny(r.buy))}</span>` : '') +
        (r.sell !== null ? `<span class="tag">${L('col.sell')} ${esc(fmtCny(r.sell))}</span>` : '') +
        (r.reason ? `<span class="tag">${esc(r.reason)}</span>` : ''),
      link: (r) => r.url,
    },
  }),
  stockZt: mountSnapshotPanel({
    id: 'stockZt',
    iconName: 'trending',
    key: 'stock-zt',
    url: STOCK_ZT_SNAP_URL,
    rows: flattenStockZt,
    limit: 50,
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      { label: L('col.title'), field: 'name', cell: (r) => (r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.name)} <span class="tag">${esc(r.code)}</span></a>` : esc(r.name)) },
      { label: L('col.change'), num: true, field: 'changePct', cell: (r) => stockDelta(r.changePct) },
      { label: L('col.limitUp'), num: true, field: 'limitUp', cell: (r) => (r.limitUp !== null ? String(r.limitUp) : '—') },
      { label: L('col.industry'), cls: 'col-2', field: 'industry', cell: (r) => esc(r.industry || '—') },
      { label: L('col.sealTime'), cls: 'col-2', field: 'sealTime', cell: (r) => esc(r.sealTime || '—') },
    ],
    card: {
      title: (r) => `${esc(r.name)} <span class="tag">${esc(r.code)}</span>`,
      value: (r) => stockDelta(r.changePct),
      meta: (r) =>
        (r.limitUp !== null ? `<span class="tag">${esc(String(r.limitUp))} ${L('col.limitUp')}</span>` : '') +
        (r.industry ? `<span class="tag">${esc(r.industry)}</span>` : '') +
        (r.sealTime ? `<span class="tag">${L('col.sealTime')} ${esc(r.sealTime)}</span>` : ''),
      link: (r) => r.url,
    },
  }),
  financeFlash: mountSnapshotPanel({
    id: 'financeFlash',
    iconName: 'bolt',
    key: 'finance-flash',
    url: FINANCE_FLASH_SNAP_URL,
    rows: flattenFinanceFlash,
    limit: 50,
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      { label: L('col.title'), field: 'title', cell: (r) => `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a>` },
      { label: L('col.source'), cls: 'col-2', field: 'source', cell: (r) => `<span class="tag">${esc(r.source)}</span>` },
      { label: L('col.time'), cls: 'col-2', field: 'time', cell: (r) => (Number.isFinite(Date.parse(r.time)) ? fmtStamp(Date.parse(r.time)) : esc(r.time || '—')) },
    ],
    card: {
      title: (r) => esc(r.title),
      value: (r) => `<span class="v-num">${Number.isFinite(Date.parse(r.time)) ? fmtStamp(Date.parse(r.time)) : '—'}</span>`,
      meta: (r) =>
        (r.source ? `<span class="tag">${esc(r.source)}</span>` : '') +
        (r.summary ? `<span class="tag">${esc(r.summary)}</span>` : ''),
      link: (r) => r.url,
    },
  }),
  // ── 2026-12-23 extended finance boards: fund flows / global indices / commodities+FX / funds / news / rates ──
  stockIndustryFlow: mountSnapshotPanel({
    id: 'stockIndustryFlow',
    iconName: 'database',
    key: 'stock-industry-flow',
    url: STOCK_INDUSTRY_FLOW_SNAP_URL,
    rows: flattenThsFundFlow,
    limit: 50,
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      { label: L('col.title'), field: 'name', cell: (r) => esc(r.name) },
      { label: L('col.change'), num: true, field: 'changePct', cell: (r) => stockDelta(r.changePct) },
      { label: L('col.index'), num: true, cls: 'col-2', field: 'index', cell: (r) => num(r.index, 2) ?? '—' },
      { label: L('col.inflow'), num: true, cls: 'col-2', field: 'inflow', cell: (r) => (r.inflow !== null ? `${num(r.inflow, 2)}亿` : '—') },
      { label: L('col.outflow'), num: true, cls: 'col-2', field: 'outflow', cell: (r) => (r.outflow !== null ? `${num(r.outflow, 2)}亿` : '—') },
      { label: L('col.netAmount'), num: true, field: 'net', cell: (r) => fmtYi(r.net) },
      { label: L('col.companies'), num: true, cls: 'col-2', field: 'companies', cell: (r) => (r.companies !== null ? String(r.companies) : '—') },
      { label: L('col.leader'), cls: 'col-2', field: 'leader', cell: (r) => esc(r.leader || '—') },
      { label: L('col.leaderChange'), num: true, cls: 'col-2', field: 'leaderChangePct', cell: (r) => stockDelta(r.leaderChangePct) },
    ],
    card: {
      title: (r) => esc(r.name),
      value: (r) => stockDelta(r.changePct),
      meta: (r) =>
        (r.net !== null ? `<span class="tag">${L('col.netAmount')} ${esc(fmtYi(r.net))}</span>` : '') +
        (r.inflow !== null ? `<span class="tag">${L('col.inflow')} ${esc(num(r.inflow, 2))}亿</span>` : '') +
        (r.outflow !== null ? `<span class="tag">${L('col.outflow')} ${esc(num(r.outflow, 2))}亿</span>` : '') +
        (r.leader ? `<span class="tag">${L('col.leader')} ${esc(r.leader)}${r.leaderChangePct !== null ? ` ${esc((r.leaderChangePct > 0 ? '+' : '') + num(r.leaderChangePct, 2))}%` : ''}</span>` : ''),
    },
  }),
  stockConceptFlow: mountSnapshotPanel({
    id: 'stockConceptFlow',
    iconName: 'layers',
    key: 'stock-concept-flow',
    url: STOCK_CONCEPT_FLOW_SNAP_URL,
    rows: flattenThsFundFlow,
    limit: 50,
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      { label: L('col.title'), field: 'name', cell: (r) => esc(r.name) },
      { label: L('col.change'), num: true, field: 'changePct', cell: (r) => stockDelta(r.changePct) },
      { label: L('col.index'), num: true, cls: 'col-2', field: 'index', cell: (r) => num(r.index, 2) ?? '—' },
      { label: L('col.inflow'), num: true, cls: 'col-2', field: 'inflow', cell: (r) => (r.inflow !== null ? `${num(r.inflow, 2)}亿` : '—') },
      { label: L('col.outflow'), num: true, cls: 'col-2', field: 'outflow', cell: (r) => (r.outflow !== null ? `${num(r.outflow, 2)}亿` : '—') },
      { label: L('col.netAmount'), num: true, field: 'net', cell: (r) => fmtYi(r.net) },
      { label: L('col.companies'), num: true, cls: 'col-2', field: 'companies', cell: (r) => (r.companies !== null ? String(r.companies) : '—') },
      { label: L('col.leader'), cls: 'col-2', field: 'leader', cell: (r) => esc(r.leader || '—') },
      { label: L('col.leaderChange'), num: true, cls: 'col-2', field: 'leaderChangePct', cell: (r) => stockDelta(r.leaderChangePct) },
    ],
    card: {
      title: (r) => esc(r.name),
      value: (r) => stockDelta(r.changePct),
      meta: (r) =>
        (r.net !== null ? `<span class="tag">${L('col.netAmount')} ${esc(fmtYi(r.net))}</span>` : '') +
        (r.inflow !== null ? `<span class="tag">${L('col.inflow')} ${esc(num(r.inflow, 2))}亿</span>` : '') +
        (r.outflow !== null ? `<span class="tag">${L('col.outflow')} ${esc(num(r.outflow, 2))}亿</span>` : '') +
        (r.leader ? `<span class="tag">${L('col.leader')} ${esc(r.leader)}${r.leaderChangePct !== null ? ` ${esc((r.leaderChangePct > 0 ? '+' : '') + num(r.leaderChangePct, 2))}%` : ''}</span>` : ''),
    },
  }),
  globalIndices: mountSnapshotPanel({
    id: 'globalIndices',
    iconName: 'trending',
    key: 'global-indices',
    url: GLOBAL_INDICES_SNAP_URL,
    rows: flattenMarketQuotes,
    limit: 30,
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      { label: L('col.title'), field: 'name', cell: (r) => esc(r.name) },
      { label: L('col.change'), num: true, field: 'changePct', cell: (r) => stockDelta(r.changePct) },
      { label: L('col.last'), num: true, cls: 'col-2', field: 'price', cell: (r) => num(r.price, r.price !== null && Math.abs(r.price) < 10 ? 3 : 2) ?? '—' },
    ],
    card: {
      title: (r) => `${esc(r.name)} <span class="tag">${esc(r.code)}</span>`,
      value: (r) => stockDelta(r.changePct),
      meta: (r) => (r.price !== null ? `<span class="tag">${L('col.last')} ${num(r.price, Math.abs(r.price) < 10 ? 3 : 2)}</span>` : ''),
    },
  }),
  commoditiesFx: mountSnapshotPanel({
    id: 'commoditiesFx',
    iconName: 'box',
    key: 'commodities-fx',
    url: COMMODITIES_FX_SNAP_URL,
    rows: flattenMarketQuotes,
    limit: 30,
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      { label: L('col.title'), field: 'name', cell: (r) => esc(r.name) },
      { label: L('col.change'), num: true, field: 'changePct', cell: (r) => stockDelta(r.changePct) },
      { label: L('col.last'), num: true, cls: 'col-2', field: 'price', cell: (r) => num(r.price, r.price !== null && Math.abs(r.price) < 10 ? 3 : 2) ?? '—' },
    ],
    card: {
      title: (r) => `${esc(r.name)} <span class="tag">${esc(r.code)}</span>`,
      value: (r) => stockDelta(r.changePct),
      meta: (r) => (r.price !== null ? `<span class="tag">${L('col.last')} ${num(r.price, Math.abs(r.price) < 10 ? 3 : 2)}</span>` : ''),
    },
  }),
  fundEtf: mountSnapshotPanel({
    id: 'fundEtf',
    iconName: 'star',
    key: 'fund-etf',
    url: FUND_ETF_SNAP_URL,
    rows: flattenFundEtf,
    limit: 50,
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      { label: L('col.title'), field: 'name', cell: (r) => esc(r.name) },
      { label: L('col.nav'), num: true, field: 'nav', cell: (r) => num(r.nav, 4) ?? '—' },
      { label: L('col.change'), num: true, field: 'dailyPct', cell: (r) => stockDelta(r.dailyPct) },
      { label: L('col.return1y'), num: true, cls: 'col-2', field: 'return1y', cell: (r) => (r.return1y !== null ? `${r.return1y > 0 ? '+' : ''}${num(r.return1y, 2)}%` : '—') },
    ],
    card: {
      title: (r) => `${esc(r.name)} <span class="tag">${esc(r.code)}</span>`,
      value: (r) => stockDelta(r.dailyPct),
      meta: (r) =>
        (r.nav !== null ? `<span class="tag">${L('col.nav')} ${num(r.nav, 4)}</span>` : '') +
        (r.return1y !== null ? `<span class="tag">${L('col.return1y')} ${r.return1y > 0 ? '+' : ''}${num(r.return1y, 2)}%</span>` : ''),
      link: (r) => r.url,
    },
  }),
  financeNews: mountSnapshotPanel({
    id: 'financeNews',
    iconName: 'file',
    key: 'finance-news',
    url: FINANCE_NEWS_SNAP_URL,
    rows: flattenFinanceNews,
    limit: 30,
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      { label: L('col.title'), field: 'title', cell: (r) => `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a>` },
      { label: L('col.source'), cls: 'col-2', field: 'source', cell: (r) => `<span class="tag">${esc(r.source)}</span>` },
      { label: L('col.time'), cls: 'col-2', field: 'time', cell: (r) => (Number.isFinite(Date.parse(r.time)) ? fmtStamp(Date.parse(r.time)) : esc(r.time || '—')) },
    ],
    card: {
      title: (r) => esc(r.title),
      value: (r) => `<span class="v-num">${Number.isFinite(Date.parse(r.time)) ? fmtStamp(Date.parse(r.time)) : '—'}</span>`,
      meta: (r) =>
        (r.source ? `<span class="tag">${esc(r.source)}</span>` : '') +
        (r.summary ? `<span class="tag">${esc(r.summary)}</span>` : ''),
      link: (r) => r.url,
    },
  }),
  rates: mountSnapshotPanel({
    id: 'rates',
    iconName: 'monitor',
    key: 'rates',
    url: RATES_SNAP_URL,
    rows: flattenRates,
    limit: 20,
    cols: [
      { label: '#', sortable: false, cell: (r) => rankBadge(r.__rank) },
      { label: L('col.term'), field: 'term', cell: (r) => esc(r.term) },
      { label: L('col.ratePct'), num: true, field: 'rate', cell: (r) => `${num(r.rate, 4) ?? '—'}%` },
      { label: L('col.changeBp'), num: true, cls: 'col-2', field: 'changeBp', cell: (r) => rateDelta(r.changeBp) },
      { label: L('col.date'), cls: 'col-2', field: 'date', cell: (r) => esc(r.date || '—') },
    ],
    card: {
      title: (r) => `${esc(r.term)} <span class="tag">${L('col.term')}</span>`,
      value: (r) => `<span class="v-num">${num(r.rate, 4) ?? '—'}%</span>`,
      meta: (r) =>
        (r.date ? `<span class="tag">${esc(r.date)}</span>` : '') +
        (r.changeBp !== null ? rateDelta(r.changeBp) : ''),
    },
  }),
};

/**
 * Start panels one by one (not awaiting each other): the slowest source shouldn't block the fastest.
 *
 * The flat page separates "build scaffolding" from "fetch data": all scaffolding is built synchronously first (zero network),
 * and **only the default selected one** fetches. After the left/right split the right column shows only one board
 * (2026-10-20), so other panels don't need data until selected -- there is no more
 * "fetch when scrolled into viewport" observer here (that was a product of the "39 panels spread over one page" era):
 * selecting one fetches it; scrolling always happens inside the same panel.
 *
 * Heavy panels still deserve lazy loading today (models.dev 4.8MB, SWE-bench 4MB, eval board 46 pages):
 * a visitor usually views only one or two boards, and only the selected one pays that cost.
 */
function startAll() {
  // The panel named by the page doesn't exist → report it plainly, don't render a blank page.
  // Getting here only means the page wrote a wrong id or an id changed (`SITE_FILES` / nav / data-board must change together)
  if (!wantedIds.length) {
    panelsRoot.innerHTML =
      `<section class="panel"><p class="panel-status err">` +
      `${esc(L('err.unknownBoard', { id: requestedBoard }))}</p></section>`;
    return;
  }
  // 1) Build scaffolding: synchronous, no network. The panel's icon and title are immediately visible, so the page has shape.
  for (const id of wantedIds) ensurePanel(shellMeta(id));
  // 2) Trigger loading: the single-panel page loads all (only one); the flat page loads only **the default selected one**
  //    (on page entry you view only one board), and the rest are started by wireFilters when selected in the index strip.
  if (SINGLE_BOARD) {
    for (const id of wantedIds) startLoader(id);
  } else {
    applyFilter();
    // Since 2026-10-19 default is no selection (daily view): preload no panels; wireFilters starts them when selected.
    if (filter.board !== '*') startLoader(filter.board);
  }
}

/** Panel ids whose loader has already run (used at refresh time to decide "rerun in place" vs "hand back to the observer") */
const loaded = new Set();
/** Panel ids currently being fetched -- prevents "observer + deep link" from starting the same panel twice */
const inflight = new Set();

/** Run one panel's loader; on error **draw into that panel itself** (don't silently vanish) */
function startLoader(id) {
  if (inflight.has(id)) return; // Don't start the same load twice
  inflight.add(id);
  loaded.add(id);
  Promise.resolve()
    .then(() => BOARD_LOADERS[id]())
    .catch((e) => {
      // Fallback: an error in constructing the panel itself must also be visible. The scaffolding is already in the DOM, so write the error into it;
      // in the unlikely case there's no scaffolding at all, **via attachPanel** add one -- don't appendChild directly,
      // that's exactly the "two panels with the same id" bug this site fixed (see attachPanel's comment).
      let el = panelsRoot.querySelector(`#panel-${id}`);
      if (!el) {
        el = document.createElement('section');
        el.className = 'panel';
        el.id = `panel-${id}`;
        attachPanel(rootFor(id), el, id);
      }
      el.innerHTML = `<p class="panel-status err">${L('err.init', { msg: esc(e.message) })}</p>`;
    })
    .finally(() => inflight.delete(id));
}

/**
 * The flat page's interaction bus: the category bar (index strip)'s "view only this one".
 *
 * Clicking a board in the index strip = **view only that one**; clicking the same chip again = **deselect**,
 * landing on the "daily view" (a random quote + this day in history, with images).
 * 2026-10-20 per owner request: **on page entry, "Weibo hot searches" is selected by default** (if it exists, view it first;
 * the quote only appears when "nothing is selected"). Panel scaffolding always stays in the DOM (switching only toggles display,
 * never destroys/rebuilds), and the right column always has just one block -- exactly the shape the split layout wants.
 */
export function initialBoard(_ids) {
  // Priority (2026-10-21): if the URL hash names one, use it (refresh/share both return to the same board),
  // if not named → default selected is Weibo hot searches (2026-10-20 semantics unchanged).
  // Node test environments have no location -- always take the default; signature kept (tests and call sites unchanged).
  if (typeof location === 'undefined') return 'weibo';
  const fromHash = boardFromHash(location.hash);
  return fromHash ?? 'weibo';
}

/**
 * URL hash → board selection state (**pure function**, exported for tests).
 *   - `#weibo` / `weibo` → 'weibo' (a valid panel id, select it directly);
 *   - `#daily` → '*' (daily view: quote + this day in history);
 *   - `#panel-weibo` → 'weibo' (old-style deep-link prefix, backward compatible);
 *   - empty / unrecognized → null (the caller falls back to the default board -- no guessing, no forcing).
 * Why the hash uses a **bare panel id** rather than `#panel-<id>`: the DOM already has elements with id="panel-<id>",
 * and a prefixed hash makes the browser jump to align with it at load time; a bare id matches no
 * element, leaving positioning entirely to the selection logic.
 */
export function boardFromHash(raw, ids = BOARD_IDS) {
  const h = String(raw ?? '').replace(/^#/, '').trim();
  if (!h) return null;
  if (h === 'daily') return '*';
  const bare = h.startsWith('panel-') ? h.slice(6) : h;
  return ids.includes(bare) ? bare : null;
}

/** Write the current selection state into the URL hash (replaceState: no scroll, no history entry).
 *  The daily view writes `#daily` (there really is id="daily" in the page, but replaceState doesn't trigger scrolling). */
function syncHash(board) {
  if (typeof history === 'undefined' || typeof location === 'undefined') return;
  const want = board === '*' ? '#daily' : `#${board}`;
  if (location.hash === want) return;
  history.replaceState(null, '', want);
}

const filter = { board: initialBoard(wantedIds) };

/** Whether a board should be shown after narrowing -- extracted as a pure function for testing (no DOM) */
export function boardVisible(id, f) {
  if (!BOARD_TAGS[id]) return false;
  // A board was clicked → only it remains (`*` / absent means all)
  if (f.board && f.board !== '*' && f.board !== id) return false;
  return true;
}

function applyFilter() {
  for (const el of panelsRoot.querySelectorAll('.panel')) {
    const id = el.id.replace(/^panel-/, '');
    el.hidden = !boardVisible(id, filter);
  }
  // Empty topic sections are hidden entirely: leaving an empty heading would make people think "this section is broken"
  for (const sec of document.querySelectorAll('.topic')) {
    const anyShown = [...sec.querySelectorAll('.panel')].some((p) => !p.hidden);
    sec.hidden = !anyShown;
  }
  // The right column holds only one panel at a time: the selection's "narrowing" went from "only one block left in the waterfall" to **the norm**.
  // `site.css`'s `#panels.is-single` is therefore the default shape of the split layout's right column (fixed width, centered).
  panelsRoot.classList.toggle('is-single', filter.board !== '*');
  // ★ Daily view: unselected ('*') = hide all panels, show #daily (quote + this day in history);
  //   selecting any board = the reverse. On page entry Weibo hot searches is selected by default, so the daily view is the landing spot that appears only on "deselect"
  //   that appears only then. The single-panel page (SINGLE_BOARD) has no #daily, so it skips this.
  const dailyEl = typeof document !== 'undefined' ? document.getElementById('daily') : null;
  if (dailyEl && !SINGLE_BOARD) {
    const showDaily = filter.board === '*';
    dailyEl.hidden = !showDaily;
    panelsRoot.hidden = showDaily;
    if (showDaily) mountDaily();
  }
  // Index-strip chips: mark the current selection (not only by color; also aria-pressed).
  // The default state is "Weibo hot searches selected", so on page entry one chip is already on.
  for (const b of document.querySelectorAll('[data-jump]')) {
    const on = filter.board === b.getAttribute('data-jump');
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  // ★ Collapsed-state button copy: the selected chip's name; when unselected (daily view) fall back to guidance copy, never an empty string
  //   (an empty string would collapse the button to just an arrow, looking broken on desktop/mobile).
  const curName = document.querySelector('.idx-current .cur-name');
  if (curName) {
    const onChip = document.querySelector('.idx-chip.on');
    const isEn = document.documentElement.lang === 'en';
    curName.textContent = onChip
      ? onChip.textContent.trim()
      : isEn ? 'Daily picks · select a board' : '每日精选 · 请选择一个榜单';
  }

  // Selection state is written into the URL (2026-10-21): refreshing/sharing the link returns to the current board.
  // Daily view → #daily; a board → #<id>. replaceState creates no history entry and doesn't scroll.
  syncHash(filter.board);
}

/* ================================================================== */
/* Daily view (2026-10-19): the default landing spot when no board is selected                     */
/*  · Quote -- static quotes.json (one group for zh/en; pick one at random on page entry;   */
/*   "another quote" redraws in place without refetching the file)                                  */
/*  · This day in history -- onthisday(-en).json build-time snapshot (captured via Wikipedia REST,  */
/*   since browser fetch can't set the UA wikimedia requires; only the snapshot path works)       */
/* ================================================================== */

let dailyMounted = false;

function fmtDateStr(iso) {
  // "2026-10-20" → "October 20" (the en page can keep ISO as-is; simple, no dependency)
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return iso || '';
  return document.documentElement.lang === 'en' ? `${m[2]}/${m[3]}` : `${Number(m[2])} 月 ${Number(m[3])} 日`;
}

async function mountDaily() {
  const root = document.getElementById('daily');
  if (!root) return;
  const q = (sel) => root.querySelector(sel);

  // ---- Quotes ----
  q('[data-daily-quote-title]').textContent = L('daily.quoteTitle');
  q('[data-daily-next]').textContent = L('daily.next');
  const nextBtn = q('[data-daily-next]');
  const renderQuote = () => {
    try {
      // quotes.json looks like {zh: [[text, author], ...], en: [[text, author], ...]}
      const lang = document.documentElement.lang === 'en' ? 'en' : 'zh';
      const pick = (QUOTES[lang] || QUOTES.zh);
      const [text, author] = pick[Math.floor(Math.random() * pick.length)] || ['', ''];
      q('[data-daily-quote]').textContent = text;
      q('[data-daily-author]').textContent = author ? `—— ${author}` : '';
    } catch { /* A missing quote doesn't affect the history card */ }
  };
  renderQuote();
  if (!nextBtn.dataset.wired) {
    nextBtn.dataset.wired = '1';
    nextBtn.addEventListener('click', renderQuote);
  }

  // ---- This day in history ----
  q('[data-daily-history-title]').textContent = L('daily.historyTitle');
  const grid = q('[data-daily-grid]');
  if (dailyMounted) return; // The history card only needs to render once (snapshot content never changes)
  dailyMounted = true;
  try {
    const lang = document.documentElement.lang === 'en' ? 'en' : 'zh';
    const file = lang === 'en' ? './data/onthisday-en.json' : './data/onthisday.json';
    const snap = await cachedJson(`daily-onthisday-${lang}`, new URL(file, import.meta.url).href, { ttl: 6 * 3600 * 1000 });
    q('[data-daily-note]').textContent = L('daily.historyNote', { date: fmtDateStr(snap?.date) });
    const events = (snap?.events || []).slice(0, 8);
    grid.innerHTML = events.map((e) => `
      <a class="daily-card" href="${esc(e.link || '#')}" target="_blank" rel="noopener noreferrer">
        ${e.thumb ? `<img class="daily-card-img" src="${esc(e.thumb)}" alt="${esc(e.thumbTitle || '')}" loading="lazy" decoding="async">` : ''}
        <div class="daily-card-body">
          <span class="daily-card-year">${esc(String(e.year ?? ''))}</span>
          <p class="daily-card-text">${esc(e.text)}</p>
        </div>
      </a>`).join('');
  } catch (e) {
    q('[data-daily-note]').textContent = L('daily.empty');
  }
}

function wireMobileIndex() {
  const idx = document.getElementById('board-index');
  if (!idx || idx.querySelector('.idx-current')) return;
  const isEn = document.documentElement.lang === 'en';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'idx-current';
  btn.setAttribute('aria-expanded', 'false');
  // Copy syncs with applyFilter(); here we only provide the skeleton (current name + arrow).
  btn.innerHTML =
    '<span class="cur-label"><span class="cur-name"></span></span>' +
    '<svg class="cur-arrow" viewBox="0 0 24 24" width="18" height="18" fill="none" ' +
    'stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
    'stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"></path></svg>';
  // Fallback copy (applyFilter's first pass overwrites it with the actually selected chip; default selected is "Weibo hot searches",
  // so under normal conditions this fallback is visible only in the very brief startup window)
  btn.querySelector('.cur-name').textContent = isEn ? 'Daily picks · select a board' : '每日精选 · 请选择一个榜单';
  idx.prepend(btn);
  // ★ The injection happens after applyFilter's first pass (wireFilters runs only after startAll),
  //   so sync once immediately here; otherwise the button stays on the fallback copy until the next switch.
  const onChip = idx.querySelector('.idx-chip.on');
  if (onChip) btn.querySelector('.cur-name').textContent = onChip.textContent.trim();
  btn.addEventListener('click', () => {
    const open = idx.classList.toggle('idx-open');
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  // Click anywhere outside the panel to collapse it (the panel is sticky and overlays content; give an explicit way out)
  document.addEventListener('click', (e) => {
    if (!idx.classList.contains('idx-open')) return;
    if (e.target.closest('#board-index')) return;
    idx.classList.remove('idx-open');
    btn.setAttribute('aria-expanded', 'false');
  });
}

/**
 * Collapse state of top-level categories (2026-10-22): a set of topic slugs in localStorage.
 * Collapsing is the reader's own preference and should persist across refreshes -- stored in localStorage
 * (sessionStorage is lost when the browser closes, so "I collapsed it!" would keep failing).
 */
const IDX_COLLAPSE_KEY = 'trend-idx-collapsed';

function readCollapsedTopics() {
  try {
    const v = JSON.parse(localStorage.getItem(IDX_COLLAPSE_KEY) || '[]');
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeCollapsedTopics(set) {
  try {
    localStorage.setItem(IDX_COLLAPSE_KEY, JSON.stringify([...set]));
  } catch {
    /* If it can't be stored, so be it: this click still takes effect, it just won't persist across refreshes */
  }
}

/** Apply collapse state to the DOM (class controls show/hide, aria-expanded for screen readers) */
function applyCollapse() {
  const set = readCollapsedTopics();
  for (const g of document.querySelectorAll('.idx-group[data-topic]')) {
    const collapsed = set.has(g.getAttribute('data-topic'));
    g.classList.toggle('collapsed', collapsed);
    const btn = g.querySelector('[data-idx-toggle]');
    if (btn) btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  }
}

function wireFilters() {
  // ★ Mobile collapsed index (≤560px, same-named block in site.css): with 39 chips, one screen of horizontal scrolling shows only 2,
  // so it becomes "current-board button + expand panel". The button and interaction are injected here; CSS hides it entirely on desktop
  // via display:none, so wide-screen behavior is completely unchanged.
  wireMobileIndex();

  // Top-level category collapse: apply state once (to persist across refresh), then bind group-header clicks
  applyCollapse();
  document.addEventListener('click', (e) => {
    const head = e.target.closest?.('[data-idx-toggle]');
    if (!head) return;
    const group = head.closest('.idx-group');
    const topic = group?.getAttribute('data-topic');
    if (!topic) return;
    const set = readCollapsedTopics();
    if (set.has(topic)) set.delete(topic); else set.add(topic);
    writeCollapsedTopics(set);
    applyCollapse();
  });

  // ★ Bound on `document`, not `panelsRoot`: **the index strip is a sibling of `#panels`** (placed before it at build time),
  //   not a child of it -- bound on `panelsRoot`, clicking chips in the index strip
  //   would never bubble there. This defect produces no page error, only "clicking does nothing".
  document.addEventListener('click', (e) => {
    const chip = e.target.closest?.('[data-jump]');
    if (!chip) return;

    // Index strip: click a board = view only that one; click again = **deselect** (lands on the daily view).
    const id = chip.getAttribute('data-jump');
    filter.board = filter.board === id ? '*' : id;
    applyFilter();
    // ★ Mobile/tablet: after choosing, collapse the index panel (the expanded panel is only a transient state).
    document.getElementById('board-index')?.classList.remove('idx-open');
    document.querySelector('.idx-current')?.setAttribute('aria-expanded', 'false');
    // The right column switched to another board: fetch its data. **Don't scroll the page** -- on wide screens the category bar is
    // a fixed left column with the right column beside it; switching boards the page is already at the top, and scrolling would make people
    // think they "jumped pages". The panel's own loading state explains itself (scaffolding → data).
    if (filter.board !== '*') {
      // The category bar scrolls internally when 39 boards don't fit: scroll the selected chip into view.
      // ★ Compute `scrollTop` by hand instead of using `scrollIntoView` -- the latter also scrolls the **page**
      //   itself (measured: on wide screens one click shifts the page down 52px, looking like a "page jump").
      //   Here only that bar's scroll position changes; the page doesn't budge.
      //   ★ Scroll target (2026-10-20 evening): after the PC category bar became equal-height, internal scrolling moved from
      //   `.board-index` to `.idx-groups` -- scroll whatever actually overflows vertically
      //   (≤560 the expanded panel scrolls .idx-groups, PC also scrolls .idx-groups, and the horizontal strip, having no
      //   vertical scroll, lands on .board-index, where calling scrollTop is a harmless no-op).
      revealSelectedChip();
      if (!loaded.has(filter.board)) startLoader(filter.board);
    }
  });

  // ── hash change → switch board accordingly (2026-10-21) ──
  // Everything we write is replaceState (doesn't fire hashchange), so this only happens from "manually editing the URL /
  // back-forward". An invalid hash does nothing (keeps current); the same as current also does nothing (prevents re-entry).
  window.addEventListener('hashchange', () => {
    const b = boardFromHash(location.hash);
    if (b === null || b === filter.board) return;
    filter.board = b;
    applyFilter();
    if (b !== '*' && !loaded.has(b)) startLoader(b);
  });
}

/** Scroll the currently selected chip into the category bar's visible area (PC: internal bar scroll; mobile: not needed when the panel is collapsed). */
function revealSelectedChip() {
  const chip = document.querySelector('.idx-chip.on');
  const idxEl = document.getElementById('board-index');
  if (!chip || !idxEl) return;
  const groupsEl = idxEl.querySelector('.idx-groups');
  // Scroll whatever actually overflows vertically (PC: .idx-groups; the horizontal strip, having no vertical scroll, is a no-op)
  const scEl = groupsEl && groupsEl.scrollHeight > groupsEl.clientHeight + 1 ? groupsEl : idxEl;
  const cr = chip.getBoundingClientRect();
  const ir = scEl.getBoundingClientRect();
  if (cr.top < ir.top) scEl.scrollTop -= ir.top - cr.top - 8;
  else if (cr.bottom > ir.bottom) scEl.scrollTop += cr.bottom - ir.bottom + 8;
}

/**
 * The "refresh" on each topic heading's right was removed per owner request (2026-10-20): snapshots are refreshed by a scheduled job
 * every 2 hours, and the page no longer offers a "refetch" entry -- nothing is bound to clicks here anymore.
 */

if (panelsRoot) {
  startAll();
  wireFilters();
}
