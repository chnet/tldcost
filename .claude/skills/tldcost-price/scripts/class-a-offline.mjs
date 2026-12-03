#!/usr/bin/env node
// class-a-offline.mjs — tldcost-price skill, class "automatic": runs the repository's own scraper
// (adapter, merge, 30 % gate, plausibility) in dry-run against saved pages only. No network: every
// URL must be in the routes file; robots.txt without a route counts as 404 (no rules), any other
// URL without a route fails the run. Data is read from a temporary copy of data/ and nothing is
// written.
//
//   node .claude/skills/tldcost-price/scripts/class-a-offline.mjs --provider strato --tlds io,ch
//        --routes .claude/skills/tldcost-price/examples/strato-routes.json [--data-dir DIR]
//
// routes file: { "<url>": { "file": "<path from the repository root>" } | { "body": "<text>" },
//                 optional "status" }
// Exit codes (the table for all skill scripts is in SKILL.md, "Exit codes"): 0 = no gate violation,
// 1 = gate violation (same rule as the scraper), 2 = refused (bad usage, unreadable routes file,
// missing --data-dir, a provider outside the classes automatic and automatic_maintainer_only, a
// csv_only provider), 3 = not used here (gate hits of manual-offer.mjs and inwx-csv.mjs),
// 4 = internal error (the script broke, e.g. no build). Every code other than 0 is a failure.
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { REPO_ROOT, Refusal, csvOnlyRule, providerClass, readJson, repoModule } from './lib.mjs';

/** Version of the skill, in its User-Agent. */
export const SKILL_VERSION = '0.1.0';

/**
 * User-Agent for runs by skill users (owner decision 2026-11-28): its own product token
 * `tldcost-skill`, marked as a user run, never `tldcost-bot` (the project's own runs). The repository
 * client accepts only "name/version (+https://project-url)", so the mark `user-run` is part of the
 * version. The skill sends no live request today; only the offline run uses it.
 */
export const SKILL_USER_AGENT = `tldcost-skill/${SKILL_VERSION}-user-run (+https://tldcost.io/methodik/)`;

/** fetch stand-in that serves only the routes; it never reaches the network. */
export function offlineFetch(routes, root = REPO_ROOT) {
  const calls = [];
  const fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    const r = routes[url];
    if (!r) {
      if (new URL(url).pathname === '/robots.txt') return new Response('', { status: 404 });
      throw new Error(`offline: no saved page for ${url} (this mode never uses the network)`);
    }
    const body =
      r.file !== undefined
        ? readFileSync(join(root, r.file))
        : new TextEncoder().encode(r.body ?? '');
    return new Response(body, { status: r.status ?? 200, headers: r.headers ?? {} });
  };
  return { fetch, calls };
}

export async function runOffline({ provider, tlds, routes, dataDir, root = REPO_ROOT, now }) {
  const cls = providerClass(provider, dataDir ?? join(root, 'data'));
  if (cls !== 'automatic' && cls !== 'automatic_maintainer_only') {
    throw new Refusal(`${provider}: class ${cls}; only providers with a scraper adapter run here`);
  }
  // never the adapter of a csv_only provider, not even against saved pages (owner decision 2026-11-28)
  if (csvOnlyRule(provider)) {
    throw new Refusal(
      `${provider}: the skill never runs this adapter; compare the official CSV with inwx-csv.mjs and enter other prices with manual-offer.mjs`,
    );
  }
  const { ADAPTERS } = await repoModule('scraper/dist/adapters/index.js', root);
  const { HttpClient } = await repoModule('scraper/dist/http.js', root);
  const { run, exitCode } = await repoModule('scraper/dist/run.js', root);
  const adapter = ADAPTERS.find((a) => a.id === provider);
  if (!adapter) throw new Refusal(`${provider}: no scraper adapter`);
  const { fetch, calls } = offlineFetch(routes, root);
  let clock = 0;
  const http = new HttpClient({
    userAgent: SKILL_USER_AGENT,
    fetch,
    // virtual clock: the polite pauses are kept in order but nobody waits for saved pages
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  });
  const tmp = mkdtempSync(join(tmpdir(), 'tldcost-price-a-'));
  try {
    const data = join(tmp, 'data');
    cpSync(dataDir ?? join(root, 'data'), data, { recursive: true });
    const report = await run({
      dataDir: data,
      adapters: [adapter],
      http,
      tlds,
      dryRun: true,
      fx: false,
      ...(now ? { now } : {}),
    });
    return { report, calls, exit: exitCode(report) };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const USAGE =
  'usage: class-a-offline.mjs --provider <id> --tlds a,b --routes <routes.json> [--data-dir DIR]';

/**
 * The one stderr line of an internal error: "internal error: <message>", first line only and at most
 * 200 characters. Never a stack trace, never data contents: a JSON syntax error (whose message
 * quotes the file) shows only its kind.
 */
export function internalErrorLine(err) {
  if (err instanceof SyntaxError) return 'internal error: SyntaxError (contents not shown)';
  const message = err instanceof Error ? err.message : String(err);
  return `internal error: ${message.split('\n', 1)[0].slice(0, 200)}`;
}

/**
 * Exit code of a run. Bad usage, an unreadable routes file, a missing --data-dir and a Refusal of
 * runOffline are exit 2; any other error is exit 4 ("internal error"), never a crash with exit 1,
 * which means a gate violation. `deps.runOffline` is replaceable for tests.
 */
export async function main(argv, deps = {}) {
  try {
    return await checkedMain(argv, deps.runOffline ?? runOffline);
  } catch (err) {
    console.error(internalErrorLine(err));
    return 4;
  }
}

async function checkedMain(argv, runOfflineImpl) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        provider: { type: 'string' },
        tlds: { type: 'string' },
        routes: { type: 'string' },
        'data-dir': { type: 'string' },
      },
    }));
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`);
    return 2;
  }
  if (!values.provider || !values.tlds || !values.routes) {
    console.error(USAGE);
    return 2;
  }
  let routes;
  try {
    routes = readJson(resolve(values.routes));
  } catch (err) {
    console.error(
      `routes refused: ${values.routes}: not a readable JSON file (${err.code ?? err.name})`,
    );
    return 2;
  }
  const dataDir = values['data-dir'] && resolve(values['data-dir']);
  if (dataDir && !(existsSync(dataDir) && statSync(dataDir).isDirectory())) {
    console.error(`data-dir refused: ${values['data-dir']}: not a directory`);
    return 2;
  }
  let run;
  try {
    run = await runOfflineImpl({
      provider: values.provider,
      tlds: values.tlds
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      routes,
      dataDir,
    });
  } catch (err) {
    // only the refusals of runOffline (class, csv_only, no adapter); anything else is internal
    if (!(err instanceof Refusal)) throw err;
    console.error(`refused: ${err.message}`);
    return 2;
  }
  const { report, calls, exit } = run;
  for (const v of report.violations)
    console.error(`${v.kind.toUpperCase()} ${v.provider}/${v.tld}: ${v.reason}`);
  console.log(
    JSON.stringify(
      {
        requests: calls,
        providers: report.providers,
        changes: report.changes,
        violations: report.violations,
        plausibility: report.plausibility,
      },
      null,
      2,
    ),
  );
  return exit;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
