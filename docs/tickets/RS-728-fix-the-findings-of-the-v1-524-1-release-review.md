---
id: RS-728
title: Fix the findings of the v1.524.1 release review
type: bug
status: done
priority: P1
created: 2026-12-18
reporter: jinhu
branch: fix/move-review-findings
pr: 1406
version: 1.525.2
related: [RS-725, RS-726, RS-727]
---

## Ask

> /code-review review all chages in the dev and push to main.

After the review's 15 findings were listed, with an offer to fix the urgent
ones as a patch release and the rest in a second PR:

> yes. go ahead

## Context

The review read what `main` gained from v1.522.0 to v1.524.1. Most of the
serious findings come from *Move to another sell order* (RS-726), which changes
an order's lines while another page may be showing the old ones.

## Acceptance criteria

First release (v1.525.1):

- [x] Enter in the Move dialog's search or customer boxes moves nothing, and the dialog names the target
- [x] A pack tick made before units were moved onto its line is refused, and the units stay on the order
- [x] Mark shipped stops when a line the page never showed isn't packed
- [x] A line never shows a pack tick that was another line's
- [x] Market loads in app versions that still read `ebay`

Second release:

- [x] Editing one lot's price leaves a product's other prices alone once they differ
- [x] One lot on two lines offers its stock once
- [x] The Payment card follows the order's total after a move
- [x] History shows a price changed by a move, and Activity files moves under Moved
- [x] A reversed payment doesn't show Business Account as the receiver
- [x] An RMB receipt with no payer says so, and is found by its manager's name
- [x] A long part number wraps instead of pushing the ⋯ menu away
- [x] Units of an eBay sale can't be moved to another order
- [x] The Move dialog shows each lot's condition when they differ

## Out of scope

Making the server itself refuse to ship an unpacked order: the order page's own
status buttons ship orders that were never packed in Pack mode, on purpose.

Taking units of an eBay sale off its order with an ordinary save, then selling
them on another order and closing the first. A move did it in one step and is
refused; the two-save route is older and still open.

## Notes

- The tick guard is optional in the request (`seenQty`), so pages loaded before
  the release keep working without it.
- A move off an eBay sale's order is refused rather than splitting the release:
  a partial release would need the sale's own quantity rewritten.
- The reversed-payment finding was only plausible in the review. A test on a
  PayPal and Mercury pair confirmed it.
