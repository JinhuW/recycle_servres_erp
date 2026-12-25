---
id: RS-744
title: Sell orders: money state, stage locking, after-sales and eBay guards
type: bug
status: done
priority: P1
created: 2026-12-21
reporter: jinhu
branch: JinhuW/rs-744-sales
pr: 1439
version: 1.540.0
related: []
---

## Ask

> work as an expertise as a PM and UI UX design.
>
> Review all UI deisgn of my ERP syste by using the playwright and provide some UI improvement ideas.
>
> Pls fan out as much as possible agents to accelerate the overall review progress.

> Pls make sure you will review both for manager and purchaser view.

> go ahead and fix all of them.

## Context

The review recorded a $1,000 receipt on a USD order that showed only as ¥6,703.80 with no balance due; a Done order with no payment and no warning; Profit always green (`DesktopSellOrderDraft.tsx`), even at −70.8%; the take picker offering stock already committed to another order, then a raw English backend error; qty, price, customer and currency editable after Shipped; the status dialog labelling every step "Tracking note"; Mark shipped claiming the customer is notified; partial payments shown as red errors; Archive styled as danger; after-sales resolving as "Undecided" with no amount; eBay Publish live while eBay isn't connected.

Review and screenshots: `docs/superpowers/specs/2026-12-21-ui-ux-review.md`.

Owner decisions, 2026-12-21: Ready to Pay with uncounted items asks to confirm (no hard block); Submit gets honest copy and lands on the PO (no one-flow redesign); the dead Settings ▸ General toggles are hidden; the phone drops its offline promise.

## Acceptance criteria

- [x] Receipts show in the order's currency, and the order shows Received, Balance due and Margin; the list has a Due column.
- [x] A Done order without a linked receipt is flagged.
- [x] Profit and margin are coloured by sign.
- [x] The take picker shows committed stock and caps quantity at what is free; a conflict error is shown on the line, translated.
- [x] From Shipped on, commercial fields are read-only behind an Amend action that asks for a reason.
- [x] The status dialog's field is named for its step; Awaiting payment has invoice amount and due date fields.
- [x] No copy claims the customer is notified.
- [x] A partial payment reads "Remaining $X", not an error; Archive is a neutral button.
- [x] After-sales cannot resolve without a resolution and amount; the amount is prefilled from qty × price.
- [x] eBay Publish is disabled with a Connect link until eBay is connected; Send to eBay shows cost and estimated net.

## Out of scope

Signing off sell orders from the phone (RS-755).

## Notes

- Received, Balance due and the list's Due column are in the order's
  currency. The Payment card's own ledger rows still show each receipt in the
  currency it was booked in (a $ receipt keeps its ¥ figure there); that card
  and the receipt dialog's red "more than 2% off" warning belong to the
  accounting entry components RS-743 is reworking, so they were left alone.
  The sell-order page itself shows a partial payment as "Remaining $X".
- The amendment's reason is required by the API for edits to products,
  prices, customer or currency on Shipped and Awaiting payment orders,
  Adjust total and Move lines. Done and Closed stay locked behind Reopen as
  before.
- Invoice amount and due date are stored on the Awaiting payment step
  (`sell_order_status_meta.invoice_amount`, `due_date`, migration 0310).
- The fee estimate on Send to eBay uses the rate of the last 180 days'
  confirmed eBay sales with fees recorded; with none it says the fees are
  unknown rather than guessing.
