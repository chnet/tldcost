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

/** Every stored offer of every provider, as [provider id, file name, offer]. */
const storedOffers = () =>
  readdirSync(join(REPO_ROOT, 'data', 'offers')).flatMap((id) =>
    readdirSync(join(REPO_ROOT, 'data', 'offers', id)).map((f) => [
      id,
      f,
      readJson(join(REPO_ROOT, 'data', 'offers', id, f)),
    ]),
  );

/**
 * Source findings of stored offers: every offer of the manual class and of the csv_only route, and
 * every hand entry (evidence.method "manual") of any provider, so a hand entry outside these classes
 * needs a sources entry as well. `offers` are [provider id, file name, offer].
 */
function storedSourcesFindings(offers) {
  const checked = (id, offer) =>
    classes.manual.includes(id) || id in classes.csv_only || offer.evidence.method === 'manual';
  return offers
    .filter(([id, , offer]) => checked(id, offer))
    .flatMap(([id, f, offer]) =>
      storedSourceFindings(id, offer, sourceRule(id)).map((x) => `${id}/${f}: ${x}`),
    );
}

/**
 * Differences between classes.json `keep_unknown` and the `KEEP_UNKNOWN` set that a project adapter
 * exports (imported from the build, not read from its source). A provider without an adapter in
 * the build is skipped: then providers.md is the pin. `adapterIds` are the ids of ADAPTERS, `load`
 * imports a module of the repository (repoModule).
 */
async function adapterKeepUnknownFindings(keepUnknown, adapterIds, load) {
  const out = [];
  for (const [id, tlds] of Object.entries(keepUnknown)) {
    if (!adapterIds.has(id)) continue;
    const { KEEP_UNKNOWN } = await load(`scraper/dist/adapters/${id}.js`);
    if (!(KEEP_UNKNOWN instanceof Set)) {
      out.push(`${id}: the adapter does not export KEEP_UNKNOWN`);
      continue;
    }
    const adapter = [...KEEP_UNKNOWN].sort();
    const listed = [...tlds].sort();
    if (adapter.join() !== listed.join()) {
      out.push(`${id}: adapter KEEP_UNKNOWN [${adapter}] differs from keep_unknown [${listed}]`);
    }
  }
  return out;
}

/**
 * The lists beside the class table in providers.md: every `keep_unknown` TLD and every `sources`
 * host of a provider outside `manual` and `csv_only`. Each is checked inside its own bullet
 * ("- `keep_unknown`: …", "- `sources`: …"), so more ids, TLDs or hosts in one sentence still pass;
 * an id or TLD counts only as a whole word, not inside a host such as `porkbun.com`.
 */
function classListFindings(section, cls) {
  const bullet = (name) => section.split('\n').find((l) => l.startsWith(`- \`${name}\`:`)) ?? '';
  const word = (line, w) =>
    new RegExp(`(^|[^\\w.-])${w.replace(/\./g, '\\.')}(?![\\w-]|\\.\\w)`).test(line);
  const findings = [];
  const keepLine = bullet('keep_unknown');
  for (const [id, tlds] of Object.entries(cls.keep_unknown ?? {})) {
    for (const t of tlds) {
      if (!(word(keepLine, id) && word(keepLine, `.${t}`)))
        findings.push(`${id} .${t}: keep_unknown not noted`);
    }
  }
  const srcLine = bullet('sources');
  for (const [id, rule] of Object.entries(cls.sources)) {
    if (cls.manual.includes(id) || id in cls.csv_only) continue;
    for (const h of rule.hosts) {
      if (!(srcLine.includes(`\`${h}\``) && word(srcLine, id)))
        findings.push(`${id}: hand-entry source ${h} not noted`);
    }
  }
  return findings;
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

  it('matches the class table in docs/research/providers.md', () => {
    // "## Price skill classes": one row per class, the providers comma-separated; a note in
    // parentheses after an id (e.g. "inwx (`csv_only`: …)") is not part of the list
    const md = readFileSync(join(REPO_ROOT, 'docs', 'research', 'providers.md'), 'utf8');
    const section = md.split('\n## Price skill classes\n')[1]?.split('\n## ')[0];
    assert.ok(section, 'providers.md has no section "## Price skill classes"');
    const rows = new Map(
      [...section.matchAll(/^\| `([a-z_]+)`[^|]*\| ([^|]+) \|$/gm)].map(([, cls, ids]) => [
        cls,
        ids
          .replace(/\([^)]*\)/g, '')
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean),
      ]),
    );
    for (const cls of ['automatic', 'automatic_maintainer_only', 'manual', 'operator_adapter'])
      assert.deepEqual(rows.get(cls), classes[cls], `providers.md row ${cls}`);
    for (const id of Object.keys(classes.csv_only))
      assert.match(section, new RegExp(`\\b${id} \\(\`csv_only\``), `${id}: csv_only not noted`);
    assert.deepEqual(classListFindings(section, classes), []);
  });

  it('checks the lists beside the class table per bullet (fixture with two hosts and two TLDs)', () => {
    const cls = {
      manual: ['dynadot'],
      csv_only: {},
      keep_unknown: { 'aws-route53': ['ai', 'xyz'] },
      sources: {
        dynadot: { hosts: ['www.dynadot.com'] },
        porkbun: { hosts: ['porkbun.com', 'www.porkbun.com'] },
      },
    };
    const text = (keep, src) => `| x | y |\n\n- \`keep_unknown\`: ${keep}\n- \`sources\`: ${src}\n`;
    const ok = text(
      'today aws-route53 .ai and .xyz.',
      'so `sources` lists `porkbun.com` and `www.porkbun.com` for porkbun.',
    );
    assert.deepEqual(classListFindings(ok, cls), []);
    // a missing TLD, a missing host, an id only as part of another word: each is a finding
    assert.deepEqual(
      classListFindings(
        text('today aws-route53 .ai.', 'so `sources` lists `porkbun.com` for porkbunx.'),
        cls,
      ),
      [
        'aws-route53 .xyz: keep_unknown not noted',
        'porkbun: hand-entry source porkbun.com not noted',
        'porkbun: hand-entry source www.porkbun.com not noted',
      ],
    );
    // a host named only in the other bullet does not count
    assert.deepEqual(
      classListFindings(
        text('aws-route53 .ai .xyz, `porkbun.com` `www.porkbun.com`', 'porkbun has hand entries.'),
        cls,
      ),
      [
        'porkbun: hand-entry source porkbun.com not noted',
        'porkbun: hand-entry source www.porkbun.com not noted',
      ],
    );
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

  it('pins the offers kept unknown by an owner decision against the data, providers.md and the adapter', async () => {
    assert.deepEqual(classes.keep_unknown, { 'aws-route53': ['ai'] });
    const kept = new Set(
      Object.entries(classes.keep_unknown).flatMap(([id, tlds]) => tlds.map((t) => `${id}/${t}`)),
    );
    const noPrice = (o) =>
      ['setup', 'year1', 'renewal', 'transfer_in'].every((f) => (o.price[f] ?? null) === null);
    // every listed offer is hand-entered, confidence low and without any price
    for (const key of kept) {
      const o = readJson(join(REPO_ROOT, 'data', 'offers', `${key}.json`));
      assert.equal(o.evidence.method, 'manual', key);
      assert.equal(o.evidence.confidence, 'low', key);
      assert.ok(noPrice(o), `${key}: has a price`);
    }
    // and the other way round: a hand-entered offer without any price is listed, in any class
    for (const [id, , o] of storedOffers()) {
      if (o.evidence.method === 'manual' && noPrice(o)) {
        assert.ok(kept.has(`${id}/${o.tld}`), `${id}/${o.tld}: no price, not in keep_unknown`);
      }
    }
    // the owner decision is recorded in the provider's section of providers.md
    const md = readFileSync(join(REPO_ROOT, 'docs', 'research', 'providers.md'), 'utf8');
    for (const [id, tlds] of Object.entries(classes.keep_unknown)) {
      const start = md.indexOf(`(\`${id}\`)\n`);
      assert.ok(start >= 0, `${id}: no section in providers.md`);
      const next = md.indexOf('\n## ', start);
      const section = md.slice(start, next < 0 ? undefined : next);
      for (const t of tlds) {
        assert.ok(
          section.includes(
            `- **.${t}: angeboten, Werte nicht von Hand bestätigt (k. A.)** (owner decision `,
          ),
          `${id}/${t}: owner decision missing in providers.md`,
        );
      }
    }
    // a project adapter keeps exactly the same TLDs unknown (its exported KEEP_UNKNOWN); without an
    // adapter in the build (Route 53 before its adapter is merged) providers.md is the pin
    const { ADAPTERS } = await repoModule('scraper/dist/adapters/index.js');
    const ids = new Set(ADAPTERS.map((a) => a.id));
    assert.deepEqual(await adapterKeepUnknownFindings(classes.keep_unknown, ids, repoModule), []);
  });

  it('compares keep_unknown with the KEEP_UNKNOWN that an adapter exports, and skips a provider without one', async () => {
    const keep = { 'aws-route53': ['ai'] };
    const loads = [];
    const loader = (exported) => async (rel) => {
      loads.push(rel);
      return exported;
    };
    // no adapter for the provider in the build: nothing is imported, no finding
    assert.deepEqual(await adapterKeepUnknownFindings(keep, new Set(['inwx']), loader({})), []);
    assert.deepEqual(loads, []);
    // an adapter that keeps the same TLDs unknown
    const same = loader({ KEEP_UNKNOWN: new Set(['ai']) });
    assert.deepEqual(await adapterKeepUnknownFindings(keep, new Set(['aws-route53']), same), []);
    assert.deepEqual(loads, ['scraper/dist/adapters/aws-route53.js']);
    // an adapter that keeps other TLDs unknown, or does not export the set
    const more = loader({ KEEP_UNKNOWN: new Set(['ai', 'io']) });
    assert.deepEqual(await adapterKeepUnknownFindings(keep, new Set(['aws-route53']), more), [
      'aws-route53: adapter KEEP_UNKNOWN [ai,io] differs from keep_unknown [ai]',
    ]);
    const fewer = loader({ KEEP_UNKNOWN: new Set() });
    assert.deepEqual(await adapterKeepUnknownFindings(keep, new Set(['aws-route53']), fewer), [
      'aws-route53: adapter KEEP_UNKNOWN [] differs from keep_unknown [ai]',
    ]);
    for (const exported of [{}, { KEEP_UNKNOWN: ['ai'] }]) {
      assert.deepEqual(
        await adapterKeepUnknownFindings(keep, new Set(['aws-route53']), loader(exported)),
        ['aws-route53: the adapter does not export KEEP_UNKNOWN'],
      );
    }
  });

  it('has an allowed source for every manual provider that covers all stored hand entries', () => {
    // the manual class, the manual route of csv_only, and a provider of another class with a stored
    // hand entry (Porkbun .ai, entered by hand before the skill existed)
    assert.deepEqual(
      Object.keys(classes.sources).sort(),
      [...classes.manual, ...Object.keys(classes.csv_only), 'porkbun'].sort(),
    );
    for (const id of Object.keys(classes.sources)) {
      assert.ok(sourceRule(id).hosts.length > 0, `${id}: no allowed host`);
    }
    assert.deepEqual(storedSourcesFindings(storedOffers()), []);
    assert.ok(
      storedOffers().some(([id, , o]) => id === 'porkbun' && o.evidence.method === 'manual'),
    );
    // no sources entry without a reason: each extra provider has a stored hand entry
    for (const id of Object.keys(classes.sources)) {
      if (classes.manual.includes(id) || id in classes.csv_only) continue;
      assert.ok(
        storedOffers().some(([p, , o]) => p === id && o.evidence.method === 'manual'),
        `${id}: sources entry without a stored hand entry`,
      );
    }
  });

  it('checks a hand entry of a provider outside the manual class against its sources entry', () => {
    // Porkbun stays automatic_maintainer_only: the entry only pins stored hand entries, the skill
    // still refuses a reading for Porkbun
    assert.ok(classes.automatic_maintainer_only.includes('porkbun'));
    const hand = (url) => ({ evidence: { method: 'manual', source_url: url } });
    assert.deepEqual(
      storedSourceFindings('porkbun', hand('https://porkbun.com/tld/ai'), sourceRule('porkbun')),
      [],
    );
    assert.match(
      storedSourceFindings(
        'porkbun',
        hand('https://example.com/tld/ai'),
        sourceRule('porkbun'),
      ).join(),
      /not an allowed source of this provider \(porkbun\.com\)/,
    );
    // a provider without a sources entry: every hand entry is refused (fail closed)
    assert.match(
      storedSourceFindings('netcup', hand('https://www.netcup.de/'), sourceRule('netcup')).join(),
      /not an allowed source of this provider \(none listed\)/,
    );
    // the stored-offer check takes hand entries of every class, and offers of an automatic adapter
    // only by their method
    const scraped = { evidence: { method: 'scrape', source_url: 'https://www.netcup.de/' } };
    assert.deepEqual(
      storedSourcesFindings([
        ['porkbun', 'ai.json', hand('https://example.com/tld/ai')],
        ['netcup', 'de.json', hand('https://www.netcup.de/')],
        ['netcup', 'com.json', scraped],
        ['porkbun', 'de.json', hand('https://porkbun.com/tld/de')],
      ]).map((x) => x.split(':')[0]),
      ['porkbun/ai.json', 'netcup/de.json'],
    );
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
