---
id: RS-731
title: Sell orders: remove the Payment receiver field and column
type: story
status: done
priority: P2
created: 2026-12-19
reporter: jinhu
branch: JinhuW/remove-sell-order-no
pr: 1414
version: 1.526.1
related: [RS-721, RS-725]
---

## Ask

> remove the Payment receiver
> No receipt yet in the sell order.

Asked whether that meant the order page only or the list's column too, the
requester chose "Order page and list".

## Context

The order page showed *Payment receiver: No receipt yet* beside the customer
and currency, and the list had a Payment receiver column (RS-721, v1.520.0).
Since v1.523.0 (RS-725) the order's Payment card lists every RMB Flow receipt
with the manager who took it, and every linked bank payment, so both repeated it.

## Acceptance criteria

- [x] The order page shows no Payment receiver, open or finished, paid or not.
- [x] The sell orders list has no Payment receiver column, for any role.
- [x] The Payment card still names the manager on each receipt.
- [x] Order history still labels old payment receiver changes.

## Out of scope

- The API's `paymentReceiverName` and `paidToBusiness` stay: tabs open on an
  older version still read them.
- The unused `payment_received_by` column and past history stay.

## Notes

The list no longer shows at a glance who was paid; that takes opening the order.
