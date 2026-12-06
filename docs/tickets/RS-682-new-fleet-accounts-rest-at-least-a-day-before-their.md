---
id: RS-682
title: New fleet accounts rest at least a day before their first login
type: story
status: done
priority: P2
created: 2026-12-03
reporter: jinhu
branch: JinhuW/fleet-new-account-rest
pr: https://github.com/JinhuW/recycle_servres_erp/pull/1338
version: 1.506.0
related: []
---

## Ask

> Add an option for the facebook fleet to take an break.
> for all new add to fleet account. Pls take a break at least 1 day.

## Context

Add to fleet (RS-415, v1.364.0; `POST /api/fleet/slots` in
`apps/backend/src/fleet/workers.ts`) makes a slot any worker may claim at
once, so a freshly bought account logs in to Facebook within minutes of being
added. The owner wants every newly added account to sit idle first, for at
least a day, with the length set on the fleet's Settings tab.

The fleet already has one gate for "this slot can't be given out yet":
`slotWaits()` in `fleet/proxyExit.ts`. Both the claim (`fleet/claim.ts`) and
a host's desired worker count (`workerCount` in `fleet/hosts.ts`) go through
it, so a slot held there is neither claimed nor makes a host start a worker
(and log in) for it.

## Acceptance criteria

- [x] Monitors ▸ Facebook ▸ Settings ▸ Workers has "New account rest" in days, 1 to 30, default 1; 0 and 31 are refused.
- [x] An account added with Add to fleet is not claimed, and does not raise any host's worker count, until its rest ends.
- [x] Once the rest ends it is claimable as before.
- [x] Slots in the fleet before the release are unaffected; Unpark and Change proxy don't start a rest. Remove and add again starts a new one.
- [x] The Account pool's Runs on cell reads "resting until …" for a resting account, and the Add to fleet dialog says how long the rest is.

## Out of scope

- An "end rest early" button: the ask is at least a day.
- Resting after an unpark, a quarantine or a proxy change.
- Homelab workers.

## Notes

The rest end is stored on the slot (`fleet_slots.rest_until`, set at add
time), so changing the setting affects only accounts added afterwards.
