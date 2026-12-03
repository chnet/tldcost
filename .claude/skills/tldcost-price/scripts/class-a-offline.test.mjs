// Tests of the class "automatic" path: the repository scraper in dry-run on saved pages only. They
// use a temporary data/ with their own offers and need the build ("npm run validate" first).
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Refusal, SKILL_DIR, readJson, repoModule } from './lib.mjs';
import { SKILL_USER_AGENT, offlineFetch, runOffline } from './class-a-offline.mjs';
import { assertBuilt, makeData, scrapedOffer } from './test-fixtures.mjs';

assertBuilt();

const ROUTES = readJson(join(SKILL_DIR, 'examples', 'strato-routes.json'));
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
    await assert.rejects(fetch('https://a.example/other'), /offline: no saved page/);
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
