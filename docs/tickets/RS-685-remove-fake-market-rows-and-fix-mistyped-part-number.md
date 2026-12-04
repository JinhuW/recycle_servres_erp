---
id: RS-685
title: Remove fake Market rows and fix mistyped part numbers
type: task
status: in-review
priority: P2
created: 2026-12-04
reporter: jinhu
branch: session/20261204-market-cleanup
pr:
version: 1.508.0
related: [RS-684]
---

## Ask

> also think of clean up some face product in the marketplace in our erp system

> also orrect some incorrect part nnumbers

## Context

While RS-684 was being built, the Market list (`ref_prices`, 1,604 rows on the
2026-12-04 dev copy) turned out to carry rows that are not products, and parts
typed two ways:

- **Not products.** Part numbers `1`–`7` in Other, opened by sell orders whose
  part-number cell held a row number (SO-4063, SO-4064, SO-4038), a smoke
  test's `SMOKETEST-DUP-01`, and `n/a` / `Msi`. 10 rows.
- **One part, two spellings.** Mostly a scanned label read a zero as the letter
  O (`M393A2K40BB1-CRCOQ`) or an I as 1 (`MTA36ASF4G72PZ-2G3D1Q1`), and each
  spelling opened its own Market row with its own price. 33 rows: 31 have a
  correct twin to merge into and 2 are re-spelled in place. The same spellings
  sit on 24 PO lines and 121 sell-order lines, almost all on Closed orders.
- **Two labels that are a hash** (`b5faf289`) rather than the part.

The owner chose, on 2026-12-04: delete the obvious fakes only (keep the RAM
rows whose part number is a placeholder such as `Na`, `Other`, `UNKNOWN`), and
fix the part numbers on the Market rows **and** on the PO and sell lines.

## Acceptance criteria

- [x] The 10 non-product rows are gone from the Market list; their lines keep
  their values.
- [x] Each mistyped Market row is merged into its correct row (price history
  moves over, the newer last price wins) or re-spelled when there is none.
- [x] PO, sell-order, after-sales and box-check lines carrying a listed typo
  carry the correct spelling.
- [x] Where the maker really uses the letter O (Samsung DDR5 `-CQKOL` /
  `-CWMOL`, ADATA `AO1P`), the O spelling is kept and the zero one fixed.
- [x] A hash label shows the part number.

## Out of scope

- The RAM rows whose part number is only a placeholder or die code (`Na`, `NC`,
  `None`, `Other`, `UNKNOWN`, `SHIELD`, `Mixed`, `AFR`, `BB1`, `CB1`, `DJR`,
  `EB0`, `MFR`). Kept by the owner's choice; the eBay price skips them.
- Die-revision variants (`KCP426SS8/8 XND` beside `KCP426SS8/8`): they may be
  real differences, so they are not merged.
- Spellings the evidence doesn't settle (`MZ-JPV2560/0A4` vs `MZ-JPV256S/0A4`,
  `Sd9sn8w-1tb`, a serial number `S2RLNX0J201408F` in the part-number field).

## Notes

- Migration `0293_market_cleanup_fakes_and_typos.sql` carries an explicit
  before→after list; nothing is inferred at run time, and a re-run changes
  nothing. `tests/market-cleanup-0293.test.ts` replays it.
