---
id: RS-760
title: Release review fixes before v1.543 goes live
type: bug
status: in-review
priority: P1
created: 2026-12-25
reporter: jinhu
branch: fix/submit-resume-and-link-currency
pr:
version: 1.543.1
related: [RS-742, RS-743, RS-747, RS-748]
---

## Ask

> review all dev changes and merge to the prod.

## Context

The review of v1.533.0 to v1.543.0 found five bugs that release added:

- Desktop Submit continues an empty Draft. Adding the products to another
  Draft PO then left the saved ones on both POs.
- The continued Draft could be one that already recorded a purchase
  (Shipping's Create PO, a self-paid PO), and the form's first save wrote its
  own notes, payer and fees over it.
- The Payments link picker printed a CNY sell order's dollar total with a ¥,
  and gave it no difference and no confirmation.
- On the phone, Retry after a failed edit to a line of an existing PO sent the
  line as it was before the edit, and said Saved.
- On a website submission, saving a note after replying or making a PO set the
  status back to New.

## Acceptance criteria

- [x] After a merge into another Draft, a continued Draft holds none of the
      products or fees this visit saved to it; if clearing it fails, the page
      says so.
- [x] Submit continues only a Draft with nothing recorded on it, and none when
      filing for someone else.
- [x] The link picker shows sell orders in dollars, with a difference for
      every currency.
- [x] Retry on the phone sends the edited values.
- [x] A note saved after a reply or a conversion leaves the status alone.

## Out of scope

Found in the same review, not fixed here:

- Moving products from a Draft or Packing sell order to one that is Shipped or
  Awaiting payment is refused, with no way to give the reason in the dialog.
- The switch-to-Business-Account question is asked for a Ready to Pay or Done
  PO, where it is always refused.
- The link picker does not subtract what is already linked to a sell order.
- A sell order's Received counts a linked non-USD bank payment as dollars.
