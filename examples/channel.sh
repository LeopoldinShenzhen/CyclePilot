#!/bin/sh
# Print cards locally. No external message is sent.
set -eu
url=${CYCLEPILOT_URL:?Set CYCLEPILOT_URL}
auth="Authorization: Bearer ${CYCLEPILOT_KEY:?Set CYCLEPILOT_KEY}"
while :; do
  result=$(curl -fsS -H "$auth" "$url/v1/cards/next?wait=5")
  if [ "$(printf %s "$result" | jq '.card != null')" = true ]; then
    printf %s "$result" | jq '.card | {id,version,title,text,options,state}'
    id=$(printf %s "$result" | jq -er '.card.id')
    body=$(printf %s "$result" | jq -c '.card | {version,ref:("console-"+(.id|tostring))}')
    curl -fsS -H "$auth" -H 'Content-Type: application/json' --data-binary "$body" \
      "$url/v1/cards/$id/delivered"
    printf '\n'
  fi
  if [ "${CYCLEPILOT_ONCE:-0}" = 1 ]; then break; fi
done
