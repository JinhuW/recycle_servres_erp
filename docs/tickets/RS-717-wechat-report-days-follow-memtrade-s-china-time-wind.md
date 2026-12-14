---
id: RS-717
title: WeChat: report days follow memtrade's China-time window, so Run now reads the day in progress
type: bug
status: done
priority: P1
created: 2026-12-13
reporter: Jinhu Wang
branch: JinhuW/wechat-china-day
pr: 1384
version: 1.518.0
related: [RS-714, RS-625, RS-623]
---

## Ask

> The wechat history fecth failed again. pls try again

## Context

memtrade on the Mac mini was switched to China-time report days
(`config.json` `"timezone": "Asia/Shanghai"`, backfilled 2026-12-07), so a
day now runs 16:00 → 16:00 UTC. The ERP still named the day in progress in
`America/New_York` (`WECHAT_REPORT_TZ`). From 11:00 ET onward, China's day
has moved on but ET's hasn't, so Run now on Monitors ▸ WeChat and
`wechat_refresh_day` asked memtrade for the day that had just ended. memtrade
re-read that finished day, and no chat after 16:00 UTC reached the ERP until
the next midnight run. On 2026-12-13 that looked like a failed fetch: a Run
now at 19:47 ET came back with the same 6,161 messages as the noon run.

That evening the poller also failed every minute from 08:08 to 19:44 ET with
`erp: token refused (404 )`. The ERP has no 404 on `/oauth/token`, the body
was not the ERP's JSON, and it cleared by itself; a request replayed from
the Mac mini afterwards got its token. It looks like an edge outage, not
this bug.

## Acceptance criteria

- [x] `currentReportDate()` names the day in progress in `Asia/Shanghai`:
      at 2026-12-14T00:48Z it is 2026-12-14, not 2026-12-13.
- [x] Run now and `wechat_refresh_day` with no date ask memtrade for that day,
      read up to now.
- [x] Monitors ▸ WeChat shows a day's window, and the Activity tab's hour
      chart, in China time; re-run progress times stay in New York time.
- [x] The MCP tools' description of a report day says China time and that
      each day's own window is authoritative.

## Out of scope

- memtrade. Its window was already right.
- Relabelling older days. They keep the windows they were pushed with.

## Notes

The same evening's data was fetched by hand on the Mac mini
(`scripts/daily-report.sh --date 2026-12-15 --until <now>`), pushed as the
partial day 2026-12-14. The noon run's market notes also failed that day:
the Claude CLI refused the summary prompt (a safeguards flag). That is a
memtrade issue, outside this repo.
