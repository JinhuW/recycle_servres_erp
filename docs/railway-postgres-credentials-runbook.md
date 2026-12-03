# Railway Postgres: failed logins, rotating a password, public proxies

Owner-run. Written from the 2026-11-29 log review; no step here has been
run yet, so check each against the dashboard as you go.

Four databases, three Railway projects. Each was hit by
`FATAL: password authentication failed for user "postgres"` between
2026-11-25 20:54 and 20:58 UTC (13:54–13:58 in Denver).

| Database | Railway project ▸ environment | Who connects, and with what |
|---|---|---|
| **ERP prod** | `recycle-erp-experiment` ▸ production | `backend` (reference `${{Postgres.DATABASE_URL}}`, private network) · `pg-r2-backup` cron (`backup/`, reference, private) · **dev's** `db-sync` cron as `PROD_DATABASE_URL`: a **pasted** public-proxy URL, because one environment can't reach another's private network (`docs/deployment-railway-dev-prod.md`) · anything on the Mac with the public URL in a shell or `.env` |
| **ERP dev** | `recycle-erp-experiment` ▸ dev | dev `backend` (reference) · dev `db-sync` as `DEV_DATABASE_URL` (reference) and `EXPECTED_DEV_DB_HOST` (host:port only, unchanged by a rotation) |
| **Reddit tracker** | `reddits-tracker` ▸ production | `api`, `worker` (reference, private) · the stopped OCI fleet's `/opt/reddits_tracker/.env`, filled from the Mac's `trackers/reddit/scripts/secrets.env` (public proxy) · the Mac's `trackers/reddit/.env` when `pnpm redditapis … --from-db` is pointed at prod |
| **Facebook coordinator** | `facebook-tracker` ▸ production | `rs-coordinator` on the homelab VM `10.10.10.73`, as `RS_DATABASE_URL` in `configs/secrets.env` (public proxy, TLS). Nothing on Railway. Terraform (`trackers/facebook/infra/terraform`, `terraform output -raw database_url`) can print the URL. |

Nothing else holds a database URL: the uptime monitor, the alert relay, the
Cloudflare Workers, Prometheus and the fleet agents talk HTTP.

## 1. Was it you?

It very likely was. Only one machine holds credentials for all four
databases: the Mac. The homelab VM knows only the Facebook one, and dev's
`db-sync` only the two ERP ones. A scanner that found four unrelated proxy
ports would not try each exactly once or twice and stop. A script or an agent
session on the Mac walking a list of saved URLs, one of them stale, fits.

Check, in this order:

1. **Claude Code and shell history at that time.** 20:54 UTC is epoch
   `1795640040`; 20:59 is `1795640340`.

   ```bash
   # zsh history with timestamps (EXTENDED_HISTORY):
   awk -F'[:;]' '$2 >= 1795639800 && $2 <= 1795640400' ~/.zsh_history
   # agent sessions that touched a database that afternoon:
   find ~/.claude/projects -name '*.jsonl' -newermt '2026-11-25 13:30' ! -newermt '2026-11-25 14:30' \
     -exec grep -l 'rlwy.net\|psql\|pg_dump' {} +
   ```
2. **What else happened then.** ERP 1.482.1 reached prod at 20:19 UTC the
   same day. A post-release check or audit script would explain a visit to
   every database half an hour later.
3. **The Facebook database also failed once on 11-20 22:04.** Look at the
   same two places for that time (epoch `1795212240`).
4. **Stale copies of a URL.** `grep -rl 'rlwy.net' ~/Projects --include='.env*' --include='secrets.env' --include='*.tfvars' 2>/dev/null`.
   Any file whose password differs from Railway's current one is the stale
   credential.

If you find the command: nothing to rotate. Delete or fix the stale copy and
stop here (then do section 4 anyway).

If you find nothing after 15 minutes: treat it as not yours, and do sections
2–4.

## 2. Rotate a password safely

The supported way is Railway's own button. **Don't** run `ALTER USER`, and
don't edit `POSTGRES_PASSWORD` / `PGPASSWORD` by hand: the database and the
variables drift apart and nothing can log in.

For each database:

1. Railway ▸ the project ▸ **Postgres** ▸ **Database** ▸ **Config** ▸
   Connection ▸ **Regenerate** next to the password.
   Railway changes the password inside Postgres, updates
   `POSTGRES_PASSWORD`, and with it `PGPASSWORD`, `DATABASE_URL` and
   `DATABASE_PUBLIC_URL`, then **restarts the database**. Every open
   connection drops.
2. **Redeploy every service that references the variables.** Regenerate
   redeploys only the database; a service keeps the old password until its
   next deploy.
3. **Re-paste every hand-copied URL.** A pasted string does not update.

Do them one at a time, in this order, in a quiet hour. Expect each database's
clients to be down from step 1 until their redeploy finishes (2–3 minutes for
the ERP backend).

### 2a. ERP dev (practice run)

1. Regenerate on dev's Postgres.
2. Redeploy dev `backend`. Redeploy dev `db-sync` (it is a cron; the redeploy
   only makes the next run read the new reference).
3. Check: `https://inventory-dev.recycleservers.com/api/health` answers 200.

### 2b. ERP prod

1. Tell anyone using the ERP: about 3 minutes of errors.
2. Regenerate on prod's Postgres.
3. Redeploy prod `backend` at once. Redeploy `pg-r2-backup`.
4. In the **dev** environment, open `db-sync` ▸ Variables and paste the new
   prod **public** URL (`DATABASE_PUBLIC_URL` from prod's Postgres) into
   `PROD_DATABASE_URL`. Miss this and tonight's 04:00 UTC sync fails at
   `pg_dump`, before it touches dev: safe, but dev goes stale.
5. Check: `/api/health` 200 on prod; the uptime monitor stays quiet; next
   morning `pg-r2-backup` logs `Backup finished` and dev `db-sync` logs
   `[sync] done`.

Better still, stop handing dev the superuser. Once, on prod:

    CREATE ROLE sync_reader LOGIN PASSWORD '<openssl rand -hex 24>';
    GRANT pg_read_all_data TO sync_reader;

and build `PROD_DATABASE_URL` with `sync_reader`. `pg_dump --no-owner
--no-privileges` needs only read access. Then a leak from dev can read prod
but not write it, and rotating `postgres` no longer touches `db-sync`.
`Regenerate` does not rotate this role: change it with
`ALTER ROLE sync_reader PASSWORD '…'` (this is our role, not Railway's).

### 2c. Reddit tracker

1. `cd trackers/reddit && railway status` must show `reddits-tracker`.
2. Regenerate on its Postgres.
3. `railway redeploy --service api`, then `--service worker`. The webhook
   answers 5xx in between; redditapis.com retries those for about 21 minutes,
   so nothing is lost.
4. Update `scripts/secrets.env` (`DATABASE_URL`, the public URL) on the Mac,
   or blank it: the OCI fleet is stopped.
5. Check: `POST /webhooks/redditapis` answers 401 (not 404, not 503);
   ERP ▸ Monitors ▸ Reddit shows both processes live.

### 2d. Facebook coordinator

**No worker is restarted in this procedure.** A worker restart is a Facebook
login.

1. Regenerate on the `facebook-tracker` Postgres.
2. On the homelab VM, put the new public URL into `configs/secrets.env`
   (`RS_DATABASE_URL=…`; `terraform output -raw database_url` prints it), then
   recreate **only** the coordinator:
   `docker compose -f deploy/docker-compose.coordinator.yml up -d --force-recreate rs-coordinator`.
   Check the exact service name in that file first.
3. Between steps 1 and 2 the coordinator has no database: workers' heartbeats
   and listing reports fail and are retried. Keep the gap to a couple of
   minutes, and have the new URL ready before pressing Regenerate.
4. Check: the coordinator's `/healthz` is OK; the console shows workers
   heartbeating again; `rsc vault logins` shows **no** new `boot` rows.

## 3. Confirm it stopped

A week later, per database:

    railway logs -s Postgres --since 7d --filter '"password authentication failed"'

Expect nothing. (Pull per deployment if the database was redeployed; see
*Reading Railway logs* in `docs/agents/erp-ops.md`.)

## 4. Public proxies: keep only the ones that are used

| Database | Needed? | Action |
|---|---|---|
| ERP prod | **Yes**, by dev's `db-sync`. | Keep. Use `sync_reader` (2b). |
| ERP dev | Only if you connect from the Mac. | Remove if not: Postgres ▸ Settings ▸ Networking ▸ Public Networking ▸ delete the TCP proxy. `EXPECTED_DEV_DB_HOST` must be the **private** host:port for `db-sync` to keep working; check its value first. |
| Reddit tracker | **No.** The OCI fleet that needed it is stopped (RS-603). | Remove, through `.railway/railway.ts` (section 5), not the dashboard: the next `railway config apply` would put a dashboard-only change back. `pnpm redditapis` then takes `--subreddits a,b,c`, or runs through `railway run`. |
| Facebook coordinator | **Yes**, by the homelab VM. | Keep. |

Removing a proxy and adding one later gives a **new** host and port: every
pasted URL changes.

## 5. Reddit tracker: the second 50 GB volume

`.railway/railway.ts` lists `postgres-volume-GYo0` and `postgres-volume`.
One is mounted; the other is billed for nothing. `railway config apply`
deletes whatever the file leaves out, so the wrong edit deletes the database.

1. **Back up first.**
   `cd trackers/reddit && railway run --service Postgres -- sh -c 'pg_dump --format=custom --no-owner "$DATABASE_PUBLIC_URL"' > ~/reddits_tracker_$(date +%F).dump`
   and `pg_restore --list` it. The database is about 66 MB. This needs a
   `pg_dump` at least as new as the server on the Mac, which has no Postgres
   install; the binaries in the `embedded-postgres` npm package
   work, or take the dump from Railway's Database ▸ Backups tab instead. Do
   it before step 4: with the proxy gone the Mac can't reach the database.
2. **See which volume is mounted.** `railway volume list` (add `--json` if
   your CLI has it; `railway volume --help`). The live one is attached to
   service `Postgres` at `/var/lib/postgresql/data` and shows tens of MB
   used. The orphan has no service, or no mount path, and near-zero use.
   Cross-check in the dashboard: Postgres ▸ the volume chip on the service
   card names the mounted volume.
3. **Agree both ways.** If the CLI and the dashboard name the same volume as
   mounted, the other is the orphan. If they disagree, or both show data,
   stop and ask Railway support; delete nothing.
4. **Edit `railway.ts`:** delete the orphan's `volume(...)` line and its name
   in `resources`; in the same edit change
   `tcpProxies: { "5432": {} }` out of `Postgres.networking` (leave
   `privateNetworkEndpoint: "postgres"`). Put a comment over the remaining
   volume: `// The volume Postgres is mounted on. Checked <date>.`
5. **`railway config plan`** must show exactly: one volume deleted (the
   orphan's name), one TCP proxy removed, and **nothing** else, in particular
   no change to `Postgres` itself or to the other volume. Anything else: stop.
6. `railway config apply`. Then `api`'s `/health` is `ok: true` and
   ERP ▸ Monitors ▸ Reddit still lists posts.
7. Keep the dump from step 1 for a week.
