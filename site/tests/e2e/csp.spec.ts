// The static server sends the site's CSP (infra/lib/content-security-policy.json): scripts and
// styles from 'self' only, no 'unsafe-inline'. Every page type must render, hydrate its island and
// report no CSP violation.
import { expect, test } from '@playwright/test';

const PAGES: Array<[string, string | null]> = [
  ['/', '.price-table[data-hydrated]'],
  ['/en/', '.price-table[data-hydrated]'],
  ['/tld/com/', '.price-table[data-hydrated]'],
  // pages with a JSON-LD data block (issue #71): the home pages above, a TLD page in English, the API pages
  ['/en/tld/com/', '.price-table[data-hydrated]'],
  ['/api/', null],
  ['/en/api/', null],
  ['/portfolio/', '.basket[data-hydrated]'],
  ['/en/portfolio/', '.basket[data-hydrated]'],
  ['/methodik/', null],
  ['/en/methodik/', null],
  ['/404.html', null],
];

for (const [path, island] of PAGES) {
  test(`no CSP violation on ${path}`, async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { cspViolations: string[] };
      w.cspViolations = [];
      document.addEventListener('securitypolicyviolation', (e) =>
        w.cspViolations.push(`${e.effectiveDirective} ${e.blockedURI}`),
      );
    });
    const res = await page.goto(path);
    const csp = (await res?.headerValue('content-security-policy')) ?? '';
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    if (island) await page.locator(island).waitFor({ state: 'attached' });
    // external stylesheets applied (the body would use the browser default font otherwise)
    expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).not.toMatch(
      /^"?Times/,
    );
    await page.waitForLoadState('load');
    expect(
      await page.evaluate(() => (window as unknown as { cspViolations: string[] }).cspViolations),
    ).toEqual([]);
  });
}

// Issue #71: the JSON-LD data block arrives inline under this CSP, as one block that the browser
// leaves unrun and that parses as JSON (tests/check-structured-data.mjs checks its content).
const LD_PAGES: Array<[string, string]> = [
  ['/', 'WebSite,Organization'],
  ['/en/', 'WebSite,Organization'],
  ['/tld/com/', 'BreadcrumbList'],
  ['/en/tld/com/', 'BreadcrumbList'],
  ['/api/', 'Dataset'],
  ['/en/api/', 'Dataset'],
];
for (const [path, types] of LD_PAGES) {
  test(`JSON-LD data block on ${path}`, async ({ page }) => {
    await page.goto(path);
    const blocks = page.locator('script[type="application/ld+json"]');
    await expect(blocks).toHaveCount(1);
    const ld = JSON.parse((await blocks.textContent()) ?? '') as {
      '@type'?: string;
      '@graph'?: Array<{ '@type': string }>;
    };
    expect((ld['@graph'] ?? [ld]).map((n) => n['@type']).join(',')).toBe(types);
  });
}
