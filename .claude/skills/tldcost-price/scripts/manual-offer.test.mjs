// Tests of the class "manual" path of the tldcost-price skill. They use a temporary data/ with
// their own offers (test-fixtures.mjs) and need the build: run "npm run validate" before "npm test".
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, amountInQuote, formatAmount, parseAmount, readJson } from './lib.mjs';
import {
  buildManualOffer,
  issueForms,
  prRows,
  show,
  sourceUrlFindings,
  validateOffer,
  writeOffer,
} from './manual-offer.mjs';
import {
  assertBuilt,
  makeData,
  manualOffer,
  operatorOffer,
  unknownOffer,
} from './test-fixtures.mjs';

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
    assert.equal(formatAmount(1162, 'USD'), '11,62 USD');
    assert.equal(formatAmount(8, 'EUR'), '0,08 EUR');
    assert.equal(formatAmount(null, 'EUR'), 'unknown');
    // German decimal comma, no thousands separator (display only; readings keep the page's format)
    assert.equal(formatAmount(123456, 'EUR'), '1234,56 EUR');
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
    assert.equal(forms[0].fields.wert_richtig, '1,49 EUR brutto pro Monat');
    assert.equal(forms[0].fields.wert_tabelle, '0,99 EUR brutto pro Monat');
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

describe('keep_unknown guard (owner decision: offered, no price confirmed by hand)', () => {
  const r53 = (tld, over = {}) => ({
    provider: 'aws-route53',
    tld,
    source_url:
      'https://d32ze2gidvkk54.cloudfront.net/Amazon_Route_53_Domain_Registration_Pricing_20140731.pdf',
    fetched_at: '2026-11-20T08:15:00Z',
    quote: `.${tld} Registration 100.00 Renewal 100.00 (USD)`,
    currency: 'USD',
    vat_included: false,
    unit: 'year',
    register: '100.00',
    renew: '100.00',
    ...over,
  });
  let own;
  before(async () => {
    own = await makeData({
      providers: ['aws-route53'],
      offers: [unknownOffer('ai'), operatorOffer('com', 'manual')],
    });
  });
  after(() => own?.cleanup());
  const KEPT = /^aws-route53\/ai: kept unknown by an owner decision \(classes\.json keep_unknown/;

  it('refuses every reading for the offer, whatever its confidence', async () => {
    const opts = { now: NOW, dataDir: own.dataDir };
    // no confidence given: the default would silently lift the stored low to medium
    for (const over of [{}, { confidence: 'low' }, { confidence: 'medium' }]) {
      const r = await buildManualOffer(r53('ai', over), opts);
      assert.equal(r.ok, false, JSON.stringify(over));
      assert.equal(r.errors.length, 1);
      assert.match(r.errors[0], KEPT);
    }
  });

  it('applies per TLD: another offer of the same provider is still read', async () => {
    const r = await buildManualOffer(r53('com'), { now: NOW, dataDir: own.dataDir });
    assert.equal(r.ok, true, JSON.stringify(r.errors));
  });

  it('CLI: exit 2, and --write leaves the stored offer unchanged (confidence low)', () => {
    const cli = fileURLToPath(new URL('./manual-offer.mjs', import.meta.url));
    const file = join(own.dataDir, 'offers', 'aws-route53', 'ai.json');
    const before = readJson(file);
    const dir = mkdtempSync(join(tmpdir(), 'tldcost-price-cli-'));
    try {
      const reading = join(dir, 'reading.json');
      writeFileSync(reading, JSON.stringify(r53('ai')));
      const r = spawnSync(
        process.execPath,
        [cli, reading, '--data-dir', own.dataDir, '--write', '--human-checked'],
        { encoding: 'utf8' },
      );
      assert.equal(r.status, 2, r.stderr);
      assert.match(r.stderr, /Reading refused:\n {2}- aws-route53\/ai: kept unknown/);
      assert.equal(r.stdout, '');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    assert.deepEqual(readJson(file), before);
    assert.equal(readJson(file).evidence.confidence, 'low');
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

describe('known price to null only with --delist', () => {
  // the stored test offer has year1 8, year1_regular 99 and renewal 99
  const noPromo = (over) =>
    base({ register: '0,99', register_regular: undefined, promo: undefined, ...over });
  const clean = (r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined));
  const withDelist = (r, delist) =>
    buildManualOffer(clean(r), { now: NOW, dataDir: fixture.dataDir, delist });

  it('refuses a null renew or register for a stored known price, one error per field', async () => {
    const renew = await build(clean(noPromo({ renew: null })));
    assert.equal(renew.ok, false);
    assert.deepEqual(renew.errors, [
      'price.renewal 99 -> null: a known price would become unknown; enter the amount shown, or give --delist <reason> if the page no longer shows it',
    ]);
    // a null register without register_regular sets both first-year fields to null
    const reg = await build(clean(noPromo({ register: null })));
    assert.equal(reg.ok, false);
    assert.deepEqual(
      reg.errors.map((e) => e.split(':')[0]),
      ['price.year1 8 -> null', 'price.year1_regular 99 -> null'],
    );
    const regular = await build(clean(base({ register_regular: null, promo: undefined })));
    assert.equal(regular.ok, false);
    assert.ok(regular.errors.some((e) => e.startsWith('price.year1_regular 99 -> null')));
  });

  it('takes the null with a reason, warns, and shows the reason in the pull request rows', async () => {
    const r = await withDelist(noPromo({ register: null, renew: null }), 'TLD no longer offered');
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.offer.price.year1, null);
    assert.equal(r.offer.price.renewal, null);
    assert.deepEqual(r.delisted, {
      fields: ['year1', 'year1_regular', 'renewal'],
      reason: 'TLD no longer offered',
    });
    assert.ok(
      r.warnings.includes('price.renewal removed on purpose (--delist): TLD no longer offered'),
    );
    assert.match(
      prRows(r),
      /Known price removed on purpose \(--delist\): price\.year1, price\.year1_regular, price\.renewal\. Reason: TLD no longer offered$/,
    );
  });

  it('refuses --delist without a reason, with personal data, or when nothing becomes null', async () => {
    for (const bad of ['', '   ', 'mail to a@b.example']) {
      const r = await withDelist(noPromo({ renew: null }), bad);
      assert.equal(r.ok, false, bad);
      assert.match(r.errors[0], /^--delist/);
    }
    const none = await withDelist(noPromo({ renew: '0,99' }), 'TLD no longer offered');
    assert.equal(none.ok, false);
    assert.match(none.errors[0], /^--delist given, but no known year1, year1_regular, renewal/);
  });

  it('leaves amounts and an already unknown field alone (no flag needed)', async () => {
    const amounts = await build(clean(noPromo({})));
    assert.equal(amounts.ok, true, JSON.stringify(amounts.errors));
    assert.equal(amounts.delisted, null);
    // a field that is unknown in the stored offer may stay null
    const own = await makeData({
      providers: ['host-europe'],
      offers: [{ ...manualOffer(), price: { ...manualOffer().price, renewal: null } }],
    });
    try {
      const r = await buildManualOffer(clean(noPromo({ renew: null })), {
        now: NOW,
        dataDir: own.dataDir,
      });
      assert.equal(r.ok, true, JSON.stringify(r.errors));
      assert.equal(r.delisted, null);
    } finally {
      own.cleanup();
    }
  });

  it('CLI: exit 2 and nothing written without --delist; with it the null is written', () => {
    const cli = fileURLToPath(new URL('./manual-offer.mjs', import.meta.url));
    const dir = mkdtempSync(join(tmpdir(), 'tldcost-price-cli-'));
    const run = (args) =>
      spawnSync(process.execPath, [cli, join(dir, 'reading.json'), ...args], {
        encoding: 'utf8',
      });
    let own;
    return makeData({ providers: ['host-europe'], offers: [manualOffer()] })
      .then((d) => {
        own = d;
        const file = join(own.dataDir, 'offers', 'host-europe', 'de.json');
        const stored = readJson(file);
        writeFileSync(join(dir, 'reading.json'), JSON.stringify(clean(noPromo({ renew: null }))));
        const refused = run(['--data-dir', own.dataDir, '--write', '--human-checked']);
        assert.equal(refused.status, 2, refused.stderr);
        assert.match(refused.stderr, /Reading refused:\n {2}- price\.renewal 99 -> null/);
        assert.deepEqual(readJson(file), stored);
        // fetched_at must be recent for the CLI (no NOW there): today minus one hour
        const fresh = new Date(Date.now() - 3600000).toISOString().replace(/\.\d{3}Z$/, 'Z');
        writeFileSync(
          join(dir, 'reading.json'),
          JSON.stringify(clean(noPromo({ renew: null, fetched_at: fresh }))),
        );
        const taken = run([
          '--data-dir',
          own.dataDir,
          '--write',
          '--human-checked',
          '--delist',
          'TLD no longer offered',
        ]);
        assert.equal(taken.status, 0, taken.stderr);
        assert.match(taken.stderr, /warning: price\.renewal removed on purpose \(--delist\)/);
        assert.equal(readJson(file).price.renewal, null);
      })
      .finally(() => {
        own?.cleanup();
        rmSync(dir, { recursive: true, force: true });
      });
  });
});

describe('values in the PR table and the issue form', () => {
  const offer = (over = {}) => ({
    provider: 'host-europe',
    tld: 'de',
    currency: 'EUR',
    vat_included: true,
    price: { unit: 'month' },
    evidence: { source_url: URL_HE, fetched_at: '2026-11-28T09:00:00Z' },
    ...over,
  });

  it('prints amounts as money, recurring ones per month for a monthly price', () => {
    assert.equal(show(offer(), 'price.year1', 99), '0,99 EUR brutto pro Monat');
    assert.equal(show(offer(), 'price.renewal', 149), '1,49 EUR brutto pro Monat');
    assert.equal(show(offer({ price: { unit: 'year' } }), 'price.year1', 1162), '11,62 EUR brutto');
  });

  it('prints one-off amounts and feature costs without "pro Monat"', () => {
    assert.equal(show(offer(), 'price.setup', 0), '0,00 EUR brutto');
    assert.equal(show(offer(), 'price.transfer_in', 500), '5,00 EUR brutto');
    assert.equal(show(offer(), 'price.transfer_out', 500), '5,00 EUR brutto');
    assert.equal(show(offer(), 'feature_costs.dnssec.price_cents', 100), '1,00 EUR brutto');
  });

  it('prints the term and other numbers that are not money as they are stored', () => {
    assert.equal(show(offer(), 'price.term_years', 2), '2');
    assert.equal(show(offer(), 'price.renewal_term_years', 1), '1');
    assert.equal(show(offer(), 'vat_rate', 1900), '19 %');
    assert.equal(show(offer(), 'contract.notice_period_days', 31), '31');
    assert.equal(show(offer(), 'promo.max_per_customer', 1), '1');
    assert.equal(show(offer(), 'price.term_years', null), 'unknown');
  });

  it('prints a feature cost with the unit of that feature', () => {
    const feature_costs = {
      dnssec: { unit: 'month' },
      whois_privacy: { unit: 'year' },
      ssl_free: { unit: 'once' },
    };
    const o = offer({ feature_costs });
    assert.equal(show(o, 'feature_costs.dnssec.price_cents', 100), '1,00 EUR brutto pro Monat');
    assert.equal(
      show(o, 'feature_costs.whois_privacy.price_cents', 500),
      '5,00 EUR brutto pro Jahr',
    );
    assert.equal(show(o, 'feature_costs.ssl_free.price_cents', 0), '0,00 EUR brutto einmalig');
    assert.equal(show(o, 'feature_costs.api.price_cents', 100), '1,00 EUR brutto');
  });

  it('prints vat_rate as a percentage', () => {
    assert.equal(show(offer(), 'vat_rate', 700), '7 %');
    assert.equal(show(offer(), 'vat_rate', 1950), '19,5 %');
    assert.equal(show(offer(), 'vat_rate', 0), '0 %');
  });

  it('adds "(n Jahre)" to a payment that covers more than one year', () => {
    const o = offer({ price: { unit: 'year', term_years: 2, renewal_term_years: 2 } });
    assert.equal(show(o, 'price.year1', 16000), '160,00 EUR brutto (2 Jahre)');
    assert.equal(show(o, 'price.year1_regular', 16000), '160,00 EUR brutto (2 Jahre)');
    assert.equal(show(o, 'price.renewal', 16000), '160,00 EUR brutto (2 Jahre)');
    assert.equal(show(o, 'price.setup', 0), '0,00 EUR brutto');
    const one = offer({ price: { unit: 'year', term_years: 1 } });
    assert.equal(show(one, 'price.year1', 8000), '80,00 EUR brutto');
  });

  it('shows a term change as numbers in the PR table and the issue form', () => {
    // result.offer is the offer after the change: it already has the new term
    const result = {
      offer: offer({ price: { unit: 'year', term_years: 2 }, currency: 'USD', vat_included: null }),
      change: {
        fields: [
          { path: 'price.term_years', from: 1, to: 2 },
          { path: 'price.year1', from: 8000, to: 16000 },
        ],
      },
      gate: [],
    };
    const rows = prRows(result).split('\n').slice(2);
    assert.deepEqual(rows, [
      `| host-europe | de | price.term_years | 1 | 2 | ${URL_HE} | 2026-11-28 |`,
      `| host-europe | de | price.year1 | 80,00 USD ohne MwSt.-Angabe | 160,00 USD ohne MwSt.-Angabe (2 Jahre) | ${URL_HE} | 2026-11-28 |`,
    ]);
    const forms = issueForms(result);
    assert.equal(forms[0].fields.wert_tabelle, '1');
    assert.equal(forms[0].fields.wert_richtig, '2');
  });

  it('shows a price removed with --delist as "unknown" next to the old amount and term', () => {
    const result = {
      offer: offer({ price: { unit: 'year', renewal_term_years: 2 } }),
      change: { fields: [{ path: 'price.renewal', from: 19800, to: null }] },
      gate: [],
      delisted: { fields: ['renewal'], reason: 'TLD no longer offered' },
    };
    const lines = prRows(result).split('\n');
    assert.equal(
      lines[2],
      `| host-europe | de | price.renewal | 198,00 EUR brutto (2 Jahre) | unknown | ${URL_HE} | 2026-11-28 |`,
    );
    assert.equal(
      lines.at(-1),
      'Known price removed on purpose (--delist): price.renewal. Reason: TLD no longer offered',
    );
    const forms = issueForms(result);
    assert.equal(forms[0].fields.wert_tabelle, '198,00 EUR brutto (2 Jahre)');
    assert.equal(forms[0].fields.wert_richtig, 'unknown');
  });
});

describe('--delist reason is one plain line', () => {
  const reading = () =>
    Object.fromEntries(
      Object.entries(
        base({ register: '0,99', register_regular: undefined, promo: undefined, renew: null }),
      ).filter(([, v]) => v !== undefined),
    );
  const withDelist = (delist) =>
    buildManualOffer(reading(), { now: NOW, dataDir: fixture.dataDir, delist });
  const ONE_LINE = (code, kind) =>
    `--delist reason contains ${code} (${kind}): plain text on one line only, without control, format or invisible characters`;
  const codeOf = (s) => {
    const ch = [...s].find((c) => c.codePointAt(0) < 0x20 || c.codePointAt(0) > 0x7e);
    return `U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
  };

  it('refuses line breaks, tabs and control characters, so the reason cannot add table rows', async () => {
    for (const bad of [
      'ok\n| fake | row |\n## heading',
      'ok\r\nnext',
      'ok\rnext',
      'ok\tnext',
      'ok\u0000',
      'ok\u001b[31m',
      'ok\u001f',
    ]) {
      const r = await withDelist(bad);
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.deepEqual(r.errors, [ONE_LINE(codeOf(bad), 'control character')], JSON.stringify(bad));
    }
  });

  for (const [name, ch, kind] of [
    ['DEL (U+007F)', '\u007f', 'control character'],
    ['line separator (U+2028)', '\u2028', 'line or paragraph separator'],
    ['paragraph separator (U+2029)', '\u2029', 'line or paragraph separator'],
  ]) {
    it(`refuses ${name}, which some renderers show as a line break or hide`, async () => {
      const r = await withDelist(`ok${ch}| fake | row |`);
      assert.equal(r.ok, false);
      assert.deepEqual(r.errors, [ONE_LINE(codeOf(ch), kind)]);
    });
  }

  it('takes a plain line with punctuation, umlauts and the 200-character limit', async () => {
    for (const good of ['TLD wird nicht mehr angeboten (Seite geprüft).', 'x'.repeat(200)]) {
      const r = await withDelist(good);
      assert.equal(r.ok, true, JSON.stringify(r.errors));
      assert.equal(r.delisted.reason, good);
    }
    const long = await withDelist('x'.repeat(201));
    assert.equal(long.ok, false);
    assert.match(
      long.errors[0],
      /^--delist reason: at most 200 characters; it is public and checked for e-mail, IBAN, customer or invoice number$/,
    );
  });
});

describe('manual-offer CLI: argument errors', () => {
  const cli = fileURLToPath(new URL('./manual-offer.mjs', import.meta.url));
  const USAGE_LINE =
    /usage: manual-offer\.mjs <reading\.json> \[--format json\|pr\|issue\] \[--write\] \[--human-checked\] \[--delist REASON\] \[--data-dir DIR\]/;
  const run = (args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

  it('gives usage and exit 2, no stack trace, for every kind of bad option', () => {
    for (const args of [
      ['reading.json', '--delist'],
      ['reading.json', '--data-dir'],
      ['reading.json', '--format'],
      ['reading.json', '--no-such-option'],
      ['reading.json', '--write=yes'],
      ['reading.json', '--human-checked=1'],
    ]) {
      const r = run(args);
      assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
      assert.match(r.stderr, USAGE_LINE, args.join(' '));
      assert.doesNotMatch(
        r.stderr,
        /\n\s+at |node:internal|TypeError|ERR_PARSE_ARGS/,
        args.join(' '),
      );
      assert.equal(r.stdout, '');
    }
  });

  it('names the option in the message', () => {
    assert.match(run(['reading.json', '--delist']).stderr, /--delist/);
    assert.match(run(['reading.json', '--no-such-option']).stderr, /--no-such-option/);
  });
});

describe('public text fields: no control, format or invisible characters (by Unicode property)', () => {
  // Representatives of each property, all assigned in Unicode 6.3 or earlier, with a property that
  // has not changed since: the tests do not depend on the Unicode version of the ICU in Node and
  // never count the whole range. [character, Unicode version it was assigned in]
  const CLASSES = [
    [
      'control character', // Cc: C0, DEL, C1
      [
        ['\u0000', '1.1'],
        ['\u0009', '1.1'],
        ['\u000a', '1.1'],
        ['\u001f', '1.1'],
        ['\u007f', '1.1'],
        ['\u0080', '1.1'],
        ['\u0085', '1.1'],
        ['\u009f', '1.1'],
      ],
    ],
    [
      'line or paragraph separator', // Zl, Zp
      [
        ['\u2028', '1.1'],
        ['\u2029', '1.1'],
      ],
    ],
    [
      'format character', // Cf: bidi, zero-width, tag characters, invisible operators
      [
        ['\u200b', '1.1'],
        ['\u200d', '1.1'],
        ['\u200e', '1.1'],
        ['\u202e', '1.1'],
        ['\u2060', '3.2'],
        ['\u2062', '3.2'],
        ['\u2066', '6.3'],
        ['\u206a', '1.1'],
        ['\u061c', '6.3'],
        ['\ufeff', '1.1'],
        ['\u0600', '4.0'], // Cf, not default ignorable
        ['\ufff9', '3.0'], // Cf, not default ignorable
        ['\u{e0001}', '3.1'],
        ['\u{e0041}', '3.1'], // tag A: hidden ASCII text
        ['\u{e007f}', '3.1'],
      ],
    ],
    [
      'invisible character', // Default_Ignorable_Code_Point outside Cc/Cf: fillers, selectors
      [
        ['\u3164', '1.1'],
        ['\u115f', '1.1'],
        ['\u034f', '3.2'],
        ['\ufe0f', '3.2'],
        ['\u{e0100}', '4.0'],
      ],
    ],
    [
      'lone surrogate', // Cs: half of a UTF-16 pair without its other half (JSON "\ud800")
      [
        ['\ud800', '2.0'], // first high surrogate
        ['\udbff', '2.0'], // last high surrogate
        ['\udc00', '2.0'], // first low surrogate
        ['\udfff', '2.0'], // last low surrogate
      ],
    ],
  ];
  // allowed: soft hyphen (the exception), spaces, neighbours of refused characters, page text, an
  // emoji without a variation selector
  const ALLOWED = ' ~\u00ad\u00a0\u202f\u200a\u2010\u2027\u2030\uff01 € – „“ äöüß 😀';
  const hex = (ch) => `U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
  const message = (field, ch, kind) =>
    `${field} contains ${hex(ch)} (${kind}): plain text on one line only, without control, format or invisible characters`;
  const promo = (conditions) => ({ promo: { conditions, valid_until: null } });
  const noNullReading = () =>
    Object.fromEntries(
      Object.entries(
        base({ register: '0,99', register_regular: undefined, promo: undefined, renew: null }),
      ).filter(([, v]) => v !== undefined),
    );
  // each field with a reading that is valid apart from the text under test
  const FIELDS = [
    ['--delist reason', (text) => [noNullReading(), { delist: text }]],
    ['quote', (text) => [base({ quote: `${QUOTE} ${text}` }), {}]],
    [
      'promo.conditions',
      (text) => [base(promo(`Test promo: one domain per customer. ${text}`)), {}],
    ],
  ];
  const run = ([reading, extra]) =>
    buildManualOffer(reading, { now: NOW, dataDir: fixture.dataDir, ...extra });

  it('uses only representatives from Unicode 6.3 or earlier (no full-range count)', () => {
    for (const [kind, chars] of CLASSES) {
      for (const [ch, since] of chars) {
        assert.ok(Number(since) <= 6.3, `${kind} ${hex(ch)} since ${since}`);
      }
    }
  });

  for (const [field, make] of FIELDS) {
    for (const [kind, chars] of CLASSES) {
      it(`${field}: refuses every ${kind}`, async () => {
        for (const [ch] of chars) {
          const r = await run(make(`a${ch}b`));
          assert.equal(r.ok, false, `${field} ${hex(ch)}`);
          assert.ok(
            r.errors.includes(message(field, ch, kind)),
            `${field} ${hex(ch)}: ${JSON.stringify(r.errors)}`,
          );
        }
      });
    }
    it(`${field}: takes the soft hyphen, spaces, page text and an emoji`, async () => {
      const r = await run(make(ALLOWED));
      assert.equal(r.ok, true, JSON.stringify(r.errors));
    });
  }

  it('names the first unsafe character only, and keeps the other rules of each field', async () => {
    const r = await run(FIELDS[1][1]('\u{e0041}\u2028'));
    assert.deepEqual(
      r.errors.filter((e) => e.startsWith('quote contains')),
      [message('quote', '\u{e0041}', 'format character')],
    );
    // length and personal data of quote and promo are checked as before, next to the new rule
    const long = await run([base({ quote: `${QUOTE}${'x'.repeat(500)}\u2028` }), {}]);
    assert.ok(long.errors.includes('quote is longer than 500 characters'));
    assert.ok(long.errors.includes(message('quote', '\u2028', 'line or paragraph separator')));
    const mail = await run([base(promo('Mail a@b.example\u3164')), {}]);
    assert.ok(mail.errors.includes('promo.conditions looks like it contains personal data'));
    assert.ok(mail.errors.includes(message('promo.conditions', '\u3164', 'invisible character')));
  });

  it('refuses a lone surrogate at the end and a pair in the wrong order, takes a real pair', async () => {
    for (const [field, make] of FIELDS) {
      // from a JSON reading: "\ud83d" alone at the end, and low before high
      const end = await run(make(JSON.parse('"ok \\ud83d"')));
      assert.ok(end.errors.includes(message(field, '\ud83d', 'lone surrogate')), field);
      const swapped = await run(make('a\ude00\ud83db'));
      assert.ok(swapped.errors.includes(message(field, '\ude00', 'lone surrogate')), field);
      // the same two halves in the right order are one character (U+1F600), which is allowed
      const pair = await run(make('a\ud83d\ude00b'));
      assert.equal(pair.ok, true, `${field}: ${JSON.stringify(pair.errors)}`);
    }
  });
});

describe('manual-offer: a corrupt stored offer fails closed, never "new TLD", never overwritten', () => {
  const cli = fileURLToPath(new URL('./manual-offer.mjs', import.meta.url));
  const CORRUPT = '{"provider": "host-europe", "tld": "de", "price": ';

  it('buildManualOffer throws (internal error) instead of warning "no stored offer"', async () => {
    const own = await makeData({ providers: ['host-europe'], offers: [manualOffer()] });
    try {
      writeFileSync(join(own.dataDir, 'offers', 'host-europe', 'de.json'), CORRUPT);
      await assert.rejects(
        buildManualOffer(base(), { now: NOW, dataDir: own.dataDir }),
        (err) => err.message === 'stored offer offers/host-europe/de.json is not valid JSON',
      );
    } finally {
      own.cleanup();
    }
  });

  it('--write with --human-checked: exit 4, the corrupt file stays byte for byte, no history', async () => {
    const own = await makeData({ providers: ['host-europe'], offers: [manualOffer()] });
    const dir = mkdtempSync(join(tmpdir(), 'tldcost-price-cli-'));
    try {
      const file = join(own.dataDir, 'offers', 'host-europe', 'de.json');
      const history = join(own.dataDir, 'history', 'host-europe', 'de.json');
      writeFileSync(file, CORRUPT);
      const historyBefore = existsSync(history) ? readFileSync(history) : null;
      const reading = join(dir, 'reading.json');
      writeFileSync(reading, JSON.stringify(base()));
      const r = spawnSync(
        process.execPath,
        [cli, reading, '--data-dir', own.dataDir, '--write', '--human-checked'],
        { encoding: 'utf8' },
      );
      assert.equal(r.status, 4, r.stderr);
      assert.equal(
        r.stderr,
        'internal error: stored offer offers/host-europe/de.json is not valid JSON\n',
      );
      assert.equal(r.stdout, '');
      assert.equal(readFileSync(file, 'utf8'), CORRUPT);
      assert.deepEqual(existsSync(history) ? readFileSync(history) : null, historyBefore);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      own.cleanup();
    }
  });

  it('only a missing stored file is a new TLD (warning, no error)', async () => {
    const own = await makeData({ providers: ['host-europe'], offers: [] });
    try {
      const r = await buildManualOffer(base(), { now: NOW, dataDir: own.dataDir });
      assert.ok(
        r.ok === false || r.warnings.some((w) => w.startsWith('no stored offer host-europe/de')),
        JSON.stringify(r),
      );
      if (r.ok) assert.equal(r.existing, undefined);
    } finally {
      own.cleanup();
    }
  });

  it('a --data-dir that is not a directory is refused (exit 2), like the other scripts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tldcost-price-cli-'));
    try {
      const reading = join(dir, 'reading.json');
      writeFileSync(reading, JSON.stringify(base()));
      const missingDir = join(dir, 'no-such-data');
      const r = spawnSync(process.execPath, [cli, reading, '--data-dir', missingDir], {
        encoding: 'utf8',
      });
      assert.equal(r.status, 2, r.stderr);
      assert.equal(r.stderr, `data-dir refused: ${missingDir}: not a directory\n`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
