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

function cli(...args: string[]): { code: number | null; stderr: string; stdout: string } {
  const r = spawnSync(process.execPath, ['--import', 'tsx', join(root, 'src', 'cli.ts'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '' },
    timeout: 30_000,
  });
  return { code: r.status, stderr: r.stderr, stdout: r.stdout };
}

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
