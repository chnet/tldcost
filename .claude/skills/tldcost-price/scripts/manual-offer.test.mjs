// Tests of the class "manual" path of the tldcost-price skill. They run against the repository's
// data/ (read only; validation uses a temporary copy) and need the build (npm run typecheck).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatAmount, parseAmount } from './lib.mjs';
import {
  buildManualOffer,
  issueForms,
  prRows,
  sourceUrlFindings,
  validateOffer,
} from './manual-offer.mjs';

const NOW = new Date('2026-11-28T09:00:00Z');
const URL_HE = 'https://www.hosteurope.de/Domain-Namen/Preis/';
// Format test input. The quote is a made-up sample in the shape of a price row, not page text.
const QUOTE =
  '.de 0,08 € /Monat im 1. Jahr, danach 0,99 € /Monat. Einrichtung 0,00 €. Preise inkl. MwSt.';
const base = (over = {}) => ({
  provider: 'host-europe',
  tld: 'de',
  source_url: URL_HE,
  fetched_at: '2026-11-28T08:15:00Z',
  quote: QUOTE,
  currency: 'EUR',
  vat_included: true,
  unit: 'month',
  register: '0,08',
  register_regular: '0,99',
  renew: '0,99',
  setup: '0,00',
  promo: {
    conditions: '.de & .com nur für Neukunden, Neuregistrierungen und eine pro Kunde.',
    valid_until: null,
  },
  ...over,
});
const build = (r) => buildManualOffer(r, { now: NOW });

describe('parseAmount', () => {
  it('reads decimal comma and point into integer cents', () => {
    assert.equal(parseAmount('0,99'), 99);
    assert.equal(parseAmount('11.62'), 1162);
    assert.equal(parseAmount('1,5'), 150);
    assert.equal(parseAmount('0'), 0);
    assert.equal(parseAmount('1234567'), 123456700);
  });
  it('refuses thousands separators, signs, symbols, spaces and numbers', () => {
    for (const bad of ['1.234,56', '1,234.56', '-1', '€1', '1 ', '1,999', '', '0x10']) {
      assert.throws(() => parseAmount(bad), RangeError, bad);
    }
    assert.throws(() => parseAmount(0.99), TypeError);
  });
  it('formats cents for display only', () => {
    assert.equal(formatAmount(1162, 'USD'), '11.62 USD');
    assert.equal(formatAmount(8, 'EUR'), '0.08 EUR');
    assert.equal(formatAmount(null, 'EUR'), 'unknown');
  });
});

describe('sourceUrlFindings', () => {
  const site = 'https://www.hosteurope.de/';
  it('accepts the public price page of the provider', () => {
    assert.deepEqual(sourceUrlFindings(URL_HE, site), []);
  });
  it('refuses other hosts, http, login/cart pages, coupons and credentials', () => {
    assert.match(sourceUrlFindings('https://example.com/p', site)[0], /not the provider's site/);
    assert.match(sourceUrlFindings('http://www.hosteurope.de/x', site)[0], /https/);
    assert.match(sourceUrlFindings('https://www.hosteurope.de/login/', site).join(), /login/);
    assert.match(sourceUrlFindings('https://www.hosteurope.de/warenkorb', site).join(), /login/);
    assert.match(sourceUrlFindings('https://kunden.hosteurope.de/x', site).join(), /login/);
    assert.match(
      sourceUrlFindings('https://www.hosteurope.de/p?gutschein=X', site).join(),
      /coupon/,
    );
    assert.match(sourceUrlFindings('https://u:p@www.hosteurope.de/p', site).join(), /credentials/);
    assert.match(sourceUrlFindings('not a url', site)[0], /not a URL/);
  });
});

describe('buildManualOffer', () => {
  it('builds the exact offer format and keeps the stored hand-maintained fields', async () => {
    const r = await build(base());
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    const o = r.offer;
    assert.equal(o.schema_version, 2);
    assert.deepEqual(
      {
        year1: o.price.year1,
        year1_regular: o.price.year1_regular,
        renewal: o.price.renewal,
        setup: o.price.setup,
        unit: o.price.unit,
      },
      { year1: 8, year1_regular: 99, renewal: 99, setup: 0, unit: 'month' },
    );
    assert.deepEqual(o.evidence, {
      source_url: URL_HE,
      fetched_at: '2026-11-28T08:15:00Z',
      method: 'manual',
      quote: QUOTE,
      confidence: 'medium',
    });
    assert.equal(o.evidence.evidence_hash, undefined);
    assert.equal(o.provider_verified, false);
    // stored promo limit and features stay (scraper mergeOffer/mergePromo)
    assert.equal(o.promo.max_per_customer, 1);
    assert.equal(o.promo.limit_scope, 'per_customer');
    assert.deepEqual(o.features, { whois_privacy: 'n/a' });
    assert.deepEqual(r.gate, []);
    assert.equal(r.change.kind, 'refreshed');
    assert.equal(r.file, join('data', 'offers', 'host-europe', 'de.json'));
    assert.match(r.warnings.join(), /price\.transfer_in kept from the stored offer/);
  });

  it('passes validate-data on a copy of data/ (offer and history)', async () => {
    const r = await build(base());
    const { findings, history } = await validateOffer(r.offer);
    assert.deepEqual(findings, []);
    assert.equal(history, undefined); // same price state: no new history entry
  });

  it('prints every hit of the 30 % rule (scraper gate) and appends the history entry', async () => {
    const quote =
      '.de 0,08 € /Monat im 1. Jahr, danach 1,49 € /Monat. Einrichtung 0,00 €. Preise inkl. MwSt.';
    const r = await build(base({ quote, register_regular: '1,49', renew: '1,49' }));
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.gate.length, 2);
    assert.match(r.gate[0], /^year1_regular 99 -> 149 \(51 %/);
    assert.match(r.gate[1], /^renewal 99 -> 149 \(51 %/);
    const { findings, history } = await validateOffer(r.offer);
    assert.deepEqual(findings, []);
    assert.equal(history.entries.at(-1).date, '2026-11-28');
    assert.match(prRows(r), /Needs a human check[\s\S]*renewal 99 -> 149/);
  });

  it('a change within 30 % passes the gate', async () => {
    const quote =
      '.de 0,08 € /Monat im 1. Jahr, danach 1,19 € /Monat. Einrichtung 0,00 €. Preise inkl. MwSt.';
    const r = await build(base({ quote, register_regular: '1,19', renew: '1,19' }));
    assert.deepEqual(r.gate, []);
    assert.equal(r.change.kind, 'changed');
  });

  it('flags a known fee that becomes unknown (unknownFees) and a fee rising from 0', async () => {
    const a = await build(base({ setup: null }));
    assert.match(a.gate.join(), /setup 0 -> null: a known fee became unknown/);
    const quote = `${QUOTE} Einrichtung 5,00 €`;
    const b = await build(base({ quote, setup: '5,00' }));
    assert.match(b.gate.join(), /setup 0 -> 500 \(from 0\)/);
  });

  it('flags a VAT mode or unit change as a gate hit', async () => {
    const r = await build(base({ vat_included: false }));
    assert.match(r.gate.join(), /vat_included changed/);
  });

  it('refuses amounts that are not in the quote', async () => {
    const r = await build(base({ renew: '0,89' }));
    assert.equal(r.ok, false);
    assert.match(r.errors.join(), /renew "0,89" does not appear in the quote/);
  });

  it('refuses providers of the class "automatic", excluded and unknown providers', async () => {
    const a = await build(base({ provider: 'strato' }));
    assert.match(a.errors[0], /collected automatically/);
    const m = await build(base({ provider: 'inwx' }));
    assert.match(m.errors[0], /collected automatically/);
    const x = await build(base({ provider: 'contabo' }));
    assert.match(x.errors[0], /class excluded/);
    const u = await build(base({ provider: 'no-such-registrar' }));
    assert.match(u.errors[0], /class unknown/);
  });

  it('refuses unknown keys, bad times, personal data and a high confidence', async () => {
    const r = await build(base({ provider_verified: true }));
    assert.match(r.errors.join(), /unknown key "provider_verified"/);
    assert.match((await build(base({ fetched_at: '2026-11-28 08:15' }))).errors.join(), /UTC/);
    assert.match(
      (await build(base({ fetched_at: '2026-11-29T08:15:00Z' }))).errors.join(),
      /future/,
    );
    assert.match(
      (await build(base({ quote: `${QUOTE} max@example.org` }))).errors.join(),
      /personal data/,
    );
    assert.match((await build(base({ confidence: 'high' }))).errors.join(), /confidence/);
    assert.match((await build(base({ quote: ' ' }))).errors.join(), /quote is required/);
  });

  it('warns when the reading is older than 30 days', async () => {
    const r = await build(base({ fetched_at: '2026-10-20T08:00:00Z' }));
    assert.match(r.warnings.join(), /older than 30 days/);
  });

  it('checks promo and list price against each other', async () => {
    const noPromo = await build(base({ promo: null }));
    assert.match(noPromo.errors.join(), /give the promo/);
    const q = '.de 0,99 € /Monat. Einrichtung 0,00 €. Preise inkl. MwSt.';
    const promoSame = await build(base({ quote: q, register: '0,99' }));
    assert.match(promoSame.errors.join(), /promo needs a register price below/);
    // no promo and no register_regular: the price read is the list price
    const reading = base({ quote: q, register: '0,99', renew: '0,99', promo: null });
    delete reading.register_regular;
    const plain = await build(reading);
    assert.equal(plain.ok, true, JSON.stringify(plain.errors));
    assert.equal(plain.offer.price.year1_regular, 99);
    assert.equal(plain.offer.promo, null);
  });

  it('validate-data catches a missing VAT statement for an EU provider', async () => {
    const r = await build(base({ vat_included: null }));
    const { findings } = await validateOffer(r.offer);
    assert.match(findings.join(), /vat_included null is only allowed for non-EU providers/);
    // the price history does not take a VAT mode change: reported, not thrown
    assert.match(
      findings.join(),
      /^history: host-europe\/de: currency, price unit or VAT mode changed/m,
    );
    assert.ok(
      findings.every((f) => f.startsWith('data/') || f.startsWith('history: ')),
      findings.join(),
    );
  });

  it('writes one issue form per changed price field, with the form ids', async () => {
    const quote =
      '.de 0,08 € /Monat im 1. Jahr, danach 1,49 € /Monat. Einrichtung 0,00 €. Preise inkl. MwSt.';
    const r = await build(base({ quote, register_regular: '1,49', renew: '1,49' }));
    const forms = issueForms(r);
    assert.deepEqual(
      forms.map((f) => f.fields.feld),
      ['price.renewal', 'price.year1_regular'],
    );
    assert.equal(forms[0].fields.wert_richtig, '1.49 EUR brutto pro Monat');
    assert.equal(forms[0].fields.wert_tabelle, '0.99 EUR brutto pro Monat');
    assert.equal(forms[0].fields.geprueft_am, '2026-11-28');
    assert.match(
      forms[0].url,
      /^https:\/\/github\.com\/chnet\/tldcost\/issues\/new\?template=preis-falsch\.yml&/,
    );
  });
});

describe('manual-offer CLI', () => {
  const cli = fileURLToPath(new URL('./manual-offer.mjs', import.meta.url));
  const runCli = (reading, args = []) => {
    const dir = mkdtempSync(join(tmpdir(), 'tldcost-price-cli-'));
    try {
      const file = join(dir, 'reading.json');
      writeFileSync(file, JSON.stringify(reading));
      return spawnSync(process.execPath, [cli, file, ...args], { encoding: 'utf8' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  // fetched_at must not be in the future of the real clock here
  const past = (over) => base({ fetched_at: '2026-11-20T08:00:00Z', ...over });
  it('exit 0 and the PR table for a reading without changes', () => {
    const r = runCli(past(), ['--format', 'pr']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /no price change, evidence refreshed/);
  });
  it('exit 3 for gate hits; --write refuses without --human-checked', () => {
    const quote =
      '.de 0,08 € /Monat im 1. Jahr, danach 1,49 € /Monat. Einrichtung 0,00 €. Preise inkl. MwSt.';
    const r = runCli(past({ quote, register_regular: '1,49', renew: '1,49' }), ['--write']);
    assert.equal(r.status, 3);
    assert.match(r.stderr, /GATE \(human check needed\): renewal 99 -> 149/);
    assert.match(r.stderr, /not written/);
  });
  it('exit 2 for a refused reading', () => {
    const r = runCli(past({ provider: 'strato' }));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /Reading refused/);
  });
});
