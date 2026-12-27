// Writes dist/sitemap.xml after the build from the pages Astro actually built, so new pages
// (methodik, impressum, TLD pages, ...) are listed without being registered here. Lists HTML pages
// only (paths ending in `/`), never the 404 page or the /api/v1/ files.
// <lastmod> is the data date, never the build time, and only pages with prices have one: a TLD page
// (/tld/<tld>/, /en/tld/<tld>/) gets the newest evidence.fetched_at of that TLD's offers, the home
// page and the portfolio calculator the newest fetched_at of all offers (data_updated in all.json).
// Every other page, the API page included, shows no prices and has no <lastmod>. The dates
// come from the built dist/api/v1/all.json, so the sitemap always matches the data the pages were
// built from. Day precision (YYYY-MM-DD, UTC).
// Without offers there is no data date, and no <lastmod> is written.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const escapeXml = (s) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c],
  );

/** Absolute page URLs for the sitemap, sorted, from Astro's built page pathnames. */
export function sitemapUrls(pathnames, site) {
  const urls = pathnames
    .map((p) => (p.startsWith('/') ? p : `/${p}`))
    .filter((p) => p.endsWith('/') && !/^\/404\/?$/.test(p) && !p.startsWith('/api/v1/'))
    .map((p) => new URL(p, site).href);
  return [...new Set(urls)].sort();
}

/** An ISO 8601 date-time with time zone: ends in "Z" or "±hh:mm". */
const ZONED = /T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Data dates for <lastmod> from an all.json document: `site` is the day of the newest
 * evidence.fetched_at over all offers (null without offers), `tlds` the same per TLD.
 */
export function lastmodDates(all) {
  const newest = new Map();
  let site = null;
  for (const offer of all.offers ?? []) {
    const fetched = offer.evidence?.fetched_at;
    const ms = Date.parse(fetched);
    if (Number.isNaN(ms)) {
      throw new Error(`[tldcost-sitemap] not a date: ${JSON.stringify(fetched)}`);
    }
    // without "Z" or an offset, Date.parse reads a date-time as local time: the day would
    // depend on the build machine's time zone
    if (!ZONED.test(fetched)) {
      throw new Error(`[tldcost-sitemap] no time zone (Z or offset): ${JSON.stringify(fetched)}`);
    }
    if (site === null || ms > site) site = ms;
    if (!newest.has(offer.tld) || ms > newest.get(offer.tld)) newest.set(offer.tld, ms);
  }
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  return {
    site: site === null ? null : day(site),
    tlds: new Map([...newest].map(([tld, ms]) => [tld, day(ms)])),
  };
}

const TLD_PAGE = /^\/(?:en\/)?tld\/([^/]+)\/$/;
/** The pages with the prices of all TLDs: home and portfolio calculator, in both languages. */
const ALL_PRICES_PAGE = /^\/(?:en\/)?(?:portfolio\/)?$/;

/** @typedef {{ site: string | null, tlds: Map<string, string> }} LastmodDates */

/**
 * The <lastmod> day of one sitemap URL; null for a page without prices, or if there is no data
 * date. Throws for a TLD page without offers.
 * @param {string} url
 * @param {LastmodDates} dates
 */
export function lastmodFor(url, dates) {
  if (dates.site === null) return null;
  const path = new URL(url).pathname;
  if (ALL_PRICES_PAGE.test(path)) return dates.site;
  const m = TLD_PAGE.exec(path);
  if (!m) return null;
  const tld = decodeURIComponent(m[1]);
  const day = dates.tlds.get(tld);
  if (day === undefined) throw new Error(`[tldcost-sitemap] no offers for the TLD page ${url}`);
  return day;
}

/**
 * The sitemap document; without dates (or without a data date) no <lastmod> is written.
 * @param {string[]} urls
 * @param {LastmodDates} [dates]
 */
export function sitemapXml(urls, dates = { site: null, tlds: new Map() }) {
  const body = urls
    .map((u) => {
      const day = lastmodFor(u, dates);
      const lastmod = day === null ? '' : `<lastmod>${day}</lastmod>`;
      return `  <url><loc>${escapeXml(u)}</loc>${lastmod}</url>`;
    })
    .join('\n');
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    `${body}\n</urlset>\n`
  );
}

export default function sitemap() {
  let site;
  return {
    name: 'tldcost-sitemap',
    hooks: {
      'astro:config:done': ({ config }) => {
        site = config.site;
      },
      'astro:build:done': ({ dir, pages }) => {
        const urls = sitemapUrls(
          pages.map((p) => p.pathname),
          site,
        );
        // the data date comes from the API file this build wrote (fails the build if it is missing)
        const all = JSON.parse(readFileSync(new URL('api/v1/all.json', dir), 'utf8'));
        writeFileSync(new URL('sitemap.xml', dir), sitemapXml(urls, lastmodDates(all)));
        // fileURLToPath only for the log line
        console.log(
          `[tldcost-sitemap] ${urls.length} URLs -> ${fileURLToPath(new URL('sitemap.xml', dir))}`,
        );
      },
    },
  };
}
