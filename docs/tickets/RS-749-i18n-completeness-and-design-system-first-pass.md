---
id: RS-749
title: i18n completeness and design-system first pass
type: task
status: done
priority: P2
created: 2026-12-21
reporter: jinhu
branch: JinhuW/rs-749-system
pr: 1437
version: 1.538.0
related: []
---

## Ask

> work as an expertise as a PM and UI UX design.
>
> Review all UI deisgn of my ERP syste by using the playwright and provide some UI improvement ideas.
>
> Pls fan out as much as possible agents to accelerate the overall review progress.

> Pls make sure you will review both for manager and purchaser view.

> go ahead and fix all of them.

## Context

In 中文 the PO and sell-order status chips, the category "Other", Inventory and Activity strings and backend error strings stay English, and dates wrap at 1280. The design system has tokens but is not followed: Clients uses `btn-primary`/`btn-ghost` classes that don't exist, there are six danger styles, ~20 empty-state classes and no shared EmptyState, reused sidebar icons, and tables at 1280 hide money columns under sticky action columns with no scroll hint.

Review and screenshots: `docs/superpowers/specs/2026-12-21-ui-ux-review.md`.

Owner decisions, 2026-12-21: Ready to Pay with uncounted items asks to confirm (no hard block); Submit gets honest copy and lands on the PO (no one-flow redesign); the dead Settings ▸ General toggles are hidden; the phone drops its offline promise.

## Acceptance criteria

- [x] Status chips, "Other", Inventory and Activity strings and the backend error codes users see are translated; dates don't wrap at 1280 in either language.
- [x] A shared Button with primary, secondary and danger variants replaces the nonexistent classes and the inline danger styles.
- [x] A shared EmptyState component exists and the pages touched by this ticket use it.
- [x] Each sidebar item has a distinct icon.
- [x] Wide tables show a scroll-edge shadow and keep the first column sticky.
- [x] A lint rule rejects new off-scale font sizes and hex fallbacks.

## Out of scope

Migrating the existing ~1,600 off-scale font sizes and ~1,900 inline styles (RS-752).

## Notes

- Status chips go through `poStatusLabel` / `sellStatusLabel` and "Other" through
  `categoryName` (`lib/orderPresentation.ts`); field names and enum values on
  Activity and the PO history read `fld_*` / `fldv_*` keys. Backend refusals map
  through `lib/apiErrors.ts` (the ~45 strings users meet most, not all 434); in
  English a backend `detail` still wins, in Chinese the translation does.
- Transfers' Pending/Received chips are left to RS-745, Activity's raw
  change-kind column to RS-746.
- Sell orders' Archive button keeps its inline red: RS-744 makes it neutral,
  and touching the same lines would only conflict. Settings' `.btn.danger-ink`
  (three uses, RS-746's files) reads the same as `.btn.danger` and is left for
  the sweep.
- The sticky first column and its edge ride a scroll timeline, so in browsers
  without `animation-timeline` (Firefox, older Safari) the column scrolls
  normally rather than pinning over a see-through cell. The far-edge shade
  works everywhere.
- The lint is a per-file ratchet (`apps/frontend/tests/designLint.baseline.json`):
  972 inline and 729 stylesheet literal font sizes and 24 hex fallbacks remain
  for RS-752. Re-run with `UPDATE_DESIGN_BASELINE=1` after a sweep lowers them.

