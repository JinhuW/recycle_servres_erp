---
id: RS-684
title: Show each Market part's newest eBay listing price
type: story
status: done
priority: P2
created: 2026-12-04
reporter: jinhu
branch: session/20261204-131638
pr: https://github.com/JinhuW/recycle_servres_erp/pull/1343
version: 1.507.0
related: []
---

## Ask

> for the marketplace. I would like to introduce a new field called ebay price.
> I hope we can use ebay API to auto pull the latest sell price listed in the ebay by matching the part number. If the part number is empty or look like an internal note, then pass.

## Context

The Market page (`#/market`, `routes/market.ts`, table `ref_prices`) holds one
row per tracked part with the team's own prices: last sell, max buy and last
paid. Nothing shows what the same part is offered for on eBay, so a manager
checks eBay by hand.

The ERP already talks to eBay through the seller connection (Settings ▸ eBay,
v1.477.0), but that is the Sell APIs behind a seller's consent. Looking up
public listings is the Buy ▸ Browse API, which needs only an application token
from the app's own Client ID and Secret. Neither Railway environment has
`EBAY_*` variables set, and new keys belong on a Settings page, not in env
(root AGENTS.md, *Secrets and configuration*).

The `part_number` column is free text. Of the 1,604 rows on the dev copy, about
100 are not a part number: synthesised `MIXED_*` lots, placeholders (`n/a`,
`None`, `UNKNOWN`), row numbers (`1`–`7`), die-revision codes on their own
(`AFR`, `BB1`), and notes (`6521AA5514L... (型号待核实)`, `R740_XD_BROKEN`,
`SMOKETEST-DUP-01`). Searching eBay for those would bring back prices for
unrelated listings.

## Acceptance criteria

- [x] The Market table has an **eBay price** column, sortable, showing the price
  of the newest Buy It Now listing on eBay US whose title names the part
  number, linked to the listing, with when it was listed.
- [x] Prices are pulled automatically in the background; each part is looked up
  about once a day, within the Browse API's 5,000 calls a day.
- [x] A blank part number, or one that reads as a note or placeholder, is passed
  over without an eBay call, and the cell says why.
- [x] Lot / multi-unit listings and titles naming a different part don't count.
- [x] A manager can look one part up now from its row.
- [x] A manager sets the eBay app Client ID and Secret on Settings ▸ eBay; they
  are tested with eBay before saving, sealed, and only the last four of the
  secret are shown. A production `EBAY_CLIENT_ID` / `EBAY_CLIENT_SECRET` pair
  stands in when nothing is saved.
- [x] The phone Market card shows the eBay price when there is one.

## Out of scope

- **Sold prices.** eBay's sold-item data (Marketplace Insights API) is
  restricted to approved partners. This is the asking price of active listings,
  as the ask says ("sell price listed").
- **Feeding max buy.** The eBay price is shown beside the team's prices and
  never changes max buy or `last_price`.
- **Cleaning the part numbers themselves.** Fake rows and mistyped part numbers
  on the Market list are a data fix, handled separately with the owner's
  approval.

## Notes

- Matching folds the title and the part number the same way
  (`canonicalPartNumber`), so `M393A4K40CB2-CTD` matches a title that writes
  `M393A4K40CB2CTD`. A part number with a trailing revision
  (`HMA81GU6CJR8N-XN N0 AD`) is searched as written, then by its first word.
- The keys sit in `ebay_app_keys.client_secret_enc`, so the nightly prod→dev
  copy blanks the secret and dev never spends production's quota.
