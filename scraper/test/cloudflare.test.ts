import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  CLOUDFLARE_ACCOUNT_ENV,
  CLOUDFLARE_ENDPOINT,
  CLOUDFLARE_SOURCE_URL,
  CLOUDFLARE_TOKEN_ENV,
  cloudflare,
  createCloudflareAdapter,
  randomLabel,
  readCredentials,
  redact,
  type CloudflareCredentials,
} from '../src/adapters/cloudflare.js';
import { HttpClient } from '../src/http.js';
import { run, summarize } from '../src/run.js';
import { MVP_TLDS } from '../src/tlds.js';
import { ctxFor, fixture, UA } from './helpers.js';

// Test values only: the format of a real account ID and token, nothing else.
const CREDS: CloudflareCredentials = {
  token: 'TESTTOKEN_abcdefghijklmnopqrstuvwxyz0123',
  accountId: '0123456789abcdef0123456789abcdef',
};
const LABEL = 'tldcost-check-000000000000';
const URL_WITH_ID = `https://api.cloudflare.com/client/v4/accounts/${CREDS.accountId}/registrar/domain-check`;

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type Reply = { status?: number; body: string } | Error;

/** fetch stand-in: answers each domain-check with `reply(name)`; records every call. */
function cloudflareHttp(reply: (name: string, tld: string) => Reply) {
  const calls: Call[] = [];
  const fetch = (async (input: URL | string, init?: RequestInit) => {
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    calls.push({
      url: String(input),
      method: String(init?.method),
      headers: init?.headers as Record<string, string>,
      body,
    });
    const name = (body as { domains: string[] }).domains[0] as string;
    const r = reply(name, name.slice(name.lastIndexOf('.') + 1));
    if (r instanceof Error) throw r;
    return new Response(new TextEncoder().encode(r.body), {
      status: r.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof globalThis.fetch;
  let now = 1_000_000;
  const http = new HttpClient({
    userAgent: UA,
    fetch,
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
  });
  return { http, calls };
}

/** The owner's reported response (2026-11-28), for any checked name. */
const ok = (name: string, over: Record<string, unknown> = {}) =>
  fixture('cloudflare/domain-check.json')
    .replace(`${LABEL}.com`, name)
    .replace('"tier": "standard"', `"tier": ${JSON.stringify(over.tier ?? 'standard')}`);

const domainResponse = (domain: Record<string, unknown>, envelope: Record<string, unknown> = {}) =>
  JSON.stringify({
    success: true,
    errors: [],
    messages: [],
    result: { domains: [domain] },
    ...envelope,
  });

/** null: no credentials (neither variable set). */
const adapter = (creds: CloudflareCredentials | null = CREDS) =>
  createCloudflareAdapter({ credentials: () => creds ?? undefined, label: () => LABEL });

const fetchWith = (
  reply: (name: string, tld: string) => Reply,
  tlds: readonly string[] = ['com'],
) => {
  const { http, calls } = cloudflareHttp(reply);
  return adapter()
    .fetch(ctxFor(http, tlds))
    .then((result) => ({ result, calls }));
};

const leaks = (text: string) => text.includes(CREDS.token) || text.includes(CREDS.accountId);

describe('cloudflare adapter', () => {
  it('maps the owner-reported response (11.17 USD, standard tier) to a USD offer', async () => {
    const { result, calls } = await fetchWith((name) => ({ body: ok(name) }));
    expect(result.failed).toEqual([]);
    expect(result.offers).toHaveLength(1);
    const com = result.offers[0];
    expect(com).toMatchObject({
      tld: 'com',
      currency: 'USD',
      vat_included: null,
      price: {
        unit: 'year',
        setup: 0,
        year1: 1117,
        year1_regular: 1117,
        renewal: 1117,
        term_years: 1,
        renewal_term_years: 1,
      },
      promo: null,
      derivedListPrice: true,
      evidence: {
        source_url: CLOUDFLARE_SOURCE_URL,
        source_endpoint: CLOUDFLARE_ENDPOINT,
        fetched_at: '2026-11-13T06:00:00Z',
        method: 'api',
        confidence: 'medium',
      },
    });
    // no transfer price in the API: the stored transfer_in stays (merge keeps fields left out)
    expect(com?.price).not.toHaveProperty('transfer_in');
    expect(com?.evidence.evidence_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(com?.evidence.source_endpoint).not.toContain(CREDS.accountId);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: URL_WITH_ID,
      method: 'POST',
      body: { domains: [`${LABEL}.com`] },
    });
    expect(calls[0]?.headers).toMatchObject({
      authorization: `Bearer ${CREDS.token}`,
      'content-type': 'application/json',
      'user-agent': UA,
    });
  });

  it('checks each stored TLD once with its own name, skips .ai and TLDs without a stored offer', async () => {
    const { result, calls } = await fetchWith((name) => ({ body: ok(name) }), MVP_TLDS);
    expect(calls).toHaveLength(14);
    expect(calls.every((c) => c.url === URL_WITH_ID && c.method === 'POST')).toBe(true);
    expect(result.offers.map((o) => o.tld).sort()).toEqual([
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
    expect(result.skipped).toEqual(
      expect.arrayContaining([
        { tld: 'ai', reason: expect.stringMatching(/multi-year/) },
        { tld: 'de', reason: expect.stringMatching(/no stored offer/) },
      ]),
    );
    expect(result.skipped.map((s) => s.tld).sort()).toEqual([
      'ai',
      'at',
      'berlin',
      'ch',
      'de',
      'eu',
    ]);
    expect(result.notOffered).toEqual([]);
  });

  it('treats a first-year price below renewal as a sale that needs a stored promo', async () => {
    const body = (name: string) =>
      domainResponse({
        name,
        registrable: true,
        tier: 'standard',
        pricing: { currency: 'USD', registration_cost: '4.99', renewal_cost: '11.17' },
      });
    const { result } = await fetchWith((name) => ({ body: body(name) }));
    const com = result.offers[0];
    expect(com?.price).toMatchObject({ year1: 499, renewal: 1117 });
    expect(com?.price).not.toHaveProperty('year1_regular');
    expect(com).not.toHaveProperty('promo');
    expect(com?.promoRequired).toMatch(/below renewal/);
  });

  describe('fails closed per TLD (nothing written, reason reported)', () => {
    const domain = (over: Record<string, unknown>) => (name: string) => ({
      body: domainResponse({
        name,
        registrable: true,
        tier: 'standard',
        pricing: { currency: 'USD', registration_cost: '11.17', renewal_cost: '11.17' },
        ...over,
      }),
    });
    const cases: [string, (name: string) => Reply, RegExp][] = [
      [
        'registrable false',
        domain({ registrable: false, reason: 'domain_unavailable' }),
        /registrable false/,
      ],
      ['registrable false, no reason', domain({ registrable: false }), /^registrable false$/],
      ['registrable missing', domain({ registrable: undefined }), /^registrable undefined$/],
      [
        'success false without details',
        () => ({ body: JSON.stringify({ success: false }) }),
        /success false \(no error details\)/,
      ],
      [
        'success false with an empty error entry',
        () => ({ body: JSON.stringify({ success: false, errors: [null] }) }),
        /success false \(undefined: undefined\)/,
      ],
      ['tier premium', domain({ tier: 'premium' }), /tier "premium"/],
      ['premium flag', domain({ premium: true }), /premium name/],
      ['no pricing', domain({ pricing: undefined }), /no pricing/],
      ['pricing null', domain({ pricing: null }), /no pricing/],
      [
        'currency EUR',
        domain({ pricing: { currency: 'EUR', registration_cost: '10.00', renewal_cost: '10.00' } }),
        /currency "EUR"/,
      ],
      [
        'three decimals',
        domain({
          pricing: { currency: 'USD', registration_cost: '11.175', renewal_cost: '11.17' },
        }),
        /more than two decimals/,
      ],
      [
        'amount as a number',
        domain({ pricing: { currency: 'USD', registration_cost: 11.17, renewal_cost: '11.17' } }),
        /registration_cost is not a string/,
      ],
      [
        'negative amount',
        domain({ pricing: { currency: 'USD', registration_cost: '11.17', renewal_cost: '-1.00' } }),
        /not a non-negative decimal/,
      ],
      ['another name only', () => ({ body: domainResponse({ name: 'other.com' }) }), /0 entries/],
      [
        'success false',
        () => ({
          body: JSON.stringify({
            success: false,
            errors: [
              { code: 10000, message: `Authentication error for account ${CREDS.accountId}` },
            ],
          }),
        }),
        /success false \(10000: "Authentication error for account \*\*\*"\)/,
      ],
      [
        'no result.domains',
        () => ({ body: JSON.stringify({ success: true, result: {} }) }),
        /no result\.domains/,
      ],
      ['not JSON', () => ({ body: '<html>challenge</html>' }), /JSON/],
      [
        'HTTP 403 with API errors',
        () => ({
          status: 403,
          body: JSON.stringify({
            success: false,
            errors: [{ code: 9109, message: 'Unauthorized' }],
          }),
        }),
        /HTTP 403 \(9109: "Unauthorized"\)/,
      ],
      ['HTTP 500 without JSON', () => ({ status: 500, body: 'oops' }), /^HTTP 500$/],
      [
        'network error naming the URL',
        () => new TypeError(`fetch failed for ${URL_WITH_ID}`),
        /request to api\.cloudflare\.com failed \(TypeError\)/,
      ],
    ];
    for (const [label, reply, reason] of cases) {
      it(label, async () => {
        const { result } = await fetchWith(reply);
        expect(result.offers).toEqual([]);
        expect(result.failed).toEqual([{ tld: 'com', reason: expect.stringMatching(reason) }]);
        expect(leaks(JSON.stringify(result))).toBe(false);
      });
    }

    it('does not follow a redirect (the token reaches no other URL)', async () => {
      const calls: string[] = [];
      const fetch = (async (input: URL | string) => {
        calls.push(String(input));
        return new Response(null, { status: 302, headers: { location: 'https://evil.example/' } });
      }) as typeof globalThis.fetch;
      const http = new HttpClient({ userAgent: UA, fetch, sleep: async () => {} });
      const result = await adapter().fetch(ctxFor(http, ['com']));
      expect(calls).toEqual([URL_WITH_ID]);
      expect(result.failed).toEqual([
        { tld: 'com', reason: 'HTTP 302 redirect from api.cloudflare.com not followed' },
      ]);
    });
  });

  it('without credentials: no request, every stored TLD failed', async () => {
    const { http, calls } = cloudflareHttp((name) => ({ body: ok(name) }));
    const result = await adapter(null).fetch(ctxFor(http, ['com', 'net', 'ai', 'de']));
    expect(calls).toEqual([]);
    expect(result.offers).toEqual([]);
    expect(result.failed).toEqual([
      { tld: 'com', reason: expect.stringMatching(/not set: no request/) },
      { tld: 'net', reason: expect.stringMatching(/not set: no request/) },
    ]);
    expect(result.skipped.map((s) => s.tld)).toEqual(['ai', 'de']);
  });
});

describe('readCredentials', () => {
  it('reads both variables', () => {
    expect(
      readCredentials({
        [CLOUDFLARE_TOKEN_ENV]: CREDS.token,
        [CLOUDFLARE_ACCOUNT_ENV]: CREDS.accountId,
      }),
    ).toEqual(CREDS);
  });

  it('is undefined when neither is set (also when both are empty)', () => {
    expect(readCredentials({})).toBeUndefined();
    expect(
      readCredentials({ [CLOUDFLARE_TOKEN_ENV]: '', [CLOUDFLARE_ACCOUNT_ENV]: '' }),
    ).toBeUndefined();
  });

  it('throws when only one is set or a value is malformed, without the value', () => {
    const errors = [
      () => readCredentials({ [CLOUDFLARE_TOKEN_ENV]: CREDS.token }),
      () => readCredentials({ [CLOUDFLARE_ACCOUNT_ENV]: CREDS.accountId }),
      () =>
        readCredentials({
          [CLOUDFLARE_TOKEN_ENV]: 'short',
          [CLOUDFLARE_ACCOUNT_ENV]: CREDS.accountId,
        }),
      () =>
        readCredentials({
          [CLOUDFLARE_TOKEN_ENV]: CREDS.token,
          [CLOUDFLARE_ACCOUNT_ENV]: 'not-an-id',
        }),
    ].map((f) => {
      try {
        f();
      } catch (err) {
        return (err as Error).message;
      }
      return 'no error';
    });
    expect(errors).toEqual([
      `${CLOUDFLARE_ACCOUNT_ENV} is not set (${CLOUDFLARE_TOKEN_ENV} is)`,
      `${CLOUDFLARE_TOKEN_ENV} is not set (${CLOUDFLARE_ACCOUNT_ENV} is)`,
      `${CLOUDFLARE_TOKEN_ENV} has an unexpected format`,
      `${CLOUDFLARE_ACCOUNT_ENV} has an unexpected format`,
    ]);
    expect(errors.some(leaks)).toBe(false);
  });
});

describe('redact and randomLabel', () => {
  it('replaces every occurrence of token and account ID', () => {
    expect(redact(`a ${CREDS.accountId} b ${CREDS.token} c ${CREDS.accountId}`, CREDS)).toBe(
      'a *** b *** c ***',
    );
  });

  it('makes a fresh lower-case label of 12 hex characters each time', () => {
    const a = randomLabel();
    expect(a).toMatch(/^tldcost-check-[0-9a-f]{12}$/);
    expect(randomLabel()).not.toBe(a);
  });
});

describe('secrets never reach the output of a run', () => {
  const offer = {
    schema_version: 2,
    provider: 'cloudflare',
    tld: 'com',
    currency: 'USD',
    vat_included: null,
    price: {
      unit: 'year',
      setup: 0,
      year1: 1117,
      year1_regular: 1117,
      renewal: 1117,
      transfer_in: null,
      transfer_out: null,
      icann_fee_included: null,
    },
    promo: null,
    evidence: {
      source_url: 'https://www.cloudflare.com/domains/search?q=tldcostcheck77',
      fetched_at: '2026-11-15T09:06:21Z',
      method: 'manual',
      confidence: 'medium',
    },
    provider_verified: false,
  };

  const setup = () => {
    const dir = mkdtempSync(join(tmpdir(), 'tldcost-cloudflare-'));
    mkdirSync(join(dir, 'providers'), { recursive: true });
    mkdirSync(join(dir, 'offers', 'cloudflare'), { recursive: true });
    writeFileSync(
      join(dir, 'providers', 'cloudflare.json'),
      readFileSync(new URL('../../data/providers/cloudflare.json', import.meta.url)),
    );
    writeFileSync(join(dir, 'offers', 'cloudflare', 'com.json'), JSON.stringify(offer));
    writeFileSync(
      join(dir, 'offers', 'cloudflare', 'net.json'),
      JSON.stringify({ ...offer, tld: 'net' }),
    );
    return dir;
  };

  it('in the log, the summary, the report and the written files (success and failure)', async () => {
    const dir = setup();
    const lines: string[] = [];
    // .com answers, .net gets an API error that names the account ID
    const { http } = cloudflareHttp((name, tld) =>
      tld === 'com'
        ? { body: ok(name) }
        : {
            status: 403,
            body: JSON.stringify({
              success: false,
              errors: [{ code: 9109, message: `account ${CREDS.accountId}` }],
            }),
          },
    );
    const report = await run({
      dataDir: dir,
      adapters: [adapter()],
      http,
      tlds: ['com', 'net'],
      dryRun: false,
      fx: false,
      now: () => new Date('2026-11-30T06:30:00Z'),
      log: (m) => lines.push(m),
    });
    const written = readFileSync(join(dir, 'offers', 'cloudflare', 'com.json'), 'utf8');
    const out = [lines.join('\n'), summarize(report), JSON.stringify(report), written].join('\n');
    expect(leaks(out)).toBe(false);
    expect(out).toContain('***');
    // merged, not overwritten: hand-maintained fields stay, the price fields come from the API
    const com = JSON.parse(written);
    expect(com).toMatchObject({
      currency: 'USD',
      vat_included: null,
      price: { year1: 1117, year1_regular: 1117, renewal: 1117, transfer_in: null },
      evidence: { method: 'api', source_endpoint: CLOUDFLARE_ENDPOINT },
    });
    // the failed TLD keeps its stored file
    expect(JSON.parse(readFileSync(join(dir, 'offers', 'cloudflare', 'net.json'), 'utf8'))).toEqual(
      {
        ...offer,
        tld: 'net',
      },
    );
  });

  it('when the adapter throws (a malformed variable), the message names no value', async () => {
    const dir = setup();
    const broken = createCloudflareAdapter({
      credentials: () =>
        readCredentials({
          [CLOUDFLARE_TOKEN_ENV]: CREDS.token,
          [CLOUDFLARE_ACCOUNT_ENV]: `${CREDS.accountId}x`,
        }),
      label: () => LABEL,
    });
    const lines: string[] = [];
    const report = await run({
      dataDir: dir,
      adapters: [broken],
      http: cloudflareHttp((name) => ({ body: ok(name) })).http,
      tlds: ['com'],
      dryRun: true,
      fx: false,
      log: (m) => lines.push(m),
    });
    expect(report.providers[0]).toMatchObject({ status: 'failed' });
    expect(leaks([lines.join('\n'), summarize(report), JSON.stringify(report)].join('\n'))).toBe(
      false,
    );
  });
});

describe('the registered adapter', () => {
  it('reads the credentials from the environment (here: none, so no request)', async () => {
    vi.stubEnv(CLOUDFLARE_TOKEN_ENV, '');
    vi.stubEnv(CLOUDFLARE_ACCOUNT_ENV, '');
    try {
      const { http, calls } = cloudflareHttp((name) => ({ body: ok(name) }));
      const result = await cloudflare.fetch(ctxFor(http, ['com']));
      expect(cloudflare.id).toBe('cloudflare');
      expect(calls).toEqual([]);
      expect(result.failed).toEqual([{ tld: 'com', reason: expect.stringMatching(/not set/) }]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
