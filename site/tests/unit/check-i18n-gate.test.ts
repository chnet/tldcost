// checkI18n (tests/check-i18n.mjs), the English-version gate check-build.mjs runs on every dist:
// CI only ever feeds it a correct build. These cases build a small dist that passes, then break one
// rule at a time and expect exactly that finding.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { sourceSha256 } from '../../src/lib/translation';
import { checkI18n } from '../check-i18n.mjs';

const SITE = 'https://tldcost.io';
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

interface PageOptions {
  lang?: string;
  noindex?: boolean;
  canonical?: string[];
  /** "<hreflang> <url>" entries; default: the de/en/x-default set of the page pair */
  alternates?: string[];
  nav?: boolean;
  drift?: boolean;
  body?: string;
}

/** One built page as the Layout writes it (only the parts checkI18n reads). */
function page(path: string, o: PageOptions = {}): string {
  const en = path.startsWith('/en/');
  const de = en ? path.slice(3) : path;
  const enPath = en ? path : `/en${path}`;
  const canonical = o.noindex ? [] : (o.canonical ?? [`${SITE}${path}`]);
  const alternates = o.noindex
    ? []
    : (o.alternates ?? [`de ${SITE}${de}`, `en ${SITE}${enPath}`, `x-default ${SITE}${de}`]);
  const nav =
    (o.nav ?? true)
      ? `<nav class="tc-nav"><a href="${en ? '/en/api/' : '/api/'}">API</a></nav>`
      : '';
  return (
    `<!doctype html><html lang="${o.lang ?? (en ? 'en' : 'de')}"><head>` +
    (o.noindex ? '<meta name="robots" content="noindex">' : '') +
    canonical.map((c) => `<link rel="canonical" href="${c}">`).join('') +
    alternates
      .map((a) => {
        const [h, u] = a.split(' ');
        return `<link rel="alternate" hreflang="${h}" href="${u}">`;
      })
      .join('') +
    `</head><body>${nav}${o.drift ? '<p class="tc-drift">outdated</p>' : ''}${o.body ?? '<p>Prices</p>'}</body></html>`
  );
}

/** A dist that passes: home, portfolio, TLD de and the API page in both languages, plus noindex pages. */
function validPages(): Record<string, string> {
  const pages: Record<string, string> = {};
  for (const p of ['/', '/portfolio/', '/tld/de/', '/api/']) {
    pages[p] = page(p);
    pages[`/en${p}`] = page(`/en${p}`);
  }
  pages['/api/v1/'] = page('/api/v1/', { noindex: true });
  pages['/404.html'] = page('/404.html', { noindex: true, body: '<div lang="en">Not found</div>' });
  return pages;
}

const fileOf = (path: string) => (path.endsWith('/') ? `${path}index.html` : path).slice(1);

/** Writes the pages, runs checkI18n and returns its findings. */
function run(
  pages: Record<string, string | undefined>,
  opts: { tlds?: string[]; docs?: Record<string, string> } = {},
): string[] {
  const dist = tempDir('tldcost-i18n-dist-');
  const files: string[] = [];
  for (const [path, html] of Object.entries(pages)) {
    if (html === undefined) continue;
    const file = join(dist, fileOf(path));
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, html);
    files.push(file);
  }
  const docs = tempDir('tldcost-i18n-docs-');
  mkdirSync(join(docs, 'en'));
  for (const [name, text] of Object.entries(opts.docs ?? {})) writeFileSync(join(docs, name), text);
  const findings: string[] = [];
  checkI18n(dist, files, opts.tlds ?? ['de'], (m: string) => findings.push(m), docs);
  return findings;
}

describe('checkI18n', () => {
  it('passes a correct dist', () => {
    expect(run(validPages())).toEqual([]);
  });

  it('needs home, portfolio and every TLD page in both languages', () => {
    const findings = run({ ...validPages(), '/en/tld/de/': undefined });
    expect(findings).toContain('/en/tld/de/: missing (needed in both languages)');
    expect(run(validPages(), { tlds: ['de', 'com'] })).toEqual([
      '/tld/com/: missing (needed in both languages)',
      '/en/tld/com/: missing (needed in both languages)',
    ]);
  });

  it('checks <html lang> against the path', () => {
    expect(
      run({ ...validPages(), '/en/portfolio/': page('/en/portfolio/', { lang: 'de' }) }),
    ).toEqual(['/en/portfolio/: <html lang="de">']);
  });

  it('allows noindex only on the 404 page and the API index, and requires it there', () => {
    expect(run({ ...validPages(), '/tld/de/': page('/tld/de/', { noindex: true }) })).toContain(
      '/tld/de/: noindex is true',
    );
    expect(run({ ...validPages(), '/api/v1/': page('/api/v1/', { alternates: [] }) })).toContain(
      '/api/v1/: noindex is false',
    );
  });

  it('requires one canonical link to the page itself', () => {
    expect(run({ ...validPages(), '/en/': page('/en/', { canonical: [`${SITE}/`] }) })).toEqual([
      `/en/: canonical ["${SITE}/"] is not the page itself`,
    ]);
    expect(run({ ...validPages(), '/': page('/', { canonical: [] }) })).toEqual([
      '/: canonical [] is not the page itself',
    ]);
  });

  it('requires a German twin for every English page and hreflang only on page pairs', () => {
    const findings = run({ ...validPages(), '/en/extra/': page('/en/extra/') });
    expect(findings).toContain('/en/extra/: no German page /extra/');
    expect(findings).toContain(
      `/en/extra/: hreflang ${JSON.stringify(['de https://tldcost.io/extra/', 'en https://tldcost.io/en/extra/', 'x-default https://tldcost.io/extra/'])}, want []`,
    );
    expect(run({ ...validPages(), '/extra/': page('/extra/', { alternates: [] }) })).toEqual([]);
  });

  it('requires the full de, en, x-default set on both sides', () => {
    const noDefault = [`de ${SITE}/portfolio/`, `en ${SITE}/en/portfolio/`];
    expect(
      run({ ...validPages(), '/portfolio/': page('/portfolio/', { alternates: noDefault }) }),
    ).toEqual([
      `/portfolio/: hreflang ${JSON.stringify(noDefault)}, want ${JSON.stringify([`de ${SITE}/portfolio/`, `en ${SITE}/en/portfolio/`, `x-default ${SITE}/portfolio/`])}`,
    ]);
  });

  it('requires the English header to link /en/api/', () => {
    expect(run({ ...validPages(), '/en/': page('/en/', { nav: false }) })).toEqual([
      '/en/: header does not link the English API page /en/api/',
    ]);
  });

  it('finds German UI words on English pages, outside lang="de", scripts and island props', () => {
    const body = (s: string) => ({
      ...validPages(),
      '/en/portfolio/': page('/en/portfolio/', { body: s }),
    });
    expect(run(body('<p>Anbieter and Preise</p>'))).toEqual([
      '/en/portfolio/: German UI text outside lang="de": Anbieter, Preise',
    ]);
    expect(run(body('<button aria-label="Spalten">x</button>'))).toEqual([
      '/en/portfolio/: German UI text outside lang="de": Spalten',
    ]);
    expect(run(body('<p>Note: <span lang="de">Preise inkl. Umsatzsteuer</span></p>'))).toEqual([]);
    expect(
      run(
        body(
          '<script>const a = "Anbieter";</script><astro-island props="{&quot;x&quot;:&quot;Anbieter&quot;}"></astro-island>',
        ),
      ),
    ).toEqual([]);
    // German pages may use the words
    expect(
      run({ ...validPages(), '/portfolio/': page('/portfolio/', { body: '<p>Anbieter</p>' }) }),
    ).toEqual([]);
  });

  it('requires /en/api/ and an English part on the 404 page', () => {
    const pages = validPages();
    delete pages['/en/api/'];
    expect(run(pages)).toEqual([
      '/api/: hreflang ' +
        JSON.stringify([`de ${SITE}/api/`, `en ${SITE}/en/api/`, `x-default ${SITE}/api/`]) +
        ', want []',
      '/en/api/: missing (the API documentation in English)',
    ]);
    expect(run({ ...validPages(), '/404.html': page('/404.html', { noindex: true }) })).toEqual([
      '404.html: no English part (lang="en")',
    ]);
    expect(run({ ...validPages(), '/404.html': undefined })).toEqual([]);
  });

  describe('translation drift note', () => {
    const german = '# Methodik\n\nText.\n';
    const docs = (sha: string | null) => ({
      'methodik.md': german,
      [join('en', 'methodik.md')]:
        sha === null
          ? '---\ntitle: Method\n---\n'
          : `---\ntitle: Method\nsource_sha256: ${sha}\n---\n`,
    });
    const pages = (drift: boolean) => ({
      ...validPages(),
      '/methodik/': page('/methodik/'),
      '/en/methodik/': page('/en/methodik/', { drift }),
    });

    it('passes when the note matches the state of the translation', () => {
      expect(run(pages(false), { docs: docs(sourceSha256(german)) })).toEqual([]);
      expect(run(pages(true), { docs: docs('0'.repeat(64)) })).toEqual([]);
    });

    it('fails on a missing note, a wrong note and a missing hash', () => {
      expect(run(pages(false), { docs: docs('0'.repeat(64)) })).toEqual([
        '/en/methodik/: the German file changed since the translation, no drift note',
      ]);
      expect(run(pages(true), { docs: docs(sourceSha256(german)) })).toEqual([
        '/en/methodik/: drift note shown, but the translation matches the German file',
      ]);
      expect(run(pages(false), { docs: docs(null) })).toEqual([
        '/en/methodik/: docs/pages/en/methodik.md has no source_sha256',
      ]);
    });
  });
});
