# Recycle Servers — monorepo

Recycle Servers LLC, a used-server and parts business in Denver, runs on this
repo. It holds two things:

- The **ERP**: purchasing, inventory, sales and finance (`apps/`, `packages/`).
- Two **listing monitors** that find it buying leads (`trackers/`).

[README.md](./README.md) covers what the ERP does. This file is the map and the
rules that hold everywhere. Each area keeps its own conventions in its own
`AGENTS.md`; read that file before working there.

## First rule: never log a Facebook account in without a reason

Before anything else in this repo: **don't cause a Facebook login unless the
task can't be done without one.** Every login risks a checkpoint, and a
checkpointed account is usually lost. On 2026-10-24, 26 of the fleet's 41
accounts were parked on `SESSION_EXPIRED` or `CHECKPOINT`.

Each of these is a login:

- **Starting a worker container.** `docker restart`, `docker compose up
  --force-recreate`, `trackers/facebook/scripts/deploy.sh` (it restarts the
  workers) and `rsc fleet release` all open a new browser that restores the
  account's session. The login ledger (`rsc vault logins`) records each one as
  `boot`.
- **A worker the ERP's fleet agent starts.** `apps/fleet-agent/` starts,
  restarts or replaces worker containers when a host's capacity rises or a
  release rolls on the ERP's Hosts tab, and when a worker exits. Raising a
  capacity by three is three logins.
- **Re-login** on the ERP's or the console's worker page
  (`POST /v1/workers/{id}/relogin`).
- **Deleting or replacing a saved session** (`trackers/facebook/configs/sessions/`).

So:

- Never restart a worker to make a sweep start sooner, to pick up a setting
  faster, or to see if it helps. Wait for its schedule.
- Ship changes that need new containers in one deploy, not one restart each.
- Ask the owner before any restart or re-login the task doesn't strictly need.
- An idle worker won't notice an edit to its config. The monitor watches its
  config directory, and a host-side write to the bind-mounted `config.toml`
  raises no event there. That is not a reason to restart it.

## Map

| Path | What | Stack | Runs on | Versioned by | Agent doc |
| --- | --- | --- | --- | --- | --- |
| `apps/backend/` | ERP API | Hono, Node 24, Postgres 18 (local compose still 16), raw SQL | Railway `recycle-erp-experiment` → `backend` | root `package.json`, `v*` tags | [apps/backend/AGENTS.md](apps/backend/AGENTS.md) |
| `apps/frontend/` | ERP UI, desktop + mobile PWA | Vite, React | Cloudflare Workers `recycle-erp-prod` / `-dev` | root | [apps/frontend/AGENTS.md](apps/frontend/AGENTS.md) |
| `apps/fleet-agent/` | Docker-host agent: keeps each host's Facebook workers matching what the ERP desires, over `/api/fleet/hosts/:id/*` | TS, Node 24, no runtime deps, Docker CLI through the mounted socket | One container per fleet Docker host | root (the image is tagged with the root version; see `docs/agents/erp-ops.md`) | [apps/fleet-agent/AGENTS.md](apps/fleet-agent/AGENTS.md) |
| `packages/shared/` | Types and helpers both apps import | TS source, no build step | — | root | [packages/shared/AGENTS.md](packages/shared/AGENTS.md) |
| `deploy/` `backup/` `infra/` | ERP ops: Worker deploy, ops-alert relay Worker, prod→dev sync, uptime cron, R2 backup, Terraform | shell, Docker, Terraform | Railway crons, Cloudflare | root | [docs/agents/erp-ops.md](docs/agents/erp-ops.md) |
| `trackers/reddit/` | Reddit for-sale monitor: takes new posts from the redditapis.com webhook (Reddit's RSS is gone), LLM-judges posts, alerts Telegram | Hono, Node 24, Postgres; **standalone pnpm project** | Railway `reddits-tracker` (`api`, `worker`); the OCI worker fleet is stopped | its `package.json`, no tags | [trackers/reddit/AGENTS.md](trackers/reddit/AGENTS.md) |
| `trackers/facebook/` | Facebook Marketplace fleet: coordinator, console, worker entrypoint (`rs_worker`), poster, messenger, router, `rs_fleetd` | Python, FastAPI, Playwright | Homelab VM `10.10.10.73` (coordinator, console; Compose) + fleet Docker hosts, where `apps/fleet-agent/` runs the workers + Railway Postgres `facebook-tracker` | `VERSION`, its `CHANGELOG.md`, `facebook-tracker/v*` tags | [trackers/facebook/AGENTS.md](trackers/facebook/AGENTS.md) |

## Boundaries

- **The root pnpm workspace is `apps/*` and `packages/*` only.**
  `trackers/reddit/` has its own `pnpm-workspace.yaml` and lockfile, so run its
  commands from inside it (`cd trackers/reddit && pnpm test`). Root `pnpm`
  commands never reach it. `trackers/facebook/` is Python with venvs in its own
  folder.
- **No workflow tests the trackers**, so run a tracker's own suite before
  pushing a change to it. Root CI is filtered to ERP paths, with two
  exceptions. `fleet-images.yml` also fires on `facebook-tracker/v*` tags to
  build the worker image, and skips itself until a private mirror of the
  vendored monitor and a private image package are set up. `backend-tests.yml`
  also fires on `trackers/facebook/configs/master.toml`, because an ERP test
  (`apps/backend/tests/fleet-scheduler.test.ts`) reads the live fleet
  config; it runs the ERP suites, not the tracker's.
- **The ERP and the trackers share no code and no database.** They talk only
  over the HTTP contracts below.

## Contracts

The ERP proxies manager-only admin traffic to each tracker. Each row is one
contract, and both sides change together.

| ERP side | Tracker side | Backend env | Test |
| --- | --- | --- | --- |
| `/api/tracker/*` → `apps/backend/src/routes/tracker.ts` (allowlist: workers, rules, subreddits, matches, stats, prompt-stats, analytics, seen, prompt-candidate, the settings `settings/llm_model`, `settings/eval_stall_alert_min`, `settings/llm_max_tokens` and `settings/llm_credit_alert_usd` (by key, nothing else), a read of `llm-keys`, whose per-provider `available` gates the tracker's model pickers, and `subreddits/vendor-sync`; plus `secrets/redditapis_key`, which is not forwarded: the ERP seals the key in `tracker_secrets` and pushes it to the tracker's `/api/secrets/redditapis_key`, `lib/trackerSecrets.ts`); UI `pages/desktop/DesktopTracker.tsx` + `lib/tracker.ts` | `trackers/reddit/src/api.ts`, Bearer `API_TOKEN` | `TRACKER_API_URL`, `TRACKER_API_TOKEN` | `apps/backend/tests/tracker-routes.test.ts`, `tracker-secrets.test.ts` |
| Server-side, no browser route: saving or removing a key on Settings ▸ AI models (`PUT`/`DELETE /api/ai/keys/:provider`, `routes/aiModels.ts`) pushes it with `pushKeyToTracker` (`src/ai/keys.ts`), as does the one-time boot import of the old env keys (`importEnvAiSettings`); `POST /api/ai/keys/:provider/sync` pushes a saved key, or a removal the tracker missed, again | `PUT`/`DELETE /api/llm-keys/:provider` in `trackers/reddit/src/api.ts`, stored in `llm_keys`, the only keys the tracker reads; Bearer `API_TOKEN` | `TRACKER_API_URL`, `TRACKER_API_TOKEN` | `apps/backend/tests/ai-keys.test.ts`, `trackers/reddit/tests/api.test.ts` |
| `/api/coordinator/*` → `routes/coordinator.ts`, noVNC relay `src/vncBridge.ts`, and the proxy round in `src/fleet/proxyHealth.ts` (`/v1/proxies/health`, server-side); UI `DesktopCoordinator.tsx`, `FleetAccounts.tsx`, `FleetWatch.tsx` + `lib/coordinator.ts` | rs_console, `trackers/facebook/rs_console/`, at `fbc-api.recycleservers.com`, Bearer `RS_CONSOLE_TOKEN` + Cloudflare Access | `COORDINATOR_API_URL`, `COORDINATOR_API_TOKEN`, `COORDINATOR_ACCESS_CLIENT_ID` / `_SECRET` | `apps/backend/tests/coordinator-routes.test.ts`, `fleet-proxy-health.test.ts` |

One contract runs the other way. **memtrade** (on the office Mac, outside
this repo, at `~/Projects/wehat_ai/memtrade`) pushes its daily WeChat market
report to `/api/wechat-market/push/*` (`routes/wechatMarket.ts`) with a
`wechat:write` service-client token, and with the same token polls
`/push/reruns/claim` every minute for a day a manager asked to have redone,
then reports through `/push/reruns/<id>/finish`. A claim for the day still in
progress (Run now) adds `untilNow: true` and `until`; memtrade reads that day
up to `until` and pushes it with `partial: true` (its half is
`docs/handoffs/memtrade-run-until-now.md`). A partial push for a day already
stored in full is refused with `409 day_complete`, and a claim for a Run now
whose day has ended comes back as a plain re-run. memtrade names a day by the midnight
(China time, `Asia/Shanghai`; `WECHAT_REPORT_TZ` has to match memtrade's `timezone`) its window ends; the ERP stores and shows it by the day it starts, and
converts at the push routes (the `:date` memtrade pushes to and the `date` a
claim returns are memtrade's). The payload is
`packages/shared/src/wechatMarket.ts` on this side and memtrade's `src/erp.ts`
on that one; test `apps/backend/tests/wechat-market.test.ts`. The ERP side has
to keep accepting what the deployed memtrade sends.

A second one does too. The **Facebook chat bridge** (a Chrome extension,
outside this repo at `facebook_messager_extenion/` in the workspace) pushes the
owner's Marketplace conversations to `/api/fb-chat/push/*` (`routes/fbChat.ts`)
with a device token it got from the open `POST /api/fb-chat/enroll` and a
manager approved (older installs: a `fbchat:write` service-client token), and
with the same token long-polls
`/push/outbox/claim` for replies typed in Telegram, then reports through
`/push/outbox/<id>/result`. It also asks `/push/config` about once a minute
for the settings set on Leads ▸ Facebook ▸ Settings, sending the fields it
understands; that list is open, so a new setting needs only an extension
release. The payload is `packages/shared/src/fbChat.ts` on
this side and the extension's `src/shared/hub-contract.ts` on that one; test
`apps/backend/tests/fb-chat.test.ts`. The ERP side has to keep accepting what
installed extensions send.

Two more callers dial in to the ERP's fleet API (`routes/fleet.ts`, mounted
at `/api/fleet`), with tokens the ERP mints. Both reach it through the
Cloudflare Worker (`deploy/cloudflare/worker.js`), never the Railway origin:

| Caller | ERP side | Auth | Test |
| --- | --- | --- | --- |
| Fleet agent, `apps/fleet-agent/src/client.ts` | `GET /api/fleet/hosts/:id/desired`, `POST …/stopped`, `…/tickets`, `…/report` in `apps/backend/src/fleet/hosts.ts` | Bearer host token (`hostAuth`, `src/fleet/auth.ts`) | `apps/backend/tests/fleet-hosts.test.ts` |
| The Facebook worker image in fleet mode: `trackers/facebook/rs_worker/entry.py` (`claim`), the vendored monitor's fleet mode (`heartbeat`, `next-task`, `events`, `session`, `profile-launch`), `rs_worker/vnc_relay.py` (`vnc`) | `/api/fleet/worker/*` in `src/fleet/claim.ts` and `src/fleet/vnc.ts` | a single-use claim ticket (or, from older agents, the host token) for `claim`, then the worker token the claim returns | `fleet-claim.test.ts`, `fleet-claim-tickets.test.ts` |

The Worker is part of the claim contract: on a successful claim it adds the
shared worker env (`FLEET_WORKER_ENV`), and for a cloak device the
CloakBrowser key, to the answer. `FLEET_FORWARD_URL` can send these calls to
another ERP. A change to the worker routes is also a change to the monitor
fork, at the revision `trackers/facebook/VENDOR.md` pins. A deployed agent or
worker image outlives an ERP release, so the ERP keeps accepting what the
images in the field send. The written contract is
`docs/superpowers/plans/2026-10-24-erp-fleet/CONTRACTS.md`.

Some changes touch both sides of a contract: a new or reshaped tracker endpoint
a page needs, or one the ERP allowlist proxies. Make those in one PR: the
tracker, the ERP route's allowlist, the frontend client, and the ticket. Each
side still deploys on its own, so ship the tracker side first and keep it
backward-compatible until the ERP release reaches `main`.

## Secrets and configuration: set in the UI, not in env vars

A new secret, API key, model choice, threshold or other tunable is set on an
ERP page and stored in the database. Don't add an env var for it. A manager
can then change it without a deploy or a Railway login, and every service
reads the same value. This holds for the trackers and the extension too: they
take their settings from the ERP over HTTP, not from their own env.

- **Plain settings** go in `workspace_settings`. Each needs a validator in
  `KNOWN_SETTINGS` (`routes/workspace.ts`), a field on a Settings page, and a
  cache invalidated on write, so a change applies within a minute with no
  restart.
- **Secrets** are sealed with `lib/sealed.ts` under their own HKDF-derived key
  (`aiKeysKey` in `src/ai/keys.ts` is the model). The column must be named
  `*_enc` so the nightly prod→dev scrub (`deploy/railway-sync/scrub.sql`)
  clears it. Any other name needs its own line in `scrub.sql` and a case in
  `tests/sync-scrub.test.ts`.
- **What the page shows.** After saving, show only the last four characters
  and never return the secret in clear. Test it against the provider on save
  when that costs nothing. Refuse to remove it (409) while a setting still
  uses it.
- **Another service needs the secret** (a tracker, the fleet). The ERP pushes
  it server-side, records whether the push landed, and offers a retry, as
  `pushKeyToTracker` and `POST /api/ai/keys/:provider/sync` do. The service
  stores it in its own database and picks it up without a restart.
- **Env vars are only for bootstrap**: what is needed before the database can
  be read, or to open what it holds. That means `DATABASE_URL`, `JWT_SECRET`,
  sealing keys such as `FB_POOL_KEY`, service-to-service tokens, and what the
  platform sets (`PORT`, `RAILWAY_*`). Everything else lives in the database.
- **Moving an existing env-only setting** is welcome when you touch it.
  Import the env value into the database once, let the UI value win over the
  env var, then drop the variable.

## Git workflow

- **Branches.** Branch off `origin/dev` and open the PR against `dev`. `dev` →
  `main` is the release: Railway production and the prod Worker track `main`.
  Feature PRs go to `dev`, never straight to `main`. `dev` is
  deletion-protected because `delete_branch_on_merge` is on, and merging a
  release would otherwise delete it
  ([debug note](docs/debug-notes/2026-10-16-auto-delete-head-branch-deleted-dev.md)).
- **Standing authorization.** The owner authorizes agents to push completed
  work to `dev` through the feature-PR and squash-merge workflow without
  asking for confirmation again. Since 2026-11-22 it also covers releasing
  `dev` to `main`: once the release PR's checks are green, merge it with a
  merge commit and tell the owner after. Anything else outward-facing still
  needs a confirmation first: worker restarts or re-logins, prod data
  changes, force pushes.
- **Staging.** Stage by explicit path. A checkout routinely holds untracked
  operational files that must stay out of commits, such as `rollback/` SQL
  with prod ids, `.env` files and tracker tokens.
- **Merging.** Squash-merge feature PRs into `dev`. Use a **merge commit** when
  the commits themselves are the payload: an imported history, a dev → `main`
  release.
- **Sessions.** Each session gets its own branch and worktree through
  `scripts/new-session.sh`. Details are in
  [docs/agents/session-isolation.md](docs/agents/session-isolation.md).

## Versioning by path

- **ERP.** It uses the root `package.json`, `CHANGELOG.md` and `v*` tags (see
  *Workspace* and *Tickets* below). `version-check.yml` decides what counts as
  ERP code from a fixed path list. `trackers/` is not on it, and
  `scripts/changelog.sh` leaves tracker commits out of ERP release notes. The
  fleet agent's image is tagged with this version too.
- **`trackers/facebook/`.** It uses `VERSION` and its own `CHANGELOG.md`.
  Releases are cut by `trackers/facebook/scripts/release.sh` and tagged
  `facebook-tracker/vX.Y.Z`. Its deploy refuses an unreleased tree.
- **`trackers/reddit/`.** It has no release process. OCI images are tagged with
  the commit SHA.
- **Tickets.** `docs/tickets/` (RS-nnn) covers the whole repo, trackers
  included.
- **Imported hashes.** The trackers were imported on 2026-10-16 with rewritten
  history. Commit hashes cited before then resolve only in the archived
  `JinhuW/reddits_tracker` and `JinhuW/facebook_tracker` repos.

## Workspace

- **pnpm only** — `packageManager` is pinned to `pnpm@11.0.9` and the lockfile
  is `pnpm-lock.yaml`.  Don't introduce `package-lock.json` or `yarn.lock`.
- Workspaces are declared in `pnpm-workspace.yaml`: `apps/*` and `packages/*`.
- **Every code push to `dev` bumps the root `package.json` version** (patch
  for fixes, minor for features). CI (`.github/workflows/version-check.yml`)
  fails the push if `apps/`, `packages/`, `deploy/`, `backup/`, `infra/`,
  `docker-compose.yml` or a root manifest (`package.json`, `pnpm-lock.yaml`,
  `pnpm-workspace.yaml`, `tsconfig.base.json`, `.npmrc`, `.nvmrc`) changed
  since the latest `v*` tag without a bump, and auto-tags `v<version>` on
  green. Docs-only pushes, and pushes that only touch `trackers/`, are exempt.
- Common entry points from the repo root:
  - `pnpm dev` — runs the backend (`:8787`) and the frontend (`:5173`) in
    parallel. `pnpm dev:backend` and `pnpm dev:frontend` run one each. The
    fleet agent is left out because it exits at once without `FLEET_URL`,
    `FLEET_HOST_ID` and `FLEET_HOST_TOKEN`, and pnpm then stops its
    siblings; run it on its own with `pnpm --filter recycle-erp-fleet-agent dev`.
  - `pnpm typecheck` / `pnpm build` — recursive across the workspace.
  - `pnpm db:migrate` / `pnpm db:seed` / `pnpm db:reset` — proxy to backend
    scripts.
  - `pnpm --filter recycle-erp-backend test` (vitest, integration),
    `pnpm --filter recycle-erp-frontend test` and
    `pnpm --filter recycle-erp-fleet-agent test` (no database).
- The `@recycle-erp/shared` package is imported as a workspace dep (`main:
  "./src/index.ts"`) — there's no build step.  Don't add one.

## Tickets, changelog & features

Three documents carry the project's memory.  `docs/tickets/` says what was
asked, `CHANGELOG.md` says when it shipped, `docs/FEATURES.md` says what the
system does today.  Read `docs/FEATURES.md` first when you don't know this
codebase.

1. **A change request becomes a ticket** in `docs/tickets/` —
   `scripts/ticket.sh new "<title>"`.  Changes here are planned before they're
   built, so the ticket is *drafted inside plan mode* and shown as part of the
   plan, then written as the first step of implementation.  The `## Ask` block is the
   requester's own words, **verbatim** — that field is the only thing in the
   file that can't be reconstructed from the code later.  The `ticket-workflow`
   skill in `.claude/skills/` covers the rest; `/ticket` is the manual path.
2. **The version bump that ships it adds a `## [X.Y.Z]` section to
   `CHANGELOG.md` in the same push.**  `version-check.yml` fails the push
   otherwise.  `scripts/changelog.sh draft` prints a starting point from the
   branch's commits; rewrite it into prose — what changed and why it mattered,
   not the commit subject again.
3. **If user-visible behaviour changed, edit `docs/FEATURES.md`** and cite the
   new version.  Nothing enforces this one, which is exactly why it needs
   saying: it is the document that rots first.
4. **Close the ticket** — `scripts/ticket.sh status RS-nnn done`, and fill its
   `pr:` and `version:` fields.  `version:` is the join back to the changelog.

Four things worth knowing:

- **A version collision renumbers the changelog header too.**  When another
  session takes the version you bumped to, the fix is a fresh bump *and* a
  renamed `## [X.Y.Z]` heading — the CI gate matches the header against
  `package.json` exactly.
- **`version-check.yml` runs on `dev` and `main`, but only `dev` creates
  tags.**  A hotfix pushed straight to `main` gets the same bump + changelog
  demand; the tag is created when the version reaches `dev`, because a tag
  minted on a `main` commit would make the back-port fail "tag exists on an
  unrelated commit".  `LAST_TAG` is the newest tag *reachable from HEAD*
  (`--merged HEAD`) — on `main`, which runs several releases behind, the global
  newest tag would fail every push including docs-only ones.
- **The `docs/FEATURES.md` check is a `::warning::`, never a failure.**  A
  release carrying `feat()` commits that doesn't touch it gets an annotation.
  Whether a change altered user-visible behaviour isn't machine-decidable, and
  a gate that produces false blocks gets cleared by touching the file for no
  reason.
- `scripts/changelog.sh backfill` rebuilds the whole file from the tag list and
  is idempotent.  It preserves hand-written sections verbatim, so running it
  is safe — but it is a repair tool, not part of the release flow.

## Fixed business rules

- **Commission payment types are exactly two**: Company pay and Self pay.
  Don't expose UI to add, remove, or rename them.  Backend enums and seed
  data assume the closed set.  See [the commission-rate design][5].

## Style

- Prefer editing existing files over adding new ones.  Match the
  surrounding style.
- Comments: only the `Why`, not the `What`.  Don't reference issue numbers,
  current task, or the PR — those rot.  See existing route files for the
  tone: terse, contextual, only present where a future reader would be
  surprised.
- Don't add fallbacks, error handlers, or feature flags for scenarios that
  can't happen.  Validate at boundaries; trust internal code.

## Pointers

- What the system does today, by area: `docs/FEATURES.md`.
- Every database (ERP, Reddit tracker, Facebook coordinator), table by
  table: `docs/DATABASE.md`.
- What was asked, and by whom: `docs/tickets/` (index in `INDEX.md`).
- What shipped when: `CHANGELOG.md` — one section per `v*` tag.
- Per-feature design docs: `docs/superpowers/specs/`.
- Implementation plans (in-flight and finished): `docs/superpowers/plans/`.
- Changes to what the Facebook fleet searches and when, with the baseline
  numbers and the queries that judge them: `docs/fleet-tuning-log.md`. Add an
  entry there whenever the fleet's settings or cities change.
- Debug notes for the ERP and this repo's tooling: `docs/debug-notes/`. Search
  it before debugging something that looks familiar.
- The fleet agent's manual: `apps/fleet-agent/README.md`. Fleet hosts, the
  image registry and how images are pushed:
  `docs/superpowers/plans/2026-10-24-erp-fleet/HOSTS.md`.
- ERP deploys, releases, Railway, Cloudflare Workers, Docker, Terraform:
  [docs/agents/erp-ops.md](docs/agents/erp-ops.md).
- Each tracker's manual: `trackers/reddit/README.md` and
  `trackers/facebook/README.md`, with their debug notes under each tracker's
  `docs/`.
- Adding Facebook accounts to the ERP account pool: the `fb-pool-add` skill
  ([.claude/skills/fb-pool-add/SKILL.md](.claude/skills/fb-pool-add/SKILL.md)).
  It previews the rows with secrets masked, then posts them to
  `/api/facebook-pool/push/accounts` with a `pool:write` service client. Use it
  rather than writing to the database. Adding causes no Facebook login.

[5]: docs/superpowers/specs/2026-05-17-per-order-commission-rate-design.md
