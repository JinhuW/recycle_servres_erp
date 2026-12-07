# Reddit tracker — `trackers/reddit/`

Reddit for-sale monitor: new posts arrive from the redditapis.com webhook (or,
with OAuth credentials, from the workers' own poll), an OpenRouter model judges
each post, and buy-worthy listings go to Telegram once each. Read `README.md`
for what it does and how to run it; this file is only about traps and
conventions. The root [AGENTS.md](../../AGENTS.md)
has the repo map and workflow.

## Where it sits in the monorepo

- **A standalone pnpm project.** It has its own `pnpm-workspace.yaml`,
  `pnpm-lock.yaml` and Dockerfile, and is not part of the root workspace. Run
  every command from this folder: `pnpm install`, `pnpm typecheck`, `pnpm test`.
  Root `pnpm` commands and root CI never see it.
- **The ERP drives it over HTTP.** `apps/backend/src/routes/tracker.ts` proxies
  an allowlist (`GET /api/workers`, `DELETE /api/workers/:id`,
  `GET|POST /api/rules`, `PATCH|DELETE /api/rules/:id`,
  `GET|POST /api/subreddits`, `PATCH|DELETE /api/subreddits/:name`,
  `POST /api/subreddits/vendor-sync`,
  `GET /api/matches`, `GET /api/stats`, `GET /api/prompt-stats`, `GET /api/analytics`,
  `GET /api/seen`,
  `PUT|DELETE /api/prompt-candidate`, `POST /api/prompt-candidate/promote`,
  `PUT /api/settings/llm_model`, `GET|PUT /api/settings/eval_stall_alert_min`,
  `GET|PUT /api/settings/llm_max_tokens`, `GET|PUT /api/settings/llm_credit_alert_usd`
  and no other settings key)
  for the ERP's Monitors ▸ Reddit page. Changing one of those response shapes,
  or adding a route the page needs, is a change to both sides; see the root AGENTS.md
  under *Contracts*. Keep the tracker backward-compatible until the ERP release
  ships, because the two deploy separately.
- **Versioning.** There is no release process. OCI images are tagged with the
  short commit SHA (now a monorepo SHA) plus `latest`.
- **History.** It was imported from the archived `JinhuW/reddits_tracker`
  repo, so commit hashes cited before 2026-10-16 resolve only there.

## Read before changing these

- **Anything about fetching posts** →
  [docs/debug-notes/reddit-new-rss-404.md](docs/debug-notes/reddit-new-rss-404.md).
  Reddit has no logged-out route left: the JSON API is 403-blocked and the
  Atom feeds were withdrawn in November 2026, and the tracker's RSS code is
  gone. Posts come from the redditapis.com webhook (`poll_source`, README
  *Post source*); reading Reddit directly needs OAuth (`src/redditOAuth.ts`),
  whose `x-ratelimit-*` headers drive the pacer. Don't bring back an
  anonymous reader.
- **The Dockerfile CMD or shutdown path** →
  [docs/debug-notes/signals-must-reach-node.md](docs/debug-notes/signals-must-reach-node.md).
  node must be PID 1 or SIGTERM never reaches the shutdown handler.
- **A `logger.warn`/`error` call, or a loop's error handling** → README
  *Ops alerts*. Every warn/error line reaches the ops Telegram group. One
  logged in a loop's scope also counts that iteration as failed, and three in
  a row page. Something routine belongs at `info`.
- **Telegram delivery or `telegram_chat_ids`** →
  [docs/debug-notes/telegram-supergroup-migration.md](docs/debug-notes/telegram-supergroup-migration.md).
  A group upgraded to a supergroup gets a new `-100…` chat id, and every alert
  to the old id fails.
- **The eval prompt, rules, `src/llm/` or the response schema** →
  [docs/prompt-evaluations/](docs/prompt-evaluations/). Every verdict is
  scored by prompt version, so a wording change belongs in a candidate trial
  with its numbers written up, not straight in `eval_prompt`.
- **The response schema** (`RESPONSE_JSON_SCHEMA` in `src/llm/index.ts`) is part of
  every prompt version's identity, through `RESPONSE_SCHEMA_ID` in the hash.
  Changing the schema starts every version afresh, so give the new shape a
  new id, and measure it first. `reasoning` comes before `is_target` because
  structured output writes fields in order: with the verdict first, the model
  committed before it counted.
- **`scripts/deploy-workers.sh` or `GHCR_READ_TOKEN`** →
  [docs/debug-notes/ghcr-read-token-dead.md](docs/debug-notes/ghcr-read-token-dead.md).
  The pull token is a classic PAT that dies silently; check it with one
  `curl` before deploying.
- **The multi-arch image build failing for `linux/amd64`** →
  [docs/debug-notes/amd64-image-build-crashes-node.md](docs/debug-notes/amd64-image-build-crashes-node.md).
  The emulator colima registers can crash node with an `uv__io_poll`
  assertion. Re-register it with `tonistiigi/binfmt`, and don't drop amd64:
  part of the fleet is E2.1.Micro.
- **Provider API keys (`llm_keys`, `src/llm/keys.ts`)**. The ERP's
  Settings ▸ AI models is the writer, through `PUT|DELETE /api/llm-keys/:provider`.
  Keys are stored in plain text, the same trust level as the Railway env
  vars, and kept out of `settings` because `GET /api/settings` returns every
  row. `GET /api/llm-keys` shows `configured`, `last4` and `available` of
  the stored key; no route or log line may return a key (`evaluatePost`
  redacts it from error messages). Calls read only stored keys. The
  `*_API_KEY` env vars are copied into `llm_keys` once per provider
  (`importEnvKeys`, marked in `llm_keys_env_imported` so a key the ERP
  removes never comes back) and are ignored after that. Only the api
  imports, after its boot and only a key the provider accepts: with every
  process importing, the first to boot won, and that was once a dead key
  ([debug note](docs/debug-notes/dead-llm-key-never-paged.md)). A model whose provider has no key is
  refused by the settings and candidate routes, and the evaluate loop claims
  nothing while the live model has none, so posts never burn attempts on it.
  A key the provider refuses, or an account out of credit, is treated the
  same way: the adapters mark those errors `fatal`, and the loop defers the
  batch with `deferPost` and blocks the provider for 5 minutes instead of
  calling `releasePostFailure`. A candidate's refusal blocks only the
  candidate's model, so the live verdicts go on. A new error class that belongs to the account
  goes in the adapter's `fatal`, not in a per-post retry.
  `DELETE /api/llm-keys/:provider` answers 409 while the live or candidate
  model runs on that provider.

- **`service_secrets` (`src/secrets.ts`)** holds secrets the ERP pushes for
  the tracker's own calls to other services; the first is `redditapis_key`.
  The rules of `llm_keys` apply: plain text, never in `settings`, and no
  route or log line may return a value (`GET /api/secrets` shows `last4`).
  A new secret is a new name in `SECRET_NAMES`, not a new table or env var.
- **The vendor sync (`src/loops/vendorSync.ts`)** changes a paid
  subscription. It never empties the monitor and never removes more than
  half its list in one pass, and its failures log at `info`: the watch pages
  "vendor monitor out of sync" from `vendor_sync_state` once one has lasted
  45 minutes.

## Design invariants

Breaking any of these breaks the fleet. The tests that cover them are
`tests/claims.test.ts`, `tests/poll.test.ts`, `tests/pipeline.test.ts` and
`tests/reactions.test.ts`.

1. **One Reddit request per poll cycle, not one per subreddit.** The poll loop
   claims a batch and fetches it through the `r/a+b+c` multireddit path.
   Splitting it into per-subreddit requests multiplies rate-limit usage for no
   gain.
2. **Take the rate-limit slot before claiming.** A claim held while waiting on
   the pacer hides those subreddits from every other worker.
3. **Claims are advisory with a TTL, checked inline in the claim query.** No
   reaper process, and no lock held across an HTTP call.
4. **`reddit_id` is the dedup key.** Never insert posts without
   `ON CONFLICT DO NOTHING`, and never alert from anything other than a claimed
   `target` row.
5. **Secrets in env, business config in the `settings` table.** If a change
   should reach a running fleet without a redeploy, it belongs in the database.
   Provider API keys are not env either: the ERP pushes them into
   `llm_keys`, and the old env vars are only imported once.
6. **A candidate prompt never reaches buyers.** Its verdicts go to
   `candidate_verdicts` and never touch `posts.status`. A post only the
   candidate flags is reviewed in the dev chat from the evaluate loop, by the
   worker that judged it; `rejected` is terminal, so that happens once.
7. **Only the api process polls `getUpdates`.** Telegram allows one poller per
   bot token, and a second one splits the reactions between them. The
   reactions loop starts only in the api role with `ALERT_TRANSPORT=telegram`.
   The Facebook tracker uses a different bot, so the two never collide.
8. **The Telegram user session lives in the api alone.** Used from two IPs
   at once it gets revoked. Workers only stand down while
   `telegram_state.user_sender_at` is fresh. They never open the session.
   Even two api copies during a redeploy must not overlap: the api connects
   only after `acquireUserSender` succeeds, and disconnects before
   `releaseUserSender`.

## Conventions

- TypeScript only, Google style, with `.ts` extensions on relative imports.
  tsx and vitest resolve them, and nothing is emitted. (The ERP apps use
  extensionless imports; don't copy code across without fixing them.)
- Raw SQL through postgres.js. No ORM.
- New schema goes in a new `migrations/000N_*.sql`; never edit an applied file.
  This database is separate from the ERP's: both runners key a
  `schema_migrations` ledger by filename and both start at `0001_init.sql`, so
  the two must never share a database. `scripts/migrate.ts --reset` drops every
  table in `public`.
- A new migration updates the Reddit section of the root `docs/DATABASE.md`,
  and its *As of* line, in the same PR.
- Tests run against real Postgres (`docker compose up -d postgres`, on
  `127.0.0.1:5433`). The claim logic depends on `FOR UPDATE SKIP LOCKED`, which
  fakes do not reproduce.
- There is **no CLI** by design. The HTTP API is the only admin surface, so a UI
  can do everything an operator can. `scripts/redditapis-monitor.ts` is not an
  exception: it configures the vendor's monitor, not the tracker. The api
  syncs the monitor's subreddit list itself (`src/loops/vendorSync.ts`); the
  script stays for setup, status, test and redrive. Both use the client and
  helpers in `src/redditapis.ts`, and the script re-exports them for its
  tests.
- `ALERT_TRANSPORT=console` prints alerts to stdout instead of Telegram, which
  is useful locally and makes the bot token optional.

## Deploying

- **Railway project `reddits-tracker`** has services `api` (`ROLE=api`),
  `worker` and `Postgres`, and `.railway/railway.ts` sets both app services to
  the Dockerfile builder (Railway stopped reading `railway.toml` on
  2026-12-01). Change it with `railway config plan`, then `railway config
  apply`. It is a whole-project file: a resource missing from it is deleted on
  apply, so keep Postgres and its volumes listed. Variables are not managed
  by it. The app services are
  deployed by CLI upload from this folder, not from GitHub, so merging code
  does not deploy it.
- **Run `railway status` first, every time.** It must show project
  `reddits-tracker`. The Railway CLI uses the *closest linked ancestor
  directory*, and the repo root is linked to the ERP project
  `recycle-erp-experiment`. From an unlinked folder, `railway up` ships this
  code into the ERP backend. If this checkout isn't linked, run
  `railway link` (project `reddits-tracker`, env `production`). Then run
  `railway up --service <api|worker> --detach`.
- **OCI worker fleet: stopped on 2026-11-18 (RS-603).** The VMs existed to
  poll Reddit from many IPs. Posts now arrive by the redditapis.com webhook,
  so their tracker containers were stopped and removed, and their fleet rows
  deleted. The Railway `worker` alone runs evaluate and notify. The VMs still
  exist (terraform state unchanged). Don't redeploy them unless polling comes
  back, for example with OAuth across many IPs. To bring them back:
  1. Build the multi-arch image `ghcr.io/jinhuw/reddits_tracker:<sha>` with
     `docker buildx … --push .` from this folder.
  2. Run `scripts/deploy-workers.sh <sha>`.

  `scripts/secrets.env` and `infra/terraform/terraform.tfvars` are gitignored
  local files.
- **Deploy only what is merged, or merge right after.** Railway runs the folder
  uploaded last, so a deploy from `dev` removes anything that was live from an
  unmerged branch. That took the webhook route down for two days
  ([debug note](docs/debug-notes/deploy-from-dev-removed-unmerged-webhook.md)).
  After a deploy, `POST /webhooks/redditapis` must answer 401, not 404.
- After any deploy, walk through "Verifying a deployment" in `README.md`.

## Local gotchas

- `pnpm` build approvals live in `pnpm-workspace.yaml` under `allowBuilds:`,
  not in `package.json`. esbuild must be allowed or every pnpm command exits 1.
- To kill a locally started worker, signal the innermost node process, not the
  pnpm wrapper (see the signals debug note).
- The compose Postgres has a fixed `container_name: reddits_tracker_pg`. Only
  one copy can run at a time, whichever checkout started it.
