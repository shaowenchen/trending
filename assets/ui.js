/**
 * Shared site UI helpers: inline SVG icons.
 *
 * (There used to be a theme switcher here -- system/light/dark tri-state plus a
 *  header button. The button was removed per owner request on 2026-09-23: the
 *  site colors now **follow the system only**, driven directly by CSS
 *  prefers-color-scheme with no JS involved, so there is no "white flash before
 *  dark" flicker.)
 *
 * ## Why icons are SVG instead of emoji
 * Emoji glyphs are decided by the **operating system** -- the same 🔥 renders
 * completely differently on Windows (Segoe UI Emoji), Android (Noto), and iOS
 * (Apple Color Emoji). For a site that wants "consistent everywhere", that is a
 * defect rather than a style difference: panel icons on mobile would look like a
 * different thing from desktop.
 * Inline SVG uses `currentColor`, so it **automatically follows the theme** and
 * needs no extra request.
 *
 * ## Why every icon uses a single path
 * The site has zero dependencies and does not pull in an icon library; these
 * shapes are simple (circles, lines, arrows), so one path is enough.
 * `fill: none` + `stroke: currentColor` outline style stays clear in both light
 * and dark themes with no second set of shapes.
 */

/**
 * Icon table. viewBox is a uniform 24x24, stroke 2px (visual weight matching
 * mainstream icon sets).
 * Each icon is `{ label, path }`: label is used for accessible text (so screen
 * readers can announce the name).
 */
export const ICONS = {
  // Tag (Tags entry in the header, source/category markers on cards)
  tag: {
    label: '标签',
    path: '<path d="M3 12V5a2 2 0 012-2h7l8 8-9 9-8-8z"/><circle cx="8" cy="8" r="1.4"/>',
  },
  // Trending up (currently popular)
  trending: {
    label: '趋势上行',
    path: '<path d="M3 17l6-6 4 4 8-8"/><path d="M21 7h-5"/><path d="M21 7v5"/>',
  },
  // Heart (most liked)
  heart: {
    label: '喜欢',
    path: '<path d="M12 20s-7-4.35-7-9a4 4 0 017-2.65A4 4 0 0119 11c0 4.65-7 9-7 9z"/>',
  },
  // Download (most downloaded)
  download: {
    label: '下载',
    path: '<path d="M12 3v12"/><path d="M7 11l5 5 5-5"/><path d="M4 20h16"/>',
  },
  // Trophy (eval leaderboard)
  trophy: {
    label: '评测榜',
    path: '<path d="M8 4h8v5a4 4 0 01-8 0V4z"/><path d="M8 5H5v2a3 3 0 003 3"/><path d="M16 5h3v2a3 3 0 01-3 3"/><path d="M12 13v4"/><path d="M9 20h6"/><path d="M10 20v-3h4v3"/>',
  },
  // Code (coding ability board)
  code: {
    label: '编程能力',
    path: '<path d="M9 8l-4 4 4 4"/><path d="M15 8l4 4-4 4"/>',
  },
  // Database (no server / data source)
  database: {
    label: '数据',
    path: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.66 3.13 3 7 3s7-1.34 7-3V6"/><path d="M5 12v6c0 1.66 3.13 3 7 3s7-1.34 7-3v-6"/>',
  },
  // Bolt (real-time)
  bolt: {
    label: '实时',
    path: '<path d="M13 3L5 14h6l-1 7 8-11h-6l1-7z"/>',
  },
  // Light: sun
  sun: {
    label: '亮色',
    path: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  },
  // Dark: moon
  moon: {
    label: '暗色',
    path: '<path d="M21 13.2A8.5 8.5 0 1110.8 3a6.6 6.6 0 0010.2 10.2z"/>',
  },
  // Follow system: monitor
  monitor: {
    label: '跟随系统',
    path: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  },
  // App / demo (Spaces)
  cube: {
    label: '应用',
    path: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M12 12l8-4.5"/><path d="M12 12v9"/><path d="M12 12L4 7.5"/>',
  },
  // Dataset (stack)
  layers: {
    label: '数据集',
    path: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/>',
  },
  // Paper (document)
  file: {
    label: '论文',
    path: '<path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8l-5-5z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h4"/>',
  },
  // Star (GitHub project)
  star: {
    label: '星标',
    path: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9L12 3.5z"/>',
  },
  // Release (box)
  box: {
    label: '发布',
    path: '<path d="M3 7l9-4 9 4v10l-9 4-9-4V7z"/><path d="M3 7l9 4 9-4"/><path d="M12 11v10"/>',
  },
  // Refresh
  refresh: {
    label: '刷新',
    path: '<path d="M20 11a8 8 0 10-2.3 5.7"/><path d="M20 5v6h-6"/>',
  },
  // Language switch (globe)
  globe: {
    label: '切换语言',
    path: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 010 18a14 14 0 010-18z"/>',
  },
};

/** Render an icon as an inline SVG string. `cls` adds an extra CSS class. */
export function icon(name, cls = '') {
  const it = ICONS[name];
  if (!it) throw new Error(`未知图标：${name}`);
  return (
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ` +
    `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"` +
    `${cls ? ` class="${cls}"` : ''}>${it.path}</svg>`
  );
}

/**
 * Replace all `[data-icon]` placeholders on the page with real SVG.
 *
 * Why "placeholder + fill-in" instead of hard-coding SVG in the HTML:
 * there is only one icon definition (this file); copying paths into the HTML
 * again would mean a second place to keep in sync when changing an icon -- and
 * a missed spot only shows up as "the icon on some page did not change", which
 * is hard to notice. `data-icon="name"` guarantees this is the single source.
 */
export function injectIcons(root = document) {
  let n = 0;
  for (const el of root.querySelectorAll('[data-icon]')) {
    const name = el.getAttribute('data-icon');
    if (!ICONS[name]) continue;
    // Insert at the beginning, keeping any existing .sr-only text for screen readers
    el.insertAdjacentHTML('afterbegin', icon(name));
    n += 1;
  }
  return n;
}

/* Self-binding: wire up whatever is on the page.
 * Why do this automatically at the end of the module instead of writing an init
 * script on each page: a missed spot results in "the button looks like a button
 * but clicking does nothing" -- silent breakage is the hardest to notice.
 * Check the environment before touching document at top level so importing this
 * module in Node for tests does not crash. */
if (typeof document !== 'undefined') {
  injectIcons();
}
