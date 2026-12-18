---
id: RS-725
title: Sell order: remove or move a group of products
type: story
status: done
priority: P2
created: 2026-12-18
reporter: jinhu
branch: JinhuW/sell-order-line-group
pr: 1401
version: 1.523.0
related: [RS-499]
---

## Ask

> [screenshot: sell order lines, each product folded from several POs, with no action on the row]
>
> So for a group of product in the sell order.
>
> I hope it should have an action buttom.it can remove from curent SO or move to a an new or existing sell.  btw. I don't care which PO it comes from. so we can sell from oldest to latest PO.
> use /frontend-design:frontend-design skill to design the UI.

## Context

The order page folds a RAM series' lots into one row (v1.404.0, RS-499). That
row had no actions; only a single lot had a ✕. Nothing moved lines between sell
orders: it took removing them from one and adding them to the other by hand.

## Acceptance criteria

- [x] A group row, and a single-lot product row, has a menu with Remove and Move
- [x] Both accept part of the quantity; a move takes the oldest PO units, a remove takes the newest
- [x] A move goes to an existing open order or a new Draft, and changes both orders together or neither
- [x] Moved units keep their prices unless one price is entered
- [x] Both orders' History shows the move and names the other order

## Out of scope

Swapping in stock that is not on the order; moving several products at once;
the phone app.

## Notes

- The requester chose oldest-first for a partial move, and keeping prices with
  an optional single price.
- The route uses `readsOpenTo('sellorders.view')`, so it stays a Manager's like
  every other sell-order write. There is no access key for working sell orders
  yet, and `can(user, 'sellorders.view')` would have let view-only roles move
  stock.
- The source gives its units up before the target is checked, so a refusal has
  to throw: a returned one would commit the loss (`services/sellOrderMove.ts`).
