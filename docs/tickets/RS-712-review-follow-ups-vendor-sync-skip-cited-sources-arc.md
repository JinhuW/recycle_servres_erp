---
id: RS-712
title: Review follow-ups: vendor sync skip, cited sources, Archive refresh
type: bug
status: done
priority: P3
created: 2026-12-06
reporter: jinhu
branch: fix/rs-704-review-followups
pr: "#1373"
version: 1.512.4
related: []
---

## Ask

> go ahead and fix all remaing

## Context

Items the 2026-12-06 review lanes left open: the vendor sync still stopped at a
subreddit rejected by name (RS-701), PO review kept source URLs Claude never
fetched (RS-702), and a card reopened from the Archive stayed in its table
(RS-694). Plan: `docs/review-2026-12-06/PLAN.md`.

## Acceptance criteria

- [x] A subreddit the monitor rejects by name is marked refused and the rest still sync.
- [x] PO review drops cited URLs the web search never returned.
- [x] A card moved out of Done from the Archive leaves the table at once.

## Out of scope

—
