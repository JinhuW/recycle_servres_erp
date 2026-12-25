---
id: RS-756
title: UI review follow-ups found by the verification pass
type: bug
status: done
priority: P2
created: 2026-12-21
reporter: jinhu
branch: JinhuW/rs-756-followups
pr: 1441
version: 1.542.0
related: [RS-742, RS-743, RS-744, RS-745, RS-746, RS-747, RS-748, RS-749]
---

## Ask

> go ahead and fix all of them.

## Context

After RS-742..RS-749 shipped (v1.534.0..v1.541.0), three Playwright verifiers re-checked every
review finding against the combined build. Most were fixed; these were partly fixed or newly
noticed. Evidence: `/private/tmp/claude-501/s/186288573588/scratchpad/verify/v1-money`, `v2-ops`, `v3-phone`.

## Acceptance criteria

Desktop (money, inventory, market, activity, shell):
- [x] Sell order Payment card ledger and the Record receipt dialog show amounts in the order's currency (book currency as a secondary figure); "Save anyway" says why.
- [x] The sell-order summary (Received / Balance due) updates right after a receipt is recorded, without a reload.
- [x] The take dialog shows a plain, translated message when stock dropped for any reason (no raw "qty exceeds inventory available").
- [x] Inventory's in-stock figure matches the free stock the take dialog uses (held-by-other-orders shown).
- [x] Inventory quick view and item page omit "Short code: Not recorded".
- [x] After a partial receive, the two lots have distinct names.
- [x] The Inventory table keeps the Product column visible when scrolled sideways; the lot sub-table's sticky actions don't cover Status.
- [x] Market updates the row's max buy and tone right after a price save; at 1440 no header is truncated and trend % doesn't wrap.
- [x] An unknown plain path shows "Page not found" like an unknown hash route.
- [x] Activity translates inventory status values in Chinese and shows the price source in words, not `manual:<email>`.
- [x] Plurals: no "line(s)" / "item(s)" on transfers; Clients search and Add have a gap; a linked Payments row doesn't widen the table.
- [x] An SSD without a brand is named from its specs, not "Not filled in".

Phone and purchaser:
- [x] Profile sheet header buttons, the Part # chevron, serial scan button and PO stage dots are at least 44px.
- [x] Phone PO stage names are translated in Chinese.
- [x] Manager phone Home: shipping tiles open a filtered list; counts with no phone list are not styled as links.
- [x] Orders header counts submitted POs the way Profile does; Any status includes Done.
- [x] A view-only Reviewing PO doesn't say "Edit order"/"Editing" or show Cancel/Save until Request change.
- [x] Desktop Submit Qty defaults to 1; its save dialog isn't titled "Submit this order".
- [x] Desktop PO list shows "—" for revenue and profit while unpriced, as the phone does.
- [x] Profile shows one version label; the "Saved. Next …" toast doesn't cover the button; warehouse chips on phone order cards aren't cut off.
- [x] For purchasers, Monitors ▸ Facebook is not under Oversight.

## Out of scope

Sign-off and payment lists on the phone (RS-755); notifications are seed data, not product copy.

## Notes

Phone and purchaser half (branch `ui-review/756-phone`):

- **Any status** includes Done for a purchaser's own list. A manager's
  org-wide phone list still leaves Done to its chip, as before: the server
  drops it there so the list doesn't drown in finished POs.
- Monitors ▸ Facebook moves by access, not role: whoever lacks
  `fleet.control` finds the account pool at **Leads ▸ Facebook accounts**
  (`workUnder` in `lib/desktopNav.ts`); `fleet.view` itself is unchanged.
- The shipping tiles open `/shipping?show=arriving|needs`, which lists the
  whole team's boxes for a manager (the server still pins a purchaser to
  their own), so the list adds up to the tile.
- Notes stay open on a PO under review (they save without pulling it back to
  Draft), so the desktop footer shows Save once a note is typed.
