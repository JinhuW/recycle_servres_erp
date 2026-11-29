---
id: RS-625
title: WeChat report days run midnight to midnight
type: feature
status: done
priority: P2
created: 2026-11-29
reporter: jinhu
branch: feat/wechat-midnight-days
pr: 1279
version: 1.489.0
related: [RS-623, RS-624]
---

## Ask

> also when i re-run the wechat monitoring, it should include the current date. for example i just re-run it, it still only show the nov 28 instead of nov 29

Asked whether a day should run midnight → midnight so a run at any hour shows
today's date: "Midnight → midnight".

## Context

RS-624 named days by the day their 08:00 → 08:00 ET window starts. That still
left a run before 08:00 ET (the owner's 06:47 re-run) on the previous day.

## Acceptance criteria

- [x] A report day is one ET calendar day, midnight to midnight; `currentReportDate` is the ET date.
- [x] memtrade's scheduled run is at 00:05 ET with `reportHour: 0`; it pushes by end-of-window date as before.
- [x] Stored days keep their windows.
- [x] The page, MCP tools and docs describe the new day.

## Out of scope

Recomputing stored 08:00 days onto midnight windows.

## Notes

memtrade (office Mac, no git history): `config.json` `reportHour: 0`, both copies
of `com.wehatai.memtrade-report.plist` at 00:05, wording in `src/alert.ts`,
`src/cli.ts`, `src/erp.ts`, `src/pipeline/window.ts`, scripts and README;
originals in `~/memtrade-backup-2026-11-29/midnight/`. Its 90 tests pass.
