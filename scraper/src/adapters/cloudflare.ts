// Cloudflare Registrar: prices from the Registrar API "domain-check" (owner decision and token test,
// 2026-11-28). The API has no TLD price list: it prices single domain names. Per stored TLD
// the adapter checks one random name that is very likely free (POST, read-only: "It is a read-only
// operation — it does not create, modify, or reserve any domains"). The token has only the
// permission "Registrar Domains: Read" and belongs to an account used for price checks only.
//
// Token and account ID come from the environment only (CLOUDFLARE_REGISTRAR_TOKEN,
// CLOUDFLARE_REGISTRAR_ACCOUNT_ID, GitHub secrets of the scheduled run on main). Neither is ever
// written to an offer, the log, the report or an error message: the account ID is part of the API
// path, so every message from this adapter goes through redact(). Without both variables (local
// runs, pull requests, a missing secret) the adapter makes no request and fails closed: every
// stored TLD is reported as failed, nothing is written, the other providers run on.
//
// Fail closed per TLD: success false, registrable false, a tier other than "standard", a premium
// flag, no pricing, a currency other than USD or an amount that is not a plain decimal: that TLD is
// reported as failed and its stored offer is not touched.
//
// Prices are USD as quoted (like Porkbun and Dynadot); the site converts them at the ECB rate.
// Cloudflare makes no VAT statement in the API: vat_included null. The API gives no transfer price,
// so the stored transfer_in stays.
import { randomBytes } from 'node:crypto';
import { evidenceHash } from '../evidence.js';
import { toCents } from '../money.js';
import { isoSeconds } from '../tlds.js';
import { newResult, type Adapter, type AdapterContext, type AdapterResult } from '../types.js';

export const CLOUDFLARE_TOKEN_ENV = 'CLOUDFLARE_REGISTRAR_TOKEN';
export const CLOUDFLARE_ACCOUNT_ENV = 'CLOUDFLARE_REGISTRAR_ACCOUNT_ID';
export const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4';
/**
 * The endpoint as written to evidence.source_endpoint: the real path contains the account ID,
 * which is never written. ":account_id" stands for it.
 */
export const CLOUDFLARE_ENDPOINT = `${CLOUDFLARE_API}/accounts/:account_id/registrar/domain-check`;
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
 * .ai has a 2-year minimum registration (entered by hand with a quote, chnet/tldcost#28). Whether
 * domain-check prices one year or the minimum term is not verified: skipped, the file stays.
 */
const UNVERIFIED_TERM = new Set(['ai']);

export interface CloudflareCredentials {
  token: string;
  accountId: string;
}

/** Cloudflare account IDs are 32 hex characters; API tokens are URL-safe base64 text. */
const ACCOUNT_ID = /^[0-9a-f]{32}$/;
const TOKEN = /^[A-Za-z0-9_-]{20,}$/;

/**
 * Reads the credentials. undefined when neither variable is set. Throws when only one is set or a
 * value has the wrong format; the message names the variable, never its value.
 */
export function readCredentials(
  env: Record<string, string | undefined> = process.env,
): CloudflareCredentials | undefined {
  const token = env[CLOUDFLARE_TOKEN_ENV] ?? '';
  const accountId = env[CLOUDFLARE_ACCOUNT_ENV] ?? '';
  if (!token && !accountId) return undefined;
  if (!token) throw new Error(`${CLOUDFLARE_TOKEN_ENV} is not set (${CLOUDFLARE_ACCOUNT_ENV} is)`);
  if (!accountId)
    throw new Error(`${CLOUDFLARE_ACCOUNT_ENV} is not set (${CLOUDFLARE_TOKEN_ENV} is)`);
  if (!TOKEN.test(token)) throw new Error(`${CLOUDFLARE_TOKEN_ENV} has an unexpected format`);
  if (!ACCOUNT_ID.test(accountId)) {
    throw new Error(`${CLOUDFLARE_ACCOUNT_ENV} has an unexpected format`);
  }
  return { token, accountId };
}

/** Replaces every occurrence of the token and the account ID with "***". */
export function redact(text: string, creds: CloudflareCredentials): string {
  return text.split(creds.token).join('***').split(creds.accountId).join('***');
}

/** A random name that is very likely free: "tldcost-check-" plus 12 hex characters. */
export const randomLabel = (): string => `tldcost-check-${randomBytes(6).toString('hex')}`;

interface CheckedDomain {
  name?: unknown;
  registrable?: unknown;
  tier?: unknown;
  premium?: unknown;
  reason?: unknown;
  pricing?: { currency?: unknown; registration_cost?: unknown; renewal_cost?: unknown } | null;
}

interface CheckResponse {
  success?: unknown;
  errors?: unknown;
  result?: { domains?: unknown } | null;
}

const show = (v: unknown): string => JSON.stringify(v) ?? String(v);

/** API errors as "code: message", at most three. */
function apiErrors(errors: unknown): string {
  if (!Array.isArray(errors) || errors.length === 0) return 'no error details';
  return errors
    .slice(0, 3)
    .map((e: { code?: unknown; message?: unknown }) => `${show(e?.code)}: ${show(e?.message)}`)
    .join('; ');
}

/** USD amount string to cents, exactly two decimals at most (toCents, no floating point). */
function usdCents(value: unknown, field: string): number {
  if (typeof value !== 'string') throw new Error(`${field} is not a string: ${show(value)}`);
  return toCents(value);
}

/**
 * The checked domain from a domain-check response, or a reason why it cannot be used. Throws on a
 * response that does not have the documented shape.
 */
export function readCheck(text: string, name: string): CheckedDomain {
  const json = JSON.parse(text) as CheckResponse;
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

/** Prices in USD cents from a checked domain; throws when the domain must not be used. */
export function priceOf(d: CheckedDomain): { year1: number; renewal: number } {
  if (d.registrable !== true) {
    throw new Error(`registrable ${show(d.registrable)}${d.reason ? ` (${show(d.reason)})` : ''}`);
  }
  if (d.premium === true) throw new Error('premium name');
  if (d.tier !== 'standard') throw new Error(`tier ${show(d.tier)}, not "standard"`);
  const p = d.pricing;
  if (!p || typeof p !== 'object') throw new Error('no pricing');
  if (p.currency !== 'USD') throw new Error(`currency ${show(p.currency)}, not "USD"`);
  return {
    year1: usdCents(p.registration_cost, 'registration_cost'),
    renewal: usdCents(p.renewal_cost, 'renewal_cost'),
  };
}

export interface CloudflareDeps {
  credentials: () => CloudflareCredentials | undefined;
  label: () => string;
}

export function createCloudflareAdapter(deps: CloudflareDeps): Adapter {
  return {
    id: 'cloudflare',
    async fetch(ctx: AdapterContext): Promise<AdapterResult> {
      const creds = deps.credentials();
      const result = newResult();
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
        if (!creds) {
          result.failed.push({
            tld,
            reason: `${CLOUDFLARE_TOKEN_ENV} and ${CLOUDFLARE_ACCOUNT_ENV} not set: no request`,
          });
          continue;
        }
        const url = `${CLOUDFLARE_API}/accounts/${creds.accountId}/registrar/domain-check`;
        const headers = { authorization: `Bearer ${creds.token}` };
        const name = `${deps.label()}.${tld}`;
        try {
          const res = await ctx.http.postJson(url, { domains: [name] }, headers);
          const fetchedAt = isoSeconds(ctx.now());
          if (res.status < 200 || res.status > 299) {
            let details = '';
            try {
              details = ` (${apiErrors((JSON.parse(res.text) as CheckResponse).errors)})`;
            } catch {
              // not JSON: the status alone
            }
            throw new Error(`HTTP ${res.status}${details}`);
          }
          const price = priceOf(readCheck(res.text, name));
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
              fetched_at: fetchedAt,
              method: 'api',
              evidence_hash: evidenceHash(res.bytes),
              // VAT treatment for EU consumers is unknown (provider research)
              confidence: 'medium',
            },
          });
        } catch (err) {
          result.failed.push({ tld, reason: redact((err as Error).message, creds) });
        }
      }
      return result;
    },
  };
}

export const cloudflare: Adapter = createCloudflareAdapter({
  credentials: () => readCredentials(process.env),
  label: randomLabel,
});
