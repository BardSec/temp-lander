#!/usr/bin/env bash
# Deploys worker/rebuild-cron.js to Cloudflare with a 30-minute cron trigger,
# using the Cloudflare API directly (no wrangler dependency).
# One Worker rebuilds all three EdTech IRL news sites; edit TARGETS to add/remove one.
#
# Usage:
#   CLOUDFLARE_API_TOKEN=... ./worker/deploy.sh                 # update code + cron, keep the stored GitHub token
#   CLOUDFLARE_API_TOKEN=... GITHUB_TOKEN=... ./worker/deploy.sh # also set/rotate the GitHub token secret
#
# CLOUDFLARE_API_TOKEN needs Account > Workers Scripts > Edit.
# GITHUB_TOKEN is a fine-grained PAT for the TARGETS repos with Actions: read & write.
set -euo pipefail

ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:-0b8e26d70e71fcf59e0ce3f2bbce100e}"
SCRIPT_NAME="edtechirl-news-rebuild-cron"
CRON="*/30 * * * *"
TARGETS='[
  {"repo": "BardSec/k12-cyber-news", "workflow": "deploy.yml", "ref": "claude/k12-security-news-aggregator-CZ9zy"},
  {"repo": "BardSec/hied-news",      "workflow": "deploy.yml", "ref": "main"},
  {"repo": "BardSec/ressec-news",    "workflow": "deploy.yml", "ref": "main"}
]'

: "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN}"
API="https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/workers/scripts/$SCRIPT_NAME"
AUTH=(-H "Authorization: Bearer $CLOUDFLARE_API_TOKEN")
DIR="$(cd "$(dirname "$0")" && pwd)"

check() { python3 -c 'import sys,json; d=json.load(sys.stdin); print("ok" if d.get("success") else d.get("errors")); sys.exit(0 if d.get("success") else 1)'; }

# keep_bindings preserves the GITHUB_TOKEN secret across code-only redeploys
METADATA=$(TARGETS="$TARGETS" python3 -c '
import json, os
targets = json.loads(os.environ["TARGETS"])  # fails loudly on a typo
print(json.dumps({
    "main_module": "rebuild-cron.js",
    "compatibility_date": "2026-11-01",
    "bindings": [{"type": "plain_text", "name": "TARGETS", "text": json.dumps(targets)}],
    "keep_bindings": ["secret_text"],
}))')

echo -n "Uploading script... "
curl -s -X PUT "$API" "${AUTH[@]}" \
  -F "metadata=$METADATA;type=application/json" \
  -F "rebuild-cron.js=@$DIR/rebuild-cron.js;type=application/javascript+module" | check

if [ -n "${GITHUB_TOKEN:-}" ]; then
  echo -n "Setting GITHUB_TOKEN secret... "
  python3 -c 'import json,os; print(json.dumps({"name":"GITHUB_TOKEN","text":os.environ["GITHUB_TOKEN"],"type":"secret_text"}))' |
    curl -s -X PUT "$API/secrets" "${AUTH[@]}" -H "Content-Type: application/json" --data @- | check
fi

echo -n "Setting cron ($CRON)... "
curl -s -X PUT "$API/schedules" "${AUTH[@]}" -H "Content-Type: application/json" \
  --data "[{\"cron\": \"$CRON\"}]" | check

# No fetch handler, so there's nothing to serve on workers.dev
echo -n "Disabling workers.dev route... "
curl -s -X POST "$API/subdomain" "${AUTH[@]}" -H "Content-Type: application/json" \
  --data '{"enabled": false}' | check
