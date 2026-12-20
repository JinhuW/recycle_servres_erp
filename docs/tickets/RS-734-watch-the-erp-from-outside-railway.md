---
id: RS-734
title: Watch the ERP from outside Railway
type: task
status: in-review
priority: P1
created: 2026-12-19
reporter: jinhu
branch: fix/log-review-fixes
pr: 1417
version: 1.529.1
related: []
---

## Ask

> Pls review the system issue that merged in the past 2 weeks and assoicated with the railway logs. 
> Fan out agents to work on it in multiple subagents.

Offered the fixes the review found, this one among them:

> go ahead.

## Context

Found by the 2026-12-19 review of two weeks of merges against the Railway logs.

From 2026-12-13 13:08 to 2026-12-14 00:44 UTC every Railway project in the
workspace was stopped, the uptime monitor included, so nothing alerted. The
alert relay runs on Cloudflare. The cause of the stop is not known from the
logs; Railway's Usage and Billing pages would say.

## Acceptance criteria

- [x] The relay checks production's `/api/health` every five minutes
- [x] Two failed checks in a row send one alert to ERP · Uptime, a reminder follows every six hours, and one message says it is back
- [x] Nothing is sent or stored while the ERP is up

## Out of scope

Watching the trackers or dev this way. Replacing the Railway monitor, which covers Cloudflare faults.

## Notes

- State is in the KV namespace `railway-alerts-state`.
