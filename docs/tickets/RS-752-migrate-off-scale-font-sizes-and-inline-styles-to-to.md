---
id: RS-752
title: Migrate off-scale font sizes and inline styles to tokens
type: task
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

Follow-up from RS-749: about 1,600 font sizes sit off the type scale and ~1,900 inline style blocks live in pages/desktop; RS-749 adds a guard for new code only.

Review and screenshots: `docs/superpowers/specs/2026-12-21-ui-ux-review.md`.

## Acceptance criteria

- [ ] Pages use `var(--text-*)` and spacing tokens; the lint guard can be made strict.

## Out of scope

—
