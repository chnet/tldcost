#!/usr/bin/env bash
# Cloudflare Registrar domain-check for the data workflow (job cloudflare-fetch in update-data.yml).
# The only place that sees the Cloudflare token and account ID: it runs in its own job without npm
# and without any third-party code, and hands the raw responses to the scraper as a file. The
# scraper (adapter cloudflare) never sees a secret.
#
#   CLOUDFLARE_REGISTRAR_TOKEN=… CLOUDFLARE_REGISTRAR_ACCOUNT_ID=… \
#     bash scripts/cloudflare-fetch.sh data/offers/cloudflare "$RUNNER_TEMP/cloudflare-checks.json"
#
# Per stored offer file <tld>.json (except .ai, which the adapter skips: 2-year minimum term, entered
# by hand): one POST domain-check for a random name that is very likely free
# ("It is a read-only operation — it does not create, modify, or reserve any domains"), at least
# one second apart. The URL (with the account ID) and the Authorization header reach curl through
# its config on stdin, so neither appears in the process list; the leak check reads them through a
# process substitution, not from its arguments either. Redirects are not followed.
#
# Output (JSON): {"schema_version": 1, "checks": [{tld, name, fetched_at, status, body_base64}]}.
# status 0 = the request failed (no response). The raw body is kept as base64, so the scraper can
# hash the exact bytes (evidence_hash). Before the file is written, every response is checked for
# the token and the account ID: on a hit, or when the check itself fails, nothing is written and the
# script fails. Messages never
# contain either value. Needs bash, curl, jq, openssl and base64 (all on the GitHub runner).
set -euo pipefail

fail() {
  echo "cloudflare-fetch: $1" >&2
  exit 1
}

[ "$#" -eq 2 ] || fail "usage: cloudflare-fetch.sh <offers-dir> <out-file>"
dir=$1
out=$2
token=${CLOUDFLARE_REGISTRAR_TOKEN:-}
account=${CLOUDFLARE_REGISTRAR_ACCOUNT_ID:-}
[ -n "$token" ] || fail "CLOUDFLARE_REGISTRAR_TOKEN is not set"
[ -n "$account" ] || fail "CLOUDFLARE_REGISTRAR_ACCOUNT_ID is not set"
[[ "$token" =~ ^[A-Za-z0-9_-]{20,}$ ]] || fail "CLOUDFLARE_REGISTRAR_TOKEN has an unexpected format"
[[ "$account" =~ ^[0-9a-f]{32}$ ]] || fail "CLOUDFLARE_REGISTRAR_ACCOUNT_ID has an unexpected format"
gap=${CLOUDFLARE_FETCH_GAP:-1}
user_agent='tldcost-bot (+https://tldcost.io/methodik/)'

tlds=()
for file in "$dir"/*.json; do
  [ -e "$file" ] || continue
  tld=$(basename "$file" .json)
  [[ "$tld" =~ ^[a-z0-9-]+$ ]] || fail "unexpected offer file name: $(basename "$file")"
  [ "$tld" = ai ] && continue
  tlds+=("$tld")
done
[ "${#tlds[@]}" -gt 0 ] || fail "no offer files in $dir"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
entries="$work/entries.jsonl"
: > "$entries"

first=1
for tld in "${tlds[@]}"; do
  if [ "$first" = 1 ]; then first=0; else sleep "$gap"; fi
  name="tldcost-check-$(openssl rand -hex 6).$tld"
  body="$work/$tld.body"
  fetched_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  set +e
  status=$(
    printf 'url = "https://api.cloudflare.com/client/v4/accounts/%s/registrar/domain-check"\nheader = "Authorization: Bearer %s"\n' \
      "$account" "$token" |
      curl --config - --silent --request POST --proto '=https' --max-time 30 \
        --header 'Content-Type: application/json' --header 'Accept: application/json' \
        --user-agent "$user_agent" --data "{\"domains\":[\"$name\"]}" \
        --output "$body" --write-out '%{http_code}' 2> /dev/null
  )
  code=$?
  set -e
  if [ "$code" -ne 0 ] || ! [[ "$status" =~ ^[0-9]{3}$ ]]; then
    echo "cloudflare-fetch: .$tld request failed (curl exit $code)" >&2
    status=0
    : > "$body"
  fi
  [ -f "$body" ] || : > "$body"
  echo "cloudflare-fetch: .$tld HTTP $status"
  jq -nc --arg tld "$tld" --arg name "$name" --arg at "$fetched_at" --argjson status "$status" \
    --arg b64 "$(base64 < "$body" | tr -d '\n')" \
    '{tld: $tld, name: $name, fetched_at: $at, status: $status, body_base64: $b64}' >> "$entries"
done

# Leak check before anything leaves this script: neither value may appear in a response. The values
# reach grep as a pattern file (printf is a builtin), not as arguments. Fail closed: only exit 1
# (no match) lets the file through; a match (0) or an error of grep (2) writes nothing.
set +e
grep -rqF -f <(printf '%s\n' "$token" "$account") "$work"
rc=$?
set -e
[ "$rc" -eq 1 ] || fail "leak check: a response contains a Cloudflare secret or grep failed (rc $rc): nothing written"

jq -s '{schema_version: 1, checks: .}' "$entries" > "$work/out.json"
mv "$work/out.json" "$out"
echo "cloudflare-fetch: ${#tlds[@]} checks written"
