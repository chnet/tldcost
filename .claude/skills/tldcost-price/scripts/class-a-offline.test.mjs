// Tests of the class "automatic" path: the repository scraper in dry-run on saved pages only. They
// use a temporary data/ with their own offers and need the build ("npm run validate" first).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, mock } from 'node:test';
import { REPO_ROOT, Refusal, SKILL_DIR, readJson, repoModule } from './lib.mjs';
import {
  SKILL_USER_AGENT,
  isInputError,
  main,
  offlineFetch,
  runOffline,
} from './class-a-offline.mjs';
import { assertBuilt, makeData, scrapedOffer } from './test-fixtures.mjs';

assertBuilt();

const ROUTES_FILE = join(SKILL_DIR, 'examples', 'strato-routes.json');
const ROUTES = readJson(ROUTES_FILE);
const NOW = () => new Date('2026-11-28T09:00:00Z');

/** runOffline on a temporary data/ with the strato provider file and the given offers. */
async function withData(offers, fn) {
  const fixture = await makeData({ providers: ['strato'], offers });
  try {
    return await fn(fixture.dataDir);
  } finally {
    fixture.cleanup();
  }
}

describe('offlineFetch', () => {
  it('serves saved pages, answers a missing robots.txt with 404 and never goes online', async () => {
    const { fetch, calls } = offlineFetch({ 'https://a.example/p': { body: 'x' } });
    assert.equal(await (await fetch('https://a.example/p')).text(), 'x');
    assert.equal((await fetch('https://a.example/robots.txt')).status, 404);
    await assert.rejects(
      fetch('https://a.example/other'),
      (err) => err instanceof Refusal && /^offline: no saved page/.test(err.message),
    );
    assert.deepEqual(calls, [
      'https://a.example/p',
      'https://a.example/robots.txt',
      'https://a.example/other',
    ]);
  });
});

describe('runOffline', () => {
  it('runs the strato adapter on the saved pages only, in dry-run', async () => {
    await withData([], async (dataDir) => {
      const { report, calls, exit } = await runOffline({
        provider: 'strato',
        tlds: ['io', 'ch'],
        routes: ROUTES,
        dataDir,
        now: NOW,
      });
      assert.equal(exit, 0);
      assert.equal(report.dryRun, true);
      assert.deepEqual(report.written, []);
      assert.ok(
        calls.every((u) => u in ROUTES),
        calls.join(),
      );
      assert.equal(report.providers[0].status, 'ok');
      assert.equal(report.providers[0].offers, 2);
      assert.deepEqual(
        report.changes.map((c) => `${c.tld}:${c.kind}`),
        ['io:added', 'ch:added'],
      );
    });
  });

  it('sends its own user-run User-Agent, never tldcost-bot, in the form the client accepts', async () => {
    const { assertUserAgent, productToken } = await repoModule('scraper/dist/http.js');
    assert.equal(SKILL_USER_AGENT, 'tldcost-skill/0.1.0-user-run (+https://tldcost.io/methodik/)');
    assert.doesNotThrow(() => assertUserAgent(SKILL_USER_AGENT));
    assert.equal(productToken(SKILL_USER_AGENT), 'tldcost-skill');
    assert.ok(!SKILL_USER_AGENT.includes('tldcost-bot'));
    assert.match(SKILL_USER_AGENT, /user-run/);
  });

  it('reports a gate violation with the scraper rule when the stored price differs by more than 30 %', async () => {
    await withData([scrapedOffer(300)], async (dataDir) => {
      const { report, exit } = await runOffline({
        provider: 'strato',
        tlds: ['io'],
        routes: ROUTES,
        dataDir,
        now: NOW,
      });
      assert.equal(exit, 1);
      const gate = report.violations.filter((v) => v.kind === 'gate');
      assert.equal(gate.length, 1);
      assert.match(gate[0].reason, /renewal 300 -> \d+ \(\d+ %\)/);
    });
  });

  it('fails a page without a saved copy instead of fetching it', async () => {
    const routes = { ...ROUTES };
    delete routes['https://www.strato.de/domains/ch-domain/'];
    await withData([], async (dataDir) => {
      const { report } = await runOffline({
        provider: 'strato',
        tlds: ['ch'],
        routes,
        dataDir,
        now: NOW,
      });
      const p = report.providers[0];
      assert.ok(p.status === 'failed' || p.failed.length > 0, JSON.stringify(p));
      assert.match(
        JSON.stringify(p),
        /offline: no saved page for https:\/\/www\.strato\.de\/domains\/ch-domain\//,
      );
    });
  });

  it('refuses a provider whose adapter the build does not have (stub build under root)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tldcost-price-stub-root-'));
    try {
      const dist = join(root, 'scraper', 'dist');
      mkdirSync(join(dist, 'adapters'), { recursive: true });
      writeFileSync(join(root, 'package.json'), '{"type":"module"}');
      writeFileSync(join(dist, 'adapters', 'index.js'), 'export const ADAPTERS = [];\n');
      writeFileSync(join(dist, 'http.js'), 'export class HttpClient {}\n');
      writeFileSync(
        join(dist, 'run.js'),
        "export const run = async () => { throw new Error('not reached'); };\nexport const exitCode = () => 0;\n",
      );
      await assert.rejects(
        runOffline({
          provider: 'strato',
          tlds: ['io'],
          routes: ROUTES,
          dataDir: join(REPO_ROOT, 'data'),
          root,
        }),
        (err) => err instanceof Refusal && err.message === 'strato: no scraper adapter',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses providers of the class "manual", operator adapters included', async () => {
    // a Refusal (exit 2), not an internal error (exit 4)
    const refusal = (re) => (err) => err instanceof Refusal && re.test(err.message);
    await assert.rejects(
      runOffline({ provider: 'host-europe', tlds: ['de'], routes: {} }),
      refusal(/class manual/),
    );
    await assert.rejects(
      runOffline({ provider: 'aws-route53', tlds: ['com'], routes: {} }),
      refusal(/class manual/),
    );
  });

  it('never runs the INWX adapter (csv_only), not even against saved pages', async () => {
    // a route for the JSON endpoint and the CSV: the refusal comes before any request
    const routes = {
      'https://www.inwx.de/api/v1/domain/all-prices': { body: '{}' },
      'https://www.inwx.de/de/domain/pricelist/vat/1/file/csv': { body: '' },
    };
    await assert.rejects(runOffline({ provider: 'inwx', tlds: ['de'], routes }), (err) => {
      assert.ok(err instanceof Refusal, 'a Refusal (exit 2), not an internal error');
      assert.match(
        err.message,
        /inwx: the skill never runs this adapter; compare the official CSV with inwx-csv\.mjs/,
      );
      return true;
    });
  });
});

/** main() in-process: exit code and the stderr lines; stdout (the JSON report) is muted. */
async function runMain(args, deps) {
  const lines = [];
  const err = mock.method(console, 'error', (...a) => lines.push(a.join(' ')));
  const out = mock.method(console, 'log', () => {});
  try {
    return { code: await main(args, deps), lines };
  } finally {
    err.mock.restore();
    out.mock.restore();
  }
}

describe('class-a-offline.mjs: a run that did not end "ok" is exit 2 with one line, never 0', () => {
  const args = (tlds, routes, dataDir) => [
    '--provider',
    'strato',
    '--tlds',
    tlds,
    '--routes',
    routes,
    '--data-dir',
    dataDir,
  ];
  const withRoutes = (routes, fn) => {
    const dir = mkdtempSync(join(tmpdir(), 'tldcost-price-routes-'));
    try {
      const file = join(dir, 'routes.json');
      writeFileSync(file, JSON.stringify(routes));
      return fn(file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('a clean run stays exit 0 without a refused line', async () => {
    await withData([], async (dataDir) => {
      const r = await runMain(args('io,ch', ROUTES_FILE, dataDir));
      assert.equal(r.code, 0, r.lines.join('\n'));
      assert.deepEqual(r.lines, []);
    });
  });

  it('a TLD without a saved page (--tlds zz): the adapter failed', async () => {
    await withData([], async (dataDir) => {
      const r = await runMain(args('zz', ROUTES_FILE, dataDir));
      assert.equal(r.code, 2);
      assert.deepEqual(r.lines, [
        'refused: strato: run failed: offline: no saved page for https://www.strato.de/domains/zz-domain/ (this mode never uses the network)',
      ]);
    });
  });

  it('a route whose saved file is missing', async () => {
    const routes = {
      ...ROUTES,
      'https://www.strato.de/domains/domain-kosten/': {
        file: 'scraper/test/fixtures/strato/no-such-page.html',
      },
    };
    await withData([], (dataDir) =>
      withRoutes(routes, async (file) => {
        const r = await runMain(args('io', file, dataDir));
        assert.deepEqual(r, {
          code: 2,
          lines: [
            'refused: strato: run failed: offline: saved page scraper/test/fixtures/strato/no-such-page.html for https://www.strato.de/domains/domain-kosten/ cannot be read (ENOENT)',
          ],
        });
      }),
    );
  });

  it('a saved HTTP error status (an HttpError of the client) is exit 2', async () => {
    const routes = {
      ...ROUTES,
      'https://www.strato.de/domains/domain-kosten/': { body: 'down', status: 500 },
    };
    await withData([], (dataDir) =>
      withRoutes(routes, async (file) => {
        const r = await runMain(args('io', file, dataDir));
        assert.deepEqual(r, { code: 2, lines: ['refused: strato: run failed: HTTP 500'] });
      }),
    );
  });

  it('a data dir without the provider file: nothing was run', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'tldcost-price-empty-data-'));
    try {
      const r = await runMain(args('io', ROUTES_FILE, empty));
      assert.deepEqual(r, {
        code: 2,
        lines: ['refused: strato: no providers/strato.json in the data dir, nothing was run'],
      });
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it('a saved page the adapter refuses: the TLD failed', async () => {
    const routes = {
      ...ROUTES,
      'https://www.strato.de/domains/io-domain/': {
        body: '<html><body>no price card</body></html>',
      },
    };
    await withData([], (dataDir) =>
      withRoutes(routes, async (file) => {
        const r = await runMain(args('io,ch', file, dataDir));
        assert.equal(r.code, 2);
        assert.equal(r.lines.length, 1);
        assert.match(r.lines[0], /^refused: strato: 1 TLD\(s\) failed: \.io \(/);
        assert.ok(r.lines[0].length <= 'refused: strato: 1 TLD(s) failed: '.length + 200);
      }),
    );
  });
});

describe('class-a-offline.mjs: an adapter that broke is exit 4, a refused input exit 2', () => {
  /**
   * A build under a temporary root: the real scraper run() and HTTP client (re-exported), but one
   * stub strato adapter whose fetch runs `body`. The real run() records only the message; the skill
   * keeps the thrown error itself.
   */
  async function withStubAdapter(body, fn) {
    const root = mkdtempSync(join(tmpdir(), 'tldcost-price-stub-adapter-'));
    try {
      const dist = join(root, 'scraper', 'dist');
      mkdirSync(join(dist, 'adapters'), { recursive: true });
      writeFileSync(join(root, 'package.json'), '{"type":"module"}');
      const real = (rel) => pathToFileURL(join(REPO_ROOT, 'scraper', 'dist', rel)).href;
      writeFileSync(join(dist, 'run.js'), `export * from ${JSON.stringify(real('run.js'))};\n`);
      writeFileSync(join(dist, 'http.js'), `export * from ${JSON.stringify(real('http.js'))};\n`);
      writeFileSync(
        join(dist, 'adapters', 'index.js'),
        `import { HttpError } from '../http.js';\nexport const ADAPTERS = [{ id: 'strato', async fetch() { ${body} } }];\n`,
      );
      return await withData([], (dataDir) =>
        runMain(['--provider', 'strato', '--tlds', 'io', '--routes', ROUTES_FILE], {
          runOffline: (opts) => runOffline({ ...opts, dataDir, root }),
        }),
      ).then(fn);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it('a TypeError in the adapter is exit 4 with one line "internal error: …"', () =>
    withStubAdapter('const page = undefined; return page.text;', (r) =>
      assert.deepEqual(r, {
        code: 4,
        lines: ["internal error: Cannot read properties of undefined (reading 'text')"],
      }),
    ));

  it('a RangeError in the adapter is exit 4 as well', () =>
    withStubAdapter("throw new RangeError('index 7 out of range');", (r) =>
      assert.deepEqual(r, { code: 4, lines: ['internal error: index 7 out of range'] }),
    ));

  it('a plain Error (the adapter refuses the page) is exit 2', () =>
    withStubAdapter("throw new Error('price card changed');", (r) =>
      assert.deepEqual(r, { code: 2, lines: ['refused: strato: run failed: price card changed'] }),
    ));

  it('an HttpError of the client is exit 2', () =>
    withStubAdapter("throw new HttpError('HTTP 502', 'https://www.strato.de/', 502);", (r) =>
      assert.deepEqual(r, { code: 2, lines: ['refused: strato: run failed: HTTP 502'] }),
    ));

  it('isInputError checks a plain Error exactly, never by instanceof Error', async () => {
    const { HttpError } = await repoModule('scraper/dist/http.js');
    class OwnError extends Error {}
    assert.equal(isInputError(new Refusal('x'), HttpError), true);
    assert.equal(
      isInputError(new HttpError('HTTP 500', 'https://a.example/', 500), HttpError),
      true,
    );
    assert.equal(isInputError(new Error('x'), HttpError), true);
    for (const err of [
      new TypeError('x'),
      new RangeError('x'),
      new SyntaxError('x'),
      new ReferenceError('x'),
      new OwnError('x'),
      'a string',
      null,
      undefined,
      { message: 'x' },
    ]) {
      assert.equal(isInputError(err, HttpError), false, String(err));
    }
  });
});
