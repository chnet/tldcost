# tldcost-price (maintainer notes)

The skill instructions for Claude are in [SKILL.md](SKILL.md). These notes are for people who change the skill.

- The scripts reuse the repository code (scraper merge and gate, `scripts/validate-data.mjs`), so they need a build. Run `npm run validate` (it builds `packages/core` and `scraper`) before `npm test`; the skill tests stop with a clear message when the build is missing. They do not build on their own.
- The tests run with `npm run test:scripts` and use a temporary `data/` with their own offers, never the live offer values.
- `classes.json` is pinned in `scripts/classes.test.mjs`. Moving a provider to another class, adding an operator adapter, a source host or an offer kept unknown (`keep_unknown`) is one reviewed change of `classes.json`, that test and `docs/research/providers.md`.
- `examples/strato-routes.json` maps URLs to the scraper's saved test pages for the offline run of the class "automatic".
- `scripts/inwx-csv.mjs` parses the official INWX CSV itself instead of calling the adapter: the adapter reads the JSON endpoint first, and its CSV fallback writes `year1` from the registration column, which the skill must never do (owner decision 2026-11-28, docs/research/providers.md, INWX). It reuses the scraper gate, `toCents` and `evidenceHash`. Its tests read the scraper fixture `scraper/test/fixtures/inwx/pricelist.csv`.

## Rules for records from outside the project (owner decision 2026-11-28)

- **Maintainer review:** a maintainer reviews every record that comes from outside the project, not only changes above 30 %.
  - Prices of providers with an adapter are fetched again by the project's own weekly run before they are published.
  - A hand-read price is checked against its verbatim quote, its URL and its date.
- **Same gate and the same output for every provider**, the operator's own offer (chnet.domains) included. The scripts treat the operator's own offer like every other one and never name it; the only provider-specific script is the INWX CSV comparison, which follows the INWX entry in classes.json.
- **Contributor statement:** the issue form and the pull request template ask for a statement that a contribution holds facts only and is published under CC BY 4.0, like the rest of `data/`.
- **Usage notice:** people follow the provider's robots.txt and terms and run the skill under their own responsibility; the skill enforces its hard rules (`SKILL.md`).
- **User-Agent:** runs by skill users identify as `tldcost-skill/0.1.0-user-run (+https://tldcost.io/methodik/)`: the product token `tldcost-skill` with the mark `user-run`, never `tldcost-bot` (`SKILL_USER_AGENT`). The skill sends no live request today.
- **Provider scope:**
  - Hand-read prices are allowed for the providers of the class `manual`, with a verbatim quote, the URL, the date and a maintainer review. For Amazon Route 53 only single price facts with a link to the source, no AWS text or layout (`docs/research/providers.md`, Amazon Route 53).
  - INWX, netcup and Porkbun stay maintainer-only until maintainers have recorded the terms check for automated access in `docs/research/providers.md`.
  - IONOS stays manual for the skill: the owner's acceptance of the IONOS terms risk covers the project's own adapter only.
  - Cloudflare stays manual for the skill: the project's adapter needs the project's API token. Offers the adapter has written are refused for hand entry; `.ai` stays hand-read.
