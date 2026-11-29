// The post-build gate (tests/build-checks.mjs check(), run by tests/check-build.mjs in site.yml on
// the real and the fixture build). CI only ever feeds it a correct build; these cases start from a
// small passing dist (helpers/fixture-dist.ts) and break one thing at a time. The command line is
// checked as a child process: exit 0, 1 and 2, and the cap of 50 printed findings.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { check } from '../build-checks.mjs';
import { FIXTURE_DATA, fixtureDist, page, removeFixtureDists } from './helpers/fixture-dist';

afterAll(removeFixtureDists);

const CLI = resolve(import.meta.dirname, '../check-build.mjs');
const readJson = (dir: string, rel: string) =>
  JSON.parse(readFileSync(join(dir, rel), 'utf8')) as Record<string, unknown>;

/** check() on a fixture dist after `breakIt`; returns the findings. */
function findings(breakIt: (d: ReturnType<typeof fixtureDist>) => void = () => {}): string[] {
  const d = fixtureDist();
  breakIt(d);
  return check(d.dir, FIXTURE_DATA).errors;
}

describe('build checks', () => {
  it('pass the fixture dist and summarise it', () => {
    const d = fixtureDist();
    const r = check(d.dir, FIXTURE_DATA);
    expect(r.errors).toEqual([]);
    expect(d.tlds.length).toBeGreaterThan(0);
    expect(r.summary).toBe(
      `${d.tlds.length} TLD files, ${d.tlds.length} TLD pages, ${6 + 2 * d.tlds.length} sitemap URLs`,
    );
  });

  it('validate openapi.json and the response documents', () => {
    expect(
      findings((d) => {
        const o = readJson(d.dir, 'api/v1/openapi.json');
        delete o.openapi;
        d.write('api/v1/openapi.json', o);
      }).some((e) => e.startsWith('openapi.json: ')),
    ).toBe(true);
    const tld = (d: ReturnType<typeof fixtureDist>) => d.tlds[0] as string;
    expect(
      findings((d) => {
        const doc = readJson(d.dir, `api/v1/offers/${tld(d)}.json`);
        doc.data_version = 'x';
        d.write(`api/v1/offers/${tld(d)}.json`, doc);
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^offers\/[a-z0-9-]+\.json: \/data_version must match pattern/),
        expect.stringMatching(/^offers\/[a-z0-9-]+\.json: data_version$/),
      ]),
    );
  });

  it('require all.json to carry exactly the raw data', () => {
    expect(
      findings((d) => {
        const all = readJson(d.dir, 'api/v1/all.json') as { providers: { name: string }[] };
        (all.providers[0] as { name: string }).name += ' (edited)';
        d.write('api/v1/all.json', all);
      }),
    ).toEqual([`all.json: providers differs from ${FIXTURE_DATA}`]);
  });

  it('require a flag per provider country and the flag licence', () => {
    expect(findings((d) => d.remove('flags/us.svg'))).toEqual([
      'flags/us.svg missing for provider country US: copy it from flag-icons (flags/4x3/) into site/public/flags/',
    ]);
    expect(findings((d) => d.remove('flags/LICENSE.txt'))).toEqual([
      'flags/LICENSE.txt missing (MIT notice of flag-icons)',
    ]);
  });

  it('require the same TLD set in offers/, tld/, tlds.json and the data', () => {
    let first = '';
    const extra = findings((d) => {
      first = d.tlds[0] as string;
      d.write('api/v1/offers/zz.json', readJson(d.dir, `api/v1/offers/${first}.json`));
    });
    expect(extra.some((e) => e.startsWith('offers/*.json: '))).toBe(true);
    expect(extra).toContain(`offers/zz.json: tld is ${first}`);
    expect(
      findings((d) => {
        d.remove(`tld/${d.tlds[0]}`);
        d.remove(`en/tld/${d.tlds[0]}`);
      }).filter((e) => e.startsWith('tld/*/: ')),
    ).toHaveLength(1);
    expect(
      findings((d) => {
        const t = readJson(d.dir, 'api/v1/tlds.json') as { tlds: unknown[] };
        t.tlds.pop();
        d.write('api/v1/tlds.json', t);
      }),
    ).toContain('tlds.json: TLD list');
  });

  it('require a sitemap of exactly the indexed HTML pages and a robots.txt that names it', () => {
    expect(
      findings((d) => d.write('sitemap.xml', '<urlset></urlset>')).filter((e) =>
        e.startsWith('sitemap.xml: '),
      ),
    ).toHaveLength(1);
    expect(findings((d) => d.write('robots.txt', 'User-agent: *\nAllow: /\n'))).toEqual([
      'robots.txt: no Sitemap line',
    ]);
  });

  it('require 404.html and the /api/v1/ index', () => {
    expect(findings((d) => d.remove('404.html'))).toEqual(['404.html missing']);
    expect(findings((d) => d.remove('api/v1/index.html'))).toContain('api/v1/index.html missing');
  });

  it('run the CSP, i18n and lazy-chunk checks on the dist', () => {
    expect(
      findings((d) =>
        d.write('portfolio/index.html', page('/portfolio/', { body: '<script>x()</script>' })),
      ),
    ).toEqual([
      `${join('portfolio', 'index.html')}: inline <script> (blocked by the CSP, script-src/style-src 'self' only)`,
    ]);
    expect(
      findings((d) =>
        d.write('en/portfolio/index.html', page('/en/portfolio/', { body: '<p>Anbieter</p>' })),
      ),
    ).toEqual(['/en/portfolio/: German UI text outside lang="de": Anbieter']);
    expect(findings((d) => d.write('_astro/a.js', 'console.log("vite:preloadError")'))).toEqual([
      "_astro/a.js: Vite's own preload helper is in the build, the stub is not in effect",
    ]);
  });
});

describe('check-build.mjs command line', () => {
  const cli = (...args: string[]) =>
    spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 60_000 });

  it('ends with 0 and a summary per dist when every check passes', () => {
    const a = fixtureDist();
    const b = fixtureDist();
    const r = cli(a.dir, FIXTURE_DATA, b.dir, FIXTURE_DATA);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`${a.dir}: ok (`);
    expect(r.stdout).toContain(`${b.dir}: ok (`);
    expect(r.stderr).toBe('');
  });

  it('ends with 1 when one dist fails, and still checks the others', () => {
    const good = fixtureDist();
    const bad = fixtureDist();
    bad.remove('404.html');
    const r = cli(bad.dir, FIXTURE_DATA, good.dir, FIXTURE_DATA);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(`${bad.dir}: 1 problem(s)\n  404.html missing\n`);
    expect(r.stdout).toBe(`${good.dir}: ok (${check(good.dir, FIXTURE_DATA).summary})\n`);
  });

  it('prints at most 50 findings per dist', () => {
    const d = fixtureDist();
    for (let i = 0; i < 60; i++)
      d.write(`x${i}.html`, page(`/x${i}.html`, { body: '<style>a{}</style>' }));
    const r = cli(d.dir, FIXTURE_DATA);
    expect(r.status).toBe(1);
    const lines = r.stderr.trimEnd().split('\n');
    const n = Number(/: (\d+) problem\(s\)$/.exec(lines[0] ?? '')?.[1]);
    expect(n).toBeGreaterThan(50);
    expect(lines).toHaveLength(51);
  });

  it.each([[[]], [['dist']], [['a', 'b', 'c']]])('ends with 2 for the arguments %j', (args) => {
    const r = cli(...args);
    expect(r.status).toBe(2);
    expect(r.stderr).toBe('usage: node tests/check-build.mjs <dist> <data> [<dist> <data> ...]\n');
  });
});
