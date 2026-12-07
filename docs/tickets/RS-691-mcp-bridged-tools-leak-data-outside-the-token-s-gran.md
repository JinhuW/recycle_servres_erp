---
id: RS-691
title: MCP bridged tools leak data outside the token's granted scopes
type: bug
status: done
priority: P1
created: 2026-12-06
reporter: jinhu
branch: fix/rs-691-mcp-scope-containment
pr: "#1372"
version: 1.512.3
related: [RS-685, RS-687, RS-688]
---

## Ask

> /code-review review all dev to main changes.
>
> fan out agents to review all updated code in the past week, afterword. Pls create an detailed implementation plan for fixing them.

Then, on the plan: "yes. Go ahead and start the implementation." 

## Context

Bridged MCP tools return money data (ledger entries, PO costs, commission, supplier spend, lot sell orders) to tokens that were not granted finance:read, po:read or sellorder:read, and several tools mis-handle paths, dates and truncation.

Found in the 2026-12-06 review; plan lane A3 in
`docs/review-2026-12-06/PLAN.md`. Finding ids: MCP-SCOPE, DE-4, MCP-SEG, DE-5, CV-5, SW1-3, WM-2, WM-3, WM-4 (evidence in
`docs/review-2026-12-06/verdicts/`).

## Acceptance criteria

- [ ] An ops:read-only token sees no acct/po activity and no money fields in the home summary.
- [ ] list_transfer_orders {} includes received transfers; a bad status is rejected.
- [ ] segment('..') throws; bridgeGet refuses a URL whose path differs from the one built.
- [ ] since='last week' gets a clear error.
- [ ] A sell order created at 18:30 MST lands on its Denver day.

## Out of scope

The other lanes of the plan.
