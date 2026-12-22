---
id: RS-749
title: i18n completeness and design-system first pass
type: task
status: in-progress
priority: P2
created: 2026-12-21
reporter: jinhu
branch: JinhuW/ui-review-tickets
pr:
version:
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

- [ ] Status chips, "Other", Inventory and Activity strings and the backend error codes users see are translated; dates don't wrap at 1280 in either language.
- [ ] A shared Button with primary, secondary and danger variants replaces the nonexistent classes and the inline danger styles.
- [ ] A shared EmptyState component exists and the pages touched by this ticket use it.
- [ ] Each sidebar item has a distinct icon.
- [ ] Wide tables show a scroll-edge shadow and keep the first column sticky.
- [ ] A lint rule rejects new off-scale font sizes and hex fallbacks.

## Out of scope

Migrating the existing ~1,600 off-scale font sizes and ~1,900 inline styles (RS-752).
