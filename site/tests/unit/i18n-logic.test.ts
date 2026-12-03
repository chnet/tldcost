// The text functions of the catalogues that carry logic (plural, optional parts, alternatives):
// each branch once, in German and English. The cases check only the part a branch adds or
// changes, not whole sentences, so a wording change by the owner needs no test change unless it
// removes a branch. Plain templates without logic are not tested here (e2e and check-i18n read them).
import { describe, expect, it } from 'vitest';
import type { NoteText } from '../../src/lib/payload';
import { de } from '../../src/i18n/de';
import { en } from '../../src/i18n/en';
import { siteDe } from '../../src/i18n/site-de';
import { siteEn } from '../../src/i18n/site-en';

/** Plain text of a note: German data parts as their text. */
const text = (n: NoteText | string): string =>
  typeof n === 'string'
    ? n
    : n.map((p) => (typeof p === 'string' ? p : 'de' in p ? p.de : p.en)).join('');

const tableBase = {
  shown: 3,
  total: 5,
  filtered: false,
  tld: 'de',
  filters: ['Land', 'Preis'],
  sort: 'Jahr 1',
  vat: 'gross' as const,
  asOf: null,
  best: null,
};

describe('table status', () => {
  it('counts providers, filtered or not, with the plural in English', () => {
    expect(en.table.status({ ...tableBase, shown: 1 })).toMatch(/^1 provider for \.de/);
    expect(en.table.status(tableBase)).toMatch(/^3 providers for \.de/);
    expect(de.table.status(tableBase)).toMatch(/^3 Anbieter für \.de/);
    const filtered = { ...tableBase, filtered: true };
    expect(en.table.status(filtered)).toMatch(
      /^3 of 5 providers for \.de · filtered by Land, Preis/,
    );
    expect(de.table.status(filtered)).toMatch(
      /^3 von 5 Anbietern für \.de · gefiltert nach Land, Preis/,
    );
    expect(en.table.status(tableBase)).not.toContain('filtered by');
    expect(de.table.status(tableBase)).not.toContain('gefiltert');
  });

  it('names gross or net', () => {
    expect(en.table.status(tableBase)).toContain('prices gross incl. VAT in €');
    expect(en.table.status({ ...tableBase, vat: 'net' })).toContain('prices net excl. VAT in €');
    expect(de.table.status(tableBase)).toContain('Preise brutto inkl. USt. in €');
    expect(de.table.status({ ...tableBase, vat: 'net' })).toContain('Preise netto ohne USt. in €');
  });

  it('shows no date, one date or a range', () => {
    const one = { oldest: '13 Nov 2026', newest: '13 Nov 2026' };
    const range = { oldest: '13 Nov 2026', newest: '15 Nov 2026' };
    expect(en.table.status(tableBase)).not.toContain('data ');
    expect(en.table.status({ ...tableBase, asOf: one })).toContain(' · data as of 13 Nov 2026');
    expect(en.table.status({ ...tableBase, asOf: range })).toContain(
      ' · data from 13 Nov 2026 to 15 Nov 2026',
    );
    expect(de.table.status(tableBase)).not.toContain('Datenstand');
    expect(de.table.status({ ...tableBase, asOf: one })).toContain(' · Datenstand 13 Nov 2026');
    expect(de.table.status({ ...tableBase, asOf: range })).toContain(
      ' · Datenstand vom 13 Nov 2026 bis 15 Nov 2026',
    );
  });

  it('explains the highlight for all or filtered providers', () => {
    expect(en.table.status(tableBase)).not.toContain('highlighted');
    expect(en.table.status({ ...tableBase, best: 'all' })).toContain('lowest value per column');
    expect(en.table.status({ ...tableBase, best: 'filtered' })).toContain(
      'lowest value among the filtered providers',
    );
    expect(de.table.status(tableBase)).not.toContain('hervorgehoben');
    expect(de.table.status({ ...tableBase, best: 'all' })).toContain('niedrigster Wert je Spalte');
    expect(de.table.status({ ...tableBase, best: 'filtered' })).toContain(
      'niedrigster Wert unter den gefilterten Anbietern',
    );
  });
});

describe('small alternatives', () => {
  it('filter panel with and without active filters', () => {
    expect(en.table.filterPanel(0)).toBe('Filters');
    expect(en.table.filterPanel(1)).toBe('Filters (1 active)');
    expect(en.table.filterPanel(2)).toBe('Filters (2 active)');
    expect(de.table.filterPanel(0)).toBe('Filter');
    expect(de.table.filterPanel(1)).toBe('Filter (1 aktiv)');
    expect(de.table.filterPanel(2)).toBe('Filter (2 aktiv)');
  });

  it('range filter labels with and without a unit', () => {
    expect(en.filters.ariaFrom('Year 1', '€')).toBe('Filter Year 1: from (€)');
    expect(en.filters.ariaFrom('Year 1', '')).toBe('Filter Year 1: from');
    expect(en.filters.ariaTo('Year 1', '€')).toBe('Filter Year 1: to (€)');
    expect(en.filters.ariaTo('Year 1', '')).toBe('Filter Year 1: to');
    expect(de.filters.ariaFrom('Jahr 1', '€')).toBe('Filter Jahr 1: von (€)');
    expect(de.filters.ariaFrom('Jahr 1', '')).toBe('Filter Jahr 1: von');
    expect(de.filters.ariaTo('Jahr 1', '€')).toMatch(/\(€\)$/);
    expect(de.filters.ariaTo('Jahr 1', '')).not.toContain('(');
  });

  it('price history caption, capped or per data state', () => {
    expect(en.detail.historyCaption('new', true)).toMatch(/^Last 12 changes, new/);
    expect(en.detail.historyCaption('new', false)).toMatch(/^Per data state, new/);
    expect(de.detail.historyCaption('neu', true)).toMatch(/^Letzte 12 Änderungen, neu/);
    expect(de.detail.historyCaption('neu', false)).toMatch(/^Je Datenstand, neu/);
  });

  it('years, caption, total and sort text with singular and plural', () => {
    expect([en.basket.years(1), en.basket.years(3)]).toEqual(['1 year', '3 years']);
    expect([de.basket.years(1), de.basket.years(3)]).toEqual(['1 Jahr', '3 Jahre']);
    expect(en.basket.caption(1, 'total')).toContain('over 1 year per provider');
    expect(en.basket.caption(5, 'total')).toContain('over 5 years per provider');
    expect(de.basket.caption(1, 'Gesamtpreis')).toContain('über 1 Jahr je Anbieter');
    expect(de.basket.caption(5, 'Gesamtpreis')).toContain('über 5 Jahre je Anbieter');
    expect([en.basket.total(1), en.basket.total(5)]).toEqual(['Total 1 yr', 'Total 5 yrs']);
    expect([en.basket.sortText('total', 'asc'), en.basket.sortText('total', 'desc')]).toEqual([
      'total, ascending',
      'total, descending',
    ]);
    expect([
      de.basket.sortText('Gesamtpreis', 'asc'),
      de.basket.sortText('Gesamtpreis', 'desc'),
    ]).toEqual(['Gesamtpreis aufsteigend', 'Gesamtpreis absteigend']);
  });
});

const basketBase = {
  shown: 2,
  providers: 4,
  filtered: false,
  filters: ['Land'],
  domains: 3,
  years: 5,
  mode: 'new' as const,
  vat: 'gross' as const,
  sort: 'total',
  best: null,
};

describe('portfolio status', () => {
  it('providers, domains and years with singular and plural', () => {
    const one = { ...basketBase, providers: 1, domains: 1, years: 1 };
    expect(en.basket.status(one)).toMatch(/^1 provider · 1 domain · 1 year · /);
    expect(en.basket.status(basketBase)).toMatch(/^4 providers · 3 domains · 5 years · /);
    expect(de.basket.status(one)).toMatch(/^1 Anbieter · 1 Domain · 1 Jahr · /);
    expect(de.basket.status(basketBase)).toMatch(/^4 Anbieter · 3 Domains · 5 Jahre · /);
  });

  it('filtered, mode, VAT and highlight', () => {
    const f = { ...basketBase, filtered: true, mode: 'transfer' as const, vat: 'net' as const };
    expect(en.basket.status(f)).toMatch(
      /^2 of 4 providers .*transfer of existing domains · prices net excl\. VAT in € · filtered by Land/,
    );
    expect(de.basket.status(f)).toMatch(
      /^2 von 4 Anbietern .*Transfer bestehender Domains · Preise netto ohne USt\. in € · gefiltert nach Land/,
    );
    expect(en.basket.status(basketBase)).toContain(
      'new registration · prices gross incl. VAT in €',
    );
    expect(de.basket.status(basketBase)).toContain(
      'Neuregistrierung · Preise brutto inkl. USt. in €',
    );
    expect(en.basket.status(basketBase)).not.toContain('highlighted');
    expect(en.basket.status({ ...basketBase, best: 'filtered' })).toContain(
      'among the filtered providers',
    );
    expect(en.basket.status({ ...basketBase, best: 'all' })).toContain('per column');
    expect(de.basket.status({ ...basketBase, best: 'filtered' })).toContain(
      'unter den gefilterten Anbietern',
    );
    expect(de.basket.status({ ...basketBase, best: 'all' })).toContain('je Spalte');
  });
});

describe('portfolio promotion note', () => {
  const base = { tld: 'de', conditions: null, until: null, max: null };

  it('with and without conditions and end date', () => {
    expect(text(en.basket.notes.promo(base))).toBe('Year 1 of .de is a promotional price.');
    expect(text(de.basket.notes.promo(base))).toBe('Jahr 1 von .de ist ein Aktionspreis.');
    const full = { ...base, conditions: 'nur Neukunden', until: '31 Dec 2026' };
    expect(text(en.basket.notes.promo(full))).toBe(
      'Year 1 of .de is a promotional price (provider’s wording, German): “nur Neukunden” Valid until 31 Dec 2026.',
    );
    expect(en.basket.notes.promo(full)).toContainEqual({ de: 'nur Neukunden' });
    expect(text(de.basket.notes.promo({ ...full, until: '31.12.2026' }))).toBe(
      'Jahr 1 von .de ist ein Aktionspreis: „nur Neukunden“ Gültig bis 31.12.2026.',
    );
  });

  it('with a limit of one or more domains', () => {
    expect(text(en.basket.notes.promo({ ...base, max: 1 }))).toContain('at most 1 domain of this');
    expect(text(en.basket.notes.promo({ ...base, max: 3 }))).toContain('at most 3 domains of this');
    expect(text(de.basket.notes.promo({ ...base, max: 1 }))).toContain('höchstens 1 Domain dieser');
    expect(text(de.basket.notes.promo({ ...base, max: 3 }))).toContain(
      'höchstens 3 Domains dieser',
    );
    expect(text(en.basket.notes.promo(base))).not.toContain('at most');
    expect(text(de.basket.notes.promo(base))).not.toContain('höchstens');
  });

  it('unlimited, with and without the provider quote', () => {
    const quoted = { ...base, unlimited: { quote: 'beliebig viele' } };
    const bare = { ...base, unlimited: { quote: null } };
    expect(text(en.basket.notes.promo(quoted))).toContain(
      'no limit per customer (provider’s wording, German: “beliebig viele”)',
    );
    expect(en.basket.notes.promo(quoted)).toContainEqual({ de: 'beliebig viele' });
    expect(text(en.basket.notes.promo(bare))).toContain('no limit per customer; we count');
    expect(text(de.basket.notes.promo(quoted))).toContain(
      'ohne Höchstzahl je Kunde („beliebig viele“); wir rechnen',
    );
    expect(text(de.basket.notes.promo(bare))).toContain('ohne Höchstzahl je Kunde; wir rechnen');
    expect(text(en.basket.notes.promo({ ...base, unlimited: null }))).not.toContain('no limit');
  });
});

describe('portfolio transfer term note', () => {
  it('with and without the provider quote and the source', () => {
    expect(text(en.basket.notes.term('de', null, null))).not.toMatch(/“|Source/);
    const en2 = en.basket.notes.term('de', 'inkl. 12 Monate', 'https://x.example/agb');
    expect(en2).toContainEqual({ de: 'inkl. 12 Monate' });
    expect(text(en2)).toMatch(/ “inkl\. 12 Monate” Source: https:\/\/x\.example\/agb$/);
    expect(text(de.basket.notes.term('de', null, null))).not.toMatch(/„|Quelle/);
    expect(text(de.basket.notes.term('de', 'inkl. 12 Monate', 'https://x.example/agb'))).toMatch(
      / „inkl\. 12 Monate“ Quelle: https:\/\/x\.example\/agb$/,
    );
  });
});

describe('build texts', () => {
  it('term years: first payment and renewal only when longer than one year', () => {
    expect(siteEn.notes.termYears(1, 1)).not.toMatch(/first payment|Each renewal/);
    expect(siteEn.notes.termYears(2, 3)).toMatch(
      /The first payment covers 2 years\..*Each renewal covers 3 years\./,
    );
    expect(siteDe.notes.termYears(1, 1)).not.toMatch(/erste Zahlung|Jede Verlängerung/);
    expect(siteDe.notes.termYears(2, 3)).toMatch(
      /Die erste Zahlung deckt 2 Jahre ab\..*Jede Verlängerung deckt 3 Jahre ab\./,
    );
  });

  it('German promotion note: conditions and end date stated or not', () => {
    expect(text(siteDe.notes.promo(null, null))).toContain(
      'Bedingungen laut Anbieter nicht angegeben.',
    );
    expect(text(siteDe.notes.promo(null, null))).toContain('Laufzeit der Aktion nicht angegeben.');
    expect(text(siteDe.notes.promo('Nur Neukunden.', '31.12.2026'))).toContain(
      'Bedingungen: Nur Neukunden.',
    );
    expect(text(siteEn.notes.promo(null, null))).toBe(
      'Promotional price in the first year. Conditions not stated by the provider. The end of the promotion is not stated. From year 2 the renewal price applies.',
    );
  });

  it('German TLD page lead: one date or a range', () => {
    expect(siteDe.pages.tld.lead('de', 1, '13.11.2026', '13.11.2026')).toBe(
      'Preise von 1 Anbieter für .de. Datenstand vom 13.11.2026.',
    );
    expect(siteDe.pages.tld.lead('de', 2, '13.11.2026', '15.11.2026')).toBe(
      'Preise von 2 Anbietern für .de. Datenstand vom 13.11.2026 bis 15.11.2026.',
    );
  });

  it('TLD description and API extension count with singular and plural', () => {
    expect(siteEn.pages.tld.description('de', 1)).toContain('from 1 provider with');
    expect(siteEn.pages.tld.description('de', 4)).toContain('from 4 providers with');
    expect(siteDe.pages.tld.description('de', 1)).toContain('von 1 Anbieter mit');
    expect(siteDe.pages.tld.description('de', 4)).toContain('von 4 Anbietern mit');
    expect(siteEn.pages.api.tldCount(1, '.de')).toBe('Currently 1 extension: .de.');
    expect(siteEn.pages.api.tldCount(2, '.de, .com')).toBe('Currently 2 extensions: .de, .com.');
    expect(siteDe.pages.api.tldCount(1, '.de')).toBe('Aktuell 1 Endung: .de.');
    expect(siteDe.pages.api.tldCount(2, '.de, .com')).toBe('Aktuell 2 Endungen: .de, .com.');
  });
});
