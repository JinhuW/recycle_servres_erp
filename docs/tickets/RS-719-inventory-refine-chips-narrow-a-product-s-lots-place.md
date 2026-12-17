---
id: RS-719
title: Inventory Refine chips narrow a product's lots; placeholder part numbers don't group
type: bug
status: in-review
priority: P2
created: 2026-12-15
reporter: jinhu
branch: fix/inventory-attr-filter-scope
pr: 1390
version: 1.518.3
related: []
---

## Ask

> I alreadt applied server only. The list still include laptop.

> yes,let we do A+c

(With a screenshot: Inventory ▸ RAM, Refine on DDR4 + Server, and a row
"Kingston 8GB DDR4 · Laptop · SODIMM · mixed", part # `mixed`, still listed.)

## Context

`GET /api/inventory/products` folds lots into products (`productGroupKey`),
then kept a product when *any* of its lots matched each attribute chip —
possibly a different lot per chip — and showed it whole: the row's spec came
from its first lot and its qty from every lot. The warehouse pill already
narrowed a product to its own lots (v1.252.1); the attribute chips stayed
group-wide on purpose, "so a mis-typed lot stays findable".

Lots whose part number is the placeholder `mixed` all share the canonical key
`MIXED`, so every such lot — laptop SODIMMs, server RDIMMs — folded into one
product. One server lot in it was enough for Device = Server to list the whole
group under its first lot's Laptop · SODIMM label and its total qty.

Options offered: (A) placeholder part numbers don't group, (B) the row takes
its spec from a matching lot, (C) the attribute chips scope a product's lots
the way the warehouse pill does. A + C chosen.

## Acceptance criteria

- [x] A lot whose part number is a placeholder (`mixed`, `N/A`, `unknown`, …
      the list `ebayPartQuery` already skips) is its own product in the
      grouped view, the export and the public catalog.
- [x] With attribute chips picked, a product is listed only when one lot
      matches every chip and the warehouse pill, and it opens to — and its row
      sums, labels and counts — those lots alone.
- [x] Each chip's count is the number of products that would list with that
      chip added (drop-self, held per lot); the warehouse pill counts the same
      way under the attribute chips.

## Out of scope

- (B) picking a matching head while still summing the whole group: C makes it
  unnecessary.
- Fixing the stored `mixed` part numbers themselves; that is data entry.
- Wider note detection (`NOTE_WORDS` such as `BROKEN`) for grouping: only the
  exact placeholders stop grouping.

## Notes

This drops v1.252.1's "the attribute chips still show a matching product
whole, so a mis-typed lot stays findable". Search still finds such a lot; the
chips now mean what they say.
