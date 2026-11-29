// Exit codes of the skill's command-line scripts for bad input. Bad usage, an unreadable input file
// and a refused provider are exit 2 ("refused"), never a crash with exit 1: exit 1 means
// validate-data findings (manual-offer.mjs) or a gate violation (class-a-offline.mjs). No network;
// none of these cases reaches the build or data/.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { REPO_ROOT } from './lib.mjs';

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
