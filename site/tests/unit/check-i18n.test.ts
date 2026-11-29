// check-i18n.mjs reads source_sha256 from the translations in docs/pages/en/ itself (drift check).
// YAML allows the hash plain, 'single' or "double" quoted; the reader must accept every form the
// content schema accepts (main was red when the English legal pages used single quotes).
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DOCS_PAGES, checkI18n, frontmatterSha256 } from '../check-i18n.mjs';

const HASH = '7a2826a1ccdcea6c158893e35946f57a3ab3a7311db9e37e51f2d6e820bbc1a9';
const page = (line: string) =>
  `---\ntitle: Legal notice\nslug: impressum\nlang: en\n${line}\n---\n`;

describe('frontmatterSha256', () => {
  it('reads the hash plain, single and double quoted', () => {
    expect(frontmatterSha256(page(`source_sha256: ${HASH}`))).toBe(HASH);
    expect(frontmatterSha256(page(`source_sha256: '${HASH}'`))).toBe(HASH);
    expect(frontmatterSha256(page(`source_sha256: "${HASH}"`))).toBe(HASH);
    expect(frontmatterSha256(page(`source_sha256:   "${HASH}"  `))).toBe(HASH);
  });

  it('rejects mixed quotes, a short hash, upper case and a missing field', () => {
    expect(frontmatterSha256(page(`source_sha256: '${HASH}"`))).toBeUndefined();
    expect(frontmatterSha256(page(`source_sha256: "${HASH.slice(1)}"`))).toBeUndefined();
    expect(frontmatterSha256(page(`source_sha256: "${HASH.toUpperCase()}"`))).toBeUndefined();
    expect(frontmatterSha256(page('title2: x'))).toBeUndefined();
  });

  it('every committed translation has a readable hash', () => {
    const files = readdirSync(join(DOCS_PAGES, 'en')).filter((f) => f.endsWith('.md'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      expect(frontmatterSha256(readFileSync(join(DOCS_PAGES, 'en', f), 'utf8')), f).toMatch(
        /^[0-9a-f]{64}$/,
      );
    }
  });
});

describe('German UI words on English pages', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  /** German UI words checkI18n reports for one page at `path` with the given body. */
  function germanWords(path: string, body: string): string[] {
    const dist = mkdtempSync(join(tmpdir(), 'tldcost-i18n-'));
    dirs.push(dist);
    const file = join(dist, ...path.split('/').filter(Boolean), 'index.html');
    mkdirSync(join(file, '..'), { recursive: true });
    const lang = path.startsWith('/en/') ? 'en' : 'de';
    writeFileSync(file, `<html lang="${lang}"><head></head><body>${body}</body></html>`);
    const fails: string[] = [];
    checkI18n(dist, [file], [], (m: string) => fails.push(m), DOCS_PAGES);
    return fails.filter((m) => m.includes('German UI text'));
  }

  it('reports a German region name on an English page', () => {
    const r = germanWords(
      '/en/methodik/',
      '<div role="region" aria-label="Tabelle: Prices"></div>',
    );
    expect(r).toEqual(['/en/methodik/: German UI text outside lang="de": Tabelle']);
  });

  it('accepts the English name, German pages and text marked lang="de"', () => {
    expect(germanWords('/en/methodik/', '<div role="region" aria-label="Prices"></div>')).toEqual(
      [],
    );
    expect(
      germanWords('/methodik/', '<div role="region" aria-label="Tabelle: Preise"></div>'),
    ).toEqual([]);
    expect(germanWords('/en/methodik/', '<p>Quote: <span lang="de">Tabelle</span></p>')).toEqual(
      [],
    );
  });
});
