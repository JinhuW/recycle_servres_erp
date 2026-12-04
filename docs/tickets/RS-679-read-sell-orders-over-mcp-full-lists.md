---
id: RS-679
title: Read sell orders over MCP, full lists
type: story
status: in-progress
priority: P2
created: 2026-12-03
reporter: jinhu
branch: JinhuW/mcp-sell-order-read
pr:
version: 1.504.0
related: []
---

## Ask

> Create MCP endpoint for read sell order information.
>
> When i use chatgpt or claude connect it by Oauth. It should also show the full list instead of part of them.

## Context

`/api/mcp` already serves Claude and ChatGPT connectors over OAuth (DCR + PKCE,
consent ceilinged by role), and `sellorder:read` already exists, but the only
tool it opened was `search_sellable_inventory`, which reads inventory, not
orders. Nothing could read a sell order back. That search also returned 20 rows by
default (100 at most), so an assistant asked for "all" quietly showed a slice.

## Acceptance criteria

- [x] `list_sell_orders` (`sellorder:read`) returns every sell order matching
      its filters (status, customer, date range, archived), with `count`
      equal to the number of rows returned: no page, no cursor.
- [x] `get_sell_order` (`sellorder:read`) returns one order's header, totals,
      status notes and every line.
- [x] `search_sellable_inventory` returns every match when `limit` is omitted;
      `limit` still caps it when given.
- [x] Both new tools are listed only to tokens holding `sellorder:read`, so a
      non-manager's connector (consent drops the scope) never sees them.
- [x] Tests cover the full list past the old 20/50 caps, filters, the detail
      read and the scope gate.

## Out of scope

- New OAuth plumbing: the existing connector flow already grants
  `sellorder:read` to managers.
- Writing to existing sell orders (status moves, edits) over MCP.

## Notes

The full list is one response on purpose: the ask was to stop showing part of
the list, and a cursor is what assistants stop following.
