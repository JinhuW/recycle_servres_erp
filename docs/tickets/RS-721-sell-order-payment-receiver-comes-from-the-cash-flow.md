---
id: RS-721
title: Sell order: payment receiver comes from the cash flow
type: story
status: done
priority: P2
created: 2026-12-16
reporter: jinhu
branch: JinhuW/mojarra
pr: 1392
version: 1.520.0
related: []
---

## Ask

> [screenshot: "Payment receiver" with a "Not assigned" dropdown]
>
> This is not longer need to select from drop down. It should comees from the cash flow.

## Context

A manager picked `sell_orders.payment_received_by` by hand (v1.15.0, any status
since v1.135.0). Since the RMB Flow (v1.314.0), each Sale receipt on the order
also names the manager who took the money, so the same fact was entered twice
and could disagree.

## Acceptance criteria

- [x] The order page and the list name the manager on the order's live Sale
      receipts; several managers are all named, first receipt first.
- [x] Voided receipts and money paid back out name no one.
- [x] With no receipt the order reads "No receipt yet" and the list "—".
- [x] No receiver dropdown on the new-order form, the editor or a Done or
      Closed order.
- [x] Recording a receipt on the page updates the name and keeps unsaved edits.
- [x] Record receipt starts on the manager of the latest receipt, else on the
      person recording.

## Out of scope

- Dropping `payment_received_by`. Its values and history stay, unused.
- Bank payments (Payments page): they land in company accounts and name no
  manager.
- Booking receipts for receivers picked by hand. Migration 0196 did that for
  orders already Done; any other order without a receipt stops showing a name.

## Notes

A page still open on the old version may send `paymentReceivedBy`; the server
ignores it.
