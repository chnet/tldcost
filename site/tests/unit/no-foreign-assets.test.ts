// Datenschutz gate tests/check-no-foreign-assets.mjs: CI runs it on the real build, which is clean,
// so only the "no findings" path ever runs there. These cases prove that every rule finds what it
// is meant to find, and that plain links, canonical/alternate and same-origin assets stay allowed.
// The <link> rel-token rule (a foreign href only with canonical/alternate), the SVG
// <image>/<use>/<script>/<feImage> rule, the <base href> rule and URLs with leading white space or
// backslashes close forms the gate once let through; their cases show both sides. So do character
// references in markup (&#104;ttps:, &sol;&sol;), a ">" inside an attribute value, and module
// imports from another origin in scripts.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const SCRIPT = resolve(import.meta.dirname, '../check-no-foreign-assets.mjs');

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A build output with the given files (paths relative to dist). */
function dist(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'tldcost-foreign-'));
  dirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

/** Runs the gate on one dist dir; returns its exit code and output (stdout or stderr). */
function check(files: Record<string, string>): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, dist(files)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status: number; stderr: string };
    return { code: err.status, out: err.stderr };
  }
}

describe('check-no-foreign-assets', () => {
  it('accepts plain links, canonical, alternate and same-origin assets', () => {
    const r = check({
      'index.html':
        '<a href="https://example.org/">x</a>' +
        '<link rel="canonical" href="https://tldcost.io/">' +
        '<link rel="alternate" hreflang="en" href="https://tldcost.io/en/">' +
        '<link rel="stylesheet" href="/_astro/a.css">' +
        '<script src="/_astro/a.js"></script><img src="/flags/de.svg" alt="">',
      '_astro/a.css': '@font-face{src:url(/fonts/a.woff2)}',
    });
    expect(r).toEqual({ code: 0, out: expect.stringContaining('No foreign-origin assets') });
  });

  it.each([
    ['script src', '<script src="https://cdn.example/x.js"></script>'],
    ['protocol-relative img src', '<img src="//cdn.example/x.png" alt="">'],
    ['unquoted iframe src', '<iframe src=https://example.org/></iframe>'],
    ['upper case tag and scheme', '<SCRIPT SRC="HTTPS://cdn.example/x.js"></SCRIPT>'],
    ['stylesheet link', '<link rel="stylesheet" href="https://fonts.example/css">'],
    ['href before rel', '<link href="https://fonts.example/x.woff2" rel="preload" as="font">'],
    ['preconnect link', '<link rel="preconnect" href="https://fonts.example">'],
    ['srcset', '<img src="/a.png" srcset="https://cdn.example/a2.png 2x" alt="">'],
    ['video poster', '<video poster="https://cdn.example/p.jpg"></video>'],
    ['object data', '<object data="https://example.org/x.pdf"></object>'],
    ['inline style url()', '<div style="background:url(\'https://cdn.example/b.png\')"></div>'],
  ])('finds %s in HTML', (_name, html) => {
    const r = check({ 'sub/page/index.html': html });
    expect(r.code).toBe(1);
    expect(r.out).toContain('Foreign-origin assets found');
    expect(r.out).toContain(join('sub', 'page', 'index.html'));
  });

  it.each([
    ['url()', '_astro/a.css', 'body{background:url("https://cdn.example/b.png")}'],
    ['@import string', '_astro/b.css', '@import "https://fonts.example/css";'],
    ['@import url()', '_astro/c.css', '@import url(https://fonts.example/css);'],
    ['url() in a script', '_astro/d.js', 'const s="url(//cdn.example/x.png)";'],
    ['url() in a module', '_astro/e.mjs', 'export const s="url(https://cdn.example/x.png)";'],
    [
      'url() in an SVG',
      'flags/x.svg',
      '<svg><style>rect{fill:url(https://cdn.example/p.svg#g)}</style></svg>',
    ],
  ])('finds %s in %s', (_name, path, text) => {
    const r = check({ [path]: text });
    expect(r.code).toBe(1);
    expect(r.out).toContain(path.split('/').at(-1));
  });

  // <link> with a foreign href: allowed only when every rel token is canonical or alternate.
  const LOADING = [
    'icon',
    'apple-touch-icon',
    'manifest',
    'preload',
    'prefetch',
    'modulepreload',
    'stylesheet',
  ];
  const NON_LOADING = ['canonical', 'alternate'];
  // no loading of their own, but the site needs none of them with a foreign href: they count too
  const OTHER = ['author', 'license', 'me', 'help', 'search', 'next', 'prev'];
  const link = (rel: string, href: string) => `<link rel="${rel}" href="${href}">`;

  describe('<link> rel tokens', () => {
    it.each([
      ...LOADING.map((t) => link(t, 'https://cdn.example/a')),
      ...LOADING.map((t) => link(`alternate ${t}`, 'https://cdn.example/a')),
      link('icon alternate', '//cdn.example/a'),
      link('canonical preload', 'https://cdn.example/a'),
      link('dns-prefetch', 'https://cdn.example'),
      ...OTHER.map((t) => link(t, 'https://example.org/')),
      link('alternate author', 'https://example.org/'),
      link('canonical search', 'https://example.org/'),
      '<link href="https://cdn.example/a.css">',
      '<link rel="" href="https://cdn.example/a">',
      '<link data-rel="canonical" rel="icon" href="https://cdn.example/a.ico">',
      '<link data-rel="canonical" href="https://cdn.example/a.css">',
      "<link rel='Alternate Stylesheet' href=//cdn.example/a.css>",
      '<link rel=icon href=https://cdn.example/a.ico>',
    ])('fails the gate with a foreign href: %s', (html) => {
      const r = check({ 'index.html': html });
      expect(r.code).toBe(1);
      expect(r.out).toContain('index.html: <link');
    });

    it.each([
      ...LOADING.map((t) => link(t, '/_astro/a')),
      ...LOADING.map((t) => link(`alternate ${t}`, 'a/b.css')),
      ...NON_LOADING.map((t) => link(t, 'https://example.org/')),
      link('canonical alternate', 'https://example.org/'),
      ...OTHER.map((t) => link(t, '/about/')),
      link('alternate', 'https://tldcost.io/en/stylesheet/'),
      "<link rel='CANONICAL' href=https://tldcost.io/>",
      '<link rel=alternate hreflang=en href=https://tldcost.io/en/>',
    ])('passes the gate: %s', (html) => {
      expect(check({ 'index.html': html }).code).toBe(0);
    });
  });

  // Each case: the foreign-origin form fails the gate, the same-origin and relative forms pass.
  describe.each([
    {
      pattern: 'SVG <image href>',
      foreign: [
        ['icons/a.svg', '<svg><image href="https://cdn.example/a.png"/></svg>'],
        ['icons/a.svg', '<svg><image width="1" xlink:href="//cdn.example/a.png"/></svg>'],
        ['index.html', '<svg><image href=https://cdn.example/a.png /></svg>'],
      ],
      own: [
        ['icons/a.svg', '<svg><image href="/flags/de.svg"/></svg>'],
        ['icons/a.svg', '<svg><image xlink:href="flags/de.svg"/></svg>'],
        ['icons/a.svg', '<svg><image href="data:image/png;base64,AAAA"/></svg>'],
      ],
    },
    {
      pattern: 'SVG <use href> and <use xlink:href>',
      foreign: [
        ['index.html', '<svg><use href="https://cdn.example/s.svg#i"/></svg>'],
        ['icons/a.svg', '<svg><use xlink:href="https://cdn.example/s.svg#i"/></svg>'],
      ],
      own: [
        ['index.html', '<svg><use href="#i"/></svg>'],
        ['icons/a.svg', '<svg><use xlink:href="/icons.svg#i"/></svg>'],
      ],
    },
    {
      pattern: 'SVG <script href> and <feImage href>',
      foreign: [
        ['icons/a.svg', '<svg><script href="https://cdn.example/a.js"/></svg>'],
        ['icons/a.svg', '<svg><script xlink:href="//cdn.example/a.js"/></svg>'],
        ['index.html', '<svg><filter><feImage href="https://cdn.example/a.png"/></filter></svg>'],
        [
          'icons/a.svg',
          '<svg><filter><feimage xlink:href="https://cdn.example/a.png"/></filter></svg>',
        ],
      ],
      own: [
        ['icons/a.svg', '<svg><script href="/_astro/a.js"/></svg>'],
        ['icons/a.svg', '<svg><script xlink:href="a.js"/></svg>'],
        ['index.html', '<svg><filter><feImage href="#g"/></filter></svg>'],
        ['icons/a.svg', '<svg><filter><feImage xlink:href="/flags/de.svg"/></filter></svg>'],
      ],
    },
    {
      pattern: 'leading white space and backslashes in the URL',
      foreign: [
        ['index.html', '<script src=" https://cdn.example/a.js"></script>'],
        ['index.html', '<img src="\t//cdn.example/a.png" alt="">'],
        ['index.html', '<script src="\\\\cdn.example/a.js"></script>'],
        ['index.html', '<img src="https:\\\\cdn.example/a.png" alt="">'],
        ['index.html', '<img src="/\\cdn.example/a.png" alt="">'],
        ['index.html', '<link rel="icon" href=" \\\\cdn.example/a.ico">'],
        ['_astro/a.css', 'body{background:url( \\\\cdn.example/b.png)}'],
        ['icons/a.svg', '<svg><use href=" //cdn.example/s.svg#i"/></svg>'],
      ],
      own: [
        ['index.html', '<script src=" /_astro/a.js"></script>'],
        ['index.html', '<img src="\\flags\\de.svg" alt="">'],
        ['index.html', '<link rel="icon" href=" /favicon.svg">'],
        ['_astro/a.css', 'body{background:url( /a.png)}'],
      ],
    },
    {
      pattern: 'character references in markup',
      foreign: [
        ['index.html', '<script src="&#104;ttps://cdn.example/x.js"></script>'],
        ['index.html', '<img src="&#x2F;&#x2F;cdn.example/x.png" alt="">'],
        ['index.html', '<img src="&#47&#47cdn.example/x.png" alt="">'],
        ['index.html', '<link rel="stylesheet" href="&sol;&sol;cdn.example/a.css">'],
        ['index.html', '<img src="https&colon;//cdn.example/x.png" alt="">'],
        ['icons/a.svg', '<svg><image href="&#x2f;&#x2f;cdn.example/a.png"/></svg>'],
      ],
      own: [
        ['index.html', '<img src="&#47;flags&#47;de.svg" alt="">'],
        ['index.html', '<p>&lt;script src=&quot;https://cdn.example/x.js&quot;&gt;</p>'],
        ['index.html', '<p>&#60;script src=&#34;https://cdn.example/x.js&#34;&#62;</p>'],
        ['index.html', '<a href="&#104;ttps://example.org/">x</a>'],
      ],
    },
    {
      pattern: '">" inside an attribute value',
      foreign: [
        ['index.html', '<link title="a>b" rel="stylesheet" href="https://cdn.example/a.css">'],
        ['index.html', '<img alt=\'x > y\' src="https://cdn.example/x.png">'],
        ['index.html', '<script data-x=">" src="//cdn.example/x.js"></script>'],
        ['index.html', '<head><base target="a>b" href="https://cdn.example/"></head>'],
      ],
      own: [
        ['index.html', '<link title="a>b" rel="canonical" href="https://tldcost.io/">'],
        ['index.html', '<img alt="src=https://cdn.example/x.png" src="/a.png">'],
      ],
    },
    {
      pattern: 'module imports from another origin',
      foreign: [
        ['_astro/a.mjs', 'import x from "https://cdn.example/m.js";'],
        ['_astro/b.js', 'import "//cdn.example/m.js";'],
        ['_astro/c.js', 'const m = import("https://cdn.example/m.js");'],
        ['_astro/d.mjs', "export * from 'https://cdn.example/m.js';"],
        ['_astro/e.mjs', 'import{a,b}from"https://cdn.example/m.js"'],
        ['index.html', '<script type="module">import "https://cdn.example/m.js";</script>'],
      ],
      own: [
        ['_astro/a.mjs', 'import x from "./b.js"; import("/_astro/c.js");'],
        ['_astro/b.js', 'const u = "https://tldcost.io/api/v1/";'],
        ['index.html', '<p>import x from "https://cdn.example/m.js"</p>'],
      ],
    },
    {
      pattern: '<base href>',
      foreign: [
        ['index.html', '<head><base href="https://cdn.example/"></head>'],
        ['index.html', '<head><base target="_blank" href=//cdn.example/></head>'],
      ],
      own: [
        ['index.html', '<head><base href="/"></head>'],
        ['index.html', '<head><base target="_blank"></head>'],
      ],
    },
    {
      pattern: 'CSS image-set() with plain strings',
      foreign: [
        ['_astro/a.css', 'h1{background-image:image-set("https://cdn.example/a.png" 1x)}'],
        ['_astro/b.css', "h1{background-image:image-set('/a.png' 1x, '//cdn.example/b.png' 2x)}"],
        [
          '_astro/c.css',
          'h1{background-image:-webkit-image-set("/a.png" 1x,"https://cdn.example/b.png" 2x)}',
        ],
        [
          '_astro/d.css',
          'h1{background-image:image-set(url(/a.png) type("image/avif") 1x, "https://cdn.example/b.png" 2x)}',
        ],
        ['_astro/e.css', 'h1{background-image:IMAGE-SET( " \\\\cdn.example/a.png" 1x)}'],
        [
          'index.html',
          '<div style="background:image-set(\'https://cdn.example/a.png\' 1x)"></div>',
        ],
        ['_astro/f.js', 'const s="image-set(\'https://cdn.example/a.png\' 1x)";'],
      ],
      own: [
        ['_astro/a.css', 'h1{background-image:image-set("/a.png" 1x, "/b.png" 2x)}'],
        ['_astro/b.css', 'h1{background-image:image-set(url(/a.png) type("image/avif") 1x)}'],
        ['_astro/c.css', 'h1{background-image:image-set("a).png" 1x, "/b.png" 2x)}'],
        // the string after image-set() is not part of it
        ['_astro/d.css', 'h1{background:image-set("/a.png" 1x);content:"https://example.org"}'],
      ],
    },
  ])('$pattern', ({ foreign, own }) => {
    it.each(foreign)('fails the gate: %s %s', (path, text) => {
      const r = check({ [path]: text });
      expect(r.code).toBe(1);
      expect(r.out).toContain(path.split('/').at(-1));
    });

    it.each(own)('passes the gate: %s %s', (path, text) => {
      expect(check({ [path]: text }).code).toBe(0);
    });
  });

  // Linear time: a long run of white space before a value that is no URL must not make the
  // patterns backtrack (two \s* in a row are quadratic, three cubic). A child process with a
  // timeout stops a runaway regex; the time is compared with a run on a tiny file.
  it.each([
    ['url(', '_astro/a.css', (ws: string) => `a{background:url(${ws}x)}`],
    ['src=', 'index.html', (ws: string) => `<img src=${ws}x alt="">`],
    ['data=', 'index.html', (ws: string) => `<object data=${ws}x></object>`],
    ['@import', '_astro/b.css', (ws: string) => `@import${ws}x;`],
  ] as const)('stays fast on 100000 spaces after %s without a URL', (_name, path, make) => {
    const time = (files: Record<string, string>) => {
      const dir = dist(files);
      const t = performance.now();
      execFileSync(process.execPath, [SCRIPT, dir], { stdio: 'ignore', timeout: 5000 });
      return performance.now() - t;
    };
    const idle = time({ [path]: make(' ') });
    const long = time({ [path]: make(' '.repeat(100_000)) });
    expect(long - idle).toBeLessThan(1000);
  });

  // Linear time for the tag body (quoted values skipped as a whole) and the module imports: a long
  // tag or clause that ends without a foreign URL must not make the patterns backtrack.
  it.each([
    ['many attributes, no src', 'index.html', (n: number) => `<img${' a="x"'.repeat(n)} alt="">`],
    [
      '">" in many values',
      'index.html',
      (n: number) => `<link${' title="a>b"'.repeat(n)} rel="icon">`,
    ],
    ['unclosed quote', 'index.html', (n: number) => `<img alt="${'x'.repeat(n * 8)}`],
    ['import clause without from', '_astro/a.mjs', (n: number) => `import${' '.repeat(n * 8)}x;`],
    ['export clause without from', '_astro/b.mjs', (n: number) => `export${' a,'.repeat(n * 3)}`],
    ['inline script', 'index.html', (n: number) => `<script>import${' '.repeat(n * 8)}x;</script>`],
  ] as const)('stays fast on a long %s', (_name, path, make) => {
    const time = (files: Record<string, string>) => {
      const dir = dist(files);
      const t = performance.now();
      execFileSync(process.execPath, [SCRIPT, dir], { stdio: 'ignore', timeout: 5000 });
      return performance.now() - t;
    };
    const idle = time({ [path]: make(1) });
    const long = time({ [path]: make(12_500) });
    expect(long - idle).toBeLessThan(1000);
  });

  // Linear time for image-set(): a long list of own entries must not make the pattern backtrack.
  it.each([50, 1000])('stays fast on an image-set() list of %i own entries', (n) => {
    const list = Array.from({ length: n }, (_, i) => `"/a${i}.png" ${i + 1}x`).join(', ');
    const time = (files: Record<string, string>) => {
      const dir = dist(files);
      const t = performance.now();
      execFileSync(process.execPath, [SCRIPT, dir], { stdio: 'ignore', timeout: 5000 });
      return performance.now() - t;
    };
    const idle = time({ '_astro/a.css': 'h1{color:red}' });
    const long = time({ '_astro/a.css': `h1{background-image:image-set(${list})}` });
    expect(long - idle).toBeLessThan(1000);
  });

  it('stays fast on 100000 spaces at the start of an image-set() list', () => {
    const time = (files: Record<string, string>) => {
      const dir = dist(files);
      const t = performance.now();
      execFileSync(process.execPath, [SCRIPT, dir], { stdio: 'ignore', timeout: 5000 });
      return performance.now() - t;
    };
    const css = (ws: string) => `h1{background-image:image-set(${ws}"x" 1x)}`;
    const idle = time({ '_astro/a.css': css(' ') });
    const long = time({ '_astro/a.css': css(' '.repeat(100_000)) });
    expect(long - idle).toBeLessThan(1000);
  });

  it('only reads html, css, js, mjs and svg files', () => {
    const foreign = '<script src="https://cdn.example/x.js"></script>';
    const r = check({ 'notes.txt': foreign, 'data.json': JSON.stringify({ foreign }) });
    expect(r.code).toBe(0);
  });

  it('lists every finding, not only the first', () => {
    const r = check({
      'a.html': '<script src="https://a.example/x.js"></script>',
      'b.css': '@import "https://b.example/y.css";',
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain('a.html: <script src="https://');
    expect(r.out).toContain('b.css: @import "https://');
  });
});
