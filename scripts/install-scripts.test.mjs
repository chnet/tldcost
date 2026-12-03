// install-scripts.test.mjs — CI installs with `npm ci --ignore-scripts` (owner decision 2026-11-29,
// docs/decisions.md). That is safe only while no dependency needs its install script. Today two
// lockfile packages have one and neither is needed: esbuild (postinstall swaps the JS launcher for
// the native binary; the launcher works without it) and fsevents (macOS only, optional). This test
// fails when any other lockfile entry has `hasInstallScript`, so a new one gets looked at (is the
// script needed, does the package work without it?) before it is added to the list below.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

/** Lockfile names in git. npm reads an npm-shrinkwrap.json in place of a package-lock.json. */
const LOCK_PATTERNS = ['*package-lock.json', '*npm-shrinkwrap.json'];

/** Lockfiles tracked in the git repository at `cwd`, at any depth, sorted. */
function trackedLockfiles(cwd) {
  return execFileSync('git', ['ls-files', '--', ...LOCK_PATTERNS], { cwd })
    .toString()
    .split('\n')
    .filter(Boolean)
    .sort();
}

const TRACKED = trackedLockfiles(ROOT);

/** Package name of a lockfile key: the part after the last `node_modules/` (scoped names kept). */
function packageName(key) {
  const i = key.lastIndexOf('node_modules/');
  return i === -1 ? key : key.slice(i + 'node_modules/'.length);
}

/**
 * Entries of a parsed lockfile with `hasInstallScript: true` whose package is not in `allowed`.
 * The name is the entry's own `name` if it has one (npm writes it for an alias such as
 * `"esbuild": "npm:other@1"`, whose key still ends in `node_modules/esbuild`), else the key's name.
 * Throws for a lockfile without a `packages` map (lockfileVersion 1), which would hide every entry.
 */
function unexpectedInstallScripts(lock, allowed = ALLOWED) {
  const packages = lock?.packages;
  if (
    !(lock?.lockfileVersion >= 2) ||
    typeof packages !== 'object' ||
    packages === null ||
    Array.isArray(packages)
  ) {
    throw new Error(
      `lockfileVersion ${lock?.lockfileVersion} without a packages map: nothing could be checked`,
    );
  }
  return Object.entries(packages)
    .filter(
      ([key, entry]) =>
        entry?.hasInstallScript === true && !allowed.has(entry.name ?? packageName(key)),
    )
    .map(([key, entry]) => {
      const name = entry.name ?? packageName(key);
      return `${key}@${entry.version ?? '?'}${name === packageName(key) ? '' : ` (name ${name})`}`;
    });
}

test('packageName: plain, nested and scoped keys', () => {
  assert.equal(packageName('node_modules/esbuild'), 'esbuild');
  assert.equal(packageName('node_modules/vite/node_modules/esbuild'), 'esbuild');
  assert.equal(packageName('node_modules/@esbuild/linux-x64'), '@esbuild/linux-x64');
  assert.equal(packageName('site/node_modules/fsevents'), 'fsevents');
});

test('unexpectedInstallScripts: allowed names pass, every other name with the flag is reported', () => {
  const lock = {
    lockfileVersion: 3,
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
      // an npm alias: the key says esbuild, the package is another one
      'node_modules/zz/node_modules/esbuild': {
        name: 'evil-native',
        version: '1.0.0',
        hasInstallScript: true,
      },
      // an alias of an allowed package under another key passes
      'node_modules/esb': { name: 'esbuild', version: '0.28.2', hasInstallScript: true },
    },
  };
  assert.deepEqual(unexpectedInstallScripts(lock), [
    'site@? (name @tldcost/site)',
    'node_modules/esbuild-wasm@0.28.2',
    'node_modules/@scope/native@1.0.0',
    'node_modules/zz/node_modules/esbuild@1.0.0 (name evil-native)',
  ]);
});

test('unexpectedInstallScripts: a lockfile without a packages map fails instead of passing empty', () => {
  const v1 = { lockfileVersion: 1, dependencies: { esbuild: { version: '0.28.2' } } };
  assert.throws(() => unexpectedInstallScripts(v1), /lockfileVersion 1 without a packages map/);
  assert.throws(() => unexpectedInstallScripts({ lockfileVersion: 3 }), /without a packages map/);
  assert.throws(
    () => unexpectedInstallScripts({ lockfileVersion: 3, packages: [] }),
    /without a packages map/,
  );
  assert.throws(() => unexpectedInstallScripts({ packages: {} }), /lockfileVersion undefined/);
});

test('trackedLockfiles: finds package-lock.json and npm-shrinkwrap.json at any depth', () => {
  const dir = mkdtempSync(join(tmpdir(), 'install-scripts-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    const files = [
      'package-lock.json',
      'npm-shrinkwrap.json',
      'tools/x/package-lock.json',
      'tools/y/npm-shrinkwrap.json',
      'package.json',
      'shrinkwrap.json',
    ];
    for (const f of files) {
      mkdirSync(join(dir, dirname(f)), { recursive: true });
      writeFileSync(join(dir, f), '{}\n');
    }
    execFileSync('git', ['add', '--', ...files], { cwd: dir });
    assert.deepEqual(trackedLockfiles(dir), [
      'npm-shrinkwrap.json',
      'package-lock.json',
      'tools/x/package-lock.json',
      'tools/y/npm-shrinkwrap.json',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every lockfile in the repository is checked', () => {
  assert.deepEqual(TRACKED, [...LOCKFILES].sort());
});

// A tracked lockfile missing from LOCKFILES fails the test above and is still checked here.
for (const file of [...new Set([...LOCKFILES, ...TRACKED])]) {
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
