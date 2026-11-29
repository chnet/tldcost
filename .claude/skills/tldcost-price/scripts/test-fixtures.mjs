// Test fixtures of the tldcost-price skill: a temporary data/ directory with the providers' files
// from the repository and the tests' own offers, so the tests never depend on live offer values.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { REPO_ROOT, repoModule } from './lib.mjs';

/** The skill tests need the build of packages/core and scraper; fail with a clear message. */
export function assertBuilt(root = REPO_ROOT) {
  for (const rel of ['scraper/dist/run.js', 'packages/core/dist/index.js']) {
    if (!existsSync(join(root, rel))) {
      throw new Error(
        `${rel} missing: run "npm run validate" (it builds packages/core and scraper) before "npm test"`,
      );
    }
  }
}

/**
 * Creates a temporary data/ with providers/<id>.json copied from the repository and the given
 * offers, and seeds their price histories with the scraper's syncHistory. Returns { dataDir, cleanup }.
 */
export async function makeData({ providers, offers }) {
  const { formatJson, syncHistory } = await repoModule('scraper/dist/run.js');
  const tmp = mkdtempSync(join(tmpdir(), 'tldcost-price-fixture-'));
  const dataDir = join(tmp, 'data');
  mkdirSync(join(dataDir, 'providers'), { recursive: true });
  for (const id of providers) {
    copyFileSync(
      join(REPO_ROOT, 'data', 'providers', `${id}.json`),
      join(dataDir, 'providers', `${id}.json`),
    );
  }
  for (const offer of offers) {
    const file = join(dataDir, 'offers', offer.provider, `${offer.tld}.json`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, await formatJson(offer, file));
  }
  await syncHistory(dataDir);
  return { dataDir, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

/** A hand-entered offer of a manual provider (test values, not live data). */
export const manualOffer = () => ({
  schema_version: 2,
  provider: 'host-europe',
  tld: 'de',
  currency: 'EUR',
  vat_included: true,
  price: {
    unit: 'month',
    setup: 0,
    year1: 8,
    year1_regular: 99,
    renewal: 99,
    transfer_in: null,
    transfer_out: null,
    icann_fee_included: null,
  },
  promo: {
    conditions: 'Test promo: one domain per customer.',
    valid_until: null,
    max_per_customer: 1,
    max_per_customer_source: {
      url: 'https://www.hosteurope.de/Domain-Namen/Preis/',
      quote: 'Test promo: one domain per customer.',
    },
    limit_scope: 'per_customer',
  },
  features: { whois_privacy: 'n/a' },
  evidence: {
    source_url: 'https://www.hosteurope.de/Domain-Namen/Preis/',
    fetched_at: '2026-11-15T09:00:00Z',
    method: 'manual',
    confidence: 'medium',
  },
  provider_verified: false,
});

/** A scraped offer of an automatic provider with a renewal far below the saved strato page. */
export const scrapedOffer = (renewal) => ({
  schema_version: 2,
  provider: 'strato',
  tld: 'io',
  currency: 'EUR',
  vat_included: true,
  price: {
    unit: 'month',
    setup: 0,
    year1: 333,
    year1_regular: null,
    renewal,
    transfer_in: null,
    transfer_out: null,
    icann_fee_included: null,
  },
  promo: null,
  evidence: {
    source_url: 'https://www.strato.de/domains/io-domain/',
    fetched_at: '2026-11-20T06:00:00Z',
    method: 'scrape',
    confidence: 'high',
  },
  provider_verified: false,
});

/** An offer of a manual provider with an operator adapter (test values, not live data). */
export const operatorOffer = (tld, method) => ({
  schema_version: 2,
  provider: 'aws-route53',
  tld,
  currency: 'USD',
  vat_included: false,
  price: {
    unit: 'year',
    setup: 0,
    year1: 1500,
    year1_regular: 1500,
    renewal: 1500,
    transfer_in: 1500,
    transfer_out: null,
    icann_fee_included: null,
  },
  promo: null,
  evidence: {
    source_url:
      'https://d32ze2gidvkk54.cloudfront.net/Amazon_Route_53_Domain_Registration_Pricing_20140731.pdf',
    fetched_at: '2026-11-15T09:00:00Z',
    method,
    confidence: method === 'manual' ? 'medium' : 'high',
  },
  provider_verified: false,
});

/**
 * An offer kept unknown by an owner decision (classes.json keep_unknown): offered, no price confirmed
 * by hand, confidence low (test values in the shape of Route 53 .ai, not live data).
 */
export const unknownOffer = (tld) => ({
  schema_version: 2,
  provider: 'aws-route53',
  tld,
  currency: 'USD',
  vat_included: false,
  price: {
    unit: 'year',
    setup: null,
    year1: null,
    renewal: null,
    transfer_in: null,
    transfer_out: null,
    icann_fee_included: null,
  },
  promo: null,
  evidence: {
    source_url:
      'https://d32ze2gidvkk54.cloudfront.net/Amazon_Route_53_Domain_Registration_Pricing_20140731.pdf',
    fetched_at: '2026-11-15T09:00:00Z',
    method: 'manual',
    confidence: 'low',
  },
  provider_verified: false,
});

/** A stored INWX offer: EUR net per year, as the weekly update writes it (test values). */
export const inwxOffer = (tld, price = {}, over = {}) => ({
  schema_version: 2,
  provider: 'inwx',
  tld,
  currency: 'EUR',
  vat_included: false,
  price: {
    unit: 'year',
    setup: 0,
    year1: 1000,
    year1_regular: 1000,
    renewal: 1000,
    transfer_in: 1000,
    transfer_out: 0,
    icann_fee_included: null,
    ...price,
  },
  promo: null,
  evidence: {
    source_url: 'https://www.inwx.de/de/domain/pricelist',
    source_endpoint: 'https://www.inwx.de/api/v1/domain/all-prices',
    fetched_at: '2026-11-20T06:00:00Z',
    method: 'api',
    evidence_hash: `sha256:${'0'.repeat(64)}`,
    confidence: 'high',
  },
  provider_verified: false,
  ...over,
});
