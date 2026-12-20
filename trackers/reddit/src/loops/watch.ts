// The ops watch: the api's view of the whole fleet, sent to the ops Telegram
// group through the alert relay (deploy/railway-alerts, POST /alert). The relay
// owns the group and its topic ids; this side names a topic key.
//
// Every worker reports through its heartbeat (heartbeat.ts), so one reader here
// covers the Railway worker and the OCI fleet alike. Raised alerts are kept in
// `watch_alerts`, and nothing is recorded as sent until the relay has taken it,
// so a relay or Telegram outage delays alerts rather than losing them.

import {createHash} from 'node:crypto';
import type {Sql} from '../db.ts';
import {DEAD_AFTER_S, problemText, type LoopFailures, type LoopName} from '../heartbeat.ts';
import {parseModelRef} from '../llm/ref.ts';
import type {Logger} from '../logger.ts';
import {parseEvalStallMin, parseLlmCreditAlertUsd, parsePollSource} from '../settings.ts';
import type {VendorHealth} from './vendorHealth.ts';

/** A loop is failing after this many bad iterations in a row. */
export const FAILING_AFTER = 3;
/** With poll_source = 'webhook', no delivery for this long pages ops. */
export const WEBHOOK_QUIET_AFTER_MIN = 90;
const WEBHOOK_QUIET_KEY = 'webhook:quiet';
const EVAL_STALLED_KEY = 'eval:stalled';
/** watch_alerts.worker_id for an alert about the fleet rather than one worker. */
const FLEET_ID = 'fleet';
const DIGEST_BATCH = 200;
const RETENTION_DAYS = 7;
/**
 * webhook_deliveries rows exist to spot a redelivery, and the vendor retries
 * and redrives within days, so a month covers every id it can send again.
 */
const DELIVERY_RETENTION_DAYS = 30;
const RELAY_TIMEOUT_MS = 15_000;
const WORKERS_LISTED = 5;
/**
 * The evaluate loop's account-level refusals (noteFatal). It logs one every
 * 15 minutes for as long as the account is refused, which /api/stats needs to
 * stay current, but the stall and refused-key alerts already stand for the
 * outage: the digest carries the first line and drops the rest.
 */
const STANDING_MESSAGES = ['provider key refused', 'provider account out of credit'];
/** Three of those intervals without a line means the outage ended. */
export const STANDING_GAP_MIN = 45;

export interface WatchDeps {
  sql: Sql;
  /** Logs relay failures, so it must not feed worker_errors. */
  logger: Logger;
  /** The api's own row: if the api is down, this loop is too, and Railway's webhook reports it. */
  selfId: string;
  relayUrl: string;
  relayToken: string;
}

export interface RelayAlert {
  topic: 'reddit_workers' | 'reddit_errors';
  status: 'firing' | 'resolved' | 'info';
  title: string;
  lines: string[];
}

interface WorkerRow {
  worker_id: string;
  role: string;
  silent_s: number;
  loop_failures: Partial<Record<LoopName, LoopFailures>>;
}

interface ErrorRow {
  id: string;
  worker_id: string;
  scope: string;
  message: string;
  fields: Record<string, unknown>;
  /** The digest already carried this standing problem, and it has not let up since. */
  repeat: boolean;
}

/** What to say when a fleet-wide alert clears, by the part of its key before the colon. */
const FLEET_RESOLUTIONS: Record<string, Pick<RelayAlert, 'title' | 'lines'>> = {
  webhook: {
    title: 'Reddit webhook back',
    lines: ['Deliveries resumed, or poll_source is no longer webhook.'],
  },
  eval: {
    title: 'Reddit evaluation resumed',
    lines: ['Posts are being judged again, none is waiting, or the stall alert is off.'],
  },
  vendor: {
    title: 'Reddit vendor monitor in sync again',
    lines: ['Every enabled subreddit is on the redditapis.com monitor, or poll_source is no longer webhook.'],
  },
  vendorstopped: {
    title: 'Reddit: redditapis.com monitor delivering again',
    lines: ['The monitor is active and its webhook is accepted, or poll_source is no longer webhook.'],
  },
  vendorfeeds: {
    title: 'Reddit: redditapis.com feeds back',
    lines: ['Every subreddit feed is polled on time again, or poll_source is no longer webhook.'],
  },
  vendorfailed: {
    title: 'Reddit: redditapis.com deliveries recovered',
    lines: ['Few or no deliveries failed in the last 24 hours, or poll_source is no longer webhook.'],
  },
  vendorunread: {
    title: 'Reddit: redditapis.com health readable again',
    lines: ['The monitor\'s health was read, or poll_source is no longer webhook.'],
  },
  llmkey: {
    title: 'Reddit: OpenRouter key accepted again',
    lines: ['The stored key answers, was replaced, or no model uses OpenRouter any more.'],
  },
  llmcredit: {
    title: 'Reddit: OpenRouter credit back above the threshold',
    lines: ['The balance is above the threshold, the check is off, or no model uses OpenRouter any more.'],
  },
};

/** One pass. True when error lines are still queued, so the loop comes straight back. */
export async function watchOnce(deps: WatchDeps): Promise<boolean> {
  await checkFleet(deps);
  const more = await sendErrorDigest(deps);
  await deps.sql`
    DELETE FROM worker_errors WHERE at < NOW() - make_interval(days => ${RETENTION_DAYS})`;
  await deps.sql`
    DELETE FROM webhook_deliveries
     WHERE received_at < NOW() - make_interval(days => ${DELIVERY_RETENTION_DAYS})`;
  return more;
}

async function checkFleet(deps: WatchDeps): Promise<void> {
  const {sql} = deps;
  const workers = await sql<WorkerRow[]>`
    SELECT worker_id, role, loop_failures,
           EXTRACT(EPOCH FROM NOW() - last_heartbeat_at)::float8 AS silent_s
      FROM workers
     WHERE worker_id <> ${deps.selfId}`;
  const raised = await sql<Array<{key: string; worker_id: string}>>`
    SELECT key, worker_id FROM watch_alerts`;
  const raisedKeys = new Set(raised.map((r) => r.key));

  const byId = new Map(workers.map((w) => [w.worker_id, w]));
  const down = new Set(workers.filter((w) => w.silent_s >= DEAD_AFTER_S).map((w) => w.worker_id));

  const wanted = new Map<string, {workerId: string; title: string; lines: string[]}>();
  const quiet = await webhookQuiet(sql);
  if (quiet) wanted.set(WEBHOOK_QUIET_KEY, {workerId: FLEET_ID, ...quiet});
  const stalled = await evalStalled(sql);
  if (stalled) wanted.set(EVAL_STALLED_KEY, {workerId: FLEET_ID, ...stalled});
  const drift = await vendorDrift(sql);
  if (drift) wanted.set(VENDOR_DRIFT_KEY, {workerId: FLEET_ID, ...drift});
  for (const [key, alert] of await vendorHealthAlerts(sql, raisedKeys)) {
    wanted.set(key, {workerId: FLEET_ID, ...alert});
  }
  for (const [key, alert] of await llmAlerts(sql, raisedKeys)) {
    wanted.set(key, {workerId: FLEET_ID, ...alert});
  }
  for (const w of workers) {
    if (down.has(w.worker_id)) {
      wanted.set(`down:${w.worker_id}`, {
        workerId: w.worker_id,
        title: `Reddit ${w.role} down: ${w.worker_id}`,
        lines: [`No heartbeat for ${minutes(w.silent_s)}.`],
      });
      continue;
    }
    for (const [loop, f] of Object.entries(w.loop_failures)) {
      if (!f || f.consecutiveFailures < FAILING_AFTER) continue;
      wanted.set(`failing:${w.worker_id}:${loop}`, {
        workerId: w.worker_id,
        title: `Reddit ${loop} failing on ${w.worker_id}`,
        lines: [
          `${f.consecutiveFailures} iterations in a row.`,
          `Last error: ${f.lastError ?? 'none recorded'}`,
          ...(f.lastErrorAt ? [`At ${f.lastErrorAt}`] : []),
        ],
      });
    }
  }

  for (const [key, alert] of wanted) {
    if (raisedKeys.has(key)) continue;
    if (await post(deps, {topic: 'reddit_workers', status: 'firing', title: alert.title, lines: alert.lines})) {
      await sql`
        INSERT INTO watch_alerts (key, worker_id) VALUES (${key}, ${alert.workerId})
        ON CONFLICT (key) DO NOTHING`;
    }
  }

  for (const r of raised) {
    if (wanted.has(r.key)) continue;
    const kind = r.key.slice(0, r.key.indexOf(':'));
    const fleet = FLEET_RESOLUTIONS[kind];
    if (fleet) {
      if (await post(deps, {topic: 'reddit_workers', status: 'resolved', ...fleet})) {
        await sql`DELETE FROM watch_alerts WHERE key = ${r.key}`;
      }
      continue;
    }
    // A failing loop on a worker that has since died is not a recovery; the
    // down alert speaks for it until the worker is back or gone.
    if (kind === 'failing' && down.has(r.worker_id)) continue;
    const worker = byId.get(r.worker_id);
    const loop = r.key.slice(r.key.lastIndexOf(':') + 1);
    const resolution: Pick<RelayAlert, 'title' | 'lines'> = kind === 'down'
      ? worker
        ? {title: `Reddit ${worker.role} back: ${r.worker_id}`, lines: ['Heartbeat resumed.']}
        : {title: `Reddit worker gone: ${r.worker_id}`, lines: ['Its row was removed: a clean shutdown, or deleted from the fleet view.']}
      : worker
        ? {title: `Reddit ${loop} recovered on ${r.worker_id}`, lines: ['Its last iteration ran clean.']}
        : {title: `Reddit ${loop} on ${r.worker_id}: worker gone`, lines: ['Its row was removed: a clean shutdown, or deleted from the fleet view.']};
    if (await post(deps, {topic: 'reddit_workers', status: 'resolved', ...resolution})) {
      await sql`DELETE FROM watch_alerts WHERE key = ${r.key}`;
    }
  }
}

/**
 * The webhook alert, when poll_source is 'webhook' and nothing has arrived for
 * WEBHOOK_QUIET_AFTER_MIN. Read straight from the table rather than through a
 * SettingsStore, so the watch sees a switch on its next pass.
 */
async function webhookQuiet(sql: Sql): Promise<{title: string; lines: string[]} | null> {
  // Only deliveries that added a post count as a sign of life: deliveries the
  // handler stored but could not use (a renamed vendor field, a monitor on the
  // wrong subreddits) must not keep this alert quiet while nothing is ingested.
  const [row] = await sql<Array<{value: unknown; quiet_s: number | null}>>`
    SELECT (SELECT value FROM settings WHERE key = 'poll_source') AS value,
           (SELECT EXTRACT(EPOCH FROM NOW() - MAX(received_at))::float8
              FROM webhook_deliveries WHERE inserted > 0) AS quiet_s`;
  if (parsePollSource(row?.value) !== 'webhook') return null;
  const quietS = row?.quiet_s ?? null;
  if (quietS !== null && quietS < WEBHOOK_QUIET_AFTER_MIN * 60) return null;
  return {
    title: 'Reddit webhook quiet',
    lines: [
      quietS === null
        ? 'The redditapis webhook has never delivered a new post, and poll_source is webhook.'
        : `No new post has arrived through the redditapis webhook for ${minutes(quietS)}.`,
      'The poll loop is idle, so no new posts are coming in.',
      'Check the subscription status on the ERP\'s Reddit page, then `pnpm redditapis status` for the vendor monitor\'s health and the api log for "webhook" lines.',
      'Setting poll_source back to reddit helps only with REDDIT_CLIENT_ID set: anonymous Reddit feeds are gone.',
    ],
  };
}

/**
 * The stall alert: posts discovered after the newest judged one have waited
 * longer than eval_stall_alert_min. The failing-loop alert misses a dead
 * provider key, because an iteration with nothing to claim is clean and the
 * streak restarts between posts; this one watches outcomes. Posts have no
 * evaluated-at, so discovery order stands in for it, which also lets the next
 * judged post outrun one post that always errors.
 *
 * A `new` post always counts. `failed` posts count only when two or more are
 * waiting: one post can fail on its own text (a refusal, a verdict that will
 * not parse) and stay parked through a quiet night with nothing wrong, while
 * two in a row with nothing judged between them is the pipeline. A
 * `duplicate` was judged: it is where a cross-post's verdict ends.
 */
async function evalStalled(sql: Sql): Promise<{title: string; lines: string[]} | null> {
  const [setting] = await sql<Array<{value: unknown}>>`
    SELECT value FROM settings WHERE key = 'eval_stall_alert_min'`;
  const limitMin = parseEvalStallMin(setting?.value);
  if (limitMin === 0) return null;
  // Migration 0015's partial indexes repeat these two status lists.
  const [row] = await sql<Array<{
    waiting: number; failed: number; new_s: number | null; failed_s: number | null;
  }>>`
    SELECT COUNT(*) FILTER (WHERE status = 'new')::int AS waiting,
           COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
           EXTRACT(EPOCH FROM NOW() - MIN(discovered_at) FILTER (WHERE status = 'new'))::float8 AS new_s,
           EXTRACT(EPOCH FROM NOW() - MIN(discovered_at) FILTER (WHERE status = 'failed'))::float8 AS failed_s
      FROM posts
     WHERE status IN ('new', 'failed')
       AND discovered_at > COALESCE(
             (SELECT MAX(discovered_at) FROM posts
               WHERE status IN ('rejected', 'target', 'notified', 'duplicate')),
             '-infinity')`;
  const failedS = (row?.failed ?? 0) >= 2 ? row!.failed_s : null;
  const stalledS = Math.max(row?.new_s ?? -1, failedS ?? -1);
  if (stalledS < limitMin * 60) return null;
  const [last] = await sql<Array<{error: string | null}>>`
    SELECT loop_failures->'evaluate'->>'lastError' AS error
      FROM workers
     WHERE loop_failures->'evaluate'->>'lastErrorAt' IS NOT NULL
     ORDER BY loop_failures->'evaluate'->>'lastErrorAt' DESC
     LIMIT 1`;
  return {
    title: 'Reddit evaluation stalled',
    lines: [
      `No post has been judged for ${minutes(stalledS)}; ${row!.waiting} waiting and ${row!.failed} failed since.`,
      `Last evaluate error: ${last?.error ?? 'none recorded'}`,
      'The usual cause is a provider key that is refused or out of credit: check ERP Settings ▸ AI models.',
      `Threshold ${limitMin} min, set on the ERP's Reddit page (Workflow ▸ Evaluate).`,
    ],
  };
}

const VENDOR_DRIFT_KEY = 'vendor:drift';
/** Three reconcile passes: a blip at the vendor is over by then. */
export const VENDOR_DRIFT_AFTER_MIN = 45;

/**
 * The subscription alert: with poll_source 'webhook' and a vendor key stored,
 * the monitor has not matched the enabled subreddits for
 * VENDOR_DRIFT_AFTER_MIN. Those subreddits deliver nothing, and the quiet
 * alert cannot see it while any other subreddit still does. Silent without a
 * key: the ERP page says that the sync is off. A key stored a moment ago has
 * not had its first pass, so nothing is behind until the key is that old too.
 */
async function vendorDrift(sql: Sql): Promise<{title: string; lines: string[]} | null> {
  const [row] = await sql<Array<{
    source: unknown; key_old: boolean | null; last_error: string | null;
    stale_s: number | null; behind: string[] | null;
  }>>`
    SELECT (SELECT value FROM settings WHERE key = 'poll_source') AS source,
           (SELECT updated_at < NOW() - make_interval(mins => ${VENDOR_DRIFT_AFTER_MIN})
              FROM service_secrets WHERE name = 'redditapis_key') AS key_old,
           s.last_error,
           EXTRACT(EPOCH FROM NOW() - s.failing_since)::float8 AS stale_s,
           (SELECT array_agg(name ORDER BY name) FROM subreddits
             WHERE enabled AND vendor_status IS DISTINCT FROM 'synced'
               AND COALESCE(vendor_checked_at, created_at)
                   < NOW() - make_interval(mins => ${VENDOR_DRIFT_AFTER_MIN})) AS behind
      FROM vendor_sync_state s`;
  // key_old is null without a key.
  if (!row || parsePollSource(row.source) !== 'webhook' || row.key_old === null) return null;
  const failing = row.last_error !== null && (row.stale_s ?? 0) >= VENDOR_DRIFT_AFTER_MIN * 60;
  const behind = row.key_old ? row.behind ?? [] : [];
  if (!failing && behind.length === 0) return null;
  return {
    title: 'Reddit vendor monitor out of sync',
    lines: [
      ...(behind.length > 0 ? [`Not on the redditapis.com monitor: ${behind.join(', ')}. No post arrives from them.`] : []),
      ...(failing ? [`Last sync error: ${row.last_error}`] : []),
      'See the subreddit list on the ERP\'s Reddit page; `pnpm redditapis status` shows the vendor side.',
    ],
  };
}

const VENDOR_STOPPED_KEY = 'vendorstopped:redditapis';
const VENDOR_FEEDS_KEY = 'vendorfeeds:redditapis';
const VENDOR_FAILED_KEY = 'vendorfailed:redditapis';
const VENDOR_UNREAD_KEY = 'vendorunread:redditapis';
/** The vendor's feeds stall and recover by themselves; only a lasting stall is news. */
export const VENDOR_FEEDS_BEHIND_AFTER_MIN = 30;
/** The vendor retries each delivery for about 21 minutes, so a few failures are a redeploy. */
export const VENDOR_FAILED_OVER = 10;
/** Three missed reads: an older snapshot says nothing about now. */
const VENDOR_HEALTH_FRESH_MIN = 15;

/**
 * The monitor's own health, from what loops/vendorHealth.ts last stored. The
 * quiet alert takes 90 minutes to see a stopped monitor, and never sees one
 * stalled feed while the others deliver. While the snapshot is stale, what is
 * raised stays raised and nothing new is, except that it cannot be read; and
 * that stays with the drift alert when the sync is failing too, since both
 * use one key.
 */
async function vendorHealthAlerts(
  sql: Sql,
  raised: ReadonlySet<string>,
): Promise<Map<string, {title: string; lines: string[]}>> {
  const out = new Map<string, {title: string; lines: string[]}>();
  const [row] = await sql<Array<{
    source: unknown; health: VendorHealth | null; fresh: boolean | null; behind_s: number | null;
    health_error: string | null; unread_s: number | null; sync_failing: boolean;
  }>>`
    SELECT (SELECT value FROM settings WHERE key = 'poll_source') AS source,
           health, health_error,
           health_at > NOW() - make_interval(mins => ${VENDOR_HEALTH_FRESH_MIN}) AS fresh,
           EXTRACT(EPOCH FROM NOW() - feeds_behind_since)::float8 AS behind_s,
           EXTRACT(EPOCH FROM NOW() - health_failing_since)::float8 AS unread_s,
           last_error IS NOT NULL AS sync_failing
      FROM vendor_sync_state`;
  if (!row || parsePollSource(row.source) !== 'webhook') return out;

  if ((row.unread_s ?? 0) >= VENDOR_DRIFT_AFTER_MIN * 60 && (!row.sync_failing || raised.has(VENDOR_UNREAD_KEY))) {
    out.set(VENDOR_UNREAD_KEY, {
      title: 'Reddit: redditapis.com health can\'t be read',
      lines: [
        `No answer about the monitor for ${minutes(row.unread_s!)}. Last error: ${row.health_error ?? 'none recorded'}`,
        'Posts may still be arriving; a stopped monitor or a stalled feed would go unseen meanwhile.',
      ],
    });
  }

  const h = row.health;
  if (!h) return out;
  if (!row.fresh) {
    // Already-raised keys are skipped by the caller, so the text is never sent.
    for (const key of [VENDOR_STOPPED_KEY, VENDOR_FEEDS_KEY, VENDOR_FAILED_KEY]) {
      if (raised.has(key)) out.set(key, {title: '', lines: []});
    }
    return out;
  }

  if (!h.active || (h.destination !== null && h.destination !== 'ok')) {
    out.set(VENDOR_STOPPED_KEY, {
      title: 'Reddit: redditapis.com monitor stopped',
      lines: [
        h.active
          ? `Its webhook is not being delivered to: ${h.destinationDetail ?? h.destination}.`
          : `The monitor is paused: ${h.pausedReason ?? 'the vendor gives no reason'}.`,
        'No new post arrives until it runs again. Check the plan and billing at redditapis.com.',
      ],
    });
  }
  if ((row.behind_s ?? 0) >= VENDOR_FEEDS_BEHIND_AFTER_MIN * 60) {
    const names = h.feedsBehind.map((f) => `r/${f.subreddit} (${f.state})`);
    out.set(VENDOR_FEEDS_KEY, {
      title: 'Reddit: redditapis.com feeds behind',
      lines: [
        `${h.feedsLive ?? '?'} of ${h.feedsExpected ?? '?'} feeds polled on time, for ${minutes(row.behind_s!)} now.`,
        ...(names.length > 0 ? [`Behind: ${names.join(', ')}`] : []),
        'Posts from these arrive late or not at all. The fault is usually the vendor\'s or Reddit\'s; '
        + 'a held feed is a subreddit that went private or was banned.',
      ],
    });
  }
  if ((h.failed24h ?? 0) > VENDOR_FAILED_OVER) {
    out.set(VENDOR_FAILED_KEY, {
      title: 'Reddit: redditapis.com deliveries failing',
      lines: [
        `${h.failed24h} deliveries failed and ${h.delivered24h ?? '?'} arrived in the last 24 hours.`,
        'The vendor gave up on those posts. Check the api log for "webhook" lines, '
        + 'then run `pnpm redditapis redrive --since-hours N`: posts older than a day are dropped.',
      ],
    });
  }
  return out;
}

const LLM_KEY_REFUSED_KEY = 'llmkey:openrouter';
const LLM_CREDIT_LOW_KEY = 'llmcredit:openrouter';
const LLM_CHECK_EVERY_MS = 60 * 60_000;
/** An unanswered check is asked again this soon rather than an hour later. */
const LLM_RECHECK_MS = 5 * 60_000;
const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/key';

interface LlmHealth {
  /** When to ask OpenRouter again. */
  nextAt: number;
  /** Which key this is about. Never the key. */
  keyId: string;
  /** Null until OpenRouter has answered for this key. */
  answer: {refused: boolean; remainingUsd: number | null} | null;
}

let llmHealth: LlmHealth | null = null;

/** Forgets the last OpenRouter answer, so tests start from a clean slate. */
export function resetLlmHealth(): void {
  llmHealth = null;
}

/**
 * What OpenRouter says about a key: refused, or how many dollars are left.
 * Null when it did not answer. Only a key with a credit limit reports what
 * is left (`limit_remaining`); the account's balance (/credits) is open to
 * management keys alone, which cannot judge posts.
 */
async function readOpenRouter(apiKey: string): Promise<LlmHealth['answer']> {
  try {
    const res = await fetch(OPENROUTER_KEY_URL, {
      headers: {Authorization: `Bearer ${apiKey}`},
      signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
    });
    if (res.status === 401) return {refused: true, remainingUsd: null};
    if (!res.ok) return null;
    const left = (await res.json() as {data?: {limit_remaining?: unknown}}).data?.limit_remaining;
    return {refused: false, remainingUsd: typeof left === 'number' ? left : null};
  } catch {
    return null;
  }
}

/**
 * The OpenRouter alerts: the stored key is refused, or what is left of its
 * credit limit is under llm_credit_alert_usd. Asked hourly, and only while
 * the live or candidate model runs on OpenRouter. The last answer stands
 * between checks, so an alert neither repeats nor resolves on the passes in
 * between; with no answer yet, whatever is raised stays raised.
 */
async function llmAlerts(
  sql: Sql,
  raised: ReadonlySet<string>,
): Promise<Map<string, {title: string; lines: string[]}>> {
  const out = new Map<string, {title: string; lines: string[]}>();
  const [row] = await sql<Array<{
    api_key: string | null; threshold: unknown; live: unknown; trial: unknown; candidate: unknown;
  }>>`
    SELECT (SELECT api_key FROM llm_keys WHERE provider = 'openrouter') AS api_key,
           (SELECT value FROM settings WHERE key = 'llm_credit_alert_usd') AS threshold,
           (SELECT value FROM settings WHERE key = 'llm_model') AS live,
           (SELECT value FROM settings WHERE key = 'candidate_eval_prompt') AS trial,
           (SELECT value FROM settings WHERE key = 'candidate_llm_model') AS candidate`;
  const onOpenRouter = (m: unknown) =>
    typeof m === 'string' && m !== '' && parseModelRef(m).provider === 'openrouter';
  // The candidate model runs only while a prompt is on trial.
  const trialOn = typeof row?.trial === 'string' && row.trial.trim() !== '';
  if (!row?.api_key || !(onOpenRouter(row.live) || (trialOn && onOpenRouter(row.candidate)))) {
    llmHealth = null;
    return out;
  }

  const keyId = createHash('sha256').update(row.api_key).digest('hex').slice(0, 12);
  const now = Date.now();
  if (!llmHealth || llmHealth.keyId !== keyId || now >= llmHealth.nextAt) {
    const answer = await readOpenRouter(row.api_key);
    llmHealth = {
      nextAt: now + (answer ? LLM_CHECK_EVERY_MS : LLM_RECHECK_MS),
      keyId,
      answer: answer ?? (llmHealth?.keyId === keyId ? llmHealth.answer : null),
    };
  }
  const answer = llmHealth.answer;
  if (!answer) {
    // Already-raised keys are skipped by the caller, so the text is never sent.
    for (const key of [LLM_KEY_REFUSED_KEY, LLM_CREDIT_LOW_KEY]) {
      if (raised.has(key)) out.set(key, {title: '', lines: []});
    }
    return out;
  }

  if (answer.refused) {
    out.set(LLM_KEY_REFUSED_KEY, {
      title: 'Reddit: OpenRouter refuses the stored key',
      lines: [
        'OpenRouter answered 401 to the tracker\'s key, so no post can be judged.',
        'Posts wait unjudged and count no attempt. Paste a working key on ERP Settings ▸ AI models.',
      ],
    });
  }
  const limitUsd = parseLlmCreditAlertUsd(row.threshold);
  if (limitUsd > 0 && answer.remainingUsd !== null && answer.remainingUsd < limitUsd) {
    out.set(LLM_CREDIT_LOW_KEY, {
      title: 'Reddit: OpenRouter credit low',
      lines: [
        `$${answer.remainingUsd.toFixed(2)} left of the key's credit limit, under the $${limitUsd} threshold.`,
        'At zero every evaluation is refused. Raise the limit or add credit at https://openrouter.ai/settings/keys.',
        'Threshold set on the ERP\'s Reddit page (Workflow ▸ Evaluate); 0 turns this off.',
      ],
    });
  }
  return out;
}

/** Every warn/error line since the last digest but a standing problem's repeats, grouped by what it says. */
async function sendErrorDigest(deps: WatchDeps): Promise<boolean> {
  const {sql} = deps;
  const rows = await sql<ErrorRow[]>`
    SELECT e.id::text, e.worker_id, e.scope, e.message, e.fields,
           e.message = ANY(${STANDING_MESSAGES}) AND EXISTS (
             SELECT 1 FROM worker_errors p
              WHERE p.sent_at IS NOT NULL
                AND p.worker_id = e.worker_id
                AND p.message = e.message
                AND p.fields->>'setting' IS NOT DISTINCT FROM e.fields->>'setting'
                AND p.fields->>'provider' IS NOT DISTINCT FROM e.fields->>'provider'
                AND p.at <= e.at
                AND p.at > e.at - make_interval(mins => ${STANDING_GAP_MIN})) AS repeat
      FROM worker_errors e
     WHERE e.sent_at IS NULL
     ORDER BY e.id
     LIMIT ${DIGEST_BATCH}`;
  if (rows.length === 0) return false;
  const fresh = rows.filter((r) => !r.repeat);

  const groups = new Map<string, {scope: string; text: string; count: number; workers: Set<string>}>();
  for (const row of fresh) {
    const text = problemText(row.message, row.fields);
    const key = `${row.scope}\u0000${text}`;
    const group = groups.get(key) ?? {scope: row.scope, text, count: 0, workers: new Set<string>()};
    group.count++;
    group.workers.add(row.worker_id);
    groups.set(key, group);
  }
  const lines = [...groups.values()]
    .sort((a, b) => b.count - a.count)
    .map((g) => `${g.count}× ${g.scope || 'main'} · ${g.text} — ${listWorkers(g.workers)}`);

  // A repeat is marked sent like the rest, so each one carries the run on.
  const delivered = fresh.length === 0 || await post(deps, {
    topic: 'reddit_errors',
    status: 'info',
    title: `Reddit: ${fresh.length} warn/error line${fresh.length === 1 ? '' : 's'}`,
    lines,
  });
  if (!delivered) return false;
  await sql`
    UPDATE worker_errors SET sent_at = NOW()
     WHERE id = ANY(${rows.map((r) => r.id)}::bigint[])`;
  return rows.length === DIGEST_BATCH;
}

async function post(deps: WatchDeps, alert: RelayAlert): Promise<boolean> {
  try {
    const res = await fetch(deps.relayUrl, {
      method: 'POST',
      headers: {Authorization: `Bearer ${deps.relayToken}`, 'Content-Type': 'application/json'},
      body: JSON.stringify(alert),
      signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
    });
    if (res.ok) return true;
    deps.logger.warn('alert relay refused the alert', {status: res.status, title: alert.title});
  } catch (e) {
    deps.logger.warn('alert relay unreachable', {error: e instanceof Error ? e.message : String(e)});
  }
  return false;
}

function minutes(seconds: number): string {
  const m = Math.round(seconds / 60);
  return m < 120 ? `${m} min` : `${Math.round(m / 60)} h`;
}

function listWorkers(workers: Set<string>): string {
  const ids = [...workers].sort();
  const shown = ids.slice(0, WORKERS_LISTED).join(', ');
  return ids.length > WORKERS_LISTED ? `${shown} +${ids.length - WORKERS_LISTED}` : shown;
}
