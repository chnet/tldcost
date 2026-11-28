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

/** Class of a provider id: automatic, automatic_maintainer_only, manual, excluded or unknown. */
export function providerClass(id, root = REPO_ROOT) {
  const classes = readJson(join(SKILL_DIR, 'classes.json'));
  for (const key of ['automatic', 'automatic_maintainer_only', 'manual']) {
    if (classes[key].includes(id)) return key;
  }
  const file = join(root, 'data', 'providers', `${id}.json`);
  if (!existsSync(file)) return 'unknown';
  return readJson(file).collection?.status ? 'excluded' : 'unknown';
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
