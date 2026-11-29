// Hardening of the foreign-assets gate (tests/check-no-foreign-assets.mjs) against inputs no real
// build produces, so that a broken or hostile file can never stall CI:
// - many tag openings without a closing ">" (e.g. '<script ' x 64000 in a bundle): a tag pattern
//   that may run to the end of the file from every opening is quadratic;
// - a very long list of findings must reach stderr in full before the process ends.
// It also pins how HTML attributes are read (an apostrophe in an unquoted value) and how
// "@importurl(" is judged. Each case runs the gate as a child process.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const SCRIPT = resolve(import.meta.dirname, '../check-no-foreign-assets.mjs');

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function dist(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'tldcost-foreign-hard-'));
  dirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

/** Wall time of one gate run in ms; a runaway regex hits the timeout and fails the test. */
function time(files: Record<string, string>): number {
  const dir = dist(files);
  const t = performance.now();
  try {
    execFileSync(process.execPath, [SCRIPT, dir], { stdio: 'ignore', timeout: 10_000 });
  } catch (e) {
    // exit 1 (findings) is fine here; only a timeout or a crash is not
    if ((e as { status?: number | null }).status !== 1) throw e;
  }
  return performance.now() - t;
}

describe('check-no-foreign-assets hardening', () => {
  // One opening per pattern that reads on until it finds its end: the tag rules (src=, SVG href,
  // <base>, <link>), an unclosed quoted value, inline <script> elements, and import/export
  // clauses. 64000 of them without the end must not make the gate quadratic.
  it.each([
    ['a.js', '"<img '],
    ['a.js', '<script '],
    ['a.js', '<link '],
    ['a.js', '<base '],
    ['a.js', '<use '],
    ['a.js', '<image '],
    ['a.js', '<source '],
    ['index.html', '<img a="'],
    ['index.html', '<script>'],
    ['index.html', '<img '],
    ['index.html', '<link '],
    ['icons/a.svg', '<use '],
    ['a.js', 'import '],
    ['a.js', 'export '],
  ])('stays fast on 64000 times %s %j without its end', (path, open) => {
    const idle = time({ [path]: open });
    const long = time({ [path]: open.repeat(64_000) });
    expect(long - idle).toBeLessThan(1000);
  });

  it('reads inline scripts like a browser: a "<script" inside one is text', () => {
    const run = (html: string) =>
      spawnSync(process.execPath, [SCRIPT, dist({ 'index.html': html })], { encoding: 'utf8' })
        .status;
    // the import after a "<script" string still belongs to the first element
    expect(run('<script>const s = "<script>"; import("//cdn.example/a.js");</script>')).toBe(1);
    expect(run('<script>import("//cdn.example/a.js"); const s = "<script>";</script>')).toBe(1);
    // two elements; the second one has the foreign import
    expect(
      run('<script>a()</script><p>x</p><script>import("https://cdn.example/b.js")</script>'),
    ).toBe(1);
    // own imports only, and an import-like text outside any script element
    expect(run('<script>import("/_astro/a.js")</script><p>import("//cdn.example/x.js")</p>')).toBe(
      0,
    );
  });

  it('keeps reading import and export clauses that follow each other', () => {
    const run = (js: string) =>
      spawnSync(process.execPath, [SCRIPT, dist({ 'a.mjs': js })], { encoding: 'utf8' }).status;
    expect(run('import a from"/a.js";import{b}from"https://cdn.example/b.js"')).toBe(1);
    expect(run('export{a}from"/a.js";export*from"//cdn.example/c.js"')).toBe(1);
    expect(run('import a from"/a.js";import{b}from"/b.js";export{c}from"/c.js"')).toBe(0);
  });

  // HTML and SVG attributes are read like the browser reads them: an apostrophe in an unquoted
  // value is text (the patterns took it for the start of a quoted value and missed the src after
  // it), a ">" in a quoted value does not end the tag, and a tag inside a value is still reported.
  it.each([
    ['index.html', "<img alt=it's src=//cdn.example/a.png>"],
    ['index.html', "<link title=it's rel=icon href=//cdn.example/i.ico>"],
    ['index.html', "<base target=it's href=https://cdn.example/>"],
    ['icons/a.svg', "<svg><use class=it's xlink:href=//cdn.example/s.svg#i /></svg>"],
    ['index.html', '<img alt="x > y" src=//cdn.example/a.png>'],
    ['index.html', '<div title="<img src=//cdn.example/a.png>"></div>'],
    ['index.html', '<img alt=a data-src=//cdn.example/a.png>'],
  ])('reports %s %s', (path, html) => {
    expect(spawnSync(process.execPath, [SCRIPT, dist({ [path]: html })]).status).toBe(1);
  });

  it.each([
    ['index.html', "<img alt=it's src=/a.png>"],
    ['index.html', "<link title=it's rel=icon href=/i.ico>"],
    ['index.html', '<img alt="src=//cdn.example/a.png" src="/a.png">'],
    ['index.html', "<p>it's <a href=//cdn.example/>a link</a></p>"],
  ])('passes %s %s', (path, html) => {
    expect(spawnSync(process.execPath, [SCRIPT, dist({ [path]: html })]).status).toBe(0);
  });

  // Tags inside attribute values: quoted values are read again (depth at most two), unquoted ones
  // get the tag patterns once, so a long chain of unquoted values cannot nest deeper.
  it('reads a chain of 20000 unquoted values with "<" fast and without a stack overflow', () => {
    const chain = '<x a=' + '<y/b='.repeat(20_000);
    const r = spawnSync(process.execPath, [SCRIPT, dist({ 'index.html': chain })], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
    const idle = time({ 'index.html': '<x a=' });
    const long = time({ 'index.html': chain });
    expect(long - idle).toBeLessThan(1000);
  });

  it.each([
    ['index.html', '<x a=<y/b=<img/src=//cdn.example/a.png>'],
    ['index.html', '<a title="<b title=\'<img src=//cdn.example/a.png>\'>">x</a>'],
    // an inline script without </script> runs to the end of the file
    ['index.html', '<p>x</p><script>import("//cdn.example/a.js")'],
  ])('reports a tag or import in an unusual place: %s %s', (path, html) => {
    expect(spawnSync(process.execPath, [SCRIPT, dist({ [path]: html })]).status).toBe(1);
  });

  it.each([
    ['index.html', '<p>x</p><script>import("/_astro/a.js")'],
    // no src attribute here: x-src=//… is the unquoted value of alt (the browser loads nothing)
    ['index.html', '<img alt=x-src=//cdn.example/a.png>'],
  ])('passes %s %s', (path, html) => {
    expect(spawnSync(process.execPath, [SCRIPT, dist({ [path]: html })]).status).toBe(0);
  });

  it('prints every finding of a long list before it exits', () => {
    const n = 20_000;
    const dir = dist({
      'index.html': Array.from(
        { length: n },
        (_, i) => `<script src="https://cdn${i}.example/a.js"></script>`,
      ).join('\n'),
    });
    const r = spawnSync(process.execPath, [SCRIPT, dir], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 30_000,
    });
    expect(r.status).toBe(1);
    const lines = r.stderr.split('\n').filter((l) => l.startsWith('  - '));
    expect(lines).toHaveLength(n);
    // each finding is cut to 120 characters; the last one must still be there in full form
    expect(lines.at(-1)).toMatch(/index\.html: <script src="https:\/\/$/);
  });

  it('"@importurl(" with a foreign URL is reported (by the url() rule)', () => {
    // "@importurl(...)" is no valid @import (CSS needs white space or a string after @import), so a
    // browser loads nothing from it; the gate still reports the url(...) in it. Stricter than
    // needed and harmless: no build writes it.
    const dir = dist({ '_astro/a.css': '@importurl(//cdn.example/a.css);' });
    const r = spawnSync(process.execPath, [SCRIPT, dir], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('url(//');
    const own = dist({ '_astro/a.css': '@importurl(/a.css);' });
    expect(spawnSync(process.execPath, [SCRIPT, own], { encoding: 'utf8' }).status).toBe(0);
  });
});
