---
id: RS-674
title: Fleet status drops Free; Account pool opens on Healthy
type: story
status: done
priority: P2
created: 2026-12-03
reporter: jinhu
branch: session/20261203-093849
pr: https://github.com/JinhuW/recycle_servres_erp/pull/1321
version: 1.502.0
related: []
---

## Ask

> ok. let we remove the free. only show health and parked
> also account pool should show health by default

Answers to the two follow-up questions:

> Hide them entirely (Recommended)
>
> Fleet accounts, healthy workers

## Context

The Fleet status header on Monitors ▸ Fleet showed three kinds of worker:
Healthy, Free and Parked. A Free worker is one whose account left the fleet,
so it waits for another. The owner read the striped Free boxes as workers that
failed to start ("I provisioned 30, it shows 15"). In fact a host runs only as
many workers as there are fleet accounts (`workerCount` in
`apps/backend/src/fleet/hosts.ts`), so capacity above that is never filled.

The Account pool tab opened on every account in the pool. Its filters were the
five pool statuses; none of them says whether an account's worker is working.

## Acceptance criteria

- [x] The Fleet status header has three chips: All workers, Healthy, Parked.
- [x] A worker whose account left the fleet is no row in the workers table,
      no box on its host and is not counted in "All workers" or in
      "N of M workers healthy".
- [x] The Account pool tab has a Healthy chip before the five status chips,
      with the count of fleet accounts whose worker is healthy. That count
      equals the Fleet status header's Healthy count.
- [x] For a manager the Account pool tab opens with Healthy pressed. Clicking
      it again, or Clear, shows all accounts.
- [x] When the fleet cannot be read, the Account pool tab shows all accounts
      and no Healthy chip, not an empty table.

## Out of scope

- The worker count rule: hosts still start only as many workers as there are
  accounts.
- Saying on the Hosts rows why a host runs fewer workers than its capacity.
- The purchaser's view of the pool (the tag rail), which has no table.

## Notes

- The pool's Healthy set comes from the same `fleetRows` the Fleet tab draws,
  so the two counts cannot drift.
