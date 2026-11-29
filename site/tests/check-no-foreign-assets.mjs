#!/usr/bin/env node
// Datenschutz: the build must not load anything from another origin (fonts, scripts,
// styles, images, frames). Plain links (<a href>) and <link rel="canonical"> or rel="alternate"
// are fine: they load nothing.
// Usage: node tests/check-no-foreign-assets.mjs <dir> [dir ...]   Exit 0 = ok, 1 = findings.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';

// Another origin: scheme-relative or http(s), also with leading white space or backslashes
// (browsers read "\\cdn.example/x" and " //cdn.example/x" as such URLs).
const FOREIGN = String.raw`(?:https?:)?[/\\]{2}`;
// Space and an optional quote before the URL, written so that no two \s* meet (linear time):
// " //x", '\t//x', "\\x" and //x all match.
const PRE = String.raw`\s*(?:["']\s*)?`;
const RULES = [
  // src= on anything that fetches
  new RegExp(
    String.raw`<(?:script|img|iframe|source|video|audio|embed|track|input)\b[^>]*\bsrc\s*=${PRE}${FOREIGN}`,
    'gi',
  ),
  // SVG <image>, <use>, <script> and <feImage> load their href (or the older xlink:href)
  new RegExp(
    String.raw`<(?:image|use|script|feImage)\b[^>]*\s(?:xlink:)?href\s*=${PRE}${FOREIGN}`,
    'gi',
  ),
  // <base href> turns every relative URL of the page into one on that origin
  new RegExp(String.raw`<base\b[^>]*\shref\s*=${PRE}${FOREIGN}`, 'gi'),
  // CSS url(...) and @import
  new RegExp(String.raw`url\(${PRE}${FOREIGN}`, 'gi'),
  new RegExp(String.raw`@import(?:\s*url\(|\s|(?=["']))${PRE}${FOREIGN}`, 'gi'),
  // srcset / poster / object data
  new RegExp(String.raw`\b(?:srcset|poster|data)\s*=${PRE}${FOREIGN}`, 'gi'),
];

// <link> with a foreign href counts unless every rel token is canonical or alternate (they load
// nothing). Any other token (icon, apple-touch-icon, manifest, preload, prefetch, modulepreload,
// stylesheet, author, search, next, ...), an unknown one or no rel at all counts, so "alternate
// icon" or "alternate stylesheet" do too. The site needs no other rel with a foreign href.
const NON_LOADING_REL = new Set(['canonical', 'alternate']);
const LINK = /<link\b[^>]*>/gi;
// \s before rel: a data-rel attribute must not supply the exception
const LINK_REL = /\srel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const LINK_FOREIGN_HREF = new RegExp(String.raw`\bhref\s*=${PRE}${FOREIGN}`, 'i');

function* linkFindings(text) {
  for (const [tag] of text.matchAll(LINK)) {
    if (!LINK_FOREIGN_HREF.test(tag)) continue;
    const rel = LINK_REL.exec(tag);
    const tokens = (rel?.[1] ?? rel?.[2] ?? rel?.[3] ?? '')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (tokens.length > 0 && tokens.every((t) => NON_LOADING_REL.has(t))) continue;
    yield tag;
  }
}

function* files(dir) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (['.html', '.css', '.js', '.mjs', '.svg'].includes(extname(p))) yield p;
  }
}

const findings = [];
for (const dir of process.argv.slice(2)) {
  for (const file of files(dir)) {
    const text = readFileSync(file, 'utf8');
    for (const re of RULES) {
      for (const m of text.matchAll(re)) findings.push(`${file}: ${m[0].slice(0, 120)}`);
    }
    for (const tag of linkFindings(text)) findings.push(`${file}: ${tag.slice(0, 120)}`);
  }
}
if (findings.length) {
  console.error(`Foreign-origin assets found:\n  - ${findings.join('\n  - ')}`);
  process.exit(1);
}
console.log(`No foreign-origin assets (${process.argv.slice(2).join(', ')})`);
