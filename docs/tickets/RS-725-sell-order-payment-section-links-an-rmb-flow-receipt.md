---
id: RS-725
title: Sell order Payment section links an RMB Flow receipt or a bank payment
type: story
status: done
priority: P2
created: 2026-12-18
reporter: jinhu
branch: JinhuW/payment-section-rmb-flow
pr: 1400
version: 1.523.0
related: []
---

## Ask

> [screenshot: the sell order's "RMB Flow" card: "No receipt recorded for this
> order yet." with a "Record receipt" button]
>
> Update this section. It should an payment section instead of ram only. we can either link a RMB flow or Payment link.

Confirmed with "yes." after the design in the spec was shown.

## Context

A sell order's side column had an RMB Flow card that always showed, and a Bank
payments card that showed only once something was linked from the Payments page.
An order paid in USD to the Business Account therefore read as unpaid. The API
already links a bank payment to a sell order (v1.257.0), and a PO already has
an RMB Flow | Business Account switch with a payment search (RS-492).

## Acceptance criteria

- [x] The sell order has one Payment card in place of the two.
- [x] A manager switches between RMB Flow and Business Account. RMB Flow records
      a receipt or links one already in the book without an order; Business
      Account searches unlinked incoming payments and links one after a confirm.
- [x] Everything linked stays listed whichever side is selected, with the USD
      and RMB nets apart.
- [x] The payment receiver reads Business Account when a live bank payment is
      linked, beside any manager who took RMB.
- [x] A viewer sees only the sides their tabs open, and can't link. A closed or
      archived order offers no bank search.

## Out of scope

- A checkout link a customer pays through.
- Linking a refund from this card: the Payments page does that.
- Changing the order's status when a payment is linked.

## Notes

Design: `docs/superpowers/specs/2026-12-18-sell-order-payment-section-design.md`.
