/**
 * Site brand name (engineering side) and the **placeholder gate**.
 *
 * ## Where the brand word stands (evening of 2026-10-20)
 * Everywhere a brand word appears on a page — the top-left of the header
 * (`NAV_TEXT.home` in `src/site/nav.js`), the content `<h1>`, and `<title>` —
 * is now **skeleton copy**, written per language
 * (the Chinese brand label / "Trend boards"): the title is a full descriptive sentence, and
 * one placeholder cannot produce two words in two languages, so the `{{BRAND}}`
 * injection mechanism was retired.
 *
 * The `BRAND` constant is demoted to an **engineering-side English short name**:
 * only the build-log line still uses it (the per-file count log line).
 * Changing it affects no page text.
 *
 * ## The placeholder gate (still alive)
 * The pages still have **real placeholders**: `{{GTM}}` / `{{GTM_NOSCRIPT}}` /
 * `{{THEME_BOOT}}` / `{{SITE_NAV}}` / `{{BOARD_INDEX}}` / `{{BOARD_TOPICS}}`,
 * resolved by the `scripts/build-site.mjs` build step.
 * `findUnresolvedPlaceholders` is their gate: any `{{XXX}}` still left in
 * published HTML means the build missed a step — visitors would see the literal
 * string directly.
 *
 * Why restrict to "uppercase letters / digits / underscores": `web/public/assets/*.js`
 * contains many JSDoc type comments of the form `{{ok:boolean}}`, and those
 * **legitimately** enter the page. Treating any `{{` as a defect would cause
 * false alarms every day, and false alarms train people to ignore the gate.
 */
export const BRAND = 'Trend';

const PLACEHOLDER_RE = /\{\{[A-Z][A-Z0-9_]*\}\}/g;

export function findUnresolvedPlaceholders(text) {
  return [...String(text).matchAll(PLACEHOLDER_RE)].map((m) => m[0]);
}
