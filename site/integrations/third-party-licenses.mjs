// Writes dist/third-party-licenses.txt after the build: name, version, licence and the full licence
// text (with its copyright line) of every third-party package whose code the site sends to the
// browser. The list is never kept by hand, it comes from the build itself:
//   - the client bundle: every module Rollup kept in a client chunk (renderedLength > 0) that lives
//     in a node_modules package; the package is the nearest package.json with a name and a version;
//   - stylesheets of any build environment (the page CSS comes from the prerender build): every
//     stylesheet module from a package, and every emitted CSS/JS asset whose original file lies in
//     a package;
//   - the inline scripts and styles Astro writes into the pages (island runtime, island style),
//     which externalize-inline moves to _astro/inline.*: each one must be found as a string in a
//     module of astro or of one of its @astrojs/* dependencies, and that package is listed;
//   - code another package compiled into a shipped file and marked as its own (EMBEDDED, e.g. the
//     Babel helpers in Astro's island runtime): listed with the package it is compiled into.
// Fail-closed: the build stops for a shipped package without a licence file, a licence text
// without a copyright holder line, a licence outside ALLOWED_LICENSES, a bundled node_modules
// file that is missing on disk or has no package.json with name and version, an inline file whose
// source is not found, and any JS or CSS file in the output that is neither a bundle output, a
// public/ file nor an inline file, and a CSS @import of a package or URL in own code (its rules
// would be inlined into our stylesheet without a notice; import package CSS from JS instead, then
// it is listed). That last check reads the sources (every stylesheet and every .astro <style>
// block under src/) when the build starts, because Astro inlines the @import of a <style> block
// before any Vite hook sees it; a Vite hook checks the stylesheets it transforms as well.
// Own code (src/, packages/*, public/) is not listed.
// Must run after externalize-inline: the build stops when the order in astro.config.mjs is
// different, and check-build (requiredOutputEntries) checks the result independently of the order.
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FILE = 'third-party-licenses.txt';
// LICENSE, LICENCE.md, LICENSE-MIT.txt, COPYING, ... (not LICENSE.bak, LICENSE-MIT.bak or license.js)
export const LICENSE_FILE = /^(?:licen[cs]e|copying)(?:-[a-z0-9]+)?(?:\.(?:md|markdown|txt))?$/i;
// A copyright holder line: at the start of a line, "Copyright" not followed by the template words
// of the licence texts ("copyright notice", "copyright owner", "COPYRIGHT HOLDERS"), "(c)" or "©".
// The MIT template alone ("The above copyright notice ...") has no such line.
export const COPYRIGHT_LINE =
  /^[ \t]*(?:copyright\b(?![ \t]+(?:notice|owner|holder))|\(c\)[ \t]|©)/im;
// Licences shipped without further handling (SPDX ids, as in package.json). Any other one, also
// an expression such as "MIT OR Apache-2.0", stops the build until it is handled by hand (for
// Apache-2.0 that includes the package's NOTICE file, section 4(d)).
export const ALLOWED_LICENSES = ['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause'];
// Code of another package compiled into a shipped file, recognised by a marker it keeps. Its
// licence text comes from the installed package of that name.
export const EMBEDDED = [{ marker: '"@babel/helpers - ', pkg: '@babel/helpers' }];
const STYLE_MODULE = /\.(?:css|scss|sass|less|styl|stylus|pcss|postcss)$/i;
const CODE_FILE = /\.(?:m?js|css)$/i;
export const INLINE_FILE = /^inline\.[0-9a-f]+\.(?:js|css)$/;
// the integration that writes the inline files; it must run before this one
export const EXTERNALIZE_INLINE = 'tldcost-externalize-inline';
const NAME = 'tldcost-third-party-licenses';
// own style code: a stylesheet file, or a style block of an .astro/.vue/... file (?...&lang.css)
const STYLE_ID = /[?&]lang\.(?:css|scss|sass|less|styl|stylus|pcss|postcss)(?:$|&)/i;
// source files whose CSS the @import check reads: stylesheets and the <style> blocks of .astro files
const STYLE_SOURCE = /\.(?:astro|css|scss|sass|less|styl|stylus|pcss|postcss)$/i;
const NM = `${sep}node_modules${sep}`;

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

/**
 * The package a bundled file belongs to, or null for own code and virtual modules: the nearest
 * directory above the file, inside node_modules, whose package.json has a name and a version
 * (nested package.json files such as dist/esm/package.json with only "type" are skipped).
 * Throws for a node_modules file that is missing on disk or has no such package.json.
 */
export function packageDirOf(moduleId) {
  if (!moduleId || moduleId.startsWith('\0')) return null;
  const file = moduleId.split('?')[0];
  if (!file.includes(NM)) return null;
  if (!existsSync(file))
    throw new Error(`third-party-licenses: bundled file ${file} does not exist on disk`);
  const root = file.slice(0, file.lastIndexOf(NM) + NM.length);
  for (
    let dir = dirname(file);
    dir.length >= root.length && dir.startsWith(root);
    dir = dirname(dir)
  ) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      const { name, version } = readJson(pkg);
      if (name && version) return dir;
    }
  }
  throw new Error(`third-party-licenses: no package.json with name and version for ${file}`);
}

/**
 * Package directories and output file names of one environment's bundle (Rollup's generateBundle
 * argument). The client environment contributes every module with rendered code; every
 * environment contributes stylesheet modules and the original files of emitted CSS/JS assets.
 * Output names of other environments count only for CSS/JS assets (their chunks are server code).
 */
export function bundlePackages(bundle, root, client) {
  const dirs = new Set();
  const files = [];
  const add = (id) => {
    const dir = packageDirOf(id);
    if (dir) dirs.add(dir);
  };
  for (const out of Object.values(bundle)) {
    if (out.type === 'chunk') {
      if (client) files.push(out.fileName);
      for (const [id, m] of Object.entries(out.modules)) {
        if ((client && m.renderedLength > 0) || STYLE_MODULE.test(id.split('?')[0])) add(id);
      }
    } else if (CODE_FILE.test(out.fileName)) {
      files.push(out.fileName);
      for (const f of out.originalFileNames ?? []) add(isAbsolute(f) ? f : resolve(root, f));
    }
  }
  return { dirs, files };
}

/** The SPDX id of a package.json licence field; throws when it is not on ALLOWED_LICENSES. */
function allowedLicense(name, version, license) {
  const id = typeof license === 'string' ? license : license?.type;
  if (!ALLOWED_LICENSES.includes(id))
    throw new Error(
      `third-party-licenses: ${name} ${version} has licence ${JSON.stringify(id ?? null)}, ` +
        `not one of ${ALLOWED_LICENSES.join(', ')}; handle it by hand`,
    );
  return id;
}

/** Name, version, licence and licence text of the package in `dir`; throws if a part is missing. */
export function packageNotice(dir) {
  const { name, version, license } = readJson(join(dir, 'package.json'));
  const spdx = allowedLicense(name, version, license);
  const files = readdirSync(dir)
    .filter((f) => LICENSE_FILE.test(f))
    .sort();
  if (files.length === 0)
    throw new Error(`third-party-licenses: ${name} ${version} is shipped but has no licence file`);
  const text = files
    .map((f) => readFileSync(join(dir, f), 'utf8').replace(/\r\n?/g, '\n').trim())
    .join('\n\n');
  if (!COPYRIGHT_LINE.test(text))
    throw new Error(
      `third-party-licenses: the licence text of ${name} ${version} has no copyright holder line`,
    );
  return { name, version, license: spdx, text };
}

/**
 * The notices of the given packages, one per name and version, sorted by name. An entry is a
 * package directory, or { dir, in } for code compiled into another package: its version then
 * reads "(compiled into <in>)", since the compiled copy need not match the installed one.
 */
export function notices(entries) {
  const byKey = new Map();
  for (const e of entries) {
    const n = packageNotice(typeof e === 'string' ? e : e.dir);
    if (typeof e !== 'string') n.version = `(compiled into ${e.in})`;
    byKey.set(`${n.name}@${n.version}`, n);
  }
  return [...byKey.values()].sort(
    (a, b) => a.name.localeCompare(b.name, 'en') || a.version.localeCompare(b.version, 'en'),
  );
}

const RULE = '-'.repeat(72);

/** The text of third-party-licenses.txt. */
export function renderLicenses(list) {
  const head = [
    'Third-party software in this website',
    '',
    'The JavaScript and CSS that this website sends to the browser contain code from the',
    'following packages. Each entry gives the package, its version, its licence and the',
    'licence text with the copyright notice, as shipped in the package. This file is generated',
    'during the build.',
  ];
  const entries = list.map((n) =>
    [RULE, `${n.name} ${n.version}`, `License: ${n.license}`, '', n.text].join('\n'),
  );
  return `${[head.join('\n'), ...entries].join('\n\n')}\n`;
}

/** Parses renderLicenses output back into [{ name, version, license, text }]. */
export function parseLicenses(txt) {
  return txt
    .split(`\n\n${RULE}\n`)
    .slice(1)
    .map((block) => {
      const [title, licenseLine, , ...rest] = block.split('\n');
      // package names have no spaces; the rest of the title is the version
      const at = title.indexOf(' ');
      return {
        name: at < 0 ? title : title.slice(0, at),
        version: at < 0 ? '' : title.slice(at + 1),
        license: licenseLine.replace(/^License: /, ''),
        text: rest.join('\n').replace(/\n$/, ''),
      };
    });
}

/** Undoes the escapes a JS string literal needs, so a module's text can be searched for a body. */
const unescapeJs = (s) => s.replace(/\\([`$\\"'])/g, '$1');

/** Files under `dir` whose name matches `re`, outside nested node_modules. */
function filesUnder(dir, re) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(
      (d) =>
        d.isFile() && re.test(d.name) && !`${sep}${relative(dir, d.parentPath)}${sep}`.includes(NM),
    )
    .map((d) => join(d.parentPath, d.name));
}

/** The directory of package `name` as Node finds it from `fromDir` (node_modules lookup). */
export function findPackageDir(fromDir, name) {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const cand = join(dir, 'node_modules', ...name.split('/'));
    if (existsSync(join(cand, 'package.json'))) return realpathSync(cand);
    if (dirname(dir) === dir) throw new Error(`third-party-licenses: ${name} not found`);
  }
}

/**
 * Package directories in which Astro's inline page code can come from: astro itself and every
 * @astrojs/* package it depends on, found from astro's own package.json.
 */
export function astroRuntimeDirs(fromDir) {
  const astroDir = findPackageDir(fromDir, 'astro');
  const deps = Object.keys(readJson(join(astroDir, 'package.json')).dependencies ?? {});
  return [
    astroDir,
    ...deps.filter((d) => d.startsWith('@astrojs/')).map((d) => findPackageDir(astroDir, d)),
  ];
}

/**
 * For each inline body (the content of an _astro/inline.* file), the package directory whose
 * module text contains it; throws for a body found in none of `dirs`.
 */
export function inlineSources(bodies, dirs) {
  const texts = dirs.map((dir) => ({
    dir,
    text: filesUnder(dir, /\.m?js$/).map((f) => unescapeJs(readFileSync(f, 'utf8'))),
  }));
  return bodies.map(({ file, body }) => {
    const hit = texts.find((t) => t.text.some((s) => s.includes(body.trim())));
    if (!hit)
      throw new Error(
        `third-party-licenses: ${file} is not from astro or its runtime; add its source`,
      );
    return hit.dir;
  });
}

/**
 * Sorts the JS and CSS files of the output (paths relative to it, "/"-separated): bundle outputs
 * and public/ files pass, inline.<hex>.* files in the assets directory are returned for
 * attribution, any other file throws (an inline file under a new name, a file of an unknown step).
 */
export function outputCodeFiles(outFiles, bundleFiles, publicFiles, assets) {
  const known = new Set([...bundleFiles, ...publicFiles]);
  const inline = [];
  for (const f of outFiles) {
    if (known.has(f)) continue;
    const name = f.slice(f.lastIndexOf('/') + 1);
    if (f === `${assets}/${name}` && INLINE_FILE.test(name)) inline.push(f);
    else
      throw new Error(
        `third-party-licenses: ${f} is neither a bundle output, a public/ file nor an inline file; attribute it`,
      );
  }
  return inline;
}

/**
 * EMBEDDED code in the given texts ({ text, host }: host is the package name and version the text
 * was attributed to, or null): one { dir, in } per marker and host. Throws when the package that
 * holds the licence text is not installed.
 */
export function embeddedEntries(texts, fromDir) {
  const out = new Map();
  for (const { marker, pkg } of EMBEDDED) {
    for (const { text, host } of texts) {
      if (!text.includes(marker)) continue;
      const where = host ?? 'the client bundle';
      out.set(`${pkg}|${where}`, { dir: findPackageDir(fromDir, pkg), in: where });
    }
  }
  return [...out.values()];
}

/**
 * The @import targets in a stylesheet that are neither relative ("./", "../") nor root paths ("/"):
 * a package ("pkg/x.css", "~pkg/x.css") or a URL. A comment counts as white space, as in CSS, and
 * no white space is needed after @import (`@import"x.css"`, `@import/**\/'x.css'`).
 */
export function cssPackageImports(css) {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const out = [];
  for (const m of code.matchAll(/@import\s*(?:url\(\s*)?(["']?)([^"'()\s;]+)\1/gi)) {
    if (!/^(?:\.{1,2})?\//.test(m[2])) out.push(m[2]);
  }
  return out;
}

/** The CSS of a source file: a stylesheet as it is, the <style> blocks of an .astro file. */
export function styleSource(text, file) {
  if (!/\.astro$/i.test(file)) return text;
  return [...text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map((m) => m[1]).join('\n');
}

/**
 * Source files under `srcDir` (stylesheets, .astro <style> blocks) with a CSS @import of a package
 * or URL, as `{ file, targets }` with `file` relative to `srcDir`. Reads the files themselves, so it
 * does not depend on the order or the inputs of Vite's and Astro's hooks.
 */
export function sourcePackageImports(srcDir) {
  if (!existsSync(srcDir)) return [];
  return filesUnder(srcDir, STYLE_SOURCE)
    .map((f) => ({
      file: posix(relative(srcDir, f)),
      targets: cssPackageImports(styleSource(readFileSync(f, 'utf8'), f)),
    }))
    .filter((r) => r.targets.length > 0);
}

/** Throws for a CSS @import of a package or URL in a source file under `srcDir`. */
export function checkSourceImports(srcDir) {
  const bad = sourcePackageImports(srcDir);
  if (bad.length > 0)
    throw new Error(
      `third-party-licenses: CSS @import of a package or URL in ${bad
        .map((b) => `${b.file} (${b.targets.join(', ')})`)
        .join('; ')}; import package CSS from JS (then it is listed)`,
    );
}

/** Throws when this integration does not come after externalize-inline (integration order). */
export function checkOrder(integrations) {
  const names = integrations.map((i) => i.name);
  const self = names.lastIndexOf(NAME);
  const ext = names.indexOf(EXTERNALIZE_INLINE);
  if (ext > self)
    throw new Error(
      `third-party-licenses: must come after ${EXTERNALIZE_INLINE} in astro.config.mjs integrations ` +
        `(it reads the inline files that one writes); order now: ${names.join(', ')}`,
    );
}

/**
 * What dist/third-party-licenses.txt must list for the finished output `out`, read from the output
 * alone (so a later change of the integration order cannot drop it silently): the package of each
 * non-empty _astro/inline.* file ({ name, version }) and the package of each EMBEDDED marker found
 * in a shipped JS file ({ name, version: null }, any version). Throws for an inline file whose
 * source is not found.
 */
export function requiredOutputEntries(out, fromDir, assets = '_astro') {
  const dir = join(out, ...assets.split('/'));
  const bodies = existsSync(dir)
    ? readdirSync(dir)
        .filter((n) => INLINE_FILE.test(n))
        .map((n) => ({ file: `${assets}/${n}`, body: readFileSync(join(dir, n), 'utf8') }))
        .filter((b) => b.body.trim() !== '')
    : [];
  const req = new Map();
  const sources = bodies.length > 0 ? inlineSources(bodies, astroRuntimeDirs(fromDir)) : [];
  for (const d of sources) {
    const { name, version } = readJson(join(d, 'package.json'));
    req.set(`${name} ${version}`, { name, version });
  }
  const texts = filesUnder(out, /\.m?js$/).map((f) => readFileSync(f, 'utf8'));
  for (const { marker, pkg } of EMBEDDED)
    if (texts.some((t) => t.includes(marker))) req.set(pkg, { name: pkg, version: null });
  return [...req.values()];
}

const posix = (p) => p.split(sep).join('/');
const nameVersion = (dir) => {
  const { name, version } = readJson(join(dir, 'package.json'));
  return `${name} ${version}`;
};

export default function thirdPartyLicensesIntegration() {
  const shipped = new Set();
  const bundleFiles = new Set();
  let clientSeen = false;
  let root = process.cwd();
  let publicDir = join(root, 'public');
  let assets = '_astro';
  let srcDir = join(root, 'src');
  return {
    name: NAME,
    hooks: {
      'astro:config:done': ({ config }) => {
        checkOrder(config.integrations);
        root = fileURLToPath(config.root);
        publicDir = fileURLToPath(config.publicDir);
        srcDir = fileURLToPath(config.srcDir);
        assets = config.build.assets;
      },
      'astro:build:start': () => {
        checkSourceImports(srcDir);
      },
      // Astro 7 builds all environments with one Vite builder (astro:build:setup only sees the
      // server target), so the plugin is registered here and reads every environment's bundle.
      'astro:config:setup': ({ updateConfig }) => {
        updateConfig({
          vite: {
            plugins: [
              {
                // before Vite's CSS plugin inlines @import: package CSS pulled in that way would
                // be shipped inside our own stylesheet, without a notice
                name: 'tldcost:third-party-licenses-css-import',
                enforce: 'pre',
                transform(code, id) {
                  if (id.startsWith('\0') || id.includes(NM)) return null;
                  if (!STYLE_MODULE.test(id.split('?')[0]) && !STYLE_ID.test(id)) return null;
                  const bad = cssPackageImports(code);
                  if (bad.length > 0)
                    throw new Error(
                      `third-party-licenses: ${id.split('?')[0]} has a CSS @import of ` +
                        `${bad.join(', ')}; import package CSS from JS (then it is listed)`,
                    );
                  return null;
                },
              },
              {
                name: 'tldcost:third-party-licenses',
                generateBundle(_options, bundle) {
                  const client = this.environment?.name === 'client';
                  if (client) clientSeen = true;
                  const { dirs, files } = bundlePackages(bundle, root, client);
                  for (const d of dirs) shipped.add(d);
                  for (const f of files) bundleFiles.add(f);
                },
              },
            ],
          },
        });
      },
      'astro:build:done': ({ dir, logger }) => {
        const out = fileURLToPath(dir);
        if (!clientSeen) throw new Error('third-party-licenses: no client bundle seen');
        const outFiles = filesUnder(out, CODE_FILE).map((f) => posix(relative(out, f)));
        const publicFiles = existsSync(publicDir)
          ? filesUnder(publicDir, CODE_FILE).map((f) => posix(relative(publicDir, f)))
          : [];
        const inline = outputCodeFiles(outFiles, bundleFiles, publicFiles, assets);
        const bodies = inline
          .map((f) => ({ file: f, body: readFileSync(join(out, f), 'utf8') }))
          // an empty block carries no code
          .filter((b) => b.body.trim() !== '');
        const sources = inlineSources(bodies, astroRuntimeDirs(root));
        const texts = [
          ...bodies.map((b, i) => ({ text: b.body, host: nameVersion(sources[i]) })),
          ...outFiles
            .filter((f) => bundleFiles.has(f))
            .map((f) => ({ text: readFileSync(join(out, f), 'utf8'), host: null })),
        ];
        const list = notices([...shipped, ...sources, ...embeddedEntries(texts, root)]);
        writeFileSync(join(out, FILE), renderLicenses(list));
        logger.info(
          `${FILE}: ${list.length} package(s): ${list.map((n) => `${n.name} ${n.version}`).join(', ')}`,
        );
      },
    },
  };
}
