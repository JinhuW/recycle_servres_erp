---
id: RS-757
title: Linking a bank payment to a self-paid PO asks to switch it to the Business Account
type: story
status: done
priority: P2
created: 2026-12-22
reporter: jinhu
branch: JinhuW/link-payment-selfpay-prompt
pr: 1443
version: 1.543.0
related: []
---

## Ask

> When i link a payment from the payment page. It should alert that if i want to update the selfpay to business pay.
> This page should also update to show the linked payment

Follow-up, on a Business-paid PO's Cost Payment tab showing Bank payments and
the RMB Flow card together:

> This should be payment or RAM cash flow

## Context

On Payments, a manager links a Mercury/PayPal payment to a PO's cost
(`POST /api/bank-tx/:id/link`). When that PO is saved as self-paid, nothing on
the PO changes: its Cost Payment tab stays on RMB Flow, and the linked
payment is invisible there, because the bank ledger (`PoPaymentsLedger`) is
drawn only on the Business Account side. The money came from the company's
account, so the PO's payer is wrong and the manager cannot see the link from
the PO.

Switching the payer already has one rule in the database: migration 0199's
`accounting_sync_payer` voids the PO's live RMB purchase entries (restorable)
when `orders.payment` becomes `company`.

The Business Account side also drew the RMB Flow card under the bank ledger,
so a Business-paid PO showed two ledgers at once.

## Acceptance criteria

- [x] Linking a payment as a PO's cost (row rail or drawer on Payments) to a
      self-paid PO asks whether to switch the PO to the Business Account,
      naming the PO and who it says paid.
- [x] Confirm saves the PO as Business Account and toasts; the PO's activity
      records the change.
- [x] Cancel leaves the link and the PO's payer as they are.
- [x] No ask for a commission link, a sell-order link, a refund, or a PO
      already on the Business Account.
- [x] A refused switch (a closed-book PO) shows the server's message; the
      link stands.
- [x] The Cost Payment tab shows one ledger per side: Business Account shows
      bank payments only; RMB Flow shows the RMB book.
- [x] A self-paid PO with a linked bank cost payment says so on the RMB Flow
      side, naming the payment, with a Switch to Business Account button.
- [x] On a Business-paid PO, the RMB Flow side still lists its RMB entries,
      read-only, under the save-first hint.

## Out of scope

- Switching without asking.
- Asking from the PO page's own picker: it sits on the Business Account side,
  which is already company.
- The phone app.

