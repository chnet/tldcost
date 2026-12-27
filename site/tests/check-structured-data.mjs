// Post-build check of the structured data (issue #71, src/lib/structured-data.ts), called by
// check-build.mjs for every built HTML page:
//   - every <script type="application/ld+json"> block parses as JSON, has @context
//     https://schema.org, and its raw text holds no "<" (serializeLd escapes it, so the block can
//     never end early or start markup);
//   - the home pages (/ and /en/) carry exactly one block: WebSite + Organization, the WebSite URL
//     is the site root, its publisher is the Organization, inLanguage is the page language;
//   - every TLD page (/tld/<tld>/, /en/tld/<tld>/) carries exactly one BreadcrumbList: position 1 =
//     the home page of the page language, position 2 = ".<tld>" with the page's own URL;
//   - the API pages (/api/, /en/api/) carry exactly one Dataset: the page URL, the CC BY 4.0 license,
//     a name and a description, and /api/v1/all.json as a JSON download;
//   - no other page carries a block (the noindex pages 404 and /api/v1/ included).
// Every URL in a block is on the site origin, except the license and @context identifiers, which
// are names, not loads (a data block is never run and loads nothing).
const SITE = 'https://tldcost.io';
const CC_BY = 'https://creativecommons.org/licenses/by/4.0/';
// as in check-csp.mjs and integrations/externalize-inline.mjs
const SCRIPT = /<script(\s[^>]*)?>([\s\S]*?)<\/script(?:\s[^>]*)?>/gi;

/** Raw texts of the page's application/ld+json blocks, in page order. */
export function ldBlocks(html) {
  const out = [];
  for (const m of html.matchAll(SCRIPT)) {
    const attrs = m[1] ?? '';
    const type = (/\stype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1] ?? '').toLowerCase();
    if (type === 'application/ld+json') out.push(m[2]);
  }
  return out;
}

/** Page kind by site path, DE and /en/ alike. */
export function ldKind(path) {
  const p = path.replace(/^\/en\//, '/');
  if (p === '/') return 'home';
  if (/^\/tld\/[^/]+\/$/.test(p)) return 'tld';
  if (p === '/api/') return 'api';
  return 'none';
}

const EXPECTED_TYPES = {
  home: ['WebSite,Organization'],
  tld: ['BreadcrumbList'],
  api: ['Dataset'],
  none: [],
};

const nodes = (ld) => (Array.isArray(ld?.['@graph']) ? ld['@graph'] : [ld]);
const typesOf = (ld) =>
  nodes(ld)
    .map((n) => n?.['@type'])
    .join(',');
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

function homeFindings(ld, lang) {
  const out = [];
  const [site, org] = nodes(ld);
  if (site.url !== `${SITE}/`) out.push(`WebSite url ${site.url}, expected ${SITE}/`);
  if (site.inLanguage !== lang) out.push(`WebSite inLanguage ${site.inLanguage}, expected ${lang}`);
  if (!nonEmpty(site.name) || !nonEmpty(org.name)) out.push('WebSite or Organization without name');
  if (!nonEmpty(org['@id']) || site.publisher?.['@id'] !== org['@id'])
    out.push('WebSite publisher is not the Organization');
  if (org.url !== `${SITE}/`) out.push(`Organization url ${org.url}, expected ${SITE}/`);
  return out;
}

function tldFindings(ld, path, lang) {
  const out = [];
  const items = Array.isArray(ld.itemListElement) ? ld.itemListElement : [];
  const tld = /\/tld\/([^/]+)\/$/.exec(path)?.[1];
  const home = `${SITE}${lang === 'en' ? '/en/' : '/'}`;
  if (items.length !== 2) return [`BreadcrumbList has ${items.length} items, expected 2`];
  const [a, b] = items;
  if (a.position !== 1 || b.position !== 2) out.push('BreadcrumbList positions are not 1, 2');
  if (a.item !== home) out.push(`BreadcrumbList item 1 is ${a.item}, expected ${home}`);
  if (!nonEmpty(a.name)) out.push('BreadcrumbList item 1 without name');
  if (b.item !== `${SITE}${path}`)
    out.push(`BreadcrumbList item 2 is ${b.item}, expected ${SITE}${path}`);
  if (b.name !== `.${tld}`) out.push(`BreadcrumbList item 2 name ${b.name}, expected .${tld}`);
  return out;
}

function apiFindings(ld, path) {
  const out = [];
  if (ld.url !== `${SITE}${path}`) out.push(`Dataset url ${ld.url}, expected ${SITE}${path}`);
  if (ld.license !== CC_BY) out.push(`Dataset license ${ld.license}, expected ${CC_BY}`);
  if (!nonEmpty(ld.name) || !nonEmpty(ld.description))
    out.push('Dataset without name or description');
  const dl = Array.isArray(ld.distribution) ? ld.distribution : [];
  const all = `${SITE}/api/v1/all.json`;
  if (!dl.some((d) => d?.contentUrl === all && d?.encodingFormat === 'application/json'))
    out.push(`Dataset has no application/json download ${all}`);
  return out;
}

/** Findings for one built page; `path` is its site path ("/", "/en/tld/de/", "/404.html", ...). */
export function structuredDataFindings(html, path) {
  const out = [];
  const parsed = [];
  for (const raw of ldBlocks(html)) {
    if (raw.includes('<')) out.push('JSON-LD block holds a raw "<"');
    try {
      parsed.push(JSON.parse(raw));
    } catch (err) {
      out.push(`JSON-LD block is not valid JSON (${err.message})`);
    }
  }
  if (out.length) return out;
  for (const ld of parsed)
    if (ld?.['@context'] !== 'https://schema.org')
      out.push('JSON-LD @context is not https://schema.org');
  const kind = ldKind(path);
  const got = parsed.map(typesOf);
  const want = EXPECTED_TYPES[kind];
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    out.push(`JSON-LD types ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
    return out;
  }
  const lang = path.startsWith('/en/') ? 'en' : 'de';
  if (kind === 'home') out.push(...homeFindings(parsed[0], lang));
  if (kind === 'tld') out.push(...tldFindings(parsed[0], path, lang));
  if (kind === 'api') out.push(...apiFindings(parsed[0], path));
  return out;
}
