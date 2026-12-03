// Builds the two e2e variants from the same fixture data:
//   dist-e2e/a: tests/fixtures/data as is (provider `charlie` has operator: true)
//   dist-e2e/b: identical copy with every `operator` flag removed
// The operator-neutrality test compares the row order of both builds.
import { execFileSync } from 'node:child_process';
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const site = resolve(import.meta.dirname, '../..');
const out = join(site, 'dist-e2e');
const dataA = join(site, 'tests/fixtures/data');
const dataB = join(out, 'data-b');
// Astro keeps rendered Markdown in its data store (node_modules/.astro) and reuses it when the
// Markdown file is unchanged, even when TLDCOST_DATA_DIR changes. The provider table on /methodik/
// is rendered from the data directory (src/lib/provider-sources.mjs), so a reused store would show
// the providers of the previous build. Each variant starts without a store, and none is left
// behind for the next real build.
const astroStore = join(site, 'node_modules', '.astro');
const dropStore = () => rmSync(astroStore, { recursive: true, force: true });

rmSync(out, { recursive: true, force: true });
cpSync(dataA, dataB, { recursive: true });
for (const f of readdirSync(join(dataB, 'providers'))) {
  const file = join(dataB, 'providers', f);
  const p = JSON.parse(readFileSync(file, 'utf8'));
  delete p.operator;
  writeFileSync(file, JSON.stringify(p, null, 2) + '\n');
}

execFileSync('npm', ['run', 'build:core'], { cwd: site, stdio: 'inherit' });
for (const [name, data] of [
  ['a', dataA],
  ['b', dataB],
]) {
  dropStore();
  execFileSync('npx', ['astro', 'build', '--silent'], {
    cwd: site,
    stdio: 'inherit',
    env: { ...process.env, TLDCOST_DATA_DIR: data, TLDCOST_OUT_DIR: join(out, name) },
  });
}
dropStore();
