// Post-build checks of the static output. Usage:
//   node tests/check-build.mjs <dist dir> <data dir> [<dist dir> <data dir> ...]
// For each pair:
//   - openapi.json is a valid OpenAPI 3.1 document, and every /api/v1 file matches its response
//     schema (all.json, tlds.json, offers/<tld>.json);
//   - all.json carries exactly the raw data from <data dir> (loadData);
//   - every TLD with an offer has /tld/<tld>/index.html and /api/v1/offers/<tld>.json, and no page
//     or file exists for a TLD without offers;
//   - the home page, the portfolio and the methodology page link every TLD page of their language
//     with a plain <a href> (issue 68);
//   - sitemap.xml lists every built HTML page except 404.html and the /api/v1/ index (both
//     noindex), and robots.txt points to it; /api/v1/index.html exists (archive issue 59);
//   - in the sitemap, every page with prices has one <lastmod> = the data date (newest
//     evidence.fetched_at of the TLD for a TLD page, of all offers for the home page and the
//     portfolio calculator), never the build time; text pages have none;
//   - every provider country has its flag (/flags/<cc>.svg, flag-icons copied into public/flags/)
//     and the flag licence is served;
//   - no page needs an inline script or style (tests/check-csp.mjs; the CSP allows 'self' only);
//   - every page has exactly one non-empty meta description; on indexable pages it has 50 to 160
//     characters and an equal og:description (tests/check-meta-description.mjs);
//   - the structured data (issue #71): valid JSON-LD data blocks, WebSite + Organization on the
//     home pages, BreadcrumbList on the TLD pages, Dataset on the API pages, none elsewhere
//     (tests/check-structured-data.mjs);
//   - the English version (Archiv-Issue 33): page pairs, hreflang, canonical, html lang, no German UI text on
//     English pages (tests/check-i18n.mjs);
//   - the stubbed preload helper is in effect and no lazy chunk needs CSS a page does not link
//     (tests/check-lazy-chunks.mjs);
//   - every page, the noindex pages included, has one <title> "<page title> | tldcost" of at most
//     60 characters (issue 73, titleFindings in tests/build-checks.mjs);
//   - the provider table on /methodik/ and /en/methodik/ lists exactly the providers of <data dir>
//     (tests/check-provider-table.mjs; catches a reused Astro data store from another data dir).
// The checks themselves are in tests/build-checks.mjs (check()); this file is the command line.
// Needs the built @tldcost/core (npm run build:core).
import { check } from './build-checks.mjs';

const args = process.argv.slice(2);
if (args.length === 0 || args.length % 2 !== 0) {
  console.error('usage: node tests/check-build.mjs <dist> <data> [<dist> <data> ...]');
  process.exit(2);
}

let failed = false;
for (let i = 0; i < args.length; i += 2) {
  const { errors, summary } = check(args[i], args[i + 1]);
  if (errors.length) {
    failed = true;
    console.error(`${args[i]}: ${errors.length} problem(s)`);
    for (const e of errors.slice(0, 50)) console.error(`  ${e}`);
  } else {
    console.log(`${args[i]}: ok (${summary})`);
  }
}
process.exit(failed ? 1 : 0);
