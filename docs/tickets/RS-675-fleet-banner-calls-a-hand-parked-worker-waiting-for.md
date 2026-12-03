---
id: RS-675
title: Fleet banner calls a hand-parked worker 'waiting for a person'
type: bug
status: in-progress
priority: P3
created: 2026-12-03
reporter: jinhu
branch: fix/fleet-hand-stopped-not-held
pr: 1322
version: 1.502.1
related: []
---

## Ask

> [Fleet host row for worker-60-14: "worker-60-14-2 is waiting for a person on the host."]
> it is a false positive

## Context

worker-60-14-2's container was parked on purpose on 2026-10-27, during the
RS-426 migration: account #64 had expired, and an `operator_stopped` hold was
written into the agent's `/state/memory.json` by hand. The container never
changed, so the hold outlived the reason for it by five weeks, and the
Fleet host row kept raising its yellow "waiting for a person" banner.
`fleetAttention` counted every hold the agent reports, including
`operator_stopped`, which only ever means a person already stopped the
container on purpose.

## Acceptance criteria

- [x] The banner shows for `operator_needed` (exit 78) and `crash_limit` holds.
- [x] A container held as `operator_stopped` raises no banner; it stays a
      stopped slot on its host's strip.
- [x] On worker-60-14, the stale `rs-fleet-worker-60-14-2` container is
      removed. The agent drops the hold and recreates the worker on 0.18.1.

## Out of scope

The agent still reports the `operator_stopped` hold, and the hold itself is
unchanged.

## Notes

On 2026-12-03, `docker rm rs-fleet-worker-60-14-2` ran on `worker@10.10.60.14`
(owner gate G11 in `WS-A-login-safety.md`, approved). The agent cleared
`held` and ran a fresh 0.18.1 container. It exited 75 with no free account,
like workers 1, 3 and 7, so no login happened.
