#!/bin/sh
# Emit stable identifiers for open issues in a repository you have configured.
set -eu
: "${CYCLEPILOT_URL:?Set CYCLEPILOT_URL}" "${CYCLEPILOT_KEY:?Set CYCLEPILOT_KEY}"
gh issue list --repo "${1:?Expected owner/repository}" --state open --limit 100 \
  --json number,title,url,createdAt --jq '.[] | {id:(.url+"#open"),type:"issues.opened",subject:("#"+(.number|tostring)),summary:.title[0:200],link:.url}' |
while IFS= read -r item; do
  curl -fsS -H "Authorization: Bearer $CYCLEPILOT_KEY" -H 'Content-Type: application/json' \
    --data-binary "$item" "$CYCLEPILOT_URL/v1/events"
  printf '\n'
done
