# tldcost-price (maintainer notes)

The skill instructions for Claude are in [SKILL.md](SKILL.md). These notes are for people who change the skill.

- The scripts reuse the repository code (scraper merge and gate, `scripts/validate-data.mjs`), so they need a build. Run `npm run validate` (it builds `packages/core` and `scraper`) before `npm test`; the skill tests stop with a clear message when the build is missing. They do not build on their own.
- The tests run with `npm run test:scripts` and use a temporary `data/` with their own offers, never the live offer values.
- `classes.json` is pinned in `scripts/classes.test.mjs`. Moving a provider to another class, adding an operator adapter or a source host is one reviewed change of `classes.json`, that test and `docs/research/providers.md`.
- `examples/strato-routes.json` maps URLs to the scraper's saved test pages for the offline run of the class "automatic".
- `scripts/inwx-csv.mjs` parses the official INWX CSV itself instead of calling the adapter: the adapter reads the JSON endpoint first, and its CSV fallback writes `year1` from the registration column, which the skill must never do (owner decision 2026-11-28, docs/research/providers.md, INWX). It reuses the scraper gate, `toCents` and `evidenceHash`. Its tests read the scraper fixture `scraper/test/fixtures/inwx/pricelist.csv`.
