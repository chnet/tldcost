// dependabot-config.test.mjs — .github/dependabot.yml covers the repository: every tracked
// package-lock.json has an npm entry for its directory (Dependabot opens version updates only for
// configured directories; security updates come regardless), every configured directory exists,
// and the github-actions entry is there. The rules are checked on the real file and on small
// hand-made configs.
//
// Usage: node --test scripts/dependabot-config.test.mjs

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// the YAML parser of the site workspace (a direct dependency there), not a hoisting accident
const { parse } = createRequire(join(root, 'site', 'package.json'))('yaml');

/** Directories of an update entry, normalised to '/' or '/a/b' (directory or directories). */
function entryDirs(u) {
  const dirs = u.directories ?? (u.directory === undefined ? [] : [u.directory]);
  return dirs.map((d) => '/' + String(d).replace(/^\/+|\/+$/g, ''));
}

/**
 * Findings for a parsed dependabot.yml.
 * @param {any} config parsed YAML
 * @param {string[]} lockfiles tracked package-lock.json paths relative to the root
 * @param {(dir: string) => boolean} isDir whether a directory ('/' or '/a/b') exists in the repository
 * @returns {string[]} findings, empty when the config covers the repository
 */
export function dependabotFindings(config, lockfiles, isDir) {
  const out = [];
  const updates = Array.isArray(config?.updates) ? config.updates : [];
  if (!updates.length) return ['dependabot.yml: no updates'];
  const npmDirs = new Set();
  const seen = new Set();
  for (const u of updates) {
    const eco = u?.['package-ecosystem'];
    for (const d of entryDirs(u)) {
      const key = `${eco} ${d}`;
      if (seen.has(key)) out.push(`${key}: configured twice`);
      seen.add(key);
      if (!isDir(d)) out.push(`${key}: directory does not exist`);
      if (eco === 'npm') npmDirs.add(d);
    }
    if (!entryDirs(u).length) out.push(`${eco}: no directory`);
  }
  for (const f of lockfiles) {
    const d = '/' + f.replace(/\/?package-lock\.json$/, '');
    if (!npmDirs.has(d === '/' ? '/' : d)) out.push(`${f}: no npm entry for ${d}`);
  }
  if (!updates.some((u) => u?.['package-ecosystem'] === 'github-actions'))
    out.push('no github-actions entry');
  return out;
}

const repoDir = (d) => {
  const p = join(root, d);
  return existsSync(p) && statSync(p).isDirectory();
};
const trackedLockfiles = () =>
  execFileSync('git', ['ls-files', '-z', '--', '*package-lock.json'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\0')
    .filter((f) => f && (f === 'package-lock.json' || f.endsWith('/package-lock.json')));

test('the repository: dependabot.yml covers every tracked package-lock.json', () => {
  const config = parse(readFileSync(join(root, '.github', 'dependabot.yml'), 'utf8'));
  const locks = trackedLockfiles();
  assert.ok(locks.includes('package-lock.json'), 'root package-lock.json is tracked');
  assert.deepEqual(dependabotFindings(config, locks, repoDir), []);
});

// hand-made configs against a fixed directory set
const DIRS = new Set(['/', '/tools/lhci', '/site']);
const isDir = (d) => DIRS.has(d);
const LOCKS = ['package-lock.json', 'tools/lhci/package-lock.json'];
const GOOD = {
  version: 2,
  updates: [
    { 'package-ecosystem': 'npm', directory: '/' },
    { 'package-ecosystem': 'npm', directory: '/tools/lhci' },
    { 'package-ecosystem': 'github-actions', directory: '/' },
  ],
};
const without = (i) => ({ ...GOOD, updates: GOOD.updates.filter((_, j) => j !== i) });
const withEntry = (i, over) => ({
  ...GOOD,
  updates: GOOD.updates.map((u, j) => (j === i ? { ...u, ...over } : u)),
});

test('a complete config has no findings (directory with or without trailing slash, directories list)', () => {
  assert.deepEqual(dependabotFindings(GOOD, LOCKS, isDir), []);
  assert.deepEqual(
    dependabotFindings(withEntry(1, { directory: '/tools/lhci/' }), LOCKS, isDir),
    [],
  );
  const list = withEntry(1, { directory: undefined, directories: ['/tools/lhci'] });
  assert.deepEqual(dependabotFindings(list, LOCKS, isDir), []);
});

test('refused: a lockfile directory without an npm entry (entry deleted)', () => {
  assert.deepEqual(dependabotFindings(without(1), LOCKS, isDir), [
    'tools/lhci/package-lock.json: no npm entry for /tools/lhci',
  ]);
  assert.deepEqual(dependabotFindings(without(0), LOCKS, isDir), [
    'package-lock.json: no npm entry for /',
  ]);
});

test('refused: a stale directory that does not exist', () => {
  const stale = {
    ...GOOD,
    updates: [...GOOD.updates, { 'package-ecosystem': 'npm', directory: '/tools/old' }],
  };
  assert.deepEqual(dependabotFindings(stale, LOCKS, isDir), [
    'npm /tools/old: directory does not exist',
  ]);
});

test('refused: a typo in the directory (stale entry and the lockfile uncovered)', () => {
  assert.deepEqual(dependabotFindings(withEntry(1, { directory: '/tools/lchi' }), LOCKS, isDir), [
    'npm /tools/lchi: directory does not exist',
    'tools/lhci/package-lock.json: no npm entry for /tools/lhci',
  ]);
});

test('refused: no github-actions entry, an entry twice, an entry without a directory, no updates', () => {
  assert.deepEqual(dependabotFindings(without(2), LOCKS, isDir), ['no github-actions entry']);
  const twice = {
    ...GOOD,
    updates: [...GOOD.updates, { 'package-ecosystem': 'npm', directory: '/' }],
  };
  assert.deepEqual(dependabotFindings(twice, LOCKS, isDir), ['npm /: configured twice']);
  const nodir = { ...GOOD, updates: [...GOOD.updates, { 'package-ecosystem': 'npm' }] };
  assert.deepEqual(dependabotFindings(nodir, LOCKS, isDir), ['npm: no directory']);
  assert.deepEqual(dependabotFindings({ version: 2 }, LOCKS, isDir), [
    'dependabot.yml: no updates',
  ]);
});
