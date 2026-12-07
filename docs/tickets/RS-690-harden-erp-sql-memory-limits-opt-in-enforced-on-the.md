---
id: RS-690
title: Harden erp:sql: memory limits, opt-in enforced on the server, no fleet fingerprints
type: bug
status: done
priority: P1
created: 2026-12-06
reporter: jinhu
branch: fix/rs-690-erp-sql-hardening
pr: "#1370"
version: 1.512.1
related: [RS-685, RS-687, RS-688]
---

## Ask

> /code-review review all dev to main changes.
>
> fan out agents to review all updated code in the past week, afterword. Pls create an detailed implementation plan for fixing them.

Then, on the plan: "yes. Go ahead and start the implementation." 

## Context

erp:sql (RS-685, unreleased) buffers whole results in Node, lets one query exhaust a Postgres backend, grants fleet_slots.device (account fingerprints), and its opt-in is enforced only by the new consent page.

Found in the 2026-12-06 review; plan lane A2 in
`docs/review-2026-12-06/PLAN.md`. Finding ids: SQL-A, SQL-B, SQL-C, SQL-D, OAUTH-A, WM-5, DE-6, SW1-1, SW1-2, SW1-4 (evidence in
`docs/review-2026-12-06/verdicts/`).

## Acceptance criteria

- [ ] SELECT device FROM fleet_slots as mcp_reader is permission denied.
- [ ] SHOW temp_file_limit as mcp_reader is 256MB and set_config on it is refused.
- [ ] A 5 MB row is truncated or refused and the payload stays at most 1 MB; json_agg/array_agg/repeat are refused with a clear message.
- [ ] Consent {req} and {req, scopes:[...,'erp:sql']} don't grant erp:sql; with optIn they do.
- [ ] A service token's tools/list contains no bridged tools.

## Out of scope

The other lanes of the plan.
