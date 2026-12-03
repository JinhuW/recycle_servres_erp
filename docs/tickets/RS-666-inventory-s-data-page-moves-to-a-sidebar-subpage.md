---
id: RS-666
title: Inventory's Data page moves to a sidebar subpage
type: story
status: done
priority: P2
created: 2026-12-02
reporter: jinhu
branch: feat/inventory-data-subnav
pr: 1307
version: 1.497.0
related: []
---

## Ask

> Move the data to the subpage of it.

Sent with a screenshot of the sidebar's **Inventory** entry, which sits under
**Leads**, an entry that folds out into subpages.

## Context

RS-665 added Inventory ▸ Data as a tab: a Stock | Data strip at the top of
both pages, with one flat Inventory entry in the sidebar. The sidebar already
has a second level (Leads, Accounting, Monitors in `lib/desktopNav.ts`), and
the requester wants Data to be one of those subpages rather than a tab.

## Acceptance criteria

- [x] The sidebar's Inventory entry folds out into **Stock** (`/inventory`) and
      **Data** (`/inventory/data`), the way Leads does; clicking Inventory
      opens Stock.
- [x] On either page the entry is open and only that page's child is lit.
- [x] The Stock | Data tab strip is gone from both pages.
- [x] A purchaser still sees no Inventory entry and cannot open either page.

## Out of scope

- The Data page itself, and its URL, are unchanged.
- Analysis keeps its Sales | Inventory tabs.

## Notes

I read "the subpage of it" as a sidebar child of Inventory, from the
screenshot. The phone is untouched: it has no Data page.
