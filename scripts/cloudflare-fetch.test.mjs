// cloudflare-fetch.test.mjs — the domain-check fetch script with a stand-in curl (no network).
// The stand-in records its arguments and the config it reads on stdin, and answers per mode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = new URL('./cloudflare-fetch.sh', import.meta.url).pathname;
// Test values only: the format of a real account ID and token, nothing else.
const TOKEN = 'TESTTOKEN_abcdefghijklmnopqrstuvwxyz0123';
const ACCOUNT = '0123456789abcdef0123456789abcdef';

// Stand-in curl: STUB_MODE ok | leak | 403 | fail. Writes the response to --output, prints the
// status (--write-out), and appends its argv and stdin config to files in STUB_LOG.
const STUB = `#!/usr/bin/env bash
config=$(cat)
printf '%s\\n' "$*" >> "$STUB_LOG/argv"
printf '%s\\n' "$config" >> "$STUB_LOG/config"
out='' data=''
while [ $# -gt 0 ]; do
  case "$1" in
    --output) out=$2; shift ;;
    --data) data=$2; shift ;;
  esac
  shift
done
name=$(printf '%s' "$data" | sed -E 's/.*"domains":\\["([^"]+)"\\].*/\\1/')
case "$STUB_MODE" in
  fail) exit 6 ;;
  403) printf '{"success":false,"errors":[{"code":9109,"message":"Unauthorized"}]}' > "$out"; printf 403 ;;
  leak) printf '{"success":false,"errors":[{"code":1,"message":"account %s"}]}' "${ACCOUNT}" > "$out"; printf 403 ;;
  *) printf '{"result":{"domains":[{"name":"%s","registrable":true,"tier":"standard","pricing":{"currency":"USD","registration_cost":"11.17","renewal_cost":"11.17"}}]},"success":true,"errors":[],"messages":[]}' "$name" > "$out"; printf 200 ;;
esac
`.replace('${ACCOUNT}', ACCOUNT);

// Every other external command of the script gets a wrapper that logs its argv, then runs the real
// one: no called process may get a secret as an argument.
const WRAPPED = [
  'basename',
  'mktemp',
  'rm',
  'openssl',
  'date',
  'base64',
  'tr',
  'jq',
  'grep',
  'mv',
  'sleep',
];
const real = (cmd) =>
  spawnSync('bash', ['-c', `command -v ${cmd}`], { encoding: 'utf8' }).stdout.trim();
const REAL = Object.fromEntries(WRAPPED.map((c) => [c, real(c)]));

function setup(tlds = ['com', 'net']) {
  const root = mkdtempSync(join(tmpdir(), 'cloudflare-fetch-'));
  const bin = join(root, 'bin');
  const offers = join(root, 'offers');
  const log = join(root, 'log');
  for (const d of [bin, offers, log]) mkdirSync(d);
  writeFileSync(join(bin, 'curl'), STUB);
  chmodSync(join(bin, 'curl'), 0o755);
  for (const cmd of WRAPPED) {
    // GREP_RC set: the grep wrapper answers with that exit code instead of running grep
    const force = cmd === 'grep' ? 'if [ -n "${GREP_RC:-}" ]; then exit "$GREP_RC"; fi\n' : '';
    const wrapper = `#!/usr/bin/env bash\nprintf '%s %s\\n' ${cmd} "$*" >> "$STUB_LOG/argv"\n${force}exec ${REAL[cmd]} "$@"\n`;
    writeFileSync(join(bin, cmd), wrapper);
    chmodSync(join(bin, cmd), 0o755);
  }
  for (const t of tlds) writeFileSync(join(offers, `${t}.json`), '{}');
  return { root, bin, offers, log, out: join(root, 'checks.json') };
}

function runScript(s, { mode = 'ok', env = {} } = {}) {
  const res = spawnSync('bash', [SCRIPT, s.offers, s.out], {
    encoding: 'utf8',
    env: {
      PATH: `${s.bin}:${process.env.PATH}`,
      STUB_LOG: s.log,
      STUB_MODE: mode,
      CLOUDFLARE_FETCH_GAP: '0',
      CLOUDFLARE_REGISTRAR_TOKEN: TOKEN,
      CLOUDFLARE_REGISTRAR_ACCOUNT_ID: ACCOUNT,
      ...env,
    },
  });
  return { ...res, output: `${res.stdout}\n${res.stderr}` };
}

const leaks = (text) => text.includes(TOKEN) || text.includes(ACCOUNT);
const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');

test('one POST per offer file; raw responses as base64; secrets only in the stdin config', () => {
  const s = setup();
  const r = runScript(s);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(readFileSync(s.out, 'utf8'));
  assert.equal(out.schema_version, 1);
  assert.deepEqual(
    out.checks.map((c) => [c.tld, c.status]),
    [
      ['com', 200],
      ['net', 200],
    ],
  );
  for (const c of out.checks) {
    assert.match(c.name, new RegExp(`^tldcost-check-[0-9a-f]{12}\\.${c.tld}$`));
    assert.match(c.fetched_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const body = JSON.parse(Buffer.from(c.body_base64, 'base64').toString('utf8'));
    assert.equal(body.result.domains[0].name, c.name);
  }
  assert.notEqual(out.checks[0].name.split('.')[0], out.checks[1].name.split('.')[0]);
  // the token and the account ID: in curl's stdin config only, never in the argv of any process
  // (curl, grep, jq, …), the output or the file
  const argv = read(join(s.log, 'argv'));
  for (const cmd of ['grep', 'jq', 'openssl', 'base64', 'date', 'mktemp', 'mv']) {
    assert.match(argv, new RegExp(`^${cmd} `, 'm'), `${cmd} not called through its wrapper`);
  }
  assert.match(argv, /^grep -rqF -f \/dev\/fd\/\d+ /m);
  assert.match(argv, /--request POST/);
  assert.match(argv, /--proto =https/);
  assert.doesNotMatch(argv, /--location|-L\b/);
  assert.equal(leaks(argv), false);
  assert.match(
    read(join(s.log, 'config')),
    new RegExp(`accounts/${ACCOUNT}/registrar/domain-check`),
  );
  assert.match(read(join(s.log, 'config')), new RegExp(`Authorization: Bearer ${TOKEN}`));
  assert.equal(leaks(r.output), false);
  assert.equal(leaks(read(s.out)), false);
  assert.match(r.stdout, /\.com HTTP 200/);
});

test('keeps an API error response as it came (the scraper decides)', () => {
  const s = setup(['com']);
  const r = runScript(s, { mode: '403' });
  assert.equal(r.status, 0, r.stderr);
  const [check] = JSON.parse(readFileSync(s.out, 'utf8')).checks;
  assert.equal(check.status, 403);
  assert.match(Buffer.from(check.body_base64, 'base64').toString('utf8'), /Unauthorized/);
});

test('a failed request is status 0 with an empty body', () => {
  const s = setup(['com']);
  const r = runScript(s, { mode: 'fail' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /\.com request failed \(curl exit 6\)/);
  const [check] = JSON.parse(readFileSync(s.out, 'utf8')).checks;
  assert.deepEqual([check.status, check.body_base64], [0, '']);
});

test('a response that contains a secret: nothing written, nothing printed', () => {
  const s = setup(['com']);
  const r = runScript(s, { mode: 'leak' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /leak check: .* \(rc 0\): nothing written/);
  assert.equal(existsSync(s.out), false);
  assert.equal(leaks(r.output), false);
});

test('missing or malformed values: no request, the message names the variable only', () => {
  const cases = [
    [{ CLOUDFLARE_REGISTRAR_TOKEN: '' }, /CLOUDFLARE_REGISTRAR_TOKEN is not set/],
    [{ CLOUDFLARE_REGISTRAR_ACCOUNT_ID: '' }, /CLOUDFLARE_REGISTRAR_ACCOUNT_ID is not set/],
    [
      { CLOUDFLARE_REGISTRAR_TOKEN: 'short' },
      /CLOUDFLARE_REGISTRAR_TOKEN has an unexpected format/,
    ],
    [
      { CLOUDFLARE_REGISTRAR_ACCOUNT_ID: `${ACCOUNT}x` },
      /CLOUDFLARE_REGISTRAR_ACCOUNT_ID has an unexpected format/,
    ],
  ];
  for (const [env, message] of cases) {
    const s = setup(['com']);
    const r = runScript(s, { env });
    assert.equal(r.status, 1);
    assert.match(r.stderr, message);
    assert.equal(leaks(r.output), false);
    assert.equal(existsSync(join(s.log, 'argv')), false);
    assert.equal(existsSync(s.out), false);
  }
});

test('refuses an empty offer directory and odd file names', () => {
  const empty = setup([]);
  assert.match(runScript(empty).stderr, /no offer files/);
  const odd = setup(['Com']);
  assert.match(runScript(odd).stderr, /unexpected offer file name: Com\.json/);
});

test('skips .ai (the adapter does not use it): no request for it', () => {
  const s = setup(['ai', 'com']);
  const r = runScript(s);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(readFileSync(s.out, 'utf8'));
  assert.deepEqual(
    out.checks.map((c) => c.tld),
    ['com'],
  );
  assert.doesNotMatch(read(join(s.log, 'argv')), /\.ai"/);
});

test('the leak check fails closed: only grep exit 1 (no match) lets the file through', () => {
  for (const [rc, written] of [
    ['2', false],
    ['0', false],
    ['1', true],
  ]) {
    const s = setup(['com']);
    const r = runScript(s, { env: { GREP_RC: rc } });
    assert.equal(existsSync(s.out), written, `grep rc ${rc}`);
    assert.equal(r.status === 0, written, `grep rc ${rc}: exit ${r.status}`);
    if (!written)
      assert.match(r.stderr, new RegExp(`leak check: .* \\(rc ${rc}\\): nothing written`));
    assert.equal(leaks(r.output), false);
    assert.equal(/checks written/.test(r.stdout), written);
  }
});
