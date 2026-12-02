---
id: RS-668
title: Public buyer catalog: share a link, buyers send an offer
type: story
status: done
priority: P2
created: 2026-12-02
reporter: jinhu
branch: feat/public-buyer-catalog
pr: "#1309"
version: 1.499.0
related: [RS-130]
---

## Ask

> Check the feature history.
>
> We build an buyer page before. How can i restore that?
>
> I hope i can share a page with all our inventories. user can select anything they interested and send us an offer.

> I would like to refine this feature and allow me share links without asking any question.
>
> The user who check the page and add a chart can submit their contact information.

> This is more about the business flow, legacy code is not necessary.

> Long term. I hope user can access it through the homepage sections.

> Customers should only able to see available inventory

## Context

The "buyer page" was the tokenised vendor bid portal (`/v/<token>`,
`VendorApp.tsx`, `routes/vendorPublic.ts`, Vendor Bids page). It was removed
in v1.191.0 (RS-130, commit `b43b89c2`, migration 0142). Production had three
links and no bid had ever been placed. Its general link also showed every
vendor the other vendors' names, notes and prices.

The owner wants the business flow back in a simpler form: one link they can
share without setting anything up. A buyer can browse what we have, put items
in a cart and send an offer with their contact details. It is built fresh on
today's helpers, not by restoring the old code:

- the grouped Inventory view's product folding, moved to `lib/productGroup.ts`;
- `committedQtySql` for what is free;
- the public forms' validation, honeypot and budgets (`routes/publicForms.ts`);
- web submissions and the Telegram lead alert for the team's side.

## Acceptance criteria

- [x] A manager copies the catalog link from desktop Inventory in one click,
      with no dialog. The first click creates it.
- [x] The link can be switched off and on, or replaced; a switched-off, old or
      unknown token gets 404 and the page says the link is no longer active.
- [x] `GET /api/public/catalog/:token` lists only stock that is in hand and
      free. Lines must be Reviewing or Done on a non-archived PO, with qty less
      what any open sell order (Draft and Packing included) or active eBay
      listing holds. Products are grouped as on the Inventory view.
- [x] No cost, sell price, PO, warehouse, user or line id is in the response.
- [x] A buyer can add items with a qty (capped at what is free) and an optional
      target price, then send the offer with name and email (phone, company,
      note optional).
- [x] An offer over what is free gets 409 with what is available, and the page
      brings the cart down to it.
- [x] The offer is stored as a web submission (`kind = 'catalog_offer'`), listed
      under Leads ▸ Website with its items, and alerts Telegram.
- [x] Offers share the website forms' limits: honeypot (stored as spam, no
      alert), 5/min per address, the daily ceiling.
- [x] The catalog endpoints answer the marketing-site origins without
      credentials, so a section on the recycleservers.com home page can use them
      later.

## Out of scope

- Per-buyer links, buyer accounts and a "my offers" view. The last one is what
  leaked bids in the old portal.
- Showing our asking prices, and offers in CNY.
- Turning an offer into a sell order with one click. The team replies from the
  lead for now; that can be a follow-up ticket.
- The home-page section on recycleservers.com itself. That site is outside this
  repo; the ERP side (credential-less CORS on `/api/public/catalog/*`) is ready
  for it.

## Notes

- An offer is stored with `site = 'recycleservers'`, not a new site value, so
  replies go out from the Recycle Servers quotes mailbox and under that brand.
  Only `web_submissions_kind_check` changed (migration 0285).
- Product keys in the catalog are a hash of the internal group key, so a
  singleton `line:<uuid>` group never publishes a line id.
- The link token is read on every public request, uncached, so turning it off
  or replacing it takes effect at once on every instance.
