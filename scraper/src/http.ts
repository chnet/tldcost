// The only way adapters reach the network. Per host: robots.txt first (cached for the run), then
// requests strictly one after another with at least max(minIntervalMs, Crawl-delay) between them.
// No cookies, no credentials, a fixed User-Agent, a timeout, and a bounded backoff on 429/503.
import { gunzipSync, inflateSync } from 'node:zlib';
import { ALLOW_ALL, DISALLOW_ALL, parseRobots, type Robots } from './robots.js';

export interface HttpResponse {
  /** Final URL after redirects. */
  url: string;
  status: number;
  contentType: string;
  /**
   * Body without transfer compression (see decodeBody): evidence_hash is computed over these
   * bytes, so the hash does not depend on how the server compressed the response.
   */
  bytes: Uint8Array;
  /** Body decoded as UTF-8. */
  text: string;
}

export class HttpError extends Error {
  constructor(
    message: string,
    readonly url: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export interface HttpOptions {
  userAgent: string;
  fetch?: typeof globalThis.fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Milliseconds clock, injectable for tests. */
  now?: () => number;
  /** Minimum gap between two requests to one host (default 1000 = 1 req/s). */
  minIntervalMs?: number;
  timeoutMs?: number;
  /** Retries after a 429/503 (default 2). */
  maxRetries?: number;
  /** Longest Retry-After we are willing to wait (default 120 s); longer gives up. */
  maxRetryAfterMs?: number;
  maxRedirects?: number;
  log?: (message: string) => void;
}

/** "tldcost-bot/0.1.0 (+https://…)" -> "tldcost-bot". */
export function productToken(userAgent: string): string {
  return userAgent.split(/[/\s]/, 1)[0] as string;
}

/** A User-Agent must name the bot and a project URL, never a (personal) e-mail address. */
export function assertUserAgent(userAgent: string): void {
  if (!/^[A-Za-z0-9._-]+\/\S+ \(\+https:\/\/[^\s)]+\)$/.test(userAgent)) {
    throw new TypeError(`User-Agent must look like "name/version (+https://project-url)"`);
  }
  if (userAgent.includes('@')) throw new TypeError('User-Agent must not contain an e-mail address');
}

interface HostState {
  robots?: Promise<Robots>;
  /** Tail of this host's request queue. */
  queue: Promise<unknown>;
  lastRequestAt: number;
  crawlDelayMs: number;
}

const sleepReal = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class HttpClient {
  readonly userAgent: string;
  private readonly hosts = new Map<string, HostState>();
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly minIntervalMs: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly maxRetryAfterMs: number;
  private readonly maxRedirects: number;
  private readonly log: (message: string) => void;
  /** Requests sent in this run (robots.txt included), for the run report. */
  requestCount = 0;

  constructor(opts: HttpOptions) {
    assertUserAgent(opts.userAgent);
    this.userAgent = opts.userAgent;
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
    this.sleep = opts.sleep ?? sleepReal;
    this.now = opts.now ?? Date.now;
    this.minIntervalMs = opts.minIntervalMs ?? 1000;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.maxRetries = opts.maxRetries ?? 2;
    this.maxRetryAfterMs = opts.maxRetryAfterMs ?? 120_000;
    this.maxRedirects = opts.maxRedirects ?? 3;
    this.log = opts.log ?? (() => {});
  }

  /** GET `url` (https only) after robots.txt allows it; throws HttpError unless the final status is 2xx. */
  async get(url: string, accept = '*/*'): Promise<HttpResponse> {
    let current = new URL(url);
    for (let hop = 0; ; hop++) {
      if (current.protocol !== 'https:')
        throw new HttpError('only https URLs are fetched', current.href);
      const robots = await this.robotsFor(current);
      if (!robots.isAllowed(current.pathname + current.search)) {
        throw new HttpError('disallowed by robots.txt', current.href);
      }
      const { res, abort } = await this.request(current, accept);
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        if (hop >= this.maxRedirects)
          throw new HttpError('too many redirects', current.href, res.status);
        current = new URL(location, current);
        continue;
      }
      const raw = await readCapped(res, abort, current.href);
      if (res.status < 200 || res.status > 299) {
        throw new HttpError(`HTTP ${res.status}`, current.href, res.status);
      }
      const contentEncoding = res.headers.get('content-encoding');
      const { bytes, layers } = decodeBody(raw, contentEncoding, current.href);
      // Decode path only, never body content: "fetch" = fetch decoded what the header names.
      const path = layers.length > 0 ? layers.join('+') : contentEncoding ? 'fetch' : undefined;
      if (path) {
        this.log(
          `${current.href}: decode path ${path} (Content-Encoding: ${logEncoding(contentEncoding)})`,
        );
      }
      return {
        url: current.href,
        status: res.status,
        contentType: res.headers.get('content-type') ?? '',
        bytes,
        text: new TextDecoder('utf-8').decode(bytes),
      };
    }
  }

  private host(url: URL): HostState {
    let state = this.hosts.get(url.host);
    if (!state) {
      state = { queue: Promise.resolve(), lastRequestAt: -Infinity, crawlDelayMs: 0 };
      this.hosts.set(url.host, state);
    }
    return state;
  }

  /** RFC 9309: 2xx parse, 4xx (incl. 404) = no restrictions, 5xx or unreachable = disallow all. */
  private robotsFor(url: URL): Promise<Robots> {
    const state = this.host(url);
    state.robots ??= (async () => {
      const robotsUrl = new URL('/robots.txt', url);
      let robots: Robots;
      try {
        const { res, abort } = await this.request(robotsUrl, 'text/plain');
        // Over the cap: HttpError, caught below (disallow all).
        const raw = await readCapped(res, abort, robotsUrl.href);
        if (res.status >= 200 && res.status <= 299) {
          // A compressed robots.txt that does not decode throws here: disallow all (catch below).
          const { bytes } = decodeBody(raw, res.headers.get('content-encoding'), robotsUrl.href);
          robots = parseRobots(
            new TextDecoder('utf-8').decode(bytes),
            productToken(this.userAgent),
          );
        } else if (res.status >= 400 && res.status <= 499) robots = ALLOW_ALL;
        else robots = DISALLOW_ALL;
      } catch (err) {
        this.log(
          `robots.txt ${robotsUrl.href} unreachable (${(err as Error).message}): disallow all`,
        );
        robots = DISALLOW_ALL;
      }
      state.crawlDelayMs = robots.crawlDelay * 1000;
      return robots;
    })();
    return state.robots;
  }

  /**
   * One paced request (plus 429/503 retries) through the host queue. Redirects are not followed.
   * `abort` stops the request and its body (readCapped uses it when a body is over the cap).
   */
  private request(url: URL, accept: string): Promise<{ res: Response; abort: AbortController }> {
    const state = this.host(url);
    const run = async (): Promise<{ res: Response; abort: AbortController }> => {
      for (let attempt = 0; ; attempt++) {
        const gap = Math.max(this.minIntervalMs, state.crawlDelayMs);
        const wait = state.lastRequestAt + gap - this.now();
        if (wait > 0) await this.sleep(wait);
        state.lastRequestAt = this.now();
        this.requestCount++;
        const abort = new AbortController();
        const res = await this.fetchImpl(url, {
          method: 'GET',
          headers: { 'user-agent': this.userAgent, accept },
          redirect: 'manual',
          credentials: 'omit',
          signal: AbortSignal.any([AbortSignal.timeout(this.timeoutMs), abort.signal]),
        });
        if ((res.status !== 429 && res.status !== 503) || attempt >= this.maxRetries)
          return { res, abort };
        const delay =
          retryAfterMs(res.headers.get('retry-after'), this.now()) ?? 5000 * (attempt + 1);
        await readCapped(res, abort, url.href); // drain
        if (delay > this.maxRetryAfterMs) {
          throw new HttpError(
            `HTTP ${res.status}, Retry-After ${delay} ms too long`,
            url.href,
            res.status,
          );
        }
        this.log(`HTTP ${res.status} from ${url.host}, retry in ${delay} ms`);
        await this.sleep(delay);
      }
    };
    const next = state.queue.then(run, run);
    state.queue = next.catch(() => undefined);
    return next;
  }
}

/** Retry-After as delta-seconds or HTTP date -> milliseconds from `nowMs`; undefined if absent/invalid. */
export function retryAfterMs(header: string | null, nowMs: number): number | undefined {
  if (!header) return undefined;
  if (/^\d+$/.test(header.trim())) return Number(header.trim()) * 1000;
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - nowMs);
}

/**
 * Largest body, as fetch hands it over (readCapped) and after decoding here (decodeBody); a larger
 * one is refused while it is read or inflated (protection against a decompression bomb). The
 * largest source page in the test fixtures is about 76 kB.
 */
export const MAX_DECODED_BYTES = 20 * 1024 * 1024;

/** Longest Content-Encoding value the decode path log line shows; a longer one is cut and ends in "…". */
export const MAX_LOGGED_ENCODING = 64;

export function logEncoding(contentEncoding: string | null): string {
  if (contentEncoding === null) return 'none';
  return contentEncoding.length > MAX_LOGGED_ENCODING
    ? `${contentEncoding.slice(0, MAX_LOGGED_ENCODING)}…`
    : contentEncoding;
}

/**
 * Reads a response body with at most MAX_DECODED_BYTES, chunk by chunk. This also caps what fetch
 * itself inflated for a Content-Encoding (gzip, deflate, br), which decodeBody never sees as
 * compressed, and it does not trust Content-Length. Over the cap the reader is cancelled and the
 * request aborted, so the socket stops pulling, and an HttpError is thrown: fail closed.
 */
export async function readCapped(
  res: Response,
  abort: AbortController,
  url: string,
): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_DECODED_BYTES) {
      const cancelled = reader.cancel();
      abort.abort();
      await Promise.allSettled([cancelled]); // a rejected cancel changes nothing: we refuse anyway
      throw new HttpError(`body larger than ${MAX_DECODED_BYTES} bytes, refused`, url);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** More gzip layers than this are refused. */
const MAX_LAYERS = 2;

/** gzip magic bytes 1F 8B (RFC 1952). No UTF-8 text starts with them (8B is a continuation byte). */
export const isGzip = (b: Uint8Array): boolean => b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b;

/** zlib header (RFC 1950): method 8 (deflate), window at most 32 KiB, header check divisible by 31. */
export const isZlib = (b: Uint8Array): boolean => {
  const [cmf, flg] = b;
  if (cmf === undefined || flg === undefined) return false;
  return (cmf & 0x0f) === 8 && cmf >> 4 <= 7 && ((cmf << 8) | flg) % 31 === 0;
};

/**
 * Removes gzip or deflate that is still on a response body.
 *
 * Node's fetch asks for "gzip, deflate" by itself, decodes what Content-Encoding names and keeps
 * the header. So the header alone cannot tell whether the body is still compressed: decoding by the
 * header would decode twice. What is left can be a gzip body sent without Content-Encoding, a body
 * compressed twice, or a fetch stand-in that does not decode. Rules:
 * - gzip is recognised by its magic bytes, with or without the header (at most MAX_LAYERS layers);
 * - zlib-wrapped deflate only when Content-Encoding names deflate and the bytes carry a zlib header.
 * A body that looks compressed but does not decode, or decodes to more than MAX_DECODED_BYTES,
 * throws an HttpError: fail closed, garbage is never passed on as text.
 */
export function decodeBody(
  raw: Uint8Array,
  contentEncoding: string | null,
  url: string,
): { bytes: Uint8Array; layers: ('magic-gzip' | 'deflate')[] } {
  const named = (contentEncoding ?? '')
    .toLowerCase()
    .split(',')
    .map((c) => c.trim());
  const layers: ('magic-gzip' | 'deflate')[] = [];
  let bytes = raw;
  for (;;) {
    let kind: 'gzip' | 'deflate';
    if (isGzip(bytes)) kind = 'gzip';
    else if (named.includes('deflate') && !layers.includes('deflate') && isZlib(bytes))
      kind = 'deflate';
    else return { bytes, layers };
    if (kind === 'gzip' && layers.filter((l) => l === 'magic-gzip').length >= MAX_LAYERS) {
      throw new HttpError(`body still gzip after ${MAX_LAYERS} layers, refused`, url);
    }
    try {
      const opts = { maxOutputLength: MAX_DECODED_BYTES };
      bytes = new Uint8Array(kind === 'gzip' ? gunzipSync(bytes, opts) : inflateSync(bytes, opts));
    } catch (err) {
      throw new HttpError(
        `body looks ${kind}-compressed but does not decode (${(err as Error).message})`,
        url,
      );
    }
    layers.push(kind === 'gzip' ? 'magic-gzip' : 'deflate');
  }
}
