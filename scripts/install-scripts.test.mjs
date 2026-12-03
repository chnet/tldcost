// install-scripts.test.mjs — CI installs with `npm ci --ignore-scripts` (owner decision 2026-11-29,
// docs/decisions.md). That is safe only while no dependency needs its install script. Today two
// lockfile packages have one and neither is needed: esbuild (postinstall swaps the JS launcher for
// the native binary; the launcher works without it) and fsevents (macOS only, optional). This test
// fails when any other lockfile entry has `hasInstallScript`, so a new one gets looked at (is the
// script needed, does the package work without it?) before it is added to the list below.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STANDALONE_LOCK_DIRS } from './lib/dependabot-exemption.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Package names whose install script is known and not needed (see the header). */
const ALLOWED = new Set(['esbuild', 'fsevents']);

/** Lockfiles checked: the root lock and every standalone lock outside the workspaces. */
const LOCKFILES = [
  'package-lock.json',
  ...STANDALONE_LOCK_DIRS.map((d) => `${d}/package-lock.json`),
];

/** Package name of a lockfile key: the part after the last `node_modules/` (scoped names kept). */
function packageName(key) {
  const i = key.lastIndexOf('node_modules/');
  return i === -1 ? key : key.slice(i + 'node_modules/'.length);
}

/** Entries of a parsed lockfile with `hasInstallScript: true` whose package is not in `allowed`. */
function unexpectedInstallScripts(lock, allowed = ALLOWED) {
  return Object.entries(lock.packages ?? {})
    .filter(([key, entry]) => entry?.hasInstallScript === true && !allowed.has(packageName(key)))
    .map(([key, entry]) => `${key}@${entry.version ?? '?'}`);
}

test('packageName: plain, nested and scoped keys', () => {
  assert.equal(packageName('node_modules/esbuild'), 'esbuild');
  assert.equal(packageName('node_modules/vite/node_modules/esbuild'), 'esbuild');
  assert.equal(packageName('node_modules/@esbuild/linux-x64'), '@esbuild/linux-x64');
  assert.equal(packageName('site/node_modules/fsevents'), 'fsevents');
});

test('unexpectedInstallScripts: allowed names pass, every other name with the flag is reported', () => {
  const lock = {
    packages: {
      '': { name: 'root' },
      site: { name: '@tldcost/site', hasInstallScript: true }, // a workspace with its own install script
      'node_modules/esbuild': { version: '0.28.2', hasInstallScript: true },
      'node_modules/tsx/node_modules/esbuild': { version: '0.27.0', hasInstallScript: true },
      'node_modules/fsevents': { version: '2.3.3', hasInstallScript: true },
      'node_modules/esbuild-wasm': { version: '0.28.2', hasInstallScript: true },
      'node_modules/@scope/native': { version: '1.0.0', hasInstallScript: true },
      'node_modules/plain': { version: '1.0.0' },
      'node_modules/flag-false': { version: '1.0.0', hasInstallScript: false },
    },
  };
  assert.deepEqual(unexpectedInstallScripts(lock), [
    'site@?',
    'node_modules/esbuild-wasm@0.28.2',
    'node_modules/@scope/native@1.0.0',
  ]);
});

test('every lockfile in the repository is checked', () => {
  const tracked = execFileSync('git', ['ls-files', '--', '*package-lock.json'], { cwd: ROOT })
    .toString()
    .split('\n')
    .filter(Boolean)
    .sort();
  assert.deepEqual(tracked, [...LOCKFILES].sort());
});

for (const file of LOCKFILES) {
  test(`${file}: no install script besides ${[...ALLOWED].join(', ')}`, () => {
    const lock = JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
    assert.deepEqual(
      unexpectedInstallScripts(lock),
      [],
      'new dependency with an install script: check whether it is needed under ' +
        '`npm ci --ignore-scripts` before adding it to ALLOWED',
    );
  });
}
