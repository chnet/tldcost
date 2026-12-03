import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiClient,
  DEFAULT_BASE_URL,
  DEFAULT_TTL_MS,
  NotFoundError,
  USER_AGENT,
  trimTrailingSlashes,
} from '../src/api.js';
import { BASE, fakeApi, fixture } from './helpers.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ApiClient', () => {
  it('fetches API documents with the tldcost-mcp User-Agent and no personal data', async () => {
    const { api, calls } = fakeApi();
    const f = await api.tlds();
    expect(f.url).toBe(`${BASE}/tlds.json`);
    expect(f.retrieved_at).toBe('2026-11-15T08:00:00.000Z');
    expect(f.doc.api_version).toBe(1);
    expect(calls).toEqual([
      {
        url: `${BASE}/tlds.json`,
        headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
      },
    ]);
    expect(USER_AGENT).toBe('tldcost-mcp (+https://github.com/chnet/tldcost)');
    await api.tld('de');
    await api.all();
    expect(calls.map((c) => c.url)).toEqual([
      `${BASE}/tlds.json`,
      `${BASE}/offers/de.json`,
      `${BASE}/all.json`,
    ]);
  });

  it('caches documents for the TTL', async () => {
    const { api, calls, clock } = fakeApi();
    await api.tld('de');
    clock.advance(DEFAULT_TTL_MS - 1);
    await api.tld('de');
    expect(calls).toHaveLength(1);
    clock.advance(1);
    await api.tld('de');
    expect(calls).toHaveLength(2);
  });

  it('drops all cached documents when the data version changes', async () => {
    const de = fixture('offers/de.json');
    const newer = { ...fixture('tlds.json'), data_version: 'sha256:new' };
    const { api, calls } = fakeApi({ 'tlds.json': { body: newer } });
    await api.tld('de');
    await api.tld('de');
    expect(calls).toHaveLength(1);
    // tlds.json reports another data version: the cached de document is of the old data
    await api.tlds();
    await api.tld('de');
    expect(calls).toHaveLength(3);
    expect(de.data_version).not.toBe('sha256:new');
  });

  it('reports a missing document, HTTP errors, non-JSON and unknown API versions', async () => {
    const { api } = fakeApi({
      'offers/xyz.json': { status: 500, text: 'oops' },
      'offers/io.json': { text: '<html>' },
      'offers/me.json': { body: { api_version: 2 } },
      'offers/at.json': { body: null },
    });
    await expect(api.tld('zz')).rejects.toBeInstanceOf(NotFoundError);
    await expect(api.tld('xyz')).rejects.toThrow(`HTTP 500 for ${BASE}/offers/xyz.json`);
    await expect(api.tld('io')).rejects.toThrow('no JSON');
    await expect(api.tld('me')).rejects.toThrow('unsupported api_version 2');
    await expect(api.tld('at')).rejects.toThrow('unsupported api_version undefined');
  });

  it('defaults to tldcost.io and the global fetch', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(fixture('tlds.json'))));
    vi.stubGlobal('fetch', fetch);
    const api = new ApiClient();
    expect(api.baseUrl).toBe(DEFAULT_BASE_URL);
    const f = await api.tlds();
    expect(f.url).toBe('https://tldcost.io/api/v1/tlds.json');
    expect(Date.parse(f.retrieved_at)).not.toBeNaN();
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe('trimTrailingSlashes (code scanning js/polynomial-redos)', () => {
  it('removes every trailing slash and nothing else', () => {
    expect(trimTrailingSlashes('https://x.test/api///')).toBe('https://x.test/api');
    expect(trimTrailingSlashes('https://x.test/api')).toBe('https://x.test/api');
    expect(trimTrailingSlashes('https://x.test//a/')).toBe('https://x.test//a');
    expect(trimTrailingSlashes('///')).toBe('');
    expect(trimTrailingSlashes('')).toBe('');
  });

  it('is linear: worst case only slashes, and slashes before another character', () => {
    // Timing against a reference pass over the same input in the same run: it subtracts the idle
    // cost. The 50 ms limit is far above the loop (well under 1 ms) and far below a backtracking
    // /\/+$/, which needs hundreds of milliseconds for 20,000 slashes before an 'x'.
    const N = 20_000;
    const slashes = '/'.repeat(N);
    const tricky = `${slashes}x`;
    const time = (fn: () => unknown) => {
      const runs = [0, 1, 2].map(() => {
        const t = performance.now();
        fn();
        return performance.now() - t;
      });
      return runs.sort((a, b) => a - b)[1] as number; // median of 3
    };
    const reference = time(() => {
      let n = 0;
      for (let i = 0; i < slashes.length; i++) if (slashes.charCodeAt(i) === 47) n++;
      return n;
    });
    expect(trimTrailingSlashes(slashes)).toBe(''); // worst case of the loop: every character
    expect(trimTrailingSlashes(tricky)).toBe(tricky);
    expect(time(() => trimTrailingSlashes(slashes)) - reference).toBeLessThan(50);
    expect(time(() => trimTrailingSlashes(tricky)) - reference).toBeLessThan(50);
  });

  it('is what the client uses for its base URL', () => {
    expect(new ApiClient({ baseUrl: 'https://x.test/base//' }).baseUrl).toBe('https://x.test/base');
  });
});
