// The post-build checks of check-build.mjs as functions, so unit tests can call them on a small
// dist (tests/unit/check-build.test.ts). check-build.mjs is the command line around check();
// what is checked is listed there.
// Needs the built @tldcost/core (npm run build:core).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { loadData } from '@tldcost/core/load';
import { responseValidator, validateOpenApi } from './api-validator.mjs';
import { cspFindings } from './check-csp.mjs';
import { checkI18n } from './check-i18n.mjs';
import { lazyChunkFindings } from './check-lazy-chunks.mjs';

const SITE = 'https://tldcost.io';

export function htmlFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.html'))
    .map((d) => join(d.parentPath, d.name));
}

export const SCHEMAS = ['offer', 'provider', 'fx'];
const REPO_SCHEMA = (name) => new URL(`../../schema/${name}.schema.json`, import.meta.url);

/**
 * The OpenAPI document and the served schemas agree with the repository: each served schema is the
 * repository schema with only $id changed to its URL under /api/v1/schema/, the schema name enum
 * lists exactly the served files, and the external $refs are exactly the served schema URLs.
 */
export function contractFindings(
  openapi,
  served,
  files,
  repo = (n) => JSON.parse(readFileSync(REPO_SCHEMA(n), 'utf8')),
) {
  const out = [];
  const names = openapi.paths?.['/schema/{name}.schema.json']?.get?.parameters?.[0]?.schema?.enum;
  const servedNames = files
    .filter((f) => f.endsWith('.schema.json'))
    .map((f) => f.slice(0, -'.schema.json'.length))
    .sort();
  if (!isDeepStrictEqual([...(names ?? [])].sort(), servedNames))
    out.push(`openapi.json: schema names ${names} != served files ${servedNames}`);
  const refs = new Set();
  JSON.stringify(openapi, (k, v) => {
    if (k === '$ref' && typeof v === 'string' && !v.startsWith('#')) refs.add(v);
    return v;
  });
  const urls = SCHEMAS.map((n) => `${SITE}/api/v1/schema/${n}.schema.json`);
  for (const [i, n] of SCHEMAS.entries()) {
    const own = repo(n);
    if (served[i].$id !== urls[i])
      out.push(`schema/${n}.schema.json: $id ${served[i].$id}, expected ${urls[i]}`);
    if (!isDeepStrictEqual({ ...served[i], $id: own.$id }, own))
      out.push(
        `schema/${n}.schema.json: differs from schema/${n}.schema.json in the repository (other than $id)`,
      );
    if (!refs.has(urls[i])) out.push(`openapi.json: no $ref to ${urls[i]}`);
  }
  for (const r of refs)
    if (!urls.includes(r)) out.push(`openapi.json: $ref ${r} is not a served schema`);
  return out;
}

export function check(distArg, dataArg) {
  const dist = resolve(distArg);
  const errors = [];
  const fail = (msg) => errors.push(msg);
  const api = join(dist, 'api', 'v1');
  const read = (rel) => JSON.parse(readFileSync(join(api, rel), 'utf8'));

  const openapi = read('openapi.json');
  for (const e of validateOpenApi(openapi)) fail(`openapi.json: ${e}`);
  const schemas = SCHEMAS.map((n) => read(`schema/${n}.schema.json`));
  for (const e of contractFindings(openapi, schemas, readdirSync(join(api, 'schema')))) fail(e);
  // A $ref that does not resolve (e.g. to a schema that is not served) makes ajv throw when a
  // response schema is first compiled: report it once instead of stopping the whole check.
  const compiled = responseValidator(openapi, schemas);
  let compileError = false;
  const validate = (component, body) => {
    if (compileError) return [];
    try {
      return compiled(component, body);
    } catch (err) {
      compileError = true;
      fail(`openapi.json: response schemas do not compile: ${err.message}`);
      return [];
    }
  };

  const all = read('all.json');
  for (const e of validate('AllResponse', all)) fail(`all.json: ${e}`);
  const tlds = read('tlds.json');
  for (const e of validate('TldsResponse', tlds)) fail(`tlds.json: ${e}`);

  const data = loadData(resolve(dataArg));
  for (const key of ['providers', 'offers', 'fx']) {
    if (!isDeepStrictEqual(all[key], data[key])) fail(`all.json: ${key} differs from ${dataArg}`);
  }

  for (const country of [...new Set(data.providers.map((p) => p.country))].sort()) {
    const flag = join(dist, 'flags', `${country.toLowerCase()}.svg`);
    if (!existsSync(flag)) {
      fail(
        `flags/${country.toLowerCase()}.svg missing for provider country ${country}: copy it from flag-icons (flags/4x3/) into site/public/flags/`,
      );
    }
  }
  if (!existsSync(join(dist, 'flags', 'LICENSE.txt')))
    fail('flags/LICENSE.txt missing (MIT notice of flag-icons)');

  const expected = [...new Set(data.offers.map((o) => o.tld))].sort();
  const files = readdirSync(join(api, 'offers'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -'.json'.length))
    .sort();
  checkI18n(dist, htmlFiles(dist), expected, fail);

  const pages = existsSync(join(dist, 'tld'))
    ? readdirSync(join(dist, 'tld')).filter((t) => existsSync(join(dist, 'tld', t, 'index.html')))
    : [];
  if (!isDeepStrictEqual(files, expected))
    fail(`offers/*.json: ${files} != TLDs in data ${expected}`);
  if (!isDeepStrictEqual(pages.sort(), expected))
    fail(`tld/*/: ${pages} != TLDs in data ${expected}`);
  if (!isDeepStrictEqual(tlds.tlds.map((t) => t.tld).sort(), expected)) fail('tlds.json: TLD list');
  const tldEnum = openapi.paths?.['/offers/{tld}.json']?.get?.parameters?.[0]?.schema?.enum;
  if (!isDeepStrictEqual([...(tldEnum ?? [])].sort(), expected))
    fail(`openapi.json: tld enum ${tldEnum} != TLDs in data ${expected}`);
  for (const tld of files) {
    const doc = read(`offers/${tld}.json`);
    for (const e of validate('TldResponse', doc)) fail(`offers/${tld}.json: ${e}`);
    if (doc.tld !== tld) fail(`offers/${tld}.json: tld is ${doc.tld}`);
    if (doc.data_version !== all.data_version) fail(`offers/${tld}.json: data_version`);
  }

  const sitemap = readFileSync(join(dist, 'sitemap.xml'), 'utf8');
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]).sort();
  const htmlPages = htmlFiles(dist)
    .map((f) => relative(dist, f).split(sep).join('/'))
    .filter((p) => p !== '404.html' && p !== 'api/v1/index.html')
    .map((p) => `${SITE}/${p.replace(/index\.html$/, '')}`)
    .sort();
  if (!isDeepStrictEqual(locs, htmlPages)) {
    fail(`sitemap.xml: ${JSON.stringify(locs)} != pages ${JSON.stringify(htmlPages)}`);
  }
  if (!existsSync(join(dist, '404.html'))) fail('404.html missing');
  if (!existsSync(join(api, 'index.html'))) fail('api/v1/index.html missing');
  for (const f of htmlFiles(dist)) {
    for (const e of cspFindings(readFileSync(f, 'utf8'))) {
      fail(`${relative(dist, f)}: ${e} (blocked by the CSP, script-src/style-src 'self' only)`);
    }
  }
  for (const e of lazyChunkFindings(dist)) fail(e);
  const robots = readFileSync(join(dist, 'robots.txt'), 'utf8');
  if (!robots.includes(`Sitemap: ${SITE}/sitemap.xml`)) fail('robots.txt: no Sitemap line');

  return {
    errors,
    summary: `${files.length} TLD files, ${pages.length} TLD pages, ${locs.length} sitemap URLs`,
  };
}
