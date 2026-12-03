// Exit codes of the skill's command-line scripts for bad input. Bad usage, an unreadable input file
// and a refused provider are exit 2 ("refused"), never a crash with exit 1: exit 1 means
// validate-data findings (manual-offer.mjs) or a gate violation (class-a-offline.mjs). An internal
// error of any of the scripts is exit 4 ("internal error: …"), neither 1 nor 2. No network;
// none of these cases reaches data/.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it, mock } from 'node:test';
import { main, runFailureLine, runOffline } from './class-a-offline.mjs';
import { compareCsv, main as inwxCsvMain } from './inwx-csv.mjs';
import { REPO_ROOT, Refusal, internalErrorLine } from './lib.mjs';
import { main as manualOfferMain } from './manual-offer.mjs';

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

/** Runs an in-process main(); returns the exit code and every stderr line (stdout is muted). */
async function capture(fn) {
  const lines = [];
  const err = mock.method(console, 'error', (...a) => lines.push(a.join(' ')));
  const out = mock.method(console, 'log', () => {});
  try {
    return { code: await fn(), lines };
  } finally {
    err.mock.restore();
    out.mock.restore();
  }
}
const throwing = (err) => async () => {
  throw err;
};

describe('class-a-offline.mjs: refusals are exit 2, internal errors exit 4 (never 1)', () => {
  const ARGS = ['--provider', 'strato', '--tlds', 'io', '--routes', ROUTES];
  const mainWith = (runOfflineImpl, args = ARGS) =>
    capture(() => main(args, { runOffline: runOfflineImpl }));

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

  it('--data-dir "" is refused (exit 2), not an fs error (exit 4) and not the default data dir', () => {
    // run in an empty directory: "" must never resolve to the working directory and copy it
    const cwd = mkdtempSync(join(dir, 'cwd-'));
    const r = spawnSync(
      process.execPath,
      [script('class-a-offline.mjs'), ...ARGS, '--data-dir', ''],
      {
        encoding: 'utf8',
        cwd,
      },
    );
    assert.equal(r.status, 2, r.stderr);
    assert.equal(r.stderr, 'data-dir refused: "": an empty value is not a directory\n');
    assert.equal(r.stdout, '');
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

describe('manual-offer.mjs: an internal error is exit 4, never 1 (validate-data findings)', () => {
  const reading = join(dir, 'reading.json');
  writeFileSync(reading, '{}');
  const mainWith = (build, args = [reading]) =>
    capture(() => manualOfferMain(args, { buildManualOffer: build }));

  it('an error of the build step is one line "internal error: <message>"', async () => {
    const err = new Error('scraper/dist/run.js not found: run "npm ci"\n    at buildManualOffer');
    assert.deepEqual(await mainWith(throwing(err)), {
      code: 4,
      lines: ['internal error: scraper/dist/run.js not found: run "npm ci"'],
    });
  });

  it('a broken result after the build is exit 4 too, not a crash', async () => {
    const r = await mainWith(async () => ({ ok: true, offer: null }));
    assert.equal(r.code, 4);
    assert.equal(r.lines.length, 1);
    assert.match(r.lines[0], /^internal error: /);
  });

  it('a JSON syntax error shows no contents', async () => {
    const r = await mainWith(throwing(new SyntaxError('"secret-quote" is not valid JSON')));
    assert.deepEqual(r, { code: 4, lines: ['internal error: SyntaxError (contents not shown)'] });
  });

  it('--data-dir "" is refused (exit 2) before the reading is built, so nothing is written', async () => {
    const r = await mainWith(throwing(new Error('never called')), [
      reading,
      '--data-dir',
      '',
      '--write',
      '--human-checked',
    ]);
    assert.deepEqual(r, {
      code: 2,
      lines: ['data-dir refused: "": an empty value is not a directory'],
    });
  });

  it('a refused reading stays exit 2 and bad usage stays exit 2', async () => {
    const refused = await mainWith(async () => ({ ok: false, errors: ['no'] }));
    assert.deepEqual(refused, { code: 2, lines: ['Reading refused:\n  - no'] });
    const usage = await mainWith(throwing(new Error('never called')), [reading, '--bogus']);
    assert.equal(usage.code, 2);
    assert.match(usage.lines[0], /usage: manual-offer\.mjs/);
  });
});

describe('inwx-csv.mjs: an internal error is exit 4, never 1', () => {
  const csv = join(dir, 'prices.csv');
  writeFileSync(csv, 'x');
  const ARGS = ['--csv', csv, '--tlds', 'de'];
  const mainWith = (compare, args = ARGS) =>
    capture(() => inwxCsvMain(args, { compareCsv: compare }));

  it('an error after the comparison (a broken result) is one line "internal error: …"', async () => {
    const r = await mainWith(async () => ({ gate: null }));
    assert.equal(r.code, 4);
    assert.equal(r.lines.length, 1);
    assert.match(r.lines[0], /^internal error: /);
    assert.doesNotMatch(r.lines[0], /\n|\s{4}at /);
  });

  it('a Refusal of the comparison stays exit 2 "CSV refused"', async () => {
    const r = await mainWith(throwing(new Refusal('unexpected CSV header ["a"]')));
    assert.deepEqual(r, { code: 2, lines: ['CSV refused: unexpected CSV header ["a"]'] });
  });

  it('any other error of the comparison is exit 4, not "CSV refused" (2 before the narrowing)', async () => {
    const r = await mainWith(
      throwing(new TypeError("Cannot read properties of undefined (reading 'unit')")),
    );
    assert.deepEqual(r, {
      code: 4,
      lines: ["internal error: Cannot read properties of undefined (reading 'unit')"],
    });
  });

  it('a missing build is exit 4 with the build hint (the real comparison, an empty root)', async () => {
    const empty = mkdtempSync(join(dir, 'root-'));
    const r = await mainWith((bytes, opts) =>
      compareCsv(bytes, { ...opts, fetchedAt: '2026-11-20T08:00:00Z', root: empty }),
    );
    assert.deepEqual(r, {
      code: 4,
      lines: [
        'internal error: scraper/dist/run.js not found: run "npm ci" and "npm run typecheck" in the repository first',
      ],
    });
  });

  it('a --data-dir that is missing or a file is refused (exit 2) like class-a-offline, before any read', async () => {
    const neverCalled = throwing(new Error('never called'));
    for (const d of [join(dir, 'no-such-dir'), badJson]) {
      const r = await mainWith(neverCalled, [...ARGS, '--data-dir', d]);
      assert.deepEqual(r, { code: 2, lines: [`data-dir refused: ${d}: not a directory`] });
    }
    // the same line from both scripts
    const cao = run('class-a-offline.mjs', [
      '--provider',
      'strato',
      '--tlds',
      'io',
      '--routes',
      ROUTES,
      '--data-dir',
      badJson,
    ]);
    assert.equal(cao.stderr, `data-dir refused: ${badJson}: not a directory\n`);
    // an existing directory with providers/inwx.json passes the check
    const data = mkdtempSync(join(dir, 'data-'));
    mkdirSync(join(data, 'providers'));
    writeFileSync(join(data, 'providers', 'inwx.json'), '{}');
    const ok = await mainWith(async () => ({ gate: [] }), [...ARGS, '--data-dir', data]);
    assert.deepEqual(ok, { code: 0, lines: [] });
  });

  it('--data-dir "" is refused (exit 2), never read as the real data dir', async () => {
    const r = await mainWith(throwing(new Error('never called')), [...ARGS, '--data-dir', '']);
    assert.deepEqual(r, {
      code: 2,
      lines: ['data-dir refused: "": an empty value is not a directory'],
    });
  });

  it('a directory without providers/inwx.json is refused (exit 2) like class-a-offline', async () => {
    const neverCalled = throwing(new Error('never called'));
    const empty = mkdtempSync(join(dir, 'empty-data-'));
    const notAFile = mkdtempSync(join(dir, 'dir-provider-'));
    mkdirSync(join(notAFile, 'providers', 'inwx.json'), { recursive: true });
    for (const d of [empty, notAFile]) {
      const r = await mainWith(neverCalled, [...ARGS, '--data-dir', d]);
      assert.deepEqual(r, {
        code: 2,
        lines: [
          `data-dir refused: ${d}: no providers/inwx.json in the data dir, nothing was compared`,
        ],
      });
    }
  });

  it('a CSV file that cannot be read stays exit 2, and the comparison is not called', async () => {
    const r = await mainWith(throwing(new Error('never called')), [
      '--csv',
      missing,
      '--tlds',
      'de',
    ]);
    assert.equal(r.code, 2);
    assert.equal(r.lines.length, 1);
    assert.match(r.lines[0], /^CSV refused: ENOENT/);
  });

  it('gate hits stay exit 3, no hits exit 0', async () => {
    const hits = await mainWith(async () => ({ gate: ['.de: 30 %'] }));
    assert.deepEqual(hits, { code: 3, lines: ['GATE (human check needed): .de: 30 %'] });
    const none = await mainWith(async () => ({ gate: [] }));
    assert.deepEqual(none, { code: 0, lines: [] });
  });
});

describe('class-a-offline.mjs: the run status decides, not only the JSON', () => {
  const ARGS = ['--provider', 'strato', '--tlds', 'io', '--routes', ROUTES];
  const provider = (over = {}) => ({
    id: 'strato',
    status: 'ok',
    offers: 1,
    notOffered: [],
    skipped: [],
    failed: [],
    warnings: [],
    ...over,
  });
  const result = (p, violations = [], exit = 0) => ({
    report: { providers: [p], changes: [], violations, plausibility: null },
    calls: [],
    exit,
  });
  const gateHit = { kind: 'gate', provider: 'strato', tld: 'ch', reason: 'renewal +50 %' };
  const mainWith = (r) => capture(() => main(ARGS, { runOffline: async () => r }));

  it('a failed TLD wins over a gate violation: exit 2, both lines', async () => {
    const r = await mainWith(
      result(provider({ failed: [{ tld: 'io', reason: 'no price card' }] }), [gateHit], 1),
    );
    assert.deepEqual(r, {
      code: 2,
      lines: [
        'GATE strato/ch: renewal +50 %',
        'refused: strato: 1 TLD(s) failed: .io (no price card)',
      ],
    });
  });

  it('a gate violation alone stays exit 1; not offered and skipped TLDs stay exit 0', async () => {
    assert.equal((await mainWith(result(provider(), [gateHit], 1))).code, 1);
    const fine = await mainWith(
      result(provider({ notOffered: ['zz'], skipped: [{ tld: 'ai', reason: 'two years' }] })),
    );
    assert.deepEqual(fine, { code: 0, lines: [] });
  });

  it('a failed adapter: one line, first line of the error, at most 200 characters', async () => {
    const r = await mainWith(
      result(provider({ status: 'failed', offers: 0, error: `${'x'.repeat(300)}\nsecond line` })),
    );
    assert.deepEqual(r, { code: 2, lines: [`refused: strato: run failed: ${'x'.repeat(200)}`] });
  });

  it('runFailureLine: no-provider-file, failed, failed TLDs, ok', () => {
    const report = (p) => ({ providers: [p] });
    assert.equal(
      runFailureLine(report(provider({ status: 'no-provider-file' }))),
      'refused: strato: no providers/strato.json in the data dir, nothing was run',
    );
    assert.equal(
      runFailureLine(report(provider({ status: 'failed', error: 'boom' }))),
      'refused: strato: run failed: boom',
    );
    assert.equal(
      runFailureLine(report(provider({ status: 'failed', error: 'first line\n    at stack' }))),
      'refused: strato: run failed: first line',
    );
    assert.equal(
      runFailureLine(
        report(
          provider({
            failed: [
              { tld: 'io', reason: 'a' },
              { tld: 'ch', reason: 'b' },
            ],
          }),
        ),
      ),
      'refused: strato: 2 TLD(s) failed: .io (a), .ch (b)',
    );
    assert.equal(runFailureLine(report(provider())), undefined);
  });
});
