// Keeps the redditapis.com monitor watching exactly the enabled subreddits.
// A subreddit added on the ERP page used to reach the vendor only when someone
// ran `pnpm redditapis sync`; until then it showed as monitored and no post
// ever arrived. Runs in the api alone, on every change and every 15 minutes.

import {setTimeout as sleep} from 'node:timers/promises';
import {holdLease, releaseLease} from '../claims.ts';
import type {Sql} from '../db.ts';
import type {Logger} from '../logger.ts';
import {
  asRecord,
  diffSubreddits,
  isNewSubredditCapacityError,
  MAX_SUBREDDITS_PER_MONITOR,
  monitorSubreddits,
  newSubredditCapacityMessage,
  recordList,
  RedditApisClient,
  VendorError,
  withSubreddits,
} from '../redditapis.ts';
import {readSecret} from '../secrets.ts';
import type {SettingsStore} from '../settings.ts';

/** A full comparison with the vendor this often, even when nothing changed here. */
export const RECONCILE_EVERY_S = 15 * 60;
/** A failed pass is tried again this soon; a request made meanwhile runs at once. */
export const RETRY_AFTER_FAILURE_S = 5 * 60;
/** One pass may drop at most this share of the monitor's list; more needs the script's --yes. */
export const MAX_REMOVED_SHARE = 0.5;
const LEASE = 'vendor-sync';
const LEASE_TTL_S = 300;
/** The vendor's management API is rate-limited; the script waits the same. */
const UPDATE_PAUSE_MS = 2_000;

/** The two vendor calls the sync makes, so tests can fake them. */
export interface VendorApi {
  get(path: string): Promise<unknown>;
  post(path: string, body: Record<string, unknown>): Promise<unknown>;
}

export interface VendorSyncDeps {
  sql: Sql;
  workerId: string;
  settings: SettingsStore;
  logger: Logger;
  /** Tests pass a fake; the loop builds a client from the stored key. */
  client?: VendorApi;
  pauseMs?: number;
}

/** Asks for a sync on the loop's next pass. Restart-safe: the request is a timestamp in the database. */
export async function requestVendorSync(sql: Sql): Promise<void> {
  await sql`UPDATE vendor_sync_state SET requested_at = NOW()`;
}

/** One pass. Always reports idle: the loop's interval is the pacing. */
export async function vendorSyncOnce(deps: VendorSyncDeps): Promise<boolean> {
  const {sql, logger} = deps;
  // In reddit mode the workers poll for themselves and the monitor is not the source.
  // An idle sync ends a run of failures: one after it starts its own clock,
  // or the watch would page at once when webhook mode resumes.
  if ((await deps.settings.get()).pollSource !== 'webhook') return idle(sql);
  const key = await readSecret(sql, 'redditapis_key');
  if (!key) return idle(sql);

  const [state] = await sql<Array<{due: boolean; started_at: Date}>>`
    SELECT NOW() AS started_at,
           (last_run_at IS NULL
            OR (requested_at IS NOT NULL AND requested_at > last_run_at)
            OR last_run_at < NOW() - make_interval(secs =>
                 CASE WHEN last_error IS NULL THEN ${RECONCILE_EVERY_S}::int
                      ELSE ${RETRY_AFTER_FAILURE_S}::int END)) AS due
      FROM vendor_sync_state`;
  if (!state?.due) return false;
  // Two api copies overlap during a redeploy; only one may update the monitor.
  if (!await holdLease(sql, LEASE, deps.workerId, LEASE_TTL_S)) return false;

  try {
    const monitorId = await reconcile(deps, deps.client ?? new RedditApisClient(key));
    // last_run_at is when this pass began, so a change made during it is still waiting.
    await sql`
      UPDATE vendor_sync_state
         SET monitor_id = ${monitorId}, last_run_at = ${state.started_at},
             last_ok_at = NOW(), last_error = NULL, failing_since = NULL`;
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    // failing_since is the first failure of this run of them: last_ok_at stops
    // moving while the sync idles (no key, reddit mode), so it overstates how
    // long a failure after such a gap has lasted.
    await sql`
      UPDATE vendor_sync_state
         SET last_run_at = ${state.started_at}, last_error = ${error},
             failing_since = COALESCE(failing_since, ${state.started_at})`;
    // Info, not warn: the watch pages from the stored state once it has lasted.
    logger.info('vendor monitor sync failed', {error});
  } finally {
    await releaseLease(sql, LEASE, deps.workerId);
  }
  return false;
}

async function idle(sql: Sql): Promise<false> {
  await sql`UPDATE vendor_sync_state SET failing_since = NULL WHERE failing_since IS NOT NULL`;
  return false;
}

/** Makes the one monitor match the enabled subreddits. Returns its id. */
async function reconcile(deps: VendorSyncDeps, api: VendorApi): Promise<string> {
  const {sql, logger} = deps;
  const monitors = recordList(await api.get('list'), 'monitors');
  if (monitors.length !== 1) {
    throw new Error(monitors.length === 0
      ? 'no monitor exists yet: run `pnpm redditapis setup` once'
      : `${monitors.length} monitors exist, and the sync manages exactly one`);
  }
  const monitor = monitors[0]!;
  const monitorId = String(monitor['id']);
  const current = monitorSubreddits(monitor);
  const wanted = (await sql<Array<{name: string}>>`
    SELECT name FROM subreddits WHERE enabled ORDER BY name`).map((r) => r.name);
  // Lower-cased names known to be on the monitor, and those the vendor
  // turned away by name. A pass that stops part way still writes these,
  // so a subreddit already on the monitor never reads as missing from it.
  const onMonitor = new Set(current.map((s) => s.toLowerCase()));
  const refused = new Map<string, string>();
  try {
    if (wanted.length === 0) {
      throw new Error('no subreddit is enabled, and a monitor cannot watch nothing: left as it is');
    }
    if (wanted.length > MAX_SUBREDDITS_PER_MONITOR) {
      throw new Error(`${wanted.length} subreddits are enabled, and one monitor holds ${MAX_SUBREDDITS_PER_MONITOR}`);
    }

    const diff = diffSubreddits(current, wanted);
    if (diff.removed.length > Math.max(1, Math.floor(current.length * MAX_REMOVED_SHARE))) {
      throw new Error(
        `would remove ${diff.removed.length} of the monitor's ${current.length} subreddits at once: `
        + 'if that is meant, run `pnpm redditapis sync --from-db --yes`');
    }

    const spec = asRecord(monitor['filter_spec']);
    const update = (list: readonly string[]) =>
      api.post('update', {id: monitor['id'], filter_spec: withSubreddits(spec, list)});
    const removed = new Set(diff.removed.map((s) => s.toLowerCase()));
    const applied = current.filter((s) => !removed.has(s.toLowerCase()));
    // An empty filter is invalid, so if every current subreddit goes, the
    // removals ride along with the first accepted addition instead.
    if (diff.removed.length > 0 && applied.length > 0) {
      try {
        await update(applied);
      } catch (e) {
        throw new Error(`removing ${diff.removed.map((s) => `r/${s}`).join(', ')}: ${messageOf(e)}`, {cause: e});
      }
    }

    // One at a time: the vendor caps never-watched subreddits service-wide, and
    // one refusal must not hold back the rest.
    for (const sub of diff.added) {
      // A long list of additions can outlast the lease.
      await holdLease(sql, LEASE, deps.workerId, LEASE_TTL_S);
      try {
        await update([...applied, sub]);
        applied.push(sub);
        onMonitor.add(sub.toLowerCase());
      } catch (e) {
        if (isNewSubredditCapacityError(e)) {
          refused.set(sub.toLowerCase(),
            newSubredditCapacityMessage(e.status, e.body)?.message || 'vendor new-subreddit capacity');
        } else if (isPerNameRejection(e) || (isNotFound(e) && await monitorStillThere(api, monitorId))) {
          // A name the vendor will never take (banned, private, misspelled)
          // would otherwise stop every pass here, holding back the rest.
          refused.set(sub.toLowerCase(), `HTTP ${e.status}: ${vendorMessage(e.body)}`.slice(0, 500));
        } else {
          throw new Error(`adding r/${sub}: ${messageOf(e)}`, {cause: e});
        }
      }
      await sleep(deps.pauseMs ?? UPDATE_PAUSE_MS);
    }

    if (diff.added.length > 0 || diff.removed.length > 0) {
      logger.info('vendor monitor synced', {
        monitorId,
        added: diff.added.filter((s) => !refused.has(s.toLowerCase())),
        removed: diff.removed,
        refused: [...refused.keys()],
      });
    }
  } finally {
    await writeStatuses(sql, wanted, onMonitor, refused);
  }
  return monitorId;
}

/**
 * A 4xx answer to one addition is about that name. The key (401, 403), the
 * monitor or route (404), and pacing (408, 429) are about the whole run,
 * except a 404 while the monitor is still listed: that one is the name's.
 */
const RUN_WIDE_4XX: ReadonlySet<number> = new Set([401, 403, 404, 408, 429]);

function isNotFound(e: unknown): e is VendorError {
  return e instanceof VendorError && e.status === 404;
}

/** Whether a 404 to an addition was about the name: the monitor it updated is still listed. */
async function monitorStillThere(api: VendorApi, monitorId: string): Promise<boolean> {
  try {
    return recordList(await api.get('list'), 'monitors').some((m) => String(m['id']) === monitorId);
  } catch {
    return false;
  }
}

function isPerNameRejection(e: unknown): e is VendorError {
  return e instanceof VendorError && e.status >= 400 && e.status < 500
    && !RUN_WIDE_4XX.has(e.status);
}

/** The vendor's own words from an error body, whatever its shape. */
function vendorMessage(body: unknown): string {
  if (typeof body === 'string') return body.trim() || 'no message';
  const top = asRecord(body);
  const nested = asRecord(top['error']);
  const detail = asRecord(top['detail'] ?? nested['detail']);
  for (const v of [detail['message'], top['message'], nested['message'],
    typeof top['detail'] === 'string' ? top['detail'] : undefined,
    typeof top['error'] === 'string' ? top['error'] : nested['code']]) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return 'no message';
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * An enabled subreddit is 'refused' if the capacity cap or a per-name 4xx turned it away,
 * 'synced' if it is on the monitor, and otherwise 'pending': a pass that
 * stopped before reaching it leaves it waiting. A disabled one gets NULL.
 * A subreddit enabled while the pass ran is not in `wanted`: it keeps
 * 'pending', and its request is later than this pass's start. The stamp
 * moves only when the status does, which is what the watch times.
 */
async function writeStatuses(
  sql: Sql,
  wanted: readonly string[],
  onMonitor: ReadonlySet<string>,
  refused: ReadonlyMap<string, string>,
): Promise<void> {
  const names = [...refused.keys()];
  const errors = [...refused.values()];
  const synced = wanted.filter((n) => onMonitor.has(n.toLowerCase()) && !refused.has(n.toLowerCase()));
  await sql`
    UPDATE subreddits s
       SET vendor_status = n.status,
           vendor_error = n.error,
           vendor_checked_at = CASE WHEN s.vendor_status IS DISTINCT FROM n.status
                                    THEN NOW() ELSE s.vendor_checked_at END
      FROM (SELECT t.name,
                   CASE WHEN NOT t.enabled THEN NULL
                        WHEN r.name IS NOT NULL THEN 'refused'
                        WHEN t.name = ANY(${synced}::text[]) THEN 'synced'
                        ELSE 'pending' END AS status,
                   CASE WHEN t.enabled THEN r.error END AS error
              FROM subreddits t
              LEFT JOIN unnest(${names}::text[], ${errors}::text[]) AS r(name, error) ON r.name = t.name
             WHERE t.name = ANY(${wanted}::text[]) OR NOT t.enabled) n
     WHERE s.name = n.name`;
}
