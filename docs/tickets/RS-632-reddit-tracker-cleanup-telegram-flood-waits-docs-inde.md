---
id: RS-632
title: Reddit tracker cleanup: Telegram flood waits, docs, indexes, old failed posts
type: chore
status: in-progress
priority: P3
created: 2026-11-29
reporter: jinhu
branch: chore/reddit-tracker-cleanup
pr:
version:
related: [RS-630, RS-631]
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

The review of 2026-11-29 (`docs/review-2026-11-29/`, plan
`plans/WP2-WP8-reddit-tracker.md`, section C) left nine P3 findings on the
Reddit tracker, most of them noise in the ops group or the Railway log:
RD-7, RD-9, RD-10, RD-11, RD-12, RT-6, RT-7, RT-11 and RT-13.

## Acceptance criteria

- [x] The reactions loop waits out a 429's `retry_after`, logs a 409 at info until it has lasted 10 minutes, and warns about a lasting outage once per 15 minutes instead of on every iteration (RD-7, RT-6).
- [x] The reads loop stops its pass when Telegram answers with a flood wait (RT-7).
- [x] The code comment and the README say the webhook route answers 503 without a secret (RD-9).
- [x] `pollIntervalSeconds` is refused above 86400 (RD-12).
- [x] Two partial indexes serve the stall query (RD-11).
- [x] `failed` posts from before November with no verdict are archived as `rejected` / `too_old` (RT-13).
- [x] `GET /api/stats` carries `lastEvaluateError`, and `scripts/health-probe.sh` checks the tracker over HTTP only (RT-11).

## Out of scope

Removing the volume or the TCP proxy in this PR: taking the wrong volume out
deletes the database. A prune job for `posts`: the database is 66 MB.

## Notes

Plan: `docs/review-2026-11-29/plans/WP2-WP8-reddit-tracker.md`, PR C.
`.railway/railway.ts` already carries a comment about the two volumes
(RS-626), so this PR leaves the file alone.

Owner steps this PR cannot take:

- RT-11: find the 4-hourly probe that reads the tracker's database (it is not
  in this repository) and replace it with `scripts/health-probe.sh`.
- RD-10: remove the public TCP proxy and the unattached volume from
  `.railway/railway.ts`, by the checklist in the plan's section 7.
