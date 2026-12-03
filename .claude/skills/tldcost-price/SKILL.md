---
name: tldcost-price
description: Turn a domain price that a person read on a registrar's public page into a tldcost offer record, check it, and prepare a pull request table or a "Price or detail wrong" issue.
---

<!--
Prototype (draft). Open points, to be checked against the official docs before any release:
TODO(unverified-1): whether skills on claude.ai have network access, and which hosts they can reach.
  Until checked, the claude.ai use is "issue text only" (no repository checks).
TODO(unverified-2): the full SKILL.md frontmatter reference for Claude Code (e.g. allowed-tools,
  disable-model-invocation). Only name and description are used here; on claude.ai uploads they
  are required, name at most 64 and description at most 200 characters.
TODO(unverified-3): whether a project skill in .claude/skills/ loads without a trust prompt on the
  first run after a clone.
TODO(unverified-4): the Agent Skills overview of the Claude API was not read; API use is untested.
-->

# tldcost-price

tldcost compares domain prices with a public source for every number. This skill helps a person bring a register, renew or transfer price for one TLD at one registrar into the tldcost data, in the exact format of `schema/offer.schema.json`, and hand it back through the normal contribution route (`.github/CONTRIBUTING.md`).

## Usage notice

Tell the person before the first step:
- Follow the provider's robots.txt and terms. Read only public price pages in a normal browser.
- You run this skill under your own responsibility.
- The skill enforces its hard rules below: it makes no request to registrar pages, needs no login and submits nothing.

## Hard rules (never break them)

1. **No automated access to registrar pages from this skill.** Do not fetch a registrar page with a web tool, a script or a browser. Do not open, read, click or screenshot a page through browser control or computer use, not even the user's own browser. The person reads the page themselves and pastes the text.
2. **No login, no secrets, no customer data.** Never ask for an account, an API token, a cookie or a password. Never put names, e-mail addresses, customer numbers or invoices into a file, an issue or a pull request.
3. **Public source only.** The page must open without logging in. No coupon codes, no cart or checkout pages. "No public source, no change."
4. **The class decides the route.** Look the provider up in `classes.json` (below). Never move a provider to another class; that is a reviewed repository change.
5. **This skill never submits anything.** It does not open issues or pull requests and makes no call to GitHub. The person submits the text or the diff.
6. **Never set `provider_verified`.** Maintainers set it.
7. **Same rules for every provider**, including the portal operator's own offer (chnet.domains): the same classes, the same 30 % gate, the same validate-data check and the same output for the pull request or issue. The scripts treat the operator's own offer like every other one and never name it; the only provider-specific route is the INWX CSV comparison, which follows its class entry in `classes.json`.
8. **Never run the INWX adapter**, not with `class-a-offline.mjs` and not with `npm run scrape` (also not `--dry-run`). For INWX the skill compares only the official CSV download (renewal, transfer); first-year prices and promos go through the manual route.

## Classes (`classes.json`)

| Class | Meaning | What to do |
|---|---|---|
| `manual` | The registrar's page may not be read automatically (JavaScript app, bot protection, terms, no public price list). The source must be one of the hosts listed for the provider under `sources`. | Ask the person to read the page in a normal browser and paste the text. Run `manual-offer.mjs`. A hand-read price is allowed with a verbatim quote, the URL and the date; a maintainer reviews it before it is published. **Amazon Route 53:** only single price facts with a link to the source: the quote holds only the TLD and its amounts, no other AWS text or layout. |
| `automatic` | A scraper adapter reads the public price source in the weekly update. | Do not enter prices by hand. To show what the adapter reads from saved pages, run `class-a-offline.mjs` (no network). |
| `automatic_maintainer_only` | Adapter exists, the terms check for automated access is still open (INWX, netcup, Porkbun). | Same as `automatic`, for maintainers only, until maintainers have recorded the terms check in `docs/research/providers.md`. Not offered to other users. Exception: providers under `csv_only` (INWX), see below. |
| `csv_only` (INWX) | The skill never runs this adapter: it reads an undocumented JSON endpoint first. | Maintainers only. Compare the official CSV with `inwx-csv.mjs` (renewal and transfer only); enter first-year prices and promos with `manual-offer.mjs`. |
| `keep_unknown` (per TLD) | Offered, but by an owner decision no price is confirmed by hand (Route 53 .ai): all price fields `null`, `confidence` `low`. | Never read. `manual-offer.mjs` refuses every reading for it (exit 2). |
| `operator_adapter` (subset of `manual`) | The project has or plans its own adapter that needs the project's credentials or covers only the project's own requests. | Same as `manual`: skill users never run that adapter. IONOS stays manual for the skill: the owner accepted the IONOS terms risk for the project's own adapter only. Cloudflare stays manual for the skill: the project's adapter needs the project's API token. An offer the adapter has written (`evidence.method` not `manual`) is refused for hand entry, because the next run would overwrite it; Cloudflare `.ai` is never read by the adapter and stays hand-read. |
| not listed | Excluded provider (`collection.status` in `data/providers/<id>.json`) or unknown registrar. | Stop. Explain that a new provider needs research and a maintainer decision first. |

## Class `manual`: step by step

1. Ask the person for: provider id, TLD, the page URL, the time they read it (UTC), and the **verbatim** page text with the price, currency, VAT statement and term (at most 500 characters).
2. Write a reading file (JSON). Amounts are typed exactly as on the page, as strings (`"0,99"`, `"11.62"`); each one must appear in `quote` as a whole number (`"0,9"` is not found in `0,99 €`). Use `null` for a price the page says is not available. `register` and `renew` are required (an amount or `null`; for INWX `renew` is not entered, see below). Leave `register_regular`, `transfer` or `setup` out only if the page does not cover it: the stored value is then kept and a warning is printed. Without a promo, a missing `register_regular` is set to `register` (the price read is the list price). A `null` that would turn a stored first-year or renewal price (`register`, `register_regular`, `renew`) into unknown is refused (exit 2) unless `--delist "<reason>"` is given, for example when the page no longer offers the TLD; the reason is public and goes into the `--format pr` output: one line, at most 200 characters, checked for e-mail, IBAN, customer or invoice number. The reason, `quote` and `promo.conditions` are refused when they contain a control character (Unicode Cc), a format character (Cf: bidi, zero-width and tag characters), a line or paragraph separator (Zl, Zp), another invisible character (Default_Ignorable_Code_Point, for example U+3164 or a variation selector) or a lone surrogate (Cs, half of a UTF-16 pair, for example `\ud800` in JSON); only the soft hyphen U+00AD is allowed among them. Paste the page text as one plain line.

   ```json
   {
     "provider": "<id from data/providers/>",
     "tld": "<tld without dot>",
     "source_url": "https://<public price page on a host listed for the provider in classes.json>",
     "fetched_at": "<YYYY-MM-DDTHH:MM:SSZ, when the person read the page>",
     "quote": "<verbatim page text with price, currency, VAT and term>",
     "currency": "EUR",
     "vat_included": true,
     "unit": "month",
     "register": "<amount>",
     "register_regular": "<amount without promo>",
     "renew": "<amount>",
     "transfer": "<amount or null>",
     "setup": "<amount>",
     "promo": { "conditions": "<verbatim promo conditions>", "valid_until": null }
   }
   ```

   - `vat_included`: `true` gross, `false` net, `null` only when the page makes no VAT statement (non-EU providers only).
   - `unit`: `month` or `year`, as the page shows the price.
   - Optional: `term_years`, `renewal_term_years` (1-10), `vat_rate_bp` (basis points, 1900 = 19 %), `confidence` (`medium` with a quote, default; or `low`).
   - `fetched_at`: more than 5 minutes in the future is refused; older than 30 days gives a warning (the site marks such a price as stale).
   - `promo` only for a public promo shown at that time, with its conditions (at most 500 characters, `valid_until` `YYYY-MM-DD` or `null`); never a coupon. A promo needs `register_regular`, and `register` must be below it.
3. In a checkout of the repository (after `npm ci` and `npm run typecheck`), run:

   ```sh
   node .claude/skills/tldcost-price/scripts/manual-offer.mjs reading.json            # JSON report
   node .claude/skills/tldcost-price/scripts/manual-offer.mjs reading.json --format pr
   node .claude/skills/tldcost-price/scripts/manual-offer.mjs reading.json --format issue
   ```

   The script builds the offer with the scraper's own merge (stored contract, features and promo limits stay), runs `scripts/validate-data.mjs` on a temporary copy of `data/` and applies the scraper's 30 % rule. Exit codes: 0 ok, 1 validate-data findings, 2 input refused (also bad usage, a reading file that is missing or not JSON, or a `--data-dir` that is empty or not a directory), 3 gate hits (unless `--human-checked` is given), 4 internal error (for example a stored offer that is not valid JSON: it is never treated as a new TLD and never overwritten; see "Exit codes" below). `--data-dir DIR` checks against another copy of `data/` (tests, maintainers).
4. **Every gate hit must be shown to the person and copied into the pull request or issue.** A hit means a regular price or renewal changed by more than 30 %, or a setup or transfer fee rose by more than 30 % or from 0. A person must compare it with the source before anything is written.
5. Hand back:
   - with a fork and a checkout: `--write` writes `data/offers/<provider>/<tld>.json` and the price history; it refuses when there are findings, and needs `--human-checked` when there are gate hits. Then the person opens a pull request with the `--format pr` table and ticks the connection box if they work for the provider;
   - without a checkout: the person submits the `--format issue` text through the "Price or detail wrong" form (one issue per field). The skill does not submit it.

   Both routes ask the person to confirm the contributor statement (facts only, published under CC BY 4.0 like the rest of `data/`).

## After submission: maintainer review

Tell the person that nothing they submit is published unchecked (owner decision 2026-11-28):
- A maintainer reviews every record from outside the project, not only changes above 30 %.
- Prices of the classes `automatic` and `automatic_maintainer_only` are fetched again by the project's own weekly run before they are published.
- A hand-read price (class `manual`, and first-year prices and promos of INWX) is checked against its verbatim quote, its URL and its date.

## INWX: official CSV only (maintainers)

INWX stays maintainer-only (the terms check for automated access is still open). The skill never runs the INWX adapter. For INWX the skill compares only the official CSV download (renewal, transfer); first-year prices and promos go through the manual route (`classes.json`, `csv_only`):

1. The maintainer downloads the CSV from the INWX price list page and saves it, noting the time (UTC).
2. Compare the renewal and transfer prices with the stored offers:

   ```sh
   node .claude/skills/tldcost-price/scripts/inwx-csv.mjs --csv pricelist.csv \
     --fetched-at 2026-11-28T08:00:00Z --tlds de,com,org --format pr
   ```

   The script reads only the saved file, makes no request and writes nothing. It prints every difference, the sha256 of the CSV and every hit of the scraper's 30 % rule. Exit codes: 0 compared without hits, 2 refused (bad usage, a missing or unreadable CSV, a `--data-dir` that is empty, not a directory or without `providers/inwx.json`, a bad `--fetched-at`, a changed header, a short or duplicate row), 3 gate hits, 4 internal error (for example the build is missing or a stored offer is broken or not valid JSON; see "Exit codes" below).
3. **The CSV registration price („Neu-Registrierung“) is never used.** The CSV mixes promo prices into it without marking them, and has no regular first-year price and no promo dates. First-year prices and promos go through the manual route with a verbatim quote: `manual-offer.mjs` with `register`, optionally `register_regular` and `promo`. For INWX it refuses `renew`, `transfer`, `setup`, terms and `vat_rate_bp` (they stay as stored or come from the CSV comparison), and it refuses a currency, VAT mode or unit other than the stored offer's (INWX offers are net, per year).
4. The weekly update of the repository keeps maintaining the INWX offers; it may replace a hand entry in its next run.

## Class `automatic`: offline only

```sh
node .claude/skills/tldcost-price/scripts/class-a-offline.mjs --provider strato --tlds io,ch \
  --routes .claude/skills/tldcost-price/examples/strato-routes.json
```

This runs the provider's adapter, merge, gate and plausibility check of the repository in dry-run against saved pages listed in the routes file. A URL without a saved page fails the run; nothing is fetched and nothing is written. Live collection stays with the weekly update of the repository. Exit codes: 0 no gate violation, 1 gate violation (the scraper's rule), 2 refused (bad usage, a routes file that is missing or not JSON, a `--data-dir` that is empty or not a directory, a provider outside the classes `automatic` and `automatic_maintainer_only`, a `csv_only` provider, or a run that failed: a URL without a saved page, a saved file that is missing, a page the adapter refused, or no provider file in the data dir; one line `refused: …` on stderr, and 2 wins over 1), 4 internal error (the script broke, for example the build is missing, or an error thrown out of the adapter as a whole that is not a refused page, such as a TypeError; an error for one TLD is a refused page (2), whatever its type; one line `internal error: …`). 3 is not used by this script. All codes of all scripts: see "Exit codes" below.

**User-Agent for runs by skill users** (owner decision 2026-11-28): `tldcost-skill/0.1.0-user-run (+https://tldcost.io/methodik/)`: its own product token `tldcost-skill`, marked `user-run`, never `tldcost-bot`, which stays for the project's own runs (`SKILL_USER_AGENT` in `scripts/class-a-offline.mjs`). The skill makes no live request today, so the token is only defined, not sent to any provider.

## Exit codes

One table for all scripts of the skill. Every code other than 0 is a failure; a caller must never treat only 1 or 2 as one.

| Code | `manual-offer.mjs` | `inwx-csv.mjs` | `class-a-offline.mjs` |
|---|---|---|---|
| 0 | ok | compared without hits | no gate violation |
| 1 | validate-data findings | not used | gate violation (the scraper's rule) |
| 2 | input refused | refused | refused (also a run that failed) |
| 3 | gate hits (unless `--human-checked`) | gate hits | not used |
| 4 | internal error | internal error | internal error |

Exit 4 means the script broke, not the input (for example the build is missing): one line `internal error: …`, the first line of the message, at most 200 characters, no stack trace and no data contents. No script ends with Node's own crash code 1.

## Installing (Claude Code)

- In a clone of the repository, Claude Code loads project skills from `.claude/skills/` ([docs](https://code.claude.com/docs/en/skills)).
- As a personal skill, copy this folder to `~/.claude/skills/tldcost-price/` ([docs](https://code.claude.com/docs/en/skills)). The scripts still need a checkout.
- Install skills only from sources you trust, and review them before you enable them ([docs](https://support.claude.com/en/articles/12512180-using-skills-in-claude)).
