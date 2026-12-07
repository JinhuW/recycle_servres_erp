# Review 2026-12-06: dev → main, plus the week since 2026-11-29

## Scope

- The unreleased dev → main diff: `origin/main` 052a4b8d → `origin/dev` a0d0178c
  (v1.510.0–v1.511.0): RS-687 CSS tokens, RS-688 "a sale no longer changes the
  PO's qty", RS-685 MCP crm/leads/ops tools, `erp:sql`, migrations 0295/0296.
- Everything merged since 2026-11-29: 63 PRs, v1.489 → v1.511, 418 files.
- The unmerged `fix/honeypot-field` branches in `home_page` and `ram4cash`.

86 candidates; 82 verified (31 important, 10 pre-existing, 41 nits), 4 refuted.
Per-finding evidence: `candidates/` (finder output), `verify-briefs/` (what each
verifier was asked), `verdicts/` (votes, fix and test per finding).

## 0. Do first

| # | Action | Why |
|---|---|---|
| 0.1 | Hold the dev → main release until Lane A is merged to dev. | It would ship the RS-688 data bugs and the unsafe `erp:sql`. |
| 0.2 | Don't clear or change api_id on Settings ▸ Telegram until B1 ships. | The hub switches to the bot, which replays 24 h of posts to buyers. |
| 0.3 | Optional read-only checks: prod `SHOW TimeZone`; `oauth_clients` rows with `created_by` set and narrow scopes; Railway backend memory limit; dev's AI env vars. | They settle WM-2/WI-1, WM-5, SQL-B/WC-5, SW2-1 severity. |
| 0.4 | After E2 ships, consider rotating the buyer-catalog link. | Its token is in Railway logs and on dev. |

**Rules for every PR**
- Branch off `origin/dev`; one ticket per PR.
- Rebase, then do the patch bump, CHANGELOG entry and `docs/FEATURES.md` edit last.
- DB tests run on embedded Postgres.
- Reserved migration numbers: ERP **0297** (A2), **0298** (B1), **0299** (C1);
  Reddit tracker **0017** (F1).
- Shared files: `package.json`, `CHANGELOG.md`, `docs/FEATURES.md`,
  `docs/tickets/INDEX.md`, i18n files, `deploy/railway-sync/scrub.sql`. E2 and
  G3 both edit `scrub.sql`: put both changes in E2.
- None of these PRs needs a worker restart or a Facebook re-login.

**Order**
- Wave 1, in parallel: A1, A2, A3, A4, B1, G1. Release dev → main once Wave 1 is merged and green.
- Wave 2: C1, D1, E1, F1 (tracker side first), then F2.
- Wave 3: C2, D2, E2, G2, G3.

## Lane A: release blockers, on dev

### A1: orders qty basis (ORD-A, ORD-B, ORD-C, ORD-D)
- **Files** — backend: `routes/orders/{detail,patch,checks,shared}.ts`,
  `services/sellOrderStatus.ts`, `routes/inventory.ts` (≈1527). Frontend:
  `lib/boxCheck.ts`, `pages/desktop/DesktopBoxCheck.tsx`, `submit/editLine.ts`,
  `DesktopEditOrder.tsx`, the line form in `MobileApp.tsx`, `lib/types.ts`.
- **Steps**
  1. `detail.ts`: return `stockQty` (`ol.qty`) next to `qty` (bought).
  2. Box check: default count, clamp and "short" use `stockQty`. Apply sends
     `qty = counted + (qty − stockQty)` and `expectQty`. `checks.ts` keeps
     validating against stock, which now agrees.
  3. `patch.ts:683`: `bought = qty_purchased ?? stock_qty`. Body qty == bought →
     leave the line as is. Line `Sold` → refuse with `qtyBelowSold`.
     `qty_purchased` NULL → nothing sold, pass through. Otherwise the current
     delta logic.
  4. Write `qty_purchased = NULL` once nothing is sold: PATCH UPDATE at 789–791
     (`WHEN qty_purchased + (q − qty) <= q THEN NULL`), the inventory UPDATE, and
     the reopen at `sellOrderStatus.ts:413`.
  5. Deploy skew: editor and mobile form send qty only when it changed, always
     with `expectQty`. The server answers 409 "reload this PO" when qty arrives
     without `expectQty`, or with a stale one, on a line whose `qty_purchased` is set.
- **Done when** a partly sold line ticks at the default count (200) and Apply 7
  with stockQty 8 leaves stock 7 / qty_purchased 9; a line sold out in one sale
  and a hand-set Sold line refuse qty bought+1 and 0 (409) while an echo with a
  price change is 200 and unchanged; a reopened, freed line takes qty 0 with
  `qty_purchased` NULL; qty without `expectQty` is 409 and a price-only edit
  sends no qty.

### A2: erp:sql and consent hardening (SQL-A..D, OAUTH-A, WM-5, DE-6, SW1-1, SW1-2, SW1-4)
- **Files:** new `0297_mcp_reader_limits.sql`; edit `0295` in place (prod hasn't
  run it); `mcp/tools/sql.ts`; `oauth/server.ts`; `pages/Authorize.tsx`;
  `mcp/server.ts`; `deploy/railway-sync/sync.sh`; `CHANGELOG.md:28`;
  `docs/mcp.md`; `docs/DATABASE.md`.
- **0297:** `CREATE OR REPLACE mcp_reader_grants()` and call it; drop
  `fleet_slots.device`, the retired seller tables and `fleet_slots.role`,
  `agent_on`, `agent_profile_id`, `home_cities`; role `temp_file_limit = '256MB'`,
  `work_mem = '4MB'`; `COMMENT ON COLUMN` for `order_lines.qty`,
  `qty_purchased`, `status`.
- **sql.ts:** `.cursor(100)` with a running byte budget; wrapper returns
  `octet_length(q::text)`, no first-row exemption; deny `repeat`, `lpad`, `rpad`,
  `array_fill`, `array_agg`, `json(b)_agg`, `json(b)_object_agg`, `string_agg`,
  `xmlagg`; log the full query; describe qty / qty_purchased / status.
- **Consent:** POST takes `optIn`; erp:sql stripped unless listed; missing
  `scopes` = everything except opt-in. New page sends `optIn` only when ticked.
  Decide whether client_credentials tokens may hold erp:sql.
- **0295 predicate:** `AND created_by IS NULL AND <full DCR set> <@ scopes`.
- **tools/list:** hide bridged tools from tokens with no user.
- **sync.sh:** print psql's error. **CHANGELOG:** correct the honeypot line.
- **Done when** `SELECT device FROM fleet_slots` is denied; `SHOW temp_file_limit`
  is 256MB and `set_config` on it is refused; a 5 MB row is truncated/refused
  and the payload stays ≤ 1 MB; `json_agg` is refused clearly; consent `{req}`
  and `{req, scopes:[…,'erp:sql']}` don't grant erp:sql, with `optIn` they do;
  a service token's tools/list has no bridged tools.

### A3: MCP scope containment and tool correctness (MCP-SCOPE, DE-4, MCP-SEG, DE-5, CV-5, SW1-3, WM-2, WM-3, WM-4)
- **Files:** `mcp/tools/{bridgeKit,bridged,bridgedOps,bridgedCrm,bridgedSales,bridgedLeads,sellOrders}.ts`,
  `mcp/{server,bridge}.ts`, `routes/activity.ts`, `lib/i18n.tsx`, `i18n.zh.ts`, `docs/mcp.md`.
- **Steps**
  1. Pass granted scopes to `BridgedTool.run` and filter: list_activity areas
     (acct→finance, po→po, so→sellorder, inv/price→inventory, ebay→leads); home
     summary money fields; supplier spend; a lot's sell orders and listings.
  2. Consent texts say what each scope reads.
  3. `segment()` rejects `.`/`..`; `bridgeGet` throws when the URL path differs from the one built.
  4. One audit line per tool call and per bridged path.
  5. Validate `since`; the route answers 400 on a bad value.
  6. list_transfer_orders: status ∈ pending|received|all, default all, reject others.
  7. Page or flag-truncated `get_part_history`; filter/reword
     `list_inbound_packages`; `list_inventory_products` returns `complete:false`
     at its cap; cap `r.get` payloads.
  8. list_sell_orders day bounds `AT TIME ZONE REPORTING_TZ`; reuse for WI-1.
  9. Import fleet limits instead of copying; fix stale comment and `list_suppliers` counts description.
- **Done when** an ops:read-only token sees no acct/po events or money fields;
  list_transfer_orders `{}` includes received; `segment('..')` throws; `since`
  'last week' errors clearly; an order at 18:30 MST lands on its Denver day.

### A4: design-foundation fixes (DS-1..DS-7, CV-1, CV-3)
- **Files:** `styles/{tokens,desktop,phone,pwa}.css`, `DESIGN.md`, `main.tsx:22`, `docs/FEATURES.md`.
- **Steps:** `.btn.ghost:where(:hover:not(:disabled))` (and primary, accent);
  restore `.btn.pk-printer-btn { min-height: 44px }`, `min-height: 0` for
  `.btn.icon.sm` and inline-sized buttons; focus ring
  `0 0 0 2px var(--bg-elev), 0 0 0 4px var(--accent)` after the variant rules;
  `max-width: 100%` on `.settings-search`; reconcile `DESIGN.md`, add upward
  `--shadow-sheet`; FEATURES.md RS-686 back to v1.509.0 plus v1.510.0 notes.
- **Done when** sel-bar hover keeps ≥ 4.5:1; Pack-mode printer buttons ≥ 44 px at
  820 px; focus contrast ≥ 3:1 on primary, ghost, tab and nav controls.

## Lane B: Telegram hub (prod)

### B1 (WT-4, WT-1, WT-3, WX-5)
- **Files:** `TelegramSetup.tsx`, `routes/fbChat.ts` (400 on non-numeric
  api_id), `services/fbChatTelegram.ts`, migration `0298`,
  `deploy/railway-uptime/check.sh`.
- **0298:** a bot-cursor-placed flag; `fb_chat_messages.tg_chat_id`, backfilled,
  unique `(thread_id, tg_chat_id, tg_message_id)`.
- **Steps:** validate api_id in the form; entering bot mode from another
  mode/group places the bot cursor without handling anything and skips updates
  dated before the switch; dedupe and ack per chat id, and on a group change mark
  old unacked rows acked; check.sh's alert window from the cron slot.
- **Done when** a bot tick after account mode queues nothing; an api_id typo is
  refused; a reply in the new group with a colliding id is queued.

## Lane C: eBay (prod)

### C1: live listings and sales (WE-7, WE-5, WE-6, WE-4)
Files: `routes/ebay.ts`, `ebay/{sync,publish}.ts`, `services/ebayListings.ts`,
migration `0299` (`ebay_sales.ebay_cancelled_at`). Relink 409 while the old item
still sells, re-adopt a live offer when its own item is pasted back; record
eBay's cancellation on any sale (Confirmed, Dismissed, unlinked hand records,
linked by order #); Restore refuses a recorded cancellation; `ebayStillSells`
treats `EBAY_ENDED` and `INACTIVE` as not selling.

### C2: Market eBay price (WE-1, WE-2, WE-3, SW3-1, CV-4, CV-6)
Files: `packages/shared/src/ebayPartQuery.ts`, `ebay/marketPrices.ts`,
`routes/market.ts`, `DesktopMarket.tsx`, `docs/DATABASE.md`, tickets. Match part
numbers on token boundaries; narrow `MULTI_UNIT`; a per-query 4xx marks that row
checked and the run continues; the refresh reply keeps internal-sales figures;
DATABASE.md section for `ebay_app_keys`; close RS-684, RS-676 (check RS-683).
Re-pricing rows set from wrong matches is a prod data change: ask first.

## Lane D: fleet per-IP limit (prod, ERP-only deploy)

### D1 (WF-4, WF-1, WF-5, WF-6)
Files: `fleet/{workers,ipUsage,claim,proxyExit}.ts`, `routes/facebookPool.ts`.
Refuse Unpark and claims for orphaned slots; NULL-safe exhausted test; `counted`
includes accounts on the IP now; advisory lock from the gate to `recordIpUse` in
claim and Assign; the proxy round locks stint rows before `fb_ip_accounts`.
Before deploying, list parked slots with proxy_id NULL and a URL (read-only) for
the owner to Change proxy.

### D2 (WF-3, WF-2, WP-2)
Per-account "IP used up" in `proxyRules.ts`; `fleetRows.ts` treats `slot.parked`
as parked whatever the holder; one counting helper for both Healthy counts.

## Lane E: public catalog (prod)

### E1: photo route (WC-2, WC-5, WC-6)
Always re-encode; large widths; 503 instead of the original; bounded limiter
before the R2 fetch; normalize `image/jpg` and `.jfif`; list only photos the
route will serve.

### E2: token and buyers (WC-1, WX-3, WC-7, WC-4, WC-3, CV-7, SW3-2)
Redact catalog and `/shop/` paths in logs; `scrub.sql` deletes
`public_catalog` (plus SW2-1's `ai_env_imported` line); update the link
atomically; an email match is an unverified hint; the shop sets its language
without saving it to the profile; shop dialogs on Modal (or useFocusTrap +
useEscapeKey with a stable onClose).

## Lane F: Reddit tracker and AI keys

### F1: tracker (WR-1..WR-4, tracker half of WA-2)
Classify OpenRouter 403 budget refusals as billing; a candidate model's fatal
error blocks per model; vendorSync writes known statuses even when a pass
fails, and the error names the subreddit; the watch measures `failing_since`
(migration 0017); `DELETE /api/secrets/redditapis_key` is 409 while
poll_source is webhook. Deploy is pre-approved once tests pass.

### F2: ERP (WA-1, WA-6, WA-7, WA-2 ERP half, WA-4, WA-5, WA-3)
A failed Anthropic leg reports usage already spent; the redditapis key DELETE
matches on the value it set out to remove; the workspace PATCH takes
`lockAiConfig` whenever the body has `ai_models` or `po_ai_review`; the sync
retry gets the post-push guard; a key push after a removal records a removal
row; the JSON re-ask keeps citations. WA-2's halves ship in one PR.

## Lane G: other fixes

- **G1 (WX-1):** doMove always calls the server.
- **G2 (WX-2, WX-4):** `home_page` sends to Formspree only when the ERP is
  unreachable; the ERP gives each sender its own share of the trapped cap. ERP first.
- **G3:** WX-6 per-day advisory lock on WeChat pushes; WX-7 owner
  acknowledgement in the label printer; WI-1 if A3 doesn't take it; WI-2 show an
  archived warehouse in the select; CV-2 a `committedSellQtySql` helper.

## Refuted

- ORD-E: purchasers can already see sold counts.
- CV-8: a moot process slip in merged history.
- WP-1: production workers are built from `Dockerfile.worker`, which applies the patch.
- WT-2: the Bot API falls back to the head of the queue when the offset is out of range.
