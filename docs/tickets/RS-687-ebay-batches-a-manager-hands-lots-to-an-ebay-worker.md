---
id: RS-687
title: eBay batches: a manager hands lots to an eBay worker, who checks and confirms them
type: story
status: in-progress
priority: P2
created: 2026-12-06
reporter: jinhu
branch: feat/ebay-batches
pr:
version:
related: [RS-609, RS-686]
---

## Ask

> I would like to update my workflow for selling on ebay.
>
> for exampe.
>
> A employee has the access to the ebay. It will receive an batch of item to confirm.
> These batch of inbentory comes from a manger create an sell order point to the ebay and select target user.
>
> The ebay employer can see a ebay batch with a confirmation, he can check the list then confirm it. It will auto link to his inventory.

## Context

The eBay desk was shared: a manager sent lots to eBay one listing at a time
and the listings belonged to no one, so the operator never confirmed that the
goods were really on the shelf, and with more than one person on the desk
nobody owned a listing. The owner wants a hand-off: the manager picks the lots
and the worker, the worker checks the list and confirms, and what is confirmed
becomes that worker's.

Decided in planning: a new eBay batch object, not a sell order (eBay sell
orders are still made per sale when one is confirmed); confirmed lines become
listings that belong to the worker (the PO's purchaser keeps the lot); the
worker accepts or rejects line by line.

## Acceptance criteria

- [x] On Inventory, a manager's bulk "Send to eBay" has a **Send to** picker of
      the eBay operators and the purchasers with the eBay desk; sending makes
      one batch `EBB-n`, all lines or none, and the lot that refused is marked.
- [x] Each batch line holds its units like a queued listing (`Offered`), so
      sell orders and other listings can't take them while it waits.
- [x] The worker is notified, sees a sidebar badge and a **To check** tab on
      the eBay page, ticks the lines that are really there and confirms;
      unticked lines need a reason and go back to stock.
- [x] Confirmed lines become Queued listings on the worker's desk: another
      desk member neither sees nor works them; a manager sees every desk, and
      the To post table shows each listing's desk.
- [x] A manager can take back a batch nobody has answered; the manager who sent
      it is told the outcome.
- [x] "Shared desk (no check)" keeps the old behaviour.

## Out of scope

- Reassigning a listing to another worker after it was confirmed.
- The single-lot Send to eBay dialog and the phone shell: unchanged.
- Changing who owns the lot (`orders.user_id`): commission and purchaser
  scoping stay as they were.

## Notes

- `services/ebayBatches.ts` is the one place batch and line statuses move;
  `checkLotsFreeTx` (`services/ebayListings.ts`) is now shared with
  `POST /api/ebay/listings`.
- Migration 0295: `ebay_batches`, `ebay_listings.batch_id` / `assignee_id`,
  status `Offered`, end reason `rejected`, event kind `accepted`.
