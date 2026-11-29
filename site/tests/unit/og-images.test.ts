// The Open Graph images (public/og/, rendered by scripts/og-images.mjs): one PNG per language,
// 1200 × 630, small enough for link previews, and rendered from the current page (texts, fonts,
// colours, layout: tests/fixtures/og-source.json, scripts/og-source.mjs).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OG_LANGS, OG_SOURCE_FILE, ogSources } from '../../scripts/og-source.mjs';

describe.each(['de', 'en'])('public/og/%s.png', (lang) => {
  const png = readFileSync(new URL(`../../public/og/${lang}.png`, import.meta.url));
  it('is a PNG of 1200 × 630', () => {
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(png.subarray(12, 16).toString('ascii')).toBe('IHDR');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
  });
  it('stays under 300 KB', () => {
    expect(png.length).toBeLessThan(300 * 1024);
  });
});

describe('Open Graph images are current', () => {
  it('each PNG was rendered from the page the texts give now', () => {
    const recorded = (JSON.parse(readFileSync(OG_SOURCE_FILE, 'utf8')) as { sha256: unknown })
      .sha256;
    expect(
      ogSources(),
      'the OG page changed (tagline, ogPrinciples, fonts, colours or layout): run `node scripts/og-images.mjs` in site/ and commit public/og/ with tests/fixtures/og-source.json',
    ).toEqual(recorded);
  });

  it('covers exactly the committed languages', () => {
    expect(OG_LANGS.map(([lang]) => lang)).toEqual(['de', 'en']);
  });
});
