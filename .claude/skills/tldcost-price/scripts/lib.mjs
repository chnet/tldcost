// Shared helpers of the tldcost-price skill scripts. They reuse the repository's own code (scraper
// merge and gate, validate-data) instead of copying it, so the skill cannot drift from the data rules.
// Needs a checkout with `npm ci` and a build (`npm run typecheck` builds packages/core and scraper).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SKILL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_ROOT = resolve(SKILL_DIR, '..', '..', '..');

export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

/**
 * The stderr line for a --data-dir that is not an existing directory, or undefined when it is one.
 * One rule for every script: such a --data-dir is refused (exit 2), never read as an empty data/.
 * An empty value (`--data-dir ""`, e.g. from a variable that was never set) is refused too: it
 * would resolve to the working directory, or a caller would fall back to the real data/.
 */
export function dataDirRefusal(raw, dir = resolve(raw)) {
  if (raw === '') return 'data-dir refused: "": an empty value is not a directory';
  return existsSync(dir) && statSync(dir).isDirectory()
    ? undefined
    : `data-dir refused: ${raw}: not a directory`;
}

/**
 * A stored offer of data/, or undefined when the file does not exist. Fail closed on anything else:
 * a file that cannot be read, is not valid JSON or is not a JSON object throws a plain Error (an
 * internal error, exit 4), so corrupt data never reads as "no stored offer". The message names the
 * file (`label`), never its contents.
 */
export function readStoredOffer(file, label) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return undefined;
    throw new Error(`stored offer ${label} cannot be read (${err?.code ?? 'unknown error'})`, {
      cause: err,
    });
  }
  let offer;
  try {
    offer = JSON.parse(text);
  } catch {
    throw new Error(`stored offer ${label} is not valid JSON`);
  }
  if (offer === null || typeof offer !== 'object' || Array.isArray(offer)) {
    throw new Error(`stored offer ${label} is not a JSON object`);
  }
  return offer;
}

/**
 * A deliberate refusal of the input (exit 2). Any other error that reaches a script's main() is an
 * internal error (exit 4), so a caller can tell "your input was refused" from "the script broke".
 */
export class Refusal extends Error {
  name = 'Refusal';
}

/**
 * The one stderr line of an internal error: "internal error: <message>", first line only and at most
 * 200 characters. Never a stack trace, never data contents: a JSON syntax error (whose message
 * quotes the file) shows only its kind.
 */
export function internalErrorLine(err) {
  if (err instanceof SyntaxError) return 'internal error: SyntaxError (contents not shown)';
  const message = err instanceof Error ? err.message : String(err);
  return `internal error: ${message.split('\n', 1)[0].slice(0, 200)}`;
}

/**
 * Runs the body of a script's main(): any error that escapes it is exit 4 with one
 * internalErrorLine, never Node's crash with exit 1 (which means findings or a gate violation).
 */
export async function exitOnInternalError(body) {
  try {
    return await body();
  } catch (err) {
    console.error(internalErrorLine(err));
    return 4;
  }
}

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

/**
 * Characters that never go into a public text field of the skill (the --delist reason, quote,
 * promo.conditions), by Unicode property, not by a list: control (Cc) and format characters (Cf:
 * bidi, zero-width, tag characters), line and paragraph separators (Zl, Zp) and every default
 * ignorable code point (invisible fillers, variation selectors). They break a line or a table row,
 * reorder the text or cannot be seen. A lone surrogate (Cs, half of a UTF-16 pair; JSON can carry
 * one as "\ud800") is not a character at all and is refused too. The soft hyphen U+00AD (Cf) stays
 * allowed: German price pages use it. NBSP and U+202F are spaces (Zs) and stay allowed.
 */
const UNSAFE_CHAR = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
const ALLOWED_CHARS = new Set([0xad]);
/** Name of the class in the error text, first match wins; the rest is "invisible character". */
const UNSAFE_KINDS = [
  ['control character', /\p{Cc}/u],
  ['line or paragraph separator', /[\p{Zl}\p{Zp}]/u],
  ['format character', /\p{Cf}/u],
  ['lone surrogate', /\p{Cs}/u],
];

/**
 * The first character of `text` that a public text field must not contain, as
 * { code: 'U+202E', kind: 'format character' }, or null.
 */
export function unsafeChar(text) {
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (ALLOWED_CHARS.has(code) || !UNSAFE_CHAR.test(ch)) continue;
    const kind = UNSAFE_KINDS.find(([, re]) => re.test(ch))?.[0] ?? 'invisible character';
    return { code: `U+${code.toString(16).toUpperCase().padStart(4, '0')}`, kind };
  }
  return null;
}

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

/**
 * cents -> "1,49 EUR" (display only, German decimal comma like the rest of the PR table and the
 * issue form: "brutto", "pro Monat", "19,5 %"). No thousands separator.
 */
export function formatAmount(cents, currency) {
  if (cents === null || cents === undefined) return 'unknown';
  return `${Math.floor(cents / 100)},${String(cents % 100).padStart(2, '0')} ${currency}`;
}
