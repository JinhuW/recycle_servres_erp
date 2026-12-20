// Reads how the redditapis.com monitor is doing and stores it, for the watch
// to page from and the ERP's Reddit page to show. The vendor sync beside it
// only compares subreddit lists: a paused monitor, deliveries that fail and a
// feed the vendor stopped polling all look "in step" to it.
//
// Read-only, and both calls are free, so two api copies overlapping in a
// redeploy do no harm and it takes no lease.

import type {Sql} from '../db.ts';
import type {Logger} from '../logger.ts';
import {asRecord, recordList, RedditApisClient} from '../redditapis.ts';
import {readSecret} from '../secrets.ts';
import type {SettingsStore} from '../settings.ts';

/** The vendor is asked this often, whether or not the last read worked. */
export const HEALTH_EVERY_S = 5 * 60;
/** Feeds listed by name in the snapshot; the counts cover the rest. */
const FEEDS_LISTED = 25;

/** A subreddit feed the vendor is not polling on time. */
export interface FeedBehind {
  subreddit: string;
  /** The vendor's word: stalled, never_polled, unregistered or held. */
  state: string;
  lastPollAt: string | null;
  error: string | null;
}

/** GET /api/subreddits returns this as `vendor.health`; the ERP reads it, so fields are only added. */
export interface VendorHealth {
  active: boolean;
  pausedReason: string | null;
  /** 'ok', or what the vendor says is wrong with the webhook it delivers to. */
  destination: string | null;
  destinationDetail: string | null;
  delivered24h: number | null;
  failed24h: number | null;
  /** Withheld by the vendor, mostly posts already old when first seen. */
  suppressed24h: number | null;
  lastMatchAt: string | null;
  /** 'live', 'degraded' or 'unknown'. */
  feeds: string | null;
  feedsLive: number | null;
  feedsExpected: number | null;
  feedsBehind: FeedBehind[];
  /** 'complete', 'partial', 'degraded' or 'unknown'. */
  coverage: string | null;
  missedEstimate: number | null;
  plan: string | null;
  subredditsUsed: number | null;
  subredditsTotal: number | null;
}

export interface VendorHealthDeps {
  sql: Sql;
  settings: SettingsStore;
  logger: Logger;
  /** Tests pass a fake; the loop builds a client from the stored key. */
  client?: {get(path: string, query?: Record<string, string>): Promise<unknown>};
}

/** One pass. Always reports idle: the loop's interval is the pacing. */
export async function vendorHealthOnce(deps: VendorHealthDeps): Promise<boolean> {
  const {sql, logger} = deps;
  const key = (await deps.settings.get()).pollSource === 'webhook'
    ? await readSecret(sql, 'redditapis_key')
    : null;
  if (!key) {
    // Nobody is reading it any more, so an old answer must not pass for news.
    await sql`
      UPDATE vendor_sync_state
         SET health = NULL, health_at = NULL, health_tried_at = NULL, health_error = NULL,
             health_failing_since = NULL, feeds_behind_since = NULL
       WHERE health_tried_at IS NOT NULL`;
    return false;
  }

  const [state] = await sql<Array<{due: boolean; started_at: Date}>>`
    SELECT NOW() AS started_at,
           (health_tried_at IS NULL
            OR (requested_at IS NOT NULL AND requested_at > health_tried_at)
            OR health_tried_at < NOW() - make_interval(secs => ${HEALTH_EVERY_S}::int)) AS due
      FROM vendor_sync_state`;
  if (!state?.due) return false;

  try {
    const health = await readHealth(deps.client ?? new RedditApisClient(key));
    const behind = health.feeds === 'degraded';
    // An 'unknown' reading neither starts the clock nor stops it.
    const live = health.feeds === 'live';
    await sql`
      UPDATE vendor_sync_state
         SET health = ${sql.json(health as never)}, health_at = NOW(), health_tried_at = ${state.started_at},
             health_error = NULL, health_failing_since = NULL,
             feeds_behind_since = CASE WHEN ${behind} THEN COALESCE(feeds_behind_since, ${state.started_at})
                                       WHEN ${live} THEN NULL
                                       ELSE feeds_behind_since END`;
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    await sql`
      UPDATE vendor_sync_state
         SET health_tried_at = ${state.started_at}, health_error = ${error},
             health_failing_since = COALESCE(health_failing_since, ${state.started_at})`;
    // Info, not warn: the watch pages from the stored state once it has lasted.
    logger.info('vendor health read failed', {error});
  }
  return false;
}

async function readHealth(api: NonNullable<VendorHealthDeps['client']>): Promise<VendorHealth> {
  const list = await api.get('list');
  const monitors = recordList(list, 'monitors');
  if (monitors.length !== 1) throw new Error(`${monitors.length} monitors exist, expected exactly one`);
  return parseHealth(await api.get('health', {id: String(monitors[0]!['id'])}), asRecord(list)['slots']);
}

/** Trims the vendor's answer. A field it renames reads as null, never as a healthy value. */
export function parseHealth(body: unknown, slots: unknown): VendorHealth {
  const h = asRecord(body);
  if (typeof h['active'] !== 'boolean') throw new Error('the vendor\'s health answer has no `active` field');
  const destination = asRecord(h['destination']);
  const liveness = asRecord(h['stream_liveness']);
  const coverage = asRecord(h['coverage_24h']);
  const plan = asRecord(slots);
  return {
    active: h['active'],
    pausedReason: text(h['paused_reason']),
    destination: text(destination['state']),
    destinationDetail: text(destination['detail']),
    delivered24h: count(h['delivered_24h']),
    failed24h: count(h['failed_24h']),
    suppressed24h: count(h['suppressed_24h']),
    lastMatchAt: text(h['last_match_at']),
    feeds: text(liveness['status']),
    feedsLive: count(liveness['streams_live']),
    feedsExpected: count(liveness['streams_expected']),
    feedsBehind: recordList(liveness, 'streams')
      .filter((s) => typeof s['state'] === 'string' && s['state'] !== 'live')
      .slice(0, FEEDS_LISTED)
      .map((s) => ({
        subreddit: String(s['subreddit'] ?? ''),
        state: String(s['state']),
        lastPollAt: text(s['last_poll_at']),
        error: text(s['last_poll_error']) ?? text(s['detail']),
      })),
    coverage: text(coverage['status']),
    missedEstimate: count(coverage['posts_missed_estimate']),
    plan: text(plan['tier']),
    subredditsUsed: count(plan['distinct_subreddits_used']),
    subredditsTotal: count(plan['distinct_subreddits_total']),
  };
}

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, 300) : null;
}

function count(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
