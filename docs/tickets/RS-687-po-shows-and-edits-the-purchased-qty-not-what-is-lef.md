---
id: RS-687
title: PO shows and edits the purchased qty, not what is left after sales
type: bug
status: done
priority: P2
created: 2026-12-05
reporter: jinhu
branch: session/20261205-234734
pr: 1349
version: 1.509.1
related: []
---

## Ask

> https://inventory.recycleservers.com/#/purchase-orders/PO-1360
>
> I noticed a issue that #18 should be 92, But there is not log indicated it reduced to 33.
>
> Debug the root casue for the total inbentory change and the PO change.
>
> Event we sold part of the inventory. The PO should not change.
>
> yes. Fix the purchased qty instead of sold qty

## Context

PO-1360 #18 (KP6FH5-MIF) was bought as 92. Two sell orders took it: SO-4034
sold 59 and SO-4035 the last 33 (2026-08-20). Marking a sell order Done
lowers `order_lines.qty` and parks the original in `qty_purchased`
(`services/sellOrderStatus.ts`). A sold-out line keeps its last `qty`, so
#18 reads 33. The PO page (`GET /api/orders/:id`) served `qty`, so the line
read 33 and the PO's unit total 216 instead of 275. The sales are logged in
`inventory_events`, which the PO's activity log does not read, so nothing
explained the change. Cost totals already used `COALESCE(qty_purchased, qty)`;
the quantity the page shows and edits did not.

## Acceptance criteria

- [x] `GET /api/orders/:id` gives each line's `qty` as what was bought
      (`COALESCE(qty_purchased, qty)`), so a sale leaves the PO's lines and
      unit total unchanged.
- [x] The PO list's units, revenue and profit read the bought quantity.
- [x] A PO `PATCH` qty on a partly sold line sets what was bought; the stock
      left moves by the same amount, and the sold units stay sold.
- [x] A PO `PATCH` refuses a qty below what has already been sold, and a
      change to the qty of a sold-out line.
- [x] The PO's `line_edited` audit records the bought quantity.

## Out of scope

- Showing sales in the PO activity log. With the PO no longer moving on a
  sale there is no change on the PO to explain.
- The inventory page's qty (`PATCH /api/inventory/:id`) stays what is left
  on the shelf.
- No data repair: `qty_purchased` already holds 92 for PO-1360 #18.

## Notes

- Lines sold in one go never got `qty_purchased`; their `qty` is still what
  was bought, so `COALESCE` covers both.
