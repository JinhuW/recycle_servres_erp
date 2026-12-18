---
id: RS-727
title: Market: sold prices instead of eBay asking prices
type: story
status: in-progress
priority: P2
created: 2026-12-18
reporter: jinhu
branch: feat/hide-ebay-asking-price
pr:
version: 1.524.1
related: [RS-684, RS-722]
---

## Ask

> Instead of checking the listing price. You should only show the sold item price.

> Keep in mind it should a signle unit price

Asked where sold prices should come from, the owner chose a third-party
sold-data API, and chose to hide the asking prices until it is in place.

## Context

The Market page's eBay column (RS-684, RS-722) came from eBay's Browse API,
which only has active listings. eBay limits its sold-price API (Marketplace
Insights) to approved partners.

## Acceptance criteria

- [x] No page, API answer or MCP tool shows an eBay asking price, and the
  background lookups have stopped (v1.524.1).
- [ ] Each part shows its lowest sold price of the last 30 days, per single
  unit, linked to the sale.
- [ ] A sold lot counts at its price divided by its quantity, and is left out
  when the quantity is unclear.

## Out of scope

- **Feeding max buy or last price** from eBay sales.
- **Deleting the stored asking prices and keys.** They stay in the database,
  unused.
