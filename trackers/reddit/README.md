# Reddit tracker

Watches subreddits for people selling used server hardware, has an LLM decide
whether each post is something Recycle Servers wants to buy, and alerts buyers
on Telegram with a summary and the post link. Reactions on those alerts come
back as **leads**, and every verdict records the prompt version that made it,
so a prompt change is judged by the leads it earns.

It lives at `trackers/reddit/` in the monorepo as a **standalone pnpm project**
(own `pnpm-workspace.yaml`, lockfile and Dockerfile), so every command below
runs from this folder. Traps and conventions are in [AGENTS.md](AGENTS.md).

Built to run as **5–10 identical workers on separate VMs sharing one Postgres**.
Reddit rate-limits per IP, so throughput comes from adding machines; the
database is the only thing they share, and it handles both scheduling and
deduplication.

## How it works

```
                      ┌──────────── shared Postgres (Railway) ────────────┐
                      │  subreddits · posts · settings                     │
                      └───────────────────────────────────────────────────┘
                          ▲              ▲                    ▲
        ┌─────────────────┘              │                    └──────────────┐
   VM 1 (own IP)                    VM 2 (own IP)   …    API service (Railway)
   poll → evaluate → notify        poll → evaluate…       HTTP admin + UI feed
```

Each worker runs these independent loops:

1. **poll** — claims every subreddit that is due, fetches them all in *one*
   Reddit request, and records the posts it found.
2. **evaluate** — sends unjudged posts to the LLM, storing a verdict, a
   one-line summary and the asking price. Since 2026-10-26 the prompt targets
   only bulk RAM from Samsung, SK Hynix and Micron; the spec and its evidence
   are in
   [docs/prompt-evaluations/](docs/prompt-evaluations/2026-10-26-candidate-2-bulk-ram.md).
3. **notify** — sends each target to Telegram once, records the message ids it
   went out as, then marks it notified. A target that is a copy of a listing
   buyers already got is marked `duplicate` instead (see *Cross-posts*).
4. **trace** — on one worker at a time, counts the buyers who commented "PM"
   on each post once it is a day old (see *PM demand*).

They are separate loops so Reddit pacing (which can mean a minute of waiting)
never holds up evaluation, and an LLM outage never stops post discovery.

The **api** process runs one more loop, **reactions**, which long-polls the
bot's updates for reactions on alert messages (see *Measuring the prompt*).
With a user session configured it runs two more (see *Who saw an alert*).

### Who saw an alert

Telegram reports who read a message only to the user account that sent it,
never to a bot, and only in groups of up to 100 members for 7 days. So with
`TELEGRAM_API_ID`, `TELEGRAM_API_HASH` and `TELEGRAM_USER_SESSION` set on the
api, buyer alerts go out as that user account:

- **user-notify** sends targets as the user account. If it cannot reach a
  chat, the bot sends there instead and a warning goes to ops. A basic group
  (a `-123…` id without `-100`) always gets the bot: its message ids differ
  per account, so the bot's reactions would match no alert. Each pass
  renews `telegram_state.user_sender_at`. While that is under two minutes
  old, the workers' notify loops stand down, and once it goes stale they take
  over through the bot. The claim still guarantees one alert per post across
  the handover.
- **reads** runs every 5 minutes. It records the readers of every user-sent
  buyer alert from the last 24 hours that someone in its chat has not read
  yet in `message_reads`, and the buyer chats' people in `chat_members`. A
  member list Telegram returns only part of (hidden members) marks nobody as
  left. `GET /api/seen` serves both to the ERP's
  Reddit ▸ Seen tab.

The session lives in the api alone. A user session used from several IPs at
once gets revoked, so never give it to the workers. A Railway redeploy
starts the new api before the old one stops, so the api takes
`telegram_state.user_sender_owner` before it connects. The new copy waits,
and keeps serving the API meanwhile, until the old one has disconnected and
let go, or its hold is two minutes stale. To create one, get an
api id and hash from my.telegram.org, then run
`TELEGRAM_API_ID=… TELEGRAM_API_HASH=… pnpm tsx scripts/telegram-login.ts`.
It asks for the phone number and the login code and prints the session
string. Reviews still go out through the bot, and so do the reactions.

### Measuring the prompt

- **Prompt versions.** A version is the exact model and system prompt
  (`eval_prompt` plus enabled rules) a post was judged with, stored once in
  `prompt_versions` and referenced from every verdict. Editing a rule makes a
  new version; editing it back reuses the old one.
- **Leads.** Every alert's Telegram message id is recorded in
  `alert_messages`. When someone reacts to the alert, the api's reactions loop
  records it. Any reaction except 👎 makes the post a **lead**; a 👎 alone
  marks it **not a lead**. This works in groups, where Telegram says who
  reacted, and in channels, where it only sends totals. Every buyer alert
  ends by asking for that reaction ("React with any emoji if it's a good
  catch, 👎 if it's not useful").
- **Response schema.** The model gives its reasoning before its verdict. A
  version's identity includes the schema (`prompt_versions.response_schema`),
  so the verdicts from the earlier verdict-first schema stay in their own
  versions.
- **Dev chat.** With `telegram_dev_chat_ids` set, every alert also goes there
  as a review: the alert plus the model's reasoning and prompt version. The
  dev chat is where the team labels alerts without spamming buyers.
- **Candidate prompt.** With `candidate_eval_prompt` set, every post is judged
  a second time by the candidate. This doubles LLM calls while a trial
  runs.
  - The candidate's verdicts go to `candidate_verdicts` and never change a
    post's status.
  - A post only the candidate flags is reviewed in the dev chat alone, never
    sent to buyers.
  - `GET /api/prompt-stats` scores every version and sets the candidate
    against the live prompt on the same posts. `POST
    /api/prompt-candidate/promote` makes it live.

  `docs/prompt-evaluations/` records each trial and the numbers behind it.

### Why posts are never processed twice

Two mechanisms, both in `src/claims.ts`:

- **`FOR UPDATE SKIP LOCKED` + a 5-minute claim TTL.** A subreddit claimed by
  one worker is invisible to every other worker's claim query, so two VMs never
  fetch the same subreddit at once. Claims are advisory metadata rather than
  held locks: a worker that dies has its work picked up after the TTL, with no
  reaper process involved.
- **`INSERT … ON CONFLICT (reddit_id) DO NOTHING`.** The Reddit fullname is the
  primary key, so a post seen by several workers is evaluated and alerted
  exactly once.

### Cross-posts

Sellers post one listing to r/homelabsales and r/hardwareswap, or repost it a
day later, and each copy gets its own Reddit id. Most copies are pasted by
hand rather than cross-posted, so `src/dedup.ts` finds them by author and
words. Two posts are one listing when the same author posted
them within 72 hours and either:

- their titles share at least 60% of their words, once tags like `[FS]`,
  `[USA-CA]` and the `[W]` half are dropped, and agree on model numbers and
  capacities; or
- they are in different subreddits and their bodies share at least 80% of
  their words. Within one subreddit, a seller's separate lots often share a
  template body.

Titles with different module counts (`16x` vs `15x`) or different makers are
never one listing. Notify alerts the first copy (or the one already sent) and
marks the rest `duplicate`, with `duplicate_of` pointing at it. A later copy
whose earlier one has not gone out yet waits 30 s and is looked at again, since
`duplicate` is final: if the earlier copy's send fails for good, the later copy
is alerted instead. Every copy is
still judged, so the prompt stats count it. Over the 30 days before this
shipped, 71 of 480 alerts were such repeats.

### PM demand

On the swap subreddits a buyer comments "PM" or "chat sent" and takes the deal
private, so the number of distinct buyers who did that is the best public
measure of how wanted a listing was. The **trace** loop (`src/loops/trace.ts`)
reads each post's comments through the OAuth API (`/comments/<id>`) once it
is 24 hours old and up to 8 days back, newest first. It runs only with
`REDDIT_CLIENT_ID` set. It stores
`comment_count`, and `pm_count`: commenters other than the seller and bots
whose comment asks by PM, DM or chat.

Only the worker holding the `comment_tracer` lease in `loop_leases` traces. It
costs one request per post, about 110 a day, from that worker's pacer budget.
A worker that Reddit blocks gives the lease up for 30 minutes so another can
take it. `COMMENT_TRACER=off` keeps a worker out entirely.

`GET /api/analytics` turns this into the prompt's second score. A memory post
with 5 or more PMs and no good-catch reaction is **missing**, whether it never
alerted or alerted and nobody acted. Each prompt version gets a **PM recall**:
of the hot memory posts it judged, how many it flagged.

### Reddit access

Reddit has no logged-out route left: the anonymous JSON API is 403-blocked,
and Reddit withdrew the Atom feeds in November 2026
(`docs/debug-notes/reddit-new-rss-404.md`). So posts come from the
redditapis.com webhook (*Post source* below), and the workers read Reddit
themselves only with app-only OAuth credentials (`REDDIT_CLIENT_ID` /
`REDDIT_CLIENT_SECRET`, `src/redditOAuth.ts`):

```
https://oauth.reddit.com/r/homelabsales+hardwareswap+homelab/new?limit=100
```

One request returns up to 100 posts across every watched subreddit, and
responses' `x-ratelimit-*` headers feed back into the pacer so Reddit's own
accounting drives our timing. With `poll_source = reddit` and no credentials,
a worker claims nothing and logs one warning an hour.

## Local development

```bash
docker compose up -d postgres        # Postgres on 127.0.0.1:5433
cp .env.example .env                 # fill in the two API keys
pnpm install
pnpm db:migrate
pnpm dev                             # worker
ROLE=api API_TOKEN=devtoken pnpm dev # admin API on :8080
```

```bash
pnpm test        # 213 tests; needs the compose Postgres running
pnpm typecheck
```

Tests create a throwaway database per test file against the compose server —
the claim logic depends on real row-locking semantics, which no in-memory fake
reproduces.

## Configuration

Secrets and per-machine facts go in the environment. Everything you would want
to change while the fleet is running lives in the database and is edited
through the API — no redeploy, and changes reach every worker within 60 s.

| Variable | Required | Default |
| --- | --- | --- |
| `DATABASE_URL` | yes | — |
| `TELEGRAM_BOT_TOKEN` | unless `ALERT_TRANSPORT=console` | — |
| `OPENROUTER_API_KEY` / `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` | no; import only, deprecated | — (keys come from the ERP's Settings ▸ AI models, which pushes them to `PUT /api/llm-keys/:provider`. When the api boots, each set variable is copied into `llm_keys` once per provider, unless a key is already stored or the provider refuses it, and is never read again; workers do not import. Delete it once a key shows on that page. `PUT /api/settings/llm_model` and the prompt-candidate routes answer 409 to a model whose provider has no stored key; if a key is removed later, the evaluate loop claims nothing and warns every 15 minutes until one lands) |
| `ALERT_TRANSPORT` | no | `telegram` (`console` prints alerts to stdout instead) |
| `ROLE` | no | `worker` (`api` runs the HTTP server instead of the loops) |
| `API_PORT` / `API_TOKEN` | api role | `8080` / — |
| `WORKER_ID` | no | `hostname-pid-random` |
| `REDDIT_USER_AGENT` | no | `recycle-servers-tracker/1.0 (contact: …)` |
| `REDDITAPIS_WEBHOOK_SECRET` | api role, when `poll_source` is `webhook` | — (`/webhooks/redditapis` answers 503, so the vendor keeps retrying) |
| `REDDIT_CLIENT_ID` / `REDDIT_CLIENT_SECRET` | no, both or neither | — (no direct Reddit reads: the poll loop and the PM tracer stay off; posts come only from the webhook) |
| `REDDIT_MAX_RPM` | no | `1` |
| `COMMENT_TRACER` | no | `on` (`off` keeps this worker from taking the PM tracer lease; the tracer also needs `REDDIT_CLIENT_ID`) |
| `LOG_LEVEL` | no | `info` |
| `OPS_ALERT_URL` / `OPS_ALERT_TOKEN` | api role, both or neither | — (the ops watch is off) |
| `TELEGRAM_API_ID` / `TELEGRAM_API_HASH` / `TELEGRAM_USER_SESSION` | api role, all or none | — (the bot sends alerts; no read receipts) |

Database-backed settings: `eval_prompt`, `llm_model`, `telegram_chat_ids`,
`max_post_age_hours`, `telegram_dev_chat_ids`, `candidate_eval_prompt`,
`candidate_llm_model`, `poll_source`, `eval_stall_alert_min`, `llm_max_tokens`
and `llm_credit_alert_usd`. The two candidate keys and the dev
chats default to empty, which means off. `poll_source` is `reddit` (workers
poll Reddit) or `webhook` (the poll loop idles; see *Post source* below).
`llm_max_tokens` (256–32000, default 4096) caps the output of every verdict
call, reasoning tokens included; a verdict cut off by it fails with a message
that says so. `llm_credit_alert_usd` (default 5, 0 is off) is the threshold of
the low-credit alert under *Ops alerts*. Both are set on the ERP's Reddit page
(Workflow ▸ Evaluate).
Watched subreddits live in the `subreddits` table. Named buying rules live in
`rules`; the enabled ones are appended to `eval_prompt` at evaluation time, so
each post is still one LLM call (two while a candidate is on trial).

Provider API keys live in `llm_keys`, written by the ERP through
`/api/llm-keys` and read by workers through a 60 s cache, so a rotated key
needs no restart. Env keys are imported into it once, by the api at boot, and
then ignored (`llm_keys_env_imported` records which, so a key removed from the
ERP stays removed). The api first asks the provider about the key: a refused
one is reported and not imported, and an unanswered check is tried again on
the next boot.

A refused key or an account out of credit fails every post the same way, so
the evaluate loop does not count it against the posts: it puts the batch back
for a minute with no attempt counted, claims nothing from that provider for 5
minutes, and logs one error (`provider key refused` or `provider account out
of credit`) per 15 minutes. A different stored key ends the wait at once. When
the candidate on trial is refused, only that model sits out the 5 minutes:
the live model goes on judging, even on the same provider. The
classes are OpenRouter 401, 402 and a 403 for a spent key limit, workspace
budget or guardrail budget (the body names it in `error.metadata.limit_source`),
Anthropic 401, 403 and a low credit balance, and OpenAI 401, 403 and
`insufficient_quota`. Any other OpenRouter 403 is moderation of one post's
text and stays that post's own failure.

`llm_model` and `candidate_llm_model` are model refs, `<provider>:<model>`:
`anthropic:claude-sonnet-5-5` calls Anthropic's Messages API,
`openai:gpt-6-luna` calls OpenAI's Responses API, and `openrouter:<id>` or a
bare OpenRouter id such as `google/gemini-2.5-flash` calls OpenRouter. All
three get the same response schema.

## Post source

Reddit withdrew logged-out RSS in November 2026
([debug note](docs/debug-notes/reddit-new-rss-404.md)), so the workers'
own polling no longer finds posts. With `poll_source = webhook`, the
[redditapis.com](https://www.redditapis.com) monitor (Growth plan, up to 25
subreddits) watches the enabled subreddits and POSTs each new post to the api's
`/webhooks/redditapis`. The route checks the HMAC-SHA256 signature
(`REDDITAPIS_WEBHOOK_SECRET`), ignores redeliveries by delivery id, keeps only
enabled subreddits younger than `max_post_age_hours`, and inserts the posts.
Evaluation and alerts are unchanged. The ops watch pages when no delivery
has added a post for 90 minutes, or at once if none ever has. Vendor test
deliveries (`type: "test"`) are acknowledged and not stored.

The PM tracer runs only with `REDDIT_CLIENT_ID` set: comments, like posts,
can no longer be read logged out.

The api keeps the monitor's subreddit list in step by itself
(`src/loops/vendorSync.ts`). Once the ERP has pushed the redditapis.com
management key (`PUT /api/secrets/redditapis_key`, from Monitors ▸ Reddit),
every subreddit added, switched or deleted reaches the monitor within about a
minute, and a full comparison runs every 15 minutes. It adds subreddits one
call at a time. One the vendor's capacity cap turns away, or one it rejects by
name with a 4xx (a banned or misspelled subreddit), is marked `refused` with
the vendor's message and tried again on every pass, and the rest still go in.
A 401, 403, 404, 408 or 429, a 5xx or a network error stops the pass. It removes what is disabled here, but never
more than half of the monitor's list in one pass and never down to nothing:
those need the script's `sync --yes`. Without a stored key, or with
`poll_source = reddit`, the sync idles. `GET /api/subreddits` shows each
subreddit's `vendor_status` and the sync's last result, and
`POST /api/subreddits/vendor-sync` asks for a pass now.

`pnpm redditapis <command>` (`scripts/redditapis-monitor.ts`, needs
`REDDITAPIS_KEY`) is for setup, status, test and redrive, and for a sync by
hand. It is an ops script against the vendor's API, not an admin surface for
the tracker:

- `setup --url https://<api host>/webhooks/redditapis --subreddits a,b,c`
  (or `--from-db`) creates the webhook and one monitor, and prints the
  secret once. If the vendor refuses the monitor, it deletes the webhook again.
- `sync --subreddits a,b,c` (or `--from-db`) matches the monitor to the list
  by hand. The api does this itself once it holds the key; run it for a
  removal the api refused as too large, or before the key is stored. Use
  `--dry-run` to see the diff first. Removals need `--yes`. `--from-db`
  prints which database it read, so a local one is caught before it overwrites
  production.
- `sync --one-at-a-time` adds subreddits one per call. The vendor caps
  never-watched subreddits service-wide (`capacity_temporarily_unavailable`),
  and one at a time gets most of them in. On 2026-11-18 msp, pcmasterrace and
  minerswap were refused this way.
- `status`, `test`, and `redrive --since-hours N`. Run `redrive` after an
  outage longer than the vendor's ~21 minutes of retries. It loops until the
  dead-letter queue is drained.

A delivery whose body the vendor could not verify arrives without text, and
the post is judged on its title. Subreddits with no new posts keep their old
`last_status` in `/api/stats` until their next post arrives; in webhook mode
`vendor_status` is the field that says whether a subreddit is watched.

## HTTP API

Everything except `/health` and `/webhooks/redditapis` needs `Authorization: Bearer $API_TOKEN`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Liveness, post counts. No auth — for uptime checks. |
| `GET` | `/api/matches?limit&since` | **The deliverable**: summary, price and link for every target. |
| `GET` | `/api/subreddits` | Watched subreddits with polling health and, per subreddit, `vendor_status` (`synced`, `pending`, `refused` or null), `vendor_error` and `vendor_checked_at`. Also `vendor`: `pollSource`, `keyConfigured`, `monitorId`, `lastOkAt`, `lastError` of the vendor sync, and `health`, `healthAt`, `healthError` of the monitor's last health read (`src/loops/vendorHealth.ts`). |
| `POST` | `/api/subreddits/vendor-sync` | Ask the vendor sync for a pass now. `202 {"requested": true}`; the api's loop runs it within a minute. |
| `POST` | `/api/subreddits` | Add or re-enable one. `{"name": "homelabsales", "pollIntervalSeconds": 90}`; the interval is 30 to 86400. |
| `PATCH` | `/api/subreddits/:name` | Enable/disable, change interval. |
| `DELETE` | `/api/subreddits/:name` | Stop watching. |
| `GET` | `/api/workers?status&limit&offset` | Fleet heartbeats, newest first. `status` is `all`, `live`, `stale` (90 s silent) or `dead` (10 min). |
| `DELETE` | `/api/workers/:id` | Drop a worker's row, e.g. one that died. |
| `GET` | `/api/rules` | All buying rules. |
| `POST` | `/api/rules` | Add one. `{"name": "ECC RAM", "prompt": "Flag DDR4/DDR5 ECC RAM lots."}` |
| `PATCH` | `/api/rules/:id` | Change `name`, `prompt` or `enabled`. |
| `DELETE` | `/api/rules/:id` | Remove one. |
| `GET` | `/api/settings` | All runtime settings. |
| `GET` | `/api/settings/:key` | One setting, `{"key", "value"}`. |
| `PUT` | `/api/settings/:key` | Change one. `{"value": …}` |
| `GET` | `/api/llm-keys` | Per provider (`openrouter`, `anthropic`, `openai`): `configured` and `last4` of the stored key, plus `available` (a key is stored, so models of that provider are accepted) and `source` (`"stored"` or `null`; older trackers also sent `"env"`). Never the key itself. |
| `PUT` | `/api/llm-keys/:provider` | Store or replace a provider key. `{"key": "…"}` (trimmed, 1–500 chars, no inner whitespace or control characters). Returns `{"ok": true, "last4": "…"}`. |
| `DELETE` | `/api/llm-keys/:provider` | Remove the stored key. An env var does not bring it back. `{"ok": true}` even when none was stored. 409 with `usedBy` (`llm_model`, `candidate_llm_model`) while the live model, or the candidate on trial, runs on that provider. |
| `GET` | `/api/secrets` | Per secret (`redditapis_key`): `configured` and `last4`. Never the value. |
| `PUT` | `/api/secrets/:name` | Store or replace a secret. `{"value": "…"}`, with the shape rules of a provider key. Returns `{"ok": true, "last4": "…"}` and asks for a vendor sync. |
| `DELETE` | `/api/secrets/:name` | Remove it. The vendor sync idles without its key. 409 with `usedBy: ["poll_source"]` for `redditapis_key` while `poll_source` is `webhook`, which needs it. |
| `GET` | `/api/stats?since` | Counts by status (only posts discovered since `since`, when given), per-subreddit health, the oldest pending post, failed posts, and `lastEvaluateError` (`{error, at}` from the last 4 hours, or null). |
| `POST` | `/api/posts/:id/requeue` | Retry a post that gave up. |
| `POST` | `/api/telegram/test` | Send a test message to the configured chats. |
| `GET` | `/api/analytics?window` | The ERP's Analytics tab, over `24h`, `7d` (default) or `30d`. Volume, reactions, time to alert, duplicates, PM demand and the missing list, per subreddit and per prompt version. PM figures cover the same span a day earlier, since posts are traced a day after posting. |
| `GET` | `/api/seen` | The ERP's Seen tab: the buyer alerts of the last 24 hours with who read each, and every buyer-chat member with how many they saw. |
| `GET` | `/api/prompt-stats?since` | Per prompt version: posts judged, targets, buyer and dev-chat leads; for a candidate, `vsLive`, its verdicts against live on the same posts. `config` has the live and candidate prompts as configured now. |
| `PUT` | `/api/prompt-candidate` | Start or replace a trial. `{"prompt": "…", "model": ""}`; `model` is optional, and `""` means `llm_model`. |
| `DELETE` | `/api/prompt-candidate` | End the trial. Its verdicts stay, so its version keeps its numbers. |
| `POST` | `/api/prompt-candidate/promote` | Make the candidate the live prompt (and model). Disables the rules, which the candidate was judged without, and clears the candidate. |

The ERP's Monitors ▸ Reddit page drives the workers, rules, subreddits,
matches, stats, prompt-stats, analytics, seen and prompt-candidate routes through its backend
proxy; see *Contracts* in the root `AGENTS.md`
before changing their shapes.

```bash
# Point the tracker at what you actually want to buy
curl -X PUT localhost:8080/api/settings/eval_prompt \
  -H "Authorization: Bearer $API_TOKEN" -H 'Content-Type: application/json' \
  -d '{"value": "Only flag DDR4/DDR5 ECC RAM and Xeon Scalable CPUs."}'

# Decide who gets alerted
curl -X PUT localhost:8080/api/settings/telegram_chat_ids \
  -H "Authorization: Bearer $API_TOKEN" -H 'Content-Type: application/json' \
  -d '{"value": ["123456789"]}'

# Read the item list
curl localhost:8080/api/matches -H "Authorization: Bearer $API_TOKEN"
```

### Prompt experiments

1. **Create the dev chat.** It can be a group or a channel. Add
   `@recycle_servers_alert_bot` as an **admin**: Telegram only sends reaction
   updates to admins. The api logs a `telegram_chat_member` event with the
   new chat's id as soon as the bot is added.
2. **Point reviews at it:**
   `PUT /api/settings/telegram_dev_chat_ids` with `{"value": ["-100…"]}`.
3. **Start a trial:** `PUT /api/settings/candidate_eval_prompt` with the full
   prompt text. Optionally set `candidate_llm_model` to trial a model too.
4. **Label in the dev chat.** React with any emoji to a review that is a real
   lead, and 👎 to one that should not have alerted. Buyers' reactions in the alert chat
   count too.
5. **Read `GET /api/prompt-stats`.** Compare the candidate's `vsLive` cells:
   - leads in `candidateOnly` are deals it adds;
   - leads in `liveOnly` are deals it would lose;
   - notLeads in `liveOnly` are junk it drops.
6. **Promote, or end the trial.** Promote with
   `POST /api/prompt-candidate/promote`. To end it instead, set
   `candidate_eval_prompt` to `""`.
7. **Record the outcome** in `docs/prompt-evaluations/`.

## Ops alerts

The api runs a watch every minute (`src/loops/watch.ts`). It reports the
fleet to the "Homelab Alerts" Telegram group through the ops alert relay
(`deploy/railway-alerts/` at the repo root, `POST /alert`):

- **Reddit · Workers**:
  - a process with no heartbeat for 10 minutes, then "back" or "gone";
  - a loop (poll, evaluate, notify) that failed 3 iterations in a row, with
    its last error, then "recovered".

  An iteration fails when it throws or logs a warn/error, so a dead
  OpenRouter key or a Reddit block counts, not just a crash.
  - "evaluation stalled" when a post discovered after the newest judged one
    has waited longer than `eval_stall_alert_min` (default 60, 0 is off;
    set on the ERP's Reddit page, Workflow ▸ Evaluate), then "resumed". A
    failing loop misses a dead key while posts trickle in: an iteration
    with nothing to claim is clean, so the streak restarts between posts.
    A `new` post always counts; `failed` posts count only when two or more
    are waiting, so one post parked on its own text does not page through a
    quiet night. A `duplicate` counts as judged.
  - "vendor monitor out of sync" when, in webhook mode with a vendor key
    stored, an enabled subreddit has not been on the redditapis.com monitor
    for 45 minutes or the sync has failed for that long, then "in sync
    again". The webhook-quiet alert cannot see one missing subreddit while
    the others still deliver.
  - Four alerts on the monitor's own health, which the api reads every 5
    minutes in webhook mode with a vendor key stored
    (`src/loops/vendorHealth.ts`): "monitor stopped" at once when it is
    paused or has no webhook to deliver to; "feeds behind" when the vendor
    has reported a subreddit feed stalled or held for 30 minutes, since
    shorter stalls come and go; "deliveries failing" over 10 failed in 24
    hours; and "health can't be read" after 45 minutes without an answer,
    unless "out of sync" is already failing on the same key. Each resolves
    by itself, and the ERP's Reddit page shows the same reading.
  - "OpenRouter refuses the stored key" when `GET /api/v1/key` answers 401,
    and "OpenRouter credit low" when the key's `limit_remaining` is under
    `llm_credit_alert_usd`; each resolves by itself. The watch asks once an
    hour, and only while the live or candidate model runs on OpenRouter. A
    key with no credit limit reports no balance (the account's balance is
    readable only with a management key), so set a limit on the key at
    openrouter.ai for the low-credit alert to work.
- **Reddit · Errors**: every warn/error line from every process, as one
  digest per minute grouped by message, with a count and the workers it came
  from. `provider key refused` and `provider account out of credit` are logged
  every 15 minutes while they last, and only the first of a run is sent; a
  45-minute gap starts a new run.

For a check from outside (a cron or scheduled task on another machine), use
`scripts/health-probe.sh` with `TRACKER_URL` and `TRACKER_API_TOKEN`. It asks
`/health`, the webhook route and `/api/stats`, and exits 1 with a reason. It
never reads the database: a probe that did broke on a schema change and logged
a Postgres error every four hours.

Each process collects its warn/error lines through the logger's problem hook
and writes them with its heartbeat (`loop_failures`, `worker_errors`). So the
OCI workers need nothing beyond `DATABASE_URL`, and only the api holds the
relay's `OPS_ALERT_URL` and `OPS_ALERT_TOKEN`. The token is the relay's
`ALERT_TOKEN` secret. Nothing counts as sent until the relay accepts it, so a
relay or Telegram outage delays alerts but doesn't lose them. The watch's own
relay failures stay in the api's log and out of the digest, which would only
queue them for the relay that failed. The api's own crash is reported by
Railway's webhook, not by this watch.

## Deployment

Merging deploys nothing. Both targets are pushed by hand from this folder.

**Railway — project `reddits-tracker`.** Services `Postgres`, `api`
(`ROLE=api`, `API_PORT`, `API_TOKEN`) and one `worker` on Railway's IP range.
Both app services build this Dockerfile (set in `.railway/railway.ts`) and differ only
in env vars. Read the Railway link hazard under *Deploying* in
[AGENTS.md](AGENTS.md) first, then:

```bash
railway status                       # must show project reddits-tracker
railway up --service api --detach    # or --service worker
```

Postgres has public networking on, because the OCI VMs connect over the
internet.

The `api` service must run with `ALERT_TRANSPORT=telegram`. That is what
starts its reactions loop; in console mode the api never polls Telegram, which
is what keeps a local api from taking production's updates. Telegram allows
one `getUpdates` poller per bot, so nothing else may poll this bot's updates.

**Worker fleet — Oracle Cloud Always Free.** VMs from `infra/terraform/`
(see [infra/README.md](infra/README.md)), each with its own public IP and
therefore its own Reddit budget. Code ships as a multi-arch image on GHCR:

```bash
docker buildx build --platform linux/arm64,linux/amd64 \
  -t ghcr.io/jinhuw/reddits_tracker:latest \
  -t ghcr.io/jinhuw/reddits_tracker:$(git rev-parse --short HEAD) --push .
scripts/deploy-workers.sh <sha>      # tag defaults to latest
```

`deploy-workers.sh` reads `scripts/secrets.env` (copy `secrets.env.example`;
gitignored and kept out of the image by `.dockerignore`) and takes the VM IPs
from `terraform output worker_ips`. On each VM in turn it writes
`/opt/reddits_tracker/.env`, logs into GHCR, pulls the image and replaces the
`tracker` container, so the fleet never fully stops. That env file sets
`ALERT_TRANSPORT=console` unless `secrets.env` says otherwise.

Every VM gets the *same* env — `WORKER_ID` is generated per process. Scaling
up means starting the container on another machine; there is nothing to
register. Beyond the free tier, any cheap VPS with a distinct IP works.

Migrations run on every container start, which is safe at any scale: the runner
takes a cluster-wide advisory lock and keeps a filename ledger.

**When Reddit blocks a VM** (datacenter ranges sometimes get 403s), that worker
backs off on its own and the rest of the fleet carries on. `GET /api/stats`
shows `last_status` per subreddit. If one IP stays blocked, move that worker to
a different provider.

## Verifying a deployment

1. `GET /health` returns `ok: true`. `POST /webhooks/redditapis` with no
   signature answers 401; a 503 means `REDDITAPIS_WEBHOOK_SECRET` is missing
   on the api service.
2. `GET /api/workers?status=live` lists every VM, the Railway worker and the
   api.
3. `GET /api/stats` shows every subreddit with `last_status: "ok"` and a
   non-zero `new` count within a couple of minutes.
4. `POST /api/telegram/test` arrives in the chat.
5. A real for-sale post reaches `notified` and the Telegram message has a
   working link.
6. `PUT /api/settings/eval_prompt` changes behaviour within 60 s, no restart.
7. Two workers running at once produce no duplicate alerts.
8. Killing a worker mid-poll: its claims free up within 5 minutes.
9. A reaction on a new alert shows up in `GET /api/prompt-stats` within a
   minute, and the api log has no `another process is polling` warnings. An
   info line with that text right after an api deploy is expected: the old
   copy is still polling for a moment. It warns only if it lasts 10 minutes.
10. `GET /api/analytics` names a `tracer` worker, and `posts.comments_checked_at`
    fills in for posts a day old.

## Layout

```
Dockerfile         one image for every role; node is PID 1
.railway/railway.ts  Railway project config: both services use the Dockerfile builder
migrations/        raw SQL, applied in order, once each
scripts/
  migrate.ts       migration runner (advisory-locked, safe from any number of VMs)
  deploy-workers.sh  push env + image to every OCI VM
  health-probe.sh  health check over HTTP, for a scheduler outside the tracker
src/
  index.ts         entry point; ROLE picks the worker loops or the API
  config.ts        env parsing, fails fast on a bad boot
  db.ts            postgres.js client
  claims.ts        all fleet coordination SQL — the core of the design
  reddit.ts        post and comment shapes, rate-limit headers
  redditOAuth.ts   app-only OAuth reads: new posts, a post's comments
  webhook.ts       redditapis.com deliveries into posts
  dedup.ts         cross-post detection for notify
  analytics.ts     the ERP Analytics tab's numbers
  pacing.ts        per-IP rate limiter and backoff
  llm/             post evaluation; ref.ts picks OpenRouter, Anthropic or OpenAI
  rules.ts         named buying rules, composed into the eval prompt
  prompts.ts       prompt versions, candidate verdicts, per-version lead stats
  review.ts        dev-chat reviews of alerts and candidate-only posts
  alerts.ts        alert transport: Telegram or console
  telegram.ts      Telegram formatting + delivery
  heartbeat.ts     per-process row in `workers` for fleet visibility
  api.ts           admin/UI HTTP surface
  settings.ts      database-backed runtime config
  logger.ts        leveled logger tagged with the worker id
  redditapis.ts    redditapis.com management client and filter helpers
  secrets.ts       secrets the ERP pushes (the redditapis.com key)
  loops/           poll, evaluate, notify, trace, reactions, watch and vendor sync (api only) + the shared ticker
tests/             vitest against real Postgres, one database per file
infra/             OCI worker fleet (terraform) — see infra/README.md
docs/debug-notes/  traps worth not re-hitting
docs/prompt-evaluations/  each prompt trial: hypothesis, prompt text, the numbers
```
