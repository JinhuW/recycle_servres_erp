# A roll moved two accounts; their old workers read Parked

**Date:** 2026-12-03 · **Fixed in:** v1.501.1 (RS-672, the label only)

## Symptom

The Workers table showed homelab-6 (No. 160) and worker-60-14-7 (No. 15) as
**Parked**, "beat 8 h 19 min ago", no lease and nothing in Now or Today. Their
containers kept exiting `rs_worker: no free slot; exiting 75`, and the host
agent kept starting them again every few minutes.

## What actually happened

Both accounts were healthy on other workers. #160 was on worker-60-14-6 and #15
on homelab-5, both on 0.18.1.

At 05:19 UTC a Claude session pushed the 0.18.1 roll forward by hand. The ERP's
roll only replaces a worker with no task leased, and busy searchers never have
none. For #11, #129, #1, #160 and #15 in turn, the script ran the
`POST /api/fleet/slots/:no/park` SQL followed at once by the unpark SQL,
**straight against the prod database**. The old container was fenced (the
monitor exits 75 on a stale epoch) and the account was left free. The first
worker to claim it won, and on two of them that was the worker the other host
was replacing at the same moment, not the fenced one's successor:

| UTC | |
| --- | --- |
| 05:23:42 | #160 parked and unparked; homelab-6 fenced |
| 05:24:25 | worker-60-14-6 claims #160 |
| 05:24:42 | #15 parked and unparked; worker-60-14-7 fenced |
| 05:26:16 | homelab-5 claims #15 |

There are more containers than fleet accounts, so the two losers' new
containers get `409 no_slot` on every boot. That costs no Facebook login,
because nothing is claimed.

## Why it looked like a park

`erpRow` (`apps/frontend/src/pages/desktop/fleet/fleetRows.ts`) finds a
worker's slot by `worker_id`, or else by the account its `fleet_workers` row
still names. Before v1.501.1, it read a worker as Free only when that account
had **no slot**. A silent worker whose account another worker held fell
through to Parked.

## How it was traced, so it goes faster next time

- `fleet_slots` against `fleet_workers` showed at once that the account's
  slot named a different `worker_id`.
- `fb_worker_accounts` (stints) and `fb_pool_events` (`assigned`) gave the
  hand-off times.
- `fleet_task_events` with `kind = 'released'`, `detail->>'reason' = 'parked'`
  and `worker_id IS NULL` comes only from the park route's `releaseTasks`
  call. There was **no** matching HTTP request in the backend's logs, which
  meant a direct database write. The script was found in the session
  transcripts under `~/.claude/projects/…/*.jsonl`.
- The epoch went up by two per account: once for the park and once for the
  claim. The pool trigger `fleet_fence_pool_owner` also bumps the epoch when a
  claim updates `holder_name`, but the claim then writes the `locked.epoch + 1`
  it read before, so one claim adds one, not two. A second bump means a second
  actor.
