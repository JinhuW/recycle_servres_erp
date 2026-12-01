---
id: RS-665
title: Inventory gets a Data subpage with the total inventory cost and filters
type: story
status: in-review
priority: P2
created: 2026-11-30
reporter: jinhu
branch: feat/inventory-insights
pr: 1306
version: 1.496.0
related: []
---

## Ask

> Create an subpage in the inventory to do some data point collect.
>
> I hope to get an total inventory cost. It will be great to also apply an filter.

## Context

Inventory had one page, the stock list (`pages/desktop/DesktopInventory.tsx`),
and nowhere stated what the stock cost as one figure. The closest thing is
Analysis ▸ Inventory (`GET /api/inventory/analysis`), which moved out of
Inventory in v1.350.0: it rounds cost to `$29.9K`, filters by category and
warehouse only, and counts sold lines too, so its "Inventory value" is not the
cost of what is on the shelf.

The stock list already has the filters and the definition of stock
(`inventoryWhereFrag` in `routes/inventory.ts`): not sold, not archived, qty
above 0. `order_lines.qty` is what is left on the shelf, so remaining
qty × unit cost is the cost of a lot today.

## Acceptance criteria

- [x] Inventory has two tabs for a manager, **Stock** (the list, `/inventory`)
      and **Data** (`/inventory/data`); the sidebar's Inventory entry stays lit
      on both.
- [x] Data shows the total inventory cost to the cent, with units, lots, POs,
      average unit cost, expected sell and projected profit beside it.
- [x] The total is the sum of qty × unit cost over the lots the Stock tab lists
      for the same filters.
- [x] Filters: category, warehouse, status (in stock, in stock + sold, or one
      status), purchaser, and the list's search box. Every figure follows them.
- [x] A breakdown table splits the total by category, warehouse, status, brand,
      condition, purchaser or PO, largest cost first, with each row's share.
- [x] A purchaser cannot open the page or read `GET /api/inventory/data` (403).

## Out of scope

- A cost history over time. Nothing stores a daily snapshot, so the page states
  today's figure only.
- The phone. Cost is manager-only and the phone's inventory screen is a list.
- The attribute chips (capacity, speed, rank…) as filters on this page. The
  endpoint takes them, since it shares the list's filter code; the page has no
  controls for them yet.
- Spreading a PO's negotiated lot price over its lines. Cost here is the
  lines' own unit cost, as on the Stock tab.
- Analysis ▸ Inventory is unchanged.

## Notes

The ask came into a session opened in the retired `ebay_tracker` repo, which
has no inventory and no UI; I took "the inventory" to mean the ERP's.

The ticket workflow wants the plan approved first. This ran under a `/goal`
that told the session not to stop and ask, so there was no plan review: the PR
is the review, and it was left unmerged for that reason.

"Data point collect" I read as a page that gathers figures about the stock,
the first being its total cost. If it meant recording a figure every day, that
is the cost history under *Out of scope*.

Margin on the page is over the priced units only (profit ÷ expected sell). An
unpriced lot has a cost and no sell price; counting its cost against a sell
total it adds nothing to would read as a loss.
