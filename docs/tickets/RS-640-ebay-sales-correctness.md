---
id: RS-640
title: eBay sales correctness
type: bug
status: in-review
priority: P1
created: 2026-11-29
reporter: jinhu
branch: fix/ebay-sales-correctness
pr: 1283
version: 1.490.0
related: [RS-609, RS-611, RS-613]
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

Review 2026-11-29, findings EB-1, EB-2, EB-3, EB-4, EB-5, EB-10, EB-11
(docs/review-2026-11-29/findings/2-ebay.md; plan docs/review-2026-11-29/plans/WP3-ebay.md §A).
A sale the sync detects on an Ended or Sold listing can only be dismissed, so
the sale is lost and its unit is sold again. Four more paths lose or double a
sale or strand a listing, and two give 500s.

## Acceptance criteria

- [ ] A Detected sale on an Ended or Sold listing confirms into a sell order when the lot has the units free; otherwise 409 names who holds them.
- [ ] Mark sold refuses without an eBay order #, and refuses an order # already recorded or waiting on that listing.
- [ ] Confirming a Detected sale that looks like one already recorded by hand asks first; "Same sale" merges the two.
- [ ] A Dismissed sale can be restored to Sales to confirm.
- [ ] With an unreadable stored sign-in, publish/end/reprice/Sync now answer 409 "reconnect", and the card shows Reconnect needed.
- [ ] A publish eBay accepted but the ERP did not save can't be cancelled or split without asking eBay first; an order for it marks it Live.
- [ ] A sold-out published listing whose sale is undone is ended by the next sync when eBay no longer sells it.
- [ ] Dismissing a missing sale is 404; two concurrent links of one item # are 200 + 409.
- [ ] One unrecordable order line is skipped and reported; the other sales of the run are recorded.

## Out of scope

Pushing quantity to eBay. Moving the app keys to the UI (PR B).

## Notes

The eBay sandbox questions of the plan (Q4.1-Q4.4, Q5.1-Q5.3) were not run: no
live eBay call was made while building this. The code is the plan's default,
which is right under either answer to each.
