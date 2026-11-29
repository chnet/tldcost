#!/usr/bin/env node
// og-images.mjs — renders the Open Graph images public/og/de.png and public/og/en.png
// (1200 × 630). Offline: Playwright's Chromium (already a dev dependency for the e2e tests), the
// self-hosted fonts from public/fonts/ inlined as data URLs, the colours of the light theme
// (src/styles/tokens.css) and the texts from src/i18n/site-{de,en}.ts. No external service.
// The PNGs are committed; run this again after a change to the tagline or the OG texts and commit
// the result together with tests/fixtures/og-source.json, which this script rewrites (the sha256
// of each rendered page, see scripts/og-source.mjs). tests/unit/og-images.test.ts checks format,
// dimensions and size, and that the PNGs match the current texts; the e2e test "Open Graph" in
// tests/e2e/i18n.spec.ts checks the meta tags and the served file.
//
// usage (in site/): node scripts/og-images.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { html, OG_LANGS, OG_SOURCE_FILE, ogSources, SITE } from './og-source.mjs';

const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 630 },
    deviceScaleFactor: 1,
  });
  // nothing leaves the machine: every request except the inline document is refused
  await page.route('**/*', (route) => route.abort());
  mkdirSync(resolve(SITE, 'public/og'), { recursive: true });
  for (const [lang, msgs] of OG_LANGS) {
    await page.setContent(html({ lang, layout: msgs.layout }));
    // runs in the page: wait until the inline fonts are in use
    await page.waitForFunction('document.fonts.status === "loaded"');
    const out = resolve(SITE, `public/og/${lang}.png`);
    await page.screenshot({ path: out, type: 'png' });
    process.stdout.write(`${out}\n`);
  }
  // the pages these PNGs come from, for the freshness test
  writeFileSync(
    OG_SOURCE_FILE,
    `${JSON.stringify({ $comment: 'sha256 of the page each public/og PNG was rendered from; written by scripts/og-images.mjs', sha256: ogSources() }, null, 2)}\n`,
  );
  process.stdout.write(`${OG_SOURCE_FILE}\n`);
} finally {
  await browser.close();
}
