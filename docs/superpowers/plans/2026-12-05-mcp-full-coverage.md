# MCP full coverage: implementation plan (agent team)

*Ticket RS-685 (part 2). Base: branch `feat/mcp-erp-read-tools-2`, stacked on
PR #1345 (`feat/mcp-erp-read-tools`, v1.508.0). Written 2026-12-05.*

## Goal

PR #1345 added the route bridge and 22 read tools (finance, purchase orders,
inventory). This plan covers the rest of the manager's data, so an agent can
answer any question about the business:

| Work package | Scope | Owner file(s) | Test file |
| --- | --- | --- | --- |
| **WP-A** Customers, suppliers, after-sales, web enquiries | `crm:read` | `apps/backend/src/mcp/tools/bridgedCrm.ts` | `apps/backend/tests/mcp-crm.test.ts` |
| **WP-B** Reddit leads, tracker matches, Facebook chats, eBay | `leads:read` | `apps/backend/src/mcp/tools/bridgedLeads.ts` | `apps/backend/tests/mcp-leads.test.ts` |
| **WP-C** Actions, activity log, home, fleet stats, sell-order extras | `ops:read`, `sellorder:read` | `bridgedOps.ts`, `bridgedSales.ts` | `apps/backend/tests/mcp-ops.test.ts` |
| **WP-D** Read-only SQL for ad-hoc analysis | `erp:sql` | `apps/backend/src/mcp/tools/sql.ts`, migration `0296_mcp_reader_role.sql`, the `erp_sql_*` entries in `mcp/server.ts`, `pages/Authorize.tsx` (one change) | `apps/backend/tests/mcp-sql.test.ts` |
| **Lead** Integration and release | — | everything shared (below) | full suite |

Write tools stay out of scope: each needs the owner to approve it
(`docs/erp-mcp-expansion-plan.md` §6).

## Already done by the lead (don't redo)

On `feat/mcp-erp-read-tools-2`:
- Scopes `crm:read`, `leads:read`, `ops:read`, `erp:sql` are in `OAUTH_SCOPES`
  (`apps/backend/src/types.ts`). All are manager-only, since none is in
  `NON_MANAGER_SCOPES`.
- Labels and the `…Detail` text for each are in `lib/i18n.tsx`, `lib/i18n.zh.ts`,
  `lib/connectorScopes.ts` and `SCOPE_OPTIONS`.
- Migration `0295` adds crm, leads and ops to connectors that registered with
  every scope. `erp:sql` is deliberately left out.
- `mcp/tools/bridgeKit.ts` holds the shared helpers (`tool`, `str`, `flag`,
  `S`, `B`, `DATE`, `PAGING_NOTE`, `BridgedTool`). The empty registries
  `bridgedCrm.ts`, `bridgedLeads.ts`, `bridgedOps.ts` and `bridgedSales.ts` are
  already merged into `BRIDGED_TOOLS`. Adding to one needs no other file
  change: `tools/list`, `tools/call`, the scope gate and the Settings ▸
  Connectors reference all pick it up.
- `tests/mcp-bridge.test.ts` smoke-tests every bridged tool that has no
  required arguments and isn't `external`, with a manager token holding every
  bridged scope. Your tools are covered by it automatically, so keep it green.

## Ground rules (every agent)

1. **Work only in your own worktree** (path given in your brief), on its
   branch. Commit there. Never push, never open a PR, never merge.
2. **Touch only the files your work package owns** (table above). The shared
   files are the lead's: `types.ts`, `bridged.ts`, `bridgeKit.ts`, the i18n
   files, `CHANGELOG.md`, `docs/FEATURES.md`, `docs/mcp.md`, `package.json`,
   `apps/backend/AGENTS.md` and other agents' files. If you need a change
   there, put it under *Requests to lead* on the status board, then carry on
   or mark yourself blocked.
3. **Read before you write**: `apps/backend/AGENTS.md` (*MCP & OAuth*,
   *Tests*), `src/mcp/bridge.ts`, `src/mcp/tools/bridged.ts` (the pattern to
   copy) and the route file behind each tool. Descriptions must state what the
   route really returns: field names, units (USD vs CNY vs native currency)
   and what is left out. Check the route, never guess.
4. **Tool rules:**
   - Read-only, via `r.get` / `r.list` on a path that route actually serves.
   - Ids go through `segment()`.
   - Every argument is in `inputSchema`, and enums are listed.
   - A cursor-paged list uses `r.list(path, '<arrayKey>', …)` and appends
     `PAGING_NOTE`.
   - A route answered by a service outside the ERP (the Reddit tracker) passes
     `{ external: true }`.
   - Tool names are `snake_case` verbs: `list_…`, `get_…`.
5. **Never expose** secrets, keys, sessions, proxies, VNC, media binaries,
   `/push/*` or settings. This applies to anything under tracker `secrets`,
   `llm-keys`, `settings/*`, `/api/ai/*`, `/api/facebook-pool/*` except
   `summary`, fb-chat `media`, `telegram` and `config`, and coordinator
   `challenges`, `logins` and `vnc`.
6. **Tests.** The database is embedded Postgres on `127.0.0.1:55432`, already
   running and shared by the whole team. Run only your own test file plus
   `tests/mcp-bridge.test.ts` and `tests/mcp-tool-docs.test.ts`, with
   `VITEST_MAX_FORKS=2`, from `apps/backend`:
   `VITEST_MAX_FORKS=2 npx vitest run tests/<yours>.test.ts tests/mcp-bridge.test.ts tests/mcp-tool-docs.test.ts`.
   Then run `pnpm typecheck` from the worktree root. Don't run the full suite;
   the lead does that once.
7. **No Facebook logins and no running services.** Don't start `pnpm dev` and
   don't call the trackers.
8. **Report on the status board** (below) as you go: tick each task when its
   test passes. Finish with a commit, `[x] committed <sha>`, and a short note.

## Status board protocol

The board lives at
`/private/tmp/claude-501/s/623981731180/scratchpad/mcp-team-status.md`.
Each agent edits **only its own section**, with the Edit tool, one line at a
time:
- `[ ]` to do
- `[~]` in progress
- `[x]` done
- `[!]` blocked, with a reason after it

The lead reads it to follow progress and copies the final state into this file
at integration.

---

## WP-A: `crm:read` (customers, suppliers, after-sales, web enquiries)

Routes: `routes/customers.ts`, `routes/suppliers.ts`, `routes/afterSales.ts`,
`routes/webSubmissions.ts`.

- [x] A1 `list_customers` ← `GET /api/customers` (`q`, `status`; `items`).
- [x] A2 `list_suppliers` ← `GET /api/suppliers` (`q`, `status`, `health`,
      `follow`; offset-paged, so loop `offset` yourself until a short page).
      `get_supplier` ← `GET /api/suppliers/:id`.
- [x] A3 `list_after_sales` ← `GET /api/after-sales` (cursor, `rows`; `q`,
      `status`), plus `get_after_sales_summary` ← `/summary`.
      `get_after_sales` ← `/:id`. `get_after_sales_for_sell_order` ←
      `/by-order/:sellOrderId`.
- [x] A4 `list_web_submissions` ← `GET /api/web-submissions` (cursor, `items`;
      `q`, `site`, `status`). `get_web_submission` ← `/:id` merged with
      `/:id/messages`.
- [x] A5 `tests/mcp-crm.test.ts`:
  - each tool answers for a manager, and the list tools return every row
    (compare a DB count);
  - a purchaser-user token is refused wherever the route is manager-only;
  - a bad id is rejected.
- [x] A6 Commit on your branch.

## WP-B: `leads:read` (Reddit, tracker, Facebook chats, eBay)

Routes: `routes/redditLeads.ts`, `routes/tracker.ts` (proxy to the Reddit
tracker), `routes/fbChat.ts`, `routes/ebay.ts`.

- [x] B1 `list_reddit_leads` ← `GET /api/leads/reddit` (`leads`), with the
      attention count ← `/attention`. `get_reddit_lead` ← `/:username`.
      `list_reddit_buyers` ← `/buyers`. `get_reddit_buyer` ←
      `/buyers/:username`. Usernames may hold characters `segment()` refuses:
      check what Reddit allows and widen the check only inside your file, not
      in `bridge.ts`.
- [x] B2 `list_tracker_matches` ← `GET /api/tracker/matches`.
      `get_tracker_stats` ← `/stats` + `/analytics`. Both `{ external: true }`.
      Read `tracker.ts` for the query params it forwards. Test them with the
      tracker unreachable: they must come back `isError` with a clear message,
      not hang.
- [x] B3 `get_fb_chat_summary` ← `GET /api/fb-chat/summary`.
      `list_fb_chat_threads` ← `/threads` (`account`, `filter`, `q`).
      `get_fb_chat_thread` ← `/threads/:id/messages`. Leave out media URLs, or
      say in the description that they need a browser session.
- [x] B4 `list_ebay_listings` ← `GET /api/ebay/listings` (cursor, `rows`; `q`,
      `status`). `get_ebay_listing` ← `/listings/:id`. `list_ebay_sales` ←
      `/sales` (`status`).
- [x] B5 `tests/mcp-leads.test.ts`: each non-external tool answers, external
      ones fail cleanly, and a bad id is rejected.
- [x] B6 Commit on your branch.

## WP-C: `ops:read` + sell-order extras

Routes: `routes/actions.ts`, `routes/activity.ts`, `routes/home.ts`,
`routes/fleet.ts`, `routes/sellOrders.ts`. Put the ops tools in
`bridgedOps.ts` and the sell-order ones in `bridgedSales.ts`.

- [x] C1 `list_actions` ← `GET /api/actions` (`assignee`, `q`; `items`) with
      `/counts`. `list_archived_actions` ← `/archive` (cursor). `get_action` ←
      `/:id`. `get_actions_for_record` ← `/by-record` (`type`, `id`).
- [x] C2 `list_activity` ← `GET /api/activity` (cursor, `events`; `area`,
      `areas`, `actor`, `action`, `since`, `q`). The audit trail: who changed
      what, when.
- [x] C3 `get_home_summary` ← `GET /api/home`.
- [x] C4 `get_fleet_stats` ← `GET /api/fleet/health`, `/stats/funnel`,
      `/stats/engine-loss`, `/stats/cohorts`. First confirm these read the
      ERP's own tables. If any proxies to the coordinator, mark that part
      `external` or drop it.
- [x] C5 (`sellorder:read`, `bridgedSales.ts`) `get_sell_order_stats` ←
      `GET /api/sell-orders/stats` (`includeArchived`).
      `get_sell_order_history` ← `/:id/events`. `get_sell_order_packing_list` ←
      `/:id/packing-list` (`groupBy`, `warehouse`). Don't duplicate
      `list_sell_orders` or `get_sell_order` (`mcp/tools/sellOrders.ts`).
- [x] C6 `tests/mcp-ops.test.ts`: each tool answers for a manager, the
      paging is complete, and a bad id is rejected.
- [x] C7 Commit on your branch.

## WP-D: `erp:sql` (read-only SQL)

The one non-bridged tool. Security matters more than features here.

- [x] D1 **Migration `0296_mcp_reader_role.sql`:**
  - Create `NOLOGIN` role `mcp_reader` if it is missing, and
    `GRANT mcp_reader TO CURRENT_USER` so the app can `SET ROLE` to it.
  - Wrap everything so a database user without `CREATEROLE` logs a NOTICE
    and **boot still succeeds**: a migration failure stops the container. Read
    `docs/railway-postgres-credentials-runbook.md` for who the prod user is.
  - `GRANT USAGE ON SCHEMA public`.
  - `GRANT SELECT` table by table on the ERP business tables (see
    `docs/DATABASE.md`), with **column lists** where a table has secrets.
    Never grant: `refresh_tokens`, `oauth_*`, `login_attempts`,
    `ai_provider_keys`, `ebay_app_keys`, `schema_migrations`, any `*_hash` or
    `*_enc` column, and the Facebook pool's credential columns.
  - New tables stay invisible until someone grants them, so use no default
    privileges.
  - Update `docs/DATABASE.md` (*System* or *SQL functions*: the role and its
    rule) and its *As of* line. This one shared doc is yours for this purpose.
- [x] D2 **`mcp/tools/sql.ts`**:
  - `erp_sql_query({ sql })` runs inside `sql.begin`, in this order:
    `SET TRANSACTION READ ONLY`, `SET LOCAL statement_timeout = '10s'`,
    `SET LOCAL ROLE mcp_reader`.
  - It accepts a single statement only: refuse a `;` outside a trailing
    position.
  - It wraps the query as `SELECT * FROM (<q>) AS q LIMIT 2001`, which also
    refuses anything that isn't a query, and returns
    `{ columns, rows (≤2000), truncated }`.
  - `get_erp_schema()` returns the tables and columns `mcp_reader` can read,
    from `information_schema` filtered by privilege, with any
    `COMMENT ON` text.
  - Both tools carry `readOnlyHint: true`. The query tool's description says
    to use `get_dashboard` / `get_accounting_summary` for profit, cost and
    commission.
  - If the role is missing, both answer `isError` with "the read-only role is
    not set up on this database".
- [x] D3 Register both in `mcp/server.ts` `TOOLS` under scope `erp:sql`, and
      add their defs to `ALL_TOOLS`. Touch only those lines.
- [x] D4 On `pages/Authorize.tsx`, leave `erp:sql` **unticked by default**
      when a client requests it (the other scopes stay ticked).
- [x] D5 `tests/mcp-sql.test.ts`. It must show that:
  - a SELECT works;
  - `UPDATE`, `DELETE`, `INSERT`, `CREATE`, `SET ROLE` and multiple
    statements are refused;
  - `users.password_hash`, `refresh_tokens` and `oauth_clients` are refused;
  - a `pg_sleep(12)` times out;
  - the row cap holds;
  - `get_erp_schema` lists `orders` but not `refresh_tokens`;
  - a token without `erp:sql` can't see the tools.
- [x] D6 Commit on your branch.

## Lead: integration and release

- [x] L1 Merge the four branches into `feat/mcp-erp-read-tools-2`; resolve
      conflicts.
- [x] L2 Full backend suite, frontend suite, `pnpm typecheck`.
- [x] L3 Review each tool's description against its route (spot-check), and
      review WP-D's grants line by line.
- [x] L4 Update `docs/mcp.md` (tool table), `docs/FEATURES.md`, the
      `CHANGELOG.md` section and `package.json` version (minor), and
      `apps/backend/AGENTS.md` if a rule changed. Close the RS-685 part-2
      notes.
- [ ] L5 Once #1345 is merged, rebase onto `dev`, push, open the PR to `dev`,
      and squash-merge when CI is green.

## Outcome

| Package | Tools | Commit (rebased on dev) |
| --- | --- | --- |
| WP-A `crm:read` | 9 | `ddccd98e` |
| WP-B `leads:read` | 13 | `4a7fd07c` |
| WP-C `ops:read` + `sellorder:read` | 7 + 3 | `d03026c1` |
| WP-D `erp:sql` | 2 | `a9f8966e`, reworked in `93fedfeb` |

The agents could not switch into their own worktrees: the harness pinned them
to the lead's. They shared one working tree and committed through private
indexes onto their own branches, which merged without conflicts.

WP-D found that `SET ROLE` on the shared pool doesn't contain a query, because
the pool's session user is a superuser and `set_config('role', …)` switches
back. So the SQL tool logs in as `mcp_reader` on its own pool instead. The
lead also took proxy and exit-IP tables off its grants.
