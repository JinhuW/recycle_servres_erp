# MCP server setup

This document walks operators and integrators through deploying,
configuring, and using the Model Context Protocol (MCP) server that ships with
this ERP.

The reference deployment is `https://inventory.recycleservers.com`;
substitute your own host throughout.

## What is the MCP server

The ERP exposes its data to external LLM agents over the
[Model Context Protocol](https://modelcontextprotocol.io).

**Every tool, with its parameters, is listed on Settings ▸ Connectors.** The
list is built from the server's own registry and filtered by the viewer's role.
A manager sees every tool. A purchaser sees only the market-price tools, the
only scope a purchaser's consent can grant. That page is the reference; this
table is the overview.

| Scope | Who can grant it | Tools |
|---|---|---|
| `market:read` | any role | `list_market_values`, `get_market_value` |
| `market:write` | manager | `set_market_price` |
| `sellorder:read` | manager | `search_sellable_inventory`, `list_sell_orders`, `get_sell_order`, `get_sell_order_stats`, `get_sell_order_history`, `get_sell_order_packing_list` |
| `sellorder:write` | manager | `create_sell_order_draft` |
| `wechat:read` | manager | `wechat_list_report_days`, `wechat_get_market_day`, `wechat_market_movers`, `wechat_get_line_history`, `wechat_get_line_posts`, `wechat_get_activity` |
| `finance:read` | manager | `get_dashboard`, `get_accounting_summary`, `list_accounting_entries`, `get_accounting_entry`, `get_accounting_for_record`, `list_bank_transactions`, `get_bank_transaction_stats`, `get_payments_for_record`, `list_internal_transactions`, `get_fx_rates` |
| `po:read` | manager | `list_purchase_orders`, `get_purchase_order`, `get_purchase_order_history`, `get_purchase_order_checks`, `list_inbound_packages` |
| `inventory:read` | manager | `search_inventory`, `get_inventory_item`, `list_inventory_products`, `get_part_history`, `list_inventory_events`, `list_transfer_orders`, `get_reference_data` |
| `crm:read` | manager | `list_customers`, `list_suppliers`, `get_supplier`, `list_after_sales`, `get_after_sales_summary`, `get_after_sales`, `get_after_sales_for_sell_order`, `list_web_submissions`, `get_web_submission` |
| `leads:read` | manager | `list_reddit_leads`, `get_reddit_lead`, `list_reddit_buyers`, `get_reddit_buyer`, `list_tracker_matches`, `get_tracker_stats`, `get_fb_chat_summary`, `list_fb_chat_accounts`, `list_fb_chat_threads`, `get_fb_chat_thread`, `list_ebay_listings`, `get_ebay_listing`, `list_ebay_sales` |
| `ops:read` | manager | `list_actions`, `list_archived_actions`, `get_action`, `get_actions_for_record`, `list_activity`, `get_home_summary`, `get_fleet_stats` |
| `erp:sql` | manager, opt-in | `erp_sql_query`, `get_erp_schema` |

The MCP server is mounted at `/api/mcp` and protected by OAuth 2.1 Bearer
tokens. The mount requires only a **valid** token — per-tool scope gating lives
in `TOOL_SCOPES` (`src/mcp/server.ts`), which filters both `tools/list` and
`tools/call`. A token therefore only ever sees the tools its scopes permit, so
a connector that looks like it "only has two tools" is a scope problem, not a
missing-tool one.

**A tool leaves out what another scope guards.** Bridged tools get the token's
scopes and drop data whose own scope is missing, before it leaves the tool:

| Tool | Left out without |
|---|---|
| `list_activity` | each ledger without the scope that reads its records: `po` po:read, `so` sellorder:read, `inv` inventory:read, `price` market:read, `acct` finance:read, `ebay` leads:read (`withheldAreas` names them) |
| `get_home_summary` | `bank`, `rmb`, `cashFlow` without finance:read; `readyToPay.commission` without finance:read or po:read (`withheld` names them) |
| `list_suppliers`, `get_supplier` | `spendTotal`, `spendRecent`, each order's `total_cost` and `sold[].spend` without po:read |
| `get_inventory_item` | `sellOrders` without sellorder:read; `ebayListings` without leads:read |

Each `tools/call` logs one `tool call` line (`module: mcp`, tool, clientId,
ms), and each route a bridged tool reads logs one `bridged read` line (tool,
clientId, path, query), so a connector's reads can be traced to it.

**A connector keeps the scopes it registered with.** Claude.ai and ChatGPT
self-register (DCR), and their client record stores the scope list from that
moment. A release that adds a scope therefore ships a migration giving it to
the connectors that registered with every scope (0259 for `wechat:read`, 0293
for `finance:read`, `po:read` and `inventory:read`). For those, disconnecting
and reconnecting is enough: tick the new scopes on the consent page. A
connector that registered asking for fewer scopes has to be removed and added
again.

### Read-only SQL (`erp:sql`)

`erp_sql_query` runs one `SELECT` for questions the other tools can't answer;
`get_erp_schema` lists what it can see. Its walls, strongest first:

1. **It logs in as `mcp_reader`**, a `LOGIN NOSUPERUSER` role that belongs to
   no other role, through its own two-connection pool (`src/mcp/tools/sql.ts`).
   No superuser is in the session, so `set_config('role', …)` and
   `SET SESSION AUTHORIZATION` have nothing to switch back to. The password is
   HMAC(`JWT_SECRET`, `mcp_reader/v1`), set once per process as a SCRAM
   verifier, so the plaintext never appears in a statement.
2. **Grants are an allowlist** (migrations 0296 and 0297,
   `mcp_reader_grants()`), with column lists where a table holds secrets.
   Sign-in, OAuth, keys, settings, files, proxies, exit IPs and the fleet's
   anti-detect profiles (`fleet_slots.device`) are never granted, and there
   are no default privileges, so a new table stays hidden until someone grants
   it.
3. **Read-only transaction, 10 s timeout, 4 MB `work_mem`, extended protocol**
   (one statement). The role's `temp_file_limit` is 256 MB, a superuser-only
   setting it can't raise, so a query that spills fails instead of filling
   the disk. The query is wrapped in a `SELECT` that numbers its columns and
   keeps a running byte count of the rows (`octet_length` of each row's
   text) inside Postgres: a row past ~1 MB comes back as NULLs, and the rows
   are read through a cursor 100 at a time, so the backend never holds more
   than about 1 MB of one answer. 2,000 rows or ~1 MB at most; a single row
   over 1 MB is refused with an error rather than returned.
4. A lexical filter refusing role and system functions, and the functions
   that build one unbounded value (`repeat`, `lpad`, `rpad`, `array_fill`,
   `ARRAY(subquery)`, `array_agg`, `json_agg`, `jsonb_agg`,
   `json_object_agg`, `jsonb_object_agg`, `json_arrayagg`, `json_objectagg`,
   `string_agg`, `xmlagg`). Defence in depth only, except for `work_mem`:
   Postgres lets any session change it, so `set_config` being refused here is
   what keeps it at 4 MB.

Every query is logged whole (`erp_sql_query` log lines, with the client id):
it is the one record of what was read.

`erp:sql` is opt-in, and the server enforces it. The consent page leaves it
unticked, and `POST /oauth/authorize/consent` grants it only when the body's
`optIn` list names it as well as `scopes`; the page sends `optIn` only for a
ticked box. A body with no `scopes` grants everything parked except opt-in
scopes. So an old consent page (a stale service-worker shell, or a frontend
deploy behind the backend) can't grant it by Approve alone. Migrations 0295
and 0297 never add it to existing connectors. A service client
(`client_credentials`) can't hold it: its tokens have no user, so no role
check. The clients route refuses it and the token endpoint won't mint it. If
the database user can't manage the role, both tools answer "the read-only role
is not set up on this database".
The nightly prod→dev copy restores without privileges, so
`deploy/railway-sync/sync.sh` runs `mcp_reader_grants()` afterwards.

### Read tools that reuse the UI's routes

Every tool except the SQL ones and the hand-written market, sell-order and
WeChat tools (`src/mcp/tools/bridged*.ts`)
call the same GET handler the SPA calls, in-process, as the connector's user
(`src/mcp/bridge.ts`). An agent therefore gets exactly the UI's numbers:
profit, cost and commission are computed in route SQL, and a tool with its own
query would drift from it. List tools follow the route's cursor themselves and
return the whole list. Only past ~300 KB do they stop, with `complete: false`
and a `nextCursor` to resume from.

A second surface, `POST /api/market/values`, accepts pushes from an
external scraper service. It uses scope `market:write` and is the only
way to refresh market values — the ERP itself does no scraping.

## Architecture in one diagram

```
┌─────────────────────────┐
│  Claude Code / Claude.ai│  (interactive agents, market:read)
└──────────┬──────────────┘
           │ OAuth 2.1
           │ authorization_code + PKCE
           ▼
┌─────────────────────────┐    ┌──────────────────────────────┐
│  /oauth/authorize       │◄──►│  Settings → Connectors UI    │
│  /oauth/token           │    │  (manager-only client mgmt)  │
│  /oauth/revoke          │    └──────────────────────────────┘
│  /oauth/register (DCR)  │
│  /.well-known/*         │
└──────────┬──────────────┘
           │ access token (JWS Ed25519, 15-min TTL)
           ▼
┌─────────────────────────┐                   ┌──────────────┐
│ /api/mcp  (market:read) │◄──── ref_prices ─►│ scraper      │
│ /api/market/values      │      table        │ (market:write,│
│           (market:write)│                   │  client_creds)│
└─────────────────────────┘                   └──────────────┘
```

All OAuth state lives in three tables: `oauth_clients`,
`oauth_authorization_codes`, `oauth_pending_consent`,
`oauth_refresh_tokens` (added in migrations 0046–0048).

## Server setup

### 1. Generate the OAuth signing key

The AS signs access tokens with Ed25519 JWS. Generate the key once,
store as base64-encoded PKCS#8 PEM:

```sh
node -e "import('jose').then(async j => {
  const {privateKey} = await j.generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
  const pem = await j.exportPKCS8(privateKey);
  process.stdout.write(Buffer.from(pem).toString('base64'));
})"
```

Treat the output as a secret — anyone with this key can mint valid
access tokens.

### 2. Set env vars in production `.env`

```dotenv
OAUTH_ISSUER_URL=https://inventory.recycleservers.com
OAUTH_SIGNING_KEY_CURRENT=<base64 PKCS#8 PEM from above, single line>
OAUTH_SIGNING_KEY_PREVIOUS=                              # optional; see Rotation below
OAUTH_ACCESS_TOKEN_TTL_SEC=900                           # 15 min
OAUTH_REFRESH_TOKEN_TTL_SEC=2592000                      # 30 days
OAUTH_DCR_OPEN=false                                     # see DCR section below
```

The backend refuses to boot in production without
`OAUTH_SIGNING_KEY_CURRENT`. Missing or empty value → startup error.

### 3. Verify the edge proxies the OAuth surface

Production is the Cloudflare Worker in front of Railway (the self-hosted
Caddy stack is retired). `deploy/cloudflare/worker.js` reverse-proxies three
prefixes — `/api`, `/oauth`, `/.well-known` — and **must** forward the public
hostname:

```js
proxied.headers.set('X-Public-Host', url.host);
proxied.headers.set('X-Public-Proto', url.protocol.replace(':', ''));
```

It has to be a **private** header. Railway's edge rewrites the standard
`X-Forwarded-*` set to its own hostname before the backend sees them, so a
value the Worker puts in `X-Forwarded-Host` never survives the hop.

`new Request(target, request)` rewrites `Host` to the Railway origin, so
without those the backend cannot tell which custom domain the caller used.
`resolvePublicOrigin` then falls through to the **first** entry of
`CORS_ALLOWED_ORIGINS` and every discovery document advertises that host —
which is how `inventory.recycleservers.com` spent time serving
`issuer: https://inventory-prod.recycleservers.com` and breaking the RFC 9728
resource match for MCP clients.

Two consequences worth remembering:

- Every public hostname must be in **both** `wrangler.toml` routes and
  `CORS_ALLOWED_ORIGINS`. In one but not the other, discovery silently
  advertises a different domain.
- Put the canonical hostname **first** in `CORS_ALLOWED_ORIGINS`; it is the
  fallback when no forwarded host matches.

### 4. Rebuild + redeploy

Migrations 0046–0048 apply automatically on backend startup. On a host
running the standard docker-compose stack:

```sh
git pull
docker compose build backend frontend
docker compose up -d
docker compose logs backend | grep migrate  # confirm 0046–0048 applied
```

### 5. Smoke test

```sh
ISSUER=https://inventory.recycleservers.com

# AS metadata
curl -s "$ISSUER/.well-known/oauth-authorization-server" | jq .

# Expect: issuer == $ISSUER, endpoints under /oauth/*, scopes_supported
# includes market:read + market:write, code_challenge_methods_supported == [S256]

# MCP 401 with discovery hint
curl -i -X POST "$ISSUER/api/mcp" -H 'Content-Type: application/json' -d '{}'

# Expect: HTTP/2 401
#         WWW-Authenticate: Bearer realm="recycle-erp", error="invalid_token",
#                           resource_metadata="$ISSUER/.well-known/oauth-protected-resource"
```

If either fails, the deployment hasn't picked up the new code/Caddy
config — recheck step 4.

## Registering a connector

Most clients register themselves (DCR, below) and you never touch this. Mint a
client by hand only when a client asks for an explicit OAuth client ID.

### Option A: Dynamic Client Registration (RFC 7591) — the default

DCR is **open by default**; `/oauth/register` answers unless
`OAUTH_DCR_OPEN=false`. Claude and ChatGPT both use it to create a client for a
custom connector, so leaving it on is what makes "paste the URL and go" work.

It is safe to leave open because registering grants nothing on its own: a DCR
client is restricted to `authorization_code`/`refresh_token`, so a token exists
only after a human signs in and consents, and `:write` scopes survive only a
**manager's** consent. Registration is rate-limited per IP (10/hr), globally
(60/hr), and capped at 200 never-used clients.

```sh
curl -X POST https://inventory.recycleservers.com/oauth/register \
  -H 'Content-Type: application/json' \
  -d '{
    "client_name": "claude-ai-connector",
    "redirect_uris": ["https://claude.ai/api/mcp/auth_callback"],
    "grant_types": ["authorization_code","refresh_token"]
  }'
```

Omitting `scope` now yields **all four** scopes rather than `market:read` alone
— the narrow default silently hid the sell-order and write tools from every
connector that didn't ask.

Setting `OAUTH_DCR_OPEN=false` also drops `registration_endpoint` from the AS
metadata, so clients fall back to the manual client ID below instead of failing
with *"couldn't register with the sign-in service"*.

### Option B: mint a client in the Settings UI

For a client that wants an explicit OAuth client ID, or when DCR is off.

1. Sign in as a **manager** → **Settings → Connectors**.
2. Under **"Add a connector client"**, enter a name, click the **Claude**,
   **Claude Code**, or **ChatGPT** preset to fill in that host's callback URL
   (editable — they're vendor details and can change), tick the scopes.
3. Copy the **client ID** and **client secret** from the one-time panel. The
   secret is shown exactly once and stored only as a bcrypt hash.

The separate **"Add a service client"** card is for non-interactive
integrations (the scraper): `client_credentials`, no redirect URI, no user.
It doesn't offer `erp:sql`, which needs a user. A token with no user also
doesn't list the bridged read tools (the ones that call the UI's routes as
the token's user), since every call would fail.

### Allowed values

| Field | Allowed values |
|---|---|
| `scopes` | `market:read`, `market:write` |
| `grant_types` | `authorization_code`, `refresh_token`, `client_credentials` |
| `redirect_uris` | `https://…` or `http://localhost…` (DCR rejects other schemes) |

A client can hold multiple scopes; the admin POST and DCR both
validate against the closed set above.

## Using it from Claude Code

After registering a client with `grant_types = [authorization_code, refresh_token]`
and `scope = market:read`:

```sh
claude mcp add --transport http recycle-erp-market \
  https://inventory.recycleservers.com/api/mcp
```

What Claude Code does behind the scenes:

1. Hits `POST /api/mcp` → receives `401` with the `WWW-Authenticate` header.
2. Follows the `resource_metadata` URL → `oauth-protected-resource` doc.
3. Fetches the AS metadata at `/.well-known/oauth-authorization-server`.
4. Starts an authorization_code+PKCE flow, opens your browser at
   `https://inventory.recycleservers.com/oauth/authorize?…`.
5. You log into the ERP, see the consent screen ("Allow `recycle-erp-market`
   to access your account?"), click Approve (or Deny).
6. Browser redirects back to Claude Code with `?code=…`; Claude exchanges
   it for `{access_token, refresh_token}`.
7. Subsequent MCP requests carry `Authorization: Bearer <access_token>`.
   When the 15-min access token expires, Claude Code silently rotates
   via the refresh token.

After connection, in any Claude Code session:

```
/mcp
```

…lists `recycle-erp-market` as connected. Example prompts:

> What's the current market value of a 32 GB DDR4 RDIMM?

> List the top 5 most recently updated RAM SKUs by avgSell.

> Get the market value for part number M393A4K40DB2-CWE.

## Using it from Claude.ai / Claude.com (web)

Settings → Connectors → **Add custom connector** → paste
`https://inventory.recycleservers.com/api/mcp`. Claude discovers the AS from
the 401's `WWW-Authenticate` header, self-registers, and opens a sign-in
window; approve and you're returned with the connector authorized.

The consent screen lists the permissions the client asked for as **checkboxes**,
all ticked by default. Untick any you don't want to grant — the backend
intersects your selection with what the client requested and with what your role
allows, so it can only ever narrow the grant. The tools tied to a scope you
declined simply won't appear in that connector's `tools/list`.

If it asks for an **OAuth Client ID**, DCR is off or unreachable — mint one via
Settings → Connectors (Option B above) and paste it into the connector's
advanced settings.

Note the sign-in window may land on the ERP login screen first: `/oauth/authorize`
only accepts the 15-minute `at` cookie and bounces to `/login?next=…`, and the
SPA resumes the flow from `next` after sign-in. That resume is what makes the
popup complete rather than dead-end on the dashboard.

## Using it from ChatGPT

Settings → Connectors → **Create** → MCP server URL
`https://inventory.recycleservers.com/api/mcp`, auth **OAuth**. ChatGPT
registers via DCR against `/oauth/register`; its callback is
`https://chatgpt.com/connector_platform_oauth_redirect`.

This covers ChatGPT's standard custom connectors. **Deep Research** connectors
are a different contract — they require tools literally named `search` and
`fetch`, which this server does not expose. Supporting them would mean adding
thin aliases over `list_market_values` / `get_market_value`; not done today.

## Scraper integration

The scraper service is a separate process — not part of the ERP. It
pushes prices via the write endpoint using a `client_credentials` token.

### One-time setup

1. In Settings → Connectors, create a service client with
   `grant_types=[client_credentials]` and `scopes=[market:write]`.
2. Copy the `clientId` and `clientSecret` into the scraper's `.env` (or
   secrets manager).

### Per-batch flow

```sh
ID=…       # client_id from Settings
SECRET=…   # client_secret from Settings

TOKEN=$(curl -sX POST https://inventory.recycleservers.com/oauth/token \
  -d 'grant_type=client_credentials' \
  -d "client_id=$ID" -d "client_secret=$SECRET" \
  -d 'scope=market:write' | jq -r '.access_token')

curl -X POST https://inventory.recycleservers.com/api/market/values \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "values": [
      {
        "selector": { "partNumber": "M393A4K40DB2-CWE" },
        "low":     "120.00",
        "high":    "180.00",
        "avgSell": "145.00",
        "samples": 12,
        "source":  "ebay-sold-30d"
      }
    ]
  }'
```

Response:

```json
{ "updated": 1, "notFound": 0, "errors": [] }
```

Behavior notes:

- Batch up to **500 rows per request**. 501+ → `HTTP 413`.
- Selector is `{id}` OR `{partNumber}`. No upsert — unknown SKUs land
  in `notFound` and are skipped. Create the `ref_prices` row through
  the UI first.
- Per-row validation: numerics ≥ 0, `low ≤ avgSell ≤ high`, `samples`
  non-negative integer. Failures land in `errors` and don't roll back
  the other rows.
- Each successful write replaces `low/high/avg_sell/samples/source`,
  appends `{ts, avg}` to `history` (JSONB), recomputes `trend`, sets
  `updated_at = NOW()`.
- The access token has a 15-min TTL. The scraper can re-fetch a new
  token per batch; `client_credentials` doesn't issue a refresh token.

## Token rotation (signing key)

Access tokens are stateless JWS. To rotate the signing key without
breaking outstanding tokens:

1. Move the current key to `OAUTH_SIGNING_KEY_PREVIOUS`.
2. Set `OAUTH_SIGNING_KEY_CURRENT` to a new key (use the same node
   one-liner from §1).
3. Restart the backend.
4. After all access tokens issued with the old key have expired (15
   min by default), clear `OAUTH_SIGNING_KEY_PREVIOUS` on the next
   restart.

The JWS header carries a deterministic `kid`, so verifiers always pick
the right key from the ring.

## Revoking access

Three ways to revoke:

- **Per-token**: a client `POST`s to `/oauth/revoke` with its own
  refresh token. The whole refresh-token family (initial + all
  rotations) is invalidated.
- **Whole client**: Settings → Connectors → Revoke. The client's row
  is marked revoked, and all live refresh tokens for it are killed.
- **Token-theft signal**: reusing an already-rotated refresh token
  automatically revokes the whole family (anti-replay).

Access tokens always expire on their own within 15 minutes —
revocation just blocks future refreshes.

## Reference

### Endpoints

| Path | Method | Auth | Purpose |
|---|---|---|---|
| `/.well-known/oauth-authorization-server` | GET | public | RFC 8414 AS metadata |
| `/.well-known/oauth-authorization-server/api/mcp` | GET | public | RFC 8414 §3.1 path-suffixed form |
| `/.well-known/oauth-protected-resource` | GET | public | RFC 9728 resource metadata |
| `/.well-known/oauth-protected-resource/api/mcp` | GET | public | RFC 9728 §3.1 form — **clients probe this first** |
| `/oauth/register` | POST | none (open unless `OAUTH_DCR_OPEN=false`) | RFC 7591 DCR |
| `/oauth/authorize` | GET | cookie | Start auth-code flow |
| `/oauth/authorize/consent` | POST | cookie | User clicks Approve |
| `/oauth/authorize/deny` | POST | cookie | User clicks Deny |
| `/oauth/authorize/pending/:req` | GET | cookie | SPA fetches parked request data |
| `/oauth/token` | POST | client creds | Mint tokens (3 grants) |
| `/oauth/revoke` | POST | client creds | RFC 7009 revoke a refresh token |
| `/api/oauth/clients` | GET/POST/DELETE | cookie + manager role | Admin client mgmt |
| `/api/mcp` | POST | Bearer (any valid token) | MCP JSON-RPC tools; per-tool scope gate in `TOOL_SCOPES` |
| `/api/market/values` | POST | Bearer `market:write` | Scraper push |

### Scopes

| Scope | Grants |
|---|---|
| `market:read` | Call `list_market_values`, `get_market_value` over MCP |
| `market:write` | Call `set_market_price`; push to `/api/market/values` |
| `sellorder:read` | Call `search_sellable_inventory` |
| `sellorder:write` | Call `create_sell_order_draft` |

`:write` scopes are granted through the interactive flow **only when the
consenting user is a manager** — a non-manager's approval yields a read-only
grant, and the rule is re-applied on every refresh rotation. The write tools
then simply do not appear in that token's `tools/list`.

### OAuth error codes returned

Standard RFC 6749 §5.2 codes: `invalid_request`, `invalid_client`,
`invalid_grant`, `unauthorized_client`, `unsupported_grant_type`,
`invalid_scope`, `access_denied`. RFC 6750 `invalid_token` and
`insufficient_scope` on the Bearer path.

### JSON-RPC error codes (MCP)

Reserved for *protocol* failures — the call never reached a tool:

| Code | Meaning |
|---|---|
| -32700 | Parse error |
| -32601 | Method or tool not found |
| -32600 | Invalid request (e.g. a batch) |
| -32001 | `insufficient_scope` — the token lacks the tool's scope |

A tool that ran and failed (`not_found`, `invalid_price`, an unsellable
inventory line) is **not** an error response. It comes back as a normal
result carrying `isError: true` and a text explanation, per the MCP spec's
tool error-handling rules, so the model sees the message and can correct its
arguments. Returning those as JSON-RPC errors is what made ChatGPT report the
write tool as disabled — see
[the debug note](./debug-notes/2026-08-05-mcp-tool-errors-as-json-rpc-errors.md).

### Tool annotations

Every tool ships `annotations`. They're advisory in the spec, but a client
that gets none applies the MCP defaults (`readOnlyHint: false`,
`destructiveHint: true`, `openWorldHint: true`), which is how ChatGPT came to
label all five tools "public write / destructive / open world". Reads carry
`readOnlyHint: true`; the two writes carry `destructiveHint: false` (nothing
is deleted or overwritten beyond the value being set).

### Metrics

The Prometheus sidecar at `/metrics` exposes:

| Counter | Labels |
|---|---|
| `oauth_grants_total` | `grant_type`, `status` |
| `oauth_refresh_revocations_total` | `reason` ∈ {reuse, manual, client_revoked} |
| `mcp_tool_calls_total` | `tool`, `status` |
| `market_writes_total` | `outcome` ∈ {updated, notfound, error} |

## Troubleshooting

**`/.well-known/oauth-authorization-server` returns HTML**
Caddy isn't proxying the path. Confirm the two `handle` blocks in
`apps/frontend/Caddyfile`, then rebuild the frontend image.

**`/api/mcp` returns 403, not 401**
The CSRF middleware ran before the bearer guard and the path isn't on
the exempt list. Confirm `apps/backend/src/csrf.ts` exempts `/api/mcp`
and rebuild the backend image. (As of commit `ea2f0c3` it does.)

**Backend won't start in production**
Check that `OAUTH_SIGNING_KEY_CURRENT` is set in `.env`. The startup
guard (commit `f5586d4`) refuses to boot without it.

**Consent screen shows "expired_or_unknown"**
The `oauth_pending_consent` row's 10-minute TTL elapsed before the
user approved. The Claude client will retry the authorize step.

**Claude Code says the bearer token is invalid right after connect**
The signing key in the running container doesn't match what's in
`.env`. Inspect with `docker compose exec backend env | grep OAUTH_`.

**Scraper gets 403 with `insufficient_scope`**
The client's scopes don't include `market:write`. Check Settings →
Connectors → the client's scope list. If wrong, revoke and re-create.

**`/oauth/authorize` redirects to `/login?next=…` even after login**
The browser doesn't have the ERP's `at` cookie. Cross-origin or
incognito sessions need to log into the ERP in the same browser
context first.

## Security model

- **Access tokens** are signed JWS (EdDSA / Ed25519); 15-min TTL by
  default. Not stored server-side; revocation is via short TTL +
  refresh-token revocation.
- **Refresh tokens** are 32-byte opaque random, stored hashed (SHA-256
  of the raw token, never the raw token itself). Rotated on every use.
  Token theft is detected by the anti-replay check: reuse of a
  rotated token revokes the entire family.
- **PKCE S256 mandatory** on every authorization_code flow. The `plain`
  challenge method is not accepted.
- **Redirect URIs** must be an exact match against the registered
  allowlist. `http://localhost*` is allowed for native-app clients;
  otherwise `https://` only.
- **Client secrets** are bcrypt-hashed at rest, shown only once at
  creation time.
- **Cross-client revoke** is rejected silently (RFC 7009 §2.2): a
  client can only revoke its own tokens.
- **CSRF protection** still applies to all cookie-authed routes,
  including `/oauth/authorize/consent`. The `/oauth/*` paths that use
  client credentials or are unauthenticated are exempt; `/api/mcp` and
  `/api/market/values` are Bearer-only, so cookies and CSRF don't
  apply.
- **DCR is gated** by `OAUTH_DCR_OPEN` — keep this `false` unless you
  want anyone on the internet to register clients.

## Related docs

- Design spec: `docs/superpowers/specs/2026-05-22-market-value-mcp-design.md`
- Implementation plan: `docs/superpowers/plans/2026-05-22-market-value-mcp.md`
- Project conventions: `apps/backend/AGENTS.md` (sections on Auth & CSRF,
  Database & migrations, Storage & OCR).
