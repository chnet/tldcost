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
// The rest of a tag up to an attribute: quoted values are skipped as a whole, so a ">" inside a
// value (title="a>b") does not end the tag early and a src= inside a value is not an attribute.
// The alternatives start with different characters, so each character is read once (linear).
const TAG = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*`;
const RULES = [
  // src= on anything that fetches
  new RegExp(
    String.raw`<(?:script|img|iframe|source|video|audio|embed|track|input)\b${TAG}\bsrc\s*=${PRE}${FOREIGN}`,
    'gi',
  ),
  // SVG <image>, <use>, <script> and <feImage> load their href (or the older xlink:href)
  new RegExp(
    String.raw`<(?:image|use|script|feImage)\b${TAG}\s(?:xlink:)?href\s*=${PRE}${FOREIGN}`,
    'gi',
  ),
  // <base href> turns every relative URL of the page into one on that origin
  new RegExp(String.raw`<base\b${TAG}\shref\s*=${PRE}${FOREIGN}`, 'gi'),
  // CSS url(...) and @import
  new RegExp(String.raw`url\(${PRE}${FOREIGN}`, 'gi'),
  new RegExp(String.raw`@import(?:\s*url\(|\s|(?=["']))${PRE}${FOREIGN}`, 'gi'),
  // CSS image-set() (also -webkit-image-set()) takes plain strings besides url(): a quoted string
  // with another origin anywhere in its list loads from there. Quoted strings and nested
  // parentheses (url(), type()) are skipped as a whole, so a ")" inside them does not end it.
  // The four alternatives never match the same text (a string, a parenthesis group, one other
  // character), there is no \s* before the list (white space is one of the "other" characters),
  // and the quote before the URL comes right before its \s*, so a long list or a long run of white
  // space without a foreign URL is rejected in linear time.
  new RegExp(
    String.raw`image-set\((?:"[^"]*"|'[^']*'|\([^()]*\)|[^"'()])*?["']\s*${FOREIGN}`,
    'gi',
  ),
  // srcset / poster / object data
  new RegExp(String.raw`\b(?:srcset|poster|data)\s*=${PRE}${FOREIGN}`, 'gi'),
];

// <link> with a foreign href counts unless every rel token is canonical or alternate (they load
// nothing). Any other token (icon, apple-touch-icon, manifest, preload, prefetch, modulepreload,
// stylesheet, author, search, next, ...), an unknown one or no rel at all counts, so "alternate
// icon" or "alternate stylesheet" do too. The site needs no other rel with a foreign href.
const NON_LOADING_REL = new Set(['canonical', 'alternate']);
const LINK = new RegExp(String.raw`<link\b${TAG}>`, 'gi');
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

// Module imports and re-exports from another origin, static and dynamic. Checked in .js and .mjs
// files and in inline <script> elements of HTML and SVG (the CSP blocks them at run time; this
// keeps the build evidence). A quote always comes right before the URL, so \s* there is linear.
const IMPORTS = [
  // import x from "…", import{a}from"…" (minified), import "…"; the clause up to `from` cannot
  // contain a quote, a bracket or `;`, and no two runs of white space meet (linear time)
  new RegExp(String.raw`\bimport(?:[^;"'\`()]*?\bfrom)?\s*["'\`]\s*${FOREIGN}`, 'g'),
  // import("…") and import(`…`)
  new RegExp(String.raw`\bimport\s*\(\s*["'\`]\s*${FOREIGN}`, 'g'),
  // export … from "…"
  new RegExp(String.raw`\bexport\b[^;"'\`()]*?\bfrom\s*["'\`]\s*${FOREIGN}`, 'g'),
];
const INLINE_SCRIPT = new RegExp(String.raw`<script\b${TAG}>([\s\S]*?)</script\s*>`, 'gi');

// Character references the browser decodes in an attribute value before it reads the URL:
// "&#104;ttps:", "&#x2F;&#x2F;", "&sol;&sol;". Only characters that can start a URL are decoded,
// never < > " ' or &, so escaped markup in the text stays text. Numeric references may lack the
// semicolon (browsers still decode them); named ones need it.
const NAMED_REFS = { colon: ':', sol: '/', bsol: '\\', period: '.', tab: '\t', newline: '\n' };
const URL_CHAR = /^[A-Za-z0-9:/\\.\s]$/;
function decodeRefs(text) {
  return text.replace(
    /&(?:#(\d{1,7});?|#[xX]([0-9a-fA-F]{1,6});?|([A-Za-z]+);)/g,
    (ref, dec, hex, name) => {
      const cp = dec !== undefined ? Number(dec) : hex !== undefined ? parseInt(hex, 16) : -1;
      const ch = cp >= 0 ? (cp <= 0x10ffff ? String.fromCodePoint(cp) : '') : NAMED_REFS[name];
      return ch && URL_CHAR.test(ch) ? ch : ref;
    },
  );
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
    const raw = readFileSync(file, 'utf8');
    const markup = ['.html', '.svg'].includes(extname(file));
    // markup is read as the browser reads attribute values, with character references decoded
    const text = markup ? decodeRefs(raw) : raw;
    for (const re of RULES) {
      for (const m of text.matchAll(re)) findings.push(`${file}: ${m[0].slice(0, 120)}`);
    }
    for (const tag of linkFindings(text)) findings.push(`${file}: ${tag.slice(0, 120)}`);
    const scripts = markup ? [...raw.matchAll(INLINE_SCRIPT)].map((m) => m[1] ?? '') : [raw];
    if (markup || ['.js', '.mjs'].includes(extname(file))) {
      for (const js of scripts) {
        for (const re of IMPORTS) {
          for (const m of js.matchAll(re)) findings.push(`${file}: ${m[0].slice(0, 120)}`);
        }
      }
    }
  }
}
if (findings.length) {
  console.error(`Foreign-origin assets found:\n  - ${findings.join('\n  - ')}`);
  process.exit(1);
}
console.log(`No foreign-origin assets (${process.argv.slice(2).join(', ')})`);
