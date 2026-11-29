// The provider table on /methodik/ and /en/methodik/ (src/lib/provider-sources.mjs) is built from
// the data directory of the build. Its provider names must be exactly the providers of that data
// directory. Astro caches rendered Markdown in node_modules/.astro, also across TLDCOST_DATA_DIR,
// so a build that reuses the store of an earlier build with other data shows the wrong providers
// (tests/e2e/build-fixtures.mjs drops the store for that reason).

import { PROVIDER_TABLE_HEADERS } from '../src/lib/provider-sources.mjs';

/** The table's page and header row per language; the headers come from provider-sources.mjs. */
export const PROVIDER_TABLE_PAGES = [
  ['methodik/index.html', PROVIDER_TABLE_HEADERS.de],
  ['en/methodik/index.html', PROVIDER_TABLE_HEADERS.en],
];

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

/**
 * The fragment without its tags, read character by character: everything from a "<" up to the
 * next ">" is dropped, a "<" without a later ">" drops the rest, and a lone ">" is dropped too.
 * A scan instead of a regular expression replace: one replace pass can leave or rebuild a tag.
 */
function stripTags(html) {
  let out = '';
  let inTag = false;
  for (const ch of html) {
    if (ch === '<') inTag = true;
    else if (ch === '>') inTag = false;
    else if (!inTag) out += ch;
  }
  return out;
}

/**
 * Text content of an HTML fragment: tags removed, entities decoded, whitespace collapsed. A "<" or
 * ">" that decoding brings back (&lt;script&gt;) is removed as well, so the result never holds one.
 */
export function cellText(html) {
  return stripTags(html)
    .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
        return String.fromCodePoint(code);
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Findings for one page: the table whose header row is `header` must exist exactly once, and the
 * first cells of its body rows must be exactly `names` (as a set, each name once). Both sides are
 * compared with whitespace collapsed (a no-break space counts as a space).
 * @param {string} html page source
 * @param {string[]} header expected header cells
 * @param {string[]} names provider names of the data directory
 * @returns {string[]} findings, empty when the table matches
 */
export function providerTableFindings(html, header, names) {
  const tables = [...html.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/gi)]
    .map((m) => m[1])
    .filter((t) => {
      const head = /<thead[^>]*>([\s\S]*?)<\/thead>/i.exec(t);
      if (!head) return false;
      const cells = [...head[1].matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((c) => cellText(c[1]));
      return cells.length === header.length && cells.every((c, i) => c === header[i]);
    });
  if (tables.length !== 1) {
    return [`provider table (header ${header.join(' | ')}): found ${tables.length}, expected 1`];
  }
  const body = /<tbody[^>]*>([\s\S]*?)<\/tbody>/i.exec(tables[0]);
  const shown = [...(body?.[1] ?? '').matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) => {
    const first = /<td[^>]*>([\s\S]*?)<\/td>/i.exec(r[1]);
    return first ? cellText(first[1]) : '';
  });
  const findings = [];
  const want = new Set(names.map((n) => n.replace(/\s+/g, ' ').trim()));
  const seen = new Set();
  for (const name of shown) {
    if (!want.has(name)) findings.push(`provider table: "${name}" is not a provider of the data`);
    else if (seen.has(name)) findings.push(`provider table: "${name}" appears twice`);
    seen.add(name);
  }
  for (const name of want) {
    if (!seen.has(name)) findings.push(`provider table: provider "${name}" of the data is missing`);
  }
  return findings;
}
