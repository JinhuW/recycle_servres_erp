---
id: RS-654
title: "Follow-ups: per-IP limit on unpark, no action cards for the eBay desk, action board rollback and filter"
type: bug
status: done
priority: P3
created: 2026-11-29
reporter: jinhu
branch: fix/fleet-unpark-limit-action-board
pr: 1288
version: 1.492.3
related: [RS-584, RS-596]
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

Review findings OP-6, OP-7 and OP-8. Unpark never rechecks
`max_accounts_per_proxy`, so park, add another, unpark puts one account too
many on an exit IP. An action card can be assigned to an `ebay`-role user, who
cannot open the board. A failed drag restores a snapshot taken before an
earlier drag that succeeded, and a card created or reassigned outside the
board's assignee filter stays on screen.

## Acceptance criteria

- [x] Unparking onto an exit IP that already carries the limit answers 409 `proxy_full` and leaves the slot parked.
- [x] Two parallel adds on two ports that share an exit IP, with one seat left, admit exactly one (regression test; already true).
- [x] Creating a card for, or reassigning one to, an eBay-desk user answers 400; the assignee pickers do not list them.
- [x] After a failed move only that card goes back, and the board is read again from the server.
- [x] A card that does not match the assignee filter is not shown after a local create or edit.

## Out of scope

Reassigning cards an eBay-desk user already holds (the plan's section 8 has
the query to find them).

## Notes

No migration. Unpark is a manager's decision to let a worker claim the
account; refusing it starts nothing. The review's other half of OP-6, two
parallel adds on two ports of one exit IP both landing, was not a bug: the
add route has taken the fleet-wide engine lock since RS-507. A test now guards
it. Plan: docs/review-2026-11-29/plans/WP4-WP5-pool-printer-po.md, section D.
