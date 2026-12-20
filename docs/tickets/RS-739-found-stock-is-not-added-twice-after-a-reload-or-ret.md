---
id: RS-739
title: Found stock is not added twice after a reload or retry
type: bug
status: in-review
priority: P1
created: 2026-12-19
reporter: jinhu
branch: fix/log-review-fixes
pr: 1417
version: 1.529.1
related: [RS-715]
---

## Ask

> Pls review the system issue that merged in the past 2 weeks and assoicated with the railway logs. 
> Fan out agents to work on it in multiple subagents.

Offered the fixes the review found, this one among them:

> go ahead.

## Context

Found by the 2026-12-19 review of two weeks of merges against the Railway logs.

`POST /api/inventory/:id/found` (RS-715, v1.517.0) adds stock at once, but the
sell order's line for it lives in the unsaved editor. On SO-4110 (2026-12-11
19:38-19:39 UTC) the log shows a find, a page reload, and the same find again
before the only save. The log carries no quantities, so the extra units there
are likely, not proven.

## Acceptance criteria

- [x] After a find, a reload before Save, and the same qty typed again, no second find is asked for or made
- [x] A find sent by a page that doesn't know of units already added is refused (409 `found_changed`) and the page uses those units
- [x] Wanting more than was already found asks only for the rest
- [x] Pages from before this version keep working

## Out of scope

The lot editor's own *Add found units*, which shows the lot's history beside
it. Correcting SO-4110's count, which needs a shelf count.

## Notes

- The page sends back the server's own figure rather than one it works out, so
  the two can't disagree for good and refuse every find.
