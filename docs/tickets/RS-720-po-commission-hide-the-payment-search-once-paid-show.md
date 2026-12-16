---
id: RS-720
title: PO commission: hide the payment search once paid, show the linked payment clearly
type: story
status: done
priority: P2
created: 2026-12-16
reporter: jinhu
branch: JinhuW/tuna
pr: 1391
version: 1.519.0
related: []
---

## Ask

> Once we already set up an payment it should not ask me to search again.
> it should show the linked payment more clear.

Sent with a screenshot of a PO's Commission tab: the $360.00 commission to
C&MTRADING LLC linked and settled, under an open search of unrelated payments.

## Context

The Cost Payment tab hides its search once a payment is linked (RS-572,
RS-655). The Commission tab (`CommissionPaymentFields`, shared by desktop and
phone) showed the source switch and search to anyone who could edit, whatever
was already paid, with the linked payment as one small line below.

## Acceptance criteria

- [x] With a live linked commission payment (bank or RMB), no switch, search or Create shows
- [x] The search never flashes while payments load; if that read fails, it shows as before
- [x] Each payment card shows payer, party, amount, date, status, PAY number and a link
- [x] Add another payment reopens the switch and search; linking closes it
- [x] A failed or reversed payment alone brings the search back
- [x] Works on phone and desktop, in English and Chinese

## Out of scope

- The Cost Payment tab, which already hides its search.
- Unlinking from the PO page: that stays on Payments.
- A server-side limit of one payment per commission: one can be paid in parts.

## Notes

- A pending payment hides the search, but the move to Done still wants a
  settled one.
- The phone has no Payments page, so a bank card has no open link there.
