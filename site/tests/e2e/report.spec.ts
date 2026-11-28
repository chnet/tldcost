// Report routes (REPORT_VIA 'github', src/lib/report.mjs): every report or suggestion link opens a
// GitHub issue form, and next to it the site says that issues are public (no personal data) and
// names the e-mail route without a GitHub account, in the page language (REPORT_NOTES).
// Impressum and Datenschutz are owner-approved texts and not checked here.
import { expect, test, type Page } from '@playwright/test';
import { PRIVACY_REPORTING, REPORT_NOTES } from '../../src/lib/report.mjs';
import { open } from './helpers';

const FORM = {
  anbieter: 'https://github.com/chnet/tldcost/issues/new?template=anbieter-vorschlagen.yml',
  preis: 'https://github.com/chnet/tldcost/issues/new?template=preis-falsch.yml',
};

const href = async (page: Page, selector: string) =>
  (await page.locator(selector).first().getAttribute('href')) ?? '';

for (const [path, lang, question, link] of [
  ['/', 'de', 'Anbieter fehlt?', 'Vorschlagen'],
  ['/tld/de/', 'de', 'Anbieter fehlt?', 'Vorschlagen'],
  ['/en/', 'en', 'Provider missing?', 'Suggest one'],
] as const) {
  test(`${path}: "${question}" opens the issue form, with the public-issue note`, async ({
    page,
  }) => {
    await page.goto(path);
    const p = page.locator('p.suggest-provider');
    await expect(p).toContainText(question);
    await expect(p.getByRole('link', { name: link })).toHaveAttribute('href', FORM.anbieter);
    await expect(p).toContainText(REPORT_NOTES[lang].privacy);
    await expect(p).toContainText(REPORT_NOTES[lang].noGithub);
  });
}

for (const [path, lang, suggest, report, other] of [
  ['/methodik/', 'de', 'Anbieter vorschlagen', 'Fehler melden', 'en'],
  ['/en/methodik/', 'en', 'Suggest a provider', 'Report an error', 'de'],
] as const) {
  test(`${path}: suggest and report links open the issue forms, notes in the page language`, async ({
    page,
  }) => {
    await page.goto(path);
    const main = page.locator('main');
    expect(await href(page, `main a:text-is("${suggest}")`)).toBe(FORM.anbieter);
    expect(await href(page, `main a:text-is("${report}")`)).toBe(FORM.preis);
    await expect(main).toContainText(REPORT_NOTES[lang].privacy);
    await expect(main).toContainText(REPORT_NOTES[lang].noGithub);
    await expect(main).not.toContainText(REPORT_NOTES[other].privacy);
  });
}

for (const [path, lang, other] of [
  ['/api/', 'de', 'en'],
  ['/en/api/', 'en', 'de'],
] as const) {
  test(`${path}: the report link opens the correction form, notes in the page language`, async ({
    page,
  }) => {
    await page.goto(path);
    const item = page.locator('main li', { has: page.locator(`a[href="${FORM.preis}"]`) });
    await expect(item).toHaveCount(1);
    await expect(item).toContainText(REPORT_NOTES[lang].privacy);
    await expect(item).toContainText(REPORT_NOTES[lang].noGithub);
    await expect(item).not.toContainText(REPORT_NOTES[other].privacy);
  });
}

for (const path of [
  '/',
  '/tld/de/',
  '/methodik/',
  '/changelog/',
  '/lizenz/',
  '/api/',
  '/en/api/',
]) {
  test(`${path}: no mailto report link in GitHub mode`, async ({ page }) => {
    await page.goto(path);
    await expect(page.locator('main a[href^="mailto:"][href*="subject=tldcost"]')).toHaveCount(0);
  });
}

// REPO_PUBLIC true (src/lib/report.mjs): pages link into github.com/chnet/tldcost. Issue and pull
// request numbers from before 19.11.2026 belong to the private predecessor repository, so no page
// links an issue or pull request by number.
test('repo links on the built pages: present, and never to an issue or PR number', async ({
  request,
}) => {
  const sitemap = await (await request.get('/sitemap.xml')).text();
  const paths = [...sitemap.matchAll(/<loc>https:\/\/tldcost\.io(\/[^<]*)<\/loc>/g)].map(
    (m) => m[1] ?? '/',
  );
  expect(paths.length).toBeGreaterThan(5);
  const repoLinks = /<a\b[^>]*\bhref="(https:\/\/github\.com\/chnet\/tldcost[^"]*)"/gi;
  const all: string[] = [];
  const numbered: string[] = [];
  for (const path of [...paths, '/404.html']) {
    const html = await (await request.get(path)).text();
    for (const m of html.matchAll(repoLinks)) {
      all.push(`${path}: ${m[1]}`);
      if (/\/(issues|pull)\/\d/.test(m[1] ?? '')) numbered.push(`${path}: ${m[1]}`);
    }
  }
  expect(all.length).toBeGreaterThan(0);
  expect(numbered).toEqual([]);
});

test('footer links the source code on GitHub instead of the pending notice', async ({ page }) => {
  await page.goto('/');
  const footer = page.locator('footer');
  await expect(footer.locator('a', { hasText: 'GitHub' })).toHaveAttribute(
    'href',
    'https://github.com/chnet/tldcost',
  );
  await expect(footer).not.toContainText('Der Quellcode wird in Kürze veröffentlicht.');
});

// :::nur-oeffentlich text now that the repository is public (repo-blocks.mjs); the private variants
// and the directive markers never show.
test('text pages show the public-repo wording, not the private one', async ({ page }) => {
  await page.goto('/methodik/');
  const methodik = page.locator('main');
  await expect(methodik).toContainText('Alle Daten liegen offen im GitHub-Repository');
  await expect(methodik).not.toContainText('Alle Daten liegen offen als JSON unter /api/');
  await page.goto('/changelog/');
  const changelog = page.locator('main');
  await expect(changelog).toContainText('Nach Anbieter oder TLD filtern');
  await expect(changelog).toContainText('Seit der Veröffentlichung des Repositorys am 19.11.2026');
  await expect(changelog).not.toContainText(
    'jede Änderung an den Daten ein Commit im öffentlichen Repository',
  );
  for (const path of ['/methodik/', '/changelog/']) {
    await page.goto(path);
    await expect(page.locator('main')).not.toContainText(':::');
  }
});

// Owner decision 7.2 and 8.2 („Link ergänzen“): right after the public-issue note of every report
// link, lead + a link to section 7 of the privacy policy + end, in the page language
// (PRIVACY_REPORTING, the approved wording).
const sentence = (lang: 'de' | 'en') => {
  const { lead, text, end } = PRIVACY_REPORTING[lang];
  return `${lead}${text}${end}`;
};
const privacyLinks = (page: Page, scope: string, lang: 'de' | 'en') =>
  page.locator(`${scope} a[href="${PRIVACY_REPORTING[lang].path}"]`, {
    hasText: PRIVACY_REPORTING[lang].text,
  });
const ISSUE_LINKS = 'a[href^="https://github.com/chnet/tldcost/issues/new"]';

for (const [path, lang, scope] of [
  ['/', 'de', 'p.suggest-provider'],
  ['/tld/de/', 'de', 'p.suggest-provider'],
  ['/en/', 'en', 'p.suggest-provider'],
  ['/methodik/', 'de', 'main'],
  ['/en/methodik/', 'en', 'main'],
  ['/api/', 'de', 'main li:has(a[href*="template=preis-falsch.yml"])'],
  ['/en/api/', 'en', 'main li:has(a[href*="template=preis-falsch.yml"])'],
] as const) {
  test(`${path}: every report link has the privacy link next to it (${lang})`, async ({ page }) => {
    await page.goto(path);
    const reports = await page.locator(`${scope} ${ISSUE_LINKS}`).count();
    expect(reports).toBeGreaterThan(0);
    await expect(privacyLinks(page, scope, lang)).toHaveCount(reports);
    await expect(page.locator(scope).first()).toContainText(
      `${REPORT_NOTES[lang].privacy} ${sentence(lang)} ${REPORT_NOTES[lang].noGithub}`,
    );
  });
}

for (const [path, lang] of [
  ['/?tld=de', 'de'],
  ['/en/?tld=de', 'en'],
] as const) {
  test(`${path}: the row detail's report line has the privacy link (${lang})`, async ({ page }) => {
    await open(page, path);
    await page.locator('tbody tr[data-provider-id] .tc-detail-toggle').first().click();
    const source = page.locator('tr.tc-detail-row .tc-source');
    await expect(source.locator(ISSUE_LINKS)).toHaveCount(1);
    await expect(privacyLinks(page, 'tr.tc-detail-row .tc-source', lang)).toHaveCount(1);
    await expect(source).toContainText(`${REPORT_NOTES[lang].privacy} ${sentence(lang)}`);
  });
}

for (const lang of ['de', 'en'] as const) {
  test(`the privacy link target exists in the build: section 7 heading (${lang})`, async ({
    page,
  }) => {
    const { path } = PRIVACY_REPORTING[lang];
    const [page_, id] = path.split('#') as [string, string];
    await page.goto(page_);
    const heading = page.locator(`main h2[id="${id}"]`);
    await expect(heading).toHaveCount(1);
    await expect(heading).toHaveText(/^7\. /);
  });
}
