// Structured data (schema.org JSON-LD) for search engines (issue #71, SEO concept WP4):
//   - home pages (/ and /en/): WebSite + Organization;
//   - TLD pages (/tld/<tld>/ and /en/tld/<tld>/): BreadcrumbList (home > .<tld>);
//   - API pages (/api/ and /en/api/): Dataset with the JSON download /api/v1/all.json.
// The block is an inline <script type="application/ld+json">: a data block, not a script, so it is
// never run. integrations/externalize-inline.mjs keeps such blocks inline and tests/check-csp.mjs
// does not count them; the CSP stays unchanged. tests/check-structured-data.mjs checks the built
// pages; the e2e CSP test (tests/e2e/csp.spec.ts) loads pages with a block under the real CSP header
// and expects no CSP violation.
// No new public wording: names and descriptions are the page texts that already exist (title,
// description, h1, navigation). All URLs are absolute on SITE_ORIGIN; nothing is loaded from them.
import { DATA_LICENSE, SITE_ORIGIN } from './api';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type JsonLd = { [key: string]: Json };

const CONTEXT = 'https://schema.org';
/** Absolute URL of a path on the site. */
export const abs = (path: string) => new URL(path, `${SITE_ORIGIN}/`).href;

export const ORGANIZATION_ID = abs('/#organization');
export const WEBSITE_ID = abs('/#website');
export const DATASET_ID = abs('/api/#dataset');
/** The site name, as in og:site_name (src/layouts/Layout.astro). */
export const SITE_NAME = 'tldcost.io';

/** Home page: the site and the organisation behind it, as one graph. */
export function homeLd(o: { lang: 'de' | 'en'; description: string }): JsonLd {
  return {
    '@context': CONTEXT,
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': WEBSITE_ID,
        name: SITE_NAME,
        url: abs('/'),
        inLanguage: o.lang,
        description: o.description,
        publisher: { '@id': ORGANIZATION_ID },
      },
      {
        '@type': 'Organization',
        '@id': ORGANIZATION_ID,
        name: SITE_NAME,
        url: abs('/'),
      },
    ],
  };
}

/** TLD page: home > .<tld>. `homePath` and `pagePath` are the paths in the page language. */
export function tldBreadcrumbLd(o: {
  homeName: string;
  homePath: string;
  tld: string;
  pagePath: string;
}): JsonLd {
  return {
    '@context': CONTEXT,
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: o.homeName, item: abs(o.homePath) },
      { '@type': 'ListItem', position: 2, name: `.${o.tld}`, item: abs(o.pagePath) },
    ],
  };
}

/**
 * API page: the data set. `dateModified` is the newest `evidence.fetched_at` of the data (the API's
 * `data_updated`), so the page stays reproducible (no build timestamp).
 */
export function datasetLd(o: {
  name: string;
  description: string;
  pagePath: string;
  allJsonPath: string;
  dateModified: string | null;
}): JsonLd {
  const ld: JsonLd = {
    '@context': CONTEXT,
    '@type': 'Dataset',
    '@id': DATASET_ID,
    name: o.name,
    description: o.description,
    url: abs(o.pagePath),
    license: DATA_LICENSE.url,
    isAccessibleForFree: true,
    creator: { '@type': 'Organization', '@id': ORGANIZATION_ID, name: SITE_NAME, url: abs('/') },
    distribution: [
      {
        '@type': 'DataDownload',
        encodingFormat: 'application/json',
        contentUrl: abs(o.allJsonPath),
      },
    ],
  };
  if (o.dateModified) ld.dateModified = o.dateModified;
  return ld;
}

// LINE SEPARATOR and PARAGRAPH SEPARATOR, built from their code points: the source file holds no
// such character (in a regex literal it would be a line terminator and break the parse).
const LINE_SEP = new RegExp(String.fromCharCode(0x2028), 'g');
const PARA_SEP = new RegExp(String.fromCharCode(0x2029), 'g');

/**
 * The text of the <script type="application/ld+json"> element. JSON.stringify plus escapes for the
 * characters that could end the element or start markup in HTML (<, >, &) and for U+2028/U+2029; all
 * are valid JSON escapes, so JSON.parse returns the same object.
 */
export function serializeLd(ld: JsonLd): string {
  return JSON.stringify(ld)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(LINE_SEP, '\\u2028')
    .replace(PARA_SEP, '\\u2029');
}
