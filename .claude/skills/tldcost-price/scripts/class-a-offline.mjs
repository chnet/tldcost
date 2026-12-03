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
// csv_only provider, or a provider run that failed: a URL without a saved page, a saved file that is
// missing, a page the adapter refused, no provider file in the data dir; this wins over 1),
// 3 = not used here (gate hits of manual-offer.mjs and inwx-csv.mjs), 4 = internal error (the script
// broke, e.g. no build, or an error thrown out of the adapter's fetch as a whole that is not a
// Refusal, an HttpError or a plain Error; an error for one TLD is in failed[] and stays 2). Every code
// other than 0 is a failure.
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  REPO_ROOT,
  Refusal,
  csvOnlyRule,
  dataDirRefusal,
  exitOnInternalError,
  providerClass,
  readJson,
  repoModule,
} from './lib.mjs';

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
      throw new Refusal(`offline: no saved page for ${url} (this mode never uses the network)`);
    }
    let body;
    if (r.file === undefined) body = new TextEncoder().encode(r.body ?? '');
    else {
      try {
        body = readFileSync(join(root, r.file));
      } catch (err) {
        throw new Refusal(`offline: saved page ${r.file} for ${url} cannot be read (${err.code})`, {
          cause: err,
        });
      }
    }
    return new Response(body, { status: r.status ?? 200, headers: r.headers ?? {} });
  };
  return { fetch, calls };
}

/**
 * Whether an adapter error is about the input of the offline run (exit 2) and not a bug (exit 4): a
 * Refusal (no saved page, a saved file that cannot be read), an HttpError (a saved status) or a plain
 * Error, which is how the adapters refuse a page that does not fit. Checked exactly: TypeError,
 * RangeError, SyntaxError and the like are also `instanceof Error`, and they are bugs.
 */
export function isInputError(err, HttpErrorClass) {
  if (err instanceof Refusal) return true;
  if (HttpErrorClass && err instanceof HttpErrorClass) return true;
  return err !== null && typeof err === 'object' && Object.getPrototypeOf(err) === Error.prototype;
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
  const { HttpClient, HttpError } = await repoModule('scraper/dist/http.js', root);
  const { run, exitCode } = await repoModule('scraper/dist/run.js', root);
  const adapter = ADAPTERS.find((a) => a.id === provider);
  if (!adapter) throw new Refusal(`${provider}: no scraper adapter`);
  // the scraper keeps only the message of a failed adapter: keep the error itself to tell a refused
  // input (exit 2) from a bug (exit 4)
  let thrown;
  const watched = {
    ...adapter,
    async fetch(ctx) {
      try {
        return await adapter.fetch(ctx);
      } catch (err) {
        thrown = err;
        throw err;
      }
    },
  };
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
      adapters: [watched],
      http,
      tlds,
      dryRun: true,
      fx: false,
      ...(now ? { now } : {}),
    });
    const internalError =
      thrown !== undefined && !isInputError(thrown, HttpError) ? thrown : undefined;
    return { report, calls, exit: exitCode(report), internalError };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const USAGE =
  'usage: class-a-offline.mjs --provider <id> --tlds a,b --routes <routes.json> [--data-dir DIR]';

/**
 * The one stderr line for a provider run that did not end "ok", or undefined: a failed adapter, a
 * missing provider file, or TLDs the adapter refused (failed[]). First line of the reason only, at
 * most 200 characters. Not offered and skipped TLDs are results, not failures.
 */
export function runFailureLine(report) {
  const cut = (text) =>
    String(text ?? '')
      .split('\n', 1)[0]
      .slice(0, 200);
  for (const p of report.providers) {
    if (p.status === 'no-provider-file') {
      return `refused: ${p.id}: no providers/${p.id}.json in the data dir, nothing was run`;
    }
    if (p.status !== 'ok') return `refused: ${p.id}: run ${p.status}: ${cut(p.error)}`;
    if (p.failed.length) {
      const tlds = p.failed.map((f) => `.${f.tld} (${f.reason})`).join(', ');
      return `refused: ${p.id}: ${p.failed.length} TLD(s) failed: ${cut(tlds)}`;
    }
  }
  return undefined;
}

/**
 * Exit code of a run. Bad usage, an unreadable routes file, a missing --data-dir, a Refusal of
 * runOffline and a provider run that did not end "ok" are exit 2; any other error is exit 4
 * ("internal error"), never a crash with exit 1, which means a gate violation. `deps.runOffline` is
 * replaceable for tests.
 */
export function main(argv, deps = {}) {
  return exitOnInternalError(() => checkedMain(argv, deps.runOffline ?? runOffline));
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
  // presence, not truthiness: "" is refused (exit 2), never an fs error (exit 4) or the real data/
  const dataDir = values['data-dir'] !== undefined ? resolve(values['data-dir']) : undefined;
  const dataDirRefused = dataDir !== undefined && dataDirRefusal(values['data-dir'], dataDir);
  if (dataDirRefused) {
    console.error(dataDirRefused);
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
  // an adapter that broke (not a refused input) is an internal error: exit 4, one line
  if (run.internalError !== undefined) throw run.internalError;
  const { report, calls, exit } = run;
  for (const v of report.violations)
    console.error(`${v.kind.toUpperCase()} ${v.provider}/${v.tld}: ${v.reason}`);
  // a failed run is never "no gate violation": its status is not only in the JSON
  const failure = runFailureLine(report);
  if (failure) console.error(failure);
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
  return failure ? 2 : exit;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
