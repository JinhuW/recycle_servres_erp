---
id: RS-729
title: Closing an eBay order puts back only the units still on it
type: bug
status: done
priority: P2
created: 2026-12-18
reporter: jinhu
branch: fix/ebay-close-returns-left
pr: 1410
version: 1.525.3
related: [RS-728]
---

## Ask

After RS-728 shipped, its report named the gap left open and offered: "Do you
want me to close the eBay gap next? I'd make closing the order put back only
the units still on it."

> yes

## Context

Closing the sell order an eBay sale raised undoes the sale
(`releaseEbaySalesTx`), and that put the sale's full quantity back on the
listing. Units taken off the order with an ordinary save had already gone back
to the lot, and could have been sold on another order by then, so they were
offered twice.

## Acceptance criteria

- [x] Closing the order puts back on the listing only the units still on it
- [x] A sold-out listing that gets nothing back stays Sold
- [x] A listing with units still for sale grows only by what came back
- [x] The sale can still be restored and confirmed while the lot has the units
- [x] The listing's history says how many came back

## Out of scope

Correcting the quantity on eBay itself. The sync asks eBay whether a reopened
listing is still for sale, not how many units it offers, so if eBay restocks a
cancelled order in full its count can be higher than the ERP's.

## Notes

- The listing's `qty` is lowered by the units that didn't come back, so what it
  offers stays `qty` less the confirmed sales.
- Moving an eBay sale's units to another order is still refused: the order is
  the record of what that buyer bought.
