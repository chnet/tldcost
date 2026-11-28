import { fileURLToPath } from 'node:url';
import { computeTco, effectiveContract, type EvidenceMethod } from '@tldcost/core';
import { loadData } from '@tldcost/core/load';
import { describe, expect, it } from 'vitest';
import { COLUMN_IDS } from '../../src/lib/columns';
import { LOCALES } from '../../src/i18n';
import {
  buildPayload,
  MANUAL_STALE_DATA_DAYS,
  NOTE_VAT_NOT_STATED,
  STALE_DATA_DAYS,
} from '../../src/lib/rows';
import { bestForView, footnotes, orderedRows, sortableRows } from '../../src/lib/view';
import { defaultState } from '../../src/lib/url-state';
import { MANUAL_MAX_AGE_DAYS } from '../../../scripts/update-data-report.mjs';

const FIXTURES = fileURLToPath(new URL('../fixtures/data', import.meta.url));
const data = loadData(FIXTURES);
const payload = buildPayload(data);

describe('buildPayload', () => {
  it('has the TLDs in concept order and rows sorted by key', () => {
    expect(payload.tlds).toEqual(['de', 'com', 'io']);
    const keys = payload.rows.map((r) => r.key);
    expect(keys).toEqual([...keys].sort());
  });

  it('takes every amount from @tldcost/core (no own price maths)', () => {
    for (const offer of data.offers) {
      const provider = data.providers.find((p) => p.id === offer.provider);
      const row = payload.rows.find((r) => r.key === `${offer.provider}/${offer.tld}`);
      if (!provider || !row || offer.currency !== 'EUR') continue;
      for (const mode of ['gross', 'net'] as const) {
        const t3 = computeTco(offer, 3, { mode, provider });
        expect(row[mode].sum_3y).toBe(t3.sum);
        expect(row[mode].year1).toBe(t3.perYear[0] ?? null);
      }
      const c = effectiveContract(offer, provider);
      expect(row.common.notice_days).toBe(c.notice_period_days);
    }
  });

  it('offer.contract wins, provider.terms fills the gaps', () => {
    const fox = payload.rows.find((r) => r.key === 'foxtrot/de');
    expect(fox?.common.notice_days).toBe(14); // only in provider.terms
  });

  it('converts USD with the ECB rate and adds a footnote with the rate date', () => {
    const echo = payload.rows.find((r) => r.key === 'echo/de');
    expect(echo?.gross.year1).toBe(Math.round(600 / 1.0834));
    expect(echo?.notes).toContain('fx-USD-2026-11-11');
    expect(payload.notes['fx-USD-2026-11-11']).toContain('11.11.2026');
    expect(echo?.notes).toContain(NOTE_VAT_NOT_STATED);
    expect(echo?.gross.sum_3y).toBe(echo?.net.sum_3y); // no VAT statement: same in both modes
  });

  it('foreign market display (owner decision 2026-11-19): converted, VAT added, a market note per mode', () => {
    const provider = data.providers.find((p) => p.id === 'alpha')!;
    const base = data.offers.find((o) => o.provider === 'alpha' && o.tld === 'de')!;
    const offer = {
      ...base,
      currency: 'USD',
      vat_included: false,
      price: { ...base.price, setup: 0, year1: 1299, year1_regular: 1299, renewal: 1299 },
      promo: null,
      foreign_market: { country: 'US', currency: 'USD', quote: 'Domainpreise in USD: .de 12,99' },
      evidence: { ...base.evidence, fetched_at: '2026-11-12T06:00:00Z' },
    };
    const build = (locale?: 'en') =>
      buildPayload(
        { providers: [provider], offers: [offer], fx: data.fx },
        locale ? { locale: LOCALES.en } : {},
      );
    const de = build();
    const row = de.rows[0]!;
    // 12.99 USD at 1.0834 USD per EUR (ECB 2026-11-11, the last table on or before the fetch),
    // plus 19 %, rounded once: 1299 / 1.0834 * 1.19 = 1426.81 -> 1427
    expect(row.gross.year1).toBe(1427);
    expect(row.net.year1).toBe(Math.round(1299 / 1.0834)); // 1199
    const id = 'market-US-USD-2026-11-11-1900';
    const netId = 'market-net-US-USD-2026-11-11';
    // a cell note per VAT mode on the price cells, no row note
    expect(row.notes).toEqual([]);
    expect(row.cellNotes.gross.year1).toEqual([id]);
    expect(row.cellNotes.gross.renewal).toEqual([id]);
    expect(row.cellNotes.net.year1).toEqual([netId]);
    expect(row.cellNotes.net.renewal).toEqual([netId]);
    expect(JSON.stringify(row.cellNotes.gross)).not.toContain(netId);
    expect(JSON.stringify(row.cellNotes.net)).not.toContain(id);
    // gross: the owner's wording verbatim; net: without the VAT part
    expect(de.notes[id]).toBe(
      'US-Preis, umgerechnet zum Kurs vom 11.11.2026, zzgl. 19 % MwSt.; der Preis für Kunden in Deutschland kann abweichen.',
    );
    expect(de.notes[netId]).toBe(
      'US-Preis, umgerechnet zum Kurs vom 11.11.2026; der Preis für Kunden in Deutschland kann abweichen.',
    );
    // neither the generic FX note nor the net-price note: the market notes cover both
    expect(
      Object.keys(de.notes).filter((k) => k.startsWith('fx-') || k.startsWith('vat-')),
    ).toEqual([]);
    const en = build('en');
    expect(en.notes[id]).toBe(
      'US price, converted at the rate of 11 Nov 2026, plus 19% VAT; the price for customers in Germany may differ.',
    );
    expect(en.notes[netId]).toBe(
      'US price, converted at the rate of 11 Nov 2026; the price for customers in Germany may differ.',
    );
    // the same offer without foreign_market keeps the generic notes
    const withoutMarket: Partial<typeof offer> = { ...offer };
    delete withoutMarket.foreign_market;
    // the note names the date of the ECB table used (fx.date), not the fetch date: here the
    // fetch is on 12.11., the newest table on or before it is 11.11.; a later table is not used
    const later = { ...data.fx[0]!, date: '2026-11-13', rates: { USD: 1.2 } };
    const fallback = buildPayload({
      providers: [provider],
      offers: [offer],
      fx: [...data.fx, later],
    });
    expect(fallback.rows[0]?.cellNotes.gross.year1).toEqual([id]);
    expect(fallback.notes[id]).toContain('vom 11.11.2026,');
    expect(fallback.notes[id]).not.toContain('12.11.2026');
    expect(fallback.rows[0]?.gross.year1).toBe(1427);
    const plain = buildPayload({
      providers: [provider],
      offers: [withoutMarket as typeof base],
      fx: data.fx,
    });
    expect(plain.rows[0]?.notes).toEqual(['fx-USD-2026-11-11']);
  });

  it('provider vat_rate null (non-EU): no VAT statement as stated, stated VAT without rate unknown', () => {
    const provider = { ...data.providers.find((p) => p.id === 'echo')!, vat_rate: null };
    const offer = data.offers.find((o) => o.provider === 'echo' && o.tld === 'com')!;
    const stated = payload.rows.find((r) => r.key === 'echo/com')!;
    const asStated = buildPayload({ providers: [provider], offers: [offer], fx: data.fx }).rows[0];
    expect(asStated?.gross).toEqual(stated.gross);
    expect(asStated?.net).toEqual(stated.net);
    const net = buildPayload({
      providers: [provider],
      offers: [{ ...offer, vat_included: false }],
      fx: data.fx,
    }).rows[0];
    expect(net?.gross.renewal).toBeNull();
    expect(net?.gross.sum_3y).toBeNull();
    expect(net?.net.renewal).toBe(stated.net.renewal);
  });

  it('no VAT statement (owner decision 2026-11-28, #27): the name footnote on every price cell, both views', () => {
    // money and TCO cells (rows.ts PRICE_COLUMNS)
    const priceCols = ['setup', 'year1', 'year2', 'year3', 'sum_2y', 'sum_3y', 'sum_5y', 'renewal', 'transfer_in', 'transfer_out']; // prettier-ignore
    const none = data.offers
      .filter((o) => o.vat_included === null)
      .map((o) => `${o.provider}/${o.tld}`);
    expect(none.sort()).toEqual(['echo/com', 'echo/de']); // derived from the data, no name list
    for (const row of payload.rows) {
      for (const vat of ['gross', 'net'] as const) {
        const marked = Object.entries(row.cellNotes[vat])
          .filter(([, ids]) => ids.includes(NOTE_VAT_NOT_STATED))
          .map(([col]) => col)
          .sort();
        const priced = priceCols.filter((c) => row[vat][c] !== null && row[vat][c] !== undefined);
        // every price cell with an amount of such a row, no other cell, no other row
        expect(marked).toEqual(none.includes(row.key) ? priced.sort() : []);
      }
      // the name keeps its note
      expect(row.notes.includes(NOTE_VAT_NOT_STATED)).toBe(none.includes(row.key));
    }
    const echo = payload.rows.find((r) => r.key === 'echo/de')!;
    expect(echo.cellNotes.gross['transfer_in']).toBeUndefined(); // no amount, no marker
    expect(echo.cellNotes.net['year1']).toContain(NOTE_VAT_NOT_STATED);
    // no new symbol and no new text: one footnote, numbered once, its text unchanged
    expect(payload.notes[NOTE_VAT_NOT_STATED]).toBe(LOCALES.de.s.notes.vatNotStated);
    expect(Object.keys(payload.notes).filter((id) => id.startsWith('vat-not-stated'))).toEqual([
      NOTE_VAT_NOT_STATED,
    ]);
    const s = { ...defaultState({ tlds: payload.tlds }), tld: 'de' };
    for (const vat of ['gross', 'net'] as const) {
      const numbers = footnotes(orderedRows(payload, { ...s, vat }), undefined, vat);
      expect(numbers.has(NOTE_VAT_NOT_STATED)).toBe(true);
      expect([...numbers.values()]).toEqual([...Array(numbers.size).keys()].map((i) => i + 1));
    }
  });

  it('the cell marker changes no value and no lowest-value highlighting (owner decision 2026-11-28, #27)', () => {
    const strip = (cells: Record<string, string[]>) =>
      Object.fromEntries(
        Object.entries(cells).map(([c, ids]) => [
          c,
          ids.filter((id) => id !== NOTE_VAT_NOT_STATED),
        ]),
      );
    const stripped = {
      ...payload,
      rows: payload.rows.map((r) => ({
        ...r,
        cellNotes: { gross: strip(r.cellNotes.gross), net: strip(r.cellNotes.net) },
      })),
    };
    const now = Date.parse('2026-11-28T00:00:00Z');
    for (const tld of payload.tlds) {
      for (const vat of ['gross', 'net'] as const) {
        const s = { ...defaultState({ tlds: payload.tlds }), tld, vat };
        const a = bestForView(payload, s, orderedRows(payload, s, now), now);
        const b = bestForView(stripped, s, orderedRows(stripped, s, now), now);
        expect([...a.cells].sort()).toEqual([...b.cells].sort());
      }
    }
    // the cheapest .com year 1 is the USD row without VAT statement: highlighted and marked
    const s = { ...defaultState({ tlds: payload.tlds }), tld: 'com' };
    const best = bestForView(payload, s, orderedRows(payload, s, now), now);
    expect(best.cells.has('echo/com|year1')).toBe(true);
    expect(payload.rows.find((r) => r.key === 'echo/com')?.cellNotes.gross['year1']).toContain(
      NOTE_VAT_NOT_STATED,
    );
  });

  it('marks the operator in the provider metadata only, never in a row', () => {
    expect(payload.providers['charlie']?.operator).toBe(true);
    expect(payload.providers['bravo']?.operator).toBe(false);
    for (const r of payload.rows) expect(JSON.stringify(r)).not.toContain('operator');
  });

  it('the rows handed to sortRows carry no operator information', () => {
    for (const tld of payload.tlds) {
      for (const r of sortableRows(payload, tld, 'gross')) {
        expect(Object.keys(r).sort()).toEqual(['key', 'providerId', 'values']);
        expect(Object.keys(r.values).every((k) => k !== 'operator')).toBe(true);
      }
    }
  });

  it('marks data as stale after 14 days, manual offers only after 30 (as the data update)', () => {
    expect(STALE_DATA_DAYS).toBe(14);
    expect(MANUAL_STALE_DATA_DAYS).toBe(30);
    // the weekly data update warns about manual offers from the same age on
    expect(MANUAL_STALE_DATA_DAYS).toBe(MANUAL_MAX_AGE_DAYS);
    const provider = data.providers.find((p) => p.id === 'alpha')!;
    const base = data.offers.find((o) => o.provider === 'alpha' && o.tld === 'de')!;
    const today = '2026-12-01';
    const stale = (method: EvidenceMethod, daysOld: number) => {
      const at = new Date(`${today}T09:00:00Z`);
      at.setUTCDate(at.getUTCDate() - daysOld);
      const fetched_at = at.toISOString().replace('.000Z', 'Z');
      const offer = { ...base, evidence: { ...base.evidence, method, fetched_at } };
      const p = buildPayload({ providers: [provider], offers: [offer], fx: data.fx }, { today });
      return p.rows[0]?.detail.dataStale;
    };
    expect(stale('manual', 15)).toBe(false);
    expect(stale('manual', 30)).toBe(false);
    expect(stale('manual', 31)).toBe(true);
    expect(stale('scrape', 14)).toBe(false);
    expect(stale('scrape', 15)).toBe(true);
    expect(stale('api', 15)).toBe(true);
  });

  it('empty data gives an empty payload', () => {
    const empty = buildPayload({ providers: [], offers: [], fx: [] });
    expect(empty).toEqual({ version: 1, tlds: [], providers: {}, rows: [], notes: {} });
  });
});

describe('view', () => {
  it('default view: .de by sum_3y ascending, operator not first, nulls last', () => {
    const order = orderedRows(payload, defaultState({ tlds: payload.tlds })).map(
      (v) => v.row.providerId,
    );
    expect(order[0]).toBe('alpha');
    expect(order.at(-1)).toBe('delta'); // sum_3y unknown
    expect(order.indexOf('bravo')).toBeLessThan(order.indexOf('charlie')); // tie: id asc
  });

  it('numbers footnotes in first-use order', () => {
    const rows = orderedRows(payload, { ...defaultState({ tlds: payload.tlds }), tld: 'com' });
    const notes = footnotes(rows);
    expect([...notes.values()]).toEqual([...Array(notes.size).keys()].map((i) => i + 1));
  });

  it('every column id exists in the row values or is a known gap', () => {
    const r = sortableRows(payload, 'de', 'gross')[0];
    for (const id of COLUMN_IDS) expect(r?.values).toHaveProperty(id);
  });
});
