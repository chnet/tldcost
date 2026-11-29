// Tests of the class "manual" path of the tldcost-price skill. They use a temporary data/ with
// their own offers (test-fixtures.mjs) and need the build: run "npm run validate" before "npm test".
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, amountInQuote, formatAmount, parseAmount, readJson } from './lib.mjs';
import {
  buildManualOffer,
  issueForms,
  prRows,
  sourceUrlFindings,
  validateOffer,
  writeOffer,
} from './manual-offer.mjs';
import { assertBuilt, makeData, manualOffer, operatorOffer } from './test-fixtures.mjs';

assertBuilt();

const NOW = new Date('2026-11-28T09:00:00Z');
const URL_HE = 'https://www.hosteurope.de/Domain-Namen/Preis/';
// Made-up sample text in the shape of a price row, not page text.
const QUOTE =
  '.de 0,08 € /Monat im 1. Jahr, danach 0,99 € /Monat. Einrichtung 0,00 €. Preise inkl. MwSt.';
const QUOTE_149 =
  '.de 0,08 € /Monat im 1. Jahr, danach 1,49 € /Monat. Einrichtung 0,00 €. Preise inkl. MwSt.';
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
  promo: { conditions: 'Test promo: one domain per customer.', valid_until: null },
  ...over,
});

let fixture;
before(async () => {
  fixture = await makeData({ providers: ['host-europe', 'contabo'], offers: [manualOffer()] });
});
after(() => fixture?.cleanup());
const build = (r) => buildManualOffer(r, { now: NOW, dataDir: fixture.dataDir });
const validate = (offer) => validateOffer(offer, { dataDir: fixture.dataDir });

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

describe('amountInQuote (whole number, not a substring)', () => {
  it('finds the amount as a whole number', () => {
    assert.equal(amountInQuote('0,99', 'danach 0,99 € /Monat'), true);
    assert.equal(amountInQuote('0,99', 'nur 0,99.'), true);
    assert.equal(amountInQuote('11.62', '$11.62/yr'), true);
    assert.equal(amountInQuote('0', 'Einrichtung 0 €'), true);
  });
  it('refuses a shorter or longer number around it', () => {
    assert.equal(amountInQuote('0,9', '0,99 €'), false);
    assert.equal(amountInQuote('9,99', '19,99 €'), false);
    assert.equal(amountInQuote('1,5', '1,50 €'), false);
    assert.equal(amountInQuote('0,99', '10,99 €'), false);
    assert.equal(amountInQuote('1.62', '11.62'), false);
    assert.equal(amountInQuote('0', '0,00 €'), false);
  });
  it('treats the amount as text, not as a pattern', () => {
    assert.equal(amountInQuote('1.62', '1x62'), false);
  });
});

describe('sourceUrlFindings', () => {
  const he = { hosts: ['www.hosteurope.de'], query: [] };
  it('accepts an allowed host, also a host that is not the provider website (Route 53 PDF)', () => {
    assert.deepEqual(sourceUrlFindings(URL_HE, he), []);
    const r53 = { hosts: ['d32ze2gidvkk54.cloudfront.net'], query: [] };
    assert.deepEqual(sourceUrlFindings('https://d32ze2gidvkk54.cloudfront.net/x.pdf', r53), []);
  });
  it('refuses other hosts (also subdomains), http, private pages, credentials', () => {
    assert.match(sourceUrlFindings('https://example.com/p', he)[0], /not an allowed source/);
    assert.match(sourceUrlFindings('https://shop.hosteurope.de/p', he)[0], /not an allowed source/);
    assert.match(sourceUrlFindings('http://www.hosteurope.de/x', he).join(), /https/);
    assert.match(sourceUrlFindings('https://www.hosteurope.de/login/', he).join(), /login/);
    assert.match(sourceUrlFindings('https://www.hosteurope.de/warenkorb', he).join(), /login/);
    assert.match(sourceUrlFindings('https://u:p@www.hosteurope.de/p', he).join(), /credentials/);
    assert.match(sourceUrlFindings('not a url', he)[0], /not a URL/);
  });
  it('refuses personal data in the path or the query values', () => {
    const cf = { hosts: ['www.cloudflare.com'], query: ['q'] };
    const probe = 'https://www.cloudflare.com/domains/search?q=jane@example.com';
    assert.match(sourceUrlFindings(probe, cf).join(), /personal data \(path or query\)/);
    const encoded = 'https://www.cloudflare.com/domains/search?q=jane%40example.com';
    assert.match(sourceUrlFindings(encoded, cf).join(), /personal data/);
    const path = 'https://www.hosteurope.de/kundennummer/123/';
    assert.match(sourceUrlFindings(path, he).join(), /personal data/);
    assert.deepEqual(sourceUrlFindings('https://www.cloudflare.com/domains/search?q=abc', cf), []);
  });
  it('allows only the listed query keys (default none)', () => {
    assert.match(sourceUrlFindings(`${URL_HE}?ref=x`, he).join(), /query parameter "ref"/);
    assert.match(sourceUrlFindings(`${URL_HE}?gutschein=X`, he).join(), /coupon/);
    const cf = { hosts: ['www.cloudflare.com'], query: ['q'] };
    assert.deepEqual(sourceUrlFindings('https://www.cloudflare.com/p/?q=x', cf), []);
    assert.match(sourceUrlFindings('https://www.cloudflare.com/p/?q=x&s=1', cf).join(), /"s"/);
  });
});

describe('buildManualOffer', () => {
  it('builds the exact offer format and keeps the stored hand-maintained fields', async () => {
    const r = await build(base());
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    const o = r.offer;
    assert.equal(o.schema_version, 2);
    const { year1, year1_regular, renewal, setup, unit } = o.price;
    assert.deepEqual(
      { year1, year1_regular, renewal, setup, unit },
      { year1: 8, year1_regular: 99, renewal: 99, setup: 0, unit: 'month' },
    );
    assert.deepEqual(o.evidence, {
      source_url: URL_HE,
      fetched_at: '2026-11-28T08:15:00Z',
      method: 'manual',
      quote: QUOTE,
      confidence: 'medium',
    });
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

  it('passes validate-data on a copy of the data (offer and history)', async () => {
    const r = await build(base());
    const { findings, history } = await validate(r.offer);
    assert.deepEqual(findings, []);
    assert.equal(history, undefined); // same price state: no new history entry
  });

  it('prints every hit of the 30 % rule (scraper gate) and appends the history entry', async () => {
    const r = await build(base({ quote: QUOTE_149, register_regular: '1,49', renew: '1,49' }));
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.gate.length, 2);
    assert.match(r.gate[0], /^year1_regular 99 -> 149 \(51 %/);
    assert.match(r.gate[1], /^renewal 99 -> 149 \(51 %/);
    const { findings, history } = await validate(r.offer);
    assert.deepEqual(findings, []);
    assert.equal(history.entries.at(-1).date, '2026-11-28');
    assert.match(prRows(r), /Needs a human check[\s\S]*renewal 99 -> 149/);
  });

  it('a change within 30 % passes the gate', async () => {
    const quote = QUOTE.replace('0,99', '1,19');
    const r = await build(base({ quote, register_regular: '1,19', renew: '1,19' }));
    assert.deepEqual(r.gate, []);
    assert.equal(r.change.kind, 'changed');
  });

  it('flags a known fee that becomes unknown (unknownFees) and a fee rising from 0', async () => {
    const a = await build(base({ setup: null }));
    assert.match(a.gate.join(), /setup 0 -> null: a known fee became unknown/);
    const b = await build(base({ quote: `${QUOTE} Einrichtung 5,00 €`, setup: '5,00' }));
    assert.match(b.gate.join(), /setup 0 -> 500 \(from 0\)/);
  });

  it('flags a VAT mode change as a gate hit', async () => {
    const r = await build(base({ vat_included: false }));
    assert.match(r.gate.join(), /vat_included changed/);
  });

  it('refuses amounts that are not in the quote as a whole number', async () => {
    const r = await build(base({ renew: '0,89' }));
    assert.equal(r.ok, false);
    assert.match(r.errors.join(), /renew "0,89" does not appear in the quote as a whole number/);
    const short = await build(base({ renew: '0,9' }));
    assert.match(short.errors.join(), /renew "0,9" does not appear/);
    const longer = await build(base({ quote: `${QUOTE} Verlängerung 19,99 €`, renew: '9,99' }));
    assert.match(longer.errors.join(), /renew "9,99" does not appear/);
  });

  it('refuses providers of the class "automatic", excluded and unknown providers', async () => {
    const a = await build(base({ provider: 'strato' }));
    assert.match(a.errors[0], /collected automatically/);
    const m = await build(base({ provider: 'netcup' }));
    assert.match(m.errors[0], /collected automatically/);
    const x = await build(base({ provider: 'contabo' }));
    assert.match(x.errors[0], /class excluded/);
    const u = await build(base({ provider: 'no-such-registrar' }));
    assert.match(u.errors[0], /class unknown/);
  });

  it('refuses a source outside the allowed hosts and query keys', async () => {
    const r = await build(base({ source_url: `${URL_HE}?x=1` }));
    assert.match(r.errors.join(), /query parameter "x" is not allowed/);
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

  it('checks promo.conditions for personal data and length', async () => {
    const pd = await build(base({ promo: { conditions: 'Kundennummer 12345 only' } }));
    assert.match(pd.errors.join(), /promo\.conditions looks like it contains personal data/);
    const long = await build(base({ promo: { conditions: 'x'.repeat(501) } }));
    assert.match(long.errors.join(), /promo\.conditions is longer than 500 characters/);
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

  it('reports validate-data findings and a history break as findings, not as a crash', async () => {
    const r = await build(base({ vat_included: null }));
    const { findings } = await validate(r.offer);
    assert.match(findings.join(), /vat_included null is only allowed for non-EU providers/);
    assert.match(
      findings.join('\n'),
      /^history: host-europe\/de: currency, price unit or VAT mode changed/m,
    );
    assert.ok(
      findings.every((f) => f.startsWith('data/') || f.startsWith('history: ')),
      findings.join(),
    );
  });

  it('writes one issue form per changed price field, with the form ids', async () => {
    const r = await build(base({ quote: QUOTE_149, register_regular: '1,49', renew: '1,49' }));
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

  it('writes the offer and the history entry into the data directory', async () => {
    const own = await makeData({ providers: ['host-europe'], offers: [manualOffer()] });
    try {
      const quote = QUOTE.replace('0,99', '1,19');
      const r = await buildManualOffer(base({ quote, register_regular: '1,19', renew: '1,19' }), {
        now: NOW,
        dataDir: own.dataDir,
      });
      const written = await writeOffer(r.offer, { dataDir: own.dataDir });
      assert.deepEqual(written, [
        join('data', 'offers', 'host-europe', 'de.json'),
        join('data', 'history', 'host-europe', 'de.json'),
      ]);
      const stored = readJson(join(own.dataDir, 'offers', 'host-europe', 'de.json'));
      assert.equal(stored.price.renewal, 119);
      const { findings } = await validateOffer(r.offer, { dataDir: own.dataDir });
      assert.deepEqual(findings, []);
    } finally {
      own.cleanup();
    }
  });
});

describe('operator adapter guard', () => {
  const r53 = (tld) => ({
    provider: 'aws-route53',
    tld,
    source_url:
      'https://d32ze2gidvkk54.cloudfront.net/Amazon_Route_53_Domain_Registration_Pricing_20140731.pdf',
    fetched_at: '2026-11-28T08:15:00Z',
    quote: `.${tld} Registration 15.00 Renewal 15.00 Transfer 15.00 (USD)`,
    currency: 'USD',
    vat_included: false,
    unit: 'year',
    register: '15.00',
    renew: '15.00',
    transfer: '15.00',
    setup: null,
  });
  it('refuses a manual entry where the project adapter maintains the offer', async () => {
    const own = await makeData({
      providers: ['aws-route53'],
      offers: [operatorOffer('com', 'api'), operatorOffer('net', 'manual')],
    });
    try {
      const opts = { now: NOW, dataDir: own.dataDir };
      const api = await buildManualOffer(r53('com'), opts);
      assert.equal(api.ok, false);
      assert.match(
        api.errors[0],
        /aws-route53\/com: operator adapter maintains this offer \(method api\); a manual entry would be overwritten in the next run/,
      );
      // a still hand-entered offer of the same provider passes the guard
      const manual = await buildManualOffer(r53('net'), opts);
      assert.equal(manual.ok, true, JSON.stringify(manual.errors));
    } finally {
      own.cleanup();
    }
  });
});

describe('operator adapter guard: Cloudflare', () => {
  // the stored offers of the repository: .com as the adapter writes it, .ai as entered by hand
  const stored = (tld) => readJson(join(REPO_ROOT, 'data', 'offers', 'cloudflare', `${tld}.json`));
  const apiCom = () => {
    const o = stored('com');
    return {
      ...o,
      evidence: {
        source_url: 'https://developers.cloudflare.com/api/resources/registrar/methods/check/',
        source_endpoint:
          'https://api.cloudflare.com/client/v4/accounts/:account_id/registrar/domain-check',
        fetched_at: '2026-11-30T06:31:02Z',
        method: 'api',
        evidence_hash: `sha256:${'0'.repeat(64)}`,
        confidence: 'medium',
      },
    };
  };
  const reading = (tld, over) => ({
    provider: 'cloudflare',
    tld,
    source_url: 'https://www.cloudflare.com/domains/search?q=tldcostcheck77',
    fetched_at: '2026-11-28T08:15:00Z',
    currency: 'USD',
    vat_included: null,
    unit: 'year',
    setup: null,
    ...over,
  });
  it('refuses .com once the adapter has written it, and lets .ai (hand-entered) through', async () => {
    const own = await makeData({ providers: ['cloudflare'], offers: [apiCom(), stored('ai')] });
    try {
      const opts = { now: NOW, dataDir: own.dataDir };
      const com = await buildManualOffer(
        reading('com', {
          quote: '.com $11.17 Renews at $11.17/year',
          register: '11.17',
          renew: '11.17',
        }),
        opts,
      );
      assert.equal(com.ok, false);
      assert.match(
        com.errors[0],
        /cloudflare\/com: operator adapter maintains this offer \(method api\); a manual entry would be overwritten in the next run/,
      );
      const ai = await buildManualOffer(
        reading('ai', {
          quote: '2-year minimum $160.00 Renews at $80.00/year',
          register: '160.00',
          renew: '80.00',
          term_years: 2,
          renewal_term_years: 1,
        }),
        opts,
      );
      assert.equal(ai.ok, true, JSON.stringify(ai.errors));
    } finally {
      own.cleanup();
    }
  });
});

describe('manual-offer CLI', () => {
  const cli = fileURLToPath(new URL('./manual-offer.mjs', import.meta.url));
  const runCli = (reading, args = []) => {
    const dir = mkdtempSync(join(tmpdir(), 'tldcost-price-cli-'));
    try {
      const file = join(dir, 'reading.json');
      writeFileSync(file, JSON.stringify(reading));
      return spawnSync(process.execPath, [cli, file, '--data-dir', fixture.dataDir, ...args], {
        encoding: 'utf8',
      });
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
    const reading = past({ quote: QUOTE_149, register_regular: '1,49', renew: '1,49' });
    const r = runCli(reading, ['--write']);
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
