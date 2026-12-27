// Meta descriptions of a built page (issue 70): the <head> of every page has exactly one non-empty
// <meta name="description">. An indexable page (no <meta name="robots" content="noindex">) also
// keeps its description between DESCRIPTION_MIN and DESCRIPTION_MAX characters (code points, after
// unescaping) and has exactly one og:description with the same text (Layout.astro uses one value
// for both). Only the head counts: a meta tag in the body, a <template> or a comment after the head
// is not a description.
export const DESCRIPTION_MIN = 50;
export const DESCRIPTION_MAX = 160;

/** Where the descriptions are written, for the finding on a wrong length. */
export const DESCRIPTION_SOURCE =
  'site/src/i18n/site-de.ts and site-en.ts (pages.*.description, pages.text.descriptions)';

const NBSP = String.fromCharCode(0xa0);
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: NBSP };

/** Text that shows nothing: white space (incl. NBSP and BOM) and the zero-width characters. An
 * alternation, not a character class: a joiner (U+200D) inside a class is a misleading sequence. */
const INVISIBLE = new RegExp('\\s|\\u200b|\\u200c|\\u200d|\\u2060|\\ufeff', 'gu');

/** The text of an attribute value as a browser reads it (the entities Astro writes). */
export function unescapeHtml(s) {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const ATTRIBUTE = /\s([a-z][a-z0-9:_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;

/** The attributes of one start tag: names in lower case, values unescaped, the first one wins. */
function attributes(tag) {
  const out = {};
  for (const m of tag.matchAll(ATTRIBUTE)) {
    const name = m[1].toLowerCase();
    if (!(name in out)) out[name] = unescapeHtml(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

/** The finding on a wrong length: by how many characters, and where to change the text. */
function lengthFinding(length) {
  const off =
    length > DESCRIPTION_MAX
      ? `${length - DESCRIPTION_MAX} too many`
      : `${DESCRIPTION_MIN - length} too few`;
  return `description has ${length} characters, ${off} (expected ${DESCRIPTION_MIN} to ${DESCRIPTION_MAX}); text: ${DESCRIPTION_SOURCE}`;
}

/** Findings for one HTML page; empty when its meta descriptions are in order. */
export function metaDescriptionFindings(html) {
  const end = html.search(/<\/head\s*>/i);
  if (end < 0) return ['no </head>, the meta description cannot be checked'];
  const metas = [...html.slice(0, end).matchAll(/<meta\b[^<>]*>/gi)].map((m) => attributes(m[0]));
  const named = (n) => metas.filter((a) => (a.name ?? '').toLowerCase() === n);
  const descriptions = named('description');
  const noindex = named('robots').some((a) => /(^|,)\s*noindex\s*(,|$)/i.test(a.content ?? ''));
  const out = [];
  if (descriptions.length !== 1) {
    out.push(`${descriptions.length} <meta name="description"> tags, expected exactly 1`);
    return out;
  }
  const text = descriptions[0].content ?? '';
  if (text.replace(INVISIBLE, '') === '') out.push('empty <meta name="description">');
  if (noindex) return out;
  const length = [...text].length;
  if (length < DESCRIPTION_MIN || length > DESCRIPTION_MAX) out.push(lengthFinding(length));
  const og = metas.filter((a) => (a.property ?? '').toLowerCase() === 'og:description');
  if (og.length !== 1) out.push(`${og.length} og:description tags, expected exactly 1`);
  else if (og[0].content !== text) out.push('og:description differs from the description');
  return out;
}
