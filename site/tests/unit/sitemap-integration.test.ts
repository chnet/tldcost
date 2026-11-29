// integrations/sitemap.mjs: the build hook writes dist/sitemap.xml from the pages Astro built.
// check-build.mjs compares the result with the dist in CI; these cases pin the hook and the XML
// escaping without a build.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import sitemap, { sitemapUrls, sitemapXml } from '../../integrations/sitemap.mjs';

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('sitemap build hook', () => {
  it('writes sitemap.xml from the built pages and logs the count', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tldcost-sitemap-'));
    dirs.push(dir);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { hooks } = sitemap();
    hooks['astro:config:done']({ config: { site: 'https://tldcost.io' } });
    hooks['astro:build:done']({
      dir: pathToFileURL(`${dir}/`),
      pages: [
        { pathname: '' },
        { pathname: 'en/' },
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
        '  <url><loc>https://tldcost.io/</loc></url>\n' +
        '  <url><loc>https://tldcost.io/en/</loc></url>\n' +
        '  <url><loc>https://tldcost.io/tld/de/</loc></url>\n' +
        '</urlset>\n',
    );
    expect(log).toHaveBeenCalledWith(`[tldcost-sitemap] 3 URLs -> ${join(dir, 'sitemap.xml')}`);
    log.mockRestore();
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
