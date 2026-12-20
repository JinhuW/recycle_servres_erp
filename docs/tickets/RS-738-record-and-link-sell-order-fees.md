---
id: RS-738
title: Record and link sell order fees
type: story
status: done
priority: P2
created: 2026-12-19
reporter: jinhu
branch: JinhuW/sell-order-shipping-fees
pr: 1421
version: 1.530.0
related: []
---

## Ask

> There is some shipping fee may accociate with our sell order. Think of the best approach to link some potential fees. also the the skills /frontend-design:frontend-design to deisgn the User friendly UI for it.

> not only the shipping fee. May other fees. Pls also add a prompt dislog and inclue a note for the fees as well.

> The payment can be link or create when we add the fees. You can consider the fee here are type of paymemts

> I think we can reuse the RMB flow create page. Just add an apporach to add as a fee.

Answers to where fees show, whether commission changes, and whether they are always our cost:

> 1. Only in so
> 2. This update only in the sell order
> 3. yes

## Context

A sell order recorded what the customer pays and nothing about what the sale cost us.
The RMB Flow had no kind for it, and outgoing bank money linked to a sell order reads as
a refund to the buyer. A carrier's bill also covers several orders, and a payment could
link to only one.

## Acceptance criteria

- [x] The RMB Flow form, desktop and phone, has a Fee kind that asks for a sell order and a fee type.
- [x] A sell order has a Fees card: Record fee, Link payment, Edit, and a note on each fee.
- [x] A bank payment can be shared between orders and never over its total.
- [x] An unlinked RMB entry can become a fee.
- [x] The order summary shows Fees and Net after fees; the list and the export show fees.
- [x] Fees don't count as receipts and change no total, profit or commission.
- [x] A payment filed as fees can't also be linked, a transfer or internal, and leaves Unlinked once covered.
- [x] Viewers see fees without buttons; payment details need that book's access.

## Out of scope

- Fees in dashboard or PO profit, and any change to commission.
- Charging a fee to the customer.
- Splitting a bill from the Payments page.
- A fee with no payment of its own: not yet paid, or kept back by PayPal.

## Notes

- Design: `docs/superpowers/specs/2026-12-19-sell-order-fees-design.md`.
- `bank_payment_fees` is not on `mcp_reader_grants()`, so `erp:sql` can't read it.
