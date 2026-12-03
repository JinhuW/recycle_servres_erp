---
id: RS-670
title: Buyer catalog: cart page, product photos, buyers saved as Customers
type: story
status: done
priority: P2
created: 2026-12-02
reporter: jinhu
branch: feat/catalog-cart-photos-customers
pr: "#1311"
version: 1.500.0
related: [RS-668, RS-669]
---

## Ask

> Give it a dedicated page for view all items in the chart also check the image again.
>
> All new contact should go to our client DB.

and, while it was in review:

> when i user click the image, it shoudl zoom out

Asked which "client DB" was meant, the owner picked **Customers** (the sell
side, Settings ▸ Customers), not the Clients page (suppliers).

## Context

The buyer catalog (RS-668) kept its cart in a slide-out sheet. On dev's real
catalog, 537 of 629 products had a photo, but it was a 64 px thumbnail of the
label scan that couldn't be enlarged, and each one downloaded the full JPEG
(about 220 KB). Goods photos on the PO lines (`order_line_photos`) weren't
used. An offer's contact was stored only on the lead.

## Acceptance criteria

- [x] `/shop/<token>/cart` is its own page: every item with photo, stock, qty stepper, price each, subtotal and remove, the total, and the contact form. Back and Forward move between it and the list, which keeps its filters and scroll.
- [x] The Worker serves `/shop/<token>/cart`; the service worker still leaves `/shop` alone.
- [x] Each product carries up to six photos (label scan first, then goods photos), with no stub URLs.
- [x] Thumbnails load resized from `static.recycleservers.com/cdn-cgi/image/…`; clicking opens a viewer with arrows, arrow keys and Esc.
- [x] An offer links the customer with the same email (case-insensitive) and changes nothing on it, or creates one named by company or person, tagged New.
- [x] Leads ▸ Website shows the customer on the contact card; the Telegram alert says "Customer: X (new/existing)".
- [x] A spam-trapped offer creates no customer.
- [x] In the viewer, clicking the photo magnifies it 2.5× at that spot (a 3200 px copy), moving pans, a second click or Esc zooms back out.

## Out of scope

- Clients-page (supplier) records.
- Turning an offer into a sell order in one click.
- Editing photos from the catalog.

## Notes

- Plan: `~/.claude/plans/virtual-petting-valiant-of-3e393a4e-5383-4b07-afb3-8d4a61b859ed.md`.
