// Shared helpers of the tldcost-price skill scripts. They reuse the repository's own code (scraper
// merge and gate, validate-data) instead of copying it, so the skill cannot drift from the data rules.
// Needs a checkout with `npm ci` and a build (`npm run typecheck` builds packages/core and scraper).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SKILL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_ROOT = resolve(SKILL_DIR, '..', '..', '..');

export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

/** Imports a module of the repository (scraper/dist/... or scripts/...); explains a missing build. */
export async function repoModule(rel, root = REPO_ROOT) {
  const file = join(root, rel);
  if (!existsSync(file)) {
    throw new Error(
      `${rel} not found: run "npm ci" and "npm run typecheck" in the repository first`,
    );
  }
  return import(pathToFileURL(file).href);
}

/** classes.json: the class lists, the operator adapters and the allowed source hosts per provider. */
export const loadClasses = () => readJson(join(SKILL_DIR, 'classes.json'));

/**
 * Class of a provider id: automatic, automatic_maintainer_only, manual, excluded or unknown.
 * `dataDir` is the data/ directory whose providers/ tell an excluded provider from an unknown one.
 */
export function providerClass(id, dataDir = join(REPO_ROOT, 'data')) {
  const classes = loadClasses();
  for (const key of ['automatic', 'automatic_maintainer_only', 'manual']) {
    if (classes[key].includes(id)) return key;
  }
  const file = join(dataDir, 'providers', `${id}.json`);
  if (!existsSync(file)) return 'unknown';
  return readJson(file).collection?.status ? 'excluded' : 'unknown';
}

/** Allowed source of a manual provider: exact hosts and allowed query keys (default none). */
export function sourceRule(id) {
  const rule = loadClasses().sources?.[id];
  return { hosts: rule?.hosts ?? [], query: rule?.query ?? [] };
}

/**
 * The CSV-only route of a provider whose adapter the skill never runs (classes.json `csv_only`):
 * { csv_url, fields, manual_fields }, or undefined.
 */
export const csvOnlyRule = (id) => loadClasses().csv_only?.[id];

/** TLDs of a provider that stay unknown by an owner decision (classes.json `keep_unknown`). */
export const keepUnknown = (id) => loadClasses().keep_unknown?.[id] ?? [];

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * true when `amount` (as typed, e.g. "0,99") stands in `quote` as a whole number: no digit, point
 * or comma right before it, and no digit or decimal part right after it. "0,9" is not found in
 * "0,99 €", "9,99" not in "19,99"; a sentence point after the number is fine ("0,99.").
 */
export function amountInQuote(amount, quote) {
  return new RegExp(`(?<![\\d.,])${escapeRegExp(amount)}(?![\\d]|[.,]\\d)`).test(quote);
}

const AMOUNT = /^(\d{1,7})(?:[.,](\d{1,2}))?$/;

/**
 * A price as read on the page ("1,49", "11.62", "0") to integer minor units (cents). Never a float.
 * Thousands separators, signs, currency symbols and spaces are refused (fail closed): the person
 * types the bare amount, and the same text must appear in the quote.
 */
export function parseAmount(text) {
  if (typeof text !== 'string') throw new TypeError(`amount must be a string as read, got ${text}`);
  const m = AMOUNT.exec(text);
  if (!m) throw new RangeError(`amount "${text}" is not a plain number like 1,49 or 11.62`);
  const cents = (m[2] ?? '').padEnd(2, '0');
  return Number(m[1]) * 100 + Number(cents);
}

/** cents -> "1.49 EUR" (display only). */
export function formatAmount(cents, currency) {
  if (cents === null || cents === undefined) return 'unknown';
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')} ${currency}`;
}
