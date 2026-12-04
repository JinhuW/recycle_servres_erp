---
id: RS-681
title: Show when each fleet worker was created
type: story
status: done
priority: P2
created: 2026-12-03
reporter: jinhu
branch: JinhuW/fleet-worker-created
pr: https://github.com/JinhuW/recycle_servres_erp/pull/1336
version: 1.505.0
related: []
---

## Ask

> I am not certin sure the lease mean here.
>
> Could we also add a new field called created Date.  to show when this fleet be created.

(Asked on a screenshot of the Fleet tab's worker table.)

## Context

The Fleet tab's worker table (`pages/desktop/fleet/FleetAccountsTab.tsx`) shows
each worker's slot lease as "epoch N · renews in 30 min", which the owner could
not read, and nothing about how long a worker has existed. `fleet_workers`
(migration 0206) stores no creation time: a row is inserted on a worker's first
claim (`src/fleet/claim.ts`, an upsert on `worker_id`) and never deleted.

The lease: each pool account has one slot, and a worker runs it only while it
holds the slot's lease. The epoch counts the claims of that slot; the lease
expires about 30 minutes out and every heartbeat renews it.

## Acceptance criteria

- [x] `fleet_workers.created_at` exists; a new worker gets the time of its first claim, and a re-claim keeps it.
- [x] Existing workers are backfilled from their earliest recorded activity.
- [x] The worker table has a sortable **Created** column; coordinator-only rows show "—".
- [x] The **Lease** header has a tooltip explaining the epoch and the renewal.

## Out of scope

Renaming Lease. A created date for hosts (`fleet_hosts.created_at` already exists).

## Notes

The backfill takes the earliest of the worker's `fb_worker_accounts` stints and
`fleet_worker_state_events`, else its last heartbeat, so older dates are an
estimate. A worker id reused after a host shrinks and grows again keeps its
first date, since the row is never deleted.
