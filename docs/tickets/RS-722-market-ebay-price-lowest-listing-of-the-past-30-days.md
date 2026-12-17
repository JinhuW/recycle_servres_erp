---
id: RS-722
title: Market eBay price: lowest listing of the past 30 days
type: story
status: in-review
priority: P2
created: 2026-12-17
reporter: jinhu
branch: feat/ebay-30-day-lowest
pr:
version: 1.521.0
related: [RS-684, RS-696]
---

## Ask

> pls push the lowest price in the ebay in the past 30 days in the marketplace.
> you can reuse the credential i used before.

Asked what the column should show, the owner chose "Lowest listed in 30 days".

## Context

The Market page's eBay price (RS-684) showed the newest matching Buy It Now
listing, whatever it cost. It has also never run in production: no eBay app
keys are saved there, and the only keyset found in the eBay tracker's `.env`
is a sandbox one, which has no real listings. The owner will save the
production keyset on Settings ▸ eBay.

## Acceptance criteria

- [x] The column shows the lowest price among single-unit Buy It Now listings
  on eBay US, put up in the last 30 days, whose title names the part.
- [x] Listings sold for parts or not working don't count.
- [x] A part with no listing in that window says so.
- [x] Last price and max buy don't change.
- [ ] Production rows carry prices, once the keys are saved.

## Out of scope

- **Sold prices.** eBay restricts sold-item data to approved partners.
- **Listings that went up in the window and have already ended or sold.** The
  Browse API returns only listings still up.
- **Shipping.** The price is the item price alone, as before.
