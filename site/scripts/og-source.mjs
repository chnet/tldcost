// og-source.mjs — the page each Open Graph image is rendered from (scripts/og-images.mjs): texts
// from src/i18n/site-{de,en}.ts, the self-hosted fonts, the light-theme colours and the layout, and
// the sha256 of that page per language. tests/fixtures/og-source.json records the hashes the
// committed PNGs were rendered from; tests/unit/og-images.test.ts compares them, so a change to the
// texts, fonts, colours or layout without new PNGs fails the test.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { siteDe } from '../src/i18n/site-de.ts';
import { siteEn } from '../src/i18n/site-en.ts';

export const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const font = (f) =>
  `data:font/woff2;base64,${readFileSync(resolve(SITE, 'public/fonts', f)).toString('base64')}`;

// colours of the light theme (src/styles/tokens.css)
const C = {
  surface: '#f6f8f8',
  line: '#d3dcdc',
  ink: '#132022',
  muted: '#4e6062',
  accent: '#0a6560',
};

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

export const html = ({ lang, layout }) => `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><style>
@font-face { font-family: 'Instrument Sans'; font-weight: 400 600; src: url(${font('instrument-sans-latin.woff2')}) format('woff2'); }
@font-face { font-family: 'Instrument Sans'; font-weight: 400 600; src: url(${font('instrument-sans-latin-ext.woff2')}) format('woff2'); unicode-range: U+0100-024F, U+1E00-1EFF; }
@font-face { font-family: 'Spline Sans Mono'; font-weight: 400 600; src: url(${font('spline-sans-mono-latin.woff2')}) format('woff2'); }
html, body { margin: 0; }
body { width: 1200px; height: 630px; box-sizing: border-box; background: ${C.surface}; color: ${C.ink};
  font-family: 'Instrument Sans', sans-serif; display: flex; flex-direction: column; justify-content: center;
  padding: 0 96px; border-left: 24px solid ${C.accent}; }
.mark { font-family: 'Spline Sans Mono', monospace; font-weight: 600; font-size: 80px; line-height: 1; letter-spacing: -0.02em; }
.dot { color: ${C.accent}; }
.tagline { margin-top: 48px; font-size: 52px; line-height: 1.2; font-weight: 600; max-width: 960px; }
.principles { margin-top: 40px; padding-top: 32px; border-top: 2px solid ${C.line}; font-size: 32px; line-height: 1.3; color: ${C.muted}; }
</style></head><body>
<div class="mark">tldcost<span class="dot">.</span>io</div>
<div class="tagline">${esc(layout.tagline)}</div>
<div class="principles">${esc(layout.ogPrinciples)}</div>
</body></html>`;

/** The languages and their catalogues, in the order the PNGs are written. */
export const OG_LANGS = /** @type {const} */ ([
  ['de', siteDe],
  ['en', siteEn],
]);

/** Where og-images.mjs records the hashes of the pages it rendered. */
export const OG_SOURCE_FILE = resolve(SITE, 'tests/fixtures/og-source.json');

/** sha256 (hex) of the page of each language, as rendered now. */
export function ogSources() {
  return Object.fromEntries(
    OG_LANGS.map(([lang, msgs]) => [
      lang,
      createHash('sha256')
        .update(html({ lang, layout: msgs.layout }))
        .digest('hex'),
    ]),
  );
}
