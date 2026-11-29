---
id: RS-623
title: WeChat market over MCP, and Run now for the day in progress
type: story
status: done
priority: P2
created: 2026-11-29
reporter: jinhu
branch: feat/wechat-mcp-run-now
pr: 1274
version: 1.487.0
related: []
---

## Ask

> create an MCP APi for the wechat monitoring. I would like to integrate with chatgpt or claude to help me better understand the market.
> also when i re-run the wechat monitoring, it should include the current date. for example i just re-run it, it still only show the nov 28 instead of nov 29

## Context

The ERP's MCP server (`/api/mcp`, `mcp/server.ts`) already serves market
values and sell orders to Claude.ai and ChatGPT connectors. The WeChat report
memtrade pushes had no MCP surface; only the manager-only REST routes behind
Monitors ▸ WeChat could read it.

Each report covers 08:00 → 08:00 ET and is named by the day its window ends.
Re-run only redoes a stored day. At 06:47 ET on Nov 29 the newest stored day was
Nov 28, and "Nov 29" (Nov 28 08:00 → Nov 29 08:00) did not exist yet, so
re-running Nov 28 could never show it. What was missing was a way to ask for the
day still in progress.

## Acceptance criteria

- [x] New OAuth scope `wechat:read`, which only a manager can grant. A
      non-manager's consent drops it. Connectors that registered with every
      scope get it added to their client by migration 0259, so reconnecting is
      enough.
- [x] MCP tools behind `wechat:read`:
      - `wechat_list_report_days`
      - `wechat_get_market_day` (notes, totals, sentiment, traders, filtered
        board lines with bid/ask, moves and spread)
      - `wechat_market_movers`
      - `wechat_get_line_history`
      - `wechat_get_line_posts`
      - `wechat_get_activity`
- [x] Moves and spreads compare within one price bucket only.
- [x] Monitors ▸ WeChat has **Run now**. It queues the report day in progress,
      even before memtrade has stored it. memtrade's claim then carries
      `untilNow: true` and `until`, the claim time.
- [x] A day pushed with `partial: true`, or with a window end later than its
      push, reads as partial. The page shows "So far · through <time> ET" on it.
      The next full push replaces it.
- [x] A date that is neither stored nor in progress still answers 404 to a re-run.
- [x] A plain re-run's claim answers exactly as before (`{ id, date }`), so the
      deployed memtrade is unaffected.

## Out of scope

- Write tools for WeChat data.
- Renaming report days by calendar date.
- The memtrade side. SSH to the office Mac was refused from this session, so
  the change is specified in `docs/handoffs/memtrade-run-until-now.md`.

## Notes

- The read SQL moved to `lib/wechatMarketRead.ts`, which the routes and the MCP
  tools both use.
- Until memtrade adopts `untilNow`, a Run now makes it run `run --date D` for a
  window that has not ended. The day then reads as partial through the
  window-end-after-push rule.
