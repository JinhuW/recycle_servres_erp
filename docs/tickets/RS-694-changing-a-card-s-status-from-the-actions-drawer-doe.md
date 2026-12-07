---
id: RS-694
title: Changing a card's status from the Actions drawer does nothing off-board
type: bug
status: done
priority: P2
created: 2026-12-06
reporter: jinhu
branch: fix/rs-694-actions-drawer-move
pr: "#1356"
version: 1.511.1
related: []
---

## Ask

> /code-review review all dev to main changes.
>
> fan out agents to review all updated code in the past week, afterword. Pls create an detailed implementation plan for fixing them.

Then, on the plan: "yes. Go ahead and start the implementation." 

## Context

Since RS-654, doMove returns early when the card is not on the current board, so a status change from the drawer on an archived or filtered-out card sends nothing and shows nothing.

Found in the 2026-12-06 review; plan lane G1 in
`docs/review-2026-12-06/PLAN.md`. Finding ids: WX-1 (evidence in
`docs/review-2026-12-06/verdicts/`).

## Acceptance criteria

- [ ] Changing the status of a card opened from the Archive sends the move and the drawer shows the new status.
- [ ] A card outside the assignee filter can be moved from the drawer; errors show a toast.
- [ ] Cards on the board keep the optimistic move and undo.

## Out of scope

The other lanes of the plan.
