# ERP operations — Docker, Cloudflare Workers, Terraform

Read this before deploying or releasing the ERP, or touching `deploy/`,
`backup/`, `infra/`, `docker-compose*.yml` or a Railway / Cloudflare setting.
The release flow itself (`dev` → `main` is a full release) is in the root
[AGENTS.md](../../AGENTS.md); the trackers deploy separately — see their own
`AGENTS.md`.  Long-form runbooks: `docs/deployment-railway-dev-prod.md`,
`docs/deployment-railway-cloudflare.md`, `docs/backups-cloud-runbook.md`.

## Docker & ops

- **The backend container exits on SIGTERM** (v1.196.1).  The Dockerfile
  `exec`s `node --import tsx src/server.ts`, so node holds the signal, and
  `lib/shutdown.ts` stops the loops, drains in-flight requests for 20s, cuts
  what is left (MCP streams never end on their own), closes the pool and
  exits by 25s.  A new background loop must return `{ stop }` and join the
  `loops` list in `server.ts`.  Railway's draining window has to exceed 25s,
  or SIGKILL lands first: the backend's `drainingSeconds` is 30 on prod and
  dev (set through the Railway API).  Don't put `pnpm start` back in the CMD: `sh -c`
  held PID 1 and forwarded nothing.
- **`seed.mjs` and `migrate.mjs --reset` refuse a non-local `DATABASE_URL`**
  (v1.196.1), and anything at all under `NODE_ENV=production` (v1.200.2).
  Local means `localhost`, `127.0.0.1`, `::1` or the compose `postgres`
  service — which is the real database on a self-hosted prod stack, hence
  the `NODE_ENV` check.  Override with `ALLOW_DESTRUCTIVE_SEED=true` or
  `ALLOW_DESTRUCTIVE_RESET=true`.  A shell can carry a `DATABASE_URL` left
  over from a Railway session, which is how a laptop reseed could reach real
  data.
- **The nightly prod→dev copy scrubs credentials**
  (`deploy/railway-sync/scrub.sql`, v1.196.1).  It truncates the refresh,
  OAuth and login-attempt tables, nulls OAuth client secrets and every
  sealed `*_enc` column it finds (v1.318.1), inside the restore
  transaction.  A new table holding a token belongs in that file; a sealed
  column only needs the `_enc` suffix.  An
  FK onto a scrubbed table fails `tests/sync-scrub.test.ts`, which is the
  point.  Qualify every name in it with `public.`, because the dump before it
  empties `search_path` (v1.211.1).
- **The nightly copy keeps dev's Facebook fleet** (`keep-fleet.sql`,
  `restore-fleet.sql`, v1.359.0).  Dev runs real fleet workers on live
  accounts, and wiping their slots costs a Facebook login per worker.  The
  fleet tables, and the slotted pool accounts' sealed columns, cookie
  fields, status and note, go to a `sync_keep` schema before the drop and
  come back once the redeployed backend has migrated.  So do the approved chat bridge extensions in `fb_chat_devices` (v1.455.0).  A run whose restore
  did not finish (`fleet NOT restored` in the db-sync log) leaves
  `sync_keep`, and every later run refuses until someone runs
  `restore-fleet.sql` against dev (`psql --single-transaction -f`) or drops
  the schema.  The restore matches columns by name, so a fleet migration
  needs no edit there.

- `docker-compose.yml` is the prod-shaped stack.  Every service has
  `cap_drop: ALL` + `no-new-privileges` + memory caps + JSON log rotation.
  When you add a service, copy that block.
- The Postgres container is **not host-published** in prod — `backend`
  reaches it as `postgres:5432` over the compose net.  To reach it from the
  host, a local `docker-compose.override.yml` publishes it on
  `127.0.0.1:5432`.  That file is gitignored, so a fresh checkout or
  worktree has none; all it needs is
  `services.postgres.ports: ["127.0.0.1:5432:5432"]`.  Never bind it to
  `0.0.0.0`.
- Postgres needs `CHOWN, DAC_OVERRIDE, FOWNER, FSETID, SETGID, SETUID`
  re-added (its entrypoint runs as root then drops to `postgres`).  Caddy
  needs `NET_BIND_SERVICE` (binds :80 non-root via file caps).  Don't widen
  these.
- Single `.env` at the repo root drives the whole stack — Compose
  interpolation, the backend container's `env_file:`, and host-side
  `pnpm dev` (via `apps/backend/scripts/load-env.mjs`, which resolves the
  path off its own location so CWD/workspace filter don't matter).
  `POSTGRES_PASSWORD` defaults to `recycle` if unset; override in prod.
  See [the Docker migration design][3].
- `CORS_ALLOWED_ORIGINS` is required in production — the backend throws on
  startup if `NODE_ENV=production` and it's unset.
- **Unhandled-500 sink.** `app.onError` writes a JSONL record to
  `ERROR_LOG_DIR/errors.jsonl` (compose mounts `./data/errors:/var/log/recycle-erp`).
  Rotates at 10 MB, keeps last 10.  Pre-create the host dir with
  `mkdir -p data/errors && sudo chown 1000:1000 data/errors` — without it
  the backend (UID 1000) can't write and the sink silently degrades to
  stdout-only.  Records are version/commit-stamped by `appendErrorRecord`
  itself — callers never pass them.  See `apps/backend/src/lib/error-log.ts`.

## AI provider keys and models

AI keys (OpenRouter, Anthropic, OpenAI) and the model each AI read uses are
set only on Settings ▸ AI models. Keys are sealed in `ai_provider_keys` under
a key derived from `FB_POOL_KEY` and pushed to the Reddit tracker's
`llm_keys`; models are the `ai_models` workspace setting. Nothing reads them
from env.

- **The old env vars are import only.** `OPENROUTER_API_KEY`,
  `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `AI_MODEL` and `OPENROUTER_OCR_MODEL`
  on the backend are copied in once, at the first boot against a database
  (`importEnvAiSettings`, `src/ai/keys.ts`): each key that has no row and no
  pending removal is sealed, saved and pushed to the tracker, and `AI_MODEL`
  fills an empty default model when its provider has a key. The
  `workspace_settings.ai_env_imported` marker stops every later boot, so a key
  removed on the page stays removed. After a deploy that ran it, check the page
  shows the key, then delete the variables from Railway. The tracker does the
  same with its own three key vars, once per provider
  (`llm_keys_env_imported`).
- **Without `FB_POOL_KEY` in production** the import logs
  `AI keys in env were not imported` and writes no marker, so it runs on the
  first boot after the key is set. Boot never fails over it.
- **`AI_MODEL` in env is ignored after the import.** A malformed value is
  logged (`AI_MODEL in env is not a model ref`), never fatal. The boot waits
  for the import's database half, so no loop reads an empty key table; the
  tracker push runs behind the listener.
- **A key change never moves a feature to another provider.** With more than
  one provider keyed, saving or removing a key first writes the model in use into
  *Default model* if none was chosen (`pinDefaultModel`, `src/ai/keys.ts`).
- **No key saved** means production refuses AI reads (`/api/health` reports
  `ocr: none`) and dev and CI use the stub.

## eBay connection

The eBay desk publishes listings and reads sold orders through one connected
seller account (Settings ▸ eBay, manager-only; `routes/ebayConnection.ts`,
`src/ebay/`). Setting it up, per environment:

1. In the eBay developer portal, make an app with a **sandbox** and a
   **production** keyset. Under each keyset's *User Tokens*, add a RuName
   (eBay redirect URL name) whose **accept** and **decline** URLs are both
   `https://<erp host>/api/ebay/oauth/callback` (prod
   `inventory.recycleservers.com`, dev `inventory-dev.recycleservers.com`). The Worker forwards `/api/*` to Railway with
   `redirect: 'manual'`, so the callback's 302 back to the SPA reaches the
   browser untouched; nothing in `deploy/cloudflare/worker.js` needs a change.
2. On the backend's Railway service set `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`,
   `EBAY_RU_NAME` (the RuName string, not the URL), `EBAY_ENV` (`sandbox` or
   `production`, matching the keyset) and, in production, `EBAY_KEY`
   (`openssl rand -hex 32`), which seals the refresh token. Without
   `EBAY_KEY` production refuses to store a connection; outside production
   one is derived from `JWT_SECRET`.
3. The seller account needs business policies (shipping, payment, returns),
   one marked default each or only one of each, and an enabled inventory
   location. There are no pickers in the ERP: on connect it takes the
   defaults, and the card names any it couldn't pick. Publishing refuses
   until they exist; reconnect after fixing them on eBay.
4. A manager presses **Connect eBay**. The refresh token lasts about 18
   months; the card says *Reconnect by* that date and warns 30 days ahead.

The consent asks for `sell.inventory`, `sell.fulfillment`, `sell.account`,
`sell.finances` and `commerce.identity.readonly` (only to show the username).
The sync runs every 10 minutes while a connection exists (`ebay/sync.ts`,
advisory-locked, so instances and *Sync now* never overlap). The nightly
prod→dev copy empties `ebay_connection`, so dev connects its own sandbox
account. Rotating `EBAY_KEY` makes the stored token unreadable: reconnect.

### Market eBay price keys

**Off since v1.524.1.** Nothing runs these lookups and there is no card for the
keys: the owner wants sold prices, which this API doesn't have. What follows is
how it worked.

The Market page's eBay asking price (code removed in v1.525.0) searched eBay's Browse
API with an application token, which needs only the app's **production**
Client ID and Client Secret — no RuName, no seller consent. A manager pastes
them on Settings ▸ eBay ▸ *Market eBay price*; they are sealed in
`ebay_app_keys` under a key derived from `FB_POOL_KEY`. A production
`EBAY_CLIENT_ID` / `EBAY_CLIENT_SECRET` (with `EBAY_ENV=production`) is used
while nothing is saved. The Browse API allows 5,000 calls a day per app. A row
is looked up once a day, one search each (two for a part number with a trailing
revision and no hit), so the ~1,500 searchable Market rows cost about 1,550
calls a day; a 429 stops the run and the rows it did not reach go first next
time. The nightly copy blanks the saved
secret, so dev stays off unless it gets its own keys.

### Market eBay sold price

`ebay/soldPrices.ts` fills the Market page's *eBay sold low* from CompSniper
(`api.compsniper.com`), a paid third-party service; eBay's own sold-item API is
limited to approved partners. The key is pasted on Settings ▸ eBay and sealed in
`sold_price_keys` under a key derived from `FB_POOL_KEY`. A pass runs every 10
minutes for up to 25 parts. A search costs one request (two when a part's
newest 240 sales don't reach back 30 days). How soon a part comes round again
follows from the plan's monthly quota, between 7 and 30 days. With ~1,500
searchable parts, 10,000 requests a month covers all of them weekly and 2,000
about every three weeks; the free 100 covers the 100 most recently priced.
When the quota is used up the passes do nothing until it resets. Its log lines
carry `module: "sold-prices"`.

## Facebook chat hub on Telegram

The Facebook chat hub (`services/fbChatTelegram.ts`) posts to one Telegram
forum group as one account or one bot. **One ERP runs it: production.**

- **The guard.** `services/fbChatTelegramGuard.ts` keeps the hub off when
  `RAILWAY_ENVIRONMENT_NAME` is anything but `production`, and when the
  database carries `env_marker` (a copy made by the prod→dev sync). Dev logs
  `fb chat telegram: not started on this ERP` once and its Settings page says
  "Off" with the reason. That is the intended state.
  `FB_CHAT_TELEGRAM_ALLOW_NONPROD=1` lifts the guard. Set it only on a test
  ERP whose Telegram account **and** group are its own; never paste prod's
  session into another ERP. Two sign-ins with one
  session get it revoked for both
  ([debug note](../debug-notes/2026-11-29-telegram-session-shared-by-prod-and-dev.md)).
- **States** (Leads ▸ Facebook ▸ Settings ▸ Telegram, `GET /api/fb-chat/telegram`,
  `telegramState` in `/push/status`, `providers.fbChatTelegram` in
  `/api/health`): `connected`; `connecting` (signing in, or backing off after
  a failure that may pass; the page shows the last error); `standby` (another
  instance holds the session lock, as during a deploy); `off` (not set up, or
  refused by the guard); `dead`.
- **`dead`** means Telegram ended the session (`AUTH_KEY_DUPLICATED`,
  `AUTH_KEY_UNREGISTERED`, `SESSION_REVOKED`, any 401…) or refused the bot
  token. The loop stops and makes no further connection with that session,
  after a restart too: `fb_chat_telegram_state` keeps `session_state = 'dead'`
  and the session's fingerprint. Managers get one in-app notification. The
  health answer stays 200 and adds `fbChatTelegramDeadForSec`, which
  `deploy/railway-uptime/check.sh` reads: it posts to ERP · Uptime in the
  first five minutes and once in each day after.
- **Recovering from `dead`.** Run `node scripts/telegram-session.ts` in
  `apps/backend` (a phone login as the hub's account), paste the printed
  string into *Session* on Leads ▸ Facebook ▸ Settings ▸ Telegram on prod, and
  end the old session under Telegram ▸ Settings ▸ Devices. A different session
  has a different fingerprint and connects within 15 seconds; no deploy, no
  Railway step. If the death was misread and the same session is known to be
  good: `UPDATE fb_chat_telegram_state SET session_state = 'off',
  session_fingerprint = NULL`, then restart the backend.
- **Before reconnecting after a long outage,** decide what happens to replies
  typed in topics meanwhile. They are still after the cursor
  (`fb_chat_telegram_state.user_last_message_id`), and every one from an
  account other than the hub's own is sent to its buyer on reconnect, however
  late. `UPDATE fb_chat_telegram_state SET user_last_message_id = 0` discards
  them: the first read then only places the cursor. Unmirrored buyer messages
  and queued lead alerts go out oldest first, as a burst.
- **Where the setup lives.** `fb_chat_telegram_settings`, written by the
  Settings card (`GET`/`PUT /api/fb-chat/telegram/settings`,
  `POST /api/fb-chat/telegram/test`; `services/fbChatTelegramSettings.ts`).
  The session, api hash and bot token are sealed under a key derived from
  `FB_POOL_KEY` (label `fb-chat-telegram`); production cannot store one
  without it. No route returns a secret and nothing logs one. The hub looks at
  the row every 15 seconds: a change to the group, api id/hash, session or bot
  token reconnects; the lead chat and the reply list apply to the running
  connection. A pasted session is never tested by signing in, only connected
  once by the hub. `PUT` answers 409 on an ERP the guard refuses.
- **The old env vars are import-only.** `FB_CHAT_TELEGRAM_CHAT_ID`,
  `_BOT_TOKEN`, `_API_ID`, `_API_HASH`, `_SESSION`, `_USER_IDS` and
  `WEB_LEAD_TELEGRAM_CHAT_ID` are read once, at boot, before the hub starts
  (`importEnvTelegramSettings`), on production only, and never if the page
  was saved first; `env_imported_at` marks it done. Nothing reads them after
  that. Once the card on prod shows the right group and the session's last
  four, and **Send a test message** works, delete them from the prod backend
  on Railway. Keep the session string in a password manager until then: it
  cannot be read back out of the database by hand.
- **Rotating `FB_POOL_KEY`** makes the stored secrets unreadable. The card
  says so, the hub reads the setup as not set (Off), and pasting them again
  fixes it.
- **The nightly prod→dev copy** blanks the secrets and resets the row
  (`deploy/railway-sync/scrub.sql`), so dev never holds prod's setup.
- The uptime monitor is its own Railway service. A change to `check.sh` ships
  only when that service rebuilds; check its latest deployment after a
  release.

## Cloudflare Worker deploys

- Deploy the frontend Workers with `deploy/cloudflare/deploy.sh <prod|dev>` —
  it builds, deploys, and smoke-checks every public hostname through
  Cloudflare. Don't run bare `wrangler deploy`.
- **Every public hostname must be declared in
  `deploy/cloudflare/wrangler.toml` routes** (`custom_domain = true`).
  Deploys reconcile custom domains against the file; a domain attached only
  via the CF dashboard gets its DNS record + cert deleted by the next deploy
  → sitewide 523 while Railway stays green.
  See `docs/debug-notes/2026-07-13-cloudflare-worker-custom-domain-deleted.md`.
- Pushes to `main` and `dev` auto-deploy their Worker via
  `.github/workflows/deploy-frontend.yml` (needs `CLOUDFLARE_API_TOKEN` repo
  secret); the branch picks the target (`main` → prod Worker). The Railway
  production environment also tracks `main` (the `prod` branch is retired,
  2026-07-20), so a `dev`→`main` merge is a full release. The `uptime-monitor` Railway cron
  (`deploy/railway-uptime/`) probes prod every 5 min as the backstop.
- **Browser security headers live in `apps/frontend/public/_headers` under
  `/*`** (CSP, frame, nosniff, referrer, permissions). Cloudflare applies them to
  what the Worker fetches from `ASSETS` and to the SPA fallback built from
  `index.html`, so don't duplicate them in `deploy/cloudflare/worker.js`.
  Every CSP change must also bump the `csp-rev` meta in `index.html`: the
  service worker serves navigations from its precached index.html *with the
  headers it was cached with*, and only re-precaches when the file's bytes
  change.
- **The real client IP reaches the backend as `X-Client-IP`**, set by the
  Worker from `CF-Connecting-IP`. Railway rewrites `X-Forwarded-For` to a
  Cloudflare egress address shared by every user, so anything keyed per IP
  must read `X-Client-IP`.  In the backend that means `lib/clientIp.ts`: `full`
  to store, `key` (IPv6 grouped by /64) for a limiter.  A limit that would
  lock people out when every request looks like the same few Cloudflare
  addresses must skip itself while `X-Client-IP` is absent, as the per-IP
  login budget does.

## Fleet agent image

- `apps/fleet-agent/` ships as `ghcr.io/jinhuw/fleet-agent:<root version>`.
  It carries the ERP's version but is not part of the ERP's deploy: neither
  Railway nor the Worker deploy builds it.
- Push it from the Mac with
  `trackers/facebook/scripts/push-fleet-images.sh --only agent`
  (`--no-push` builds only).  The `fleet-agent` job in
  `.github/workflows/fleet-images.yml` skips itself unless the repository
  variable `GHCR_PRIVATE_CONFIRMED` is `yes`.
- **Never re-push a tag.**  A fix after a push gets a new version.
- A host runs a new agent only when someone re-runs its `docker run`
  (`apps/fleet-agent/README.md` → *Run on a host*).  That leaves running
  workers alone; anything that restarts a worker is a Facebook login (root
  AGENTS.md → *First rule*).
- Registry, credentials and the host checklist:
  `docs/superpowers/plans/2026-10-24-erp-fleet/HOSTS.md` → *Registry* and
  *Host prep checklist*.

## Ops alerts → Telegram

Every ops alert goes to the "Homelab Alerts" Telegram forum group
(`-1004378564833`), one topic per source:

| Topic (thread id) | Source | Sends as |
| --- | --- | --- |
| Railway · Deploy failed (2), · Crashed (3), · CPU/RAM (4), · Volumes (5) | Railway webhooks → relay `POST /` | `@Jinhu_homelab_bot` |
| ERP · Uptime (15) | `deploy/railway-uptime/check.sh` → relay `POST /alert`, and the relay's own cron | `@Jinhu_homelab_bot` |
| Reddit · Workers (16), · Errors (17) | the reddit api's watch → relay `POST /alert` | `@Jinhu_homelab_bot` |
| WeChat · Daily report (28) | memtrade's daily run on the Mac (`src/alert.ts`, `scripts/daily-report.sh`) → relay `POST /alert` | `@Jinhu_homelab_bot` |
| Homelab · Prometheus (12) | Alertmanager on `10.10.60.5` (0.28.1+; 0.27 has no `message_thread_id`), its own `telegram_configs` | `@Jinhu_homelab_bot` |
| Facebook · Fleet ops (13), · Releases (14) | the facebook coordinator and `scripts/deploy.sh` (`TELEGRAM_OPS_CHAT_ID`, `TELEGRAM_TOPIC_OPS`, `TELEGRAM_TOPIC_RELEASES`) | `@recycle_facebook_alerts_bot` |

The buyers' lead alerts (the reddit leads group, Facebook's
High/Medium/Low topics) are not ops alerts and stay where the buyers read
them.

The Alertmanager and facebook settings live outside this repo. Alertmanager's
are in `/srv/homelab_monitoring/config/alertmanager/alertmanager.yml` and
`docker/core/alerting.yml` (image tag) on `ubuntu@10.10.60.5`. That tree is
rsynced from a clone of `JinhuW/homelab-monitoring`, so the clone has to
carry the same edit or the next push reverts it. Facebook's are in the
homelab VM's `configs/secrets.env`, read by the coordinator alone; change
them and recreate only `rs-coordinator`.

- **The relay** is the `railway-alerts` Worker (`deploy/railway-alerts/`,
  `https://railway-alerts.jinhuwang1127.workers.dev`). All seven Railway
  projects in the workspace send it one webhook each. Events: deploy failed,
  crashed, OOM-killed, and CPU/RAM monitor and volume alerts, triggered and
  resolved. PR environments are left out.
- **Our own senders use `/alert`.** They post
  `{topic, status, title, lines, link}` with the `ALERT_TOKEN` bearer, and
  only `TOPICS` in `deploy/railway-alerts/wrangler.toml` maps a topic key to
  a thread. A key or event without a topic, or whose topic was deleted, goes
  to General.
- **One bearer per route.** `WEBHOOK_SECRET` belongs to the Railway webhooks.
  `ALERT_TOKEN` has three holders:
  - `uptime-monitor`, as `ALERT_TOKEN`;
  - the reddit `api`, as `OPS_ALERT_TOKEN`;
  - memtrade, as `~/Projects/wehat_ai/memtrade/.ops-alert-token` (0600,
    gitignored).

  Rotating it means `wrangler secret put ALERT_TOKEN` and updating all three.
- **It also checks the ERP itself** (`checkErp`, cron `*/5`), because the
  uptime monitor runs on Railway and stops with it: on 2026-12-13 every
  project was down for 11.5 hours and nothing said so. It asks the Railway
  origin's `/api/health` (`ERP_HEALTH_URL`), alerts to ERP · Uptime after two
  failed runs, reminds every 6 hours and says when it is back. In an ordinary
  outage both monitors post. Its state is one key, `erp-watch`, in the KV
  namespace `railway-alerts-state`, absent while the ERP is up.
- It runs on Cloudflare so an alert still gets out while Railway is down.
  Deploy with `npx wrangler@4.146.0 deploy` from that directory, with
  `CLOUDFLARE_API_TOKEN` unset.
- **The homelab's Alertmanager sends as the same bot.** Revoking its token in
  BotFather breaks both senders until each has the new token: run
  `wrangler secret put TELEGRAM_BOT_TOKEN` here, and update Alertmanager's
  config. A new topic comes from the Bot API's `createForumTopic` (the bot is
  an admin with Manage Topics), and its id goes into `TOPICS`.
- **Railway webhook headers can't be set from the CLI.** The CLI's OAuth token
  gets "Not Authorized" on `notificationRuleUpdate`, and the Railway MCP tools
  don't take headers. Rotating `WEBHOOK_SECRET` means
  `wrangler secret put WEBHOOK_SECRET`, then a new `Authorization: Bearer …`
  on all seven webhooks. Either paste it into each project's Settings →
  Webhooks, or call `notificationRuleUpdate` from a logged-in dashboard tab.
  `channelConfigs` is `[{type: "webhook", url, headers: {Authorization: "Bearer …"}}]`:
  `headers` is a map, and the list-of-`{name, value}` form is refused as
  "Invalid channel config".
- Railway's `Test Webhook` events have an empty `details` and no service,
  and Railway documents only the deployment shape. So the Worker lists
  whatever monitor and volume fields arrive, and logs each payload to the
  Worker's observability logs.

## Reading Railway logs

- **`railway logs --since 14d` returns the current deployment only.** For a
  real window, list deployments (`railway deployment list --limit 100 --json`)
  and pull each non-SKIPPED one.
- **Railway files all stderr as `error`.** That is a property of the stream,
  not of the message:
  - **Postgres:** every pgBackRest INFO line and every `LOG: checkpoint` line
    is tagged `error`. Don't alert on, or count, Postgres `@level:error`.
    Filter to what Postgres itself calls a problem:
    `railway logs -s Postgres --filter '"ERROR:" OR "FATAL:" OR "PANIC:"'`.
    The hourly `pgbackrest-watcher: stanza-create: exited rc=50 … unable to
    acquire lock` is the image's watcher losing a race to `archive-push`;
    backups are fine while `backup command end: completed successfully`
    appears daily.
  - **Our crons** (`pg-r2-backup`, dev `db-sync`) print nothing on stderr on a
    good run. A line at `error` there is a failed run.
- **Expected warns on the backend:** `fleet proxies failed their check`
  (1–4 of 30 is ordinary proxy churn; the history is in `fleet_proxy_checks`),
  `inbox poll failed` (once per IMAP outage), `tracking refresh failed`.
  `scan failed` at warn is a bad picture or a dropped upload; at error it is
  ours.
- **A failed database login** reads
  `FATAL: password authentication failed for user "postgres"`. One is a stale
  password somewhere; see `docs/railway-postgres-credentials-runbook.md`.

## Performance evidence

Request and page-load timing lives in Prometheus, not in the ERP (v1.482.0).
The backend serves it at `/metrics` (`apps/backend/src/metrics.ts`), and the
homelab Prometheus on `10.10.60.5` scrapes it every 30 s through the Worker as
the `recycle-erp-backend` job. Grafana's `recycle-erp` dashboard draws it.

- **Access.** The Worker forwards the exact path `/metrics` and adds the proxy
  secret. The backend then wants `Authorization: Bearer $METRICS_TOKEN`, set on
  the Railway `backend` service of each environment. In production an unset
  token answers 404; elsewhere it leaves `/metrics` open for local work.
  Prometheus reads it from `config/prometheus/erp_metrics_token.secret` (dev:
  `erp_metrics_token_dev.secret`) under `/srv/homelab_monitoring` on
  `10.10.60.5`. The files exist only on the host: `*.secret` is gitignored and
  kept out of the rsync's `--delete`. Rotating means a new Railway variable,
  which redeploys, then the same file and `POST /-/reload` to Prometheus. Dev
  is scraped as `recycle-erp-backend-dev`.
- **Series.** `http_request_duration_seconds` and `http_requests_total` by method,
  matched route and status; `web_page_{load,lcp,ttfb}_seconds` by shell and page.
  Every series carries `release`. Counters restart on each deploy, which `rate()`
  and `increase()` absorb.
- **Retention is 15 days.** Older evidence is gone, so compare a release
  against the one before it soon after it ships.

Start optimization work from these, not from a feeling:

1. Rank by total time. A route called 40,000 times at 80 ms costs more than one
   called twice at 8 s:
   `topk(20, sum by (method, route) (increase(http_request_duration_seconds_sum{job="recycle-erp-backend"}[7d])))`.
   Traffic no person waits on, which is fleet workers and hosts, memtrade's push,
   health checks and the scrape itself, can be dropped with
   `route!~"/api/fleet/worker.*|/api/fleet/hosts/:id/(desired|stopped|tickets|report)|/api/wechat-market/push/.*|/api/health|/metrics"`.
2. Change it, and ship it as its own version where you can. A release that
   bundles several changes can't separate them.
3. Compare the two versions:
   `histogram_quantile(0.95, sum by (le, release) (increase(http_request_duration_seconds_bucket{route="/api/orders/:id"}[3d])))`.
   Read `sum by (release) (increase(http_requests_total{…}[3d]))` first. Each
   release sees different traffic, and a low-sample p95 means little.
4. For page loads, use
   `histogram_quantile(0.75, sum by (le, page) (increase(web_page_lcp_seconds_bucket[7d])))`.

Limits:
- Percentiles are bucket estimates, so a small move inside one bucket isn't
  evidence.
- Request time stops when the handler returns, so it doesn't cover the network
  or the browser.
- The `client timing` log line still has the fields the histograms leave out,
  such as API calls per load and connection speed.
- Nothing records per-query time. `pg_stat_statements` would, but enabling it
  restarts the prod database, so ask the owner first.

## Infrastructure (Terraform)

- `infra/terraform/` owns Cloudflare side: R2 attachments bucket, custom
  domain, scoped API token.  State lives in the `recycle-erp-tfstate` R2
  bucket.  See [the Terraform module design][4].
- The attachments bucket carries `prevent_destroy = true`.  If you need to
  destroy it, edit the lifecycle block in the same change — don't pass
  `-target` flags to work around it.

[3]: ../../docs/superpowers/specs/2026-05-16-docker-migration-design.md
[4]: ../../docs/superpowers/specs/2026-05-17-cloudflare-terraform-module-design.md
