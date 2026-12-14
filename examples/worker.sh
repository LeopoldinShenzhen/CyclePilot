#!/bin/sh
# Connect only to an isolated test instance without other workers.
set -eu
url=${CYCLEPILOT_URL:?Set CYCLEPILOT_URL}
auth="Authorization: Bearer ${CYCLEPILOT_KEY:?Set CYCLEPILOT_KEY}"
receipt=${CYCLEPILOT_RECEIPT:-}
if [ -z "$receipt" ]; then receipt='{"outcome":"done","summary":"CyclePilot example completed"}'; fi
printf '%s' "$receipt" | jq -e '.outcome' >/dev/null
while :; do
  claim="shell-$$-$(date +%s)-${count:-0}"
  count=$((${count:-0} + 1))
  envelope=$(curl -fsS -H "$auth" "$url/v1/work?wait=5&capacity=1&claim=$claim")
  if [ "$(printf %s "$envelope" | jq '.job != null')" = true ]; then
    id=$(printf %s "$envelope" | jq -er '.job.run')
    token=$(printf %s "$envelope" | jq -er '.job.token')
    curl -fsS -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
      --data-binary "$receipt" "$url/v1/runs/$id/result"
    printf '\n'
  fi
  if [ "${CYCLEPILOT_ONCE:-0}" = 1 ]; then break; fi
done
