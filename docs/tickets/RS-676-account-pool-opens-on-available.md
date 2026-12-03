---
id: RS-676
title: Account pool opens on Available
type: story
status: in-review
priority: P3
created: 2026-12-03
reporter: jinhu
branch: fix/account-pool-default-available
pr: 1325
version: 1.502.2
related: []
---

## Ask

> [Account pool tab: Available 4 · Taken 0 · In fleet 9 · Needs attention 36 · Retired 125]
> It should alwasy show the available one filter by default.

## Context

Since v1.502.0 (RS-674) a manager landed on the Healthy chip, the fleet
accounts at work. The pool tab is where accounts get handed out, so the
accounts still free are what a manager comes to it for.

## Acceptance criteria

- [x] A manager opening the Account pool tab lands on the Available filter.
- [x] A second click on Available, or Clear filters, still shows every
      account; the Healthy chip still filters when clicked.

## Out of scope

Purchasers, who have no table to filter.
