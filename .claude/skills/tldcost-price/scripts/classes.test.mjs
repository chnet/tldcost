// classes.json must match the repository. The lists are pinned here on purpose: a provider moves
// between classes only by a reviewed change of classes.json, this test and
// docs/research/providers.md together. Needs the build ("npm run validate" first).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { REPO_ROOT, SKILL_DIR, loadClasses, readJson, repoModule, sourceRule } from './lib.mjs';
import { sourceUrlFindings } from './manual-offer.mjs';
import { assertBuilt } from './test-fixtures.mjs';

assertBuilt();

const classes = loadClasses();
const providers = readdirSync(join(REPO_ROOT, 'data', 'providers'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => readJson(join(REPO_ROOT, 'data', 'providers', f)));
const listed = [...classes.automatic, ...classes.automatic_maintainer_only, ...classes.manual];
const operator = new Set(classes.operator_adapter);

/** The source rule covers hand entries; an operator adapter writes its own fixed source_url. */
function storedSourceFindings(id, offer, rule) {
  if (operator.has(id) && offer.evidence.method !== 'manual') return [];
  return sourceUrlFindings(offer.evidence.source_url, rule);
}

describe('build check', () => {
  it('stops with a clear message when the build is missing', () => {
    assert.throws(() => assertBuilt(join(REPO_ROOT, 'no-such-dir')), /run "npm run validate"/);
  });
});

describe('classes.json', () => {
  it('pins the class lists (8 automatic, 3 maintainer only, 5 manual, 3 operator adapters)', () => {
    assert.deepEqual(classes.automatic, [
      'all-inkl',
      'checkdomain',
      'chnet-domains',
      'domainfactory',
      'hetzner',
      'one-com',
      'strato',
      'united-domains',
    ]);
    assert.deepEqual(classes.automatic_maintainer_only, ['inwx', 'netcup', 'porkbun']);
    assert.deepEqual(classes.manual, [
      'aws-route53',
      'cloudflare',
      'dynadot',
      'host-europe',
      'ionos',
    ]);
    assert.deepEqual(classes.operator_adapter, ['aws-route53', 'cloudflare', 'ionos']);
    for (const id of operator)
      assert.ok(classes.manual.includes(id), `${id}: operator adapter outside manual`);
  });

  it('lists every provider with offers exactly once and no excluded provider', () => {
    assert.equal(new Set(listed).size, listed.length, 'a provider is in two classes');
    for (const p of providers) {
      if (p.collection?.status) assert.ok(!listed.includes(p.id), `${p.id} is excluded but listed`);
      else assert.ok(listed.includes(p.id), `${p.id} has no class`);
    }
    for (const id of listed) {
      assert.ok(
        providers.some((p) => p.id === id),
        `${id}: no data/providers file`,
      );
    }
  });

  it('gives the automatic classes an adapter and the manual class none (operator adapters aside)', async () => {
    const { ADAPTERS } = await repoModule('scraper/dist/adapters/index.js');
    const ids = new Set(ADAPTERS.map((a) => a.id));
    for (const id of [...classes.automatic, ...classes.automatic_maintainer_only]) {
      assert.ok(ids.has(id), `${id}: class automatic without an adapter`);
    }
    for (const id of classes.manual) {
      if (operator.has(id)) continue; // the project's own adapter: allowed, skill users never run it
      assert.ok(!ids.has(id), `${id}: class manual but an adapter exists`);
    }
    for (const id of ids) assert.ok(listed.includes(id), `adapter ${id} has no class`);
  });

  it('marks every manual offer as hand-entered (operator adapters aside)', () => {
    for (const id of classes.manual) {
      if (operator.has(id)) continue; // the project's own adapter may write api/scrape offers
      const dir = join(REPO_ROOT, 'data', 'offers', id);
      for (const f of readdirSync(dir)) {
        assert.equal(readJson(join(dir, f)).evidence.method, 'manual', `${id}/${f}`);
      }
    }
  });

  it('pins the CSV-only route of INWX', async () => {
    assert.deepEqual(classes.csv_only, {
      inwx: {
        csv_url: 'https://www.inwx.de/de/domain/pricelist/vat/1/file/csv',
        fields: ['renewal', 'transfer_in'],
        manual_fields: ['year1', 'year1_regular', 'promo'],
      },
    });
    // the same official download as the adapter's CSV fallback; the adapter stays maintainer-only
    const { INWX_CSV } = await repoModule('scraper/dist/adapters/inwx.js');
    assert.equal(classes.csv_only.inwx.csv_url, INWX_CSV);
    for (const [id, rule] of Object.entries(classes.csv_only)) {
      assert.ok(
        classes.automatic_maintainer_only.includes(id),
        `${id}: csv_only outside maintainer only`,
      );
      assert.ok(
        !rule.fields.some((f) => rule.manual_fields.includes(f)),
        `${id}: field in both routes`,
      );
      assert.ok(!rule.fields.includes('year1') && !rule.fields.includes('year1_regular'));
    }
  });

  it('has an allowed source for every manual provider that covers all stored hand entries', () => {
    assert.deepEqual(
      Object.keys(classes.sources).sort(),
      [...classes.manual, ...Object.keys(classes.csv_only)].sort(),
    );
    // the manual route of a csv_only provider: its stored source_urls are allowed sources too
    for (const id of [...classes.manual, ...Object.keys(classes.csv_only)]) {
      const rule = sourceRule(id);
      assert.ok(rule.hosts.length > 0, `${id}: no allowed host`);
      const dir = join(REPO_ROOT, 'data', 'offers', id);
      for (const f of readdirSync(dir)) {
        const offer = readJson(join(dir, f));
        assert.deepEqual(
          storedSourceFindings(id, offer, rule),
          [],
          `${id}/${f}: ${offer.evidence.source_url}`,
        );
      }
    }
  });

  it('applies the source rule to hand entries only, not to offers of an operator adapter', () => {
    const rule = sourceRule('cloudflare');
    const offer = (method, url) => ({ evidence: { method, source_url: url } });
    // written by the adapter: its fixed source (the API reference), not a hand-read page
    const api = offer(
      'api',
      'https://developers.cloudflare.com/api/resources/registrar/methods/check/',
    );
    assert.deepEqual(storedSourceFindings('cloudflare', api, rule), []);
    // a hand entry from a host outside the rule is refused
    const foreign = offer(
      'manual',
      'https://developers.cloudflare.com/api/resources/registrar/methods/check/',
    );
    assert.match(
      storedSourceFindings('cloudflare', foreign, rule).join(),
      /not an allowed source of this provider/,
    );
    const allowed = offer('manual', 'https://www.cloudflare.com/domains/search?q=tldcostcheck77');
    assert.deepEqual(storedSourceFindings('cloudflare', allowed, rule), []);
    // outside the operator adapters every stored offer is checked, whatever its method
    assert.match(
      storedSourceFindings('dynadot', api, sourceRule('dynadot')).join(),
      /not an allowed source of this provider/,
    );
  });
});

describe('same rules for every provider (owner decision 2026-11-28)', () => {
  const scripts = readdirSync(join(SKILL_DIR, 'scripts')).filter(
    (f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs') && f !== 'test-fixtures.mjs',
  );

  it("has no code path for the operator's own offer (chnet.domains)", () => {
    assert.ok(classes.automatic.includes('chnet-domains'));
    for (const f of scripts) {
      const text = readFileSync(join(SKILL_DIR, 'scripts', f), 'utf8');
      assert.ok(!/chnet[-.]domains/.test(text), `${f} names the operator's own offer`);
    }
  });

  it('never describes tldcost as non-commercial', () => {
    const files = [
      ...scripts.map((f) => join(SKILL_DIR, 'scripts', f)),
      join(SKILL_DIR, 'SKILL.md'),
      join(SKILL_DIR, 'README.md'),
      join(REPO_ROOT, '.github', 'ISSUE_TEMPLATE', 'preis-falsch.yml'),
      join(REPO_ROOT, '.github', 'PULL_REQUEST_TEMPLATE.md'),
    ];
    for (const f of files) {
      assert.ok(!/non-?commercial|nicht[- ]?kommerziell/i.test(readFileSync(f, 'utf8')), f);
    }
  });
});
