// Contributor statement: the checkbox in the issue form "Price or detail wrong" and in the pull
// request template. The wording is the one the owner approved on 2026-11-28 (English; the German
// version is approved too, but no template uses it yet). The test pins it word for word: a change
// of the wording needs the owner's approval and a change of this test.
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const EN =
  'I contribute facts only (prices, contract terms and their public source). I agree that my contribution is published under CC BY 4.0 as part of the tldcost data.';
const DE =
  'Ich trage nur Fakten bei (Preise, Vertragsbedingungen und ihre öffentliche Quelle). Ich bin einverstanden, dass mein Beitrag als Teil der tldcost-Daten unter CC BY 4.0 veröffentlicht wird.';

const GITHUB = new URL('../../../.github/', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, GITHUB), 'utf8');
const FORMS = readdirSync(new URL('ISSUE_TEMPLATE/', GITHUB))
  .filter((f) => f.endsWith('.yml'))
  .map((f) => `ISSUE_TEMPLATE/${f}`);
const TEMPLATES = [...FORMS, 'PULL_REQUEST_TEMPLATE.md'];

type Body = {
  type: string;
  id?: string;
  attributes: { options?: { label: string; required?: boolean }[] };
}[];

describe('contributor statement', () => {
  it('issue form "Price or detail wrong": the confirmation has the approved wording, required', () => {
    const { body } = parse(read('ISSUE_TEMPLATE/preis-falsch.yml')) as { body: Body };
    const confirm = body.find((b) => b.type === 'checkboxes' && b.id === 'bestaetigung');
    const options = confirm?.attributes.options ?? [];
    expect(options.filter((o) => o.label === EN)).toEqual([{ label: EN, required: true }]);
  });

  it('pull request template: the approved wording is the checkbox of its section', () => {
    const lines = read('PULL_REQUEST_TEMPLATE.md').split('\n');
    const head = lines.indexOf('## Contributor statement (required for changes in `data/`)');
    expect(head).toBeGreaterThanOrEqual(0);
    const next = lines.slice(head + 1).find((l) => l.trim() !== '');
    expect(next).toBe(`- [ ] ${EN}`);
    expect(lines.filter((l) => l.includes(EN))).toHaveLength(1);
  });

  it('every line about the CC BY 4.0 contribution in the templates is the approved wording (EN or DE)', () => {
    for (const t of TEMPLATES) {
      for (const line of read(t)
        .split('\n')
        .filter((l) => l.includes('CC BY'))) {
        expect(line.includes(EN) || line.includes(DE), `${t}: ${line.trim()}`).toBe(true);
      }
    }
  });
});
