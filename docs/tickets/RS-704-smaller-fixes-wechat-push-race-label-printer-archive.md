---
id: RS-704
title: Smaller fixes: WeChat push race, label printer, archived warehouse, sell qty helper
type: bug
status: done
priority: P3
created: 2026-12-06
reporter: jinhu
branch: fix/rs-704-small-fixes
pr: "#1363"
version: 1.511.6
related: []
---

## Ask

> /code-review review all dev to main changes.
>
> fan out agents to review all updated code in the past week, afterword. Pls create an detailed implementation plan for fixing them.

Then: "yes. Go ahead and start the implementation." and "Once you rsolved all issues. Pls releae to prod." 

## Context

Found in the 2026-12-06 review; plan lane G3 in
`docs/review-2026-12-06/PLAN.md`, which lists files, steps and what "done"
means. Finding ids: WX-6, WX-7, WI-1, WI-2, CV-2 (evidence in `docs/review-2026-12-06/verdicts/`).

## Acceptance criteria

- [ ] Every step of lane G3 in `PLAN.md` is done, or the deviation is recorded here.
- [ ] Each finding listed above has a test that fails before the fix and passes after.

## Out of scope

The other lanes of the plan.
