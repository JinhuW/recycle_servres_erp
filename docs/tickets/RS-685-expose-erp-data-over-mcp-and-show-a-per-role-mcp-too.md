---
id: RS-685
title: Expose ERP data over MCP and show a per-role MCP tool reference in Settings
type: story
status: done
priority: P2
created: 2026-12-05
reporter: jinhu
branch: feat/mcp-erp-read-tools
pr: "#1345, #1347"
version: 1.511.0
related: []
---

## Ask

> Anyalysis all endpoint for manager to turn into an MCP endpoint.
>
> I would i can allow an agent to access all my data in the erp and help me make better decisions or informayion query.

> 1. While you are creating the MCP capacities, Please create an doc based on permission in the setting pages.
>
> for example. Manager only MCP endpoint you only list manager only doc.
> same as purchasers.

## Context

`/api/mcp` already serves Claude and ChatGPT connectors over OAuth, with
per-tool scopes, but its 13 tools only read market values, sell orders and the
WeChat report. Purchase orders, inventory, accounting, banking and the
dashboard, the data an owner asks about most, are out of reach. The analysis
of all ~400 routes (`docs/erp-mcp-expansion-plan.md`) found that profit, cost
and commission are computed in route SQL. A tool with its own SQL would
disagree with the UI, so new tools call the UI's own GET handlers in-process,
as the connector's user.

Nobody can see which tools a connector gets without connecting one, so
Settings ▸ Connectors now lists them. The list is built from the same registry
the server enforces, so each viewer sees only the tools their role can grant.

## Acceptance criteria

- [x] New manager-only scopes `finance:read`, `po:read`, `inventory:read`; a
      purchaser's consent drops them.
- [x] Their tools return the same JSON the matching UI route returns for that
      user (dashboard, accounting, bank and internal transactions, FX,
      purchase orders, inbound packages, inventory, reference data).
- [x] List tools return the full list, following the route's cursor, up to a
      size cap that is stated in the result when hit.
- [x] Bridged calls are GET-only and limited to a fixed registry; a request
      from the network cannot borrow the bridge's identity.
- [x] Settings ▸ Connectors shows an MCP tool reference grouped by scope. A
      manager sees every tool; a purchaser sees only the market-price tools;
      the eBay role sees none.

## Out of scope

Customer, supplier, after-sales, leads and ops tools (next PR, same registry);
a read-only SQL tool; write tools.

## Notes

Plan: route bridge (`apps/backend/src/mcp/bridge.ts`) keyed on a
`WeakMap<Request, User>` that `authMiddleware` checks first. A self-registered
connector keeps the scopes it registered with, so the Claude.ai connector has
to be removed and re-added to pick up the new scopes.

### Part 2 (v1.511.0)

Plan: `docs/superpowers/plans/2026-12-05-mcp-full-coverage.md`, carried out by
four agents in parallel. It added `crm:read`, `leads:read` and `ops:read` (32
bridged tools) and the opt-in `erp:sql` (two tools on its own `mcp_reader`
login). Write tools are still out of scope and need the owner's sign-off per
tool.
