# Batch V02: MCP / OAuth access control
Context: MCP server apps/backend/src/mcp/server.ts; tools in apps/backend/src/mcp/tools/*.ts; bridged tools call internal GET routes as the connector's user via apps/backend/src/mcp/bridge.ts; OAuth in apps/backend/src/oauth/*.ts; consent page apps/frontend/src/pages/Authorize.tsx; scopes in apps/backend/src/types.ts OAUTH_SCOPES and apps/frontend/src/lib/connectorScopes.ts; i18n consent texts in apps/frontend/src/lib/i18n.tsx (~1600-1650). Unreleased commit cc676439 (RS-685 v1.511.0) added crm:read, leads:read, ops:read, erp:sql (migrations 0295, 0296). Earlier 0b1a79e5 (RS-685 v1.508.0, on main) added finance:read, po:read, inventory:read (migration 0293).

## OAUTH-A  apps/backend/src/oauth/server.ts:393 (also :220, :311, :360; Authorize.tsx ~51/~82 OPT_IN_SCOPES; apps/frontend/src/sw.ts; vite.config.ts registerType; lib/shellPaths.ts)
Claim: erp:sql is meant to be opt-in (never granted by just clicking Approve), but only the NEW Authorize.tsx enforces it (OPT_IN_SCOPES filter when setting the initial ticks). The server grants whatever the consent POST lists, or everything parked if the body has no `scopes`. DCR now gives every client that names no scope erp:sql (DCR_SCOPES derived from OAUTH_SCOPES). The old (v1.509) consent page pre-ticks every requested scope; the PWA service worker serves the precached old shell for /authorize until the user accepts the update prompt; also between backend deploy (Railway) and frontend deploy (Cloudflare Worker) skew. So a manager approving on a stale page grants raw SQL by default.
Proposed fix: enforce opt-in server-side (drop opt-in scopes unless an explicit opt-in field from the new page is present; treat absent scopes as all-but-opt-in).

## MCP-SCOPE  apps/backend/src/mcp/tools/bridged.ts:208-216 & :88-90; apps/backend/src/mcp/tools/bridgedOps.ts:69-91; apps/backend/src/mcp/tools/bridgedCrm.ts:93-98
Claim: per-domain scopes don't contain their data, so a manager who unticks a scope on the consent screen still leaks it through another tool:
(a) inventory:read get_inventory_item also fetches /api/inventory/:id/sell-orders (customer_name, unit_price; routes/inventory.ts ~1328) and /ebay-listings; inventory list rows carry eBay links;
(b) finance:read get_accounting_for_record/get_payments_for_record accept kind sell_order / after_sales (customer name, totals; routes/accounting.ts ~349); list_bank_transactions rows carry sellOrderId/sellOrderTotal;
(c) ops:read list_activity pages the audit feed including area `acct` (accounting entries with amountCny, routes/activity.ts ~165) and `po` (order_events diffs of total_cost, unit_cost, commission_rate; lib/orderAudit.ts META_FIELDS), and get_home_summary returns commission owed, unlinked bank totals, cashFlow (routes/home.ts ~267-277);
(d) crm:read get_supplier returns supplier POs with total_cost and spend; list_suppliers spendTotal.
Consent texts (i18n.tsx) promise e.g. ops:read = activity log/home summary/fleet stats "No changes", inventory:read = lots, history, transfers, reference lists. Design doc docs/erp-mcp-expansion-plan.md says scopes exist to keep finance away from a connector.
Proposed fix: pass granted scopes into BridgedTool.run and filter (areas per scope, omit money fields) or document in consent text.

## SQL-A  apps/backend/migrations/0296_mcp_reader_role.sql:237-241
Claim: the fleet_slots column grant includes `device`, a JSON holding each account's anti-detect fingerprint (cloak_seed, cloak_gpu, browser_engine, pinned profile) written by apps/backend/src/fleet/workers.ts (~397-424, ~701). The same migration says fb_pool_accounts' anti-detect profile (cloak_*, profile_*) and fleet_pilot_enrollments.seed must never be granted. So `SELECT device->>'cloak_seed' FROM fleet_slots` via erp_sql_query returns every seed (and the rows go to the AI provider).
Proposed fix: drop `device` from the grant (or a view with non-identifying keys).

## SQL-B  apps/backend/src/mcp/tools/sql.ts:339 and :354-361
Claim: erp_sql_query loads the entire result into the Node process (`await tx.unsafe(...).values()`) before the 1 MB MAX_RESULT_CHARS check, and that check always admits the first row whatever its size. LIMIT 2001 bounds rows, not bytes. `SELECT repeat('x', 250000000) FROM generate_series(1,2001)` passes checkQuery (repeat/generate_series not denied) and can exhaust the Node heap within the 10 s timeout -> the whole ERP backend process dies (one container runs everything). Pool max 2 doubles it. A prompt-injected model could be steered to do this (buyers write fb_chat_messages; public writes web_submissions, both readable).
Proposed fix: stream with a cursor and stop at the byte budget; cap row size server-side (e.g. octet_length on to_jsonb(q)::text) before transfer.

## SQL-C  apps/backend/migrations/0296_mcp_reader_role.sql:137-144
Claim: the only resource guard on mcp_reader is statement_timeout=10s. No temp_file_limit, no work_mem cap; aggregates like array_agg/jsonb_agg grow memory regardless of work_mem; set-returning functions spill to temp files. A query can fill temp disk or OOM a Postgres backend (postmaster then resets all connections) on the PROD database within 10 s.
Proposed fix: ALTER ROLE mcp_reader SET temp_file_limit (superuser-only GUC so the role can't lift it) and a small work_mem; consider denying heavy functions or using a replica.

## SQL-D  apps/backend/src/mcp/tools/sql.ts:440
Claim: the audit log ("the one audit trail of what was read") stores only args.sql.slice(0, 4000) while MAX_QUERY_CHARS = 20000 queries run; padding hides what was read.
Proposed fix: log the full accepted query.

## MCP-SEG  apps/backend/src/mcp/bridge.ts:31-38,64
Claim: segment() accepts '.' and '..' (SEGMENT_RE /^[A-Za-z0-9_.-]{1,100}$/), and `new URL(...)` resolves dot segments, so a model-supplied id can redirect a bridged GET to a different path than the tool's template (e.g. /api/fb-chat/threads/../messages -> /api/fb-chat/messages; /api/orders/../events -> /api/events). Today all such targets 404 or stay in the same scope (claimed latent). apps/backend/AGENTS.md says bridged tools reach "only paths a registry entry names".
Proposed fix: reject '.'/'..' and assert the resolved pathname keeps the template prefix.

## WM-5  apps/backend/migrations/0293_oauth_erp_read_scopes.sql:9-15 (and 0295)
Claim: the backfill that adds new scopes to existing clients is meant for DCR connectors that registered without naming scopes, but its predicate (`'sellorder:read' = ANY(scopes) AND 'authorization_code' = ANY(grant_types)`) also widens connectors a manager minted by hand with a narrow scope set (created_by set, oauth/server.ts ~843) and DCR clients that asked for a narrow set. At the next authorization without a scope param, /oauth/authorize requests all client scopes (server.ts ~309-312) and the consent page pre-ticks them (except opt-in).
Proposed fix: restrict backfill to created_by IS NULL clients that held the full DCR default set.

## DE-6  apps/backend/src/mcp/server.ts:173-176 & :82; bridge.ts:42-44; DesktopSettingsConnectors.tsx ~45-48/~492; oauth/server.ts ~822-825
Claim: a service-client (client_credentials) token sees every bridged tool its scopes cover in tools/list, but every call fails in loadBridgeUser ("a service-client token has none"). The service-client form now offers crm:read, leads:read, ops:read (all bridged). Contradicts server.ts comment "a token only ever sees and invokes the tools its scopes permit" and the plan "A client_credentials token gets no bridged tools".
Proposed fix: hide bridged tools from tools/list when ctx.userId is null; keep user-only scopes off the service-client form.
