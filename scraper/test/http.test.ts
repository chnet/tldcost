import { randomBytes } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  assertUserAgent,
  decodeBody,
  HttpClient,
  HttpError,
  isGzip,
  isZlib,
  logEncoding,
  MAX_DECODED_BYTES,
  MAX_LOGGED_ENCODING,
  productToken,
  retryAfterMs,
} from '../src/http.js';
import { fakeFetch, fixture, fixtureBytes, testHttp, UA } from './helpers.js';

const ROBOTS_OK = { body: 'User-agent: *\nDisallow: /private\n' };

describe('user agent', () => {
  it('accepts name/version (+https url) and extracts the product token', () => {
    expect(() => assertUserAgent(UA)).not.toThrow();
    expect(productToken(UA)).toBe('tldcost-bot');
  });
  it('rejects e-mail addresses and free-form strings', () => {
    expect(() => assertUserAgent('tldcost-bot/1 (+https://x.example/a@b)')).toThrow(/e-mail/);
    expect(() => assertUserAgent('tldcost-bot/1 (mailto:someone@example.org)')).toThrow(
      /look like/,
    );
    expect(() => assertUserAgent('Mozilla/5.0')).toThrow(/look like/);
    expect(() => new HttpClient({ userAgent: 'x' })).toThrow(TypeError);
  });
});

describe('HttpClient', () => {
  it('fetches robots.txt once per host, sends the UA and paces requests 1/s', async () => {
    const { http, calls, clock } = testHttp({
      'https://a.example/robots.txt': ROBOTS_OK,
      'https://a.example/one': { body: 'one', headers: { 'content-type': 'text/plain' } },
      'https://a.example/two': { body: 'two' },
    });
    const one = await http.get('https://a.example/one');
    const two = await http.get('https://a.example/two', 'application/json');
    expect(one).toMatchObject({
      status: 200,
      text: 'one',
      contentType: 'text/plain',
      url: 'https://a.example/one',
    });
    expect(two.contentType).toBe('');
    expect(calls.map((c) => c.url)).toEqual([
      'https://a.example/robots.txt',
      'https://a.example/one',
      'https://a.example/two',
    ]);
    expect(calls[2]?.headers).toEqual({ 'user-agent': UA, accept: 'application/json' });
    expect(clock.sleeps).toEqual([1000, 1000]);
    expect(http.requestCount).toBe(3);
  });

  it('serialises concurrent requests to one host', async () => {
    const { http, clock } = testHttp({ 'https://a.example/robots.txt': ROBOTS_OK });
    const results = await Promise.allSettled([
      http.get('https://a.example/x'),
      http.get('https://a.example/y'),
    ]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']); // both 404
    expect(clock.sleeps).toEqual([1000, 1000]);
  });

  it('honours Crawl-delay as the gap', async () => {
    const { http, clock } = testHttp({
      'https://ecb.example/robots.txt': { body: 'User-agent: *\nCrawl-delay: 5\n' },
      'https://ecb.example/feed': { body: 'ok' },
    });
    await http.get('https://ecb.example/feed');
    expect(clock.sleeps).toEqual([5000]);
  });

  it('robots.txt: 404 allows all, 5xx and network errors disallow all', async () => {
    const logs: string[] = [];
    const { http } = testHttp(
      {
        'https://open.example/robots.txt': { status: 404 },
        'https://open.example/x': { body: 'x' },
        'https://down.example/robots.txt': { status: 500 },
        'https://gone.example/robots.txt': new Error('ECONNREFUSED'),
      },
      { log: (m) => logs.push(m) },
    );
    await expect(http.get('https://open.example/x')).resolves.toMatchObject({ text: 'x' });
    await expect(http.get('https://down.example/x')).rejects.toThrow('disallowed by robots.txt');
    await expect(http.get('https://gone.example/x')).rejects.toThrow('disallowed by robots.txt');
    expect(logs[0]).toMatch(/unreachable \(ECONNREFUSED\)/);
  });

  it('refuses disallowed paths and non-https URLs without sending them', async () => {
    const { http, calls } = testHttp({ 'https://a.example/robots.txt': ROBOTS_OK });
    await expect(http.get('https://a.example/private/x?y=1')).rejects.toBeInstanceOf(HttpError);
    await expect(http.get('http://a.example/x')).rejects.toThrow('only https');
    expect(calls.map((c) => c.url)).toEqual(['https://a.example/robots.txt']);
  });

  it('throws HttpError with the status on non-2xx', async () => {
    const { http } = testHttp({
      'https://a.example/robots.txt': ROBOTS_OK,
      'https://a.example/x': { status: 410 },
    });
    const err = await http.get('https://a.example/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ status: 410, url: 'https://a.example/x', message: 'HTTP 410' });
  });

  it('follows redirects, checking robots.txt of the target host', async () => {
    const { http, calls } = testHttp({
      'https://a.example/robots.txt': ROBOTS_OK,
      'https://a.example/old': { status: 301, headers: { location: 'https://b.example/new' } },
      'https://b.example/robots.txt': { body: 'User-agent: *\nDisallow: /blocked\n' },
      'https://b.example/new': { status: 302, headers: { location: '/blocked' } },
    });
    await expect(http.get('https://a.example/old')).rejects.toThrow('disallowed by robots.txt');
    expect(calls.map((c) => c.url)).toEqual([
      'https://a.example/robots.txt',
      'https://a.example/old',
      'https://b.example/robots.txt',
      'https://b.example/new',
    ]);
  });

  it('gives up after maxRedirects; a 3xx without Location is an error', async () => {
    const { http } = testHttp(
      {
        'https://a.example/robots.txt': ROBOTS_OK,
        'https://a.example/loop': { status: 302, headers: { location: '/loop' } },
        'https://a.example/nolocation': { status: 300 },
      },
      { maxRedirects: 1 },
    );
    await expect(http.get('https://a.example/loop')).rejects.toThrow('too many redirects');
    await expect(http.get('https://a.example/nolocation')).rejects.toThrow('HTTP 300');
  });

  it('retries 429/503 after Retry-After (seconds or date), then succeeds', async () => {
    const logs: string[] = [];
    const { http, clock } = testHttp(
      {
        'https://a.example/robots.txt': ROBOTS_OK,
        'https://a.example/x': [
          { status: 429, headers: { 'retry-after': '7' } },
          {
            status: 503,
            headers: { 'retry-after': new Date(1_000_000 + 3000 + 7000 + 60_000).toUTCString() },
          },
          { body: 'ok' },
        ],
      },
      { log: (m) => logs.push(m) },
    );
    await expect(http.get('https://a.example/x')).resolves.toMatchObject({ text: 'ok' });
    expect(clock.sleeps[0]).toBe(1000);
    expect(clock.sleeps[1]).toBe(7000);
    expect(clock.sleeps[2]).toBeGreaterThan(50_000);
    expect(logs).toHaveLength(2);
  });

  it('uses a growing default backoff without Retry-After and stops after maxRetries', async () => {
    const { http, clock } = testHttp({
      'https://a.example/robots.txt': ROBOTS_OK,
      'https://a.example/x': { status: 503, headers: { 'retry-after': 'soon' } },
    });
    await expect(http.get('https://a.example/x')).rejects.toMatchObject({ status: 503 });
    expect(clock.sleeps).toEqual([1000, 5000, 10000]);
  });

  it('gives up when Retry-After is longer than maxRetryAfterMs', async () => {
    const { http } = testHttp({
      'https://a.example/robots.txt': ROBOTS_OK,
      'https://a.example/x': { status: 429, headers: { 'retry-after': '3600' } },
    });
    await expect(http.get('https://a.example/x')).rejects.toThrow(/too long/);
  });

  it('works with the defaults (real clock, global fetch stand-in)', async () => {
    const { fetch } = fakeFetch({
      'https://a.example/robots.txt': { status: 404 },
      'https://a.example/x': { body: 'x' },
    });
    const http = new HttpClient({ userAgent: UA, fetch, minIntervalMs: 0 });
    await expect(http.get('https://a.example/x')).resolves.toMatchObject({ text: 'x' });
    const original = globalThis.fetch;
    globalThis.fetch = fetch;
    try {
      const viaGlobal = new HttpClient({ userAgent: UA, minIntervalMs: 1 });
      await viaGlobal.get('https://a.example/x');
      await expect(viaGlobal.get('https://a.example/x')).resolves.toMatchObject({ text: 'x' });
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('retryAfterMs', () => {
  it('parses delta-seconds and HTTP dates', () => {
    expect(retryAfterMs(null, 0)).toBeUndefined();
    expect(retryAfterMs('12', 0)).toBe(12_000);
    expect(retryAfterMs('Thu, 01 Jan 1970 00:00:10 GMT', 4000)).toBe(6000);
    expect(retryAfterMs('Thu, 01 Jan 1970 00:00:01 GMT', 4000)).toBe(0);
    expect(retryAfterMs('later', 0)).toBeUndefined();
  });
});

// The fetch stand-in never decodes, like a server that sends gzip without Content-Encoding (update-data
// run of 2026-11-30: "JSON source failed (Unexpected token …)" on a body starting with 1F 8B).
describe('HttpClient: compressed bodies', () => {
  const JSON_GZ = fixtureBytes('inwx/all-prices.json.gz');
  const JSON_TEXT = fixture('inwx/all-prices.json');
  const plain = new TextEncoder().encode(JSON_TEXT);
  const robots = { 'https://z.example/robots.txt': ROBOTS_OK };
  // A short outcome, never the response itself: a failed check must not print a 20 MB body.
  const outcome = (p: Promise<{ bytes: Uint8Array }>) =>
    p.then(
      (r) => `resolved with ${r.bytes.length} bytes`,
      (e: unknown) =>
        e instanceof HttpError ? `HttpError ${e.url}: ${e.message}` : `other error: ${String(e)}`,
    );
  const withLog = (routes: Parameters<typeof testHttp>[0]) => {
    const lines: string[] = [];
    return { ...testHttp({ ...robots, ...routes }, { log: (m) => lines.push(m) }), lines };
  };

  it('the recorded gzip fixture starts with 1F 8B', () => {
    expect([JSON_GZ[0], JSON_GZ[1]]).toEqual([0x1f, 0x8b]);
    expect(isGzip(JSON_GZ)).toBe(true);
  });

  it('decodes gzip named by Content-Encoding', async () => {
    const { http, lines } = withLog({
      'https://z.example/a': { bytes: JSON_GZ, headers: { 'content-encoding': 'gzip' } },
    });
    const res = await http.get('https://z.example/a', 'application/json');
    expect(res.text).toBe(JSON_TEXT);
    expect(res.bytes).toEqual(plain);
    expect(lines).toContain('https://z.example/a: decode path magic-gzip (Content-Encoding: gzip)');
  });

  it('decodes gzip without Content-Encoding by its magic bytes', async () => {
    const { http, lines } = withLog({ 'https://z.example/a': { bytes: JSON_GZ } });
    const res = await http.get('https://z.example/a', 'application/json');
    expect(res.text).toBe(JSON_TEXT);
    expect(res.bytes).toEqual(plain);
    expect(lines).toContain('https://z.example/a: decode path magic-gzip (Content-Encoding: none)');
  });

  it('hashes the decoded bytes: same evidence for a plain and a compressed answer', async () => {
    const { http } = withLog({
      'https://z.example/plain': { body: JSON_TEXT },
      'https://z.example/gz': { bytes: JSON_GZ, headers: { 'content-encoding': 'x-gzip, gzip' } },
    });
    const a = await http.get('https://z.example/plain');
    const b = await http.get('https://z.example/gz');
    expect(b.bytes).toEqual(a.bytes);
  });

  it('regression: a body fetch already decoded (header kept) is parsed once, never decoded twice', async () => {
    // Node's fetch decodes gzip/deflate/br and keeps the header: decoding by the header would decode
    // twice and, fail closed, break every normal compressed answer. Covers deflate without a zlib header.
    for (const ce of ['gzip', 'deflate', 'br', 'x-gzip']) {
      const { http, lines } = withLog({
        'https://z.example/a': { body: JSON_TEXT, headers: { 'content-encoding': ce } },
        'https://z.example/x': { body: 'xyz', headers: { 'content-encoding': ce } },
      });
      const res = await http.get('https://z.example/a', 'application/json');
      expect(res.bytes).toEqual(plain);
      expect(JSON.parse(res.text)).toEqual(JSON.parse(JSON_TEXT));
      expect((await http.get('https://z.example/x')).text).toBe('xyz');
      expect(lines).toEqual([
        `https://z.example/a: decode path fetch (Content-Encoding: ${ce})`,
        `https://z.example/x: decode path fetch (Content-Encoding: ${ce})`,
      ]);
    }
  });

  it('cuts a long Content-Encoding value in the log line to 64 characters plus "…"', async () => {
    const at64 = 'gzip, ' + 'x'.repeat(58);
    const long = 'gzip, ' + 'y'.repeat(300);
    expect(at64).toHaveLength(MAX_LOGGED_ENCODING);
    expect(logEncoding(null)).toBe('none');
    expect(logEncoding(at64)).toBe(at64);
    expect(logEncoding(at64 + 'z')).toBe(`${at64}…`);
    const { http, lines } = withLog({
      'https://z.example/a': { body: JSON_TEXT, headers: { 'content-encoding': at64 } },
      'https://z.example/b': { body: JSON_TEXT, headers: { 'content-encoding': long } },
    });
    await http.get('https://z.example/a');
    await http.get('https://z.example/b');
    expect(lines).toEqual([
      `https://z.example/a: decode path fetch (Content-Encoding: ${at64})`,
      `https://z.example/b: decode path fetch (Content-Encoding: gzip, ${'y'.repeat(58)}…)`,
    ]);
    expect(lines[1]).not.toContain('y'.repeat(59));
  });

  it('decodes with the full Content-Encoding value, also when "deflate" comes after the 64 logged characters', async () => {
    // "deflate" starts at character 72: only the full header names it, the logged cut does not
    const ce = `identity, ${'x'.repeat(60)}, deflate`;
    expect(ce.indexOf('deflate')).toBeGreaterThan(MAX_LOGGED_ENCODING);
    expect(logEncoding(ce)).not.toContain('deflate');
    const zlib = new Uint8Array(deflateSync(plain));
    const { http, lines } = withLog({
      'https://z.example/long': { bytes: zlib, headers: { 'content-encoding': ce } },
    });
    expect((await http.get('https://z.example/long')).text).toBe(JSON_TEXT);
    expect(lines).toEqual([
      `https://z.example/long: decode path deflate (Content-Encoding: ${ce.slice(0, MAX_LOGGED_ENCODING)}…)`,
    ]);
    // robots.txt path: the same header on a zlib robots.txt; its Disallow line must be read
    const { http: http2 } = testHttp({
      'https://r.example/robots.txt': {
        bytes: new Uint8Array(deflateSync('User-agent: *\nDisallow: /private\n')),
        headers: { 'content-encoding': ce },
      },
      'https://r.example/ok': { body: 'ok' },
    });
    expect((await http2.get('https://r.example/ok')).text).toBe('ok');
    await expect(http2.get('https://r.example/private')).rejects.toThrow(
      'disallowed by robots.txt',
    );
  });

  it('logs no decode path for a plain body without Content-Encoding, and never body content', async () => {
    const { http, lines } = withLog({
      'https://z.example/p': { body: JSON_TEXT },
      'https://z.example/g': { bytes: JSON_GZ },
    });
    await http.get('https://z.example/p');
    await http.get('https://z.example/g');
    expect(lines).toEqual(['https://z.example/g: decode path magic-gzip (Content-Encoding: none)']);
    expect(lines.join('\n')).not.toMatch(/tlds|createPrice/);
  });

  it('decodes zlib deflate only when Content-Encoding names deflate', async () => {
    const zlib = new Uint8Array(deflateSync(plain));
    expect(isZlib(zlib)).toBe(true);
    const { http, lines } = withLog({
      'https://z.example/d': { bytes: zlib, headers: { 'content-encoding': 'deflate' } },
      'https://z.example/n': { bytes: zlib },
    });
    expect((await http.get('https://z.example/d')).text).toBe(JSON_TEXT);
    expect(lines).toEqual(['https://z.example/d: decode path deflate (Content-Encoding: deflate)']);
    // Without the header a leading "x" is ordinary text, so nothing is guessed.
    expect((await http.get('https://z.example/n')).bytes).toEqual(zlib);
  });

  it('does not decode brotli itself (no magic bytes; fetch decodes it), so JSON stays unreadable', async () => {
    const br = new Uint8Array(brotliCompressSync(plain));
    const { http } = withLog({
      'https://z.example/b': { bytes: br, headers: { 'content-encoding': 'br' } },
    });
    const res = await http.get('https://z.example/b');
    expect(res.bytes).toEqual(br);
    expect(() => JSON.parse(res.text)).toThrow();
  });

  it('decodes a body compressed twice, refuses a third layer', async () => {
    const twice = new Uint8Array(gzipSync(JSON_GZ));
    const thrice = new Uint8Array(gzipSync(twice));
    const { http, lines } = withLog({
      'https://z.example/2': { bytes: twice },
      'https://z.example/3': { bytes: thrice },
    });
    expect((await http.get('https://z.example/2')).text).toBe(JSON_TEXT);
    expect(lines).toEqual([
      'https://z.example/2: decode path magic-gzip+magic-gzip (Content-Encoding: none)',
    ]);
    await expect(http.get('https://z.example/3')).rejects.toThrow(
      'body still gzip after 2 layers, refused',
    );
  });

  it('caps the decoded size at about 20 MB: one byte over the cap is refused, the cap itself passes', async () => {
    expect(MAX_DECODED_BYTES).toBe(20 * 1024 * 1024);
    const bomb = new Uint8Array(gzipSync(new Uint8Array(MAX_DECODED_BYTES + 1)));
    const atCap = new Uint8Array(gzipSync(new Uint8Array(MAX_DECODED_BYTES)));
    expect(bomb.length).toBeLessThan(64 * 1024); // a small download that inflates past the cap
    const { http } = withLog({
      'https://z.example/bomb': { bytes: bomb },
      'https://z.example/cap': { bytes: atCap, headers: { 'content-encoding': 'gzip' } },
    });
    expect(await outcome(http.get('https://z.example/bomb'))).toMatch(
      /^HttpError https:\/\/z\.example\/bomb: body looks gzip-compressed but does not decode \(.*Cannot create a Buffer larger than 20971520 bytes\)$/,
    );
    expect((await http.get('https://z.example/cap')).bytes.length).toBe(MAX_DECODED_BYTES);
    const zbomb = new Uint8Array(deflateSync(new Uint8Array(MAX_DECODED_BYTES + 1)));
    expect(() => decodeBody(zbomb, 'deflate', 'u')).toThrow(/^body looks deflate-compressed/);
  });

  it('fails closed on a broken or truncated gzip body and on a decompression bomb', async () => {
    const bomb = new Uint8Array(gzipSync(new Uint8Array(MAX_DECODED_BYTES + 1)));
    const zlibBroken = new Uint8Array([0x78, 0x9c, 0xff, 0xff, 0xff]);
    const { http } = withLog({
      'https://z.example/garbage': {
        bytes: new Uint8Array([0x1f, 0x8b, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
      },
      'https://z.example/cut': { bytes: JSON_GZ.slice(0, JSON_GZ.length - 9) },
      'https://z.example/bomb': { bytes: bomb },
      'https://z.example/zlib': { bytes: zlibBroken, headers: { 'content-encoding': 'deflate' } },
    });
    for (const [path, kind] of [
      ['garbage', 'gzip'],
      ['cut', 'gzip'],
      ['bomb', 'gzip'],
      ['zlib', 'deflate'],
    ]) {
      expect(await outcome(http.get(`https://z.example/${path}`))).toMatch(
        new RegExp(
          `^HttpError https://z\\.example/${path}: body looks ${kind}-compressed but does not decode \\(`,
        ),
      );
    }
  });

  it('robots.txt: a gzip robots.txt is read, a broken one disallows all', async () => {
    const { http } = testHttp({
      'https://g.example/robots.txt': {
        bytes: new Uint8Array(gzipSync('User-agent: *\nDisallow: /private\n')),
      },
      'https://g.example/ok': { body: 'ok' },
      'https://b.example/robots.txt': { bytes: new Uint8Array([0x1f, 0x8b, 0, 0, 0]) },
      'https://b.example/ok': { body: 'ok' },
    });
    expect((await http.get('https://g.example/ok')).text).toBe('ok');
    await expect(http.get('https://g.example/private')).rejects.toThrow('disallowed by robots.txt');
    await expect(http.get('https://b.example/ok')).rejects.toThrow('disallowed by robots.txt');
  });

  it('decodeBody: plain bytes pass unchanged, Content-Encoding is case-insensitive', () => {
    expect(decodeBody(plain, null, 'u')).toEqual({ bytes: plain, layers: [] });
    expect(decodeBody(new Uint8Array(), 'gzip', 'u').layers).toEqual([]);
    const zlib = new Uint8Array(deflateSync(plain));
    expect(decodeBody(zlib, 'DEFLATE', 'u')).toEqual({ bytes: plain, layers: ['deflate'] });
    // deflate named, but no zlib header (fetch already inflated it): passes through unchanged
    expect(decodeBody(plain, 'deflate', 'u')).toEqual({ bytes: plain, layers: [] });
    expect(isZlib(new TextEncoder().encode('x^'))).toBe(true); // header check only
    expect(isZlib(new TextEncoder().encode('xy'))).toBe(false);
    expect(isZlib(new Uint8Array([0x78]))).toBe(false);
    expect(isZlib(new Uint8Array())).toBe(false);
    expect(isGzip(new Uint8Array([0x1f]))).toBe(false);
    expect(isGzip(new Uint8Array([0x1f, 0x00, 0x8b]))).toBe(false);
    expect(isGzip(new Uint8Array([0x00, 0x8b]))).toBe(false);
  });

  it('decodeBody: deflate once only, window at most 32 KiB, Content-Encoding is a comma list', () => {
    // deflate inside deflate: one layer comes off; the inner zlib stream stays as it is
    const once = new Uint8Array(deflateSync(plain));
    const twice = new Uint8Array(deflateSync(once));
    expect(decodeBody(twice, 'deflate', 'u')).toEqual({ bytes: once, layers: ['deflate'] });
    // CMF 0x88: method 8 but window 2^16 (not allowed), FLG 0x1c makes the check divisible by 31
    expect(((0x88 << 8) | 0x1c) % 31).toBe(0);
    expect(isZlib(new Uint8Array([0x88, 0x1c]))).toBe(false);
    // "gzip, deflate": deflate is named in the list
    expect(decodeBody(once, 'gzip, deflate', 'u')).toEqual({ bytes: plain, layers: ['deflate'] });
    expect(decodeBody(once, 'gzip;deflate', 'u').layers).toEqual([]);
  });
});

describe('HttpClient: body size cap while reading (also what fetch itself inflated)', () => {
  const CAP = MAX_DECODED_BYTES;
  const robots404 = { 'https://c.example/robots.txt': { status: 404 } };

  it('refuses a body over the cap, cancels the reader and aborts the request', async () => {
    let cancelled = false;
    let pulled = 0;
    let signal: AbortSignal | undefined;
    const chunk = new Uint8Array(1024 * 1024);
    const fetch = (async (input: URL | string, init?: RequestInit) => {
      if (String(input).endsWith('/robots.txt')) return new Response(null, { status: 404 });
      signal = init?.signal ?? undefined;
      // a body of twice the cap, as fetch hands over an inflated gzip answer
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          if (pulled >= 2 * CAP) return c.close();
          pulled += chunk.length;
          c.enqueue(chunk);
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(body, { headers: { 'content-encoding': 'gzip' } });
    }) as typeof globalThis.fetch;
    const { http } = testHttp({}, { fetch });
    const err = await http.get('https://c.example/big').then(
      () => 'resolved',
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).message).toBe('body larger than 20971520 bytes, refused');
    expect(cancelled).toBe(true);
    expect(signal?.aborted).toBe(true);
    expect(pulled).toBeLessThan(2 * CAP);
  });

  it('a body of exactly the cap passes, one byte more is refused', async () => {
    const { http } = testHttp({
      ...robots404,
      'https://c.example/cap': { bytes: new Uint8Array(CAP) },
      'https://c.example/over': { bytes: new Uint8Array(CAP + 1) },
    });
    expect((await http.get('https://c.example/cap')).bytes.length).toBe(CAP);
    const outcome = await http.get('https://c.example/over').then(
      (r) => `resolved with ${r.bytes.length} bytes`,
      (e: Error) => e.message,
    );
    expect(outcome).toBe('body larger than 20971520 bytes, refused');
  });

  it('a robots.txt over the cap disallows all', async () => {
    const { http } = testHttp({
      'https://r.example/robots.txt': { bytes: new Uint8Array(CAP + 1).fill(0x61) },
      'https://r.example/ok': { body: 'ok' },
    });
    await expect(http.get('https://r.example/ok')).rejects.toThrow('disallowed by robots.txt');
  });

  /**
   * Loopback server (127.0.0.1 only, no external host) that sends `payload` with Content-Encoding
   * gzip in 64 KiB writes, honouring backpressure. It records the bytes handed to the socket and
   * whether the client closed the connection before everything was written.
   */
  async function gzipServer(payload: Uint8Array, status = 200) {
    const stats = { written: 0, total: payload.length, finished: false, closed: false };
    let onClose: () => void = () => {};
    const closed = new Promise<void>((resolve) => (onClose = resolve));
    const server = createServer((req, res: ServerResponse) => {
      if (req.url === '/robots.txt') {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(status, { 'content-type': 'application/json', 'content-encoding': 'gzip' });
      res.on('close', () => {
        stats.closed = true;
        onClose();
      });
      let at = 0;
      const pump = () => {
        while (at < payload.length) {
          const part = payload.subarray(at, at + 64 * 1024);
          at += part.length;
          stats.written += part.length;
          if (!res.write(part)) {
            res.once('drain', pump);
            return;
          }
        }
        stats.finished = true;
        res.end();
      };
      pump();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    // the real fetch (undici); only the host is redirected to the loopback server
    const fetch = ((input: URL | string, init?: RequestInit) =>
      globalThis.fetch(
        String(input).replace('https://bomb.example', `http://127.0.0.1:${port}`),
        init,
      )) as typeof globalThis.fetch;
    const lines: string[] = [];
    const { http } = testHttp({}, { fetch, log: (m) => lines.push(m) });
    return { http, stats, closed, lines, close: () => server.close() };
  }

  it('loopback, real fetch: a gzip bomb with Content-Encoding gzip is refused at the cap', async () => {
    // 64 MiB of zeros, about 64 KiB on the wire; undici inflates it before decodeBody sees it
    const srv = await gzipServer(new Uint8Array(gzipSync(new Uint8Array(64 * 1024 * 1024))));
    try {
      const outcome = await srv.http.get('https://bomb.example/all-prices').then(
        (r) => `resolved with ${r.bytes.length} bytes`,
        (e: unknown) => (e instanceof HttpError ? e.message : `other: ${String(e)}`),
      );
      expect(outcome).toBe('body larger than 20971520 bytes, refused');
      await srv.closed;
      expect(srv.stats.closed).toBe(true);
      expect(srv.lines).toEqual([]);
    } finally {
      srv.close();
    }
  }, 20_000);

  it('loopback, real fetch: the server sees the connection closed before it sent everything', async () => {
    // incompressible data in a gzip stream (level 0): 64 MiB on the wire, 64 MiB inflated, so the
    // reader hits the cap after about 20 MiB and the abort must stop the socket
    const srv = await gzipServer(
      new Uint8Array(gzipSync(randomBytes(64 * 1024 * 1024), { level: 0 })),
    );
    try {
      const outcome = await srv.http.get('https://bomb.example/all-prices').then(
        (r) => `resolved with ${r.bytes.length} bytes`,
        (e: unknown) => (e instanceof HttpError ? e.message : `other: ${String(e)}`),
      );
      expect(outcome).toBe('body larger than 20971520 bytes, refused');
      await srv.closed;
      expect(srv.stats.closed).toBe(true);
      expect(srv.stats.finished).toBe(false);
      expect(srv.stats.written).toBeLessThan(srv.stats.total / 2);
    } finally {
      srv.close();
    }
  }, 20_000);

  it('a 429 or 503 body over the cap: the drain before a retry is capped, no retry follows', async () => {
    for (const status of [429, 503]) {
      const streams: { cancelled: boolean; pulled: number }[] = [];
      let signal: AbortSignal | undefined;
      const chunk = new Uint8Array(1024 * 1024);
      const fetch = (async (input: URL | string, init?: RequestInit) => {
        if (String(input).endsWith('/robots.txt')) return new Response(null, { status: 404 });
        signal = init?.signal ?? undefined;
        const stream = { cancelled: false, pulled: 0 };
        streams.push(stream);
        const body = new ReadableStream<Uint8Array>({
          pull(c) {
            if (stream.pulled >= 2 * CAP) return c.close();
            stream.pulled += chunk.length;
            c.enqueue(chunk);
          },
          cancel() {
            stream.cancelled = true;
          },
        });
        return new Response(body, { status, headers: { 'retry-after': '1' } });
      }) as typeof globalThis.fetch;
      const { http } = testHttp({}, { fetch });
      const outcome = await http.get('https://d.example/busy').then(
        (r) => `resolved with ${r.bytes.length} bytes`,
        (e: unknown) => (e instanceof HttpError ? e.message : `other: ${String(e)}`),
      );
      expect(outcome).toBe('body larger than 20971520 bytes, refused');
      // refused while draining the first answer: one request, its reader cancelled, aborted
      expect(streams).toHaveLength(1);
      expect(streams[0]?.cancelled).toBe(true);
      expect(streams[0]?.pulled).toBeLessThan(2 * CAP);
      expect(signal?.aborted).toBe(true);
    }
  });

  it('loopback, real fetch: a 503 with a body over the cap stops the socket while draining', async () => {
    const srv = await gzipServer(
      new Uint8Array(gzipSync(randomBytes(64 * 1024 * 1024), { level: 0 })),
      503,
    );
    try {
      const outcome = await srv.http.get('https://bomb.example/all-prices').then(
        (r) => `resolved with ${r.bytes.length} bytes`,
        (e: unknown) => (e instanceof HttpError ? e.message : `other: ${String(e)}`),
      );
      expect(outcome).toBe('body larger than 20971520 bytes, refused');
      await srv.closed;
      expect(srv.stats.closed).toBe(true);
      expect(srv.stats.finished).toBe(false);
      expect(srv.stats.written).toBeLessThan(srv.stats.total / 2);
    } finally {
      srv.close();
    }
  }, 20_000);

  it('loopback, real fetch: a normal gzip answer is decoded once by fetch (log path fetch)', async () => {
    const srv = await gzipServer(fixtureBytes('inwx/all-prices.json.gz'));
    try {
      const res = await srv.http.get('https://bomb.example/all-prices');
      expect(res.text).toBe(fixture('inwx/all-prices.json'));
      expect(srv.lines).toEqual([
        'https://bomb.example/all-prices: decode path fetch (Content-Encoding: gzip)',
      ]);
    } finally {
      srv.close();
    }
  });
});
