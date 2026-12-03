// Exit codes of the skill's command-line scripts for bad input. Bad usage, an unreadable input file
// and a refused provider are exit 2 ("refused"), never a crash with exit 1: exit 1 means
// validate-data findings (manual-offer.mjs) or a gate violation (class-a-offline.mjs). An internal
// error of class-a-offline.mjs is exit 4 ("internal error: …"), neither 1 nor 2. No network;
// none of these cases reaches data/.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it, mock } from 'node:test';
import { internalErrorLine, main, runOffline } from './class-a-offline.mjs';
import { REPO_ROOT, Refusal } from './lib.mjs';

const dir = mkdtempSync(join(tmpdir(), 'tldcost-cli-exit-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const badJson = join(dir, 'bad.json');
writeFileSync(badJson, '{not json');
const missing = join(dir, 'missing.json');
const script = (name) => join(REPO_ROOT, '.claude', 'skills', 'tldcost-price', 'scripts', name);
const ROUTES = join(
  REPO_ROOT,
  '.claude',
  'skills',
  'tldcost-price',
  'examples',
  'strato-routes.json',
);

function run(name, args) {
  const r = spawnSync(process.execPath, [script(name), ...args], { encoding: 'utf8' });
  return { status: r.status, stderr: r.stderr };
}

describe('manual-offer.mjs: bad input is exit 2', () => {
  it('an unknown option', () => {
    const r = run('manual-offer.mjs', [badJson, '--bogus']);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /usage: manual-offer\.mjs/);
  });
  it('a reading file that does not exist', () => {
    const r = run('manual-offer.mjs', [missing]);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /Reading refused:[\s\S]*not a readable JSON file \(ENOENT\)/);
  });
  it('a reading file that is not JSON', () => {
    const r = run('manual-offer.mjs', [badJson]);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /Reading refused:[\s\S]*not a readable JSON file \(SyntaxError\)/);
    assert.doesNotMatch(r.stderr, /not json/, 'the file content is not echoed');
  });
});

describe('inwx-csv.mjs: bad input is exit 2', () => {
  it('an unknown option', () => {
    const r = run('inwx-csv.mjs', ['--bogus']);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /usage: inwx-csv\.mjs/);
  });
});

describe('class-a-offline.mjs: bad input and refused providers are exit 2, not 1', () => {
  it('an unknown option', () => {
    const r = run('class-a-offline.mjs', ['--bogus']);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /usage: class-a-offline\.mjs/);
  });
  it('a routes file that does not exist', () => {
    const r = run('class-a-offline.mjs', [
      '--provider',
      'strato',
      '--tlds',
      'io',
      '--routes',
      missing,
    ]);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /routes refused: .*not a readable JSON file \(ENOENT\)/);
  });
  it('a provider of the class manual', () => {
    const r = run('class-a-offline.mjs', [
      '--provider',
      'host-europe',
      '--tlds',
      'de',
      '--routes',
      ROUTES,
    ]);
    assert.equal(r.status, 2, r.stderr);
    assert.match(
      r.stderr,
      /refused: host-europe: class manual; only providers with a scraper adapter run here/,
    );
  });
  it('the csv_only provider', () => {
    const r = run('class-a-offline.mjs', [
      '--provider',
      'inwx',
      '--tlds',
      'de',
      '--routes',
      ROUTES,
    ]);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /refused: inwx: the skill never runs this adapter/);
  });
});

describe('class-a-offline.mjs: refusals are exit 2, internal errors exit 4 (never 1)', () => {
  const ARGS = ['--provider', 'strato', '--tlds', 'io', '--routes', ROUTES];
  /** main() with a replaced runOffline; returns the exit code and every stderr line. */
  async function mainWith(runOfflineImpl, args = ARGS) {
    const lines = [];
    const spy = mock.method(console, 'error', (...a) => lines.push(a.join(' ')));
    try {
      return { code: await main(args, { runOffline: runOfflineImpl }), lines };
    } finally {
      spy.mock.restore();
    }
  }
  const throwing = (err) => async () => {
    throw err;
  };

  it('a Refusal of runOffline is exit 2 "refused: …"', async () => {
    const r = await mainWith(throwing(new Refusal('x: class manual')));
    assert.deepEqual(r, { code: 2, lines: ['refused: x: class manual'] });
  });

  it('any other error is exit 4 with one line "internal error: <message>", no stack trace', async () => {
    const err = new TypeError('cannot read properties of undefined');
    err.stack = 'TypeError: cannot read properties of undefined\n    at runOffline (file.mjs:1:1)';
    const r = await mainWith(throwing(err));
    assert.deepEqual(r, {
      code: 4,
      lines: ['internal error: cannot read properties of undefined'],
    });
  });

  it('only the first line, at most 200 characters, and no data contents of a JSON error', async () => {
    const two = await mainWith(throwing(new Error('first line\nsecond line with data')));
    assert.deepEqual(two.lines, ['internal error: first line']);
    const long = await mainWith(throwing(new Error('x'.repeat(500))));
    assert.equal(long.lines[0], `internal error: ${'x'.repeat(200)}`);
    const json = await mainWith(
      throwing(new SyntaxError('Unexpected token \'s\', "secret-offer-data" is not valid JSON')),
    );
    assert.deepEqual(json, {
      code: 4,
      lines: ['internal error: SyntaxError (contents not shown)'],
    });
    assert.equal(internalErrorLine('a thrown string'), 'internal error: a thrown string');
  });

  it('an error after the run (a broken report) is exit 4 as well, not a crash with exit 1', async () => {
    const r = await mainWith(async () => ({ report: null, calls: [], exit: 0 }));
    assert.equal(r.code, 4);
    assert.match(r.lines[0], /^internal error: /);
  });

  it('a missing build is an internal error (exit 4) with its hint, not a refusal', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'tldcost-no-build-'));
    try {
      const r = await mainWith((opts) => runOffline({ ...opts, root: empty }));
      assert.deepEqual(r, {
        code: 4,
        lines: [
          'internal error: scraper/dist/adapters/index.js not found: run "npm ci" and "npm run typecheck" in the repository first',
        ],
      });
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it('a --data-dir that is not a directory is refused (exit 2) before the run', () => {
    const r = run('class-a-offline.mjs', [...ARGS, '--data-dir', missing]);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /^data-dir refused: .*missing\.json: not a directory$/m);
  });

  it('the real refusals end with exit 2 in-process too (class manual)', async () => {
    const r = await mainWith(runOffline, [
      '--provider',
      'host-europe',
      '--tlds',
      'de',
      '--routes',
      ROUTES,
    ]);
    assert.equal(r.code, 2);
    assert.match(r.lines[0], /^refused: host-europe: class manual/);
  });
});
