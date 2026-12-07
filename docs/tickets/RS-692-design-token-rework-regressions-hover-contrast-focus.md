---
id: RS-692
title: Design-token rework regressions: hover contrast, focus ring, touch targets
type: bug
status: done
priority: P2
created: 2026-12-06
reporter: jinhu
branch: fix/rs-692-design-token-regressions
pr: "#1359"
version: 1.511.2
related: [RS-685, RS-687, RS-688]
---

## Ask

> /code-review review all dev to main changes.
>
> fan out agents to review all updated code in the past week, afterword. Pls create an detailed implementation plan for fixing them.

Then, on the plan: "yes. Go ahead and start the implementation." 

## Context

The RS-687 token rework made generic variant hovers outrank page rules, shrank touch targets, and left a low-contrast focus ring.

Found in the 2026-12-06 review; plan lane A4 in
`docs/review-2026-12-06/PLAN.md`. Finding ids: DS-1, DS-2, DS-3, DS-4, DS-5, DS-6, DS-7, CV-1, CV-3 (evidence in
`docs/review-2026-12-06/verdicts/`).

## Acceptance criteria

- [ ] Hovering the selection-bar buttons keeps the label at contrast >= 4.5:1.
- [ ] Pack-mode printer buttons are >= 44 px tall at 820 px.
- [ ] Keyboard focus contrast is >= 3:1 on primary, ghost, tab and nav controls.
- [ ] DESIGN.md matches the CSS; FEATURES.md cites RS-686 at v1.509.0.

## Out of scope

The other lanes of the plan.
