---
id: RS-759
title: MCP get_sell_order_history pages a long trail instead of refusing it
type: bug
status: in-review
priority: P2
created: 2026-12-25
reporter: nightly Railway inspection routine
branch: fix/mcp-sell-order-history-cap
pr: 1445
version: 1.543.2
related: []
---

## Ask

Filed by the nightly Railway inspection routine (2026-12-25) from this
production `backend` log line, the only `error`-level line in the 24 hours to
06:09 UTC:

> `tool call failed` `{"module":"mcp","tool":"get_sell_order_history","error":"the answer is 301519 characters, past the 300000 a tool returns; narrow it with the tool's filters","stack":"Error: the answer is 301519 characters, past the 300000 a tool returns; narrow it with the tool's filters\n    at withinCap (/app/apps/backend/src/mcp/tools/bridgeKit.ts:50:11)\n    at Object.get (/app/apps/backend/src/mcp/tools/bridgeKit.ts:61:43)"}` (2026-12-24T06:49:16Z, v1.532.1)

## Context

`get_sell_order_history` (`src/mcp/tools/bridgedSales.ts`) took only `id` and
returned `GET /api/sell-orders/:id/events` whole, under `withinCap`. Once one
order's audit trail passes 300,000 characters the tool fails on every call,
and its advice, "narrow it with the tool's filters", can't be followed because
it had none. A connector could not read that order's history at all.

## Acceptance criteria

- [x] A trail past the size cap comes back in parts (`total`, `count`,
      `complete`, `nextOffset`) through `sliceBySize`, as the other whole-list
      tools do; `offset` resumes it.
- [x] `kind` keeps only events of one kind.
- [x] A short trail answers as before: `events`, now with `total`, `count` and
      `complete: true`.
- [x] `tests/mcp-ops.test.ts` pages a 200-event, ~400k-character trail to
      the end and filters it by kind; on the old tool it fails with the
      production error.

## Out of scope

The route itself (`GET /api/sell-orders/:id/events`) is unchanged: the SPA's
timeline still reads it whole.
