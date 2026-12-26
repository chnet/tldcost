// Page titles (issue 73): one separator on every page ("<page title> | tldcost", src/lib/title.ts),
// at most 60 characters. The build check (tests/build-checks.mjs titleFindings) checks every built
// page; these cases check the titles of every TLD in data/ in both languages without a build, and
// the check itself on good and bad titles, and that check() runs it on every page of a dist.
import { fileURLToPath } from 'node:url';
import { loadData } from '@tldcost/core/load';
import { afterAll, describe, expect, it } from 'vitest';
import { siteDe } from '../../src/i18n/site-de';
import { siteEn } from '../../src/i18n/site-en';
import { apiTlds } from '../../src/lib/api';
import { pageTitle, TITLE_MAX } from '../../src/lib/title';
import { check, TITLE_MAX as CHECK_MAX, TITLE_SOURCE, titleFindings } from '../build-checks.mjs';
import { FIXTURE_DATA, fixtureDist, page, removeFixtureDists } from './helpers/fixture-dist';

afterAll(removeFixtureDists);

const DATA = fileURLToPath(new URL('../../../data', import.meta.url));
const tlds = apiTlds(loadData(DATA));
const fixed = (c: typeof siteDe | typeof siteEn) => [
  c.pages.index.title,
  c.pages.portfolio.title,
  c.pages.api.title,
];

describe('page titles', () => {
  it('are "<page title> | tldcost"', () => {
    expect(pageTitle('Methodik')).toBe('Methodik | tldcost');
  });

  it('stay within 60 characters for every TLD in data/ and the fixed pages (de, en)', () => {
    expect(TITLE_MAX).toBe(60);
    expect(CHECK_MAX).toBe(TITLE_MAX);
    expect(tlds.length).toBeGreaterThan(0);
    const titles = [
      ...[siteDe, siteEn].flatMap(fixed),
      ...tlds.flatMap((tld) => [siteDe.pages.tld.title(tld), siteEn.pages.tld.title(tld)]),
    ].map(pageTitle);
    const long = titles.filter((t) => [...t].length > TITLE_MAX);
    expect(long).toEqual([]);
  });

  it('carry no separator or brand of their own (Layout adds both)', () => {
    const own = [
      ...[siteDe, siteEn].flatMap(fixed),
      ...tlds.flatMap((tld) => [siteDe.pages.tld.title(tld), siteEn.pages.tld.title(tld)]),
    ];
    for (const t of own) {
      expect(t).not.toMatch(/ \| | · |tldcost/);
    }
  });
});

describe('titleFindings (build check)', () => {
  const html = (title: string) => `<html><head><title>${title}</title></head></html>`;

  it('passes a title in the pattern', () => {
    expect(titleFindings(html('.berlin-Domains: Preise und Gesamtkosten | tldcost'))).toEqual([]);
    // entities count as one character
    expect(titleFindings(html('Preise &amp; Kosten | tldcost'))).toEqual([]);
  });

  it('reports the old separator, a missing brand, a second separator and a long title', () => {
    expect(titleFindings(html('Methodik · tldcost'))).toEqual([
      'title "Methodik · tldcost" is not "<page title> | tldcost"',
    ]);
    expect(titleFindings(html('Methodik'))).toEqual([
      'title "Methodik" is not "<page title> | tldcost"',
    ]);
    expect(titleFindings(html('A | B | tldcost'))).toEqual([
      'title "A | B | tldcost" is not "<page title> | tldcost"',
    ]);
    const long = `${'x'.repeat(51)} | tldcost`;
    expect(titleFindings(html(long))).toEqual([
      `title "${long}" has 61 characters, 1 too many (max. 60); text: ${TITLE_SOURCE}`,
    ]);
    expect(titleFindings(html(`${'x'.repeat(50)} | tldcost`))).toEqual([]);
  });

  it('wants exactly one <title>', () => {
    expect(titleFindings('<html><head></head></html>')).toEqual(['0 <title> elements, want 1']);
    expect(titleFindings(html('A | tldcost') + html('B | tldcost'))).toEqual([
      '2 <title> elements, want 1',
    ]);
  });

  it('is part of check(): a wrong title is a finding, on an indexed and on a noindex page', () => {
    const d = fixtureDist();
    d.write('en/portfolio/index.html', page('/en/portfolio/', { title: 'Portfolio · tldcost' }));
    d.write(
      '404.html',
      page('/404.html', { noindex: true, title: 'x', body: '<div lang="en">Not found</div>' }),
    );
    const { errors } = check(d.dir, FIXTURE_DATA);
    // toContain, not toEqual: other checks may also report these two reduced pages
    expect(errors).toContain(
      'en/portfolio/index.html: title "Portfolio · tldcost" is not "<page title> | tldcost"',
    );
    expect(errors).toContain('404.html: title "x" is not "<page title> | tldcost"');
  });
});
