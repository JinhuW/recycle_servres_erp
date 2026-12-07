---
id: RS-711
title: Give every payment a transaction ID and a link
type: story
status: done
priority: P2
created: 2026-12-06
reporter: jinhu
branch: feat/payment-transaction-id
pr: 1369
version: 1.513.0
related: []
---

## Ask

> I woud like to create an transcation ID for all payment in the Payments.
> All mercury should have an Transcation ID, if the paypal has an associated payment. It should group in one transcation id.
>
> Think of the best approiach to create a payment link.
>
> what is meant is that all payment should have an payment id, manager can auto link the transcation to a payment id.
> Multuple transcation can link to one payment, But it should comes to the total. But once it is a passthrough payment, then it shoudl not comes to the total.
>
> I don't want to take care of legacy payment.
>
> You should help me auto link them for exitsing groups.

## Context

The Payments page (`routes/bankTx.ts`, `DesktopPayments.tsx`) listed logical
payments built from `pair_id`: at most a PayPal charge and its Mercury
settlement, read through the PayPal leg. A payment had no identity of its
own, nothing else could be grouped with it, and the rule for what counts
toward a PO ("the PayPal leg of a pair") was spread across a dozen queries.

Asked mid-implementation, the owner chose: a payment is a record holding any
number of transactions; passthrough is automatic (Mercury leg of a pair,
transfers) with a manual override; the order link lives on the payment;
existing groups are filed automatically.

## Acceptance criteria

- [x] `bank_payments` (`PAY-<n>`) is new. Every `bank_transactions` row has
      a permanent `txn_no` (`TX-<n>`) and a `payment_id`. A statement-level
      trigger numbers and files new rows without using up numbers on
      re-upserts.
- [x] The migration files every existing row: one payment per pair, one per
      lone row, numbered oldest first. No PO's paid figure changes.
- [x] `passthrough` is generated from `passthrough_manual`, the Mercury leg of
      a pair, and transfers. A payment's total and a PO's paid figure count
      only what is not passthrough.
- [x] The feed lists one row per payment, with its PAY number, total and
      transactions. Each transaction shows its TX number and whether it
      counts.
- [x] `POST /:id/join` puts a transaction (with its pair) into a payment by
      PAY number. `/leave` takes it out into its own payment, and
      `/passthrough` overrides the rule. Pair merges payments; Ungroup splits
      the Mercury leg out.
- [x] `#/payments/pay/PAY-<n>` and `#/payments/tx/TX-<n>` pin the page to the
      payment. A folded PAY number resolves to where it went. *Copy link*,
      and search by `PAY-`/`TX-`.
- [x] PO and sell-order ledgers list each payment once with its PAY number
      and total.

## Out of scope

- Payments of non-USD transactions: still kept out of reconciliation.
- Showing the PAY number on the PO's own transaction-ID field, which is still
  the PayPal id that auto-link matches on.
- `mcp_reader` grants for the new table and columns (`mcp_reader_grants()`).

## Notes

`pair_id` keeps its narrower meaning, "the same money seen twice". It drives
automatic passthrough and pairing tombstones, while `payment_id` is the
group every write locks, spreads state across and links.
