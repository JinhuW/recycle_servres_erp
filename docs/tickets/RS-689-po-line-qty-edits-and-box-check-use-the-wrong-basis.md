---
id: RS-689
title: PO line qty edits and box check use the wrong basis after RS-688
type: bug
status: done
priority: P1
created: 2026-12-06
reporter: jinhu
branch: fix/rs-689-orders-qty-basis
pr: "#1362"
version: 1.511.5
related: [RS-685, RS-687, RS-688]
---

## Ask

> /code-review review all dev to main changes.
>
> fan out agents to review all updated code in the past week, afterword. Pls create an detailed implementation plan for fixing them.

Then, on the plan: "yes. Go ahead and start the implementation." 

## Context

Since RS-688 the PO detail serves the bought qty, but box check, the sold-out guard in the line PATCH and the editors still mix bought and stock-left. Review mode refuses a tick on a partly sold line and Apply count removes real stock; a line sold out in one sale takes any qty; a page opened before the deploy rewrites partly sold lines on save.

Found in the 2026-12-06 review; plan lane A1 in
`docs/review-2026-12-06/PLAN.md`. Finding ids: ORD-A, ORD-B, ORD-C, ORD-D (evidence in
`docs/review-2026-12-06/verdicts/`).

## Acceptance criteria

- [ ] A partly sold line ticks at its default count (200); Apply 7 with stock 8 leaves stock 7 and qty_purchased 9.
- [ ] A line sold out in one sale, and a hand-set Sold line, refuse qty bought+1 and 0 (409); an echo of the bought qty with a price change is 200 and leaves the line unchanged.
- [ ] A reopened, freed line takes qty 0 with qty_purchased NULL.
- [ ] A qty without expectQty on a line with qty_purchased set is 409; a price-only edit sends no qty.

## Out of scope

The other lanes of the plan.
