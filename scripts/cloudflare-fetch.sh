#!/usr/bin/env bash
# Cloudflare Registrar domain-check for the data workflow (job cloudflare-fetch in update-data.yml).
# The only place that sees the Cloudflare token and account ID: it runs in its own job without npm
# and without any third-party code, and hands the scraper a file with only the fields it reads and
# the sha256 of each response, never a raw response (see Output below). The scraper (adapter
# cloudflare) never sees a secret.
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
# Output (JSON): {"schema_version": 2, "checks": [{tld, name, fetched_at, status, body_sha256,
# response}]}. status 0 = the request failed (no response). The raw responses never leave this
# script: body_sha256 is the sha256 of the raw bytes (for evidence_hash, "sha256:<hex>"), and
# response keeps only the fields the scraper reads (success, up to three errors with code and
# message, and the entry for the checked name with name, registrable, tier, reason and the three
# pricing fields), in the same structure and without converting any type; it is null when the
# response is empty or not a single JSON object. The scraper decides on every value. Before the
# file is written, the raw responses and the reduced entries are checked for the token and the
# account ID: on a hit, or when the check itself fails, nothing is written and the script fails.
# Messages never contain either value. Needs bash, curl, jq and openssl (all on the GitHub runner).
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
# The fields the scraper reads, nothing else. A leaf value (string, number, boolean, null) is kept
# as it came; a value of an unexpected type (an object or a list where a leaf belongs, anything but
# the expected object or list for errors, result, domains and pricing) becomes
# {"unexpected_type": "<type>"}, so no other response content reaches the file. The free texts
# (errors[].message and reason) are cut to 200 characters; a free text with an "@" (an e-mail
# address, for example) becomes {"redacted": "contains an at sign"} instead, so only that entry is
# affected. The scraper fails closed on every such marker in a field it decides on; the free texts
# appear only in failure messages. A response that is not one JSON object gives null.
# shellcheck disable=SC2016 # $name is a jq variable
reduce='def leaf: if type == "object" or type == "array" then {unexpected_type: type} else . end;
  def text: if type == "string"
    then (if test("@") then {redacted: "contains an at sign"} else .[:200] end)
    else leaf end;
  def marker: {unexpected_type: type};
  if length == 1 and (.[0] | type) == "object" then .[0] | {
    success: (.success | leaf),
    errors: (if (.errors | type) == "array"
      then [.errors[:3][] | if type == "object"
        then {code: (.code | leaf), message: (.message | text)}
        elif . == null then null
        else marker end]
      elif .errors == null then null
      else (.errors | marker) end),
    result: (if (.result | type) == "object"
      then {domains: (if (.result.domains | type) == "array"
        then [.result.domains[] | select(type == "object" and .name == $name)
          | {name: (.name | leaf), registrable: (.registrable | leaf), tier: (.tier | leaf),
             reason: (.reason | text),
             pricing: (if (.pricing | type) == "object"
               then .pricing | {currency: (.currency | leaf),
                 registration_cost: (.registration_cost | leaf),
                 renewal_cost: (.renewal_cost | leaf)}
               elif .pricing == null then null
               else (.pricing | marker) end)}]
        else (.result.domains | marker) end)}
      elif .result == null then null
      else (.result | marker) end)
  } else null end'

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
  hash=$(openssl dgst -sha256 -r "$body")
  hash="sha256:${hash%% *}"
  [[ "$hash" =~ ^sha256:[0-9a-f]{64}$ ]] || fail ".$tld: no sha256 of the response"
  # the reduced response goes through a file, never through an argument
  resp="$work/$tld.response"
  jq -c -s --arg name "$name" "$reduce" "$body" > "$resp" 2> /dev/null || echo null > "$resp"
  [ -s "$resp" ] || echo null > "$resp"
  jq -nc --arg tld "$tld" --arg name "$name" --arg at "$fetched_at" --argjson status "$status" \
    --arg hash "$hash" --slurpfile response "$resp" \
    '{tld: $tld, name: $name, fetched_at: $at, status: $status, body_sha256: $hash,
      response: $response[0]}' >> "$entries"
done

# Leak check before anything leaves this script: neither value may appear in a raw response or in a
# reduced entry (both are in $work, the entries as plain JSON). The values
# reach grep as a pattern file (printf is a builtin), not as arguments. Fail closed: only exit 1
# (no match) lets the file through; a match (0) or an error of grep (2) writes nothing.
set +e
grep -rqF -f <(printf '%s\n' "$token" "$account") "$work"
rc=$?
set -e
[ "$rc" -eq 1 ] || fail "leak check: a response contains a Cloudflare secret or grep failed (rc $rc): nothing written"
# Backstop: the reduced entries are what leaves the job. The free texts are already redacted, so an
# "@" left there sits in an unexpected place (for example a code or a tier) and counts as a leak:
# nothing is written. Raw responses never leave the job and are not checked for it.
set +e
grep -qF '@' "$entries"
rc=$?
set -e
[ "$rc" -eq 1 ] || fail "leak check: a reduced response contains \"@\" (possibly an e-mail address) or grep failed (rc $rc): nothing written"

jq -s '{schema_version: 2, checks: .}' "$entries" > "$work/out.json"
mv "$work/out.json" "$out"
echo "cloudflare-fetch: ${#tlds[@]} checks written"
