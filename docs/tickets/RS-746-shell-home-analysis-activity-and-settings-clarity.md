---
id: RS-746
title: Shell, Home, Analysis, Activity and Settings clarity
type: bug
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

The review found Home's review queue clipped in its narrow 2fr track (`desktop.css` `.home-grid`); the analytics page with four names; a Cashflow chart mixing order-date cost with update-date profit; Activity showing raw kinds and snake_case statuses; the manager Guide giving the purchaser tour; the floating Tweaks cog covering row actions on many pages; plain paths silently rendering Home; Settings ▸ General switches that nothing reads; "applies to every user" language copy that is per-user; a misleading "View only" chip on the Manager role; three save models in Settings; weak focus rings and 3.6:1 muted text; a prefilled login email.

Review and screenshots: `docs/superpowers/specs/2026-12-21-ui-ux-review.md`.

Owner decisions, 2026-12-21: Ready to Pay with uncounted items asks to confirm (no hard block); Submit gets honest copy and lands on the PO (no one-flow redesign); the dead Settings ▸ General toggles are hidden; the phone drops its offline promise.

## Acceptance criteria

- [ ] Home puts the review queue in the wide column with nothing clipped at 1280, and hides zero tiles.
- [ ] The analytics page has one name everywhere.
- [ ] Cash in/out and profit-on-sold are separate, each labelled with its date basis.
- [ ] Activity shows a readable label for every change kind, with translated field names, in one page scroll.
- [ ] Managers get a manager Guide tour.
- [ ] Tweaks lives in the user menu, not a floating button.
- [ ] A plain path such as /analysis opens that page; a denied route says why; an unknown route says not found.
- [ ] Settings ▸ General hides the unimplemented switches (RS-751), says language is per user, saves one way with a toast, and puts the section in the URL.
- [ ] The Manager role's chips don't read as restrictions.
- [ ] Every interactive element has a visible focus ring; muted text meets 4.5:1; there is a skip link.
- [ ] The login email field starts empty; role picker copy is meaningful; the Actions link picker searches every record type.

## Out of scope

Building the hidden notification, FX and fiscal-year features (RS-751).
