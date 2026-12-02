---
id: RS-667
title: Remove the legacy Analysis ▸ Inventory page
type: chore
status: in-review
priority: P2
created: 2026-12-02
reporter: jinhu
branch: chore/remove-inventory-analysis
pr:
version: 1.498.0
related: []
---

## Ask

> remove the lagacy inventory page:
>
> also clean up all related data.

Sent with a screenshot of Analysis ▸ Inventory ("Inventory Analysis": Total
units, Inventory value, Composition & flow).

## Context

Analysis had a second tab for managers, the stock snapshot
(`pages/desktop/DesktopAnalysis.tsx` over `GET /api/inventory/analysis`). Since
RS-665 Inventory ▸ Data answers what the stock cost, to the cent and without
sold units; the old page rounds to $100 and counts sold lines, so the two
disagree. The requester calls it legacy and wants it gone.

## Acceptance criteria

- [x] Analysis is one page with no tab strip; the Inventory tab is gone.
- [x] `pages/desktop/DesktopAnalysis.tsx`, the `stock` view, and
      `GET /api/inventory/analysis` no longer exist.
- [x] The strings and styles only that page used are removed; the ones
      Inventory ▸ Data shares (`.an-shell`, `.an-title`, `.an-card`…) stay.
- [x] `/analysis/inventory` and `/inventory/analysis` open Inventory ▸ Data
      for a manager, and home for a purchaser.
- [x] The archived-PO test that read the old endpoint reads
      `/api/inventory/data` instead.

## Out of scope

- Carrying the old page's per-type breakdowns over to Data (RAM rank, speed
  and capacity, HDD RPM and health, condition mix, top brands by units).
  They are gone until someone asks for them back.
- The money dashboard at `/analysis`, and the phone, are unchanged.

## Notes

"Clean up all related data" I read as the code and assets behind the page:
endpoint, tests, strings, styles, routes. The page stored nothing — it read
`order_lines` live — so there is no table, column or setting to drop. Old
load-timing reports filed under the page id `stock` are left where they are;
new ones can no longer name it (`PERF_PAGES`).

The old addresses redirect to Data rather than 404, since it is the page that
replaced it.
