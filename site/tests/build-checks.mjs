// The post-build checks of check-build.mjs as functions, so unit tests can call them on a small
// dist (tests/unit/check-build.test.ts). check-build.mjs is the command line around check();
// what is checked is listed there.
// Needs the built @tldcost/core (npm run build:core).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { gzipSync } from 'node:zlib';
import { loadData } from '@tldcost/core/load';
import { responseValidator, validateOpenApi } from './api-validator.mjs';
import { cspFindings } from './check-csp.mjs';
import { checkI18n } from './check-i18n.mjs';
import { lazyChunkFindings } from './check-lazy-chunks.mjs';
import { metaDescriptionFindings } from './check-meta-description.mjs';
import { PROVIDER_TABLE_PAGES, providerTableFindings } from './check-provider-table.mjs';
import { structuredDataFindings } from './check-structured-data.mjs';

const SITE = 'https://tldcost.io';

export function htmlFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.html'))
    .map((d) => join(d.parentPath, d.name));
}

export const SCHEMAS = ['offer', 'provider', 'fx'];
const REPO_SCHEMA = (name) => new URL(`../../schema/${name}.schema.json`, import.meta.url);

/**
 * The OpenAPI document and the served schemas agree with the repository: each served schema is the
 * repository schema with only $id changed to its URL under /api/v1/schema/, the schema name enum
 * lists exactly the served files, and the external $refs are exactly the served schema URLs.
 */
export function contractFindings(
  openapi,
  served,
  files,
  repo = (n) => JSON.parse(readFileSync(REPO_SCHEMA(n), 'utf8')),
) {
  const out = [];
  const names = openapi.paths?.['/schema/{name}.schema.json']?.get?.parameters?.[0]?.schema?.enum;
  const servedNames = files
    .filter((f) => f.endsWith('.schema.json'))
    .map((f) => f.slice(0, -'.schema.json'.length))
    .sort();
  if (!isDeepStrictEqual([...(names ?? [])].sort(), servedNames))
    out.push(`openapi.json: schema names ${names} != served files ${servedNames}`);
  const refs = new Set();
  JSON.stringify(openapi, (k, v) => {
    if (k === '$ref' && typeof v === 'string' && !v.startsWith('#')) refs.add(v);
    return v;
  });
  const urls = SCHEMAS.map((n) => `${SITE}/api/v1/schema/${n}.schema.json`);
  for (const [i, n] of SCHEMAS.entries()) {
    const own = repo(n);
    if (served[i].$id !== urls[i])
      out.push(`schema/${n}.schema.json: $id ${served[i].$id}, expected ${urls[i]}`);
    if (!isDeepStrictEqual({ ...served[i], $id: own.$id }, own))
      out.push(
        `schema/${n}.schema.json: differs from schema/${n}.schema.json in the repository (other than $id)`,
      );
    if (!refs.has(urls[i])) out.push(`openapi.json: no $ref to ${urls[i]}`);
  }
  for (const r of refs)
    if (!urls.includes(r)) out.push(`openapi.json: $ref ${r} is not a served schema`);
  return out;
}

/**
 * Size budget per page type (bytes, raw and gzip level 9), so a change that blows up the HTML (e.g.
 * a payload encoded twice, factor ~2) fails the build check instead of only showing up in a
 * Lighthouse run. Measured on main 8eab3402 (271 offers, 20 TLDs), largest page of each type:
 * home 1 252 406 / 62 482, TLD 213 946 / 21 140, portfolio 255 773 / 12 190, other pages
 * 26 486 / 8 515. Margin: about 50 % for home, TLD and portfolio, which grow with the data (a
 * weekly data PR must not fail after a few new providers); about 35 % for the other pages (the
 * methodology page grows with its provider table).
 * New providers: raise the budget in the same PR on purpose when the measurement is above 80 % of
 * the limit. Never raise it just to get a build through.
 */
export const PAGE_BUDGET = {
  home: { raw: 1_880_000, gzip: 94_000 },
  tld: { raw: 321_000, gzip: 31_700 },
  portfolio: { raw: 384_000, gzip: 18_300 },
  other: { raw: 36_000, gzip: 11_500 },
};

/** Page type of a built HTML file, by its path relative to dist (DE and /en/ alike). */
export function pageType(rel) {
  const p = rel.split(sep).join('/').replace(/^en\//, '');
  if (p === 'index.html') return 'home';
  if (p.startsWith('tld/')) return 'tld';
  if (p.startsWith('portfolio/')) return 'portfolio';
  return 'other';
}

/**
 * Pages that link every TLD page of their language with a plain <a href> (issue 68): the home page,
 * the portfolio and the methodology page, German (/tld/<tld>/) and English (/en/tld/<tld>/).
 */
export const TLD_LINK_PAGES = ['index.html', 'portfolio/index.html', 'methodik/index.html'];

/**
 * An HTML comment, a <template> or the start of an <a> with its href in group 1. A comment or a
 * <template> is matched as a whole, up to the end of the page if it is not closed, so a link inside
 * it is never a match of its own.
 */
const LINKS =
  /<!--[\s\S]*?(?:--!?>|$)|<template\b[\s\S]*?(?:<\/template>|$)|<a\b[^>]*?\shref="([^"]*)"/gi;

/**
 * A page of TLD_LINK_PAGES that is missing or misses a link to a TLD page, as findings. Links in an
 * HTML comment or a <template> do not count (they are not in the rendered page). An empty TLD list
 * is a finding too, so the check never passes without checking a link.
 */
export function tldLinkFindings(dist, tlds) {
  if (tlds.length === 0) return ['no TLDs to check the links to the TLD pages against'];
  const out = [];
  for (const prefix of ['', 'en/']) {
    for (const base of TLD_LINK_PAGES) {
      const rel = `${prefix}${base}`;
      const file = join(dist, rel);
      if (!existsSync(file)) {
        out.push(`${rel} missing (links to the TLD pages)`);
        continue;
      }
      const html = readFileSync(file, 'utf8');
      const hrefs = new Set([...html.matchAll(LINKS)].map((m) => m[1]));
      const lang = prefix ? '/en' : '';
      const missing = tlds.filter((t) => !hrefs.has(`${lang}/tld/${t}/`));
      if (missing.length)
        out.push(`${rel}: no link to ${missing.map((t) => `${lang}/tld/${t}/`).join(', ')}`);
    }
  }
  return out;
}

/** Pages above their budget, as findings. */
export function budgetFindings(dist, budget = PAGE_BUDGET) {
  const out = [];
  for (const f of htmlFiles(dist)) {
    const rel = relative(dist, f).split(sep).join('/');
    const type = pageType(rel);
    const bytes = readFileSync(f);
    const gzip = gzipSync(bytes, { level: 9 }).length;
    const b = budget[type];
    if (bytes.length > b.raw)
      out.push(`${rel}: ${bytes.length} bytes, budget for ${type} pages ${b.raw}`);
    if (gzip > b.gzip) out.push(`${rel}: ${gzip} bytes gzip, budget for ${type} pages ${b.gzip}`);
  }
  return out;
}

/** The title pattern of src/lib/title.ts, written out here: the check does not reuse that code. */
export const TITLE_SUFFIX = ' | tldcost';
export const TITLE_MAX = 60;
/** Where the titles are written, for the finding on a long title. */
export const TITLE_SOURCE =
  'site/src/i18n/site-de.ts, site-en.ts (pages.*.title), docs/pages/ (front matter) or 404.astro';
const decodeTitle = (s) =>
  s.replace(
    /&(amp|lt|gt|quot|#39|#x27);/g,
    (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'" })[e],
  );

/**
 * One <title> per page, "<page title> | tldcost" with that separator only once and no other
 * separator (" · "), at most TITLE_MAX characters (search engines cut longer titles).
 */
export function titleFindings(html) {
  const titles = [...html.matchAll(/<title>([^<]*)<\/title>/g)].map((m) => decodeTitle(m[1]));
  if (titles.length !== 1) return [`${titles.length} <title> elements, want 1`];
  const title = titles[0];
  const out = [];
  const name = title.endsWith(TITLE_SUFFIX) ? title.slice(0, -TITLE_SUFFIX.length) : null;
  if (name === null || name === '' || name.includes(' | ') || name.includes(' · ')) {
    out.push(`title "${title}" is not "<page title>${TITLE_SUFFIX}"`);
  }
  const length = [...title].length;
  if (length > TITLE_MAX) {
    out.push(
      `title "${title}" has ${length} characters, ${length - TITLE_MAX} too many (max. ${TITLE_MAX}); text: ${TITLE_SOURCE}`,
    );
  }
  return out;
}

/** The pages with the prices of all TLDs; written out here, not taken from the integration. */
const ALL_PRICES_PAGES = ['/', '/en/', '/portfolio/', '/en/portfolio/'].map((p) => `${SITE}${p}`);

/**
 * Every page with prices has exactly one <lastmod> in the sitemap, and it is the data date, not the
 * build time: the UTC day of the newest evidence.fetched_at of the TLD's offers for /tld/<tld>/ and
 * /en/tld/<tld>/, of all offers for ALL_PRICES_PAGES. Every other page shows no prices and has
 * no data date: there must be no <lastmod>, as for all pages without offers.
 * Computed here from the data dir on its own (not with integrations/sitemap.mjs), so a wrong
 * date in the integration is caught.
 */
export function lastmodFindings(sitemap, offers) {
  const out = [];
  const newest = (list) => {
    if (list.length === 0) return null;
    const ms = Math.max(...list.map((o) => Date.parse(o.evidence.fetched_at)));
    return new Date(ms).toISOString().slice(0, 10);
  };
  const site = newest(offers);
  for (const [entry] of sitemap.matchAll(/<url>[\s\S]*?<\/url>/g)) {
    const loc = /<loc>([^<]+)<\/loc>/.exec(entry)?.[1] ?? '?';
    const mods = [...entry.matchAll(/<lastmod>([^<]*)<\/lastmod>/g)].map((m) => m[1]);
    const tld = /^https:\/\/[^/]+\/(?:en\/)?tld\/([^/]+)\/$/.exec(loc)?.[1];
    let want = null;
    if (tld) want = newest(offers.filter((o) => o.tld === tld));
    else if (ALL_PRICES_PAGES.includes(loc)) want = site;
    if (want === null) {
      if (mods.length) out.push(`${loc}: <lastmod> without a data date`);
    } else if (mods.length !== 1) {
      out.push(`${loc}: ${mods.length} <lastmod>, want 1 (${want})`);
    } else if (mods[0] !== want) {
      out.push(`${loc}: <lastmod> ${mods[0]}, want the data date ${want}`);
    }
  }
  return out;
}

export function check(distArg, dataArg) {
  const dist = resolve(distArg);
  const errors = [];
  const fail = (msg) => errors.push(msg);
  const api = join(dist, 'api', 'v1');
  const read = (rel) => JSON.parse(readFileSync(join(api, rel), 'utf8'));

  const openapi = read('openapi.json');
  for (const e of validateOpenApi(openapi)) fail(`openapi.json: ${e}`);
  const schemas = SCHEMAS.map((n) => read(`schema/${n}.schema.json`));
  for (const e of contractFindings(openapi, schemas, readdirSync(join(api, 'schema')))) fail(e);
  // A $ref that does not resolve (e.g. to a schema that is not served) makes ajv throw when a
  // response schema is first compiled: report it once instead of stopping the whole check.
  const compiled = responseValidator(openapi, schemas);
  let compileError = false;
  const validate = (component, body) => {
    if (compileError) return [];
    try {
      return compiled(component, body);
    } catch (err) {
      compileError = true;
      fail(`openapi.json: response schemas do not compile: ${err.message}`);
      return [];
    }
  };

  const all = read('all.json');
  for (const e of validate('AllResponse', all)) fail(`all.json: ${e}`);
  const tlds = read('tlds.json');
  for (const e of validate('TldsResponse', tlds)) fail(`tlds.json: ${e}`);

  const data = loadData(resolve(dataArg));
  for (const key of ['providers', 'offers', 'fx']) {
    if (!isDeepStrictEqual(all[key], data[key])) fail(`all.json: ${key} differs from ${dataArg}`);
  }

  for (const country of [...new Set(data.providers.map((p) => p.country))].sort()) {
    const flag = join(dist, 'flags', `${country.toLowerCase()}.svg`);
    if (!existsSync(flag)) {
      fail(
        `flags/${country.toLowerCase()}.svg missing for provider country ${country}: copy it from flag-icons (flags/4x3/) into site/public/flags/`,
      );
    }
  }
  if (!existsSync(join(dist, 'flags', 'LICENSE.txt')))
    fail('flags/LICENSE.txt missing (MIT notice of flag-icons)');

  const expected = [...new Set(data.offers.map((o) => o.tld))].sort();
  const files = readdirSync(join(api, 'offers'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -'.json'.length))
    .sort();
  checkI18n(dist, htmlFiles(dist), expected, fail);

  const pages = existsSync(join(dist, 'tld'))
    ? readdirSync(join(dist, 'tld')).filter((t) => existsSync(join(dist, 'tld', t, 'index.html')))
    : [];
  if (!isDeepStrictEqual(files, expected))
    fail(`offers/*.json: ${files} != TLDs in data ${expected}`);
  if (!isDeepStrictEqual(pages.sort(), expected))
    fail(`tld/*/: ${pages} != TLDs in data ${expected}`);
  for (const e of tldLinkFindings(dist, expected)) fail(e);
  if (!isDeepStrictEqual(tlds.tlds.map((t) => t.tld).sort(), expected)) fail('tlds.json: TLD list');
  const tldEnum = openapi.paths?.['/offers/{tld}.json']?.get?.parameters?.[0]?.schema?.enum;
  if (!isDeepStrictEqual([...(tldEnum ?? [])].sort(), expected))
    fail(`openapi.json: tld enum ${tldEnum} != TLDs in data ${expected}`);
  for (const tld of files) {
    const doc = read(`offers/${tld}.json`);
    for (const e of validate('TldResponse', doc)) fail(`offers/${tld}.json: ${e}`);
    if (doc.tld !== tld) fail(`offers/${tld}.json: tld is ${doc.tld}`);
    if (doc.data_version !== all.data_version) fail(`offers/${tld}.json: data_version`);
  }

  const sitemap = readFileSync(join(dist, 'sitemap.xml'), 'utf8');
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]).sort();
  const htmlPages = htmlFiles(dist)
    .map((f) => relative(dist, f).split(sep).join('/'))
    .filter((p) => p !== '404.html' && p !== 'api/v1/index.html')
    .map((p) => `${SITE}/${p.replace(/index\.html$/, '')}`)
    .sort();
  if (!isDeepStrictEqual(locs, htmlPages)) {
    fail(`sitemap.xml: ${JSON.stringify(locs)} != pages ${JSON.stringify(htmlPages)}`);
  }
  // every <loc> sits in its own <url> entry (lastmodFindings reads the entries)
  const entries = (sitemap.match(/<url>/g) ?? []).length;
  if (entries !== locs.length) fail(`sitemap.xml: ${entries} <url> entries, ${locs.length} <loc>`);
  for (const e of lastmodFindings(sitemap, data.offers)) fail(`sitemap.xml: ${e}`);
  if (!existsSync(join(dist, '404.html'))) fail('404.html missing');
  if (!existsSync(join(api, 'index.html'))) fail('api/v1/index.html missing');
  for (const f of htmlFiles(dist)) {
    const html = readFileSync(f, 'utf8');
    for (const e of cspFindings(html)) {
      fail(`${relative(dist, f)}: ${e} (blocked by the CSP, script-src/style-src 'self' only)`);
    }
    for (const e of metaDescriptionFindings(html)) fail(`${relative(dist, f)}: ${e}`);
    for (const e of titleFindings(html)) fail(`${relative(dist, f)}: ${e}`);
    const rel = relative(dist, f).split(sep).join('/');
    const path = `/${rel.replace(/index\.html$/, '')}`;
    for (const e of structuredDataFindings(html, path)) fail(`${rel}: ${e}`);
  }
  for (const e of lazyChunkFindings(dist)) fail(e);
  for (const e of budgetFindings(dist)) fail(e);
  const providerNames = data.providers.map((p) => p.name);
  for (const [rel, header] of PROVIDER_TABLE_PAGES) {
    const page = join(dist, rel);
    if (!existsSync(page)) {
      fail(`${rel} missing (provider table)`);
      continue;
    }
    for (const e of providerTableFindings(readFileSync(page, 'utf8'), header, providerNames))
      fail(`${rel}: ${e}`);
  }
  const robots = readFileSync(join(dist, 'robots.txt'), 'utf8');
  if (!robots.includes(`Sitemap: ${SITE}/sitemap.xml`)) fail('robots.txt: no Sitemap line');

  return {
    errors,
    summary: `${files.length} TLD files, ${pages.length} TLD pages, ${locs.length} sitemap URLs`,
  };
}
