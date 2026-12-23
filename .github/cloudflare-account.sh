#!/usr/bin/env bash
# Puts CLOUDFLARE_ACCOUNT_ID in the environment of the next steps: GIVEN (the repository's
# secret or variable), else the one account that CLOUDFLARE_API_TOKEN reaches.
set -euo pipefail

account="${GIVEN:-}"

if [ -z "$account" ]; then
  found=$(curl -fsS --retry 3 -H "authorization: Bearer $CLOUDFLARE_API_TOKEN" \
    "https://api.cloudflare.com/client/v4/accounts?per_page=50" | jq -r '.result[].id')
  count=$(grep -c . <<< "$found" || true)

  if [ "$count" != 1 ]; then
    echo "::error::The Cloudflare token reaches $count accounts. Set the repository variable CLOUDFLARE_ACCOUNT_ID to the one to use."
    exit 1
  fi

  account="$found"
  echo "Using the one account that the token reaches."
else
  echo "Using the repository's CLOUDFLARE_ACCOUNT_ID."
fi

echo "CLOUDFLARE_ACCOUNT_ID=$account" >> "$GITHUB_ENV"
