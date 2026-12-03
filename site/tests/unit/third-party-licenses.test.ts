// integrations/third-party-licenses.mjs: which package a bundled module or asset belongs to, the
// notice of each shipped package (a missing licence file, a missing copyright holder line or a
// licence outside the allowlist stops the build), the origin of the inline files, the check that
// every JS/CSS output file is accounted for, embedded code, and the text of
// dist/third-party-licenses.txt. The real build is checked by
// tests/check-build.mjs (thirdPartyLicenseFindings).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import integration, {
  ALLOWED_LICENSES,
  astroRuntimeDirs,
  bundlePackages,
  checkOrder,
  checkSourceImports,
  COPYRIGHT_LINE,
  cssPackageImports,
  embeddedEntries,
  findPackageDir,
  inlineSources,
  LICENSE_FILE,
  notices,
  outputCodeFiles,
  packageDirOf,
  packageNotice,
  parseLicenses,
  renderLicenses,
  requiredOutputEntries,
  sourcePackageImports,
  styleSource,
} from '../../integrations/third-party-licenses.mjs';

// the MIT template without a holder line: it still says "copyright notice" and "COPYRIGHT HOLDERS"
const MIT_TEMPLATE = [
  'MIT License',
  'Permission is hereby granted, free of charge, to any person obtaining a copy ...',
  'The above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.',
  'THE SOFTWARE IS PROVIDED "AS IS", ... IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, ...',
].join('\n\n');
const MIT = (who: string) => MIT_TEMPLATE.replace('\n\n', `\n\nCopyright (c) 2020 ${who}\n\n`);

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A fresh directory with the given files (path relative to it -> content). */
function tree(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'tldcost-tpl-'));
  dirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

const pkg = (name: string, version: string, license = 'MIT') =>
  JSON.stringify({ name, version, license });

describe('packageDirOf', () => {
  const root = tree({
    'node_modules/lib-a/package.json': pkg('lib-a', '1.0.0'),
    'node_modules/lib-a/dist/esm/package.json': '{ "type": "module" }',
    'node_modules/lib-a/dist/esm/index.js': 'export const a = 1;',
    'node_modules/@scope/lib-b/package.json': pkg('@scope/lib-b', '2.0.0'),
    'node_modules/@scope/lib-b/index.mjs': 'export const b = 1;',
    'node_modules/lib-a/node_modules/lib-c/package.json': pkg('lib-c', '3.0.0'),
    'node_modules/lib-a/node_modules/lib-c/x.js': '',
    'node_modules/bare/package.json': '{ "type": "module" }',
    'node_modules/bare/index.js': '',
    'src/own.ts': 'export {};',
  });

  it('finds the nearest package.json with a name and a version', () => {
    expect(packageDirOf(join(root, 'node_modules/lib-a/dist/esm/index.js'))).toBe(
      join(root, 'node_modules/lib-a'),
    );
    expect(packageDirOf(join(root, 'node_modules/@scope/lib-b/index.mjs?commonjs-proxy'))).toBe(
      join(root, 'node_modules/@scope/lib-b'),
    );
    expect(packageDirOf(join(root, 'node_modules/lib-a/node_modules/lib-c/x.js'))).toBe(
      join(root, 'node_modules/lib-a/node_modules/lib-c'),
    );
  });

  it('returns null for own code and virtual modules', () => {
    expect(packageDirOf(join(root, 'src/own.ts'))).toBeNull();
    expect(packageDirOf('\0vite/preload-helper.js')).toBeNull();
    expect(packageDirOf('')).toBeNull();
  });

  it('stops for a package file missing on disk or without a package.json with name and version', () => {
    expect(() => packageDirOf(join(root, 'node_modules/gone/index.js'))).toThrow(
      /node_modules\/gone\/index\.js does not exist on disk/,
    );
    expect(() => packageDirOf(join(root, 'node_modules/bare/index.js'))).toThrow(
      /no package\.json with name and version for .*node_modules\/bare\/index\.js/,
    );
  });
});

describe('packageNotice and notices', () => {
  const root = tree({
    'ok/package.json': pkg('ok', '1.2.3'),
    'ok/LICENSE': MIT('Ok Authors'),
    'md/package.json': JSON.stringify({ name: 'md', version: '1.0.0', license: { type: 'ISC' } }),
    'md/license.md': 'ISC License\r\n\r\nCopyright 2019 Md',
    'none/LICENSE.bak': 'MIT License\n\nCopyright (c) old copy',
    'none/license.js': 'export const copyright = 1;',
    'dash/package.json': pkg('dash', '1.0.0', 'BSD-3-Clause'),
    'dash/LICENSE-MIT': 'MIT\n\nCopyright Dash',
    'dash/LICENSE-BSD.txt': 'BSD 3-Clause License\n\nCopyright Dash',
    'dash/LICENSE-MIT.bak': 'old copy, Copyright Dash',
    'dual/package.json': pkg('dual', '1.0.0', 'MIT OR Apache-2.0'),
    'dual/LICENSE': MIT('Dual'),
    'apache/package.json': pkg('apache', '1.0.0', 'Apache-2.0'),
    'apache/LICENSE': 'Apache License\n\nCopyright 2020 Apache Authors',
    'unset/package.json': JSON.stringify({ name: 'unset', version: '1.0.0' }),
    'unset/LICENSE': MIT('Unset'),
    'template/package.json': pkg('template', '0.3.0'),
    'template/LICENSE': MIT_TEMPLATE,
    'none/package.json': pkg('none', '0.1.0'),
    'none/README.md': 'no licence here',
    'nocopy/package.json': pkg('nocopy', '0.2.0'),
    'nocopy/LICENSE': 'MIT License\n\nPermission is hereby granted ...',
  });

  it('reads name, version, licence and the licence text', () => {
    expect(packageNotice(join(root, 'ok'))).toEqual({
      name: 'ok',
      version: '1.2.3',
      license: 'MIT',
      text: MIT('Ok Authors'),
    });
    expect(packageNotice(join(root, 'md'))).toMatchObject({
      license: 'ISC',
      text: 'ISC License\n\nCopyright 2019 Md',
    });
  });

  it('joins several licence files of one package, sorted by file name (no backups)', () => {
    expect(packageNotice(join(root, 'dash'))).toMatchObject({
      license: 'BSD-3-Clause',
      text: 'BSD 3-Clause License\n\nCopyright Dash\n\nMIT\n\nCopyright Dash',
    });
  });

  it('reads only licence file names, not backups or code', () => {
    for (const f of [
      'LICENSE',
      'LICENCE',
      'license.md',
      'LICENSE.txt',
      'LICENSE-MIT',
      'LICENSE-MIT.txt',
      'COPYING',
    ])
      expect(LICENSE_FILE.test(f), f).toBe(true);
    for (const f of [
      'LICENSE.bak',
      'LICENSE-MIT.bak',
      'LICENSE.md.bak',
      'LICENSE.mut',
      'license.js',
      'NOTICE',
    ])
      expect(LICENSE_FILE.test(f), f).toBe(false);
  });

  it('stops for a licence outside the allowlist, an SPDX expression or no licence field', () => {
    expect(ALLOWED_LICENSES).toEqual(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause']);
    expect(() => packageNotice(join(root, 'apache'))).toThrow(
      'apache 1.0.0 has licence "Apache-2.0", not one of MIT, ISC, BSD-2-Clause, BSD-3-Clause',
    );
    expect(() => packageNotice(join(root, 'dual'))).toThrow(
      'dual 1.0.0 has licence "MIT OR Apache-2.0"',
    );
    expect(() => packageNotice(join(root, 'unset'))).toThrow('unset 1.0.0 has licence null');
  });

  it('stops when a shipped package has no licence file', () => {
    expect(() => packageNotice(join(root, 'none'))).toThrow(
      'none 0.1.0 is shipped but has no licence file',
    );
    expect(() => notices([join(root, 'ok'), join(root, 'none')])).toThrow(/none 0\.1\.0/);
  });

  it('stops when the licence text has no copyright holder line', () => {
    expect(() => packageNotice(join(root, 'nocopy'))).toThrow(
      'licence text of nocopy 0.2.0 has no copyright holder line',
    );
    // the bare MIT template: "copyright notice" and "COPYRIGHT HOLDERS" are no holder line
    expect(() => packageNotice(join(root, 'template'))).toThrow(
      'licence text of template 0.3.0 has no copyright holder line',
    );
  });

  it('notes code compiled into another package instead of the installed version', () => {
    expect(
      notices([{ dir: join(root, 'ok'), in: 'rt 0.1.0' }, join(root, 'ok')]).map((n) => n.version),
    ).toEqual(['(compiled into rt 0.1.0)', '1.2.3']);
  });

  it('lists each package once, sorted by name', () => {
    const list = notices([join(root, 'ok'), join(root, 'md'), join(root, 'ok')]);
    expect(list.map((n) => n.name)).toEqual(['md', 'ok']);
  });
});

describe('COPYRIGHT_LINE', () => {
  it('matches holder lines only, not the template wording of MIT or Apache-2.0', () => {
    for (const line of [
      'Copyright (c) 2020 A',
      '  Copyright 2019 B',
      'copyright © C',
      '(c) 2021 D',
      '© E',
    ])
      expect(COPYRIGHT_LINE.test(`MIT\n\n${line}\n`), line).toBe(true);
    for (const text of [
      MIT_TEMPLATE,
      'copyright notice that is included in or attached to the work',
      'copyright owner or by an individual or Legal Entity',
      'Copyright holders and contributors',
      'the copyright line (c)2020 is mid-line',
    ])
      expect(COPYRIGHT_LINE.test(text), text).toBe(false);
  });
});

describe('renderLicenses and parseLicenses', () => {
  const list = [
    { name: '@scope/b', version: '2.0.0', license: 'MIT', text: MIT('B') },
    { name: '@scope/c', version: '(compiled into a 1.0.0)', license: 'MIT', text: MIT('C') },
    { name: 'a', version: '1.0.0', license: 'ISC', text: 'ISC\n\nCopyright A' },
  ];

  it('writes one entry per package with its full licence text', () => {
    const txt = renderLicenses(list);
    expect(txt).toContain('@scope/b 2.0.0\nLicense: MIT\n\nMIT License\n\nCopyright (c) 2020 B');
    expect(txt).toContain('@scope/c (compiled into a 1.0.0)\nLicense: MIT\n');
    expect(txt.endsWith('Copyright A\n')).toBe(true);
    expect(parseLicenses(txt)).toEqual(list);
  });

  it('parses a file without entries as empty', () => {
    expect(parseLicenses(renderLicenses([]))).toEqual([]);
  });
});

describe('inlineSources', () => {
  const root = tree({
    'rt/package.json': pkg('rt', '0.1.0'),
    'rt/dist/load.prebuilt.js': 'export default `(function(){x(\\`astro:load\\`)})();`;',
    'rt/dist/styles.js': 'export const S = "astro-island{display:contents}";',
    'rt/node_modules/dep/index.js': 'export default `ignored()`;',
    'other/package.json': pkg('other', '1.0.0'),
    'other/index.js': '',
  });
  const dirs = [join(root, 'other'), join(root, 'rt')];

  it('finds the package whose module text holds the inline body (escapes undone)', () => {
    expect(
      inlineSources(
        [
          { file: '_astro/inline.1.js', body: '(function(){x(`astro:load`)})();' },
          { file: '_astro/inline.2.css', body: 'astro-island{display:contents}\n' },
        ],
        dirs,
      ),
    ).toEqual([join(root, 'rt'), join(root, 'rt')]);
  });

  it('stops for an inline file from anywhere else', () => {
    expect(() => inlineSources([{ file: '_astro/inline.3.js', body: 'ignored()' }], dirs)).toThrow(
      '_astro/inline.3.js is not from astro or its runtime',
    );
  });
});

describe('bundlePackages', () => {
  const root = tree({
    'node_modules/js-lib/package.json': pkg('js-lib', '1.0.0'),
    'node_modules/js-lib/index.js': '',
    'node_modules/tree-shaken/package.json': pkg('tree-shaken', '1.0.0'),
    'node_modules/tree-shaken/index.js': '',
    'node_modules/css-lib/package.json': pkg('css-lib', '1.0.0'),
    'node_modules/css-lib/style.css': '',
    'node_modules/asset-lib/package.json': pkg('asset-lib', '1.0.0'),
    'node_modules/asset-lib/theme.css': '',
    'node_modules/server-lib/package.json': pkg('server-lib', '1.0.0'),
    'node_modules/server-lib/index.js': '',
    'src/a.ts': '',
  });
  const nm = (p: string) => join(root, 'node_modules', p);
  const bundle = {
    'a.js': {
      type: 'chunk',
      fileName: '_astro/a.js',
      modules: {
        [nm('js-lib/index.js')]: { renderedLength: 10 },
        [nm('tree-shaken/index.js')]: { renderedLength: 0 },
        [`${nm('css-lib/style.css')}?used`]: { renderedLength: 0 },
        [join(root, 'src/a.ts')]: { renderedLength: 5 },
      },
    },
    'theme.css': {
      type: 'asset',
      fileName: '_astro/theme.css',
      originalFileNames: ['node_modules/asset-lib/theme.css'],
    },
    'own.css': { type: 'asset', fileName: '_astro/own.css', originalFileNames: ['src/own.css'] },
    'logo.svg': { type: 'asset', fileName: '_astro/logo.svg', originalFileNames: [] },
  };

  it('client: modules with rendered code, stylesheet modules and package assets', () => {
    const { dirs, files } = bundlePackages(bundle, root, true);
    expect([...dirs].sort()).toEqual([nm('asset-lib'), nm('css-lib'), nm('js-lib')]);
    expect(files).toEqual(['_astro/a.js', '_astro/theme.css', '_astro/own.css']);
  });

  it('other environments: only stylesheets and CSS/JS assets, never server chunks', () => {
    const server = {
      ...bundle,
      's.js': {
        type: 'chunk',
        fileName: 'chunks/s.js',
        modules: { [nm('server-lib/index.js')]: { renderedLength: 9 } },
      },
    };
    const { dirs, files } = bundlePackages(server, root, false);
    expect([...dirs].sort()).toEqual([nm('asset-lib'), nm('css-lib')]);
    expect(files).toEqual(['_astro/theme.css', '_astro/own.css']);
  });

  it('stops for a bundled package file that is gone', () => {
    const gone = {
      'g.css': {
        type: 'asset',
        fileName: '_astro/g.css',
        originalFileNames: ['node_modules/gone/x.css'],
      },
    };
    expect(() => bundlePackages(gone, root, false)).toThrow('does not exist on disk');
  });
});

describe('outputCodeFiles', () => {
  const bundle = ['_astro/a.js', '_astro/a.css'];
  const pub = ['theme-init.js'];

  it('passes bundle outputs and public files, returns the inline files', () => {
    expect(
      outputCodeFiles(
        [
          '_astro/a.js',
          '_astro/a.css',
          'theme-init.js',
          '_astro/inline.0a1b.js',
          '_astro/inline.ff.css',
        ],
        bundle,
        pub,
        '_astro',
      ),
    ).toEqual(['_astro/inline.0a1b.js', '_astro/inline.ff.css']);
  });

  it('stops for any other JS or CSS file (renamed inline file, unknown step)', () => {
    for (const f of [
      '_astro/inl.0a1b.js',
      '_astro/x.css',
      'sub/_astro/inline.0a1b.js',
      'vendor.js',
    ])
      expect(() => outputCodeFiles([f], bundle, pub, '_astro'), f).toThrow(
        `${f} is neither a bundle output`,
      );
  });
});

describe('embeddedEntries', () => {
  const root = tree({
    'node_modules/@babel/helpers/package.json': pkg('@babel/helpers', '7.0.0'),
    'node_modules/@babel/helpers/LICENSE': MIT('Babel'),
  });
  const babel = 'function _typeof(o){"@babel/helpers - typeof";return 1}';

  it('lists marked code once per host, with the host it is compiled into', () => {
    const got = embeddedEntries(
      [
        { text: babel, host: 'rt 0.1.0' },
        { text: babel, host: 'rt 0.1.0' },
        { text: babel, host: null },
        { text: 'plain()', host: 'x 1.0.0' },
      ],
      root,
    );
    expect(got.map((e) => e.in)).toEqual(['rt 0.1.0', 'the client bundle']);
    expect(got[0].dir).toMatch(/node_modules\/@babel\/helpers$/);
  });

  it('stops when the package with the licence text is not installed', () => {
    expect(() => embeddedEntries([{ text: babel, host: null }], tree({}))).toThrow(
      '@babel/helpers not found',
    );
  });
});

describe('findPackageDir and astroRuntimeDirs', () => {
  const root = tree({
    'node_modules/astro/package.json': JSON.stringify({
      name: 'astro',
      version: '7.0.0',
      dependencies: { '@astrojs/runtime': '0.1.0', vite: '8.0.0' },
    }),
    'node_modules/astro/node_modules/@astrojs/runtime/package.json': pkg(
      '@astrojs/runtime',
      '0.1.0',
    ),
    'node_modules/@astrojs/runtime/package.json': pkg('@astrojs/runtime', '0.0.9'),
    'site/src/x.ts': '',
  });

  it('follows the node_modules lookup from the given directory upwards', () => {
    expect(findPackageDir(join(root, 'site'), 'astro')).toContain('node_modules/astro');
    expect(() => findPackageDir(join(root, 'site'), 'missing-pkg')).toThrow(
      'missing-pkg not found',
    );
  });

  it('lists astro and the @astrojs/* packages astro itself resolves', () => {
    const dirs = astroRuntimeDirs(join(root, 'site'));
    expect(dirs).toHaveLength(2);
    expect(dirs[1]).toMatch(/node_modules\/astro\/node_modules\/@astrojs\/runtime$/);
  });
});

describe('build hook', () => {
  it('stops when the client bundle was never seen', () => {
    const out = tree({});
    const { hooks } = integration();
    expect(() =>
      hooks['astro:build:done']({ dir: new URL(`file://${out}/`), logger: { info: () => {} } }),
    ).toThrow('no client bundle seen');
  });
});

describe('checkOrder', () => {
  const i = (name: string) => ({ name });

  it('passes when the step comes after externalize-inline, or that one is not there', () => {
    expect(() =>
      checkOrder([i('a'), i('tldcost-externalize-inline'), i('tldcost-third-party-licenses')]),
    ).not.toThrow();
    expect(() => checkOrder([i('a'), i('tldcost-third-party-licenses')])).not.toThrow();
  });

  it('stops when the integrations are swapped', () => {
    expect(() =>
      checkOrder([i('a'), i('tldcost-third-party-licenses'), i('tldcost-externalize-inline')]),
    ).toThrow('must come after tldcost-externalize-inline');
  });
});

describe('requiredOutputEntries', () => {
  const root = tree({
    'node_modules/astro/package.json': JSON.stringify({
      name: 'astro',
      version: '7.0.0',
      dependencies: { '@astrojs/runtime': '0.1.1' },
    }),
    'node_modules/@astrojs/runtime/package.json': pkg('@astrojs/runtime', '0.1.1'),
    'node_modules/@astrojs/runtime/dist/x.js': 'export const S = "astro-island{display:contents}";',
    'site/x': '',
  });

  it('lists the package of each non-empty inline file and of each embedded marker', () => {
    const out = tree({
      '_astro/inline.1a.css': 'astro-island{display:contents}',
      '_astro/inline.2b.js': '   ',
      '_astro/page.js': 'function f(o){"@babel/helpers - typeof";}',
      'index.html': '',
    });
    expect(requiredOutputEntries(out, join(root, 'site'))).toEqual([
      { name: '@astrojs/runtime', version: '0.1.1' },
      { name: '@babel/helpers', version: null },
    ]);
  });

  it('needs nothing (and looks up nothing) for an output without inline files or markers', () => {
    expect(requiredOutputEntries(tree({ '_astro/page.js': 'f()' }), tree({}))).toEqual([]);
  });

  it('stops for an inline file from anywhere else', () => {
    const out = tree({ '_astro/inline.3c.js': 'elsewhere()' });
    expect(() => requiredOutputEntries(out, join(root, 'site'))).toThrow(
      '_astro/inline.3c.js is not from astro or its runtime',
    );
  });
});

describe('cssPackageImports', () => {
  it('returns @import targets that are packages or URLs, not relative or root paths', () => {
    const css = [
      '/* @import "commented/out.css"; */',
      '@import "pkg/a.css";',
      "@import './b.css';",
      '@import url(../c.css);',
      '@import "/d.css";',
      '@IMPORT url( "~e/f.css" ) layer(x);',
      '@import url(https://example.org/g.css);',
      '.x{color:red}',
    ].join('\n');
    expect(cssPackageImports(css)).toEqual(['pkg/a.css', '~e/f.css', 'https://example.org/g.css']);
    expect(cssPackageImports('.x{color:red}')).toEqual([]);
  });

  it('needs no white space after @import, and reads a comment as white space', () => {
    expect(cssPackageImports('@import"pkg/a.css";')).toEqual(['pkg/a.css']);
    expect(cssPackageImports("@import/**/'pkg/b.css';")).toEqual(['pkg/b.css']);
    expect(cssPackageImports('@import/* x */url(pkg/c.css);')).toEqual(['pkg/c.css']);
    expect(cssPackageImports('@import\'./own.css\';@import/**/"../own2.css";')).toEqual([]);
  });
});

describe('source @import check', () => {
  it('reads a stylesheet whole and only the <style> blocks of an .astro file', () => {
    expect(styleSource('@import "pkg/a.css";', 'x.css')).toBe('@import "pkg/a.css";');
    const astro = [
      '---',
      'const s = \'@import "pkg/in-script.css"\';',
      '---',
      '<p>@import "pkg/in-text.css"</p>',
      '<style>@import "pkg/a.css";</style>',
      '<style is:global lang="css">',
      "  @import'pkg/b.css';",
      '</style>',
    ].join('\n');
    expect(cssPackageImports(styleSource(astro, 'Page.astro'))).toEqual(['pkg/a.css', 'pkg/b.css']);
  });

  it('finds package imports in stylesheets and .astro style blocks under src, nothing else', () => {
    const src = tree({
      'styles/global.css': '@import"pkg/style.css";\n.x{}',
      'styles/own.css': "@import './tokens.css';",
      'pages/index.astro': "<main/>\n<style>@import/**/'pkg/b.css';</style>",
      'components/Ok.astro': '<style>.y{}</style>',
      'lib/x.ts': 'export const s = \'@import "pkg/c.css"\';',
      'node_modules/dep/x.css': '@import "pkg/d.css";',
    });
    expect(sourcePackageImports(src)).toEqual([
      { file: 'pages/index.astro', targets: ['pkg/b.css'] },
      { file: 'styles/global.css', targets: ['pkg/style.css'] },
    ]);
    expect(() => checkSourceImports(src)).toThrow(
      'CSS @import of a package or URL in pages/index.astro (pkg/b.css); styles/global.css (pkg/style.css)',
    );
    expect(sourcePackageImports(join(src, 'missing'))).toEqual([]);
  });

  it('the site sources have no CSS @import of a package or URL', () => {
    // the same check the build runs at its start, here without Vite or Astro
    expect(sourcePackageImports(resolve(import.meta.dirname, '../../src'))).toEqual([]);
  });

  it('stops the build at its start', () => {
    const src = tree({ 'components/A.astro': '<style>@import "pkg/x.css";</style>' });
    const { hooks } = integration();
    hooks['astro:config:done']({
      config: {
        integrations: [
          { name: 'tldcost-externalize-inline' },
          { name: 'tldcost-third-party-licenses' },
        ],
        root: pathToFileURL(`${src}/`),
        publicDir: pathToFileURL(`${src}/public/`),
        srcDir: pathToFileURL(`${src}/`),
        build: { assets: '_astro' },
      },
    });
    expect(() => hooks['astro:build:start']()).toThrow(
      'CSS @import of a package or URL in components/A.astro (pkg/x.css)',
    );
  });
});

describe('plugins', () => {
  const plugins = () => {
    let vite: { plugins: Record<string, unknown>[] } = { plugins: [] };
    integration().hooks['astro:config:setup']({
      updateConfig: (c: { vite: typeof vite }) => {
        vite = c.vite;
      },
    });
    return vite.plugins;
  };

  // the Vite hook sees stylesheets; Astro inlines the @import of an .astro <style> block before any
  // Vite hook, so the build-start source check (above) is the one that covers those
  it('stop the build for a CSS @import of a package in a stylesheet Vite transforms', () => {
    const css = plugins()[0] as {
      enforce: string;
      transform: (code: string, id: string) => null;
    };
    expect(css.enforce).toBe('pre');
    expect(() => css.transform('@import "pkg/x.css";', '/repo/site/src/styles/global.css')).toThrow(
      '/repo/site/src/styles/global.css has a CSS @import of pkg/x.css',
    );
    expect(() =>
      css.transform(
        '@import "pkg/x.css";',
        '/repo/site/src/layouts/Layout.astro?astro&type=style&index=0&lang.css',
      ),
    ).toThrow('Layout.astro has a CSS @import of pkg/x.css');
    expect(css.transform('@import "./tokens.css";', '/repo/site/src/styles/global.css')).toBeNull();
    // package CSS itself and JS modules are not checked here
    expect(css.transform('@import "dep/y.css";', '/repo/node_modules/pkg/x.css')).toBeNull();
    expect(css.transform('const s = "@import \'pkg/x.css\'";', '/repo/site/src/x.ts')).toBeNull();
  });

  it('stop the build when the integration order is swapped', () => {
    const { hooks } = integration();
    expect(() =>
      hooks['astro:config:done']({
        config: {
          integrations: [
            { name: 'tldcost-third-party-licenses' },
            { name: 'tldcost-externalize-inline' },
          ],
          root: new URL('file:///repo/site/'),
          publicDir: new URL('file:///repo/site/public/'),
          build: { assets: '_astro' },
        },
      }),
    ).toThrow('must come after tldcost-externalize-inline');
  });
});
