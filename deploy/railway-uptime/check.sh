#!/bin/sh
# Probe the prod app THROUGH the public Cloudflare hostname, not the Railway
# origin — Railway's own dashboards stayed green during the 2026-07-12 outage
# because only the Cloudflare→Worker→domain layer was broken (HTTP 523).
#
# On failure it posts to the ops alert relay (deploy/railway-alerts, POST
# /alert), which puts it in the "ERP · Uptime" Telegram topic with the layer
# that broke (edge vs origin). The run exits 1 only when that alert didn't get
# out: a non-zero exit marks the deployment CRASHED, and on 2026-10-28 one
# crashed run left Railway re-running the service from a snapshot it could no
# longer fetch, a "Deploy failed" every four hours and no probes for four days.
#
# The app can be up while the chat hub's Telegram session is gone. The health
# answer says for how long (providers.fbChatTelegramDeadForSec), and this posts
# that to the same topic: in the first five minutes, and once in each day after.
#
# Env (all optional):
#   PUBLIC_URL   default https://inventory.recycleservers.com/api/health
#   ORIGIN_URL   default https://backend-production-7b10.up.railway.app/api/health
#   ALERT_URL    the relay's /alert URL; unset = the outage is only logged,
#                since a failed run would crash the service again
#   ALERT_TOKEN  the relay's ALERT_TOKEN bearer
set -eu

# The cron slot this run belongs to. Runs start a little after their slot, by
# a varying amount, so the probe's own time can't place an alert window.
started="$(date +%s)"
slot=$((started - started % 300))

PUBLIC_URL="${PUBLIC_URL:-https://inventory.recycleservers.com/api/health}"
ORIGIN_URL="${ORIGIN_URL:-https://backend-production-7b10.up.railway.app/api/health}"

body_file="$(mktemp /tmp/health.XXXXXX)"
trap 'rm -f "$body_file"' EXIT

status_of() { # url [file for the body]
  # curl prints 000 itself when it can't connect, then exits non-zero.
  curl -sS -o "${2:-/dev/null}" -m 15 -w '%{http_code}' "$1" 2>/dev/null || true
}

# Strings are escaped for JSON (a URL with a quote used to make an invalid body).
esc() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }

# Posts to the ops relay. Answers 0 when it got out, or when there is nowhere
# to post: a failed run would crash the service (see the header).
alert() { # title line1 line2
  echo "[uptime] ALERT: $1: $2 $3"
  if [ -z "${ALERT_URL:-}" ]; then
    echo "[uptime] ALERT_URL unset; not alerting"
    return 0
  fi
  # The relay answers 204 once Telegram has the message, and 502 when Telegram
  # refused it.
  body="{\"topic\":\"erp_uptime\",\"status\":\"firing\",\"title\":\"$(esc "$1")\",\"lines\":[\"$(esc "$2")\",\"$(esc "$3")\"],\"link\":\"$(esc "$PUBLIC_URL")\"}"
  post() {
    curl -fsS -m 15 -o /dev/null -X POST "$ALERT_URL" \
      -H "Authorization: Bearer ${ALERT_TOKEN:-}" \
      -H 'Content-Type: application/json' \
      -d "$body"
  }
  # The relay sits on the same Cloudflare edge that may be the thing failing.
  if post || { sleep 20; post; }; then
    echo "[uptime] alert delivered"
    return 0
  fi
  echo "[uptime] alert post failed"
  return 1
}

# Three attempts, 20s apart, so a transient blip doesn't page.
attempt=1
while :; do
  public_status="$(status_of "$PUBLIC_URL" "$body_file")"
  if [ "$public_status" = "200" ]; then
    echo "[uptime] ok: $PUBLIC_URL -> 200"
    # This job keeps no state, so the death time the backend reports is what
    # spaces the alerts: the run whose cron slot is the first one at or after
    # the death, and each day after. Measured from the slot, not the probe
    # time, one run of every day's window always fires however late it
    # started. The death time is fixed; an age read against this clock moves
    # a second either way, enough to skip a day's window or fire twice.
    dead_for="$(sed -n 's/.*"fbChatTelegramDeadForSec":\([0-9][0-9]*\).*/\1/p' "$body_file")"
    dead_since="$(sed -n 's/.*"fbChatTelegramDeadSince":\([0-9][0-9]*\).*/\1/p' "$body_file")"
    since_slot=0
    if [ -n "$dead_since" ]; then
      since_slot=$((slot - dead_since))
    elif [ -n "$dead_for" ]; then
      since_slot=$((slot - ($(date +%s) - dead_for)))
    fi
    if [ -n "$dead_for" ] && [ "$since_slot" -ge 0 ] && [ $((since_slot % 86400)) -lt 300 ]; then
      alert "Facebook chat: Telegram is signed out" \
        "Dead for $((dead_for / 3600)) h: no buyer messages or website lead alerts reach Telegram." \
        "Set a new session (Leads > Facebook > Settings shows the reason)." || exit 1
    fi
    exit 0
  fi
  echo "[uptime] attempt $attempt: $PUBLIC_URL -> $public_status"
  [ "$attempt" -ge 3 ] && break
  attempt=$((attempt + 1))
  sleep 20
done

origin_status="$(status_of "$ORIGIN_URL")"
if [ "$origin_status" = "200" ]; then
  layer="Cloudflare edge/Worker/custom-domain (Railway origin is healthy — likely the Worker domain binding; redeploy with deploy/cloudflare/deploy.sh prod)"
else
  layer="Railway backend (origin -> $origin_status)"
fi
alert "recycle-erp prod DOWN" "$PUBLIC_URL -> HTTP $public_status" "Failing layer: $layer" || exit 1
exit 0
