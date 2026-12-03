// The post-build gate (tests/build-checks.mjs check(), run by tests/check-build.mjs in site.yml on
// the real and the fixture build). CI only ever feeds it a correct build; these cases start from a
// small passing dist (helpers/fixture-dist.ts) and break one thing at a time. The command line is
// checked as a child process: exit 0, 1 and 2, and the cap of 50 printed findings.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  budgetFindings,
  check,
  contractFindings,
  PAGE_BUDGET,
  pageType,
  SCHEMAS,
  thirdPartyLicenseFindings,
} from '../build-checks.mjs';
import { renderLicenses } from '../../integrations/third-party-licenses.mjs';
import { PROVIDER_TABLE_HEADERS } from '../../src/lib/provider-sources.mjs';
import {
  FIXTURE_DATA,
  fixtureDist,
  page,
  providerTableHtml,
  removeFixtureDists,
} from './helpers/fixture-dist';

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
      `${d.tlds.length} TLD files, ${d.tlds.length} TLD pages, ${8 + 2 * d.tlds.length} sitemap URLs`,
    );
  });

  it('require the provider table of /methodik/ to list exactly the providers of the data', () => {
    // a reused Astro data store from a build with other data: the real providers in the fixture build
    expect(
      findings((d) =>
        d.write(
          'methodik/index.html',
          page('/methodik/', {
            body: providerTableHtml(PROVIDER_TABLE_HEADERS.de, ['IONOS', 'STRATO']),
          }),
        ),
      ),
    ).toEqual(
      expect.arrayContaining([
        'methodik/index.html: provider table: "IONOS" is not a provider of the data',
        expect.stringMatching(
          /^methodik\/index\.html: provider table: provider ".+" of the data is missing$/,
        ),
      ]),
    );
    expect(
      findings((d) =>
        d.write('en/methodik/index.html', page('/en/methodik/', { body: '<p>no table</p>' })),
      ),
    ).toContain(
      'en/methodik/index.html: provider table (header Provider | Collection | Note): found 0, expected 1',
    );
    expect(findings((d) => d.remove('en/methodik/index.html'))).toContain(
      'en/methodik/index.html missing (provider table)',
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

  it('require third-party-licenses.txt with an allowed licence and a copyright holder line per package', () => {
    expect(findings((d) => d.remove('third-party-licenses.txt'))).toEqual([
      'third-party-licenses.txt missing (written by integrations/third-party-licenses.mjs)',
    ]);
    expect(findings((d) => d.write('third-party-licenses.txt', renderLicenses([])))).toEqual([
      'third-party-licenses.txt: no package listed',
    ]);
    // the bare MIT template mentions "copyright notice" and "COPYRIGHT HOLDERS", but names no holder
    const template =
      'MIT License\n\nPermission is hereby granted, ...\n\nThe above copyright notice and this ' +
      'permission notice shall be included ...\n\nTHE SOFTWARE IS PROVIDED "AS IS" ... IN NO EVENT ' +
      'SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE ...';
    const entry = { name: 'lib', version: '1.0.0', license: 'MIT', text: template };
    expect(
      findings((d) =>
        d.write(
          'third-party-licenses.txt',
          renderLicenses([
            entry,
            { ...entry, name: 'x', license: '', text: 'Copyright X' },
            { ...entry, name: 'y', license: 'Apache-2.0', text: 'Copyright Y' },
            { ...entry, name: 'z', license: 'MIT', text: `Copyright (c) Z\n\n${template}` },
          ]),
        ),
      ),
    ).toEqual([
      'third-party-licenses.txt: lib 1.0.0: licence text without a copyright holder line',
      'third-party-licenses.txt: x 1.0.0: name, version or licence missing',
      'third-party-licenses.txt: y 1.0.0: licence Apache-2.0 not one of MIT, ISC, BSD-2-Clause, BSD-3-Clause',
    ]);
  });

  it('require the packages of the inline files and of embedded code, whatever the build wrote', () => {
    // a site directory whose astro depends on a runtime that holds the inline body
    const root = mkdtempSync(join(tmpdir(), 'tldcost-cb-runtime-'));
    const put = (rel: string, content: string) => {
      mkdirSync(join(root, rel, '..'), { recursive: true });
      writeFileSync(join(root, rel), content);
    };
    const body = '(function(){"@babel/helpers - typeof";island()})();';
    put(
      'node_modules/astro/package.json',
      JSON.stringify({
        name: 'astro',
        version: '7.0.0',
        dependencies: { '@astrojs/runtime': '0.1.1' },
      }),
    );
    put(
      'node_modules/@astrojs/runtime/package.json',
      JSON.stringify({ name: '@astrojs/runtime', version: '0.1.1', license: 'MIT' }),
    );
    put('node_modules/@astrojs/runtime/dist/island.js', `export default \`${body}\`;`);
    mkdirSync(join(root, 'site'));
    const site = join(root, 'site');
    const licences = (names: [string, string][]) =>
      renderLicenses(
        names.map(([name, version]) => ({
          name,
          version,
          license: 'MIT',
          text: 'Copyright (c) X',
        })),
      );
    try {
      const d = fixtureDist();
      // no inline file and no marker: nothing required, astro is not even looked up
      expect(thirdPartyLicenseFindings(d.dir, join(root, 'nowhere'))).toEqual([]);
      d.write('_astro/inline.0a1b.js', body);
      d.write('third-party-licenses.txt', licences([['lib', '1.0.0']]));
      expect(thirdPartyLicenseFindings(d.dir, site)).toEqual([
        'third-party-licenses.txt: @astrojs/runtime 0.1.1 not listed, but an inline file comes from it',
        'third-party-licenses.txt: @babel/helpers not listed, but its code is compiled into a shipped file',
      ]);
      d.write(
        'third-party-licenses.txt',
        licences([
          ['@astrojs/runtime', '0.1.1'],
          ['@babel/helpers', '(compiled into @astrojs/runtime 0.1.1)'],
        ]),
      );
      expect(thirdPartyLicenseFindings(d.dir, site)).toEqual([]);
      // an entry for another version of the runtime does not count
      d.write(
        'third-party-licenses.txt',
        licences([
          ['@astrojs/runtime', '0.1.0'],
          ['@babel/helpers', '(compiled into @astrojs/runtime 0.1.1)'],
        ]),
      );
      expect(thirdPartyLicenseFindings(d.dir, site)).toEqual([
        'third-party-licenses.txt: @astrojs/runtime 0.1.1 not listed, but an inline file comes from it',
      ]);
      d.write('_astro/inline.2c3d.js', 'other()');
      expect(thirdPartyLicenseFindings(d.dir, site)).toEqual([
        'third-party-licenses.txt: third-party-licenses: _astro/inline.2c3d.js is not from astro or its runtime; add its source',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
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

describe('OpenAPI contract (served schemas, $refs, enums)', () => {
  const openapi = (d: ReturnType<typeof fixtureDist>) => readJson(d.dir, 'api/v1/openapi.json');
  const getParam = (o: Record<string, unknown>, path: string) =>
    (o.paths as Record<string, { get: { parameters: { schema: { enum: string[] } }[] } }>)[path]!
      .get.parameters[0]!.schema;

  it('accepts the served schemas, which differ from the repository only in $id', () => {
    const d = fixtureDist();
    expect(
      contractFindings(
        openapi(d),
        SCHEMAS.map((n) => readJson(d.dir, `api/v1/schema/${n}.schema.json`)),
        SCHEMAS.map((n) => `${n}.schema.json`),
      ),
    ).toEqual([]);
  });

  it('finds a served schema whose content differs from the repository', () => {
    expect(
      findings((d) => {
        const s = readJson(d.dir, 'api/v1/schema/offer.schema.json');
        s.title = 'changed';
        d.write('api/v1/schema/offer.schema.json', s);
      }),
    ).toContain(
      'schema/offer.schema.json: differs from schema/offer.schema.json in the repository (other than $id)',
    );
  });

  it('finds a served schema with the repository $id', () => {
    expect(
      findings((d) => {
        const s = readJson(d.dir, 'api/v1/schema/fx.schema.json');
        s.$id = 'https://raw.githubusercontent.com/chnet/tldcost/main/schema/fx.schema.json';
        d.write('api/v1/schema/fx.schema.json', s);
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^schema\/fx\.schema\.json: \$id .* expected https:\/\/tldcost\.io\/api\/v1\/schema\/fx\.schema\.json$/,
        ),
      ]),
    );
  });

  it('finds a TLD enum that does not match the offer files', () => {
    expect(
      findings((d) => {
        const o = openapi(d);
        const p = getParam(o, '/offers/{tld}.json');
        p.enum = p.enum.slice(1);
        d.write('api/v1/openapi.json', o);
      }),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/^openapi\.json: tld enum /)]));
  });

  it('finds a schema name enum that does not match the served files', () => {
    expect(
      findings((d) => {
        const o = openapi(d);
        getParam(o, '/schema/{name}.schema.json').enum.push('extra');
        d.write('api/v1/openapi.json', o);
      }),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/^openapi\.json: schema names /)]));
  });

  it('reports a $ref to a schema that is not served, without stopping the check', () => {
    const errors = findings((d) => {
      const text = JSON.stringify(openapi(d)).replaceAll(
        'https://tldcost.io/api/v1/schema/fx.schema.json',
        'https://example.org/fx.schema.json',
      );
      d.write('api/v1/openapi.json', JSON.parse(text) as object);
      d.remove('404.html');
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        'openapi.json: $ref https://example.org/fx.schema.json is not a served schema',
        'openapi.json: no $ref to https://tldcost.io/api/v1/schema/fx.schema.json',
        expect.stringMatching(/^openapi\.json: response schemas do not compile: /),
        '404.html missing',
      ]),
    );
  });
});

describe('page size budget', () => {
  it('types pages by path, German and English alike', () => {
    expect(
      [
        'index.html',
        'en/index.html',
        'tld/de/index.html',
        'en/tld/de/index.html',
        'portfolio/index.html',
        'en/portfolio/index.html',
        'methodik/index.html',
        '404.html',
        'api/v1/index.html',
      ].map(pageType),
    ).toEqual(['home', 'home', 'tld', 'tld', 'portfolio', 'portfolio', 'other', 'other', 'other']);
  });

  it('passes the fixture dist and finds a page above its raw or gzip budget', () => {
    const d = fixtureDist();
    expect(budgetFindings(d.dir)).toEqual([]);
    const tight = { ...PAGE_BUDGET, tld: { raw: 100, gzip: 100 } };
    const f = budgetFindings(d.dir, tight);
    expect(f.length).toBe(4 * d.tlds.length);
    expect(f).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^tld\/[a-z0-9-]+\/index\.html: \d+ bytes, budget for tld pages 100$/,
        ),
        expect.stringMatching(
          /^en\/tld\/[a-z0-9-]+\/index\.html: \d+ bytes gzip, budget for tld pages 100$/,
        ),
      ]),
    );
  });

  it('is part of check(): a home page above the budget is a finding', () => {
    const d = fixtureDist();
    // random hex does not compress: above both the raw and the gzip budget
    const filler = randomBytes(PAGE_BUDGET.home.raw / 2 + 1).toString('hex');
    d.write('index.html', page('/', { body: `<p>${filler}</p>` }));
    const errors = check(d.dir, FIXTURE_DATA).errors;
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^index\.html: \d+ bytes, budget for home pages 1880000$/),
        expect.stringMatching(/^index\.html: \d+ bytes gzip, budget for home pages 94000$/),
      ]),
    );
  });
});
