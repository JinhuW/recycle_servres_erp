---
id: RS-733
title: Closing two eBay orders on one listing puts back only what came back
type: bug
status: in-review
priority: P2
created: 2026-12-19
reporter: jinhu
branch: fix/log-review-fixes
pr: 1417
version: 1.527.1
related: [RS-729]
---

## Ask

> Pls review the system issue that merged in the past 2 weeks and assoicated with the railway logs. 
> Fan out agents to work on it in multiple subagents.

Offered the fixes the review found, this one among them:

> go ahead.

## Context

Found by the 2026-12-19 review of two weeks of merges against the Railway logs.

RS-729 (v1.525.3) lowers a listing's qty by units that didn't come back, but
not when nothing is left to offer. List 4, sell 2 + 2, take the first order's
units off and close it, then close the second: the listing came back with 4.
No eBay sale had been confirmed in production, so no listing is wrong.

## Acceptance criteria

- [x] In that case the listing comes back with 2
- [x] A listing whose only sale returns nothing still stays Sold with its qty as the record

## Out of scope

Correcting the quantity on eBay itself, as in RS-729.
