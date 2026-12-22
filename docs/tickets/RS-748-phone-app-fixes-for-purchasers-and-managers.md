---
id: RS-748
title: Phone app fixes for purchasers and managers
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

On the 390px PWA the review found: a $515 PO showing two unlabelled $0 values; the install card promising offline capture while adding a product offline fails with no retry; the PO sticky bar putting Delete and Archive icons next to Download while the next step scrolls away; hit targets of 12–30px; Profile Lifetime stats at 0 for a buyer with 15+ POs; Profile ▸ Notifications pointing to itself; Qty empty with a placeholder that looks like 1; required markers not matching enforcement; camera fallback showing a drawn label as live; errors shown as "Something went wrong" plus a request id; managers' Home counts not linking anywhere and an empty fifth tab.

Review and screenshots: `docs/superpowers/specs/2026-12-21-ui-ux-review.md`.

Owner decisions, 2026-12-21: Ready to Pay with uncounted items asks to confirm (no hard block); Submit gets honest copy and lands on the PO (no one-flow redesign); the dead Settings ▸ General toggles are hidden; the phone drops its offline promise.

## Acceptance criteria

- [ ] The Orders list leads with cost, labels profit, and shows — when there is no data.
- [ ] No offline promise; a failed save offline says No connection with a Retry.
- [ ] The PO sticky bar's primary button is the next step; Delete and Archive sit in a menu.
- [ ] Interactive targets are at least 44px.
- [ ] Profile stats show the buyer's real numbers with correct labels; Notifications doesn't link to itself.
- [ ] Qty defaults to 1; Save & add another keeps the category; the review header shows a running total; the products list shows Part #.
- [ ] Without a camera the screen says so and makes Upload the main action; camera buttons have accessible names.
- [ ] Validation errors are shown on the field without request ids.
- [ ] Every count on the manager's phone Home links to a filtered list; the spare tab opens Inventory.

## Out of scope

The offline queue (RS-750); phone sign-off for sell orders (RS-755).
