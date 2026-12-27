// Page titles (<title>, og:title): one pattern on every page, "<page title> | tldcost". The pages
// pass only their own part; Layout.astro adds the separator and the brand, so no page can use a
// different separator. Search engines cut titles at about 60 characters; tests/build-checks.mjs
// checks the length and the pattern of every built page (titleFindings).

export const TITLE_BRAND = 'tldcost';
export const TITLE_SEPARATOR = ' | ';
/** Longest full title (characters, separator and brand included). */
export const TITLE_MAX = 60;

/** The full title of a page from its own part. */
export function pageTitle(name: string): string {
  return `${name}${TITLE_SEPARATOR}${TITLE_BRAND}`;
}
