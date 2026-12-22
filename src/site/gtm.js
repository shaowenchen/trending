/**
 * Google Tag Manager container — the **single source of truth**, same approach as the brand name (`src/site/brand.js`).
 *
 * ## Why both the ID and the snippet go through a placeholder
 * The pages are **hand-written static files**; writing the container ID in
 * directly would copy that value into four pages: changing the container means
 * editing every spot by hand, and missing one produces "this page is tracked,
 * that one is not" — and missing tracking **does not error**, the report is just
 * shorter, so nobody notices right away.
 *
 * So the pages contain `{{GTM}}` (the container script in head) and
 * `{{GTM_NOSCRIPT}}` (an iframe at the top of `<body>` for visitors with JS
 * disabled, the position Google requires), both resolved together by
 * `scripts/build-site.mjs` at build time.
 *
 * The benefit is a **free gate**: the existing assertion "no `{{…}}` placeholder
 * may remain in published output" (`site.test.js`) automatically catches pages
 * missing a resolution — no separate GTM check needed.
 *
 * ## Why two placeholders
 * The two snippets Google gives belong in different places: the script goes in
 * `<head>` (as early as possible, before page paint), and the `noscript` iframe
 * right after the opening `<body>` tag (inside head it is invalid HTML).
 * A single placeholder would force a choice, so they are separate.
 *
 * ## Consent: here it is **loaded directly**
 * The site currently loads the container as soon as a visitor arrives (no
 * consent banner), regardless of which tags are configured in the container —
 * with GA4/Ads tags it writes cookies such as `_ga` / `_gcl` before consent. To
 * switch to "consent first, load later", publish only `<meta name="gtm-id">` and
 * move container-script injection into a consent script — i.e. call
 * gtmSnippet() at runtime instead of build time; the page structure need not
 * change. Revisit this if EU traffic becomes a large share.
 */
export const GTM_ID = 'GTM-MTW4XNQ';

/** The two placeholder markers in the hand-written static pages, replaced at build time by `injectGtm()` */
export const GTM_PLACEHOLDER = '{{GTM}}';
export const GTM_NOSCRIPT_PLACEHOLDER = '{{GTM_NOSCRIPT}}';

/**
 * Container ID shape check: `GTM-` plus 4-12 uppercase alphanumeric characters.
 *
 * Why bother: this is a constant copied in by hand, and the most typical mistake
 * is pasting GA4's measurement ID (`G-XXXXXXXXXX`). With the wrong shape the
 * container script **won't load**, and the page shows nothing — tracking is
 * silently all zeros. Failing at build time is far better.
 */
export function isValidGtmId(id = GTM_ID) {
  return /^GTM-[A-Z0-9]{4,12}$/.test(String(id || '').trim());
}

/** The container script in `<head>` */
export function gtmScript(id = GTM_ID) {
  return (
    `<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});` +
    `var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;` +
    `j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})` +
    `(window,document,'script','dataLayer','${id}');</script>`
  );
}

/** The `noscript` fallback right after the opening `<body>` tag */
export function gtmNoScript(id = GTM_ID) {
  return (
    `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=${id}" ` +
    `height="0" width="0" style="display:none;visibility:hidden" title="Google Tag Manager"></iframe></noscript>`
  );
}

/**
 * Resolve `{{GTM}}` / `{{GTM_NOSCRIPT}}` to real values (each appears once per page, via split/join).
 *
 * An invalid ID shape **throws**: this step runs at build time, so failure makes
 * the whole build exit non-zero instead of producing a site where "tracking
 * quietly doesn't work".
 */
export function injectGtm(text, id = GTM_ID) {
  if (!isValidGtmId(id)) {
    throw new Error(`GTM 容器 ID 形状不对：${JSON.stringify(id)}（应为 GTM- 加 4-12 位大写字母数字）`);
  }
  return String(text)
    .split(GTM_PLACEHOLDER)
    .join(gtmScript(id))
    .split(GTM_NOSCRIPT_PLACEHOLDER)
    .join(gtmNoScript(id));
}
