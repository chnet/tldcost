// Structured data (issue #71): the JSON-LD builders (src/lib/structured-data.ts) and the post-build
// check of the blocks (tests/check-structured-data.mjs).
import { describe, expect, it } from 'vitest';
import { cspFindings } from '../check-csp.mjs';
import { ldBlocks, ldKind, structuredDataFindings } from '../check-structured-data.mjs';
import { externalizeInline } from '../../integrations/externalize-inline.mjs';
import {
  datasetLd,
  homeLd,
  serializeLd,
  tldBreadcrumbLd,
  type JsonLd,
} from '../../src/lib/structured-data';

const block = (ld: JsonLd) => `<script type="application/ld+json">${serializeLd(ld)}</script>`;
const html = (head: string) => `<!doctype html><html><head>${head}</head><body></body></html>`;
const home = (lang: 'de' | 'en') => homeLd({ lang, description: 'Domain prices' });
const crumbs = (path: string, tld: string, homePath: string) =>
  tldBreadcrumbLd({ homeName: 'Compare', homePath, tld, pagePath: path });
const dataset = (path: string) =>
  datasetLd({
    name: 'API: all data as JSON',
    description: 'All prices as JSON',
    pagePath: path,
    allJsonPath: '/api/v1/all.json',
    dateModified: '2026-12-01T10:00:00Z',
  });
// LINE SEPARATOR and PARAGRAPH SEPARATOR from their code points (no such character in this file)
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);

// toEqual on the whole object: these fields are public, so a new one (for example a company name or
// an address) must turn a test red and be decided on purpose.
describe('structured-data builders', () => {
  it('home: exactly WebSite and Organization in one graph, the WebSite published by it', () => {
    expect(home('en')).toEqual({
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'WebSite',
          '@id': 'https://tldcost.io/#website',
          name: 'tldcost.io',
          url: 'https://tldcost.io/',
          inLanguage: 'en',
          description: 'Domain prices',
          publisher: { '@id': 'https://tldcost.io/#organization' },
        },
        {
          '@type': 'Organization',
          '@id': 'https://tldcost.io/#organization',
          name: 'tldcost.io',
          url: 'https://tldcost.io/',
        },
      ],
    });
  });

  it('TLD page: home > .<tld> with absolute URLs in the page language', () => {
    expect(crumbs('/en/tld/de/', 'de', '/en/')).toEqual({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Compare', item: 'https://tldcost.io/en/' },
        { '@type': 'ListItem', position: 2, name: '.de', item: 'https://tldcost.io/en/tld/de/' },
      ],
    });
  });

  it('Dataset: exactly these fields, dateModified only when the data has a date', () => {
    expect(dataset('/api/')).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      '@id': 'https://tldcost.io/api/#dataset',
      name: 'API: all data as JSON',
      description: 'All prices as JSON',
      url: 'https://tldcost.io/api/',
      license: 'https://creativecommons.org/licenses/by/4.0/',
      isAccessibleForFree: true,
      creator: {
        '@type': 'Organization',
        '@id': 'https://tldcost.io/#organization',
        name: 'tldcost.io',
        url: 'https://tldcost.io/',
      },
      dateModified: '2026-12-01T10:00:00Z',
      distribution: [
        {
          '@type': 'DataDownload',
          encodingFormat: 'application/json',
          contentUrl: 'https://tldcost.io/api/v1/all.json',
        },
      ],
    });
    const undated = datasetLd({
      name: 'n',
      description: 'd',
      pagePath: '/api/',
      allJsonPath: '/api/v1/all.json',
      dateModified: null,
    });
    expect('dateModified' in undated).toBe(false);
  });

  it('serializeLd escapes <, >, &, U+2028 and U+2029, and parses back to the same object', () => {
    const ld = homeLd({ lang: 'de', description: `a </script><b>&amp; ${LS}${PS} z` });
    const text = serializeLd(ld);
    for (const ch of ['<', '>', '&', LS, PS]) expect(text.includes(ch)).toBe(false);
    expect(text).toContain('\\u2028\\u2029');
    expect(JSON.parse(text)).toEqual(ld);
  });
});

describe('a JSON-LD block under the CSP and the build steps', () => {
  it('is a data block: check-csp reports nothing, externalize-inline leaves it inline', () => {
    const page = html(block(home('de')));
    expect(cspFindings(page)).toEqual([]);
    const emitted: string[] = [];
    expect(
      externalizeInline(page, (c: string) => {
        emitted.push(c);
        return '/x';
      }),
    ).toBe(page);
    expect(emitted).toEqual([]);
  });
});

describe('structuredDataFindings', () => {
  it('passes the blocks the builders write, on every page kind and in both languages', () => {
    expect(structuredDataFindings(html(block(home('de'))), '/')).toEqual([]);
    expect(structuredDataFindings(html(block(home('en'))), '/en/')).toEqual([]);
    expect(structuredDataFindings(html(block(crumbs('/tld/de/', 'de', '/'))), '/tld/de/')).toEqual(
      [],
    );
    expect(
      structuredDataFindings(html(block(crumbs('/en/tld/de/', 'de', '/en/'))), '/en/tld/de/'),
    ).toEqual([]);
    expect(structuredDataFindings(html(block(dataset('/en/api/'))), '/en/api/')).toEqual([]);
    expect(structuredDataFindings(html(''), '/portfolio/')).toEqual([]);
    expect(structuredDataFindings(html(''), '/404.html')).toEqual([]);
  });

  it('page kinds', () => {
    expect(['/', '/en/', '/tld/de/', '/en/tld/com/', '/api/', '/en/api/'].map(ldKind)).toEqual([
      'home',
      'home',
      'tld',
      'tld',
      'api',
      'api',
    ]);
    expect(['/api/v1/', '/portfolio/', '/404.html', '/tld/', '/methodik/'].map(ldKind)).toEqual([
      'none',
      'none',
      'none',
      'none',
      'none',
    ]);
  });

  it('reports a missing, extra or wrong-type block', () => {
    expect(structuredDataFindings(html(''), '/')).toEqual([
      'JSON-LD types [], expected ["WebSite,Organization"]',
    ]);
    expect(structuredDataFindings(html(block(home('de'))), '/api/v1/')).toEqual([
      'JSON-LD types ["WebSite,Organization"], expected []',
    ]);
    expect(structuredDataFindings(html(block(home('de')) + block(home('de'))), '/')).toHaveLength(
      1,
    );
    expect(structuredDataFindings(html(block(dataset('/tld/de/'))), '/tld/de/')).toEqual([
      'JSON-LD types ["Dataset"], expected ["BreadcrumbList"]',
    ]);
  });

  it('reports invalid JSON, a raw "<" and a foreign @context', () => {
    const raw = (t: string) => html(`<script type="application/ld+json">${t}</script>`);
    expect(structuredDataFindings(raw('{"a":'), '/')[0]).toMatch(
      /^JSON-LD block is not valid JSON/,
    );
    expect(structuredDataFindings(raw('{"a":"<b>"}'), '/')).toEqual([
      'JSON-LD block holds a raw "<"',
    ]);
    const other = { ...home('de'), '@context': 'https://example.org' };
    expect(structuredDataFindings(html(block(other)), '/')).toContain(
      'JSON-LD @context is not https://schema.org',
    );
  });

  it('reports wrong URLs and language', () => {
    expect(structuredDataFindings(html(block(home('de'))), '/en/')).toEqual([
      'WebSite inLanguage de, expected en',
    ]);
    expect(
      structuredDataFindings(html(block(crumbs('/tld/de/', 'de', '/'))), '/en/tld/de/'),
    ).toEqual([
      'BreadcrumbList item 1 is https://tldcost.io/, expected https://tldcost.io/en/',
      'BreadcrumbList item 2 is https://tldcost.io/tld/de/, expected https://tldcost.io/en/tld/de/',
    ]);
    expect(
      structuredDataFindings(html(block(crumbs('/tld/com/', 'com', '/'))), '/tld/de/'),
    ).toEqual([
      'BreadcrumbList item 2 is https://tldcost.io/tld/com/, expected https://tldcost.io/tld/de/',
      'BreadcrumbList item 2 name .com, expected .de',
    ]);
    const noDownload = { ...dataset('/api/'), distribution: [] };
    expect(structuredDataFindings(html(block(noDownload)), '/api/')).toEqual([
      'Dataset has no application/json download https://tldcost.io/api/v1/all.json',
    ]);
    const otherLicense = { ...dataset('/api/'), license: 'https://example.org/l' };
    expect(structuredDataFindings(html(block(otherLicense)), '/api/')).toEqual([
      'Dataset license https://example.org/l, expected https://creativecommons.org/licenses/by/4.0/',
    ]);
  });

  it('ldBlocks reads only application/ld+json blocks', () => {
    const page = html(
      '<script src="/a.js"></script><script type="application/json">{}</script>' +
        '<script type=\'application/ld+json\'>{"x":1}</script><script>run()</script>',
    );
    expect(ldBlocks(page)).toEqual(['{"x":1}']);
  });
});
