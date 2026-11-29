import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  CLOUDFLARE_CHECKS_ENV,
  CLOUDFLARE_ENDPOINT,
  CLOUDFLARE_SOURCE_URL,
  cloudflare,
  createCloudflareAdapter,
  parseChecks,
  readChecksFromEnv,
  STORED_TLDS,
  type Check,
} from '../src/adapters/cloudflare.js';
import { evidenceHash } from '../src/evidence.js';
import { run } from '../src/run.js';
import { MVP_TLDS } from '../src/tlds.js';
import { ctxFor, fixture, testHttp } from './helpers.js';

const LABEL = 'tldcost-check-000000000000';
/** The owner's test response of 2026-11-28, byte for byte except the checked name. */
const OWNER = fixture('cloudflare/domain-check.json');
const okBody = (tld: string) => OWNER.replace(`${LABEL}.com`, `${LABEL}.${tld}`);

/**
 * The response as scripts/cloudflare-fetch.sh hands it over: one JSON object, else null. The script's
 * reduction to the read fields is tested in scripts/cloudflare-fetch.test.mjs; the adapter must not
 * depend on it, so the test bodies here go in unreduced.
 */
const responseOf = (body: string): unknown => {
  try {
    const json: unknown = JSON.parse(body);
    return json !== null && typeof json === 'object' && !Array.isArray(json) ? json : null;
  } catch {
    return null;
  }
};

const check = (tld: string, body: string, over: Partial<Check> = {}): Check => ({
  tld,
  name: `${LABEL}.${tld}`,
  fetched_at: '2026-11-30T06:31:02Z',
  status: 200,
  body_sha256: evidenceHash(body),
  response: responseOf(body),
  ...over,
});

const file = (checks: unknown[], over: Record<string, unknown> = {}) =>
  new TextEncoder().encode(JSON.stringify({ schema_version: 2, checks, ...over }));

const fetchWith = (raw: Uint8Array | 'missing' | undefined, tlds: readonly string[] = ['com']) =>
  createCloudflareAdapter(() => raw).fetch(ctxFor(testHttp({}).http, tlds));

const domainBody = (domain: Record<string, unknown>, envelope: Record<string, unknown> = {}) =>
  JSON.stringify({
    success: true,
    errors: [],
    messages: [],
    result: { domains: [domain] },
    ...envelope,
  });

describe('cloudflare adapter', () => {
  it('maps the owner test response (11.17 USD, standard tier) to a USD offer', async () => {
    const result = await fetchWith(file([check('com', okBody('com'))]));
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
        fetched_at: '2026-11-30T06:31:02Z',
        method: 'api',
        evidence_hash: evidenceHash(okBody('com')),
        confidence: 'medium',
      },
    });
    // the API has no transfer price: transfer_in is never written (the stored value stays)
    expect(com?.price).not.toHaveProperty('transfer_in');
    expect(CLOUDFLARE_ENDPOINT).toContain('/accounts/:account_id/');
  });

  it('maps the reduced response as scripts/cloudflare-fetch.sh writes it (owner test response)', async () => {
    // the expected output of the script's reduction for the owner fixture
    // (scripts/cloudflare-fetch.test.mjs, "reduces the owner's test response")
    const reduced = {
      success: true,
      errors: [],
      result: {
        domains: [
          {
            name: `${LABEL}.com`,
            registrable: true,
            tier: 'standard',
            reason: null,
            pricing: { currency: 'USD', registration_cost: '11.17', renewal_cost: '11.17' },
          },
        ],
      },
    };
    const result = await fetchWith(file([check('com', okBody('com'), { response: reduced })]));
    expect(result.failed).toEqual([]);
    expect(result.offers[0]).toMatchObject({
      price: { year1: 1117, year1_regular: 1117, renewal: 1117 },
      evidence: { evidence_hash: evidenceHash(okBody('com')) },
    });
  });

  it('reads every stored TLD, skips .ai and TLDs without a stored offer', async () => {
    const stored = [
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
    ];
    const result = await fetchWith(file(stored.map((t) => check(t, okBody(t)))), MVP_TLDS);
    expect(result.failed).toEqual([]);
    expect(result.offers.map((o) => o.tld).sort()).toEqual(stored);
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
    const body = domainBody({
      name: `${LABEL}.com`,
      registrable: true,
      tier: 'standard',
      pricing: { currency: 'USD', registration_cost: '4.99', renewal_cost: '11.17' },
    });
    const com = (await fetchWith(file([check('com', body)]))).offers[0];
    expect(com?.price).toMatchObject({ year1: 499, renewal: 1117 });
    expect(com?.price).not.toHaveProperty('year1_regular');
    expect(com).not.toHaveProperty('promo');
    expect(com?.promoRequired).toMatch(/below renewal/);
  });

  describe('fails closed per TLD (nothing written, reason reported)', () => {
    const domain = (over: Record<string, unknown>) =>
      domainBody({
        name: `${LABEL}.com`,
        registrable: true,
        tier: 'standard',
        pricing: { currency: 'USD', registration_cost: '11.17', renewal_cost: '11.17' },
        ...over,
      });
    const usd = (registration: unknown, renewal: unknown = '11.17') =>
      domain({
        pricing: { currency: 'USD', registration_cost: registration, renewal_cost: renewal },
      });
    const cases: [string, Check, RegExp][] = [
      [
        'registrable false',
        check('com', domain({ registrable: false, reason: 'domain_premium' })),
        /registrable false \("domain_premium"\)/,
      ],
      [
        'registrable false, no reason',
        check('com', domain({ registrable: false })),
        /^registrable false$/,
      ],
      [
        'registrable missing',
        check('com', domain({ registrable: undefined })),
        /^registrable undefined$/,
      ],
      ['tier premium', check('com', domain({ tier: 'premium' })), /tier "premium"/],
      ['tier missing', check('com', domain({ tier: undefined })), /tier undefined/],
      ['no pricing', check('com', domain({ pricing: undefined })), /no pricing/],
      ['pricing null', check('com', domain({ pricing: null })), /no pricing/],
      [
        'currency EUR',
        check(
          'com',
          domain({
            pricing: { currency: 'EUR', registration_cost: '10.00', renewal_cost: '10.00' },
          }),
        ),
        /currency "EUR"/,
      ],
      ['three decimals', check('com', usd('11.175')), /more than two decimals/],
      ['amount as a number', check('com', usd(11.17)), /registration_cost is not a string/],
      ['negative amount', check('com', usd('11.17', '-1.00')), /not a non-negative decimal/],
      ['another name only', check('com', domainBody({ name: 'other.com' })), /0 entries/],
      [
        'success false',
        check(
          'com',
          JSON.stringify({
            success: false,
            errors: [{ code: 10000, message: 'Authentication error' }],
          }),
        ),
        /success false \(10000: "Authentication error"\)/,
      ],
      [
        'success false without details',
        check('com', JSON.stringify({ success: false })),
        /success false \(no error details\)/,
      ],
      [
        'success false with an empty error entry',
        check('com', JSON.stringify({ success: false, errors: [null] })),
        /success false \(undefined: undefined\)/,
      ],
      [
        'no result.domains',
        check('com', JSON.stringify({ success: true, result: {} })),
        /no result\.domains/,
      ],
      ['not JSON', check('com', '<html>challenge</html>'), /JSON/],
      [
        'HTTP 403 with API errors',
        check(
          'com',
          JSON.stringify({ success: false, errors: [{ code: 9109, message: 'Unauthorized' }] }),
          { status: 403 },
        ),
        /^HTTP 403 \(9109: "Unauthorized"\)$/,
      ],
      ['HTTP 500 without JSON', check('com', 'oops', { status: 500 }), /^HTTP 500$/],
      ['redirect not followed', check('com', '', { status: 302 }), /^HTTP 302$/],
      ['request failed', check('com', '', { status: 0 }), /request failed \(no response\)/],
    ];
    for (const [label, c, reason] of cases) {
      it(label, async () => {
        const result = await fetchWith(file([c]));
        expect(result.offers).toEqual([]);
        expect(result.failed).toEqual([{ tld: 'com', reason: expect.stringMatching(reason) }]);
      });
    }

    // the fetch script's marker for a value of an unexpected type (scripts/cloudflare-fetch.sh)
    const M = (type: string) => ({ unexpected_type: type });
    const reduced = (over: Record<string, unknown>, domain: Record<string, unknown> = {}) => ({
      success: true,
      errors: [],
      result: {
        domains: [
          {
            name: `${LABEL}.com`,
            registrable: true,
            tier: 'standard',
            reason: null,
            pricing: { currency: 'USD', registration_cost: '11.17', renewal_cost: '11.17' },
            ...domain,
          },
        ],
      },
      ...over,
    });
    const marked: [string, unknown, RegExp, number?][] = [
      [
        'success as a marker',
        reduced({ success: M('object') }),
        /^success \{"unexpected_type":"object"\}/,
      ],
      ['result as a marker', reduced({ result: M('array') }), /no result\.domains/],
      ['domains as a marker', reduced({ result: { domains: M('object') } }), /no result\.domains/],
      [
        'registrable as a marker',
        reduced({}, { registrable: M('object') }),
        /^registrable \{"unexpected_type"/,
      ],
      [
        'tier as a marker',
        reduced({}, { tier: M('array') }),
        /^tier \{"unexpected_type":"array"\}/,
      ],
      ['pricing as a marker', reduced({}, { pricing: M('array') }), /currency undefined/],
      [
        'currency as a marker',
        reduced(
          {},
          { pricing: { currency: M('object'), registration_cost: '1.00', renewal_cost: '1.00' } },
        ),
        /currency \{"unexpected_type":"object"\}/,
      ],
      [
        'registration_cost as a marker',
        reduced(
          {},
          { pricing: { currency: 'USD', registration_cost: M('array'), renewal_cost: '1.00' } },
        ),
        /registration_cost is not a string/,
      ],
      [
        'renewal_cost as a marker',
        reduced(
          {},
          { pricing: { currency: 'USD', registration_cost: '1.00', renewal_cost: M('object') } },
        ),
        /renewal_cost is not a string/,
      ],
      [
        'errors as a marker on success false',
        reduced({ success: false, errors: M('string') }),
        /^success false \(no error details\)$/,
      ],
      [
        'error fields as markers on HTTP 403',
        {
          success: false,
          errors: [{ code: M('object'), message: M('array') }, M('array')],
          result: null,
        },
        /^HTTP 403 \(\{"unexpected_type":"object"\}: \{"unexpected_type":"array"\}; undefined: undefined\)$/,
        403,
      ],
    ];
    for (const [label, response, reason, status] of marked) {
      it(label, async () => {
        const c = check('com', '', { response, status: status ?? 200 });
        const result = await fetchWith(file([c]));
        expect(result.offers).toEqual([]);
        expect(result.failed).toEqual([{ tld: 'com', reason: expect.stringMatching(reason) }]);
      });
    }

    it('a stored TLD missing from the file', async () => {
      const result = await fetchWith(file([check('net', okBody('net'))]), ['com', 'net']);
      expect(result.failed).toEqual([
        { tld: 'com', reason: 'no domain-check result for this TLD' },
      ]);
      expect(result.offers.map((o) => o.tld)).toEqual(['net']);
    });
  });

  it('checks not meant to run (variable unset): empty result, stored offers unchanged', async () => {
    const result = await fetchWith(undefined, ['com', 'net', 'ai', 'de']);
    expect(result).toEqual({ offers: [], notOffered: [], skipped: [], failed: [], warnings: [] });
  });

  it('checks meant to run but the file is missing: every stored TLD failed, nothing else', async () => {
    const result = await fetchWith('missing', ['com', 'net', 'ai', 'de']);
    expect(result.offers).toEqual([]);
    expect(result.failed).toEqual([
      { tld: 'com', reason: expect.stringMatching(/no domain-check results .*failed/) },
      { tld: 'net', reason: expect.stringMatching(/no domain-check results .*failed/) },
    ]);
    expect(result.skipped.map((s) => s.tld)).toEqual(['ai', 'de']);
  });

  it('knows exactly the TLDs with a stored offer file', () => {
    const files = readdirSync(new URL('../../data/offers/cloudflare/', import.meta.url))
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.slice(0, -'.json'.length))
      .sort();
    expect([...STORED_TLDS].sort()).toEqual(files);
  });
});

describe('parseChecks', () => {
  it('reads the file written by scripts/cloudflare-fetch.sh', () => {
    const checks = parseChecks(Buffer.from(file([check('com', okBody('com'))])).toString());
    expect([...checks.keys()]).toEqual(['com']);
  });

  const bad: [string, unknown][] = [
    ['the old schema version 1 (raw responses)', { schema_version: 1, checks: [] }],
    ['no checks list', { schema_version: 2 }],
    ['a null entry', { schema_version: 2, checks: [null] }],
    [
      'a name for another TLD',
      { schema_version: 2, checks: [check('com', '', { name: `${LABEL}.net` })] },
    ],
    ['a foreign name', { schema_version: 2, checks: [check('com', '', { name: 'example.com' })] }],
    ['a bad time', { schema_version: 2, checks: [check('com', '', { fetched_at: '2026-11-30' })] }],
    ['a bad status', { schema_version: 2, checks: [check('com', '', { status: 2.5 })] }],
    ['no hash', { schema_version: 2, checks: [{ ...check('com', ''), body_sha256: undefined }] }],
    [
      'a bad hash',
      { schema_version: 2, checks: [check('com', '', { body_sha256: 'sha256:abc' })] },
    ],
    [
      'a raw body instead of the reduced response',
      {
        schema_version: 2,
        checks: [{ ...check('com', ''), response: undefined, body_base64: '' }],
      },
    ],
    ['a response list', { schema_version: 2, checks: [check('com', '', { response: [] })] }],
    ['a response string', { schema_version: 2, checks: [check('com', '', { response: 'x' })] }],
    ['no tld', { schema_version: 2, checks: [{ ...check('com', ''), tld: undefined }] }],
    ['a duplicate', { schema_version: 2, checks: [check('com', ''), check('com', '')] }],
  ];
  for (const [label, json] of bad) {
    it(`throws on ${label}`, () => {
      expect(() => parseChecks(JSON.stringify(json))).toThrow(/checks file/);
    });
  }

  it('makes the provider fail when the file is invalid', async () => {
    await expect(fetchWith(file([], { schema_version: 0 }))).rejects.toThrow(/checks file/);
  });
});

describe('readChecksFromEnv and the registered adapter', () => {
  const withEnv = async (value: string, f: () => Promise<void> | void) => {
    vi.stubEnv(CLOUDFLARE_CHECKS_ENV, value);
    try {
      await f();
    } finally {
      vi.unstubAllEnvs();
    }
  };

  it('is undefined when the variable is unset, "missing" when the file is', async () => {
    await withEnv('', () => expect(readChecksFromEnv()).toBeUndefined());
    await withEnv(join(tmpdir(), 'no-such-dir', 'checks.json'), () =>
      expect(readChecksFromEnv()).toBe('missing'),
    );
  });

  it('throws on other read errors (a directory)', async () => {
    await withEnv(tmpdir(), () => expect(() => readChecksFromEnv()).toThrow());
  });

  it('reads the file named by the variable', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tldcost-cf-'));
    const path = join(dir, 'checks.json');
    writeFileSync(path, file([check('com', okBody('com'))]));
    await withEnv(path, async () => {
      const result = await cloudflare.fetch(ctxFor(testHttp({}).http, ['com']));
      expect(cloudflare.id).toBe('cloudflare');
      expect(result.offers.map((o) => o.price.year1)).toEqual([1117]);
    });
  });
});

describe('a run with the checks file', () => {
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
      transfer_in: 1117,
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

  it('merges: API fields replace, transfer_in and other stored fields stay; failed TLDs untouched', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tldcost-cloudflare-'));
    mkdirSync(join(dir, 'providers'), { recursive: true });
    mkdirSync(join(dir, 'offers', 'cloudflare'), { recursive: true });
    writeFileSync(
      join(dir, 'providers', 'cloudflare.json'),
      readFileSync(new URL('../../data/providers/cloudflare.json', import.meta.url)),
    );
    writeFileSync(join(dir, 'offers', 'cloudflare', 'com.json'), JSON.stringify(offer));
    const net = { ...offer, tld: 'net' };
    writeFileSync(join(dir, 'offers', 'cloudflare', 'net.json'), JSON.stringify(net));
    const raw = file([
      check('com', okBody('com')),
      check(
        'net',
        JSON.stringify({ success: false, errors: [{ code: 9109, message: 'Unauthorized' }] }),
        {
          status: 403,
        },
      ),
    ]);
    const report = await run({
      dataDir: dir,
      adapters: [createCloudflareAdapter(() => raw)],
      http: testHttp({}).http,
      tlds: ['com', 'net'],
      dryRun: false,
      fx: false,
      now: () => new Date('2026-11-30T06:35:00Z'),
    });
    expect(report.providers[0]).toMatchObject({
      status: 'ok',
      offers: 1,
      failed: [{ tld: 'net', reason: 'HTTP 403 (9109: "Unauthorized")' }],
    });
    const com = JSON.parse(readFileSync(join(dir, 'offers', 'cloudflare', 'com.json'), 'utf8'));
    expect(com).toMatchObject({
      currency: 'USD',
      vat_included: null,
      price: { year1: 1117, year1_regular: 1117, renewal: 1117, transfer_in: 1117 },
      promo: null,
      evidence: {
        method: 'api',
        source_url: CLOUDFLARE_SOURCE_URL,
        source_endpoint: CLOUDFLARE_ENDPOINT,
        fetched_at: '2026-11-30T06:31:02Z',
      },
      provider_verified: false,
    });
    expect(JSON.parse(readFileSync(join(dir, 'offers', 'cloudflare', 'net.json'), 'utf8'))).toEqual(
      net,
    );
  });
});
