// cloudflare-fetch.test.mjs — the domain-check fetch script with a stand-in curl (no network).
// The stand-in records its arguments and the config it reads on stdin, and answers per mode.
import { describe, it, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
/** The owner's test response of 2026-11-28 (scraper fixture), byte for byte except the name. */
const OWNER = new URL('../scraper/test/fixtures/cloudflare/domain-check.json', import.meta.url)
  .pathname;
const OWNER_NAME = 'tldcost-check-000000000000.com';
// Test values only: the format of a real account ID and token, nothing else.
const TOKEN = 'TESTTOKEN_abcdefghijklmnopqrstuvwxyz0123';
const ACCOUNT = '0123456789abcdef0123456789abcdef';

// Stand-in curl: STUB_MODE ok | owner | extra | types | html | leak | leak-dropped | 403 | fail |
// custom (STUB_BODY or STUB_BODY_<tld>, with @NAME@ for the checked name).
// Writes the response to --output, prints the status (--write-out), and appends its argv and stdin
// config to files in STUB_LOG.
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
  owner) sed "s/${OWNER_NAME}/$name/" "$STUB_OWNER" > "$out"; printf 200 ;;
  extra) printf '{"result":{"domains":[{"name":"other.com","registrable":true},{"name":"%s","registrable":true,"tier":"standard","premium_note":"x","pricing":{"currency":"USD","registration_cost":"11.17","renewal_cost":"11.17","transfer_cost":"9.00"}}],"page":1},"success":true,"errors":[{"code":1,"message":"a","extra":"b"},{"code":2},{"code":3},{"code":4}],"messages":["hello"],"x":1}' "$name" > "$out"; printf 200 ;;
  types) printf '{"result":{"domains":[{"name":"%s","registrable":"true","tier":"standard","pricing":"11.17"}]},"success":"true","errors":"none"}' "$name" > "$out"; printf 200 ;;
  html) printf '<html>challenge</html>' > "$out"; printf 200 ;;
  custom) v="STUB_BODY_\${name##*.}"; printf '%s' "\${!v:-$STUB_BODY}" | sed "s/@NAME@/$name/g" > "$out"; printf 200 ;;
  leak-dropped) printf '{"result":{"domains":[]},"success":true,"errors":[],"messages":["account %s"]}' "${ACCOUNT}" > "$out"; printf 200 ;;
  403) printf '{"success":false,"errors":[{"code":9109,"message":"Unauthorized"}]}' > "$out"; printf 403 ;;
  leak) printf '{"success":false,"errors":[{"code":1,"message":"account %s"}]}' "${ACCOUNT}" > "$out"; printf 403 ;;
  *) printf '{"result":{"domains":[{"name":"%s","registrable":true,"tier":"standard","pricing":{"currency":"USD","registration_cost":"11.17","renewal_cost":"11.17"}}]},"success":true,"errors":[],"messages":[]}' "$name" > "$out"; printf 200 ;;
esac
`
  .replaceAll('${ACCOUNT}', ACCOUNT)
  .replace('${OWNER_NAME}', OWNER_NAME.replaceAll('.', '\\.'));

// Every other external command of the script gets a wrapper that logs its argv, then runs the real
// one: no called process may get a secret as an argument.
const WRAPPED = ['basename', 'mktemp', 'rm', 'openssl', 'date', 'jq', 'grep', 'mv', 'sleep'];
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
      STUB_OWNER: OWNER,
      CLOUDFLARE_FETCH_GAP: '0',
      CLOUDFLARE_REGISTRAR_TOKEN: TOKEN,
      CLOUDFLARE_REGISTRAR_ACCOUNT_ID: ACCOUNT,
      ...env,
    },
  });
  return { ...res, output: `${res.stdout}\n${res.stderr}` };
}

const leaks = (text) => text.includes(TOKEN) || text.includes(ACCOUNT);
const sha256 = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const okBody = (name) =>
  `{"result":{"domains":[{"name":"${name}","registrable":true,"tier":"standard","pricing":{"currency":"USD","registration_cost":"11.17","renewal_cost":"11.17"}}]},"success":true,"errors":[],"messages":[]}`;
const checksOf = (s) => JSON.parse(readFileSync(s.out, 'utf8')).checks;
const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');

test('one POST per offer file; hash and reduced response only; secrets only in the stdin config', () => {
  const s = setup();
  const r = runScript(s);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(readFileSync(s.out, 'utf8'));
  assert.equal(out.schema_version, 2);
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
    assert.deepEqual(Object.keys(c), [
      'tld',
      'name',
      'fetched_at',
      'status',
      'body_sha256',
      'response',
    ]);
    assert.equal(c.body_sha256, sha256(okBody(c.name)));
    assert.equal(c.response.result.domains[0].name, c.name);
    // the raw response is not in the file: messages is not a read field
    assert.equal('messages' in c.response, false);
  }
  assert.notEqual(out.checks[0].name.split('.')[0], out.checks[1].name.split('.')[0]);
  // the token and the account ID: in curl's stdin config only, never in the argv of any process
  // (curl, grep, jq, …), the output or the file
  const argv = read(join(s.log, 'argv'));
  for (const cmd of ['grep', 'jq', 'openssl', 'date', 'mktemp', 'mv']) {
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

test('keeps the errors of an API error response (the scraper decides)', () => {
  const s = setup(['com']);
  const r = runScript(s, { mode: '403' });
  assert.equal(r.status, 0, r.stderr);
  const [check] = checksOf(s);
  assert.equal(check.status, 403);
  assert.deepEqual(check.response, {
    success: false,
    errors: [{ code: 9109, message: 'Unauthorized' }],
    result: null,
  });
});

test('a failed request is status 0, the hash of an empty body and no response', () => {
  const s = setup(['com']);
  const r = runScript(s, { mode: 'fail' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /\.com request failed \(curl exit 6\)/);
  const [check] = checksOf(s);
  assert.deepEqual([check.status, check.body_sha256, check.response], [0, sha256(''), null]);
});

test("reduces the owner's test response to the read fields; hash of the raw bytes", () => {
  const s = setup(['com']);
  const r = runScript(s, { mode: 'owner' });
  assert.equal(r.status, 0, r.stderr);
  const [check] = checksOf(s);
  const raw = readFileSync(OWNER, 'utf8').replace(OWNER_NAME, check.name);
  assert.equal(check.body_sha256, sha256(raw));
  assert.deepEqual(check.response, {
    success: true,
    errors: [],
    result: {
      domains: [
        {
          name: check.name,
          registrable: true,
          tier: 'standard',
          reason: null,
          pricing: { currency: 'USD', registration_cost: '11.17', renewal_cost: '11.17' },
        },
      ],
    },
  });
});

test('drops every other field, other names and errors beyond three', () => {
  const s = setup(['com']);
  assert.equal(runScript(s, { mode: 'extra' }).status, 0);
  const [check] = checksOf(s);
  assert.deepEqual(check.response, {
    success: true,
    errors: [
      { code: 1, message: 'a' },
      { code: 2, message: null },
      { code: 3, message: null },
    ],
    result: {
      domains: [
        {
          name: check.name,
          registrable: true,
          tier: 'standard',
          reason: null,
          pricing: { currency: 'USD', registration_cost: '11.17', renewal_cost: '11.17' },
        },
      ],
    },
  });
});

test('keeps leaf values as they came: wrong leaf types reach the scraper unchanged', () => {
  const s = setup(['com']);
  assert.equal(runScript(s, { mode: 'types' }).status, 0);
  const [check] = checksOf(s);
  assert.deepEqual(check.response, {
    success: 'true',
    errors: { unexpected_type: 'string' },
    result: {
      domains: [
        {
          name: check.name,
          registrable: 'true',
          tier: 'standard',
          reason: null,
          pricing: { unexpected_type: 'string' },
        },
      ],
    },
  });
});

describe('a value of an unexpected type becomes its type name, never its content', () => {
  const T = (n) => `SENTINEL${n}`;
  const marker = (type) => ({ unexpected_type: type });
  const cases = [
    [
      'success, errors and result',
      { success: { v: T(1) }, errors: T(2), result: [T(3)] },
      { success: marker('object'), errors: marker('string'), result: marker('array') },
    ],
    [
      'error entries and domains',
      {
        success: false,
        errors: [{ code: { v: T(4) }, message: [T(5)] }, [T(6)], T(7)],
        result: { domains: { v: T(8) } },
      },
      {
        success: false,
        errors: [
          { code: marker('object'), message: marker('array') },
          marker('array'),
          marker('string'),
        ],
        result: { domains: marker('object') },
      },
    ],
    [
      'domain fields and pricing as a list',
      {
        success: true,
        result: {
          domains: [
            {
              name: '@NAME@',
              registrable: { v: T(9) },
              tier: [T(10)],
              reason: { v: T(11) },
              pricing: [T(12)],
            },
          ],
        },
      },
      {
        success: true,
        errors: null,
        result: {
          domains: [
            {
              name: '@NAME@',
              registrable: marker('object'),
              tier: marker('array'),
              reason: marker('object'),
              pricing: marker('array'),
            },
          ],
        },
      },
    ],
    [
      'pricing fields, unknown keys and pricing as a string',
      {
        success: true,
        result: {
          domains: [
            {
              name: '@NAME@',
              pricing: {
                currency: { v: T(13) },
                registration_cost: [T(14)],
                renewal_cost: { v: T(15) },
                extra: T(16),
              },
            },
            { name: '@NAME@', pricing: T(17) },
          ],
          other: T(18),
        },
        unknown: { v: T(19) },
      },
      {
        success: true,
        errors: null,
        result: {
          domains: [
            {
              name: '@NAME@',
              registrable: null,
              tier: null,
              reason: null,
              pricing: {
                currency: marker('object'),
                registration_cost: marker('array'),
                renewal_cost: marker('object'),
              },
            },
            {
              name: '@NAME@',
              registrable: null,
              tier: null,
              reason: null,
              pricing: marker('string'),
            },
          ],
        },
      },
    ],
  ];
  cases.push(
    [
      'errors as an object, result as a string',
      { errors: { v: T(20) }, result: T(21) },
      { success: null, errors: marker('object'), result: marker('string') },
    ],
    [
      'domains as a string',
      { result: { domains: T(22) } },
      { success: null, errors: null, result: { domains: marker('string') } },
    ],
    [
      'message as an object, error entries as a number and a boolean',
      { success: false, errors: [{ code: 1, message: { v: T(23) } }, 42, true] },
      {
        success: false,
        errors: [{ code: 1, message: marker('object') }, marker('number'), marker('boolean')],
        result: null,
      },
    ],
  );
  for (const [label, body, want] of cases) {
    it(label, () => {
      const s = setup(['com']);
      const r = runScript(s, { mode: 'custom', env: { STUB_BODY: JSON.stringify(body) } });
      assert.equal(r.status, 0, r.stderr);
      const [check] = checksOf(s);
      const expected = JSON.parse(JSON.stringify(want).replaceAll('@NAME@', check.name));
      assert.deepEqual(check.response, expected);
      // no test value reaches the file, the output or any argument
      assert.doesNotMatch(read(s.out), /SENTINEL/);
      assert.doesNotMatch(r.output, /SENTINEL/);
      assert.doesNotMatch(read(join(s.log, 'argv')), /SENTINEL/);
    });
  }
});

test('cuts the free texts (errors[].message, reason) to 200 characters', () => {
  const s = setup(['com']);
  const long = 'x'.repeat(300);
  const body = {
    success: true,
    errors: [{ code: 1, message: long }],
    result: { domains: [{ name: '@NAME@', registrable: false, reason: `r${long}` }] },
  };
  assert.equal(
    runScript(s, { mode: 'custom', env: { STUB_BODY: JSON.stringify(body) } }).status,
    0,
  );
  const [check] = checksOf(s);
  assert.equal(check.response.errors[0].message, 'x'.repeat(200));
  assert.equal(check.response.result.domains[0].reason, `r${'x'.repeat(199)}`);
});

test('a free text with an "@" becomes a marker; only that entry, the other TLDs run on', () => {
  const s = setup(['com', 'net', 'org']);
  const env = {
    STUB_BODY_com: JSON.stringify({
      success: false,
      errors: [{ code: 1, message: 'contact jane.doe@example.com' }],
    }),
    STUB_BODY_net: JSON.stringify({
      success: true,
      result: { domains: [{ name: '@NAME@', registrable: false, reason: 'ask a@b.example' }] },
    }),
    STUB_BODY: JSON.stringify({
      success: true,
      errors: [],
      result: {
        domains: [
          {
            name: '@NAME@',
            registrable: true,
            tier: 'standard',
            pricing: { currency: 'USD', registration_cost: '11.17', renewal_cost: '11.17' },
          },
        ],
      },
    }),
  };
  const r = runScript(s, { mode: 'custom', env });
  assert.equal(r.status, 0, r.stderr);
  const [com, net, org] = checksOf(s);
  const redacted = { redacted: 'contains an at sign' };
  assert.deepEqual(com.response.errors, [{ code: 1, message: redacted }]);
  assert.deepEqual(net.response.result.domains[0].reason, redacted);
  assert.equal(org.response.result.domains[0].pricing.registration_cost, '11.17');
  // no address in the file or the output
  assert.doesNotMatch(read(s.out), /@/);
  assert.doesNotMatch(r.output, /jane\.doe|a@b/);
});

test('backstop: an "@" in an unexpected place stops the run: nothing written, nothing printed', () => {
  for (const body of [
    { success: false, errors: [{ code: 'x@y', message: 'm' }] },
    { success: true, result: { domains: [{ name: '@NAME@', registrable: true, tier: 'a@b' }] } },
  ]) {
    const s = setup(['com']);
    const r = runScript(s, { mode: 'custom', env: { STUB_BODY: JSON.stringify(body) } });
    assert.equal(r.status, 1);
    assert.match(
      r.stderr,
      /leak check: a reduced response contains "@" .*\(rc 0\): nothing written/,
    );
    assert.equal(existsSync(s.out), false);
    assert.doesNotMatch(r.output, /x@y|a@b/);
  }
});

test('an "@" only in a field the reduction drops is not a leak (it never leaves the job)', () => {
  const s = setup(['com']);
  const body = {
    success: true,
    errors: [],
    messages: ['contact jane.doe@example.com'],
    result: { domains: [] },
  };
  const r = runScript(s, { mode: 'custom', env: { STUB_BODY: JSON.stringify(body) } });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(read(s.out), /@/);
});

test('the reduced response reaches jq through a file, not as an argument', () => {
  const s = setup(['com']);
  assert.equal(runScript(s, { mode: 'owner' }).status, 0);
  const argv = read(join(s.log, 'argv'));
  assert.match(argv, /--slurpfile response \S+\.response /);
  assert.doesNotMatch(argv, /--argjson response/);
  assert.doesNotMatch(argv, /11\.17/);
});

test('a response that is not JSON: response null, hash of the raw bytes', () => {
  const s = setup(['com']);
  assert.equal(runScript(s, { mode: 'html' }).status, 0);
  const [check] = checksOf(s);
  assert.deepEqual([check.response, check.body_sha256], [null, sha256('<html>challenge</html>')]);
});

test('a response that contains a secret: nothing written, nothing printed', () => {
  // leak: in a field that is kept; leak-dropped: only in a field the reduction drops (the raw
  // response is checked as well)
  for (const mode of ['leak', 'leak-dropped']) {
    const s = setup(['com']);
    const r = runScript(s, { mode });
    assert.equal(r.status, 1, mode);
    assert.match(r.stderr, /leak check: .* \(rc 0\): nothing written/);
    assert.equal(existsSync(s.out), false);
    assert.equal(leaks(r.output), false);
  }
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
