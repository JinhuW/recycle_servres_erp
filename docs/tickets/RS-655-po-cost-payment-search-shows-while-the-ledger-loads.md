---
id: RS-655
title: PO cost payment: search shows while the ledger loads, hides after a reversed link, and two tabs can both link
type: bug
status: done
priority: P2
created: 2026-11-29
reporter: jinhu
branch: fix/po-cost-payment-link
pr: https://github.com/JinhuW/recycle_servres_erp/pull/1284
version: 1.489.15
related: [RS-572, RS-576]
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

Review finding OP-5, which is also the two RS-576 follow-ups still open. The
Business Account side of a manager's PO page hides the payment search once a
payment is linked (RS-572). The flag starts `false`, so the search shows until
the ledger answers, and it counts a payment that later reversed or failed.
`costPaymentLinked` on the backend counts a dead link the same way. Nothing on
the server stops two PO pages from each linking a payment.

## Acceptance criteria

- [x] The search is not rendered before the cost ledger has answered.
- [x] A PO whose only linked payment is reversed or failed shows the search again, and its missing-transaction blocker is back.
- [x] A pending payment still counts as linked.
- [x] Linking from the PO page is refused with 409 when the PO already has a live payment; the Payments page can still link more than one.

## Out of scope

A unique index on bank links (a PO may hold several payments, and a pair links
both legs). The Commission tab's picker.

## Notes

No migration. Plan: docs/review-2026-11-29/plans/WP4-WP5-pool-printer-po.md, section C.

One departure from the plan. Its "live payment" query counted every linked
row, and a PayPal+Mercury pair links both legs. PayPal reverses a payment in
place, so a reversed pair keeps a settled Mercury leg on the PO, and the plan's
query would still have read that PO as paid. The rule is one function,
`hasLiveCostPayment` (`services/orderTxnRule.ts`), and it reads a pair by its
PayPal leg, as the ledger and `linkedPaidFrag` do. The link route's `sole`
check and the transaction-ID rule both call it.

Behaviour change to check before the release: a PO whose only cost link is
dead gets its missing-transaction blocker back. The PR lists the query that
finds them.
