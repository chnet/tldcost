// Markdown plugins of the text pages (astro.config.mjs mdastPlugins): strip-html-comments keeps the
// editorial <!-- … --> notes in docs/pages out of the build; table-regions wraps each table in a
// named, focusable scroll region. The e2e suite checks the built pages; these cases pin the node
// handling itself.
import { describe, expect, it } from 'vitest';
import { stripHtmlComments } from '../../src/lib/strip-html-comments.mjs';
import { tableRegions } from '../../src/lib/table-regions.mjs';

/** Runs strip-html-comments on one html node; returns what happened to it. */
function strip(value: string): 'kept' | 'removed' | { replaced: unknown } {
  let result: 'kept' | 'removed' | { replaced: unknown } = 'kept';
  stripHtmlComments.html(
    { value },
    {
      removeNode: () => (result = 'removed'),
      replaceNode: (_n: unknown, m: unknown) => (result = { replaced: m }),
    },
  );
  return result;
}

describe('strip-html-comments', () => {
  it('removes a node that is only a comment', () => {
    expect(strip('<!-- OWNER: check wording -->')).toBe('removed');
    expect(strip('<!--\n  multi\n  line\n-->\n')).toBe('removed');
  });

  it('cuts comments out of other raw HTML and keeps the rest', () => {
    expect(strip('<b>a</b><!-- note --><i>b</i><!-- two -->')).toEqual({
      replaced: { type: 'html', value: '<b>a</b><i>b</i>' },
    });
  });

  it('drops an unterminated comment up to the end of the node', () => {
    expect(strip('<!-- open note')).toBe('removed');
    expect(strip('<b>a</b><!-- open note')).toEqual({
      replaced: { type: 'html', value: '<b>a</b>' },
    });
  });

  it('leaves raw HTML without comments alone', () => {
    expect(strip('<div class="x">a</div>')).toBe('kept');
  });
});

type Node = { type?: string; value?: string; children?: Node[] };
const heading = (...children: Node[]): Node => ({ type: 'heading', children });
const text = (value: string): Node => ({ type: 'text', value });

/** Runs a fresh table-regions instance over a flat node list; returns the region labels. */
function regions(nodes: Node[]): string[] {
  const plugin = tableRegions();
  const labels: string[] = [];
  for (const node of nodes) {
    if (node.type === 'heading') plugin.heading(node);
    else
      plugin.table(node, {
        replaceNode: (n: unknown, m: unknown[]) => {
          expect(m).toHaveLength(3);
          expect(m[1]).toBe(n);
          expect(m[2]).toEqual({ type: 'html', value: '</div>' });
          const open = (m[0] as Node).value ?? '';
          expect(open).toMatch(
            /^<div class="table-scroll" role="region" tabindex="0" aria-label="/,
          );
          labels.push(/aria-label="([^"]*)"/.exec(open)?.[1] ?? '');
        },
      });
  }
  return labels;
}

const table: Node = { type: 'table', children: [] };

describe('table-regions', () => {
  it('names a table after the nearest heading, with nested inline text', () => {
    expect(
      regions([heading(text('Preise '), { type: 'strong', children: [text('2026')] }), table]),
    ).toEqual(['Tabelle: Preise 2026']);
  });

  it('numbers further tables of the same section and starts again per heading', () => {
    expect(regions([heading(text('A')), table, table, heading(text('B')), table])).toEqual([
      'Tabelle: A',
      'Tabelle 2: A',
      'Tabelle: B',
    ]);
  });

  it('uses a default name before any heading and keeps the label on an empty heading', () => {
    expect(regions([table, heading(text('A')), heading(text('  ')), table])).toEqual([
      'Tabelle: Tabelle',
      'Tabelle: A',
    ]);
  });

  it('escapes the heading text for the attribute', () => {
    expect(regions([heading(text('A & "B" <c>')), table])).toEqual([
      'Tabelle: A &amp; &quot;B&quot; &lt;c&gt;',
    ]);
  });

  it('keeps no state between documents', () => {
    expect(regions([heading(text('A')), table])).toEqual(['Tabelle: A']);
    expect(regions([table])).toEqual(['Tabelle: Tabelle']);
  });
});
