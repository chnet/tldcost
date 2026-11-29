// tests/check-provider-table.mjs: the provider table on /methodik/ must list exactly the providers of
// the build's data directory (a reused Astro data store showed the providers of another build).
import { describe, expect, it } from 'vitest';
import { PROVIDER_TABLE_HEADERS } from '../../src/lib/provider-sources.mjs';
import { PROVIDER_TABLE_PAGES, cellText, providerTableFindings } from '../check-provider-table.mjs';

const DE = ['Anbieter', 'Erhebung', 'Anmerkung'];
const table = (header: string[], rows: string[]) =>
  '<table>\n<thead>\n<tr>\n' +
  header.map((h) => `<th>${h}</th>\n`).join('') +
  '</tr>\n</thead>\n<tbody>\n' +
  rows.map((r) => `<tr>\n<td>${r}</td>\n<td>von Hand erfasst</td>\n<td>–</td>\n</tr>\n`).join('') +
  '</tbody>\n</table>';
const page = (...parts: string[]) => `<main><h2>Erhebung</h2>${parts.join('<p>x</p>')}</main>`;

describe('providerTableFindings', () => {
  it('passes when the table lists exactly the providers of the data', () => {
    const html = page(table(DE, ['Alpha Domains', 'Bravo Registry']));
    expect(providerTableFindings(html, DE, ['Bravo Registry', 'Alpha Domains'])).toEqual([]);
  });

  it('reports a provider of another data directory and a missing one', () => {
    const html = page(table(DE, ['Alpha Domains', 'IONOS']));
    expect(providerTableFindings(html, DE, ['Alpha Domains', 'Bravo Registry'])).toEqual([
      'provider table: "IONOS" is not a provider of the data',
      'provider table: provider "Bravo Registry" of the data is missing',
    ]);
  });

  it('reports a name shown twice', () => {
    const html = page(table(DE, ['Alpha Domains', 'Alpha Domains']));
    expect(providerTableFindings(html, DE, ['Alpha Domains'])).toEqual([
      'provider table: "Alpha Domains" appears twice',
    ]);
  });

  it('finds the table by its header only, and needs it exactly once', () => {
    const other = table(['TLD', 'Preis', 'Anmerkung'], ['de']);
    expect(providerTableFindings(page(other), DE, ['Alpha Domains'])).toEqual([
      'provider table (header Anbieter | Erhebung | Anmerkung): found 0, expected 1',
    ]);
    const twice = page(table(DE, ['Alpha Domains']), table(DE, ['Alpha Domains']));
    expect(providerTableFindings(twice, DE, ['Alpha Domains'])).toEqual([
      'provider table (header Anbieter | Erhebung | Anmerkung): found 2, expected 1',
    ]);
    // the header must match in order, not only as a set of words
    const swapped = table(['Erhebung', 'Anbieter', 'Anmerkung'], ['Alpha Domains']);
    expect(providerTableFindings(page(swapped), DE, ['Alpha Domains'])).toEqual([
      'provider table (header Anbieter | Erhebung | Anmerkung): found 0, expected 1',
    ]);
    const withOther = page(other, table(DE, ['Alpha Domains']));
    expect(providerTableFindings(withOther, DE, ['Alpha Domains'])).toEqual([]);
  });

  it('reads names with markup and entities as text', () => {
    const html = page(table(DE, ['<a href="/x">Host&nbsp;Europe</a>', 'A &amp; B &#x2013; C']));
    expect(providerTableFindings(html, DE, ['Host\u00a0Europe', 'A & B – C'])).toEqual([]);
  });
});

describe('cellText and pages', () => {
  it('strips tags, decodes entities and collapses whitespace', () => {
    expect(cellText(' <code>manual</code>\n  &lt;x&gt; &#39;y&#39; ')).toBe("manual x 'y'");
  });

  it('never returns a "<" or ">", also not from decoded entities or nested and open tags', () => {
    // decoding comes after the tag removal, so an escaped tag must not come back as markup
    expect(cellText('&lt;script&gt;x')).toBe('scriptx');
    expect(cellText('&#60;script&#x3e;x &LT;b&GT;')).toBe('scriptx b');
    // nested tags: the inner ">" ends the tag, the rest is text, the lone ">" goes
    expect(cellText('<<b>b>x')).toBe('bx');
    expect(cellText('<scr<script>ipt>alert(1)')).toBe('iptalert(1)');
    // a "<" that is never closed drops the rest of the cell
    expect(cellText('Alpha <b')).toBe('Alpha');
    expect(cellText('Alpha <')).toBe('Alpha');
    // a lone ">" outside a tag is dropped
    expect(cellText('a > b')).toBe('a b');
  });

  it('checks the DE and the EN methodology page with the headers of provider-sources.mjs', () => {
    expect(PROVIDER_TABLE_PAGES).toEqual([
      ['methodik/index.html', PROVIDER_TABLE_HEADERS.de],
      ['en/methodik/index.html', PROVIDER_TABLE_HEADERS.en],
    ]);
    // the same object, not a copy: a text change there changes the check here
    expect(PROVIDER_TABLE_PAGES[0]?.[1]).toBe(PROVIDER_TABLE_HEADERS.de);
    expect(PROVIDER_TABLE_PAGES[1]?.[1]).toBe(PROVIDER_TABLE_HEADERS.en);
    expect(PROVIDER_TABLE_HEADERS.de).toEqual(DE);
  });
});
