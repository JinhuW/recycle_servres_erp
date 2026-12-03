---
id: RS-672
title: Fleet table: a worker whose account another worker took reads Free, not Parked
type: bug
status: done
priority: P2
created: 2026-12-03
reporter: jinhu
branch: session/20261203-085138
pr: 1317
version: 1.501.1
related: []
---

## Ask

> debug why these parked.

(with a screenshot of the Workers table: homelab-6 on No. 160 and
worker-60-14-7 on No. 15, both "Parked", "beat 8 h 19 min ago")

> fix the dashboard label
> go ahead with the fix

## Context

On 2026-12-03 the 0.18.1 roll moved accounts #160 and #15 to other workers
(worker-60-14-6 and homelab-5). The old workers, homelab-6 and
worker-60-14-7, kept their `fleet_workers` rows naming the old accounts. Their
new containers claim nothing (`409 no_slot`, exit 75) because the fleet has
more containers than accounts.

`erpRow` (`apps/frontend/src/pages/desktop/fleet/fleetRows.ts`) finds a
worker's slot by `worker_id`, or failing that by the account its row names.
It reads a worker as Free only when that account has no slot at all. When
the account's slot is held by another worker, a silent worker fell through
to Parked, with the old account shown as if it were stuck. Nothing about
the account was wrong: it was healthy on the other worker.

## Acceptance criteria

- [x] An ERP worker whose account's slot is held by a different worker
      reads Free, running or silent, and the account cell shows "was No. N".
- [x] Its State chip's hint says the account moved to that worker, not that
      it left the fleet.
- [x] A silent worker whose own slot lapsed with no holder still reads
      Parked, as does a worker of a deleted host.
- [x] Release parked never offers such a row (it holds no slot of its own).

## Out of scope

- Lowering host capacities so the spare containers stop restarting. That is
  an operational choice, not a dashboard fix.
- Changing how a claim picks an account during a roll.

## Notes

The fence came from a park+unpark run straight against the prod database to
push the roll forward; see
`docs/debug-notes/2026-12-03-roll-moved-accounts-old-workers-read-parked.md`.
