---
id: RS-736
title: After-sales moves to a sidebar subpage of Sell orders
type: story
status: done
priority: P2
created: 2026-12-19
reporter: jinhu
branch: feat/sell-orders-subnav
pr: 1413
version: 1.531.0
related: []
---

## Ask

> move the after-sell belong to the subpage of the sell order.

## Context

After-sales was a top-level sidebar entry right below Sell orders, though every
case belongs to a sell order. The sidebar already has a second level
(`lib/desktopNav.ts`), and RS-666 moved Inventory's Data page into it the same
way.

## Acceptance criteria

- [x] The sidebar's Sell orders entry folds out into **Orders**
      (`/sell-orders`) and **After-sales** (`/after-sales`); clicking Sell
      orders opens Orders.
- [x] On either page the entry is open and only that page's child is lit.
- [x] After-sales is no longer a top-level entry.
- [x] Someone holding only After-sales sees Sell orders with just After-sales
      under it, and clicking it opens After-sales.
- [x] A purchaser still sees neither.
- [x] Settings ▸ Roles names the two accesses *Sell orders › Orders* and
      *Sell orders › After-sales*.

## Out of scope

- The After-sales pages, their URLs and their access are unchanged. Moving
  them under `/sell-orders/` would need redirects for no visible gain.
- The After-sales button and the cases card on a sell order's page stay.
- The phone has no After-sales page.

## Notes

"Subpage of the sell order" could also mean a tab inside each order. The
requester confirmed the sidebar reading: the page listing every case across
orders stays.
