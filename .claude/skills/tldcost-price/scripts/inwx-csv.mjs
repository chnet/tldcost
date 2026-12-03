#!/usr/bin/env node
// inwx-csv.mjs — tldcost-price skill, INWX (classes.json `csv_only`, owner decision 2026-11-28,
// docs/research/providers.md, INWX): compares the official INWX CSV price list with the stored
// offers, for the renewal and transfer prices only. Maintainers only (INWX stays automatic_maintainer_only).
//
//   node .claude/skills/tldcost-price/scripts/inwx-csv.mjs --csv <saved.csv>
//        --fetched-at <YYYY-MM-DDTHH:MM:SSZ> --tlds de,com [--format json|pr] [--data-dir DIR]
//
// No network: a maintainer downloads the CSV from the INWX price list page and saves it; this script
// reads the saved file. It never runs the INWX adapter (that one reads an undocumented JSON endpoint
// first) and never writes a file.
//
// The CSV mixes promo prices into „Neu-Registrierung“ without marking them, and gives neither a
// regular first-year price nor promo dates. So that column is never read into an offer: year1,
// year1_regular and promos go through manual-offer.mjs with a verbatim quote. The CSV has no currency
// column either; it is net (`vat/1`, see docs/research/providers.md, INWX), so only stored offers in
// EUR, net, per year with a one-year term are compared.
//
// The CSV is parsed here and not with the adapter's CSV fallback: that fallback writes year1 from
// the registration column, which this route must never do, and the adapter stays unchanged.
// The 30 % rule is the scraper's own gate (scraper/dist/run.js), applied to the stored offer with
// only renewal and transfer_in replaced.
// Exit 0 = compared, no gate hit; 2 = input refused (bad usage, a CSV file that cannot be read, a
// --data-dir that is empty, not a directory or without providers/inwx.json, fetched-at, a changed CSV header, a short or duplicate row); 3 = gate hits (human check needed);
// 4 = internal error, for example a missing build or a broken or corrupt stored offer (one line
// "internal error: …"). Table of all scripts: SKILL.md, "Exit codes".
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  REPO_ROOT,
  Refusal,
  csvOnlyRule,
  dataDirRefusal,
  exitOnInternalError,
  formatAmount,
  readStoredOffer,
  repoModule,
} from './lib.mjs';

/** The first seven columns of the official CSV, in this order (as checked by the adapter). */
export const CSV_HEADER = [
  'TLD',
  'Neu-Registrierung',
  'Registrierung (Zeitraum in Jahren)',
  'Providerwechsel',
  'Providerwechsel (Zeitraum in Jahren)',
  'Verlängerung',
  'Verlängerung (Zeitraum in Jahren)',
];
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const AMOUNT = /^\d{1,7}(\.\d{1,4})?$/;

/** One `;`-separated line with optional double quotes (the file has no embedded separators). */
const fields = (line) => line.split(';').map((f) => f.trim().replace(/^"(.*)"$/, '$1'));

/**
 * Rows of the CSV by TLD: { transfer, transferPeriod, renewal, createPeriod, renewalPeriod } as
 * text. The registration price is not returned. Refuses (Refusal) a changed header, a short row or a
 * duplicate TLD (fail closed).
 */
export function parseCsv(text) {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim());
  const header = fields(lines[0] ?? '');
  if (CSV_HEADER.some((h, i) => header[i] !== h)) {
    throw new Refusal(`unexpected CSV header ${JSON.stringify(header.slice(0, 7))}`);
  }
  const rows = new Map();
  for (const line of lines.slice(1)) {
    const f = fields(line);
    if (f.length < CSV_HEADER.length) throw new Refusal(`short CSV row ${JSON.stringify(line)}`);
    const [tld, , createPeriod, transfer, transferPeriod, renewal, renewalPeriod] = f;
    if (rows.has(tld)) throw new Refusal(`duplicate CSV row ${tld}`);
    rows.set(tld, { createPeriod, transfer, transferPeriod, renewal, renewalPeriod });
  }
  return rows;
}

/**
 * Compares the CSV with the stored offers of the given TLDs. Returns { csv_url, fetched_at,
 * evidence_hash, tlds: [...], gate: [...] }; per TLD a status (compared, not-listed, skipped,
 * not-comparable, failed) and for compared TLDs the fields renewal and transfer_in with stored and
 * CSV value. Writes nothing. Bad input (fetched-at, the CSV header and rows) is a Refusal; any other
 * error (a missing build, a broken stored offer) is not.
 */
export async function compareCsv(
  bytes,
  { tlds, fetchedAt, root = REPO_ROOT, dataDir = join(root, 'data'), now = new Date() },
) {
  const rule = csvOnlyRule('inwx');
  if (!DATE_TIME.test(String(fetchedAt ?? '')) || Number.isNaN(Date.parse(fetchedAt))) {
    throw new Refusal('fetched-at must be UTC like 2026-11-28T08:15:00Z (when the CSV was saved)');
  }
  if (Date.parse(fetchedAt) > now.getTime() + 5 * 60000) {
    throw new Refusal('fetched-at is in the future');
  }
  const { gate } = await repoModule('scraper/dist/run.js', root);
  const { toCents } = await repoModule('scraper/dist/money.js', root);
  const { evidenceHash } = await repoModule('scraper/dist/evidence.js', root);
  const rows = parseCsv(new TextDecoder('utf-8').decode(bytes));
  // some net prices have four decimals: rounded half up to cents, as in the adapter
  const cents = (v) => {
    if (!AMOUNT.test(v ?? '')) throw new RangeError(`not a price: ${JSON.stringify(v)}`);
    return toCents(v, { exact: false });
  };
  const out = [];
  const hits = [];
  for (const tld of tlds) {
    const row = rows.get(tld);
    if (!row) {
      out.push({ tld, status: 'not-listed' });
      continue;
    }
    if (row.createPeriod !== '1' || row.renewalPeriod !== '1') {
      out.push({
        tld,
        status: 'skipped',
        reason: `registration period ${row.createPeriod}/${row.renewalPeriod} years, per-year vs per-term price not verified`,
      });
      continue;
    }
    const file = join(dataDir, 'offers', 'inwx', `${tld}.json`);
    // only a missing file is "no stored offer"; a corrupt one is an internal error (exit 4)
    const stored = readStoredOffer(file, `offers/inwx/${tld}.json`);
    if (!stored) {
      out.push({ tld, status: 'not-comparable', reason: 'no stored offer' });
      continue;
    }
    const p = stored.price;
    const basis =
      stored.currency === 'EUR' &&
      stored.vat_included === false &&
      p.unit === 'year' &&
      (p.term_years ?? 1) === 1 &&
      (p.renewal_term_years ?? 1) === 1 &&
      !stored.foreign_market;
    if (!basis) {
      out.push({
        tld,
        status: 'not-comparable',
        reason: 'stored offer is not EUR net per year with a one-year term, like the CSV',
      });
      continue;
    }
    let csv;
    try {
      csv = {
        renewal: cents(row.renewal),
        // a transfer that includes more than one year is not a one-off transfer price
        transfer_in: Number(row.transferPeriod) <= 1 ? cents(row.transfer) : null,
      };
    } catch (err) {
      out.push({ tld, status: 'failed', reason: err.message });
      continue;
    }
    const next = structuredClone(stored);
    for (const f of rule.fields) if (csv[f] !== null) next.price[f] = csv[f];
    const tldHits = gate(stored, next).map((g) => `inwx/${tld}: ${g}`);
    hits.push(...tldHits);
    out.push({
      tld,
      status: 'compared',
      fields: rule.fields.map((f) => ({
        field: f,
        stored: p[f] ?? null,
        csv: csv[f],
        same: csv[f] === null || (p[f] ?? null) === csv[f],
      })),
      gate: tldHits,
    });
  }
  return {
    csv_url: rule.csv_url,
    fetched_at: fetchedAt,
    evidence_hash: evidenceHash(bytes),
    tlds: out,
    gate: hits,
  };
}

/** Markdown for a pull request or issue: the differences, the gate hits, the CSV evidence. */
export function prText(result) {
  const amount = (v) => (v === null ? 'unknown' : `${formatAmount(v, 'EUR')} netto`);
  const rows = result.tlds.flatMap((t) =>
    t.status === 'compared'
      ? t.fields
          .filter((f) => !f.same)
          .map(
            (f) =>
              `| inwx | ${t.tld} | price.${f.field} | ${amount(f.stored)} | ${amount(f.csv)} |`,
          )
      : [`| inwx | ${t.tld} | (${t.status}${t.reason ? `: ${t.reason}` : ''}) | | |`],
  );
  const lines = [
    `Official INWX CSV (${result.csv_url}), saved ${result.fetched_at}, ${result.evidence_hash}. Compared: renewal and transfer_in only; the CSV registration price is not used.`,
    '',
    '| Provider | TLD | Field | Stored | CSV |',
    '|---|---|---|---|---|',
    ...(rows.length ? rows : ['| inwx | | (no difference) | | |']),
  ];
  if (result.gate.length) {
    lines.push('', 'Needs a human check (30 % rule of the scraper gate):');
    lines.push(...result.gate.map((g) => `- ${g}`));
  }
  return lines.join('\n');
}

const USAGE =
  'usage: inwx-csv.mjs --csv <saved.csv> --fetched-at <UTC> --tlds a,b [--format json|pr] [--data-dir DIR]';

/**
 * Exit 0 compared without hits, 2 refused (bad usage, a missing or unreadable CSV, a --data-dir that
 * is not a directory, a Refusal of the comparison), 3 gate hits, 4 internal error (any other error, one line "internal error: …"), never a
 * crash with exit 1. `deps.compareCsv` is replaceable for tests.
 */
export function main(argv, deps = {}) {
  return exitOnInternalError(() => checkedMain(argv, deps.compareCsv ?? compareCsv));
}

async function checkedMain(argv, compareCsvImpl) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        csv: { type: 'string' },
        'fetched-at': { type: 'string' },
        tlds: { type: 'string' },
        format: { type: 'string', default: 'json' },
        'data-dir': { type: 'string' },
      },
    }));
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`);
    return 2;
  }
  if (!values.csv || !values.tlds || !['json', 'pr'].includes(values.format)) {
    console.error(USAGE);
    return 2;
  }
  // a --data-dir that does not exist (or is empty, "") would read as "no stored offer" for every TLD;
  // checked for presence, not truthiness, so "" never falls back to the real data/
  const dataDirGiven = values['data-dir'] !== undefined;
  const dataDirRefused = dataDirGiven && dataDirRefusal(values['data-dir']);
  if (dataDirRefused) {
    console.error(dataDirRefused);
    return 2;
  }
  // a directory without the INWX provider file is no data dir either (class-a-offline refuses the
  // same case): every TLD would read as "no stored offer"
  if (dataDirGiven) {
    const providerFile = join(resolve(values['data-dir']), 'providers', 'inwx.json');
    if (!(existsSync(providerFile) && statSync(providerFile).isFile())) {
      console.error(
        `data-dir refused: ${values['data-dir']}: no providers/inwx.json in the data dir, nothing was compared`,
      );
      return 2;
    }
  }
  let bytes;
  try {
    bytes = readFileSync(resolve(values.csv));
  } catch (err) {
    console.error(`CSV refused: ${err.message}`);
    return 2;
  }
  let result;
  try {
    result = await compareCsvImpl(bytes, {
      tlds: values.tlds
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      fetchedAt: values['fetched-at'],
      ...(dataDirGiven ? { dataDir: resolve(values['data-dir']) } : {}),
    });
  } catch (err) {
    if (!(err instanceof Refusal)) throw err;
    console.error(`CSV refused: ${err.message}`);
    return 2;
  }
  for (const g of result.gate) console.error(`GATE (human check needed): ${g}`);
  console.log(values.format === 'pr' ? prText(result) : JSON.stringify(result, null, 2));
  return result.gate.length ? 3 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
