---
id: RS-745
title: Inventory, Transfers and Market: honest counts and denser tables
type: bug
status: done
priority: P2
created: 2026-12-21
reporter: jinhu
branch: JinhuW/rs-745-inventory
pr: 1436
version: 1.537.0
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

The review found that after a transfer, in-transit units count at the destination warehouse (DAL 17 → 18) before receipt; the Share catalog menu opens off-screen; stock rows are ~100–130px tall (wrapped part #, "Short code: Not recorded"); no total cost or margin on the list; no label printing from stock; lots identified by UUID; Transfer with no warehouse opens a second modal; Confirm received has no confirmation or partial receive; Transfers dates use a different format; the manifest lacks To/serial/signature columns; Market's red "over ceiling" fires on most rows, unpriced parts sort first, and the price popover starts empty.

Review and screenshots: `docs/superpowers/specs/2026-12-21-ui-ux-review.md`.

Owner decisions, 2026-12-21: Ready to Pay with uncounted items asks to confirm (no hard block); Submit gets honest copy and lands on the PO (no one-flow redesign); the dead Settings ▸ General toggles are hidden; the phone drops its offline promise.

## Acceptance criteria

- [x] In-transit units are not counted at the destination warehouse until received, or are labelled in transit (backend, with a test).
- [x] The Share menu stays inside the viewport.
- [x] Inventory rows keep part # on one line, omit unknown short codes, and pluralise correctly.
- [x] The unit cost column is labelled as such, with Total cost and Margin columns available.
- [x] A label can be printed from the stock list and the item page.
- [x] Lots are identified as PO-x #n, not by UUID.
- [x] Transfer validation is inline; Confirm received asks to confirm and accepts a per-line received quantity.
- [x] Transfers use the shared date format; the manifest has To, part #/serial and signature lines.
- [x] Market has a Needs price filter, sorts unpriced parts last, uses red only when materially over ceiling, prefills the price popover with a live max buy, and its help banner can be dismissed.

## Out of scope

—

## Notes

- In-transit counting covers both kinds of In Transit lot: a transfer's and a
  PO's own In Transit lines. Neither is on the shelf yet, so neither counts at
  its warehouse pill or matches its warehouse filter; both show as "+N inbound".
- A partial receive splits the line like a partial transfer; the counted half
  copies the transfer's `transferred` event so the list, reopen and discard
  still find it. Discarding a Pending order with some units already received
  is refused by the existing guard.
- Market's "materially over ceiling" threshold: red once the paid price is
  above 85% of the sell price (more than half the 30% target margin gone);
  between max buy and that, amber "slightly over". The banner's dismissal is a
  per-user preference (`market.howToHidden`), not bare localStorage.
- Purchasers have no Inventory or Transfers page on desktop, so those were
  checked as the manager only; Market was checked as both.
