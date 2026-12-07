# Batch V14: gap-sweep candidates

## SW1-1  apps/backend/src/mcp/tools/sql.ts:44-62 (erp_sql_query description), :80 (get_erp_schema description); routes/orders/detail.ts:94; services/sellOrderStatus.ts:485-492; mcp/tools/bridged.ts ~164 (get_purchase_order)
Claim (unreleased cc676439 + 0f500a34): after RS-688, get_purchase_order returns bought qty (COALESCE(qty_purchased, qty)), but erp_sql_query reads raw order_lines.qty (stock left; a sold-out line keeps its last sale's size with status 'Sold'). Nothing tells the model (description covers money only; order_lines has no column comments; the "docs/DATABASE.md" pointer is unreachable for the model). Agents' SUM(qty) over a PO or a part disagrees with the PO page / get_purchase_order; stock counts include sold-out lines.
Proposed fix: add a qty note to the description; COMMENT ON COLUMN in a migration.

## SW1-2  apps/backend/migrations/0296_mcp_reader_role.sql:174-176, 238-240, 253; deploy/railway-sync/sync.sh ~130; docs/DATABASE.md ~2674/~2686; docs/tickets/RS-586*
Claim: mcp_reader_grants() hard-codes retired seller tables (fb_ads, fb_threads, fb_agent_* ...) and fleet_slots columns (role, agent_on, agent_profile_id, home_cities) that a planned migration (RS-586, backlog) will drop; plpgsql bodies aren't dependency-tracked, the grant block catches only insufficient_privilege, so after the drop every call fails (42P01/42703); sync.sh hides the error (>/dev/null) and dev's erp:sql then reports "holds no grants". Latent until RS-586 ships. Judge whether this is a real defect now (nit) or speculative.

## SW1-3  apps/backend/src/mcp/tools/bridgedCrm.ts:54-55 vs routes/suppliers.ts:215-238
Claim: list_suppliers description says `counts` covers every non-archived supplier "whatever the filters", but the route computes counts after the status and q filters (only follow/health are excluded) -> an agent reports filtered counts as book-wide totals; status:'archived' gives all-zero counts.

## SW1-4  CHANGELOG.md:28 (v1.511.0 section) vs routes/webSubmissions.ts ~81 and mcp/tools/bridgedCrm.ts ~144 (list_web_submissions/get_web_submission)
Claim: the release note says "The website forms' spam trap fields" are left out of what the MCP tools return, but the route returns `honeypot` and both tools pass it through (the description even advertises it).

## SW2-1  deploy/railway-sync/scrub.sql:72-80 vs apps/backend/src/ai/keys.ts ~233-234, ~78-79; ai/index.ts ~36
Claim (pre-existing, RS-612): scrub truncates ai_provider_keys ("Dev runs on its own env keys") but leaves workspace_settings.ai_env_imported, so dev's boot skips the env import and aiKeys() (table only) is empty -> every AI feature on dev refused (NODE_ENV=production) until keys are pasted, which the next sync wipes. Contrast the Telegram block which resets its import marker. Depends on whether dev's Railway env still has AI key vars (unknown).

## SW3-1  apps/backend/src/routes/market.ts:~490-505; lib/market.ts ~139-141, ~171, ~184; apps/frontend/src/pages/desktop/DesktopMarket.tsx ~524, ~674-676
Claim (a4d68238, RS-684): POST /api/market/:id/ebay-refresh re-reads the row via marketValueSelect(..., sql`FALSE`) as salesFilter, so internal_sales is empty and the reply's internalSales is {avgPrice:null, samples:0}; the page replaces the whole row with the reply, so the expanded row's internal-sales price/sample count disappears until the list reloads.
