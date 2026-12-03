// Tests of the INWX CSV route (classes.json `csv_only`). They read the scraper's CSV fixture
// (scraper/test/fixtures/inwx/pricelist.csv), use a temporary data/ with their own offers and need
// the build: run "npm run validate" before "npm test". No network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, Refusal } from './lib.mjs';
import { CSV_HEADER, compareCsv, parseCsv, prText } from './inwx-csv.mjs';
import { buildManualOffer, validateOffer } from './manual-offer.mjs';
import { assertBuilt, inwxOffer, makeData } from './test-fixtures.mjs';

assertBuilt();

const CSV_FILE = join(REPO_ROOT, 'scraper', 'test', 'fixtures', 'inwx', 'pricelist.csv');
const CSV = readFileSync(CSV_FILE);
const NOW = new Date('2026-11-28T09:00:00Z');
const SAVED = '2026-11-28T08:00:00Z';
// EUR and net like the CSV, but without its price object: the comparison breaks (an internal error)
const BROKEN_OFFER = JSON.stringify({
  provider: 'inwx',
  tld: 'de',
  currency: 'EUR',
  vat_included: false,
});

let fixture;
before(async () => {
  fixture = await makeData({
    providers: ['inwx'],
    offers: [
      // same as the CSV: renewal 3.91, transfer 3.91; registration 5.02 differs (regular, no promo)
      inwxOffer('de', { year1: 502, year1_regular: 502, renewal: 391, transfer_in: 391 }),
      // a promo offer: the CSV registration 9.50 is the promo price, never read
      inwxOffer(
        'app',
        { year1: 950, year1_regular: 2010, renewal: 2010, transfer_in: 2010 },
        {
          promo: { conditions: 'Test promo.', valid_until: '2026-12-31' },
        },
      ),
      // transfer period 0 in the CSV (.at 0.00): compared as a one-off price
      inwxOffer('at', { year1: 1300, year1_regular: 1300, renewal: 1300, transfer_in: 1300 }),
      // renewal 10.00 stored, CSV 15.00: +50 %, a gate hit
      inwxOffer(
        'org',
        { year1: 950, year1_regular: 1000, renewal: 1000, transfer_in: 1500 },
        {
          promo: { conditions: 'Test promo.', valid_until: '2026-12-31' },
        },
      ),
      // within 30 %: stored 14.00, CSV 15.50
      inwxOffer('com', { year1: 1400, year1_regular: 1400, renewal: 1400, transfer_in: 1400 }),
      // not comparable: gross
      inwxOffer('net', {}, { vat_included: true }),
      // .ai has a two-year period in the CSV
      inwxOffer('ai', {}),
    ],
  });
});
after(() => fixture?.cleanup());

const compare = (tlds, over = {}) =>
  compareCsv(CSV, { tlds, fetchedAt: SAVED, now: NOW, dataDir: fixture.dataDir, ...over });
const byTld = (result) => Object.fromEntries(result.tlds.map((t) => [t.tld, t]));

/** sha256 of every file below a directory, to show that nothing was written. */
function treeHash(dir) {
  const h = createHash('sha256');
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else h.update(p).update(readFileSync(p));
    }
  };
  walk(dir);
  return h.digest('hex');
}

describe('parseCsv', () => {
  it('reads the official CSV by TLD and never returns the registration price', () => {
    const rows = parseCsv(CSV.toString('utf8'));
    assert.equal(rows.size, 20);
    assert.deepEqual(rows.get('app'), {
      createPeriod: '1',
      transfer: '20.10',
      transferPeriod: '1',
      renewal: '20.10',
      renewalPeriod: '1',
    });
    // „Neu-Registrierung“ of .app is 9.50 (an unmarked promo): not in the parsed row
    assert.ok(!JSON.stringify(rows.get('app')).includes('9.50'));
  });

  it('accepts a byte order mark and CRLF line ends', () => {
    const text = `\uFEFF${CSV.toString('utf8').replace(/\n/g, '\r\n')}`;
    assert.equal(parseCsv(text).get('de').renewal, '3.91');
  });

  it('fails closed on a changed header, a short row or a duplicate TLD (a Refusal: exit 2)', () => {
    const text = CSV.toString('utf8');
    const refused = (re) => (err) => err instanceof Refusal && re.test(err.message);
    assert.throws(
      () => parseCsv(text.replace('"Verlängerung";', '"Renewal";')),
      refused(/unexpected CSV header/),
    );
    assert.throws(() => parseCsv(''), refused(/unexpected CSV header/));
    assert.throws(() => parseCsv(`${text}"tk";"1.00"\n`), refused(/short CSV row/));
    const de = text.split('\n').find((l) => l.startsWith('"de"'));
    assert.throws(() => parseCsv(`${text}${de}\n`), refused(/duplicate CSV row de/));
    assert.equal(CSV_HEADER.length, 7);
  });
});

describe('compareCsv', () => {
  it('compares only renewal and transfer_in with the stored offers', async () => {
    const r = await compare(['de', 'app', 'at', 'com']);
    assert.equal(r.csv_url, 'https://www.inwx.de/de/domain/pricelist/vat/1/file/csv');
    assert.equal(r.fetched_at, SAVED);
    assert.equal(r.evidence_hash, `sha256:${createHash('sha256').update(CSV).digest('hex')}`);
    const t = byTld(r);
    assert.deepEqual(t.de, {
      tld: 'de',
      status: 'compared',
      fields: [
        { field: 'renewal', stored: 391, csv: 391, same: true },
        { field: 'transfer_in', stored: 391, csv: 391, same: true },
      ],
      gate: [],
    });
    assert.deepEqual(
      t.at.fields.find((f) => f.field === 'transfer_in'),
      { field: 'transfer_in', stored: 1300, csv: 0, same: false },
    );
    assert.deepEqual(
      t.com.fields.map((f) => [f.field, f.csv, f.same]),
      [
        ['renewal', 1550, false],
        ['transfer_in', 1550, false],
      ],
    );
    assert.deepEqual(t.com.gate, []);
    for (const x of Object.values(t)) {
      assert.deepEqual(
        x.fields.map((f) => f.field),
        ['renewal', 'transfer_in'],
      );
    }
  });

  it('never takes the CSV registration price as year1 or year1_regular', async () => {
    const r = await compare(['de', 'app']);
    const text = JSON.stringify(r);
    assert.ok(!/year1|promo|Neu-Registrierung/.test(text), text);
    // .app registration 9.50 and .de 5.02 appear nowhere in the result
    assert.ok(!/\b950\b|\b502\b/.test(text), text);
    assert.ok(!/9\.50|5\.02/.test(prText(r)));
  });

  it('applies the scraper gate to renewal and transfer_in (> 30 %)', async () => {
    const r = await compare(['org', 'com']);
    assert.deepEqual(r.gate, ['inwx/org: renewal 1000 -> 1500 (50 %)']);
    assert.deepEqual(byTld(r).org.gate, r.gate);
    const transfer = await makeData({
      providers: ['inwx'],
      offers: [inwxOffer('de', { renewal: 391, transfer_in: 100 })],
    });
    try {
      const t = await compare(['de'], { dataDir: transfer.dataDir });
      assert.deepEqual(t.gate, [
        'inwx/de: transfer_in 100 -> 391 (+291 %, end of a transfer promotion or a price increase (the data records no transfer promotion: compare with the source))',
      ]);
    } finally {
      transfer.cleanup();
    }
  });

  it('reports TLDs it cannot compare instead of guessing', async () => {
    const t = byTld(await compare(['ai', 'net', 'shop', 'tk']));
    assert.equal(t.ai.status, 'skipped');
    assert.match(t.ai.reason, /registration period 2\/2 years/);
    assert.equal(t.net.status, 'not-comparable');
    assert.match(t.net.reason, /not EUR net per year/);
    assert.deepEqual(t.shop, { tld: 'shop', status: 'not-comparable', reason: 'no stored offer' });
    assert.deepEqual(t.tk, { tld: 'tk', status: 'not-listed' });
  });

  it('leaves a transfer that includes more than one year out of the comparison', async () => {
    const csv = Buffer.from(
      CSV.toString('utf8').replace('"de";"5.02";"1";"3.91";"1"', '"de";"5.02";"1";"3.91";"2"'),
    );
    const r = await compareCsv(csv, {
      tlds: ['de'],
      fetchedAt: SAVED,
      now: NOW,
      dataDir: fixture.dataDir,
    });
    assert.deepEqual(byTld(r).de.fields[1], {
      field: 'transfer_in',
      stored: 391,
      csv: null,
      same: true,
    });
  });

  it('fails a TLD with an unreadable price and refuses bad input', async () => {
    const csv = Buffer.from(CSV.toString('utf8').replace('"3.91";"1";"0.00"', '"3,91";"1";"0.00"'));
    const r = await compareCsv(csv, {
      tlds: ['de'],
      fetchedAt: SAVED,
      now: NOW,
      dataDir: fixture.dataDir,
    });
    assert.deepEqual(byTld(r).de, { tld: 'de', status: 'failed', reason: 'not a price: "3,91"' });
    const refused = (re) => (err) => err instanceof Refusal && re.test(err.message);
    await assert.rejects(
      compare(['de'], { fetchedAt: '2026-11-28 08:00' }),
      refused(/fetched-at must be UTC/),
    );
    await assert.rejects(
      compare(['de'], { fetchedAt: undefined }),
      refused(/fetched-at must be UTC/),
    );
    await assert.rejects(
      compare(['de'], { fetchedAt: '2026-11-29T08:00:00Z' }),
      refused(/in the future/),
    );
    await assert.rejects(
      compareCsv(Buffer.from('<html>login</html>'), { tlds: ['de'], fetchedAt: SAVED, now: NOW }),
      refused(/unexpected CSV header/),
    );
  });

  it('a corrupt stored offer fails closed; only a missing file is "no stored offer"', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'tldcost-price-inwx-stored-'));
    try {
      const dataDir = join(tmp, 'data');
      const offers = join(dataDir, 'offers', 'inwx');
      mkdirSync(offers, { recursive: true });
      const internal = (message) => (err) => !(err instanceof Refusal) && err.message === message;
      // no file at all: still a status, no error
      const none = await compare(['de'], { dataDir });
      assert.deepEqual(none.tlds, [
        { tld: 'de', status: 'not-comparable', reason: 'no stored offer' },
      ]);
      for (const [text, why] of [
        ['{"secret-offer-data": ', 'is not valid JSON'],
        ['', 'is not valid JSON'],
        ['[]', 'is not a JSON object'],
        ['null', 'is not a JSON object'],
        ['"x"', 'is not a JSON object'],
      ]) {
        writeFileSync(join(offers, 'de.json'), text);
        await assert.rejects(
          compare(['de'], { dataDir }),
          internal(`stored offer offers/inwx/de.json ${why}`),
          JSON.stringify(text),
        );
      }
      rmSync(join(offers, 'de.json'));
      mkdirSync(join(offers, 'de.json'));
      await assert.rejects(
        compare(['de'], { dataDir }),
        internal('stored offer offers/inwx/de.json cannot be read (EISDIR)'),
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('a missing build or a broken stored offer is no Refusal (exit 4, not 2)', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'tldcost-price-inwx-internal-'));
    try {
      const internal = (re) => (err) => !(err instanceof Refusal) && re.test(err.message);
      await assert.rejects(
        compare(['de'], { root: tmp, dataDir: join(tmp, 'data') }),
        internal(/^scraper\/dist\/run\.js not found/),
      );
      mkdirSync(join(tmp, 'data', 'offers', 'inwx'), { recursive: true });
      writeFileSync(join(tmp, 'data', 'offers', 'inwx', 'de.json'), BROKEN_OFFER);
      await assert.rejects(
        compare(['de'], { dataDir: join(tmp, 'data') }),
        internal(/^Cannot read properties of undefined \(reading 'unit'\)$/),
      );
      // the same with "price": null (w2 N1)
      writeFileSync(
        join(tmp, 'data', 'offers', 'inwx', 'de.json'),
        JSON.stringify({ ...JSON.parse(BROKEN_OFFER), price: null }),
      );
      await assert.rejects(
        compare(['de'], { dataDir: join(tmp, 'data') }),
        internal(/^Cannot read properties of null \(reading 'unit'\)$/),
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('writes nothing', async () => {
    const before = treeHash(fixture.dataDir);
    await compare(['de', 'app', 'org']);
    assert.equal(treeHash(fixture.dataDir), before);
  });

  it('prints the differences, the gate hits and the CSV evidence for a pull request', async () => {
    const text = prText(await compare(['de', 'org', 'tk']));
    assert.match(
      text,
      /Official INWX CSV \(https:\/\/www\.inwx\.de\/de\/domain\/pricelist\/vat\/1\/file\/csv\), saved 2026-11-28T08:00:00Z, sha256:[0-9a-f]{64}\./,
    );
    assert.match(text, /\| inwx \| org \| price\.renewal \| 10,00 EUR netto \| 15,00 EUR netto \|/);
    assert.match(text, /\| inwx \| tk \| \(not-listed\) \| \| \|/);
    assert.ok(!/\| de \|/.test(text), 'no row for a TLD without a difference');
    assert.match(
      text,
      /Needs a human check \(30 % rule of the scraper gate\):\n- inwx\/org: renewal 1000 -> 1500 \(50 %\)/,
    );
    assert.match(prText(await compare(['de'])), /\(no difference\)/);
  });
});

describe('manual route for INWX (manual_fields only)', () => {
  // Made-up sample text in the shape of a price row, not page text.
  const QUOTE = '.de Registrierung 4,22 € (netto) im ersten Jahr.';
  const reading = (over = {}) => ({
    provider: 'inwx',
    tld: 'de',
    source_url: 'https://www.inwx.de/de/domain/pricelist',
    fetched_at: '2026-11-28T08:15:00Z',
    quote: QUOTE,
    currency: 'EUR',
    vat_included: false,
    unit: 'year',
    register: '4,22',
    ...over,
  });
  const build = (r) => buildManualOffer(r, { now: NOW, dataDir: fixture.dataDir });

  it('takes year1 by hand and keeps renewal and transfer_in as stored', async () => {
    const r = await build(reading());
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.offer.price.year1, 422);
    assert.equal(r.offer.price.year1_regular, 422);
    assert.equal(r.offer.price.renewal, 391);
    assert.equal(r.offer.price.transfer_in, 391);
    assert.equal(r.offer.evidence.method, 'manual');
    assert.equal(r.offer.evidence.quote, QUOTE);
    assert.ok(
      r.warnings.some((w) => /weekly update of the repository maintains this offer/.test(w)),
    );
    assert.ok(r.warnings.some((w) => /price\.renewal kept from the stored offer/.test(w)));
    assert.deepEqual((await validateOffer(r.offer, { dataDir: fixture.dataDir })).findings, []);
  });

  it('refuses renewal, transfer, setup and terms by hand (they come from the CSV or stay)', async () => {
    const r = await build(
      reading({ renew: '3,91', transfer: '3,91', setup: '0', term_years: 1, vat_rate_bp: 1900 }),
    );
    assert.equal(r.ok, false);
    for (const k of ['renew', 'transfer', 'setup', 'term_years', 'vat_rate_bp']) {
      assert.ok(
        r.errors.some((e) => e.startsWith(`inwx: "${k}" is not entered by hand`)),
        `${k}: ${r.errors.join(' | ')}`,
      );
    }
    assert.match(
      r.errors[0],
      /renewal and transfer_in are compared with the official CSV by inwx-csv\.mjs/,
    );
  });

  it('refuses another currency, VAT mode or unit than the stored offer, and a new TLD', async () => {
    const gross = await build(reading({ vat_included: true }));
    assert.deepEqual(gross.errors, [
      'inwx/de: vat_included true differs from the stored offer (false); the stored renewal and transfer prices would no longer match',
    ]);
    const month = await build(reading({ unit: 'month' }));
    assert.match(month.errors[0], /inwx\/de: unit "month" differs/);
    const usd = await build(reading({ currency: 'USD' }));
    assert.match(usd.errors[0], /inwx\/de: currency "USD" differs/);
    const fresh = await build(reading({ tld: 'shop' }));
    assert.deepEqual(fresh.errors, [
      'inwx/shop: no stored offer; a new TLD needs a maintainer decision first',
    ]);
  });

  it('allows only the INWX host as the source', async () => {
    const r = await build(reading({ source_url: 'https://www.example.com/inwx' }));
    assert.match(r.errors.join(), /host www\.example\.com is not an allowed source/);
  });

  it('takes a promo with its list price, gated like any manual entry', async () => {
    const q = '.org Aktion 9,50 € statt 15,00 € (netto) im ersten Jahr.';
    const r = await build(
      reading({
        tld: 'org',
        quote: q,
        register: '9,50',
        register_regular: '15,00',
        promo: { conditions: 'Aktion im ersten Jahr.', valid_until: '2026-12-31' },
      }),
    );
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.offer.price.year1, 950);
    assert.equal(r.offer.price.year1_regular, 1500);
    assert.equal(r.offer.price.renewal, 1000);
    assert.deepEqual(r.gate, ['year1_regular 1000 -> 1500 (50 %)']);
  });
});

describe('inwx-csv CLI', () => {
  const cli = fileURLToPath(new URL('./inwx-csv.mjs', import.meta.url));
  const run = (args) =>
    spawnSync(process.execPath, [cli, '--data-dir', fixture.dataDir, ...args], {
      encoding: 'utf8',
    });
  // --fetched-at must not be in the future of the real clock here
  const SAVED_PAST = '2026-11-20T08:00:00Z';

  it('exit 0 and the PR text without gate hits', () => {
    const r = run([
      '--csv',
      CSV_FILE,
      '--fetched-at',
      SAVED_PAST,
      '--tlds',
      'de,com',
      '--format',
      'pr',
    ]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(
      r.stdout,
      /\| inwx \| com \| price\.renewal \| 14,00 EUR netto \| 15,50 EUR netto \|/,
    );
  });

  it('exit 3 for gate hits, with every hit on stderr', () => {
    const r = run(['--csv', CSV_FILE, '--fetched-at', SAVED_PAST, '--tlds', 'org']);
    assert.equal(r.status, 3);
    assert.match(r.stderr, /GATE \(human check needed\): inwx\/org: renewal 1000 -> 1500 \(50 %\)/);
    assert.equal(JSON.parse(r.stdout).tlds[0].status, 'compared');
  });

  it('exit 2 for bad usage or a refused CSV', () => {
    assert.equal(run(['--tlds', 'de']).status, 2);
    const dir = mkdtempSync(join(tmpdir(), 'tldcost-price-inwx-'));
    try {
      const file = join(dir, 'page.csv');
      writeFileSync(file, '<html>');
      const r = run(['--csv', file, '--fetched-at', SAVED_PAST, '--tlds', 'de']);
      assert.equal(r.status, 2);
      assert.match(r.stderr, /CSV refused: unexpected CSV header/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exit 4 for a corrupt stored offer, one line, no contents (it read as "no stored offer" before)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tldcost-price-inwx-'));
    try {
      mkdirSync(join(dir, 'offers', 'inwx'), { recursive: true });
      mkdirSync(join(dir, 'providers'));
      writeFileSync(
        join(dir, 'providers', 'inwx.json'),
        readFileSync(join(REPO_ROOT, 'data', 'providers', 'inwx.json')),
      );
      writeFileSync(join(dir, 'offers', 'inwx', 'de.json'), '{"secret-offer-data": ');
      const r = spawnSync(
        process.execPath,
        [cli, '--data-dir', dir, '--csv', CSV_FILE, '--fetched-at', SAVED_PAST, '--tlds', 'de'],
        { encoding: 'utf8' },
      );
      assert.equal(r.status, 4, r.stderr);
      assert.equal(
        r.stderr,
        'internal error: stored offer offers/inwx/de.json is not valid JSON\n',
      );
      assert.equal(r.stdout, '');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exit 4 for a broken stored offer, one line and no stack (exit 2 before the narrowing)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tldcost-price-inwx-'));
    try {
      mkdirSync(join(dir, 'offers', 'inwx'), { recursive: true });
      mkdirSync(join(dir, 'providers'));
      writeFileSync(
        join(dir, 'providers', 'inwx.json'),
        readFileSync(join(REPO_ROOT, 'data', 'providers', 'inwx.json')),
      );
      writeFileSync(join(dir, 'offers', 'inwx', 'de.json'), BROKEN_OFFER);
      const r = spawnSync(
        process.execPath,
        [cli, '--data-dir', dir, '--csv', CSV_FILE, '--fetched-at', SAVED_PAST, '--tlds', 'de'],
        { encoding: 'utf8' },
      );
      assert.equal(r.status, 4, r.stderr);
      assert.equal(
        r.stderr,
        "internal error: Cannot read properties of undefined (reading 'unit')\n",
      );
      assert.equal(r.stdout, '');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
