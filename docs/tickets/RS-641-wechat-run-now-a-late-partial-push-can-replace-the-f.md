---
id: RS-641
title: WeChat Run now: a late partial push can replace the full day, and the page decides the day itself
type: bug
status: done
priority: P2
created: 2026-11-29
reporter: jinhu
branch: fix/wechat-run-now-partial-day
pr: 1285
version: 1.489.13
related: [RS-623, RS-625]
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

Review of 2026-11-29, findings WX-1, WX-6, WX-7 and WX-8, re-checked after
RS-625 moved report days to midnight ET. The plan is
`docs/review-2026-11-29/plans/WP6-WP7-WP9-intake-wechat-extension.md`,
section B.

## Acceptance criteria

- [x] A partial push over a stored complete day answers `409 day_complete` and changes nothing.
- [x] A Run now claimed after its day ended is handed to memtrade as a plain re-run.
- [x] Run now posts no date; the server picks the day and the page goes to it.
- [x] A 4000-character warning can be acknowledged.
- [x] A partial day shows no day-over-day count deltas on the page; the MCP day header says the day is partial and what not to compare.

## Out of scope

Recomputing stored 08:00 days; scaling counts to a part-day. memtrade's own
handling of the new 409 (its half is written down in
`docs/handoffs/memtrade-run-until-now.md`).

## Notes

memtrade's source is not on the Mac this was written on, so the ERP side is
built to be right whatever the deployed memtrade does with the 409: the Run
now is closed as done in the same transaction that refuses the push.
