---
id: RS-702
title: AI key sync and usage accounting gaps
type: bug
status: done
priority: P2
created: 2026-12-06
reporter: jinhu
branch: fix/rs-701-ai-keys-reddit
pr: "#1364"
version: 1.511.9
related: []
---

## Ask

> /code-review review all dev to main changes.
>
> fan out agents to review all updated code in the past week, afterword. Pls create an detailed implementation plan for fixing them.

Then: "yes. Go ahead and start the implementation." and "Once you rsolved all issues. Pls releae to prod." 

## Context

Found in the 2026-12-06 review; plan lane F2 in
`docs/review-2026-12-06/PLAN.md`, which lists files, steps and what "done"
means. Finding ids: WA-1, WA-6, WA-7, WA-2, WA-4, WA-5, WA-3 (evidence in `docs/review-2026-12-06/verdicts/`).

## Acceptance criteria

- [ ] Every step of lane F2 in `PLAN.md` is done, or the deviation is recorded here.
- [ ] Each finding listed above has a test that fails before the fix and passes after.

## Out of scope

The other lanes of the plan.
