// A small build output that passes tests/build-checks.mjs, without an Astro build: the API files
// come from the same functions the endpoints use (src/lib/api.ts, src/lib/openapi.ts), the data from
// tests/fixtures/data; the HTML pages carry only what the checks read (lang, canonical, hreflang,
// the English header link, the 404 English part, the TLD link lists) and no inline code.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadData } from '@tldcost/core/load';
import { lastmodDates, sitemapUrls, sitemapXml } from '../../../integrations/sitemap.mjs';
import {
  apiTlds,
  buildAll,
  buildTld,
  buildTlds,
  SCHEMA_NAMES,
  servedSchema,
  SITE_ORIGIN,
} from '../../../src/lib/api';
import { buildOpenApi } from '../../../src/lib/openapi';
import { PROVIDER_TABLE_HEADERS } from '../../../src/lib/provider-sources.mjs';
import { recordSchema } from '../../../src/lib/site-data';
import {
  datasetLd,
  homeLd,
  serializeLd,
  tldBreadcrumbLd,
  type JsonLd,
} from '../../../src/lib/structured-data';

export const FIXTURE_DATA = resolve(import.meta.dirname, '../../fixtures/data');

/** The provider table of /methodik/ for these provider names, as provider-sources.mjs renders it. */
export function providerTableHtml(header: string[], names: string[]): string {
  const th = header.map((h) => `<th>${h}</th>`).join('');
  const rows = names.map((n) => `<tr><td>${n}</td><td>x</td><td>–</td></tr>`).join('');
  return `<table><thead><tr>${th}</tr></thead><tbody>${rows}</tbody></table>`;
}

/** The "All extensions" list of home, portfolio and methodology (TldList.astro), its links only. */
export function tldLinksHtml(lang: 'de' | 'en', tlds: string[]): string {
  const prefix = lang === 'en' ? '/en' : '';
  const items = tlds.map((t) => `<li><a href="${prefix}/tld/${t}/">.${t}</a></li>`).join('');
  return `<nav class="tld-nav"><ul>${items}</ul></nav>`;
}

/** A meta description of a valid length (check-meta-description.mjs), the default of page(). */
export const FIXTURE_DESCRIPTION =
  'tldcost fixture page: a meta description of a valid length for the post-build checks.';

/** The structured data the pages write for this path (issue #71), null for pages without it. */
export function fixtureLd(path: string): JsonLd | null {
  const en = path.startsWith('/en/');
  const de = en ? path.slice(3) : path;
  const home = en ? '/en/' : '/';
  if (de === '/') return homeLd({ lang: en ? 'en' : 'de', description: 'tldcost' });
  const tld = /^\/tld\/([^/]+)\/$/.exec(de)?.[1];
  if (tld) return tldBreadcrumbLd({ homeName: 'tldcost', homePath: home, tld, pagePath: path });
  if (de === '/api/')
    return datasetLd({
      name: 'API',
      description: 'tldcost API',
      pagePath: path,
      allJsonPath: '/api/v1/all.json',
      dateModified: null,
    });
  return null;
}

/** The <script type="application/ld+json"> data block as the Layout writes it. */
export const ldScript = (ld: JsonLd) =>
  `<script type="application/ld+json">${serializeLd(ld)}</script>`;

/**
 * One page as the Layout writes it, reduced to what checkI18n, cspFindings, titleFindings,
 * metaDescriptionFindings and structuredDataFindings read. `ld` replaces the page's JSON-LD block
 * ('' = none).
 */
export function page(
  path: string,
  opts: {
    noindex?: boolean;
    body?: string;
    title?: string;
    description?: string;
    ld?: string;
  } = {},
): string {
  const en = path.startsWith('/en/');
  const de = en ? path.slice(3) : path;
  const enPath = en ? path : `/en${path}`;
  const description = opts.description ?? FIXTURE_DESCRIPTION;
  const own = opts.noindex ? null : fixtureLd(path);
  const ld = opts.ld ?? (own ? ldScript(own) : '');
  const head =
    `<title>${opts.title ?? 'Fixture | tldcost'}</title>` +
    `<meta name="description" content="${description}">` +
    (opts.noindex
      ? '<meta name="robots" content="noindex">'
      : `<link rel="canonical" href="${SITE_ORIGIN}${path}">` +
        `<link rel="alternate" hreflang="de" href="${SITE_ORIGIN}${de}">` +
        `<link rel="alternate" hreflang="en" href="${SITE_ORIGIN}${enPath}">` +
        `<link rel="alternate" hreflang="x-default" href="${SITE_ORIGIN}${de}">` +
        `<meta property="og:description" content="${description}">` +
        ld);
  const nav = `<nav class="tc-nav"><a href="${en ? '/en/api/' : '/api/'}">API</a></nav>`;
  return `<!doctype html><html lang="${en ? 'en' : 'de'}"><head>${head}</head><body>${nav}${opts.body ?? '<p>tldcost</p>'}</body></html>`;
}

export interface FixtureDist {
  dir: string;
  write: (rel: string, content: string | object) => void;
  remove: (rel: string) => void;
  tlds: string[];
}

const created: string[] = [];

/** Removes every dist made by fixtureDist (call it from afterAll). */
export function removeFixtureDists(): void {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/** A fresh passing dist for tests/fixtures/data in the tmpdir. */
export function fixtureDist(): FixtureDist {
  const dir = mkdtempSync(join(tmpdir(), 'tldcost-checkbuild-'));
  created.push(dir);
  const write = (rel: string, content: string | object) => {
    const file = join(dir, rel);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(
      file,
      typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`,
    );
  };
  const remove = (rel: string) => rmSync(join(dir, rel), { recursive: true, force: true });

  const data = loadData(FIXTURE_DATA);
  const tlds = apiTlds(data);
  write('api/v1/openapi.json', buildOpenApi(tlds));
  for (const name of SCHEMA_NAMES) {
    write(`api/v1/schema/${name}.schema.json`, servedSchema(recordSchema(name), name));
  }
  write('api/v1/all.json', buildAll(data));
  write('api/v1/tlds.json', buildTlds(data));
  for (const tld of tlds) write(`api/v1/offers/${tld}.json`, buildTld(data, tld));

  const paths = [
    '/',
    '/portfolio/',
    '/api/',
    '/methodik/',
    ...tlds.map((t) => `/tld/${t}/`),
  ].flatMap((p) => [p, `/en${p}`]);
  for (const p of paths) write(`${p.slice(1)}index.html`, page(p));
  for (const p of ['/', '/portfolio/']) {
    write(`${p.slice(1)}index.html`, page(p, { body: tldLinksHtml('de', tlds) }));
    write(`en${p}index.html`, page(`/en${p}`, { body: tldLinksHtml('en', tlds) }));
  }
  const names = data.providers.map((p) => p.name);
  write(
    'methodik/index.html',
    page('/methodik/', {
      body: providerTableHtml(PROVIDER_TABLE_HEADERS.de, names) + tldLinksHtml('de', tlds),
    }),
  );
  write(
    'en/methodik/index.html',
    page('/en/methodik/', {
      body: providerTableHtml(PROVIDER_TABLE_HEADERS.en, names) + tldLinksHtml('en', tlds),
    }),
  );
  write('api/v1/index.html', page('/api/v1/', { noindex: true }));
  write('404.html', page('/404.html', { noindex: true, body: '<div lang="en">Not found</div>' }));
  write('sitemap.xml', sitemapXml(sitemapUrls(paths, SITE_ORIGIN), lastmodDates(buildAll(data))));
  write('robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n`);
  for (const cc of new Set(data.providers.map((p) => p.country.toLowerCase()))) {
    write(`flags/${cc}.svg`, '<svg xmlns="http://www.w3.org/2000/svg"/>');
  }
  write('flags/LICENSE.txt', 'MIT\n');
  return { dir, write, remove, tlds };
}
