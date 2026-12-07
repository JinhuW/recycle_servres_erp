# Batch V03: MCP tool correctness (apps/backend/src/mcp/tools/*)
Context: bridged tools call internal GET routes as the user via bridgeGet/bridgeList (apps/backend/src/mcp/bridge.ts). v1.508 tools (0b1a79e5, on main) in bridged.ts; v1.504 sellOrders.ts (54bab2e2); unreleased v1.511 (cc676439) bridgedCrm/Leads/Ops/Sales.ts.

## DE-4  apps/backend/src/mcp/tools/bridgedOps.ts:86-91 with apps/backend/src/routes/activity.ts:60,74
Claim: list_activity passes `since` through unchecked; the route casts `${since}::timestamptz`; any unparsable value (e.g. 'last week') raises a Postgres error -> app.onError -> 500 'Internal error' -> the tool returns "Internal error (HTTP 500)" (nothing the model can fix) and an error-log entry per call. The same tool validates `actor` against UUID_RE for the analogous ::uuid cast.
Proposed fix: validate since in the tool (ISO date/time) or make the route answer 400.

## DE-5  apps/backend/src/mcp/bridge.ts:68-70; apps/backend/src/index.ts ~87-91 (request-id middleware); lib/log.ts ~54; oauth/guard.ts ~61; mcp/server.ts ~194
Claim: bridged reads can't be attributed to the connector: the bridged Request re-enters the app through the request-id middleware, which starts a fresh log context with only {requestId}, so the GET's request log line lacks oauthClientId and tool name; a successful tools/call logs nothing but a metric. The plan (docs/erp-mcp-expansion-plan.md ~136-139) required an audit line (clientId, userId, tool, path). erp_sql_query does log clientId.
Proposed fix: log {clientId, userId, tool, path} per bridged call or carry parent context into bridge requests.

## WM-2  apps/backend/src/mcp/tools/sellOrders.ts:200-201
Claim: list_sell_orders from/to compare timestamptz created_at with `${from}::date`, i.e. midnight in the DB session TimeZone (UTC on Railway; db.ts sets only timeouts), not the Denver business day used elsewhere (lib/reporting-window.ts; packages/shared/src/reporting.ts REPORTING_TZ='America/Denver'; get_dashboard says "Days are Denver business days"). Orders created 17:00-24:00 Denver land on the next day.
Proposed fix: bound with (date::timestamp AT TIME ZONE REPORTING_TZ).

## WM-3  apps/backend/src/mcp/tools/bridged.ts:247-250 with apps/backend/src/routes/inventory.ts:867-871
Claim: list_transfer_orders' description appends PAGING_NOTE ("Returns the COMPLETE list"), but it passes `status` straight to /api/inventory/transfer-orders, which defaults to 'pending' and maps any unknown value to Pending; the tool's status param is free text (no enum). So "list every transfer" returns only Pending ones with complete:true.
Proposed fix: enum pending|received|all, default all (or say so), reject unknown values.

## WM-4  apps/backend/src/mcp/tools/bridged.ts:236-240, 219-234, 184-188 with routes/inventory.ts ~846-848 (LIMIT 200), ~974/~1135 (GROUP_CAP 200), routes/packages.ts ~91-99
Claim: tools using r.get (not r.list) silently truncate or over-return: get_part_history says "Every inventory event for one part number" but the route returns the 200 newest with no flag; list_inventory_products returns at most 200 groups; list_inbound_packages ("Packages on their way in") returns every package ever, all statuses, unpaged and outside the bridge's MAX_RESULT_CHARS cap.
Proposed fix: page via r.list or report complete:false; filter packages to in-transit statuses.

## CV-5  apps/backend/src/mcp/tools/bridgedOps.ts:132-146
Claim: get_fleet_stats re-validates funnelDays (<=92), days (<=365) and pilot regex with copied constants "because the bridge drops `detail`", but the same commit changed bridgeGet (bridge.ts:73-76) to pass `detail` through. The duplicated limits will drift from fleet/tasks.ts MAX_FUNNEL_DAYS, fleet/stateEvents.ts MAX_LOSS_DAYS, fleet/workers.ts PILOT_ID (raise one and the tool still refuses). Root AGENTS.md Style: "Don't add fallbacks, error handlers, or feature flags for scenarios that can't happen. Validate at boundaries; trust internal code." Stale comment.
Proposed fix: remove the tool-side checks and comment, or import the constants.
