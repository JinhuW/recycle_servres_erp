---
id: RS-626
title: "Railway logs: no errors on a good night, and a runbook for database credentials"
type: chore
status: done
priority: P3
created: 2026-11-29
reporter: jinhu
branch: chore/log-noise-ops-hygiene
pr: 1282
version: 1.489.1
related: []
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

The 2026-11-29 review of 14 days of Railway logs (findings RW-4, RW-5, RW-7,
RW-8, RW-10, RW-11, RW-12, RW-9 = RT-12, RD-10) found that `@level:error` on
the ERP's services is mostly noise: Railway files all stderr as an error, and
the two crons print NOTICEs there every night. It also found failed database
logins on all four Railway Postgres services on 2026-11-25, with nothing
written down about what to do.

## Acceptance criteria

- [x] `pg-r2-backup` no longer prints rclone's "Config file not found" NOTICE; dev `db-sync` no longer prints psql NOTICEs.
- [x] A picture the AI provider rejects, or an aborted upload, logs `scan failed` at warn; other scan failures stay at error.
- [x] The Shippo "tracking is STUBBED" line is info outside production and warn in production.
- [x] `apps/backend/AGENTS.md` says to drop a table one release after its code; `docs/agents/erp-ops.md` says how to read Railway logs.
- [x] `docs/railway-postgres-credentials-runbook.md` exists for the owner.
- [ ] The night after deploy, `@level:error` returns 0 lines for `pg-r2-backup` and dev `db-sync` (owner check).

## Out of scope

- RW-4, stopping the dev backend before the nightly restore. It needs a check
  that the `db-sync` project token may call `deploymentStop`, and that a dev
  backend down for a few minutes restarts no fleet worker. Dev still logs
  "column does not exist" for a few minutes after each nightly copy.
- Running any step of the runbook: rotating a password, removing a public
  proxy, removing the Reddit tracker's second volume. Owner-run.

## Notes

Plan: `docs/review-2026-11-29/plans/WP11-ai-config-ops.md`, section C. The plan
said 1.481.0 dropped `perf_rollups` and reached prod at 20:20 UTC on 11-25; it
was 1.482.0, and the release that reached prod then was 1.482.1.
