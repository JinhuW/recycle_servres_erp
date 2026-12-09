---
id: RS-710
title: Client error reports drop the JS stack from the Railway log line
type: bug
status: in-review
priority: P2
created: 2026-12-04
reporter: jinhu
branch: fix/client-error-stack-in-log
pr: https://github.com/JinhuW/recycle_servres_erp/pull/1340
version: 1.516.1
related: []
---

## Ask

Filed by the nightly Railway inspection routine (2026-12-04), from this
`backend` log line (production, deployment `8da92d14`, v1.501.0):

> 2026-12-03T14:06:02 warn Cannot read properties of undefined (reading 'some')
> {"kind":"client-error","failureKind":"render","href":"https://inventory.recycleservers.com/#/fleet",
> "componentStack":"at $l (https://inventory.recycleservers.com/assets/FleetPage-J_EVW1CK.js:3:15912)\n    at Ca (https://inventory.recycleservers.com/assets/FleetPage-J_EVW1CK.js:8:38328)\n ..."}

## Context

The Fleet page crashed in a manager's browser while the coordinator was
answering 502. The ErrorBoundary sent `error.stack` with the report, but
`routes/clientErrors.ts` puts the stack only in the JSONL error sink, and that
sink never runs on Railway (`ERROR_LOG_DIR` is unset there). The log line kept
just the component stack. Mapped through a rebuilt v1.501.0 sourcemap, that
names the component (`FleetAccountsTab`) but not the line that threw, so the
crash can't be located from the log.

## Acceptance criteria

- [x] A client error report with a `stack` carries it, capped at 4096
      characters, on the `client error` log line.
- [x] A report without a stack logs as before.

## Out of scope

The Fleet page crash itself: one occurrence, on a build five releases old, with
no throw site. It can be fixed once a report carrying the stack shows where.
