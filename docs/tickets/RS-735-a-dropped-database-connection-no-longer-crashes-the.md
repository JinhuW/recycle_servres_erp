---
id: RS-735
title: A dropped database connection no longer crashes the backend
type: bug
status: in-review
priority: P1
created: 2026-12-19
reporter: jinhu
branch: fix/log-review-fixes
pr: 1417
version: 1.527.1
related: []
---

## Ask

> Pls review the system issue that merged in the past 2 weeks and assoicated with the railway logs. 
> Fan out agents to work on it in multiple subagents.

Offered the fixes the review found, this one among them:

> go ahead.

## Context

Found by the 2026-12-19 review of two weeks of merges against the Railway logs.

Dev exited twice with `TypeError: Cannot read properties of null (reading
'write')` (2026-12-12 14:48 and 2026-12-14 00:46 UTC) when Postgres restarted.
postgres.js 3.4.9 writes the ROLLBACK of a dropped transaction from a
`setImmediate`, to a socket its close handler has already set to null. No
caller can catch it. Production runs the same version.

## Acceptance criteria

- [x] A connection closed mid-transaction rejects the caller with `CONNECTION_CLOSED` and the process stays up
- [x] The next query reconnects
- [x] The backend and the Reddit tracker both install the patched driver, in their images too

## Out of scope

postgres.js 4, a major version. The backend giving up after about 5 minutes
without a database at boot.

## Notes

- `tests/db-connection-drop.test.ts` runs a child process against a fake
  Postgres, since the failure is a process exit.
