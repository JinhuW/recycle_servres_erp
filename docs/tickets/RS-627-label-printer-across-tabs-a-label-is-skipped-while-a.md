---
id: RS-627
title: Label printer across tabs: a label is skipped while another tab prints, and a dead owner tab stalls the rest
type: bug
status: done
priority: P1
created: 2026-11-29
reporter: jinhu
branch: fix/label-printer-tabs
pr: 1281
version: 1.489.2
related: [RS-617]
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

Review findings OP-1 and OP-4. RS-617 lets one tab own the Bluetooth printer
and the others print through it. The owner's state reads `printing` while it
runs any tab's job, and `useLabelPrint` sends only when the state is exactly
`on`, so a label asked for in that window is dropped (auto-print) or sent to
the print dialog. Separately, a follower's request to an owner that no longer
answers never settles, which blocks that tab's whole label queue, and in
default Chrome (no `getDevices`) the follower never learns the owner is gone.

## Acceptance criteria

- [x] A label asked for in either tab while the other tab's label prints is printed after it, complete.
- [x] When the owner tab closes or crashes, a following tab shows the printer as off at once, its waiting labels fail with a toast, and Connect works, with or without `getDevices`.
- [x] When the owner holds the printer but stops answering, the follower gives up within 20 s, shows the printer as off, and Connect takes the printer over.
- [x] A request that reaches an owner more than 10 s late is refused, not printed.

## Out of scope

A GATT write that never settles inside the owner tab. Label overflow and the
duplicate print after Undo (RS-576 follow-ups).

## Notes

Frontend only. Plan: docs/review-2026-11-29/plans/WP4-WP5-pool-printer-po.md, section B.

The criteria are covered by module-level tests with a fake lock manager and
channel (`apps/frontend/src/lib/labelPrinter.test.ts`); the frontend has no DOM
test environment and no test can reach a real printer. The two-tab check with
the office printer is in the PR body and is the owner's to run.
