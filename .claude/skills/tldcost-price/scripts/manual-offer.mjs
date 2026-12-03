#!/usr/bin/env node
// manual-offer.mjs — tldcost-price skill, class "manual": turns prices that a person read on a
// provider's public page into the exact offer format (schema/offer.schema.json), checks them with
// validate-data and prints every hit of the 30 % rule of the scraper gate. It makes no network
// request: the person reads the page in their own browser; this script only formats and checks.
//
//   node .claude/skills/tldcost-price/scripts/manual-offer.mjs <reading.json>
//        [--format json|pr|issue] [--write] [--human-checked] [--delist REASON] [--data-dir DIR]
//
// Reuses the repository code, never a copy: mergeOffer, gate, unknownFees, compareOffer,
// historyChange and formatJson (scraper/dist/run.js), validateDir (scripts/validate-data.mjs).
// --write changes data/offers/<provider>/<tld>.json and data/history/<provider>/<tld>.json, only
// when validate-data has no findings and the gate has no hits (or --human-checked is given after a
// person compared every hit with the source).
// A reading that turns a known first-year or renewal price into null (unknown) is refused unless
// --delist gives the reason (for example: the page no longer offers the TLD).
// Exit 0 = ok, 1 = validate-data findings, 2 = input refused (also a --data-dir that is not a
// directory), 3 = gate hits (human check needed), 4 = internal error (one line "internal error: …",
// for example a stored offer that is not valid JSON: it is never read as a new TLD and never
// overwritten). Table of all scripts: SKILL.md, "Exit codes".
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  REPO_ROOT,
  amountInQuote,
  csvOnlyRule,
  dataDirRefusal,
  exitOnInternalError,
  formatAmount,
  keepUnknown,
  parseAmount,
  providerClass,
  unsafeChar,
  readStoredOffer,
  repoModule,
  loadClasses,
  sourceRule,
} from './lib.mjs';

/** Reading key -> offer price field. */
export const PRICE_KEYS = {
  register: 'year1',
  register_regular: 'year1_regular',
  renew: 'renewal',
  transfer: 'transfer_in',
  setup: 'setup',
};
const READING_KEYS = new Set([
  'provider',
  'tld',
  'source_url',
  'fetched_at',
  'quote',
  'currency',
  'vat_included',
  'vat_rate_bp',
  'unit',
  'term_years',
  'renewal_term_years',
  'promo',
  'confidence',
  ...Object.keys(PRICE_KEYS),
]);
/** Path parts of pages that are not public price pages (login, account, cart, checkout). */
const PRIVATE_PATH =
  /(^|[/._-])(login|signin|sign-in|anmelden|checkout|cart|warenkorb|basket|account|konto|kundencenter|bestellung|order)([/._-]|$)/i;
const COUPON_QUERY = /(coupon|voucher|gutschein|promo_?code|rabattcode)/i;
/** Text that looks like personal data must not go into a public file or issue. */
const PERSONAL = [/@/, /\bIBAN\b/i, /kundennummer|customer (number|id)|rechnungsnummer|invoice/i];
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?Z$/;
const DAY_MS = 86400000;
/**
 * Error for a public text field (--delist reason, quote, promo.conditions) with a character that
 * breaks a line or a table row, reorders the text or cannot be seen (lib.mjs unsafeChar), or null.
 */
function unsafeTextError(field, text) {
  const u = unsafeChar(text);
  return u
    ? `${field} contains ${u.code} (${u.kind}): plain text on one line only, without control, format or invisible characters`
    : null;
}
/**
 * Price fields that a reading may turn from a known amount into null only with an explicit
 * `delist` reason: a forgotten null in a reading would otherwise erase the price without a gate hit
 * (the gate flags fees that turn unknown, not these fields).
 */
export const DELIST_FIELDS = ['year1', 'year1_regular', 'renewal'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Personal-data findings for a text that goes into a public file or issue. */
const personalData = (text) => PERSONAL.some((re) => re.test(text));

/**
 * Checks the source URL against the provider's allowed source (classes.json `sources`): https, an
 * allowed host (exact), only allowed query keys (default none), not a login/cart/checkout page,
 * no coupon, no credentials.
 */
export function sourceUrlFindings(url, rule) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return [`source_url "${url}" is not a URL`];
  }
  const out = [];
  if (u.protocol !== 'https:') out.push('source_url must be https');
  if (!rule.hosts.includes(u.hostname)) {
    out.push(
      `source_url host ${u.hostname} is not an allowed source of this provider (${rule.hosts.join(', ') || 'none listed'})`,
    );
  }
  for (const key of new Set(u.searchParams.keys())) {
    if (!rule.query.includes(key)) out.push(`source_url query parameter "${key}" is not allowed`);
  }
  if (PRIVATE_PATH.test(u.pathname) || /^(my|login|account|kunden)\./i.test(u.hostname)) {
    out.push(
      'source_url looks like a login, account, cart or checkout page: only public price pages',
    );
  }
  if (COUPON_QUERY.test(u.search))
    out.push('source_url carries a coupon parameter: coupons are never recorded');
  if (u.username || u.password) out.push('source_url must not contain credentials');
  // path and query values go into a public file: no personal data there either
  const decode = (t) => {
    try {
      return decodeURIComponent(t);
    } catch {
      return t;
    }
  };
  const parts = [decode(u.pathname), ...[...u.searchParams].flat()];
  if (parts.some((t) => personalData(t))) {
    out.push('source_url looks like it contains personal data (path or query)');
  }
  return out;
}

/**
 * Builds the offer from a reading. Returns { ok: false, errors } or { ok: true, offer, existing,
 * change, gate, warnings, file, delisted }. Nothing is written. `delist` is the reason given with
 * --delist; without it a known year1, year1_regular or renewal never becomes null.
 */
export async function buildManualOffer(
  reading,
  { root = REPO_ROOT, dataDir = join(root, 'data'), now = new Date(), delist } = {},
) {
  const errors = [];
  const warnings = [];
  if (!isObject(reading)) return { ok: false, errors: ['the reading must be a JSON object'] };
  if (delist !== undefined) {
    if (typeof delist !== 'string' || !delist.trim()) {
      return { ok: false, errors: ['--delist needs a reason, e.g. "TLD no longer offered"'] };
    }
    // the reason goes into the pull request text: one line, so it cannot add table rows or headings
    const unsafe = unsafeTextError('--delist reason', delist);
    if (unsafe) return { ok: false, errors: [unsafe] };
    if (delist.length > 200 || personalData(delist)) {
      return {
        ok: false,
        errors: [
          '--delist reason: at most 200 characters; it is public and checked for e-mail, IBAN, customer or invoice number',
        ],
      };
    }
  }
  for (const k of Object.keys(reading)) {
    if (!READING_KEYS.has(k))
      errors.push(`unknown key "${k}" (allowed: ${[...READING_KEYS].join(', ')})`);
  }
  const { provider, tld } = reading;
  const cls = providerClass(provider, dataDir);
  // csv_only (INWX, owner decision 2026-11-28): only the manual_fields are entered by hand; renewal and
  // transfer_in come from the official CSV (inwx-csv.mjs), everything else stays as stored
  const csvOnly = csvOnlyRule(provider);
  if (csvOnly) {
    const allowed = new Set(
      Object.entries(PRICE_KEYS)
        .filter(([, field]) => csvOnly.manual_fields.includes(field))
        .map(([key]) => key),
    );
    for (const k of [
      ...Object.keys(PRICE_KEYS),
      'term_years',
      'renewal_term_years',
      'vat_rate_bp',
    ]) {
      if (k in reading && !allowed.has(k)) {
        errors.push(
          `${provider}: "${k}" is not entered by hand (only ${[...allowed].join(', ')} and promo; ${csvOnly.fields.join(' and ')} are compared with the official CSV by inwx-csv.mjs, the rest stays as stored)`,
        );
      }
    }
  } else if (cls === 'automatic' || cls === 'automatic_maintainer_only') {
    return {
      ok: false,
      errors: [
        `${provider} is collected automatically by its scraper adapter: use class-a-offline.mjs (fixtures) or the weekly update, not a manual entry`,
      ],
    };
  }
  if (cls !== 'manual' && !csvOnly) {
    return {
      ok: false,
      errors: [
        `${provider}: class ${cls}; only providers of the class "manual" are entered by hand`,
      ],
    };
  }
  // owner decision: offered, but no price confirmed by hand. No reading is used, whatever its
  // confidence: it would fill the prices and lift the stored confidence low to medium
  if (keepUnknown(provider).includes(tld)) {
    return {
      ok: false,
      errors: [
        `${provider}/${tld}: kept unknown by an owner decision (classes.json keep_unknown, docs/research/providers.md); a reading is not used`,
      ],
    };
  }
  if (typeof tld !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(tld)) {
    errors.push('tld must be lower case without a dot (punycode for IDN)');
  }
  errors.push(...sourceUrlFindings(String(reading.source_url ?? ''), sourceRule(provider)));

  // fetched_at: the time the person read the page, UTC
  const m = DATE_TIME.exec(String(reading.fetched_at ?? ''));
  let fetchedAt;
  if (!m) {
    errors.push('fetched_at must be UTC like 2026-11-28T08:15:00Z');
  } else {
    fetchedAt = `${m[1]}T${m[2]}:${m[3]}:${m[4] ?? '00'}Z`;
    const t = Date.parse(fetchedAt);
    if (Number.isNaN(t)) errors.push(`fetched_at ${fetchedAt} is not a valid time`);
    else if (t > now.getTime() + 5 * 60000) errors.push('fetched_at is in the future');
    else if (now.getTime() - t > 30 * DAY_MS) {
      warnings.push(
        'fetched_at is older than 30 days: the site marks such a manual price as stale',
      );
    }
  }

  // quote: verbatim page text, public, no personal data
  const quote = typeof reading.quote === 'string' ? reading.quote : '';
  if (!quote.trim())
    errors.push('quote is required: the verbatim page text with price, currency, VAT and term');
  if (quote.length > 500) errors.push('quote is longer than 500 characters');
  const unsafeQuote = unsafeTextError('quote', quote);
  if (unsafeQuote) errors.push(unsafeQuote);
  if (personalData(quote)) {
    errors.push(
      'quote looks like it contains personal data (e-mail, IBAN, customer or invoice number)',
    );
  }

  if (typeof reading.currency !== 'string' || !/^[A-Z]{3}$/.test(reading.currency)) {
    errors.push('currency must be an ISO 4217 code like EUR or USD');
  }
  if (!('vat_included' in reading) || ![true, false, null].includes(reading.vat_included)) {
    errors.push(
      'vat_included must be true (gross), false (net) or null (no VAT statement on the page)',
    );
  }
  if (!['year', 'month'].includes(reading.unit))
    errors.push('unit must be "year" or "month" as shown');
  for (const k of ['term_years', 'renewal_term_years']) {
    const v = reading[k];
    if (v !== undefined && !(Number.isInteger(v) && v >= 1 && v <= 10))
      errors.push(`${k} must be 1-10`);
  }
  if (reading.vat_rate_bp !== undefined) {
    const v = reading.vat_rate_bp;
    if (!(Number.isInteger(v) && v >= 0 && v <= 10000))
      errors.push('vat_rate_bp must be basis points 0-10000');
  }
  if (reading.confidence !== undefined && !['medium', 'low'].includes(reading.confidence)) {
    errors.push('confidence of a manual entry is "medium" (with quote) or "low"');
  }

  // amounts: as read, integer cents, each one found verbatim in the quote
  const price = { unit: reading.unit };
  const kept = [];
  for (const [key, field] of Object.entries(PRICE_KEYS)) {
    if (!(key in reading)) {
      if (key === 'register' || (key === 'renew' && !csvOnly))
        errors.push(`${key} is required (amount as read, or null)`);
      else kept.push(field);
      continue;
    }
    const v = reading[key];
    if (v === null) {
      price[field] = null;
      continue;
    }
    try {
      price[field] = parseAmount(v);
    } catch (err) {
      errors.push(`${key}: ${err.message}`);
      continue;
    }
    if (!amountInQuote(v, quote))
      errors.push(
        `${key} "${v}" does not appear in the quote as a whole number: copy the page text verbatim`,
      );
  }
  if (reading.term_years !== undefined) price.term_years = reading.term_years;
  if (reading.renewal_term_years !== undefined)
    price.renewal_term_years = reading.renewal_term_years;

  // promo: only a public promo active at fetched_at, with its conditions; never a coupon
  let promo = null;
  if (reading.promo !== undefined && reading.promo !== null) {
    const p = reading.promo;
    if (!isObject(p) || typeof p.conditions !== 'string' || !p.conditions.trim()) {
      errors.push('promo needs conditions (verbatim page text)');
    } else {
      promo = { conditions: p.conditions, valid_until: p.valid_until ?? null };
      if (p.conditions.length > 500) errors.push('promo.conditions is longer than 500 characters');
      if (personalData(p.conditions)) {
        errors.push('promo.conditions looks like it contains personal data');
      }
      const unsafePromo = unsafeTextError('promo.conditions', p.conditions);
      if (unsafePromo) errors.push(unsafePromo);
      if (promo.valid_until !== null && !/^\d{4}-\d{2}-\d{2}$/.test(promo.valid_until)) {
        errors.push('promo.valid_until must be YYYY-MM-DD or null');
      }
      if (!('register_regular' in reading))
        errors.push('a promo needs register_regular (price without promo)');
    }
  }
  if (!('register_regular' in reading) && price.year1 !== undefined && promo === null) {
    price.year1_regular = price.year1; // no promo: the price read is the list price
    const i = kept.indexOf('year1_regular');
    if (i >= 0) kept.splice(i, 1);
  }
  const y1 = price.year1;
  const reg = price.year1_regular;
  if (typeof y1 === 'number' && typeof reg === 'number') {
    if (y1 < reg && promo === null)
      errors.push('register is below register_regular: give the promo with its conditions');
    if (y1 === reg && promo !== null)
      errors.push('a promo needs a register price below register_regular');
    if (y1 > reg) errors.push('register is above register_regular');
  }

  if (errors.length) return { ok: false, errors };

  const { mergeOffer, gate, unknownFees, compareOffer } = await repoModule(
    'scraper/dist/run.js',
    root,
  );
  const file = join(dataDir, 'offers', provider, `${tld}.json`);
  // only a missing file is a new TLD; a corrupt one throws (exit 4) and is never overwritten
  const existing = readStoredOffer(file, `offers/${provider}/${tld}.json`);
  if (!existing) {
    warnings.push(
      `no stored offer ${provider}/${tld}: a new TLD needs a maintainer check of the provider page`,
    );
  }
  // a project adapter (operator_adapter) keeps this offer: a hand entry would be overwritten
  if (
    existing &&
    existing.evidence?.method !== 'manual' &&
    loadClasses().operator_adapter.includes(provider)
  ) {
    return {
      ok: false,
      errors: [
        `${provider}/${tld}: operator adapter maintains this offer (method ${existing.evidence?.method}); a manual entry would be overwritten in the next run`,
      ],
    };
  }
  if (csvOnly) {
    // a hand-read first-year price must share currency, VAT mode and unit with the stored offer,
    // whose renewal and transfer prices stay; a new TLD needs a maintainer first
    if (!existing) {
      return {
        ok: false,
        errors: [
          `${provider}/${tld}: no stored offer; a new TLD needs a maintainer decision first`,
        ],
      };
    }
    const basis = [
      ['currency', reading.currency, existing.currency],
      ['vat_included', reading.vat_included, existing.vat_included],
      ['unit', reading.unit, existing.price.unit],
    ].filter(([, a, b]) => a !== b);
    if (basis.length || existing.foreign_market) {
      return {
        ok: false,
        errors: basis
          .map(
            ([k, a, b]) =>
              `${provider}/${tld}: ${k} ${JSON.stringify(a)} differs from the stored offer (${JSON.stringify(b)}); the stored renewal and transfer prices would no longer match`,
          )
          .concat(
            existing.foreign_market ? [`${provider}/${tld}: stored offer has foreign_market`] : [],
          ),
      };
    }
    warnings.push(
      `${provider}: the weekly update of the repository maintains this offer; it may replace a hand entry in its next run`,
    );
  }
  for (const f of kept) {
    if (existing && existing.price[f] !== undefined) {
      warnings.push(
        `price.${f} kept from the stored offer: not covered by this quote, check it on the page`,
      );
    }
  }
  const scraped = {
    tld,
    currency: reading.currency,
    vat_included: reading.vat_included,
    price,
    promo,
    evidence: {
      source_url: reading.source_url,
      fetched_at: fetchedAt,
      method: 'manual',
      quote,
      // owner decision 2026-11-28: the same value as the other manual offers, medium today;
      // it follows the methodology if that changes
      confidence: reading.confidence ?? 'medium',
    },
  };
  const offer = mergeOffer(provider, existing, scraped);
  if (reading.vat_rate_bp !== undefined) offer.vat_rate = reading.vat_rate_bp;
  // a known first-year or renewal price becomes unknown only on purpose (--delist with a reason)
  const delisted = DELIST_FIELDS.filter(
    (f) => typeof existing?.price?.[f] === 'number' && offer.price[f] === null,
  );
  if (delisted.length && delist === undefined) {
    return {
      ok: false,
      errors: delisted.map(
        (f) =>
          `price.${f} ${existing.price[f]} -> null: a known price would become unknown; enter the amount shown, or give --delist <reason> if the page no longer shows it`,
      ),
    };
  }
  if (delist !== undefined && !delisted.length) {
    return {
      ok: false,
      errors: [
        `--delist given, but no known ${DELIST_FIELDS.join(', ')} becomes null: leave it out`,
      ],
    };
  }
  for (const f of delisted) {
    warnings.push(`price.${f} removed on purpose (--delist): ${delist}`);
  }
  if (existing && offer.foreign_market === undefined && existing.foreign_market) {
    warnings.push(
      'the stored offer had foreign_market; a manual reading of the German page removes it',
    );
  }
  const hits = [...unknownFees(existing, offer), ...gate(existing, offer)];
  return {
    ok: true,
    offer,
    existing,
    change: compareOffer(existing, offer),
    gate: hits,
    warnings,
    file: join('data', 'offers', provider, `${tld}.json`),
    delisted: delisted.length ? { fields: delisted, reason: delist } : null,
  };
}

/** validate-data on a temporary copy of data/ with the new offer and its history. Writes nothing. */
export async function validateOffer(
  offer,
  { root = REPO_ROOT, dataDir = join(root, 'data') } = {},
) {
  const { historyChange, formatJson } = await repoModule('scraper/dist/run.js', root);
  const { validateDir, makeValidators } = await repoModule('scripts/validate-data.mjs', root);
  const tmp = mkdtempSync(join(tmpdir(), 'tldcost-price-'));
  try {
    const data = join(tmp, 'data');
    cpSync(dataDir, data, { recursive: true });
    const file = join(data, 'offers', offer.provider, `${offer.tld}.json`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, await formatJson(offer, file));
    // the price history refuses a currency, unit or VAT mode change (core appendHistory): a finding
    const historyFindings = [];
    let history;
    try {
      history = historyChange(data, offer);
    } catch (err) {
      historyFindings.push(`history: ${err.message}`);
    }
    if (history) {
      mkdirSync(dirname(history.file), { recursive: true });
      writeFileSync(history.file, await formatJson(history.value, history.file));
    }
    const shown = relative(process.cwd(), data) || data;
    const findings = [
      ...historyFindings,
      ...validateDir(data, makeValidators(root)).map((f) => f.split(shown).join('data')),
    ];
    return { findings, history: history?.value };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Writes the offer and its history into the checkout (after validateOffer passed). */
export async function writeOffer(offer, { root = REPO_ROOT, dataDir = join(root, 'data') } = {}) {
  const { historyChange, formatJson } = await repoModule('scraper/dist/run.js', root);
  const base = dirname(dataDir);
  const file = join(dataDir, 'offers', offer.provider, `${offer.tld}.json`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, await formatJson(offer, file));
  const written = [relative(base, file)];
  const history = historyChange(dataDir, offer);
  if (history) {
    mkdirSync(dirname(history.file), { recursive: true });
    writeFileSync(history.file, await formatJson(history.value, history.file));
    written.push(relative(base, history.file));
  }
  return written;
}

const vatWord = (v) => (v === true ? 'brutto' : v === false ? 'netto' : 'ohne MwSt.-Angabe');
/** Recurring price fields: in the offer currency, per price.unit (year or month). */
const RECURRING = new Set([
  'price.year1',
  'price.year1_regular',
  'price.renewal',
  'price.year2',
  'price.year3',
]);
/** One-off price fields: in the offer currency, never per month. */
const ONE_OFF = new Set(['price.setup', 'price.transfer_in', 'price.transfer_out']);
const isMoney = (field) =>
  RECURRING.has(field) || ONE_OFF.has(field) || /^feature_costs\.[^.]+\.price_cents$/.test(field);

const FEATURE_COST = /^feature_costs\.([^.]+)\.price_cents$/;
const UNIT_WORD = { month: ' pro Monat', year: ' pro Jahr', once: ' einmalig' };
/** Years covered by one payment of a recurring field, from term_years / renewal_term_years. */
const TERM_OF = {
  'price.year1': 'term_years',
  'price.year1_regular': 'term_years',
  'price.renewal': 'renewal_term_years',
};

/**
 * A changed value as the PR table and the issue form show it. Only amounts are money; vat_rate
 * (basis points) is a percentage; every other number (term_years, renewal_term_years, contract
 * months and days, max_per_customer) is printed as it is stored. `terms` gives term_years and
 * renewal_term_years for the side shown (old or new value); a payment that covers more than one
 * year gets "(n Jahre)".
 */
export const show = (offer, field, value, terms = offer.price) => {
  if (value === null || value === undefined) return 'unknown';
  if (typeof value !== 'number') return String(value);
  if (field === 'vat_rate') return `${String(value / 100).replace('.', ',')} %`;
  if (!isMoney(field)) return String(value);
  const money = `${formatAmount(value, offer.currency)} ${vatWord(offer.vat_included)}`;
  const feature = FEATURE_COST.exec(field);
  if (feature) return `${money}${UNIT_WORD[offer.feature_costs?.[feature[1]]?.unit] ?? ''}`;
  const month = offer.price.unit === 'month' && RECURRING.has(field);
  const years = terms?.[TERM_OF[field]];
  return `${money}${month ? ' pro Monat' : ''}${years > 1 ? ` (${years} Jahre)` : ''}`;
};

/** term_years and renewal_term_years before ('from') or after ('to') the change. */
const termsAt = (result, side) => {
  const t = { ...result.offer.price };
  for (const f of result.change.fields) {
    if (f.path === 'price.term_years' || f.path === 'price.renewal_term_years')
      t[f.path.slice('price.'.length)] = f[side];
  }
  return t;
};

/** Rows for the "Data" table of the pull request template. */
export function prRows(result) {
  const { offer, change } = result;
  const day = offer.evidence.fetched_at.slice(0, 10);
  const head =
    '| Provider | TLD | Field | Old | New | Source (`source_url`) | Checked on |\n|---|---|---|---|---|---|---|';
  const rows = change.fields.map(
    (f) =>
      `| ${offer.provider} | ${offer.tld} | ${f.path} | ${show(offer, f.path, f.from, termsAt(result, 'from'))} | ${show(offer, f.path, f.to, termsAt(result, 'to'))} | ${offer.evidence.source_url} | ${day} |`,
  );
  const gate = result.gate.length
    ? `\n\nNeeds a human check (30 % rule of the scraper gate):\n${result.gate.map((g) => `- ${g}`).join('\n')}`
    : '';
  const delisted = result.delisted
    ? `\n\nKnown price removed on purpose (--delist): ${result.delisted.fields.map((f) => `price.${f}`).join(', ')}. Reason: ${result.delisted.reason}`
    : '';
  const none = rows.length
    ? ''
    : `\n| ${offer.provider} | ${offer.tld} | (no price change, evidence refreshed) | | | ${offer.evidence.source_url} | ${day} |`;
  return `${head}${rows.length ? `\n${rows.join('\n')}` : none}${gate}${delisted}`;
}

/** One "Price or detail wrong" issue form per changed price field (the form takes one field). */
export function issueForms(result) {
  const { offer, change } = result;
  return change.fields
    .filter((f) => f.path.startsWith('price.'))
    .map((f) => {
      const fields = {
        title: `[Korrektur] ${offer.provider} .${offer.tld}: ${f.path}`,
        anbieter: offer.provider,
        tld: offer.tld,
        feld: f.path,
        wert_tabelle: show(offer, f.path, f.from, termsAt(result, 'from')),
        wert_richtig: show(offer, f.path, f.to, termsAt(result, 'to')),
        quelle: offer.evidence.source_url,
        geprueft_am: offer.evidence.fetched_at.slice(0, 10),
      };
      const q = new URLSearchParams({ template: 'preis-falsch.yml', ...fields });
      return { fields, url: `https://github.com/chnet/tldcost/issues/new?${q}` };
    });
}

const USAGE =
  'usage: manual-offer.mjs <reading.json> [--format json|pr|issue] [--write] [--human-checked] [--delist REASON] [--data-dir DIR]';

/**
 * Exit 0 ok, 1 validate-data findings, 2 input refused (bad usage and an unreadable reading too),
 * 3 gate hits, 4 internal error (one line "internal error: …"), never a crash with exit 1.
 * `deps.buildManualOffer` is replaceable for tests.
 */
export function main(argv, deps = {}) {
  return exitOnInternalError(() => checkedMain(argv, deps.buildManualOffer ?? buildManualOffer));
}

async function checkedMain(argv, buildManualOfferImpl) {
  let values, positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        format: { type: 'string', default: 'json' },
        write: { type: 'boolean', default: false },
        'human-checked': { type: 'boolean', default: false },
        delist: { type: 'string' },
        'data-dir': { type: 'string' },
      },
    }));
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`);
    return 2;
  }
  if (positionals.length !== 1 || !['json', 'pr', 'issue'].includes(values.format)) {
    console.error(USAGE);
    return 2;
  }
  // a --data-dir that does not exist would read every offer as a new TLD
  // presence, not truthiness: "" is refused and never falls back to the real data/
  const dataDirRefused = values['data-dir'] !== undefined && dataDirRefusal(values['data-dir']);
  if (dataDirRefused) {
    console.error(dataDirRefused);
    return 2;
  }
  const opts = values['data-dir'] !== undefined ? { dataDir: resolve(values['data-dir']) } : {};
  let reading;
  try {
    reading = JSON.parse(readFileSync(positionals[0], 'utf8'));
  } catch (err) {
    console.error(
      `Reading refused:\n  - ${positionals[0]}: not a readable JSON file (${err.code ?? err.name})`,
    );
    return 2;
  }
  const result = await buildManualOfferImpl(reading, { ...opts, delist: values.delist });
  if (!result.ok) {
    console.error(`Reading refused:\n  - ${result.errors.join('\n  - ')}`);
    return 2;
  }
  const { findings, history } = await validateOffer(result.offer, opts);
  for (const w of result.warnings) console.error(`warning: ${w}`);
  for (const g of result.gate) console.error(`GATE (human check needed): ${g}`);
  for (const f of findings) console.error(`validate-data: ${f}`);
  if (values.format === 'pr') console.log(prRows(result));
  else if (values.format === 'issue') console.log(JSON.stringify(issueForms(result), null, 2));
  else {
    const { offer, change, gate, warnings, file, delisted } = result;
    console.log(
      JSON.stringify({ file, offer, change, gate, warnings, delisted, findings, history }, null, 2),
    );
  }
  if (findings.length) return 1;
  if (result.gate.length && !values['human-checked']) {
    if (values.write)
      console.error(
        'not written: gate hits need --human-checked after a person compared them with the source',
      );
    return 3;
  }
  if (values.write) {
    for (const f of await writeOffer(result.offer, opts)) console.error(`wrote ${f}`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
