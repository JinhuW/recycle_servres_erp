---
id: RS-661
title: eBay follow-ups: account switch, reopen, disconnect
type: bug
status: done
priority: P3
created: 2026-11-29
reporter: jinhu
branch: fix/ebay-followups
pr: 1298
version: 1.491.4
related: [RS-640]
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

Review 2026-11-29, findings EB-7, EB-8, EB-9
(plan docs/review-2026-11-29/plans/WP3-ebay.md, PR-C).

## Acceptance criteria

- [x] A reconnect keeps the sync cursor only when both the old and the new eBay user id are known and equal.
- [x] Ending a published listing whose offer the connected account doesn't have is refused, not reported as "already ended".
- [x] Reopening a Closed sell order that came from an eBay sale answers 409 with what to do, for every role.
- [x] With eBay disconnected (or the offer missing), a manager can end a published listing in the ERP only, with a note; the history says it was not withdrawn on eBay.
- [x] Disconnect names how many published listings it leaves behind.

## Out of scope

Repricing a published listing while disconnected (stays refused: the ERP price would drift from eBay's).
