# ERP MCP expansion: every manager endpoint, analysed

*As of 2026-12-05, against `origin/main` b12c07e8.*

Goal: let an agent (Claude, ChatGPT, Claude Code) read **all** of the ERP's
business data as a manager, so it can answer questions ("what did we make on
DDR4 last month?", "which POs are stuck?", "who owes us money?") and help make
decisions. Writes come later, one at a time.

## 1. What exists today

The MCP server is already built and in production. Nothing in the transport or
the auth needs to change.

| Piece | Where | State |
| --- | --- | --- |
| JSON-RPC endpoint `POST /api/mcp` | `apps/backend/src/mcp/server.ts` | Done. Protocol 2025-06-18, no SSE, errors returned as `isError` results |
| OAuth 2.1 + PKCE + DCR, Ed25519 JWS, 15-min tokens | `apps/backend/src/oauth/*` | Done |
| Per-tool scope gate (`TOOLS` registry) | `mcp/server.ts` | Done. It filters both `tools/list` and `tools/call` |
| Role ceiling | `oauth/tokens.ts` `restrictScopesToRole` | Done. A manager may grant any scope. Other roles keep only `NON_MANAGER_SCOPES` (an allowlist), so **any new scope is manager-only by default** |
| Metrics, logging | `mcpToolCallsTotal`, `mcpLog` | Done |

The 13 tools that ship today:

| Scope | Tools |
| --- | --- |
| `market:read` / `market:write` | `list_market_values`, `get_market_value`, `set_market_price` |
| `sellorder:read` / `sellorder:write` | `search_sellable_inventory`, `list_sell_orders`, `get_sell_order`, `create_sell_order_draft` |
| `wechat:read` | `wechat_list_report_days`, `wechat_get_market_day`, `wechat_market_movers`, `wechat_get_line_history`, `wechat_get_line_posts`, `wechat_get_activity` |

These cover about 3 of the ERP's ~25 business areas. Purchase orders,
inventory, accounting, banking, customers, suppliers, after-sales, eBay, leads,
actions and the dashboard have no tools.

## 2. The endpoint inventory

`apps/backend/src/routes/**` has **~400 routes across 57 files**: 158 GET, 157
POST, 30 PUT, 23 PATCH and 30 DELETE. A manager can call nearly all of them:
`manager` is the top role, and 113 `role !== 'manager'` checks plus 53
`requireManager`/`managerOnly` gates let only managers in.

The GETs, grouped by what an agent would do with them:

### A. Business data, to expose (tier 1, the core of this plan)

| Domain | Endpoints (`GET`) | Useful filters already supported |
| --- | --- | --- |
| **Dashboard / KPIs** | `/api/dashboard`, `/api/home` | `range`, `from`, `to`, `bucket`, `lb` (leaderboard metric) |
| **Purchase orders** | `/api/orders`, `/api/orders/:id`, `/:id/events`, `/:id/checks`, `/:id/sell-order-prices`, `/:id/ai-review`, `/:id/spreadsheet` | `status`, `category`, `mine`, `includeArchived`, `sort`, `cursor`, `limit` |
| **Inventory** | `/api/inventory`, `/inventory/data`, `/inventory/products`, `/inventory/:id`, `/:id/sell-orders`, `/:id/ebay-listings`, `/inventory/events/all`, `/events/by-part`, `/inventory/transfer-orders` | `q`, `category`, `status`, `warehouse`, `partNumber`, `age`, `purchaser`, `includeSold`, `groupBy`, `view`, `sort`, `ebay` |
| **Sell orders** (partly covered) | `/api/sell-orders`, `/stats`, `/sellable`, `/:id`, `/:id/events`, `/:id/packing-list`, `/:id/price-template`, `/:id/pack` | `status`, `q`, `warehouse`, `groupBy`, `includeArchived` |
| **Customers** | `/api/customers` | `q`, `status` |
| **Suppliers** | `/api/suppliers`, `/suppliers/:id`, `/suppliers/suggestions` | `q`, `status`, `health`, `follow` |
| **After-sales (RMA)** | `/api/after-sales`, `/summary`, `/:id`, `/by-order/:sellOrderId` | `q`, `status` |
| **Accounting** | `/api/accounting/summary`, `/entries`, `/entries/:id`, `/review`, `/review/count`, `/targets`, `/by-order/:id`, `/by-sell-order/:id`, `/by-after-sales/:id` | `from`, `to`, `kind`, `managerId`, `q`, `tab` |
| **Bank transactions** | `/api/bank-transactions`, `/stats`, `/by-order/:id`, `/by-sell-order/:id`, `/:id/suggestions`, `/:id/pair-candidates`, `/ignore-rules` | `status`, `direction`, `kind`, `hasMatch`, `assignee`, `source`, `dispute`, `settle`, `q` |
| **Internal transactions** | `/api/internal-transactions`, `/:id` | `q` |
| **FX** | `/api/workspace/fx-rates` | none |
| **Market** (covered) | `/api/market`, `/market/parts` | already in the `market:*` tools |
| **eBay** | `/api/ebay/listings`, `/listings/:id`, `/ebay/sales` | `q`, `status` |
| **Inbound packages** | `/api/packages`, `/inbound-counts`, `/lookup` | `code`, `mine` |
| **Actions (tasks)** | `/api/actions`, `/archive`, `/mine`, `/counts`, `/by-record`, `/:id` | `assignee`, `type`, `q` |
| **Activity / audit feed** | `/api/activity` | `area(s)`, `actor`, `action`, `since`, `q` |
| **Reference data** | `/api/lookups`, `/categories`, `/item-types`, `/warehouses`, `/members`, `/members/names`, `/workspace` | none |

### B. Sales leads and channels (tier 2, expose read-only)

| Domain | Endpoints | Notes |
| --- | --- | --- |
| Web submissions (ram4cash / homepage forms) | `/api/web-submissions`, `/count`, `/:id`, `/:id/messages` | Customer PII. Keep it manager-only, which a new scope already guarantees |
| Reddit leads | `/api/leads/reddit`, `/attention`, `/buyers`, `/buyers/:username`, `/:username` | |
| Reddit tracker matches | `/api/tracker/matches`, `/stats`, `/analytics` | Only the matches and stats. The tracker's settings and keys are excluded |
| Facebook chat hub | `/api/fb-chat/summary`, `/threads`, `/threads/:id/messages`, `/accounts` | Buyer conversations. Text only, no `/media` |
| WeChat market (covered) | `/api/wechat-market/*` | already in the `wechat:read` tools |

### C. Ops / infra (tier 3, the fleet-health questions only)

`/api/fleet/health`, `/fleet/stats/funnel`, `/stats/engine-loss`,
`/stats/cohorts`, `/api/facebook-pool/summary`, `/api/coordinator/stats/*`.
These are useful for "is the Facebook fleet healthy", and little else.

### D. Never expose

| Endpoint(s) | Why |
| --- | --- |
| `/api/tracker/secrets/*`, `/tracker/llm-keys`, `/api/ai/models`, `/ai/providers`, `/fb-chat/telegram/settings`, `/fb-chat/config`, `/wechat-market/settings`, `/tracker/settings/*`, `/api/ebay/connection`, `/ebay/oauth/*` | Secrets or connection credentials, sealed or not |
| `/api/facebook-pool/*` (accounts, proxies, ips, timeline), `/coordinator/workers/:id/logins`, `/coordinator/challenges/*` | Facebook account credentials, cookies, 2FA, proxies |
| `/api/coordinator/vnc/*`, `/fleet/vnc/*` | WebSocket remote desktop |
| `/api/fb-chat/push/*`, `/api/market/values` POST, `/api/public/*`, `/shippo` | Machine-to-machine surfaces with their own service scopes |
| `/api/fb-chat/media/:id`, `/challenges/:id/screenshot`, `/publicCatalog/:token/photos` | Binaries; not useful as tool text |
| `/api/auth/*`, `/api/me/*`, `/api/oauth/clients`, `/api/notifications`, `/client-errors`, `/client-timings`, `/catalog-link` | Session plumbing, not business data |

## 3. How to expose it: three options

| | **A. Hand-written tool per query** (today's pattern) | **B. Route bridge** (recommended for reads) | **C. Read-only SQL tool** |
| --- | --- | --- | --- |
| What | Each tool has its own SQL in `mcp/tools/*.ts`, like `list_sell_orders` | An MCP tool calls the existing Hono GET route in-process as the token's user and returns its JSON | One `erp_sql_query` tool runs `SELECT`s against a read-only Postgres role |
| Coverage | Only what we write | All ~60 tier-1/2 GETs in about a day | Everything in the ERP DB (120 tables) |
| Numbers match the UI? | Only if the SQL is copied exactly, and it drifts | **Yes, the same code path** | **No.** Profit, cost and commission live in route SQL (`lib/po-cost.ts` fee allocation, lot prices, Done-date windows in `dashboard.ts`). An agent writing its own SQL will get profit wrong |
| Maintenance | High: two copies of every query | Low: a new filter in the UI reaches the agent for free | Low, but the schema becomes a contract |
| Safety | Tight | Same as the UI (role checks run) | Needs a column denylist (`*_hash`, `*_enc`, OAuth tables, fb_pool) and a statement timeout |
| Tool-call ergonomics | Best: descriptions written for an LLM | Good, if each bridged tool gets a hand-written description and input schema | Good for ad-hoc analysis; poor for "what does profit mean here" |

**Recommendation: B for tier 1 and 2, then C as a guarded extra for ad-hoc
analytics.** Keep A for the existing tools, and for writes.

### Route bridge design (option B)

1. **Identity.** `authMiddleware` reads the `at` cookie and requires a live
   refresh-token family (`sessionLive`), which an MCP token does not have. Add
   one narrow, in-process-only path:
   - `mcp/bridge.ts` keeps a module-level `WeakMap<Request, User>`.
   - The bridge builds a `Request` for `GET /api/<path>?<query>`, records
     `bridgeUsers.set(req, user)` (the user loaded from `ctx.userId`, active and
     with the same `credential_version` check `bearerGuard` already did), and
     calls `app.fetch(req, env)`.
   - `authMiddleware` first checks `bridgeUsers.get(c.req.raw)`. A request that
     came off the network is never a key in that map, so this cannot be forged
     with a header, unlike a shared-secret header.
   - A `client_credentials` token (no `userId`) gets no bridged tools.
2. **GET only.** The bridge refuses any method other than GET, so the CSRF
   guard and every write path are out of reach no matter what the tool
   arguments say.
3. **Allowlist, not passthrough.** Each bridged tool is a registry entry:
   `{ name, scope, path template, allowed query keys, description, inputSchema }`.
   Path params are validated (`/^[A-Za-z0-9_-]+$/`) and URL-encoded. There is
   no generic `call_any_get(path)` tool: that would reach section D's
   endpoints.
4. **Response shaping.** Most list routes page with `cursor`/`limit`. Pass the
   `nextCursor` back and say so in the description ("call again with cursor to
   get more"). Cap each response at about 100 KB of JSON and truncate with a
   note, because a 2 MB inventory dump blows the agent's context.
5. **Circular import.** `index.ts` imports `mcp/server.ts`, so the bridge gets
   `app` through a setter (`setBridgeApp(app)`, called once at the bottom of
   `index.ts`). Don't import `index.ts` from `mcp/`.
6. **Observability.** Use the same `mcpToolCallsTotal{tool}`. Add an audit line
   (`clientId`, `userId`, tool, path) because this lets an external agent read
   finance data. The `activity` table is the natural home if it's wanted in the
   UI.

## 4. New scopes

Seven read scopes, all manager-only (none added to `NON_MANAGER_SCOPES`):

| Scope | Covers |
| --- | --- |
| `po:read` | purchase orders, checks, AI review, inbound packages |
| `inventory:read` | inventory, products, events, transfers, warehouses |
| `crm:read` | customers, suppliers, after-sales, web submissions |
| `finance:read` | dashboard, accounting, bank and internal transactions, FX |
| `leads:read` | reddit leads, tracker matches, fb-chat threads, eBay |
| `ops:read` | actions, activity feed, fleet stats |
| `erp:sql` | the read-only SQL tool (option C), granted separately |

Plus a shared reference-data set (lookups, categories, item types, members,
warehouses), visible under any of them. Update `Authorize.tsx` and
`DesktopSettingsConnectors.tsx` with labels and i18n keys for each, in both
`i18n.tsx` and `i18n.zh.ts`.

Alternative: one `erp:read` scope. That is simpler to grant, but it can't keep
finance away from a connector you only want for inventory. Per-domain scopes
cost little because the registry already keys on scope.

## 5. Proposed tool catalog (reads)

About 35 tools. That's within what Claude and ChatGPT handle well, with names
grouped by prefix.

| Tool | Scope | Backed by |
| --- | --- | --- |
| `get_dashboard` | finance:read | `GET /api/dashboard` (range/from/to/bucket/lb) |
| `get_home_summary` | ops:read | `GET /api/home` |
| `list_purchase_orders` | po:read | `GET /api/orders` |
| `get_purchase_order` | po:read | `GET /api/orders/:id` |
| `get_purchase_order_history` | po:read | `GET /api/orders/:id/events` |
| `get_purchase_order_checks` | po:read | `GET /api/orders/:id/checks` and `/sell-order-prices` |
| `get_purchase_order_ai_review` | po:read | `GET /api/orders/:id/ai-review` |
| `list_inbound_packages` | po:read | `GET /api/packages` and `/inbound-counts` |
| `search_inventory` | inventory:read | `GET /api/inventory` |
| `get_inventory_item` | inventory:read | `GET /api/inventory/:id`, `/sell-orders`, `/ebay-listings` |
| `list_inventory_products` | inventory:read | `GET /api/inventory/products` |
| `get_part_history` | inventory:read | `GET /api/inventory/events/by-part` |
| `list_inventory_events` | inventory:read | `GET /api/inventory/events/all` |
| `list_transfer_orders` | inventory:read | `GET /api/inventory/transfer-orders` |
| `get_sell_order_stats` | sellorder:read | `GET /api/sell-orders/stats` |
| `get_sell_order_history` | sellorder:read | `GET /api/sell-orders/:id/events` |
| `list_customers` | crm:read | `GET /api/customers` |
| `list_suppliers` / `get_supplier` | crm:read | `GET /api/suppliers`, `/:id` |
| `list_after_sales` / `get_after_sales` | crm:read | `GET /api/after-sales`, `/summary`, `/:id` |
| `list_web_submissions` / `get_web_submission` | crm:read | `GET /api/web-submissions`, `/:id`, `/:id/messages` |
| `get_accounting_summary` | finance:read | `GET /api/accounting/summary` |
| `list_accounting_entries` / `get_accounting_entry` | finance:read | `GET /api/accounting/entries`, `/:id` |
| `get_accounting_for_record` | finance:read | `/by-order`, `/by-sell-order`, `/by-after-sales` |
| `list_accounting_review_queue` | finance:read | `GET /api/accounting/review` |
| `list_bank_transactions` | finance:read | `GET /api/bank-transactions` |
| `get_bank_transaction_stats` | finance:read | `GET /api/bank-transactions/stats` |
| `get_payments_for_record` | finance:read | `/bank-transactions/by-order`, `/by-sell-order` |
| `list_internal_transactions` | finance:read | `GET /api/internal-transactions` |
| `get_fx_rates` | finance:read | `GET /api/workspace/fx-rates` |
| `list_ebay_listings` / `list_ebay_sales` | leads:read | `GET /api/ebay/listings`, `/sales` |
| `list_reddit_leads` / `get_reddit_lead` | leads:read | `GET /api/leads/reddit`, `/:username`, `/attention` |
| `list_tracker_matches` | leads:read | `GET /api/tracker/matches`, `/stats` |
| `list_fb_chat_threads` / `get_fb_chat_thread` | leads:read | `GET /api/fb-chat/threads`, `/:id/messages` |
| `list_actions` / `get_action` | ops:read | `GET /api/actions`, `/counts`, `/:id` |
| `list_activity` | ops:read | `GET /api/activity` |
| `get_fleet_stats` | ops:read | `GET /api/fleet/stats/*`, `/health` |
| `get_reference_data` | any | `/api/lookups`, `/categories`, `/item-types`, `/warehouses`, `/members/names` |

Plus one non-bridged tool:

| Tool | Scope | What |
| --- | --- | --- |
| `erp_sql_query` | erp:sql | Runs a `SELECT` under a read-only role `mcp_reader` with `statement_timeout=10s` and a 2,000-row cap. Its description says: "for counts, trends and joins the other tools can't do; **for profit, cost or commission use `get_dashboard` / `get_accounting_summary`**". Grants follow DATABASE.md, minus `users.password_hash`, every `*_hash` and `*_enc` column, `refresh_tokens`, `oauth_*`, `login_attempts` and the fb-pool credential tables |

Also expose `docs/DATABASE.md` as an MCP **resource** (`resources/list` /
`resources/read`, a new capability) so the SQL tool's caller knows the schema.

## 6. Writes (later, opt-in)

Writes stay hand-written (option A), each behind a `*:write` scope and the same
`writeCtx` audit (`source: mcp:<clientId>`). Candidates where an agent clearly
helps, safest first:

1. `create_action` / `add_action_note` (`ops:write`): the agent files a
   follow-up task instead of acting on its own.
2. `add_supplier_note`, `add_after_sales_note` (`crm:write`)
3. `set_reddit_lead_stage` / `follow_up` (`leads:write`)
4. `link_bank_transaction` to a PO or SO (`finance:write`), only after a
   suggestion-review flow
5. Never: PO `advance`/`delete`, sell-order status changes past Packing,
   accounting void/restore, bank sync, member or role changes. These stay
   human-only in the UI.

## 7. Safety checklist

- [ ] New scopes are not in `NON_MANAGER_SCOPES`. Add a test that
      `restrictScopesToRole(newScopes, 'purchaser')` is empty.
- [ ] The bridge rejects non-GET methods and paths outside the registry. Test
      both.
- [ ] A bridged request runs `authMiddleware`'s role checks unchanged. The
      purchaser test: a purchaser token, if it ever got the scope, sees only
      their own POs, like the UI.
- [ ] Every section D path is unreachable. Add a test that iterates the
      registry and asserts no path matches the denylist.
- [ ] Response size cap and cursor pass-through.
- [ ] The `erp_sql_query` role is created in a migration with column-level
      `GRANT`s, not a `REVOKE` on top of `SELECT ALL`, so a new table is hidden
      until someone grants it.
- [ ] Update `docs/market-value-mcp.md` (rename it to `docs/mcp.md`), the
      AGENTS.md *MCP & OAuth* section, and DATABASE.md for the new role.

## 8. Rollout

| Phase | Scope | Size |
| --- | --- | --- |
| 1 | Bridge (`mcp/bridge.ts`, `authMiddleware` hook, registry, tests) plus the `finance:read`, `po:read` and `inventory:read` tools | ~1 PR, 2–3 days |
| 2 | `crm:read`, `leads:read`, `ops:read` tools, plus scope labels in Settings ▸ Connectors | 1 PR |
| 3 | `erp_sql_query` with the `mcp_reader` role, and DATABASE.md as a resource | 1 PR, migration |
| 4 | Selected writes (section 6), one scope at a time | per tool |

After phase 1, reconnect the Claude.ai "Recycle" connector and tick the new
scopes on the consent page. The existing tools keep working unchanged.
