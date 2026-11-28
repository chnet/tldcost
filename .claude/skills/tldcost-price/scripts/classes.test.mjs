// classes.json must match the repository: every provider in exactly one class or excluded, the
// automatic classes have a scraper adapter, the manual class has none. A provider moves between
// classes only by a reviewed change of classes.json (and docs/research/providers.md).
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { REPO_ROOT, SKILL_DIR, readJson, repoModule } from './lib.mjs';

const classes = readJson(join(SKILL_DIR, 'classes.json'));
const providers = readdirSync(join(REPO_ROOT, 'data', 'providers'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => readJson(join(REPO_ROOT, 'data', 'providers', f)));

describe('classes.json', () => {
  const listed = [...classes.automatic, ...classes.automatic_maintainer_only, ...classes.manual];

  it('lists every provider with offers exactly once and no excluded provider', () => {
    assert.equal(new Set(listed).size, listed.length, 'a provider is in two classes');
    for (const p of providers) {
      if (p.collection?.status) assert.ok(!listed.includes(p.id), `${p.id} is excluded but listed`);
      else assert.ok(listed.includes(p.id), `${p.id} has no class`);
    }
    for (const id of listed)
      assert.ok(
        providers.some((p) => p.id === id),
        `${id}: no data/providers file`,
      );
  });

  it('gives the automatic classes an adapter and the manual class none', async () => {
    const { ADAPTERS } = await repoModule('scraper/dist/adapters/index.js');
    const ids = new Set(ADAPTERS.map((a) => a.id));
    for (const id of [...classes.automatic, ...classes.automatic_maintainer_only]) {
      assert.ok(ids.has(id), `${id}: class automatic without an adapter`);
    }
    for (const id of classes.manual)
      assert.ok(!ids.has(id), `${id}: class manual but an adapter exists`);
    for (const id of ids) assert.ok(listed.includes(id), `adapter ${id} has no class`);
  });

  it('marks every manual provider in the data as hand-entered', () => {
    for (const id of classes.manual) {
      const dir = join(REPO_ROOT, 'data', 'offers', id);
      for (const f of readdirSync(dir)) {
        assert.equal(readJson(join(dir, f)).evidence.method, 'manual', `${id}/${f}`);
      }
    }
  });
});
