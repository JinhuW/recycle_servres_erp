---
id: RS-696
title: Market eBay price matches the wrong part
type: bug
status: done
priority: P2
created: 2026-12-06
reporter: jinhu
branch: fix/rs-695-ebay-live-listings
pr: "#1365"
version: 1.511.8
related: []
---

## Ask

> /code-review review all dev to main changes.
>
> fan out agents to review all updated code in the past week, afterword. Pls create an detailed implementation plan for fixing them.

Then: "yes. Go ahead and start the implementation." and "Once you rsolved all issues. Pls releae to prod." 

## Context

Found in the 2026-12-06 review; plan lane C2 in
`docs/review-2026-12-06/PLAN.md`, which lists files, steps and what "done"
means. Finding ids: WE-1, WE-2, WE-3, SW3-1, CV-4, CV-6 (evidence in `docs/review-2026-12-06/verdicts/`).

## Acceptance criteria

- [ ] Every step of lane C2 in `PLAN.md` is done, or the deviation is recorded here.
- [ ] Each finding listed above has a test that fails before the fix and passes after.

## Out of scope

The other lanes of the plan.
