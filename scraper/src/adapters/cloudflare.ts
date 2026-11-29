// Cloudflare Registrar: prices from the Registrar API "domain-check" (owner decision and token test,
// 2026-11-28). The API has no TLD price list: it prices single domain names. This adapter makes no
// request and never sees a secret. A separate job of the data workflow (cloudflare-fetch, without
// npm and third-party code) runs scripts/cloudflare-fetch.sh with the token and account ID: one
// domain-check per stored offer for a random name that is very likely free. It hands over, as a
// file (CLOUDFLARE_CHECKS_FILE), only the fields this adapter reads and the sha256 of each raw
// response; the raw responses never leave that job.
//
// Without CLOUDFLARE_CHECKS_FILE (local runs, the switch CLOUDFLARE_PRICES off, a run off main) the
// adapter returns an empty result: the stored offers stay as they are. When the variable is set but
// the file is missing (the job failed), it fails closed: every stored TLD is reported as failed and
// nothing is written; the other providers run on. A file that is not valid throws, so the provider
// is reported as failed.
//
// Fail closed per TLD as well: no result for the TLD, an HTTP status other than 2xx, success false,
// registrable false, a tier other than "standard", no pricing, a currency other than USD, or an
// amount that is not a plain decimal string ("The API returns all per-year prices as strings to
// preserve decimal precision"). That TLD is reported as failed and its stored offer is not touched.
//
// Prices are USD as quoted (like Porkbun and Dynadot); the site converts them at the ECB rate.
// Cloudflare makes no VAT statement in the API: vat_included null. The API has no transfer price:
// transfer_in is never written, the stored value stays.
import { readFileSync } from 'node:fs';
import { toCents } from '../money.js';
import { newResult, type Adapter, type AdapterContext, type AdapterResult } from '../types.js';

export const CLOUDFLARE_CHECKS_ENV = 'CLOUDFLARE_CHECKS_FILE';
/**
 * The endpoint as written to evidence.source_endpoint: the real path contains the account ID,
 * which is never written. ":account_id" stands for it.
 */
export const CLOUDFLARE_ENDPOINT =
  'https://api.cloudflare.com/client/v4/accounts/:account_id/registrar/domain-check';
/** Public API reference of domain-check: the human-readable description of the source. */
export const CLOUDFLARE_SOURCE_URL =
  'https://developers.cloudflare.com/api/resources/registrar/methods/check/';

/** TLDs with a stored Cloudflare offer (data/offers/cloudflare/). A new TLD needs a person first. */
export const STORED_TLDS: ReadonlySet<string> = new Set([
  'ai',
  'app',
  'biz',
  'cloud',
  'co',
  'com',
  'dev',
  'info',
  'io',
  'me',
  'net',
  'online',
  'org',
  'shop',
  'xyz',
]);

/**
 * .ai has a 2-year minimum registration (entered by hand with a quote, chnet/tldcost#28). The API
 * gives per-year prices without the minimum term: skipped, the file stays.
 */
const UNVERIFIED_TERM = new Set(['ai']);

/** One domain-check as written by scripts/cloudflare-fetch.sh. */
export interface Check {
  tld: string;
  name: string;
  fetched_at: string;
  /** HTTP status; 0 = the request failed. */
  status: number;
  /** sha256 of the raw response bytes, as evidenceHash writes it ("sha256:<hex>"). */
  body_sha256: string;
  /**
   * The response reduced to the fields read here (same structure, no type conversion), or null when
   * it was empty or not a single JSON object.
   */
  response: unknown;
}

/**
 * Reads the checks file: undefined when the checks were not meant to run (variable unset),
 * 'missing' when they were but the file is not there (the fetch job failed).
 */
export type ChecksReader = () => Uint8Array | 'missing' | undefined;

export const readChecksFromEnv: ChecksReader = () => {
  const path = process.env[CLOUDFLARE_CHECKS_ENV];
  if (!path) return undefined;
  try {
    return readFileSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw err;
  }
};

const ISO_SECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const SHA256 = /^sha256:[0-9a-f]{64}$/;

const show = (v: unknown): string => JSON.stringify(v) ?? String(v);

/** The checks file to its checks by TLD; throws unless every entry has the expected shape. */
export function parseChecks(text: string): Map<string, Check> {
  const json = JSON.parse(text) as { schema_version?: unknown; checks?: unknown };
  if (json.schema_version !== 2 || !Array.isArray(json.checks)) {
    throw new Error('checks file: expected schema_version 2 and a checks list');
  }
  const checks = new Map<string, Check>();
  for (const c of json.checks as (Partial<Check> | null)[]) {
    const ok =
      typeof c?.tld === 'string' &&
      typeof c.name === 'string' &&
      c.name.startsWith('tldcost-check-') &&
      c.name.endsWith(`.${c.tld}`) &&
      typeof c.fetched_at === 'string' &&
      ISO_SECONDS.test(c.fetched_at) &&
      Number.isInteger(c.status) &&
      typeof c.body_sha256 === 'string' &&
      SHA256.test(c.body_sha256) &&
      (c.response === null || (typeof c.response === 'object' && !Array.isArray(c.response)));
    if (!ok || checks.has(c.tld as string)) {
      throw new Error(`checks file: bad or duplicate entry ${show(c?.tld)}`);
    }
    checks.set(c.tld as string, c as Check);
  }
  return checks;
}

interface CheckedDomain {
  name?: unknown;
  registrable?: unknown;
  tier?: unknown;
  reason?: unknown;
  pricing?: { currency?: unknown; registration_cost?: unknown; renewal_cost?: unknown } | null;
}

interface CheckResponse {
  success?: unknown;
  errors?: unknown;
  result?: { domains?: unknown } | null;
}

/** API errors as "code: message", at most three. */
function apiErrors(errors: unknown): string {
  if (!Array.isArray(errors) || errors.length === 0) return 'no error details';
  return errors
    .slice(0, 3)
    .map(
      (e: { code?: unknown; message?: unknown } | null) => `${show(e?.code)}: ${show(e?.message)}`,
    )
    .join('; ');
}

/** The checked domain from a (reduced) domain-check response; throws on anything else. */
export function readCheck(response: unknown, name: string): CheckedDomain {
  if (response === null || typeof response !== 'object') {
    throw new Error('response is not a JSON object');
  }
  const json = response as CheckResponse;
  if (json.success !== true) {
    throw new Error(`success ${show(json.success)} (${apiErrors(json.errors)})`);
  }
  const domains = json.result?.domains;
  if (!Array.isArray(domains)) throw new Error('response has no result.domains list');
  const hits = (domains as CheckedDomain[]).filter((d) => d?.name === name);
  if (hits.length !== 1)
    throw new Error(`response has ${hits.length} entries for the checked name`);
  return hits[0] as CheckedDomain;
}

/** USD amount string to cents: at most two decimals (toCents, no floating point). */
function usdCents(value: unknown, field: string): number {
  if (typeof value !== 'string') throw new Error(`${field} is not a string: ${show(value)}`);
  return toCents(value);
}

/** Prices in USD cents from a checked domain; throws when the domain must not be used. */
export function priceOf(d: CheckedDomain): { year1: number; renewal: number } {
  if (d.registrable !== true) {
    throw new Error(`registrable ${show(d.registrable)}${d.reason ? ` (${show(d.reason)})` : ''}`);
  }
  if (d.tier !== 'standard') throw new Error(`tier ${show(d.tier)}, not "standard"`);
  const p = d.pricing;
  if (!p || typeof p !== 'object') throw new Error('no pricing');
  if (p.currency !== 'USD') throw new Error(`currency ${show(p.currency)}, not "USD"`);
  return {
    year1: usdCents(p.registration_cost, 'registration_cost'),
    renewal: usdCents(p.renewal_cost, 'renewal_cost'),
  };
}

/** The prices of one check; throws with the reason when it cannot be used. */
function evaluate(check: Check): { year1: number; renewal: number } {
  if (check.status === 0) throw new Error('request failed (no response)');
  if (check.status < 200 || check.status > 299) {
    // not JSON: the status alone
    const details = check.response
      ? ` (${apiErrors((check.response as CheckResponse).errors)})`
      : '';
    throw new Error(`HTTP ${check.status}${details}`);
  }
  return priceOf(readCheck(check.response, check.name));
}

export function createCloudflareAdapter(readChecks: ChecksReader): Adapter {
  return {
    id: 'cloudflare',
    async fetch(ctx: AdapterContext): Promise<AdapterResult> {
      const raw = readChecks();
      const result = newResult();
      if (raw === undefined) return result;
      const checks = raw === 'missing' ? undefined : parseChecks(Buffer.from(raw).toString('utf8'));
      for (const tld of ctx.tlds) {
        if (!STORED_TLDS.has(tld)) {
          result.skipped.push({ tld, reason: 'no stored offer (a new TLD needs a manual check)' });
          continue;
        }
        if (UNVERIFIED_TERM.has(tld)) {
          result.skipped.push({
            tld,
            reason: 'multi-year minimum term, per-year vs per-term price not verified',
          });
          continue;
        }
        if (!checks) {
          result.failed.push({
            tld,
            reason: `no domain-check results (${CLOUDFLARE_CHECKS_ENV} missing: job cloudflare-fetch failed)`,
          });
          continue;
        }
        const check = checks.get(tld);
        if (!check) {
          result.failed.push({ tld, reason: 'no domain-check result for this TLD' });
          continue;
        }
        let price;
        try {
          price = evaluate(check);
        } catch (err) {
          result.failed.push({ tld, reason: (err as Error).message });
          continue;
        }
        // Same rule as Porkbun: the API has no list price and no promo period. A first-year price
        // below renewal looks like a sale and needs a stored promo (run.ts); otherwise the
        // registration price is the list price, checked by run.ts against the stored one.
        const sale = price.year1 < price.renewal;
        result.offers.push({
          tld,
          currency: 'USD',
          vat_included: null,
          price: {
            unit: 'year',
            setup: 0,
            year1: price.year1,
            ...(sale ? {} : { year1_regular: price.year1 }),
            renewal: price.renewal,
            term_years: 1,
            renewal_term_years: 1,
          },
          ...(sale
            ? { promoRequired: 'first-year price below renewal without a stored promo' }
            : { promo: null, derivedListPrice: true as const }),
          evidence: {
            source_url: CLOUDFLARE_SOURCE_URL,
            source_endpoint: CLOUDFLARE_ENDPOINT,
            fetched_at: check.fetched_at,
            method: 'api',
            evidence_hash: check.body_sha256,
            // VAT treatment for EU consumers is unknown (provider research)
            confidence: 'medium',
          },
        });
      }
      return result;
    },
  };
}

export const cloudflare: Adapter = createCloudflareAdapter(readChecksFromEnv);
