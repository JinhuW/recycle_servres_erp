---
id: RS-714
title: WeChat over MCP: trigger a refresh of the chat history
type: story
status: done
priority: P2
created: 2026-12-08
reporter: Jinhu Wang
branch: JinhuW/wechat-mcp-refresh
pr: 1378
version: 1.516.0
related: [RS-587, RS-588]
---

## Ask

> Enable a MCP to trigger a db refresh to get the latest wechat historical instead of waiting for a crob to sync the chat history.

## Context

memtrade, on the office Mac, reads the WeChat trading groups and pushes one
report day to the ERP just past midnight ET. Between runs the MCP tools only
see yesterday's day, or whatever the last Run now on Monitors ▸ WeChat left.
The ERP can't reach the Mac: the page's Run now / Re-run queue a row in
`wechat_market_reruns`, and memtrade's poller claims it within about a minute
(`/push/reruns/claim`) and pushes the day back. An agent had no way to ask for
that, so it had to wait for the schedule or for a manager to press the button.

## Acceptance criteria

- [x] `wechat_refresh_day` queues the same request as Run now: with no date,
      the day in progress, read up to when memtrade claims it (partial); with a
      stored past date, a full re-run of that day. A second ask while one is
      open joins it.
- [x] A past date with no stored report is `not_found`; a day not yet begun is
      refused.
- [x] `wechat_get_refresh_status` reports queued / running / done / failed,
      memtrade's last poll, and the stored day's `readThrough` and `pushedAt`,
      and says when memtrade has not polled for over 5 minutes.
- [x] Both tools need `wechat:read`, so only managers' connectors get them.

## Out of scope

- Reaching memtrade directly or waiting inside the tool call: memtrade takes
  minutes, longer than an MCP call should hang; the status tool is the wait.
- A separate write scope. The refresh is the page's button: it changes no
  report data, only asks for it sooner, and the page offers it to the same
  managers `wechat:read` is limited to.

## Notes

The queue helpers moved from `routes/wechatMarket.ts` to
`lib/wechatMarketRerun.ts` so the route and the MCP tools share one
implementation. A service-client token has no user, so its request is stored
with `requested_by` null and the page shows no requester.
