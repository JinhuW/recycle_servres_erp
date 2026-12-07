---
id: RS-713
title: Payments: a payment opens in a side drawer; Link offers the suggestions; add or remove its transactions
type: story
status: done
priority: P2
created: 2026-12-07
reporter: jinhu
branch: JinhuW/doliolid
pr: 1377
version: 1.515.0
related: [RS-711]
---

## Ask

> A few feedbacks:
> 1. All Pay should operate on the side which is similiar with the cashflow.
> 2. All suggestions should show in the dropdown when we click the link button.
> 3. Each PAY should show all transcatiosn and we can operate the transcation add or delete.
> 3. When a transcation you think can not group with mercury, the leave it as it. we will link it manually.

(Screenshot: PAY-830 expanded, with the inline "Suggested purchase orders"
cards and three transactions.)

## Context

RS-711 made every Payments row a payment (`PAY-n`) holding transactions
(`TX-n`), but its detail still opened as an inline row expansion, with the PO
suggestions as cards inside it. Adding a transaction was only possible from the
other payment's side, by typing a PAY number. Asked during planning, the owner
named the RMB Flow page's right-side drawer as the model for "the side", and
chose to keep automatic pairing as it is.

## Acceptance criteria

- [x] Clicking a payment row opens it in a right-side drawer, like an RMB Flow
      entry; `#/payments/pay/PAY-n` opens the drawer on load.
- [x] The drawer lists every transaction of the payment, with its TX number,
      whether it counts, the passthrough toggle and Remove.
- [x] *Add transaction* in the drawer searches other transactions (by TX/PAY
      number, amount, payee or description) and adds the one picked; it offers
      only what `/join` accepts.
- [x] The Link button's dropdown carries the ranked PO suggestions with the
      chips the inline list had (best match, day gap, off by, already paid,
      seller); the inline list is gone.
- [x] Automatic pairing stays 1:1: a transaction it can't match exactly stays
      on its own until a manager adds it.

## Out of scope

- New automatic grouping heuristics (split Mercury pulls and the like).
- The mobile layout.

## Notes

`GET /api/bank-transactions/:id/join-candidates` backs the add picker; its
filter mirrors `joinRefusal` so the picker cannot offer a refused move.
