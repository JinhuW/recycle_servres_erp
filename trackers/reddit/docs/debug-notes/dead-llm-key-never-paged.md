# A dead OpenRouter key stopped every evaluation and nothing paged

**Date:** 2026-11-24 · **Symptom:** the ops group's Reddit · Errors topic
showed one digest a minute:

```
ℹ️ Reddit: 1 warn/error line
1× evaluate · evaluation failed: OpenRouter HTTP 401: {"error":{"message":"User not found.","code":401}} — railway-worker
```

Reddit · Workers showed nothing. No lead had been judged for about 20 hours.

## What happened

The OpenRouter key in `llm_keys` (`…8fc5`) was replaced at 06:16 UTC with
one OpenRouter didn't recognise. Its `401 User not found` means the key maps
to no account: it was deleted, revoked or mistyped. It does not mean a
transient error. The last verdict was at 06:10. After that every attempt
failed, and 301 posts used up their attempts and ended `failed`.

The "evaluate failing" alert needs 3 bad iterations in a row. Posts arrive
one at a time from the webhook, so most evaluate iterations find nothing to
claim. Those count as clean, and the streak dropped back to 0 between posts:
`workers.loop_failures->'evaluate'` showed `consecutiveFailures: 0` while
everything was failing.

## Checking a key

```bash
# 200 = live; 401 "User not found" = the key is dead
curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $KEY" https://openrouter.ai/api/v1/key
```

To compare, `GET /api/llm-keys` on the tracker shows `last4` of the stored
key, and `llm_keys.updated_at` shows when it last changed.

## Fix

- Paste a working key on the ERP's Settings ▸ AI models. It pushes the key to
  the tracker, which picks it up within a minute without a restart. Pushing
  it to the tracker directly leaves the ERP's sealed copy stale, and the next
  sync sends the dead key back.
- Posts that gave up stay `failed`. Requeue the ones still worth judging with
  `POST /api/posts/:id/requeue`.
- The watch now has an outcome-based alert, "Reddit evaluation stalled"
  (`eval_stall_alert_min`, set on the ERP's Reddit page), which fires when
  posts have waited unjudged past the threshold whatever the loop's streak
  says.

## How the dead key got there

`importEnvKeys` ran in every role, before the role branch in `src/index.ts`,
and kept the first key it saw (`llm_keys_env_imported` is one row per
provider, first boot wins). The api booted about 10 seconds before the worker.
Its `OPENROUTER_API_KEY` had never been used for a call, because the api
judges nothing, and it was dead. It won the import row and became the fleet's
key; the worker's working variable was then ignored.

Fixed in three places:

- Only the api imports, after it is serving, and it asks the provider first
  (`probeKey`, `src/llm/keys.ts`). A refused key is logged as an error and
  not imported; an unanswered check leaves no import row, so the next boot
  tries again.
- A refused key or an empty balance no longer burns posts. The adapters mark
  those errors `fatal`, and the evaluate loop puts the batch back with no
  attempt counted and claims nothing from that provider for 5 minutes. Posts
  wait as `new` and are judged once a working key is stored; nothing needs a
  requeue.
- The watch asks OpenRouter about the stored key once an hour and pages
  "OpenRouter refuses the stored key" on a 401, before the next post arrives.

## It came back on 2026-12-07: the dev ERP pushed its own key

Same `…8fc5`, same 401, and nothing judged until 2026-12-15. This time both
alerts fired, but the ERP's Settings ▸ AI models said the key was synced, with
no Retry button: `tracker_synced` records that a push landed, not that the key
is still there. The ERP held a different key than the tracker did.

The writer was the **dev** ERP. Its `TRACKER_API_URL` and token are the
production tracker's, and `…8fc5` was its `OPENROUTER_API_KEY`. The nightly
prod→dev sync (04:00 UTC) clears `ai_env_imported` and redeploys dev, whose
boot then imported that variable and pushed it here. The giveaway was
`llm_keys.updated_at`: 04:03 UTC, right after the sync.

v1.517.1 stopped the import's push and v1.518.2 every other push from a copy
of production. The ERP page now compares the last four characters with
`GET /api/llm-keys`. If the two differ again, look for another ERP that names
this tracker before pasting a key, or the key will be overwritten again.
