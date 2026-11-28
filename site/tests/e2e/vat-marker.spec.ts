// Owner decision 5.2 („Fußnote an Preiszellen“): every price cell of a provider without a VAT
// statement carries the footnote of the provider name (no new symbol, same number, same text), in
// both views, in the price tables (start page, TLD pages) and in the portfolio calculator. Values
// and the lowest-value highlighting stay. In the fixtures that provider is echo (vat_included null).
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { computeBasket } from '@tldcost/core';
import { loadData } from '@tldcost/core/load';
import { buildBasketPayload } from '../../src/lib/basket-payload';
import { open } from './helpers';

const NOTE = 'vat-not-stated';
const PAYLOAD = buildBasketPayload(
  loadData(fileURLToPath(new URL('../fixtures/data', import.meta.url))),
);

const row = (page: Page, provider: string) =>
  page.locator(`tbody tr[data-provider-id="${provider}"]`);
const marks = (scope: Locator) => scope.locator(`a.tc-fn[href="#fn-${NOTE}"]`);

/**
 * The marker is a numbered link to the footnote, spoken as „Fußnote N“ plus the footnote text, with
 * the same number as the marker at the provider name.
 */
async function expectReadable(page: Page, mark: Locator, name: Locator): Promise<void> {
  await expect(mark).toHaveAttribute('aria-label', /^Fußnote \d+$/);
  await expect(mark).toHaveAttribute('aria-describedby', `fn-${NOTE}`);
  await expect(mark).toHaveText(/^\d+$/); // a visible number, not a colour
  await expect(mark).toHaveText((await marks(name).textContent()) ?? 'none');
  await expect(page.locator(`#fn-${NOTE}`)).toContainText('keine Angabe zur Umsatzsteuer');
}

async function axe(page: Page): Promise<string[]> {
  const result = await new AxeBuilder({ page }).analyze();
  return result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

for (const vat of ['gross', 'net'] as const) {
  test(`start page, ${vat} view: every price cell of echo is marked, no other row`, async ({
    page,
  }) => {
    await open(page, `/?tld=com${vat === 'net' ? '&vat=net' : ''}`);
    const echo = row(page, 'echo');
    // the price columns shown by default (renewal and transfers are hidden by default)
    for (const col of ['setup', 'year1', 'year2', 'year3', 'sum_2y', 'sum_3y', 'sum_5y']) {
      await expect(marks(echo.locator(`td[data-col="${col}"]`))).toHaveCount(1);
    }
    await expect(marks(echo.locator('td[data-col="country"]'))).toHaveCount(0);
    await expect(marks(echo.locator('th'))).toHaveCount(1); // the name keeps its note
    await expectReadable(page, marks(echo.locator('td[data-col="year1"]')), echo.locator('th'));
    await expect(page.locator(`.tc-notes li[id^="fn-${NOTE}"]`)).toHaveCount(1); // one footnote
    const others = page.locator('tbody tr[data-provider-id]:not([data-provider-id="echo"])');
    await expect(marks(others)).toHaveCount(0);
    // highlighting unchanged: in the gross view echo has the lowest .com year 1 and keeps tc-best
    // next to the marker; in the net view other rows are lower (tests/unit/rows.test.ts compares
    // the highlighting with and without the markers in both views)
    if (vat === 'gross')
      await expect(echo.locator('td[data-col="year1"]')).toHaveClass(/\btc-best\b/);
    expect(await axe(page)).toEqual([]);
  });
}

test('TLD page without JavaScript: the markers are in the static HTML', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/tld/de/');
  const echo = row(page, 'echo');
  await expect(marks(echo.locator('td[data-col="year1"]'))).toHaveCount(1);
  await expectReadable(page, marks(echo.locator('td[data-col="year1"]')), echo.locator('th'));
  await expect(marks(row(page, 'bravo'))).toHaveCount(0);
  await context.close();
});

for (const vat of ['gross', 'net'] as const) {
  test(`portfolio calculator, ${vat} view: subtotals, total and mix lines of echo marked`, async ({
    page,
  }) => {
    await page.goto(`/portfolio/?basket=de:1,com:1${vat === 'net' ? '&vat=net' : ''}`);
    await page.locator('.basket[data-hydrated]').waitFor({ state: 'attached' });
    const echo = row(page, 'echo');
    await expect(marks(echo.locator('td[data-col="total"]'))).toHaveCount(1);
    await expect(marks(echo.locator('td[data-col="tld-com"]'))).toHaveCount(1);
    await expect(marks(echo.locator('th'))).toHaveCount(1);
    await expectReadable(page, marks(echo.locator('td[data-col="total"]')), echo.locator('th'));
    const others = page.locator('tbody tr[data-provider-id]:not([data-provider-id="echo"])');
    await expect(marks(others.locator('td'))).toHaveCount(0);
    // the cheapest mix: a line served by a provider without VAT statement is marked too
    const r = computeBasket(
      PAYLOAD.offers,
      [
        { tld: 'de', count: 1 },
        { tld: 'com', count: 1 },
      ],
      3,
      'new',
      { price: vat, providers: PAYLOAD.providers, fx: PAYLOAD.fx },
    );
    for (const l of r.mix.lines) {
      await expect(marks(page.locator(`tr.tc-mix td[data-col="tld-${l.tld}"]`))).toHaveCount(
        l.vatNotStated && l.subtotal !== null ? 1 : 0,
      );
    }
    await expect(marks(page.locator('tr.tc-mix td[data-col="total"]'))).toHaveCount(
      r.mix.vatNotStated && r.mix.total !== null ? 1 : 0,
    );
    expect(await axe(page)).toEqual([]);
  });
}
