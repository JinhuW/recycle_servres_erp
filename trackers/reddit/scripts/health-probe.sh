#!/usr/bin/env bash
# Health probe for the Reddit tracker, for a scheduler outside it. It asks the
# api, never the database: the schema changes, and the api's answer does not.
# Needs TRACKER_URL and TRACKER_API_TOKEN, and curl and jq. Exits 1 with a
# reason on a problem.
set -euo pipefail
: "${TRACKER_URL:?}" "${TRACKER_API_TOKEN:?}"

curl -fsS --max-time 15 "$TRACKER_URL/health" >/dev/null || { echo "health failed"; exit 1; }
# No signature: 401 means the route is up and holds a secret; 503 means no secret.
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 -X POST "$TRACKER_URL/webhooks/redditapis" || true)
[ "$code" = 401 ] || { echo "webhook route answered $code, expected 401"; exit 1; }
curl -fsS --max-time 15 -H "Authorization: Bearer $TRACKER_API_TOKEN" "$TRACKER_URL/api/stats" \
  | jq -e '(.failed | length) == 0 and .lastEvaluateError == null' >/dev/null \
  || { echo "failed posts or a recent evaluate error: see /api/stats"; exit 1; }
