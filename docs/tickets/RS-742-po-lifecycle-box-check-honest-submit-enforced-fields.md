---
id: RS-742
title: PO lifecycle: box check, honest Submit, enforced fields, clear earnings
type: bug
status: in-progress
priority: P1
created: 2026-12-21
reporter: jinhu
branch: JinhuW/ui-review-tickets
pr:
version:
related: []
---

## Ask

> work as an expertise as a PM and UI UX design.
>
> Review all UI deisgn of my ERP syste by using the playwright and provide some UI improvement ideas.
>
> Pls fan out as much as possible agents to accelerate the overall review progress.

> Pls make sure you will review both for manager and purchaser view.

> go ahead and fix all of them.

## Context

The review found that a manager can move a Reviewing PO to Ready to Pay with 0 items box-checked from the PO page (desktop `advanceTo` in `DesktopEditOrder.tsx`) and from the phone sheet, while Review mode blocks it; commission becomes owed at that step. Submit reports "Order submitted — added to inventory" for a PO still in Draft, and repeat visits mint orphan drafts. Fields marked `*` are not what is enforced (an SSD saved without Capacity/Interface; Part # required but unstarred). The footer's "X earns" adds self-pay reimbursement to a commission on unpriced profit (e.g. "Alex earns −$800"). Status is column 13 of 13 on the PO list; the PO page's status and next step sit below the cost tape; Review mode's Approve is below the fold.

Review and screenshots: `docs/superpowers/specs/2026-12-21-ui-ux-review.md`.

Owner decisions, 2026-12-21: Ready to Pay with uncounted items asks to confirm (no hard block); Submit gets honest copy and lands on the PO (no one-flow redesign); the dead Settings ▸ General toggles are hidden; the phone drops its offline promise.

## Acceptance criteria

- [x] Ready to Pay with fewer items counted than lines asks "N of M counted — approve anyway?" on the desktop PO page and on the phone sheet; Review mode keeps its block.
- [x] Submit's toast reads "Saved as Draft PO-x" and the app opens that PO; opening Submit with an open empty draft resumes it instead of creating another.
- [x] Every field marked required is enforced and every enforced field is marked, for each category; errors are marked on the field.
- [x] The earnings line shows Commission and Reimbursement separately and shows "—" for commission until products are priced; never a negative earning.
- [x] The Done dialog states when commission is unpaid.
- [x] The PO list shows Status next to Order ID, hides Submitter for purchasers, labels the default rail "Open", and keeps dates on one line at 1280.
- [x] The PO page header shows the stage chip and the next-step button.
- [x] Review mode keeps Finish/Approve in a sticky footer and shows the approval result before any label printing.
- [x] A purchaser opening a Reviewing PO sees it read-only with a "Request change" action.

## Notes

- The read-only Reviewing PO with *Request change* is on the desktop PO page.
  The phone PO page already shows a Reviewing PO to a purchaser as view-only
  (`lifecycleManagerLock`); the phone app belongs to the phone workstream.
- *Request change* unlocks the page's edit fields; the first save still asks
  the existing "This sends the order back to Draft" question.
- Seed lines saved before the new SSD/HDD rule are not held to it until
  someone edits them (`requireSpecs`), so old POs stay saveable.

## Out of scope

A one-flow Submit that ends at In Transit (RS-753); a client picker on Submit (RS-754).
