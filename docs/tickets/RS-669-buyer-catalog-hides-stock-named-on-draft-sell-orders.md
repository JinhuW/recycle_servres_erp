---
id: RS-669
title: Buyer catalog hides stock named on Draft sell orders
type: bug
status: done
priority: P1
created: 2026-12-02
reporter: jinhu
branch: fix/catalog-drafts-hold-nothing
pr: "#1310"
version: 1.499.1
related: [RS-668]
---

## Ask

> debug the issue that the catalog page can not reflect the actual inventory

## Context

The public buyer catalog (RS-668, v1.499.0) subtracted every unit named on an
*open* sell order (Draft, Packing, Shipped, Awaiting payment) from what it
listed. The rest of the ERP (`lib/sellCommitment.ts`) treats Draft and Packing
as proposals that reserve nothing. On dev's copy of prod, Draft SO-4104 names
906 lines and 9,901 units, so the catalog listed 235 lines / 4,743 units
while about 1,241 lines / 16,450 units were actually on hand.

## Acceptance criteria

- [x] A Draft or Packing sell order no longer lowers a product's catalog quantity.
- [x] Shipped and Awaiting payment orders, and active eBay listings, still do.
- [x] Lines In Transit, Sold or on an archived PO stay off the catalog.
- [x] `tests/public-catalog.test.ts` covers Draft (no change) and Awaiting payment (units off).

## Out of scope

- Listing In Transit stock as "arriving soon". The owner asked for available
  inventory only.

## Notes

- Found by read-only queries against the dev database (a nightly prod copy).
