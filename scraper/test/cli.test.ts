// Usage gate of the scrape CLI (src/cli.ts, excluded from the coverage measurement because it runs
// as a child process): bad options end with exit 2 before any request is made. The update-data
// workflow relies on these exit codes (1 = gate violation, 2 = bad usage). No live calls: every
// case here stops before run().
// The CLI imports @tldcost/core, which resolves to packages/core/dist: without that build every
// case would end with exit 1 (module not found) instead of 2, so beforeAll stops early with a
// clear message (npm test runs after the build in CI; locally run tsc -b packages/core first).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const coreDist = join(root, '..', 'packages', 'core', 'dist', 'index.js');

beforeAll(() => {
  if (!existsSync(coreDist)) {
    throw new Error(`build packages/core first: tsc -b packages/core (missing ${coreDist})`);
  }
});

function cliWith(
  env: Record<string, string>,
  ...args: string[]
): { code: number | null; stderr: string; stdout: string } {
  const r = spawnSync(process.execPath, ['--import', 'tsx', join(root, 'src', 'cli.ts'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', ...env },
    timeout: 30_000,
  });
  return { code: r.status, stderr: r.stderr, stdout: r.stdout };
}
const cli = (...args: string[]) => cliWith({}, ...args);

describe('scrape CLI usage gate', () => {
  it.each([
    [['--bogus'], "Unknown option '--bogus'"],
    [['positional'], 'Unexpected argument'],
    [['--only', 'inwx,nope'], 'unknown adapter(s): nope'],
    [['--only', 'a, b'], 'unknown adapter(s): a, b'],
    [['--max-change', '0'], 'bad --max-change'],
    [['--max-change=-0.1'], 'bad --max-change'],
    [['--max-change', 'abc'], 'bad --max-change'],
    [['--plausibility-low', '0'], 'bad --plausibility-low (0 < low < 1)'],
    [['--plausibility-low', '1'], 'bad --plausibility-low (0 < low < 1)'],
    [['--plausibility-high', '1'], 'bad --plausibility-high (> 1)'],
    [['--plausibility-high', 'x'], 'bad --plausibility-high (> 1)'],
  ])('%j ends with exit 2', (args, message) => {
    const r = cli(...args);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(message);
    expect(r.stdout).toBe('');
  });

  it('reports an unknown adapter before a bad number', () => {
    const r = cli('--only', 'nope', '--max-change', '0', '--plausibility-high', '1');
    expect(r.code).toBe(2);
    expect(r.stderr.trim()).toBe('unknown adapter(s): nope');
  });
});

// The User-Agent rule is HttpClient's (assertUserAgent, http.test.ts). Here only its error path:
// a refused User-Agent is bad usage (exit 2, one line, no stack trace), checked before the other
// options. Every case also passes --max-change 0, so even a broken check ends with exit 2 and never
// reaches run() (no live calls).
describe('scrape CLI User-Agent', () => {
  const fuse = ['--max-change', '0'];
  it.each([
    [
      'an e-mail address (--user-agent)',
      {},
      // right form, so the e-mail rule itself is reached
      ['--user-agent', 'tldcost-test/1.0 (+https://me@example.org/)'],
      'bad User-Agent (--user-agent or TLDCOST_USER_AGENT): User-Agent must not contain an e-mail address',
    ],
    [
      'a free-form string (TLDCOST_USER_AGENT)',
      { TLDCOST_USER_AGENT: 'just a browser' },
      [],
      'bad User-Agent (--user-agent or TLDCOST_USER_AGENT): User-Agent must look like "name/version (+https://project-url)"',
    ],
  ])('refuses %s with exit 2 and no stack trace', (_name, env, args, message) => {
    const r = cliWith(env, ...args, ...fuse);
    expect(r.code).toBe(2);
    expect(r.stderr.trim()).toBe(message);
    expect(r.stdout).toBe('');
  });

  it('accepts a valid User-Agent and goes on to the next check', () => {
    const r = cliWith(
      { TLDCOST_USER_AGENT: 'just a browser' },
      '--user-agent',
      'tldcost-test/1.0 (+https://example.org/)',
      ...fuse,
    );
    // --user-agent wins over TLDCOST_USER_AGENT; the run stops at the next usage error
    expect(r.code).toBe(2);
    expect(r.stderr.trim()).toBe('bad --max-change');
  });
});
