// The build hook of integrations/externalize-inline.mjs (csp.test.ts covers the HTML rewrite
// externalizeInline itself): file names carry the content hash, equal blocks are written once,
// URLs honour config.base and config.build.assets, and pages without inline code stay untouched.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import externalizeInlineIntegration from '../../integrations/externalize-inline.mjs';

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** Runs both hooks on a fresh build output; returns the dir and the logged lines. */
function build(files: Record<string, string>, base: string, assets = '_astro') {
  const dir = mkdtempSync(join(tmpdir(), 'tldcost-ext-'));
  dirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const logs: string[] = [];
  const { hooks } = externalizeInlineIntegration();
  hooks['astro:config:done']({ config: { base, build: { assets } } });
  hooks['astro:build:done']({
    dir: pathToFileURL(`${dir}/`),
    logger: { info: (m: string) => logs.push(m) },
  });
  return { dir, logs, read: (p: string) => readFileSync(join(dir, p), 'utf8') };
}

describe('externalize-inline build hook', () => {
  it('writes each block once under a content-hash name and rewrites every page', () => {
    const js = 'island()';
    const css = 'astro-island{display:contents}';
    const page = `<head><style>${css}</style></head><body><script>${js}</script></body>`;
    const { dir, logs, read } = build(
      { 'index.html': page, 'en/index.html': page, 'tld/de/index.html': page },
      '/',
    );
    expect(readdirSync(join(dir, '_astro')).sort()).toEqual(
      [`inline.${hash(css)}.css`, `inline.${hash(js)}.js`].sort(),
    );
    expect(read(`_astro/inline.${hash(js)}.js`)).toBe(js);
    expect(read(`_astro/inline.${hash(css)}.css`)).toBe(css);
    const expected =
      `<head><link rel="stylesheet" href="/_astro/inline.${hash(css)}.css"></head>` +
      `<body><script src="/_astro/inline.${hash(js)}.js"></script></body>`;
    for (const p of ['index.html', 'en/index.html', 'tld/de/index.html']) {
      expect(read(p)).toBe(expected);
    }
    expect(logs).toEqual(['2 inline block(s) moved to files, 3 page(s) changed']);
  });

  it('prefixes URLs with a base without trailing slash and a custom assets dir', () => {
    const { read } = build({ 'index.html': '<script>a()</script>' }, '/preview', 'assets');
    expect(read('index.html')).toBe(
      `<script src="/preview/assets/inline.${hash('a()')}.js"></script>`,
    );
    expect(read(`assets/inline.${hash('a()')}.js`)).toBe('a()');
  });

  it('leaves pages without inline code and non-HTML files alone', () => {
    const clean = '<script src="/x.js"></script><script type="application/ld+json">{}</script>';
    const { dir, logs, read } = build(
      { 'index.html': clean, 'robots.txt': '<script>no()</script>' },
      '/',
    );
    expect(read('index.html')).toBe(clean);
    expect(read('robots.txt')).toBe('<script>no()</script>');
    expect(readdirSync(join(dir, '_astro'))).toEqual([]);
    expect(logs).toEqual(['0 inline block(s) moved to files, 0 page(s) changed']);
  });

  it('fails the build on a <style> it cannot carry over', () => {
    expect(() => build({ 'index.html': '<style nonce="x">a{}</style>' }, '/')).toThrow(
      'externalize-inline: unsupported <style nonce="x">',
    );
  });
});
