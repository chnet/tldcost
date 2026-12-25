// The meta description check of the post-build gate (tests/check-meta-description.mjs): exactly one
// non-empty description per page; on indexable pages 50 to 160 characters and an equal
// og:description. The meta descriptions themselves come from src/i18n (pages.*.description and
// pages.text.descriptions for the text pages).
import { describe, expect, it } from 'vitest';
import {
  DESCRIPTION_MAX,
  DESCRIPTION_MIN,
  DESCRIPTION_SOURCE,
  metaDescriptionFindings,
  unescapeHtml,
} from '../check-meta-description.mjs';
import { siteDe } from '../../src/i18n/site-de';
import { siteEn } from '../../src/i18n/site-en';

const OK = 'What does a .de domain cost? Prices from 8 providers with the total cost.';
const head = (inner: string) => `<!doctype html><html><head>${inner}</head><body></body></html>`;
const indexable = (d: string, og: string = d) =>
  head(
    `<meta name="description" content="${d}"><link rel="canonical" href="https://tldcost.io/">` +
      `<meta property="og:description" content="${og}">`,
  );

describe('metaDescriptionFindings', () => {
  it('accepts one description with an equal og:description, and a noindex page without og', () => {
    expect(metaDescriptionFindings(indexable(OK))).toEqual([]);
    expect(
      metaDescriptionFindings(
        head('<meta name="description" content="x"><meta name="robots" content="noindex">'),
      ),
    ).toEqual([]);
  });

  it('wants exactly one description tag', () => {
    expect(metaDescriptionFindings(head('<title>t</title>'))).toEqual([
      '0 <meta name="description"> tags, expected exactly 1',
    ]);
    expect(
      metaDescriptionFindings(
        indexable(OK).replace('</head>', `<META NAME="Description" content='${OK}'></head>`),
      ),
    ).toEqual(['2 <meta name="description"> tags, expected exactly 1']);
  });

  it('reads only the head: a description in the body does not count, no </head> is a finding', () => {
    const body = (d: string) =>
      `<!doctype html><html><head><title>t</title></head><body>${d}</body></html>`;
    expect(metaDescriptionFindings(body(`<meta name="description" content="${OK}">`))).toEqual([
      '0 <meta name="description"> tags, expected exactly 1',
    ]);
    expect(
      metaDescriptionFindings(
        indexable(OK).replace('</body>', `<meta name="description" content="${OK}"></body>`),
      ),
    ).toEqual([]);
    expect(metaDescriptionFindings(`<meta name="description" content="${OK}">`)).toEqual([
      'no </head>, the meta description cannot be checked',
    ]);
  });

  it('wants a non-empty description, also on noindex pages', () => {
    expect(
      metaDescriptionFindings(
        head('<meta name="description" content="  "><meta name="robots" content="noindex">'),
      ),
    ).toEqual(['empty <meta name="description">']);
    expect(
      metaDescriptionFindings(
        head('<meta name="description"><meta name="robots" content="noindex">'),
      ),
    ).toEqual(['empty <meta name="description">']);
    // zero-width characters and NBSP show nothing either
    const invisible = String.fromCodePoint(0x200b, 0x200d, 0xa0, 0x2060, 0xfeff);
    expect(
      metaDescriptionFindings(
        head(
          `<meta name="description" content="${invisible}"><meta name="robots" content="noindex">`,
        ),
      ),
    ).toEqual(['empty <meta name="description">']);
    // a duplicate attribute: the first one counts, as in a browser
    expect(
      metaDescriptionFindings(
        head(
          `<meta name="description" content="" content="${OK}"><meta name="robots" content="noindex">`,
        ),
      ),
    ).toEqual(['empty <meta name="description">']);
  });

  it('counts characters after unescaping, inclusive bounds', () => {
    const at = (n: number) => 'a'.repeat(n);
    expect(metaDescriptionFindings(indexable(at(DESCRIPTION_MIN)))).toEqual([]);
    expect(metaDescriptionFindings(indexable(at(DESCRIPTION_MAX)))).toEqual([]);
    expect(metaDescriptionFindings(indexable(at(DESCRIPTION_MIN - 1)))).toEqual([
      `description has 49 characters, 1 too few (expected 50 to 160); text: ${DESCRIPTION_SOURCE}`,
    ]);
    expect(metaDescriptionFindings(indexable(at(DESCRIPTION_MAX + 1)))).toEqual([
      `description has 161 characters, 1 too many (expected 50 to 160); text: ${DESCRIPTION_SOURCE}`,
    ]);
    // 159 letters plus one entity are 160 characters, not 164 bytes of markup
    expect(metaDescriptionFindings(indexable(`${at(159)}&amp;`))).toEqual([]);
    // umlauts and the typographic apostrophe count as one character each
    expect(metaDescriptionFindings(indexable(`${'ü'.repeat(159)}’`))).toEqual([]);
    // code points, not UTF-16 units: a character outside the BMP counts once
    const astral = String.fromCodePoint(0x1f600);
    expect(metaDescriptionFindings(indexable(`${at(159)}${astral}`))).toEqual([]);
    expect(metaDescriptionFindings(indexable(`${at(160)}${astral}`))).toEqual([
      `description has 161 characters, 1 too many (expected 50 to 160); text: ${DESCRIPTION_SOURCE}`,
    ]);
  });

  it('wants exactly one og:description with the same text on indexable pages', () => {
    expect(metaDescriptionFindings(indexable(OK, `${OK} more`))).toEqual([
      'og:description differs from the description',
    ]);
    expect(
      metaDescriptionFindings(
        head(`<meta name="description" content="${OK}"><link rel="canonical" href="/">`),
      ),
    ).toEqual(['0 og:description tags, expected exactly 1']);
  });

  it('unescapes the entities Astro writes in attribute values', () => {
    expect(unescapeHtml('a &amp; b &quot;c&quot; &#39;d&#39; &#x2019; &lt;&gt;')).toBe(
      'a & b "c" \'d\' ’ <>',
    );
    expect(unescapeHtml('&unknown; & &#x110000;')).toBe('&unknown; & &#x110000;');
  });
});

describe('the meta descriptions of the site', () => {
  const within = (s: string) =>
    [...s].length >= DESCRIPTION_MIN && [...s].length <= DESCRIPTION_MAX;

  it('text pages: one description per slug in both languages, within the bounds', () => {
    const de = siteDe.pages.text.descriptions;
    const en = siteEn.pages.text.descriptions;
    expect(Object.keys(en).sort()).toEqual(Object.keys(de).sort());
    for (const s of [...Object.values(de), ...Object.values(en)]) expect(within(s), s).toBe(true);
  });

  it('TLD and portfolio pages stay within the bounds for up to 99 providers', () => {
    for (const site of [siteDe, siteEn]) {
      expect(within(site.pages.portfolio.description), site.pages.portfolio.description).toBe(true);
      for (const tld of ['de', 'online', 'berlin']) {
        for (const n of [1, 8, 99]) {
          const d = site.pages.tld.description(tld, n);
          expect(within(d), d).toBe(true);
        }
      }
    }
  });

  it('no "Offene Daten"/"Open data" in the TLD and portfolio descriptions', () => {
    for (const site of [siteDe, siteEn]) {
      for (const d of [site.pages.portfolio.description, site.pages.tld.description('de', 8)])
        expect(d).not.toMatch(/offene daten|open data/i);
    }
  });
});
