---
id: RS-673
title: Fix the v1.501.0 release-review findings
type: bug
status: done
priority: P1
created: 2026-12-03
reporter: jinhu
branch: fix/release-review-v1501
pr: "#1316"
version: 1.501.2
related: [RS-671]
---

## Ask

> all of them

In reply to the 15 important findings of the code review of release v1.501.0
(PR #1314) and "Want me to open a ticket and fix those four, or all 15?".

## Context

The review covered RS-626…RS-671 as released in v1.501.0. Four findings were
the most serious:

- the public catalog leaked PO numbers, line ids and upload filenames through
  its photo URLs;
- the Telegram hub could send its own bot's posts to Facebook buyers;
- a dev ERP could seal and connect production's Telegram session;
- one eBay offer lookup could stop the order sync for good.

The other eleven are smaller data-integrity and UI bugs in the eBay sales
queue, the buyer catalog, Settings ▸ AI models, Inventory ▸ Data and the
Reddit tracker's health probe.

## Acceptance criteria

**Public catalog**

- [x] Catalog photos are served from
      `/api/public/catalog/<token>/photos/<id>`, only while their line is still
      listed. No R2 key, PO id, line id or filename appears in the catalog JSON.
- [x] A catalog offer no longer creates a Customer. Staff file the buyer as a
      Customer from the lead, and a new sell-order draft no longer preselects
      the first customer.
- [x] The catalog's quantity boxes keep what the buyer types while they edit,
      and clamp it on blur or Enter.
- [x] Catalog search matches every member part number of a grouped product.

**Telegram hub**

- [x] The account skips messages sent by bots, and its reply cursor starts
      over whenever the hub switches between account and bot.
- [x] The env import of Telegram settings is refused on a copy of production,
      even when `FB_CHAT_TELEGRAM_ALLOW_NONPROD` is set.
- [x] After three failed passes in a row the hub reports `connecting` with the
      last error, and reports `connected` again after a good pass.

**Settings ▸ AI models**

- [x] Saving or removing a provider key reloads the panel, so the next Save
      keeps the default the server pinned.

**eBay**

- [x] Restoring a dismissed sale is refused when another sale on the listing
      carries its order #, or when the sync dismissed it as cancelled on eBay.
      The dismissed card shows why the sale was dismissed.
- [x] An unknown-SKU answer from eBay reads as "no offers", and a lasting 4xx
      on one order line is reported in `skipped_lines` instead of failing the
      whole sync.
- [x] Re-linking a Live listing to another eBay item drops the old offer id.
- [x] A possible-duplicate sale can be dismissed as "Not this listing".
- [x] A late sale confirmed on a Sold listing doesn't grow its qty. Closing an
      SO flips a Sold listing back to Live only if it has units left.

**Inventory ▸ Data**

- [x] The "Not recorded" warehouse row, and the matching warehouse option,
      filter to stock with no warehouse.

**Reddit tracker**

- [x] `/api/stats` gives each failed post a `failed_at`.
- [x] The health probe alerts only on failures from the last hour or a recent
      evaluate error.
- [x] The probe reports a failed stats request as one.

## Out of scope

- The findings the review cut, among them migration 0276 dropping a key the
  draining instance still reads, and raw English in `DesktopWebSubmissions.tsx`.
- Turning a catalog offer into a sell order. This ticket only moves customer
  filing to a staff action.

## Notes

One PR, one patch release (1.501.2). The ERP backend tests and the Reddit
tracker suite could not run locally (no Postgres on the machine); CI runs the
ERP ones, the tracker suite has no workflow.
