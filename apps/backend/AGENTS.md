# ERP backend — `apps/backend/`

The root [AGENTS.md](../../AGENTS.md) has the repo map, workflow and the
ERP↔tracker contracts; this file is the backend's conventions.  Bare paths
such as `lib/log.ts` or `routes/orders/` are under `apps/backend/src/`,
except `scripts/…`, `tests/…` and `migrations/…`, which are under
`apps/backend/`; anything else is relative to the repo root.

`routes/tracker.ts`, `routes/coordinator.ts` and `vncBridge.ts` are the ERP
half of the tracker contracts.  `fleet/hosts.ts`, `fleet/claim.ts` and
`fleet/vnc.ts` are the half that the fleet agent
(`apps/fleet-agent/`) and the Facebook worker image call.  Change either
together with its other side (root AGENTS.md → *Contracts*).

## Backend

- Hono on `@hono/node-server` (Node 24).  Entry: `apps/backend/src/server.ts`
  → `index.ts`, which mounts the API under `/api/*`, plus `GET /` (a service
  banner), `/metrics`, `/.well-known/*` and `/oauth/*` at the root.
- **All logging goes through `lib/log.ts`** — `log.info/warn/error/debug(msg,
  detail)`, never `console.*`.  Every line is one JSON object stamped with the
  release `version` and `commit`, so a log excerpt identifies its build without
  cross-referencing the deploy history.  `detail` may be an `Error` (unwrapped
  to `error`/`stack`) or any object (merged as fields); `log.child({…})` pins
  fields like `module` or `requestId` onto a scope.  `LOG_LEVEL` (default
  `info`) filters.  `releaseVersion()`/`releaseCommit()` from the same module
  are the single source of build provenance — `/api/health` uses them too.
- **`requestId` and `userId` are ambient, not passed.**  The outermost
  middleware in `index.ts` opens an `AsyncLocalStorage` context
  (`runWithLogContext`), so *every* line emitted during a request carries the
  id — including from `r2.ts`, `lib/image-shrink.ts` and the MCP tools, which
  never see a Hono `Context`, and including a `.catch()` that settles after the
  response (the context follows a promise reaction from where it was
  *registered*).  `addLogContext({ userId })` fills in what auth learns later
  (`auth.ts`, `oauth/guard.ts`).  Precedence is ambient < `log.child` < the
  call's own fields.  Keep the store to scalars — a detached promise holds it
  alive, so a `Context` or request body parked there pins the request's memory.
- **Keep `log.ts` free of intra-repo imports** (`node:` builtins only):
  `scripts/migrate.mjs` and `scripts/init-admin.mjs` are plain-`node` `.mjs`
  that import it directly and lean on Node 24's TypeScript type-stripping,
  which cannot resolve the extensionless specifiers the rest of `src/` uses —
  breaking it fails *container boot*.  `tests/log-import-purity.test.ts`
  enforces this.  (`scripts/seed.mjs` stays on `console` — it is a dev/test CLI
  and never runs in a deployed container.)
- **Don't log attacker-controlled parse failures** — cursor decode
  (`lib/pagination.ts`), JWT verify (`auth.ts`), the `c.req.json().catch()`
  body parses.  They are a free log-flood and, through the error sink, a
  disk-fill; the 4xx is the record.  Same for OCR model output
  (`ai/prompts.ts`): it is a transcription of a customer receipt.
- **One shared Postgres pool**, lazily created (`apps/backend/src/db.ts`).
  Do not new-up `postgres()` clients inline; call `getDb(env)`.  The historical
  per-request pool design caused connection exhaustion under load — don't
  bring it back.
- **Fan out per-request reads with `allLimited` (`lib/concurrency.ts`), at
  most 4 at a time.**  The prod pool is `max: 10` and postgres.js pipelines
  past it onto busy connections, so an unbounded `Promise.all` on a hot page
  queues other requests behind it.  Never use it inside `sql.begin` — a
  transaction is one connection.
- **postgres.js is patched** (`patches/postgres@3.4.9.patch`, and the same file
  under `trackers/reddit/`): unpatched, a connection Postgres closes inside a
  transaction exits the process (`tests/db-connection-drop.test.ts`).  A
  version bump has to carry the patch or pass that test without it.  pnpm can
  report "Already up to date" and skip a changed patch; install with
  `--config.optimisticRepeatInstall=false`.
- **Transactions use `sql.begin(async (tx) => …)`** (postgres.js).  Multi-table
  writes that have to be atomic (notably anywhere `notify` is involved — see
  `lib/notify.ts`) must run inside `sql.begin` and pass `tx` down, not a
  fresh `sql`.
- **PO routes live in `routes/orders/`, one module per concern** (v1.197.4):
  `list`, `detail`, `create`, `patch`, `lifecycle` (revert-ack, delete,
  archive, lot-price reset, advance, hand-off), `evidence` (status meta,
  photos), `checks` (Review mode), `aiReview` (background AI review) and
  `spreadsheet`, each a Hono sub-app mounted by `routes/orders/index.ts`,
  which `index.ts` mounts at `/api/orders`.
  Helpers two modules share go in `shared.ts`.  A
  write refused inside its transaction throws `OrderRefusal` (`refusal.ts`)
  with a typed `kind` and payload, and the handler's catch returns
  `refusalResponse`.
- **Status guards.**  Each order type has one place that decides a status
  change; extend it, don't write a parallel one.  Purchase orders advance
  through `advanceOrderTx` (`services/orderAdvance.ts`).  Sell orders and
  after-sales cases each have an `ALLOWED_TRANSITIONS` table in their route
  file (`routes/sellOrders.ts`, `routes/afterSales.ts`), and packages have
  one in `shipping/status.ts`.  Transfer orders have no table: receive and
  re-open check the status inline in `routes/inventory.ts`.
- **One lock order: orders rows (sorted) before lines** (v1.197.0).  Lock a
  PO with `FOR NO KEY UPDATE` unless the transaction deletes it, because
  `FOR UPDATE` blocks the `FOR KEY SHARE` a line INSERT's FK check takes.  A
  writer that locks lines and later updates `orders` (goods-total sync, sold
  settlement) calls `lockOrdersForLinesTx` (`services/orderLocks.ts`) first.
  Getting this wrong is a 40P01 that surfaces as a 500;
  `tests/stock-lock-order.test.ts` races the known pairs.
- **"How much of this line is free" has one implementation**: `committedQtySql`
  / `committedClaimsByLine` in `lib/sellCommitment.ts`.  Don't hand-roll the
  `SUM(sol.qty)` subquery again; ten drifted copies is what it replaced.
- **Order ID counters** are per-type sequences in `id_counters` (see
  `migrations/0029`).  Use `lib/id-seq.ts`; never compute an ID by counting
  rows.
- **A PO product's `#` is `order_lines.product_no`, stored and never
  renumbered** (v1.234.0).  A `BEFORE INSERT` trigger (0169) gives a row
  that names none the PO's next `#` from `orders.next_product_no`, so app
  inserts leave it out.  Two inserts name one: a partial transfer's clone and
  a found lot (`POST /api/inventory/:id/found`, `found_of` set) each carry
  their source's `#`, so `(order_id, product_no)` is not unique.
  Hand-written SQL that moves a row to another PO must give it the target's
  next `#`, never carry the old one.
- **`orders.category` and `orders.total_cost` are derived from the lines**, by
  `services/orderCategory.ts` and `services/orderGoodsTotal.ts`, at the end of
  every transaction that writes lines.  **Clients must not send `totalCost`** —
  the API still accepts it, but a value there is read as a *negotiated lot
  price* and pins the column against the lines from then on.  The mirror /
  negotiated verdict has to be read *before* the line writes
  (`goodsTotalIsMirror`); afterwards a stale mirror and a real override are
  indistinguishable.
- **A supplier's identity is the SQL function `supplier_name_key()`**
  (migration 0151), which `suppliers.match_key` is generated from and which
  the suggestions, package adoption and duplicate lookup all call.  Don't
  compress a name in TypeScript.
- **Bank rows carry `currency`** (0153).  Reconciliation is USD-only
  (`openRowFrag`, `pairEligibleFrag`, autoPair, auto-link, `/link`, `/pair`).
  A new matcher has to filter on it too.
- **Upload validation** — every route that *stores* a file calls
  `lib/settings.ts → getUploadLimits()` and enforces both its `maxBytes`
  and its `allowedMime` before storing (grep `getUploadLimits(` for the
  callers; a new upload route joins them).  The allowed set is intersected
  with `SAFE_UPLOAD_MIME` so a misconfigured DB setting can't widen the
  surface.  Keep it that way.  `r2.ts` re-checks the MIME against
  `SAFE_UPLOAD_MIME` and nothing else, so the size limit exists only in the
  route.  Price-sheet imports are parsed and discarded, under their own cap
  (`PRICE_SHEET_MAX_BYTES`, `services/priceSheet.ts`).
- **Migrations** are plain SQL under `apps/backend/migrations/`, numbered
  `NNNN_…sql`.  The backend runs them on startup via `scripts/migrate.mjs`,
  recorded in `schema_migrations` with a sha256 `checksum` (an edited,
  already-applied file logs a warning; its edit never runs).  Each file runs
  under `lock_timeout = '10s'` and is retried on 55P03, so a migration queued
  behind the old instance's transactions doesn't stall the app.  Always add the
  next number; never edit a migration that's been deployed.
- The shared pool sets `statement_timeout` and
  `idle_in_transaction_session_timeout` to 60s (`db.ts`).  A job that
  legitimately runs longer must `SET LOCAL statement_timeout` inside its tx.

## Auth & CSRF

- httpOnly `at` (60-min JWT) + `rt` (rotating refresh family) cookies.  No
  `localStorage`, no bearer tokens.  See [the auth design][1].
- The `rt` cookie is scoped to `path=/api/auth`, so no other route can see it.
  A route that needs the caller's session reads the `fid` claim from the
  verified `at` JWT instead (`/api/me/password` does).
- Every mutating request must carry `X-Requested-By: recycle-erp` (the
  `csrfGuard` middleware drops it otherwise with 403).  Exempt: safe methods,
  `/api/health`, and `/api/public/*` (the unauthenticated website intake and
  quote forms and the Shippo webhook — no cookies, so CSRF doesn't apply).
- **Two path lists are kept by hand; a new route has to join the ones that
  fit it.**  Nothing derives them from the router, so a missed entry fails
  quietly in production:
  - `exempt()` in `csrf.ts`: bearer-only machine surfaces with no cookie.
    Leave a route out and its callers get 403.
  - `isUploadPath()` in `index.ts`: every multipart upload endpoint.  Anything
    not listed gets the 1 MiB JSON body cap, so a phone photo or PDF 413s
    before the handler's own upload limits run.  `tests/body-limit.test.ts`
    covers the listed routes.
- **Every path behind `authMiddleware` needs a rule in `GATE_RULES`**
  (`lib/accessGate.ts`), naming the accesses that open it.  The gate judges the
  matched route pattern, not the URL.  It logs or refuses by
  `workspace_settings.access_gate`; a path with no rule is refused once it
  refuses, managers included.  `tests/access-gate.test.ts` fails on a missing
  rule.  The handler still does its own checks.
- **Ask for an access, not the role.**  A read takes `requireAccess(key)` or
  `canRead(user, key)`, a write `can(user, key)` (`lib/access.ts`).  A router
  whose writes are still a Manager's uses `readsOpenTo(key)`.  Where a response
  carries another area's figures, leave them out for someone without that
  area's key.  `tests/role-check-ratchet.test.ts` counts the remaining
  `role === 'manager'` checks per file and fails when one is added;
  `tests/access-view-grants.test.ts` holds what each view key opens.
- Refresh-token reuse revokes the whole family.  Don't relax that.
- A password change or reset stamps `users.tokens_valid_after`
  (app-clock second); `authMiddleware` and `bearerGuard` refuse any token whose
  `iat` is older.  The self-change caller keeps its refresh family, so it
  re-authenticates through one ordinary refresh — don't re-issue cookies from
  `/api/me` (`setAuthCookies` would overwrite `rt`, which that path can't see).

## MCP & OAuth (connectors)

- `/api/mcp` is **Bearer-only and CSRF-exempt**, mounted with
  `bearerGuard({ scopes: [] })` — it requires a *valid* token, nothing more.
  Per-tool gating lives in the `TOOLS` registry (`src/mcp/server.ts`; each
  entry pairs a tool's scope with its handler) and filters both
  `tools/list` and `tools/call`.  A connector that seems to be missing tools is
  a scope problem, not a missing-tool one.
- **Read tools go through the route bridge** (`src/mcp/bridge.ts`,
  registry `src/mcp/tools/bridged.ts`).  A bridged tool calls the SPA's own
  GET handler in-process as the token's user, so its numbers are the UI's.
  Don't hand-write SQL for a read the UI already serves.  Identity rides a
  `WeakMap<Request, User>` that `authMiddleware` checks before the cookie;
  only the bridge builds those Requests, so nothing on the wire can claim it.
  The bridge issues GETs only, and only to paths a registry entry names.
  Never add a generic "call any path" tool: tracker secrets, AI keys and the
  Facebook pool are GETs too.  The bridge forwards `PROXY_SECRET`, or the
  origin lockdown would 403 it.
  Each scope's tools live in their own file (`bridgedCrm.ts`, `bridgedLeads.ts`,
  `bridgedOps.ts`, `bridgedSales.ts`, helpers in `bridgeKit.ts`); a tool whose
  route answers from an outside service is marked `external`.
- **`erp:sql` runs on its own login, never on the shared pool**
  (`src/mcp/tools/sql.ts`, migration 0296).  It is the one sanctioned exception
  to "one shared pool": the query must run in a session whose *session user*
  is `mcp_reader`, because on the shared pool (a superuser on Railway)
  `SET ROLE` is undone by `set_config('role', …)`.  Don't move it back to
  `SET ROLE`.  Its grants are an allowlist in `mcp_reader_grants()`: a new
  table is invisible to it until added there, which is the point.  Never add
  `*_hash`, `*_enc`, sign-in, OAuth, key, settings, proxy or anti-detect
  profile (`fleet_slots.device`) columns, and take a table or column out of
  the list (CREATE OR REPLACE, then call it) before a migration drops it.
  Its answer is capped in Postgres, not after the fact: keep the cursor and
  `wrapSized`, and keep `erp:sql` opt-in on the server (`optIn`) and off
  `client_credentials` clients.
- **Settings ▸ Connectors lists the tools from the same registry**
  (`GET /api/me/mcp-tools` → `mcpToolCatalog(user)`), filtered by
  `restrictScopes`.  A new tool or scope shows up there with no
  frontend change.  A new scope's label still needs `lib/connectorScopes.ts`
  and both i18n files.
- **The public origin in every OAuth document comes from `resolvePublicOrigin`**
  (`src/oauth/metadata.ts`), which needs the Cloudflare Worker to forward
  `X-Public-Host` **and** the hostname to be in `CORS_ALLOWED_ORIGINS`.
  It must be `X-Public-Host`, not `X-Forwarded-Host` — **Railway's edge rewrites
  the standard `X-Forwarded-*` headers to its own hostname**, so a value the
  Worker sets there never reaches the backend.  Add
  a hostname to `deploy/cloudflare/wrangler.toml` without adding it to
  `CORS_ALLOWED_ORIGINS` and discovery silently advertises `allow[0]` instead — which breaks the RFC 9728
  `resource` match and every MCP client with it.  Canonical host goes first.
- **DCR is open by default** (`OAUTH_DCR_OPEN !== 'false'`), rate-limited per IP
  and globally.  `registration_endpoint` is advertised only when it's on — an
  endpoint that 403s makes clients fail hard instead of falling back to a
  manual client ID.
- Interactive consent is ceilinged by what the person holds
  (`restrictScopes`, `src/oauth/tokens.ts`): the built-in **Manager** can grant
  any scope; anyone else keeps only `market:read`, and only while they hold
  `market.view` — sell-order reads included in the drop, not just `:write`.
  Re-derived from the live set on every refresh rotation, so losing a tab ends
  the grant.  A preview never reaches consent.  Manager-minted service clients
  are exempt.
- Loopback redirect URIs match **ignoring the port** (RFC 8252 §7.3) so Claude
  Code's ephemeral port works.  That applies to the `/authorize` allowlist only —
  the token endpoint stays an exact match against the URI recorded on the code.
- `/oauth/authorize` accepts only the `at` cookie and bounces to
  `/login?next=…`.  The SPA **must** honour `next` (`readSafeNext` in
  `lib/route.ts`, consumed in `DesktopApp.tsx`/`MobileApp.tsx`) or the connector
  popup dead-ends on the dashboard.

## Database & migrations

- Postgres 18 on Railway prod and in CI; `docker-compose.yml` stays on 16
  until its data directory gets a dump/restore.  The highest-numbered file
  in `apps/backend/migrations/` is the head.
- FKs use `ON DELETE` rules added in `0041_fk_on_delete.sql`.  When adding
  a new child table, declare the rule explicitly; don't rely on default
  `NO ACTION`.
- FK indexes are managed in `0035_fk_indexes.sql` and `0040_perf_indexes.sql`.
  When you add a FK, add the matching index in the same migration.
- `docs/DATABASE.md` describes every table and column. A migration that adds,
  drops or changes a table updates that table's section, and the *As of* line,
  in the same PR.
- **Drop a table or column one release after the code stops using it.** Railway
  runs the new instance's migrations while the old instance is still draining
  (up to 30 s), so a `DROP` in the same release as the code removal fails the
  old instance's last writes. 1.482.0 dropped `perf_rollups` this way and both
  environments logged one failed flush. First release: remove the readers and
  writers. Next release: the `DROP`.

## Tests

- Backend tests are **integration tests against a real Postgres** — they
  exercise the real SQL, migrations, FK rules, and status guards (the layer
  most likely to break), so the DB dependency is intentional, not a smell.
  They read `TEST_DATABASE_URL` from the environment, or else from the
  repo-root `.env`, and that server has to be reachable from the host:
  `docs/DATABASE.md` names the usual one, the `recycle-erp-testdb` container
  on `127.0.0.1:55432`.  The compose Postgres publishes no host port.  A
  local `docker-compose.override.yml` can publish it on `127.0.0.1:5432`,
  but that file is gitignored, so a fresh checkout or worktree has none.
  CI runs them against a `postgres:18` service container (prod's major)
  (`.github/workflows/backend-tests.yml`), which must set `TEST_DATABASE_URL`
  in the job env: `tests/helpers/global-setup.ts` otherwise falls back to the
  repo-root `.env`, which doesn't exist on a runner, and throws.
- **Test files run in PARALLEL** (`vitest.config.ts`: `pool: 'forks'`, files
  parallel, `maxWorkers` 8 by default — override with `VITEST_MAX_FORKS`).  Each
  fork owns a **private database**: `tests/helpers/global-setup.ts` hands
  every worker a run-scoped base name; `tests/helpers/db.ts` suffixes it with `VITEST_POOL_ID`
  (`<run>_w<id>`).  The suite runs in ~15s, not ~8min.
- `resetDb()` is a **template clone**, not a re-migrate.  Each worker builds a
  migrated+seeded **template** DB once (`<run>_w<id>_tmpl`), then every test
  drops its working DB and re-clones it via `CREATE DATABASE … TEMPLATE`
  (~30ms vs ~850ms for the old drop→migrate→seed).  This is why there's no
  per-test seed subprocess and the suite stays under `max_connections=100`
  even at high parallelism.  Keep test-side pools small (`DB_POOL_MAX`,
  `SEED_POOL_MAX`) — many parallel workers share the connection budget.
  The template is migrated by **spawning `scripts/migrate.mjs`** (the boot
  runner, so a migration that can't run in a transaction fails here first),
  built as `<…>_tmpl_building` and renamed only once migrate and seed both
  succeed.  See
  [docs/debug-notes/2026-10-01-test-templates-build-through-migrate-mjs.md](../../docs/debug-notes/2026-10-01-test-templates-build-through-migrate-mjs.md).
- Frontend tests (vitest) sit next to the code under `apps/frontend/src/`
  (`lib/`, `pages/`, `components/`) and in `apps/frontend/tests/`.  A pure
  helper from `packages/shared/` is tested there too.  Add coverage when you
  add a non-trivial pure helper; UI behavior is mostly validated by visiting
  it.
- **To run a single backend test file**, `cd apps/backend && npx vitest run
  tests/foo.test.ts` — `pnpm --filter recycle-erp-backend test -- tests/foo.test.ts`
  silently drops the path and runs the full suite.

## Storage & OCR

- Label scans and sell-order attachments are uploaded to **Cloudflare R2**
  via the S3 SDK (`apps/backend/src/r2.ts`).  Public URL pattern:
  `R2_ATTACHMENTS_PUBLIC_URL/<key>`.  The base **must** include the
  `/<bucket>` segment when the R2 custom domain serves at `/<bucket>/<key>`
  (as `static.recycleservers.com` does).
- **Don't reintroduce Cloudflare Images** — it's paywalled (error 5453); we
  migrated everything to R2 attachments.  See [the AI-scan image design][2].
- **AI providers are pluggable** (`ai/providers/`): OpenRouter, Anthropic
  (Messages API) and OpenAI (Responses API), each one file implementing
  `LlmProvider`, registered in `ai/providers/index.ts`, named in
  `AI_PROVIDERS` (`packages/shared/src/aiModelRef.ts`), with its env var in
  `KEY_ENV` (`ai/keys.ts`).  A model setting is a
  *model ref*: `anthropic:<id>`, `openai:<id>`, or a bare OpenRouter id, so
  every id saved before providers existed still means OpenRouter.
  `ai/llm.ts` is the one place for the deadline, the timeout/empty retry and
  the JSON re-ask; providers only send a turn.
- **Which model a call uses**: per-call override → the `ai_models` workspace
  setting's feature row (scan, receipt, paypal, serial) → its `default` →
  `AI_MODEL` / `OPENROUTER_OCR_MODEL` → `openai/gpt-6-luna`.  Settings ▸ AI
  models writes `ai_models` through `PATCH /api/workspace`, which refuses a
  ref whose provider has no key.  The setting is cached ~30 s in-process.
- **Model pickers read `GET /api/ai/models`** (manager-only, `ai/catalogue.ts`):
  OpenRouter's public catalogue plus the models of each provider with a key,
  each cached for an hour and served stale for five minutes at a time while
  its provider is down.  `GET /api/ai/providers` says which have a key.
- **Provider keys** are pasted on Settings ▸ AI models and stored in
  `ai_provider_keys`, sealed (`lib/sealed.ts`) under a key derived from
  `FB_POOL_KEY` with the label `ai-keys`; a stored key wins over the
  provider's env var.  `ai/keys.ts` resolves them (30 s cache) and pushes each
  save to the Reddit tracker.  `PUT /api/ai/keys/:provider` tests a key with
  the provider's model list before storing it.  No route returns a key, and
  nothing logs one.
- **The stub**: with no key anywhere, dev and CI get a deterministic stub
  (one warning in the log); production refuses the read instead, so the scan
  route answers 502.  Production boots without any key.  `/api/health`
  reports which provider is live (`providers.ocr`, `none` in production with
  no key).

[1]: ../../docs/superpowers/specs/2026-05-18-frontend-auth-overhaul-design.md
[2]: ../../docs/superpowers/specs/2026-05-12-ai-scan-image-preview-design.md
