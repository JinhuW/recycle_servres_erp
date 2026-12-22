---
id: RS-756
title: UI review follow-ups found by the verification pass
type: bug
status: in-progress
priority: P2
created: 2026-12-21
reporter: jinhu
branch: JinhuW/rs-756-followups
pr:
version:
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
- [ ] Sell order Payment card ledger and the Record receipt dialog show amounts in the order's currency (book currency as a secondary figure); "Save anyway" says why.
- [ ] The sell-order summary (Received / Balance due) updates right after a receipt is recorded, without a reload.
- [ ] The take dialog shows a plain, translated message when stock dropped for any reason (no raw "qty exceeds inventory available").
- [ ] Inventory's in-stock figure matches the free stock the take dialog uses (held-by-other-orders shown).
- [ ] Inventory quick view and item page omit "Short code: Not recorded".
- [ ] After a partial receive, the two lots have distinct names.
- [ ] The Inventory table keeps the Product column visible when scrolled sideways; the lot sub-table's sticky actions don't cover Status.
- [ ] Market updates the row's max buy and tone right after a price save; at 1440 no header is truncated and trend % doesn't wrap.
- [ ] An unknown plain path shows "Page not found" like an unknown hash route.
- [ ] Activity translates inventory status values in Chinese and shows the price source in words, not `manual:<email>`.
- [ ] Plurals: no "line(s)" / "item(s)" on transfers; Clients search and Add have a gap; a linked Payments row doesn't widen the table.
- [ ] An SSD without a brand is named from its specs, not "Not filled in".

Phone and purchaser:
- [ ] Profile sheet header buttons, the Part # chevron, serial scan button and PO stage dots are at least 44px.
- [ ] Phone PO stage names are translated in Chinese.
- [ ] Manager phone Home: shipping tiles open a filtered list; counts with no phone list are not styled as links.
- [ ] Orders header counts submitted POs the way Profile does; Any status includes Done.
- [ ] A view-only Reviewing PO doesn't say "Edit order"/"Editing" or show Cancel/Save until Request change.
- [ ] Desktop Submit Qty defaults to 1; its save dialog isn't titled "Submit this order".
- [ ] Desktop PO list shows "—" for revenue and profit while unpriced, as the phone does.
- [ ] Profile shows one version label; the "Saved. Next …" toast doesn't cover the button; warehouse chips on phone order cards aren't cut off.
- [ ] For purchasers, Monitors ▸ Facebook is not under Oversight.

## Out of scope

Sign-off and payment lists on the phone (RS-755); notifications are seed data, not product copy.
