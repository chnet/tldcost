// The post-build gate (tests/build-checks.mjs check(), run by tests/check-build.mjs in site.yml on
// the real and the fixture build). CI only ever feeds it a correct build; these cases start from a
// small passing dist (helpers/fixture-dist.ts) and break one thing at a time. The command line is
// checked as a child process: exit 0, 1 and 2, and the cap of 50 printed findings.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  budgetFindings,
  check,
  contractFindings,
  lastmodFindings,
  PAGE_BUDGET,
  pageType,
  SCHEMAS,
  tldLinkFindings,
} from '../build-checks.mjs';
import { PROVIDER_TABLE_HEADERS } from '../../src/lib/provider-sources.mjs';
import {
  FIXTURE_DATA,
  fixtureDist,
  page,
  providerTableHtml,
  removeFixtureDists,
  tldLinksHtml,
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

  it('require home, portfolio and methodology to link every TLD page of their language', () => {
    const d = fixtureDist();
    const [first, ...rest] = d.tlds;
    expect(rest.length).toBeGreaterThan(0);
    expect(tldLinkFindings(d.dir, d.tlds)).toEqual([]);
    // one link missing on the German home page
    d.write('index.html', page('/', { body: tldLinksHtml('de', rest) }));
    // the English portfolio links the German TLD pages
    d.write(
      'en/portfolio/index.html',
      page('/en/portfolio/', { body: tldLinksHtml('de', d.tlds) }),
    );
    // a link in text only, not in an <a href>
    d.write('methodik/index.html', page('/methodik/', { body: `<p>/tld/${first}/</p>` }));
    d.remove('en/methodik/index.html');
    expect(tldLinkFindings(d.dir, d.tlds)).toEqual([
      `index.html: no link to /tld/${first}/`,
      `methodik/index.html: no link to ${d.tlds.map((t) => `/tld/${t}/`).join(', ')}`,
      `en/portfolio/index.html: no link to ${d.tlds.map((t) => `/en/tld/${t}/`).join(', ')}`,
      'en/methodik/index.html missing (links to the TLD pages)',
    ]);
    expect(check(d.dir, FIXTURE_DATA).errors).toContain(`index.html: no link to /tld/${first}/`);
  });

  it('read a TLD link after other attributes of the <a> and ignore other elements', () => {
    const d = fixtureDist();
    const links = d.tlds
      .map((t) => `<a class="x" data-astro-cid-abc href="/tld/${t}/">.${t}</a>`)
      .join('');
    d.write('index.html', page('/', { body: links }));
    expect(tldLinkFindings(d.dir, d.tlds)).toEqual([]);
    const fake = d.tlds.map((t) => `<link href="/tld/${t}/"><area href="/tld/${t}/">`).join('');
    d.write('index.html', page('/', { body: fake }));
    expect(tldLinkFindings(d.dir, d.tlds)).toHaveLength(1);
  });

  it('ignore TLD links in HTML comments and <template>, and never pass on an empty TLD list', () => {
    const d = fixtureDist();
    const all = tldLinksHtml('de', d.tlds);
    for (const body of [
      `<!-- ${all} -->`,
      `<!-- ${all} --!>`,
      `<!-- ${all}`,
      `<template>${all}</template>`,
      `<TEMPLATE id="t">${all}</TEMPLATE>`,
      `<template>${all}`,
    ]) {
      d.write('index.html', page('/', { body }));
      expect(tldLinkFindings(d.dir, d.tlds), body).toEqual([
        `index.html: no link to ${d.tlds.map((t) => `/tld/${t}/`).join(', ')}`,
      ]);
    }
    // the list after a comment or a template still counts
    d.write('index.html', page('/', { body: `<!-- note --><template><p>x</p></template>${all}` }));
    expect(tldLinkFindings(d.dir, d.tlds)).toEqual([]);
    expect(tldLinkFindings(d.dir, [])).toEqual([
      'no TLDs to check the links to the TLD pages against',
    ]);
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

  it('require the data date as <lastmod> on pages with prices and none on text pages', () => {
    const swap = (from: RegExp, to: string) => (d: ReturnType<typeof fixtureDist>) =>
      d.write('sitemap.xml', readFileSync(join(d.dir, 'sitemap.xml'), 'utf8').replace(from, to));
    const sitemapErrors = (breakIt: (d: ReturnType<typeof fixtureDist>) => void) =>
      findings(breakIt).filter((e) => e.startsWith('sitemap.xml: '));
    // a date that is not the data date (as a build date would be) on the first URL; fixed, so
    // the case never depends on the day it runs
    expect(
      sitemapErrors(swap(/<lastmod>[^<]*<\/lastmod>/, '<lastmod>2999-01-01</lastmod>')),
    ).toEqual([
      expect.stringMatching(
        /^sitemap\.xml: https:\/\/tldcost\.io\/\S*: <lastmod> 2999-01-01, want the data date \S+$/,
      ),
    ]);
    // a <url> entry without <loc>, and a <loc> outside any <url> (its <url> tag removed)
    expect(
      sitemapErrors(swap(/<\/urlset>/, '  <url><lastmod>2026-11-12</lastmod></url>\n</urlset>')),
    ).toContainEqual(expect.stringMatching(/<url> entries, \d+ <loc>$/));
    expect(sitemapErrors(swap(/<url>(<loc>)/, '$1'))).toContainEqual(
      expect.stringMatching(/<url> entries, \d+ <loc>$/),
    );
    // no <lastmod> at all on the first URL
    expect(sitemapErrors(swap(/<lastmod>[^<]*<\/lastmod>/, ''))).toEqual([
      expect.stringMatching(/: 0 <lastmod>, want 1 /),
    ]);
    // a TLD page with a date that is not the newest fetched_at of its TLD
    const tldUrl = /(<loc>https:\/\/tldcost\.io\/tld\/[^<]+<\/loc>)<lastmod>[^<]*<\/lastmod>/;
    expect(sitemapErrors(swap(tldUrl, '$1<lastmod>1999-01-01</lastmod>'))).toEqual([
      expect.stringMatching(/\/tld\/[^/]+\/: <lastmod> 1999-01-01, want the data date /),
    ]);
    // a <lastmod> on a text page
    const textUrl = /(<loc>https:\/\/tldcost\.io\/methodik\/<\/loc>)/;
    expect(sitemapErrors(swap(textUrl, '$1<lastmod>2026-11-12</lastmod>'))).toEqual([
      'sitemap.xml: https://tldcost.io/methodik/: <lastmod> without a data date',
    ]);
  });

  it('compute the expected <lastmod> per page on their own (lastmodFindings)', () => {
    const offers = [
      { tld: 'de', evidence: { fetched_at: '2026-12-04T23:30:00Z' } },
      { tld: 'io', evidence: { fetched_at: '2026-12-02T08:00:00Z' } },
    ];
    const xml = (home: string, io: string) =>
      `<urlset>\n  <url><loc>https://tldcost.io/</loc><lastmod>${home}</lastmod></url>\n` +
      `  <url><loc>https://tldcost.io/en/tld/io/</loc><lastmod>${io}</lastmod></url>\n</urlset>\n`;
    expect(lastmodFindings(xml('2026-12-04', '2026-12-02'), offers)).toEqual([]);
    // the site date on a TLD page whose own date is older
    expect(lastmodFindings(xml('2026-12-04', '2026-12-04'), offers)).toEqual([
      'https://tldcost.io/en/tld/io/: <lastmod> 2026-12-04, want the data date 2026-12-02',
    ]);
    // without offers: no <lastmod> allowed
    expect(lastmodFindings(xml('2026-12-04', '2026-12-02'), [])).toEqual([
      'https://tldcost.io/: <lastmod> without a data date',
      'https://tldcost.io/en/tld/io/: <lastmod> without a data date',
    ]);
    // two <lastmod> in one entry
    const twice = '<lastmod>2026-12-04</lastmod>'.repeat(2);
    expect(lastmodFindings(`<url><loc>https://tldcost.io/</loc>${twice}</url>`, offers)).toEqual([
      'https://tldcost.io/: 2 <lastmod>, want 1 (2026-12-04)',
    ]);
    // which pages have a date: home and portfolio in both languages, no text page
    const one = (path: string, lastmod: string) =>
      lastmodFindings(`<url><loc>https://tldcost.io${path}</loc>${lastmod}</url>`, offers);
    for (const path of ['/', '/en/', '/portfolio/', '/en/portfolio/']) {
      expect(one(path, '<lastmod>2026-12-04</lastmod>'), path).toEqual([]);
      expect(one(path, ''), path).toEqual([
        `https://tldcost.io${path}: 0 <lastmod>, want 1 (2026-12-04)`,
      ]);
    }
    for (const path of [
      '/api/',
      '/en/api/',
      '/methodik/',
      '/en/impressum/',
      '/changelog/',
      '/en/changelog/',
    ]) {
      expect(one(path, ''), path).toEqual([]);
      expect(one(path, '<lastmod>2026-12-04</lastmod>'), path).toEqual([
        `https://tldcost.io${path}: <lastmod> without a data date`,
      ]);
    }
  });

  it('require 404.html and the /api/v1/ index', () => {
    expect(findings((d) => d.remove('404.html'))).toEqual(['404.html missing']);
    expect(findings((d) => d.remove('api/v1/index.html'))).toContain('api/v1/index.html missing');
  });

  it('run the CSP, i18n and lazy-chunk checks on the dist', () => {
    // The portfolio pages are TLD link pages too (TLD_LINK_PAGES): a body without the TLD links
    // also yields the link finding, in the order check() emits them (i18n, TLD links, CSP).
    expect(
      findings((d) =>
        d.write('portfolio/index.html', page('/portfolio/', { body: '<script>x()</script>' })),
      ),
    ).toEqual([
      'portfolio/index.html: no link to /tld/com/, /tld/de/, /tld/io/',
      `${join('portfolio', 'index.html')}: inline <script> (blocked by the CSP, script-src/style-src 'self' only)`,
    ]);
    expect(
      findings((d) =>
        d.write('en/portfolio/index.html', page('/en/portfolio/', { body: '<p>Anbieter</p>' })),
      ),
    ).toEqual([
      '/en/portfolio/: German UI text outside lang="de": Anbieter',
      'en/portfolio/index.html: no link to /en/tld/com/, /en/tld/de/, /en/tld/io/',
    ]);
    expect(findings((d) => d.write('_astro/a.js', 'console.log("vite:preloadError")'))).toEqual([
      "_astro/a.js: Vite's own preload helper is in the build, the stub is not in effect",
    ]);
  });

  it('run the meta description check on every page, the noindex pages included', () => {
    expect(
      findings((d) =>
        d.write(
          'tld/de/index.html',
          page('/tld/de/').replace('</head>', '<meta name="description" content="second"></head>'),
        ),
      ),
    ).toEqual([
      `${join('tld', 'de', 'index.html')}: 2 <meta name="description"> tags, expected exactly 1`,
    ]);
    expect(
      // with the TLD links the home page needs (issue 68), so only the description is wrong
      findings((d) =>
        d.write(
          'en/index.html',
          page('/en/', { description: 'tldcost: Home', body: tldLinksHtml('en', d.tlds) }),
        ),
      ),
    ).toEqual([
      `${join('en', 'index.html')}: description has 13 characters, 37 too few (expected 50 to 160); text: site/src/i18n/site-de.ts and site-en.ts (pages.*.description, pages.text.descriptions)`,
    ]);
    expect(
      findings((d) =>
        d.write(
          '404.html',
          page('/404.html', {
            noindex: true,
            description: ' ',
            body: '<div lang="en">Not found</div>',
          }),
        ),
      ),
    ).toEqual(['404.html: empty <meta name="description">']);
  });

  it('run the structured-data check on every page (issue #71)', () => {
    // only the JSON-LD findings: other checks may also report these reduced pages
    const ldFindings = (breakIt: (d: ReturnType<typeof fixtureDist>) => void) =>
      findings(breakIt).filter((e) => e.includes(': JSON-LD '));
    const tld = fixtureDist().tlds[0];
    const rel = `en/tld/${tld}/index.html`;
    expect(ldFindings((d) => d.write(rel, page(`/en/tld/${tld}/`, { ld: '' })))).toEqual([
      `${rel}: JSON-LD types [], expected ["BreadcrumbList"]`,
    ]);
    const broken = ldFindings((d) =>
      d.write(
        'portfolio/index.html',
        page('/portfolio/', { ld: '<script type="application/ld+json">{"a":</script>' }),
      ),
    );
    expect(broken).toHaveLength(1);
    expect(broken[0]).toMatch(/^portfolio\/index\.html: JSON-LD block is not valid JSON \(/);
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
