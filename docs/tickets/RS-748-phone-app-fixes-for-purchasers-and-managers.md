---
id: RS-748
title: Phone app fixes for purchasers and managers
type: bug
status: done
priority: P1
created: 2026-12-21
reporter: jinhu
branch: JinhuW/rs-748-phone
pr: 1440
version: 1.541.0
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

On the 390px PWA the review found: a $515 PO showing two unlabelled $0 values; the install card promising offline capture while adding a product offline fails with no retry; the PO sticky bar putting Delete and Archive icons next to Download while the next step scrolls away; hit targets of 12–30px; Profile Lifetime stats at 0 for a buyer with 15+ POs; Profile ▸ Notifications pointing to itself; Qty empty with a placeholder that looks like 1; required markers not matching enforcement; camera fallback showing a drawn label as live; errors shown as "Something went wrong" plus a request id; managers' Home counts not linking anywhere and an empty fifth tab.

Review and screenshots: `docs/superpowers/specs/2026-12-21-ui-ux-review.md`.

Owner decisions, 2026-12-21: Ready to Pay with uncounted items asks to confirm (no hard block); Submit gets honest copy and lands on the PO (no one-flow redesign); the dead Settings ▸ General toggles are hidden; the phone drops its offline promise.

## Acceptance criteria

- [x] The Orders list leads with cost, labels profit, and shows — when there is no data.
- [x] No offline promise; a failed save offline says No connection with a Retry.
- [x] The PO sticky bar's primary button is the next step; Delete and Archive sit in a menu.
- [x] Interactive targets are at least 44px.
- [x] Profile stats show the buyer's real numbers with correct labels; Notifications doesn't link to itself.
- [x] Qty defaults to 1; Save & add another keeps the category; the review header shows a running total; the products list shows Part #.
- [x] Without a camera the screen says so and makes Upload the main action; camera buttons have accessible names.
- [x] Validation errors are shown on the field without request ids.
- [ ] Every count on the manager's phone Home links to a filtered list; the spare tab opens Inventory.

## Out of scope

The offline queue (RS-750); phone sign-off for sell orders (RS-755).

## Notes

- **Home counts (partly done).** POs in review, Ready to Pay (tile and money
  row), the inbound tiles, RMB Flow and the review queue rows open a filtered
  phone list. Sell orders to sign off, unlinked bank payments, sell orders
  awaiting payment, sell-order drafts and after-sales have no phone list to
  open, so they stay counts; they get one with RS-755 (phone sell orders).
  The spare tab opens Inventory.
- **44px.** Two controls stay smaller, both outside this ticket's files: the
  part-number combobox's 28px arrow (`Combobox.tsx`, shared with desktop; the
  full-width field beside it opens the same list) and Inventory's Show sold
  switch.
- **Request ids** are dropped from every 4xx error dialog, desktop included
  (`lib/errorToast.ts`); a 5xx keeps its reference.

