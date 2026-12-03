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
// The alternatives start with different characters, so each character is read once. A "<" outside
// a quoted value ends the scan as well: without it, every tag opening in a file without ">" (e.g.
// '<script ' x 64000 in a bundle) would scan to the end of the file, which is quadratic. The site
// writes no unquoted attribute value with a "<" (the build escapes it).
const TAG = String.raw`(?:[^<>"']|"[^"]*"|'[^']*')*`;
// Rules bound to a tag. In HTML and SVG the same rules are applied to the tags the tokenizer below
// reads (startTags), in other files (scripts, styles) to the text with these patterns.
const TAG_RULES = [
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
];
const RULES = [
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

/** The <link> tag text when it loads from another origin, else undefined. */
function linkFinding(tag) {
  if (!LINK_FOREIGN_HREF.test(tag)) return undefined;
  const rel = LINK_REL.exec(tag);
  const tokens = (rel?.[1] ?? rel?.[2] ?? rel?.[3] ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length > 0 && tokens.every((t) => NON_LOADING_REL.has(t))) return undefined;
  return tag;
}

function* linkFindings(text) {
  for (const [tag] of text.matchAll(LINK)) {
    const found = linkFinding(tag);
    if (found) yield found;
  }
}

// Module imports and re-exports from another origin, static and dynamic. Checked in .js and .mjs
// files and in inline <script> elements of HTML and SVG (the CSP blocks them at run time; this
// keeps the build evidence). A quote always comes right before the URL, so \s* there is linear.
// One character of an import/export clause: no quote, bracket or `;`, and not the start of the
// next import or export.
const CLAUSE = String.raw`(?:(?!\b(?:import|export)\b)[^;"'\`()])`;
const IMPORTS = [
  // import x from "…", import{a}from"…" (minified), import "…"; the clause up to `from` cannot
  // contain a quote, a bracket or `;`, and no two runs of white space meet (linear time); it also
  // stops at the next import or export, so many of them without `from` are not quadratic
  new RegExp(String.raw`\bimport(?:${CLAUSE}*?\bfrom)?\s*["'\`]\s*${FOREIGN}`, 'g'),
  // import("…") and import(`…`)
  new RegExp(String.raw`\bimport\s*\(\s*["'\`]\s*${FOREIGN}`, 'g'),
  // export … from "…"
  new RegExp(String.raw`\bexport\b${CLAUSE}*?\bfrom\s*["'\`]\s*${FOREIGN}`, 'g'),
];

// Inline <script> elements of HTML and SVG, found in one pass like a browser reads them: an
// element starts at an opening tag and ends at the next </script> or at the end of the file; a
// "<script" inside it is text.
// Each opening that has no </script> after it would otherwise scan to the end of the file.
const SCRIPT_TAGS = new RegExp(String.raw`<script\b${TAG}>|</script\s*>`, 'gi');
function inlineScripts(text) {
  const out = [];
  let start = -1;
  for (const m of text.matchAll(SCRIPT_TAGS)) {
    if (m[0][1] !== '/') {
      if (start < 0) start = m.index + m[0].length;
    } else if (start >= 0) {
      out.push(text.slice(start, m.index));
      start = -1;
    }
  }
  // an element without </script> runs to the end of the file (the browser runs it as well)
  if (start >= 0) out.push(text.slice(start));
  return out;
}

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

// Start tags of HTML and SVG, read in one pass like the HTML tokenizer: a tag runs to the first ">"
// outside a quoted value; an attribute value is "…", '…' or unquoted up to white space or ">". So
// an apostrophe inside an unquoted value (alt=it's) is text and the attributes after it are still
// read. Quoted values that contain a "<" are read again for tags inside them (a tag in a title or
// a data attribute is reported, as by the patterns); unquoted ones get the tag patterns once. Every
// character is read at most three times, and the nesting depth is at most two.
const WS = /[\t\n\f\r ]/;
function* startTags(text, from = 0, to = text.length) {
  let i = from;
  while (i < to) {
    const lt = text.indexOf('<', i);
    if (lt < 0 || lt >= to) return;
    if (!/[A-Za-z]/.test(text[lt + 1] ?? '')) {
      i = lt + 1;
      continue;
    }
    let j = lt + 1;
    while (j < to && !WS.test(text[j]) && text[j] !== '/' && text[j] !== '>') j++;
    const name = text.slice(lt + 1, j).toLowerCase();
    const attrs = [];
    let closed = false;
    while (j < to) {
      while (j < to && (WS.test(text[j]) || text[j] === '/')) j++;
      if (j >= to) break;
      if (text[j] === '>') {
        closed = true;
        break;
      }
      const ns = j;
      j++; // the first character of a name may be "="
      while (j < to && !WS.test(text[j]) && !'/>='.includes(text[j])) j++;
      const attr = { name: text.slice(ns, j).toLowerCase(), value: null, at: -1, quoted: false };
      let k = j;
      while (k < to && WS.test(text[k])) k++;
      if (text[k] === '=') {
        k++;
        while (k < to && WS.test(text[k])) k++;
        const q = text[k];
        if (q === '"' || q === "'") {
          const e = text.indexOf(q, k + 1);
          const end = e < 0 || e >= to ? to : e;
          attr.at = k + 1;
          attr.quoted = true;
          attr.value = text.slice(k + 1, end);
          j = Math.min(end + 1, to);
        } else {
          let e = k;
          while (e < to && !WS.test(text[e]) && text[e] !== '>') e++;
          attr.at = k;
          attr.value = text.slice(k, e);
          j = e;
        }
      }
      attrs.push(attr);
    }
    const end = closed ? j + 1 : to;
    yield { name, attrs, start: lt, end, closed };
    for (const a of attrs) {
      // only quoted values are read again: inside one the other quote ends any nested value, so
      // the depth stays at two (an unquoted value is checked with the patterns, see tagFindings)
      if (a.quoted && a.value?.includes('<')) yield* startTags(text, a.at, a.at + a.value.length);
    }
    i = end;
  }
}

const FOREIGN_VALUE = new RegExp(String.raw`^\s*${FOREIGN}`, 'i');
// a tag name as the patterns read it: the name, or the name followed by a non-word character
const tagIs = (name, names) =>
  names.some((n) => name === n || (name.startsWith(n) && /\W/.test(name[n.length])));
const SRC_TAGS = ['script', 'img', 'iframe', 'source', 'video', 'audio', 'embed', 'track', 'input'];
const HREF_TAGS = ['image', 'use', 'script', 'feimage'];
// src as the patterns read it (\bsrc): also data-src, :src
const isSrc = (attr) => /(?:^|[^A-Za-z0-9_])src$/.test(attr);

/** Findings of the tag rules for one HTML or SVG text, through the tokenizer (linear). */
function* tagFindings(text) {
  for (const tag of startTags(text)) {
    const checks = [
      [tagIs(tag.name, SRC_TAGS), isSrc],
      [tagIs(tag.name, HREF_TAGS), (a) => a === 'href' || a === 'xlink:href'],
      [tagIs(tag.name, ['base']), (a) => a === 'href'],
    ];
    for (const [applies, attrOk] of checks) {
      if (!applies) continue;
      // the last matching attribute, as the greedy patterns report it
      let hit = -1;
      for (const a of tag.attrs) {
        const m = a.value !== null && attrOk(a.name) ? FOREIGN_VALUE.exec(a.value) : null;
        if (m) hit = a.at + m[0].length;
      }
      if (hit >= 0) yield text.slice(tag.start, hit);
    }
    // a tag in an unquoted value (a=<img/src=//…>): the patterns, once, on that value only
    for (const a of tag.attrs) {
      if (a.quoted || !a.value?.includes('<')) continue;
      for (const re of TAG_RULES) for (const m of a.value.matchAll(re)) yield m[0];
    }
    if (tag.closed && tagIs(tag.name, ['link'])) {
      const found = linkFinding(text.slice(tag.start, tag.end));
      if (found) yield found;
    }
  }
}

const findings = [];
for (const dir of process.argv.slice(2)) {
  for (const file of files(dir)) {
    const raw = readFileSync(file, 'utf8');
    const markup = ['.html', '.svg'].includes(extname(file));
    // markup is read as the browser reads attribute values, with character references decoded
    const text = markup ? decodeRefs(raw) : raw;
    if (markup) {
      for (const f of tagFindings(text)) findings.push(`${file}: ${f.slice(0, 120)}`);
    } else {
      for (const re of TAG_RULES) {
        for (const m of text.matchAll(re)) findings.push(`${file}: ${m[0].slice(0, 120)}`);
      }
    }
    for (const re of RULES) {
      for (const m of text.matchAll(re)) findings.push(`${file}: ${m[0].slice(0, 120)}`);
    }
    if (!markup) {
      for (const tag of linkFindings(text)) findings.push(`${file}: ${tag.slice(0, 120)}`);
    }
    const scripts = markup ? inlineScripts(raw) : [raw];
    if (markup || ['.js', '.mjs'].includes(extname(file))) {
      for (const js of scripts) {
        for (const re of IMPORTS) {
          for (const m of js.matchAll(re)) findings.push(`${file}: ${m[0].slice(0, 120)}`);
        }
      }
    }
  }
}
// exitCode, not exit(): a long list on stderr must be written in full before the process ends
// (process.exit can cut off output to a pipe that is not written synchronously, e.g. on macOS)
if (findings.length) {
  console.error(`Foreign-origin assets found:\n  - ${findings.join('\n  - ')}`);
  process.exitCode = 1;
} else {
  console.log(`No foreign-origin assets (${process.argv.slice(2).join(', ')})`);
}
