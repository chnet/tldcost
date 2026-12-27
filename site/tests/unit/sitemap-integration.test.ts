// integrations/sitemap.mjs: the build hook writes dist/sitemap.xml from the pages Astro built.
// check-build.mjs compares the result with the dist in CI; these cases pin the hook and the XML
// escaping without a build.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import sitemap, {
  lastmodDates,
  lastmodFor,
  sitemapUrls,
  sitemapXml,
} from '../../integrations/sitemap.mjs';

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const offer = (tld: string, fetched_at: string) => ({ tld, evidence: { fetched_at } });
/** all.json as far as the sitemap reads it: .de newest 2026-12-04, .berlin 2026-12-02. */
const ALL = {
  offers: [
    offer('de', '2026-12-01T05:00:00Z'),
    offer('de', '2026-12-04T23:30:00Z'),
    offer('berlin', '2026-12-02T08:00:00.123Z'),
  ],
};

describe('sitemap build hook', () => {
  it('writes sitemap.xml from the built pages, with the data date, and logs the count', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tldcost-sitemap-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'api/v1'), { recursive: true });
    writeFileSync(join(dir, 'api/v1/all.json'), JSON.stringify(ALL));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { hooks } = sitemap();
    hooks['astro:config:done']({ config: { site: 'https://tldcost.io' } });
    hooks['astro:build:done']({
      dir: pathToFileURL(`${dir}/`),
      pages: [
        { pathname: '' },
        { pathname: 'en/' },
        { pathname: 'methodik/' },
        { pathname: 'tld/de/' },
        { pathname: 'tld/de/' },
        { pathname: '404/' },
        { pathname: '404' },
        { pathname: 'api/v1/' },
        { pathname: 'api/v1/all.json' },
        { pathname: 'robots.txt' },
      ],
    });
    expect(readFileSync(join(dir, 'sitemap.xml'), 'utf8')).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
        '  <url><loc>https://tldcost.io/</loc><lastmod>2026-12-04</lastmod></url>\n' +
        '  <url><loc>https://tldcost.io/en/</loc><lastmod>2026-12-04</lastmod></url>\n' +
        '  <url><loc>https://tldcost.io/methodik/</loc></url>\n' +
        '  <url><loc>https://tldcost.io/tld/de/</loc><lastmod>2026-12-04</lastmod></url>\n' +
        '</urlset>\n',
    );
    expect(log).toHaveBeenCalledWith(`[tldcost-sitemap] 4 URLs -> ${join(dir, 'sitemap.xml')}`);
    log.mockRestore();
  });

  it('fails the build when the built all.json is missing (no data date)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tldcost-sitemap-'));
    dirs.push(dir);
    const { hooks } = sitemap();
    hooks['astro:config:done']({ config: { site: 'https://tldcost.io' } });
    expect(() =>
      hooks['astro:build:done']({ dir: pathToFileURL(`${dir}/`), pages: [{ pathname: '' }] }),
    ).toThrow(/all\.json/);
  });
});

describe('lastmod from the data date', () => {
  it('takes the newest fetched_at per TLD and over all offers, as a UTC day', () => {
    const dates = lastmodDates(ALL);
    expect(dates.site).toBe('2026-12-04');
    expect([...dates.tlds]).toEqual([
      ['de', '2026-12-04'],
      ['berlin', '2026-12-02'],
    ]);
    // a local offset is converted to UTC before the day is taken
    expect(lastmodDates({ offers: [offer('de', '2026-12-05T00:30:00+02:00')] }).site).toBe(
      '2026-12-04',
    );
  });

  it('gives a TLD page its TLD date, home and portfolio the site date, a text page none', () => {
    const dates = lastmodDates(ALL);
    expect(lastmodFor('https://tldcost.io/tld/berlin/', dates)).toBe('2026-12-02');
    expect(lastmodFor('https://tldcost.io/en/tld/berlin/', dates)).toBe('2026-12-02');
    for (const path of ['/', '/en/', '/portfolio/', '/en/portfolio/']) {
      expect(lastmodFor(`https://tldcost.io${path}`, dates), path).toBe('2026-12-04');
    }
    // /tld/ is not a TLD page: the path below it is not one segment
    for (const path of ['/methodik/', '/en/impressum/', '/api/', '/en/api/', '/tld/']) {
      expect(lastmodFor(`https://tldcost.io${path}`, dates), path).toBeNull();
    }
  });

  it('throws for a TLD page without offers and for a fetched_at that is not a date', () => {
    expect(() => lastmodFor('https://tldcost.io/tld/shop/', lastmodDates(ALL))).toThrow(
      /no offers for the TLD page/,
    );
    expect(() => lastmodDates({ offers: [offer('de', 'yesterday')] })).toThrow(/not a date/);
    // a date-time without time zone would be read as local time of the build machine
    for (const t of ['2026-12-04T23:30:00', '2026-12-04T23:30', '2026-12-04']) {
      expect(() => lastmodDates({ offers: [offer('de', t)] }), t).toThrow(/no time zone/);
    }
    // with Z or an offset (also with a fraction) it is accepted
    for (const t of ['2026-12-05T01:00:00Z', '2026-12-04T23:30:00.5-05:00']) {
      expect(lastmodDates({ offers: [offer('de', t)] }).site, t).toBe('2026-12-05');
    }
  });

  it('writes no <lastmod> without offers or without dates', () => {
    const urls = ['https://tldcost.io/', 'https://tldcost.io/tld/de/'];
    for (const xml of [sitemapXml(urls, lastmodDates({ offers: [] })), sitemapXml(urls)]) {
      expect(xml).not.toContain('<lastmod>');
      expect(xml).toContain('<loc>https://tldcost.io/tld/de/</loc></url>');
    }
  });
});

describe('sitemapUrls and sitemapXml', () => {
  it('keeps the API pages outside /api/v1/ and sorts', () => {
    expect(sitemapUrls(['/en/api/', 'api/', '/a/'], 'https://tldcost.io')).toEqual([
      'https://tldcost.io/a/',
      'https://tldcost.io/api/',
      'https://tldcost.io/en/api/',
    ]);
  });

  it('escapes the five XML characters in a location', () => {
    expect(sitemapXml(['https://x.example/a&b<c>"d\'e/'])).toContain(
      '<loc>https://x.example/a&amp;b&lt;c&gt;&quot;d&apos;e/</loc>',
    );
    expect(sitemapUrls(["/it's&co/"], 'https://tldcost.io')).toEqual([
      "https://tldcost.io/it's&co/",
    ]);
    expect(sitemapXml(sitemapUrls(["/it's&co/"], 'https://tldcost.io'))).toContain(
      '<loc>https://tldcost.io/it&apos;s&amp;co/</loc>',
    );
  });

  it('writes an empty urlset for no pages', () => {
    expect(sitemapXml([])).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n\n</urlset>\n',
    );
  });
});
