---
id: RS-715
title: Found stock: add units found while packing at $0
type: story
status: done
priority: P2
created: 2026-12-10
reporter: jinhu
branch: JinhuW/lionfish-2
pr: 1380
version: 1.517.0
related: []
---

## Ask

> Background:
>
> When we package the SO , at some point we may noticed that some inventory may count incorrectly.
>
> I hope to explorer an approach to + inadditional to our total inventory in the system.
>
> Think of the best approach to achieve this.

Follow-up answers:

> Cause: Miscounted on the PO
>
> Cost: $0 — free stock
>
> Where: Inventory lot editor, In the sell order page. But it will come out an confirm dialog to ask if they want to do that. for any SO have this type.it should have some note of what changed.

## Context

Stock is `order_lines` (no inventory table). Pack mode and the SO editor can
only count a lot down (`DesktopSellOrderPack.tsx` caps the count at qty). The
inventory editor's qty PATCH (`routes/inventory.ts`) refuses closed-book POs
(Ready to Pay / Done) with `doneLocked`, which covers most stock, and raising
qty there moves `qty_purchased` and the PO goods total, which would book units
nobody paid for and raise the purchaser's commission.

## Acceptance criteria

- [ ] `POST /api/inventory/:id/found` (manager-only, qty ≥ 1, note required) adds a $0 sibling lot on the same PO with the same product #, or bumps the existing one; works on Ready to Pay / Done POs; refused on an archived PO.
- [ ] The PO's goods total, profit, commission, realized profit and contributions don't change.
- [ ] Inventory lot editor has "Add found units" (qty + note); the lot history shows it.
- [ ] On the sell order editor, raising a lot line above its free units opens a confirm dialog; confirming adds the found units to stock and to the order, and the order's History records a `stock_found` note.
- [ ] A product on a sell order holding found units shows a "Found +N" chip with the note.
- [ ] Found units can be sold to Done and come back on a reopen.

## Out of scope

- A new Pack mode control (owner chose the SO page and the lot editor).
- Found stock of unknown origin with no PO lot.
- Counting stock down outside sell orders (the existing editor already does).

## Notes

Plan: found units become a sibling `order_lines` row (`found_of` → source lot,
`unit_cost` 0), the same pattern a partial transfer's clone uses for a shared
product #. One lot can't carry two unit costs, which is why the units don't go
into the source lot.
