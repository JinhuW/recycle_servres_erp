---
id: RS-750
title: Offline capture queue for the phone app
type: story
status: backlog
priority: P3
created: 2026-12-21
reporter: jinhu
branch: JinhuW/ui-review-tickets
pr:
version:
related: [RS-742, RS-743, RS-744, RS-745, RS-746, RS-747, RS-748, RS-749]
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

Follow-up from the UI review (RS-748): the phone dropped its offline promise. Buyers work in garages and basements without signal; products should queue locally with a Will sync chip and retry automatically.

Review and screenshots: `docs/superpowers/specs/2026-12-21-ui-ux-review.md`.

## Acceptance criteria

- [ ] Products added offline are queued, shown as pending, and sync when back online without duplicates.

## Out of scope

—
