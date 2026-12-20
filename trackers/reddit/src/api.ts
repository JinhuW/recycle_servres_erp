// Admin and UI surface. This is the only way to change what the fleet watches
// or how it evaluates posts — there is no CLI. All state lives in the shared
// database, so this can run anywhere that can reach it.

import {bodyLimit} from 'hono/body-limit';
import {Hono} from 'hono';
import {analytics, ANALYTICS_WINDOWS, type AnalyticsWindow} from './analytics.ts';
import {requeuePost} from './claims.ts';
import type {Sql} from './db.ts';
import {DEAD_AFTER_S, STALE_AFTER_S, type LoopName, type LoopStatus} from './heartbeat.ts';
import {invalidKeyReason, isProvider, PROVIDERS, type KeyStore} from './llm/keys.ts';
import {isModelRef, parseModelRef} from './llm/ref.ts';
import type {VendorHealth} from './loops/vendorHealth.ts';
import {requestVendorSync} from './loops/vendorSync.ts';
import {candidateConfig, liveConfig, promptHash, promptStats} from './prompts.ts';
import {createRule, deleteRule, listRules, updateRule} from './rules.ts';
import {isSecretName, removeSecret, SECRET_NAMES, secretSummary, writeSecret} from './secrets.ts';
import {seen} from './seen.ts';
import {createLogger, type Logger} from './logger.ts';
import {
  EVAL_STALL_MAX_MIN,
  isEvalStallMin,
  isLlmCreditAlertUsd,
  isLlmMaxTokens,
  isSettingKey,
  LLM_CREDIT_ALERT_MAX_USD,
  LLM_MAX_TOKENS_MAX,
  LLM_MAX_TOKENS_MIN,
  SETTING_KEYS,
  type SettingsStore,
} from './settings.ts';
import {sendMessage} from './telegram.ts';
import {WEBHOOK_BODY_LIMIT_BYTES, webhookHandler} from './webhook.ts';

export interface ApiDeps {
  sql: Sql;
  settings: SettingsStore;
  /** Provider API keys; the ERP is the only writer. */
  keys: KeyStore;
  botToken: string;
  apiToken: string;
  workerId: string;
  startedAt: number;
  /** redditapis.com webhook HMAC secret; '' means the webhook route answers 503, so the vendor retries. */
  webhookSecret?: string;
  /** The process logger, whose warn/error lines reach the ops group. */
  logger?: Logger;
}

export interface MatchRow {
  reddit_id: string;
  subreddit: string;
  title: string;
  llm_summary: string | null;
  llm_price: string | null;
  url: string;
  posted_at: Date;
  discovered_at: Date;
  notified_at: Date | null;
  status: string;
}

const MAX_LIMIT = 500;
/** A day. Above it a typo (seconds for milliseconds) parks a subreddit for good. */
const MAX_POLL_INTERVAL_S = 86_400;

function parseLimit(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(Math.floor(value), MAX_LIMIT);
}

function parseSince(raw: string | undefined): Date | null | 'invalid' {
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? 'invalid' : date;
}

const SINCE_INVALID = 'since must be an ISO 8601 timestamp';

export function createApi(deps: ApiDeps): Hono {
  const app = new Hono();

  // Health is unauthenticated so uptime checks and load balancers can use it.
  app.get('/health', async (c) => {
    let dbOk = true;
    let counts: Record<string, number> = {};
    try {
      const rows = await deps.sql<Array<{status: string; count: string}>>`
        SELECT status, COUNT(*)::text AS count FROM posts GROUP BY status`;
      counts = Object.fromEntries(rows.map((r) => [r.status, Number(r.count)]));
    } catch {
      dbOk = false;
    }
    return c.json({
      ok: dbOk,
      workerId: deps.workerId,
      uptimeSeconds: Math.round((Date.now() - deps.startedAt) / 1000),
      posts: counts,
    }, dbOk ? 200 : 503);
  });

  // Registered outside /api/*: the vendor cannot send our Bearer token, and
  // the HMAC signature is this route's authentication (src/webhook.ts).
  // The process logger feeds the registry, so a malformed delivery or a 500
  // reaches the ops group like any other warn/error; tests fall back to a
  // plain one. The body limit keeps a huge upload to this public route from
  // exhausting the api's memory before the signature is checked.
  app.post(
    '/webhooks/redditapis',
    bodyLimit({
      maxSize: WEBHOOK_BODY_LIMIT_BYTES,
      onError: (c) => c.json({error: 'payload too large'}, 413),
    }),
    webhookHandler(
      deps,
      deps.logger?.child('webhook')
        ?? createLogger(deps.workerId, process.env['LOG_LEVEL'] || 'info', 'webhook'),
    ),
  );

  app.use('/api/*', async (c, next) => {
    const header = c.req.header('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!deps.apiToken || token !== deps.apiToken) {
      return c.json({error: 'unauthorized'}, 401);
    }
    await next();
  });

  // The deliverable: LLM summary plus the link, newest first. A cross-post
  // copy is left out: buyers got its listing once, through the other copy.
  app.get('/api/matches', async (c) => {
    const limit = parseLimit(c.req.query('limit'), 50);
    const sinceDate = parseSince(c.req.query('since'));
    if (sinceDate === 'invalid') return c.json({error: SINCE_INVALID}, 400);

    const rows = await deps.sql<MatchRow[]>`
      SELECT reddit_id, subreddit, title, llm_summary, llm_price, url,
             posted_at, discovered_at, notified_at, status
        FROM posts
       WHERE is_target IS TRUE AND status <> 'duplicate'
         ${sinceDate ? deps.sql`AND discovered_at >= ${sinceDate}` : deps.sql``}
       ORDER BY discovered_at DESC
       LIMIT ${limit}`;

    return c.json({
      count: rows.length,
      matches: rows.map((r) => ({
        redditId: r.reddit_id,
        subreddit: r.subreddit,
        title: r.title,
        summary: r.llm_summary,
        price: r.llm_price,
        url: r.url,
        postedAt: r.posted_at,
        discoveredAt: r.discovered_at,
        notifiedAt: r.notified_at,
        status: r.status,
      })),
    });
  });

  app.get('/api/subreddits', async (c) => {
    const [rows, [state], secrets, settings] = await Promise.all([
      deps.sql`
        SELECT name, enabled, poll_interval_seconds, next_poll_at, last_polled_at,
               last_status, consecutive_errors, claimed_by,
               vendor_status, vendor_error, vendor_checked_at
          FROM subreddits ORDER BY name`,
      deps.sql<Array<{
        monitor_id: string | null; last_ok_at: Date | null; last_error: string | null;
        health: VendorHealth | null; health_at: Date | null; health_error: string | null;
      }>>`
        SELECT monitor_id, last_ok_at, last_error, health, health_at, health_error FROM vendor_sync_state`,
      secretSummary(deps.sql),
      deps.settings.get(),
    ]);
    return c.json({
      subreddits: rows,
      // Additive: an ERP from before the vendor sync ignores it.
      vendor: {
        pollSource: settings.pollSource,
        keyConfigured: secrets.some((s) => s.name === 'redditapis_key' && s.configured),
        monitorId: state?.monitor_id ?? null,
        lastOkAt: state?.last_ok_at ?? null,
        lastError: state?.last_error ?? null,
        health: state?.health ?? null,
        healthAt: state?.health_at ?? null,
        healthError: state?.health_error ?? null,
      },
    });
  });

  // "Sync now" on the ERP page. The loop does the work on its next pass.
  // Not a subreddit name: those have no hyphen.
  app.post('/api/subreddits/vendor-sync', async (c) => {
    await requestVendorSync(deps.sql);
    return c.json({requested: true}, 202);
  });

  app.post('/api/subreddits', async (c) => {
    const body = await c.req.json().catch(() => null) as
      {name?: unknown; pollIntervalSeconds?: unknown} | null;
    const name = typeof body?.name === 'string' ? body.name.trim().replace(/^\/?r\//, '') : '';
    if (!/^[A-Za-z0-9_]{2,30}$/.test(name)) {
      return c.json({error: 'name must be a subreddit name without the r/ prefix'}, 400);
    }

    const interval = body?.pollIntervalSeconds === undefined
      ? 90
      : Number(body.pollIntervalSeconds);
    if (!Number.isFinite(interval) || interval < 30 || interval > MAX_POLL_INTERVAL_S) {
      return c.json({error: `pollIntervalSeconds must be from 30 to ${MAX_POLL_INTERVAL_S}`}, 400);
    }

    // 'pending' until the vendor sync has put it on the monitor; one already
    // enabled keeps the status it has.
    const [row] = await deps.sql`
      INSERT INTO subreddits (name, poll_interval_seconds, vendor_status, vendor_checked_at)
      VALUES (${name.toLowerCase()}, ${Math.floor(interval)}, 'pending', NOW())
      ON CONFLICT (name) DO UPDATE
        SET enabled = TRUE, poll_interval_seconds = EXCLUDED.poll_interval_seconds,
            vendor_status = CASE WHEN subreddits.enabled THEN subreddits.vendor_status ELSE 'pending' END,
            vendor_error = CASE WHEN subreddits.enabled THEN subreddits.vendor_error END,
            vendor_checked_at = CASE WHEN subreddits.enabled THEN subreddits.vendor_checked_at ELSE NOW() END
      RETURNING *`;
    await requestVendorSync(deps.sql);
    return c.json({subreddit: row}, 201);
  });

  app.patch('/api/subreddits/:name', async (c) => {
    const name = c.req.param('name').toLowerCase();
    const body = await c.req.json().catch(() => null) as
      {enabled?: unknown; pollIntervalSeconds?: unknown} | null;
    if (!body) return c.json({error: 'body must be a JSON object'}, 400);

    const enabled = typeof body.enabled === 'boolean' ? body.enabled : null;
    let interval: number | null = null;
    if (body.pollIntervalSeconds !== undefined) {
      const value = Number(body.pollIntervalSeconds);
      if (!Number.isFinite(value) || value < 30 || value > MAX_POLL_INTERVAL_S) {
        return c.json({error: `pollIntervalSeconds must be from 30 to ${MAX_POLL_INTERVAL_S}`}, 400);
      }
      interval = Math.floor(value);
    }
    if (enabled === null && interval === null) {
      return c.json({error: 'nothing to update'}, 400);
    }

    // Every right-hand side reads the row as it was, so `enabled` below is the
    // old value: the vendor status moves only when the switch does.
    const [row] = await deps.sql`
      UPDATE subreddits
         SET enabled = COALESCE(${enabled}, enabled),
             poll_interval_seconds = COALESCE(${interval}, poll_interval_seconds),
             vendor_status = CASE WHEN ${enabled}::boolean IS NULL OR ${enabled}::boolean = enabled THEN vendor_status
                                  WHEN ${enabled}::boolean THEN 'pending' END,
             vendor_error = CASE WHEN ${enabled}::boolean IS NULL OR ${enabled}::boolean = enabled THEN vendor_error END,
             vendor_checked_at = CASE WHEN ${enabled}::boolean IS NULL OR ${enabled}::boolean = enabled
                                      THEN vendor_checked_at ELSE NOW() END
       WHERE name = ${name}
      RETURNING *`;
    if (!row) return c.json({error: 'not found'}, 404);
    if (enabled !== null) await requestVendorSync(deps.sql);
    return c.json({subreddit: row});
  });

  app.delete('/api/subreddits/:name', async (c) => {
    const rows = await deps.sql`
      DELETE FROM subreddits WHERE name = ${c.req.param('name').toLowerCase()}
      RETURNING name`;
    if (rows.length === 0) return c.json({error: 'not found'}, 404);
    await requestVendorSync(deps.sql);
    return c.json({deleted: rows[0]!['name']});
  });

  // Fleet visibility, filterable by liveness and paginated for the UI's
  // infinite scroll. Most recently heard-from first.
  const WORKER_STATUSES = ['all', 'live', 'stale', 'dead'] as const;

  app.get('/api/workers', async (c) => {
    const status = c.req.query('status') ?? 'all';
    if (!(WORKER_STATUSES as readonly string[]).includes(status)) {
      return c.json({error: `status must be one of ${WORKER_STATUSES.join(', ')}`}, 400);
    }
    const limit = parseLimit(c.req.query('limit'), 100);
    const rawOffset = Number(c.req.query('offset') ?? 0);
    const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;

    const {sql} = deps;
    const age = sql`EXTRACT(EPOCH FROM (NOW() - last_heartbeat_at))`;
    const statusFilter =
      status === 'live' ? sql`WHERE ${age} < ${STALE_AFTER_S}`
      : status === 'stale' ? sql`WHERE ${age} >= ${STALE_AFTER_S} AND ${age} < ${DEAD_AFTER_S}`
      : status === 'dead' ? sql`WHERE ${age} >= ${DEAD_AFTER_S}`
      : sql``;

    const [countRows, rows] = await Promise.all([
      sql<Array<{total: string}>>`SELECT COUNT(*)::text AS total FROM workers ${statusFilter}`,
      sql<Array<{
        worker_id: string;
        role: string;
        started_at: Date;
        last_heartbeat_at: Date;
        seconds_since_heartbeat: number;
        loops: Record<LoopName, LoopStatus>;
      }>>`
        SELECT worker_id, role, started_at, last_heartbeat_at,
               EXTRACT(EPOCH FROM (NOW() - last_heartbeat_at))::float8 AS seconds_since_heartbeat,
               loops
          FROM workers ${statusFilter}
         ORDER BY last_heartbeat_at DESC, worker_id
         LIMIT ${limit} OFFSET ${offset}`,
    ]);

    return c.json({
      total: Number(countRows[0]?.total ?? 0),
      workers: rows.map((r) => ({
        workerId: r.worker_id,
        role: r.role,
        startedAt: r.started_at,
        lastHeartbeatAt: r.last_heartbeat_at,
        secondsSinceHeartbeat: r.seconds_since_heartbeat,
        loops: r.loops,
      })),
    });
  });

  app.delete('/api/workers/:id', async (c) => {
    const rows = await deps.sql`
      DELETE FROM workers WHERE worker_id = ${c.req.param('id')} RETURNING worker_id`;
    if (rows.length === 0) return c.json({error: 'not found'}, 404);
    return c.json({deleted: c.req.param('id')});
  });

  const ruleJson = (rule: {
    id: number; name: string; prompt: string; enabled: boolean; createdAt: Date; updatedAt: Date;
  }) => ({rule});

  app.get('/api/rules', async (c) => c.json({rules: await listRules(deps.sql)}));

  app.post('/api/rules', async (c) => {
    const body = await c.req.json().catch(() => null) as
      {name?: unknown; prompt?: unknown} | null;
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
    if (!name || !prompt) {
      return c.json({error: 'name and prompt must be non-empty strings'}, 400);
    }

    return c.json(ruleJson(await createRule(deps.sql, {name, prompt})), 201);
  });

  app.patch('/api/rules/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id)) return c.json({error: 'not found'}, 404);

    const body = await c.req.json().catch(() => null) as
      {name?: unknown; prompt?: unknown; enabled?: unknown} | null;
    if (!body) return c.json({error: 'body must be a JSON object'}, 400);

    const patch: {name?: string; prompt?: string; enabled?: boolean} = {};
    if (typeof body.name === 'string' && body.name.trim()) patch.name = body.name.trim();
    if (typeof body.prompt === 'string' && body.prompt.trim()) patch.prompt = body.prompt.trim();
    if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;
    if (Object.keys(patch).length === 0) return c.json({error: 'nothing to update'}, 400);

    const rule = await updateRule(deps.sql, id, patch);
    if (!rule) return c.json({error: 'not found'}, 404);
    return c.json(ruleJson(rule));
  });

  app.delete('/api/rules/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || !(await deleteRule(deps.sql, id))) {
      return c.json({error: 'not found'}, 404);
    }
    return c.json({deleted: id});
  });

  // A model whose provider has no key would park every post 'failed' once it
  // went live, so refuse it here rather than at evaluation time.
  async function missingKey(model: string): Promise<string | null> {
    const {provider} = parseModelRef(model);
    if ((await deps.keys.get())[provider]) return null;
    return `the tracker has no ${provider} API key for ${model}: paste one on `
      + `the ERP's Settings ▸ AI models first`;
  }

  app.get('/api/settings', async (c) => c.json({settings: await deps.settings.all()}));

  // One key, so a caller (the ERP proxy) can open a setting without the rest.
  app.get('/api/settings/:key', async (c) => {
    const key = c.req.param('key');
    if (!isSettingKey(key)) {
      return c.json({error: `unknown setting; expected one of ${SETTING_KEYS.join(', ')}`}, 400);
    }
    const value = (await deps.settings.all())[key];
    if (value === undefined) return c.json({error: `${key} is not set`}, 404);
    return c.json({key, value});
  });

  app.put('/api/settings/:key', async (c) => {
    const key = c.req.param('key');
    if (!isSettingKey(key)) {
      return c.json({error: `unknown setting; expected one of ${SETTING_KEYS.join(', ')}`}, 400);
    }

    const body = await c.req.json().catch(() => null) as {value?: unknown} | null;
    if (!body || !('value' in body)) {
      return c.json({error: 'body must be {"value": …}'}, 400);
    }

    const invalid = validateSetting(key, body.value);
    if (invalid) return c.json({error: invalid}, 400);
    if ((key === 'llm_model' || key === 'candidate_llm_model') && body.value !== '') {
      const noKey = await missingKey(body.value as string);
      if (noKey) return c.json({error: noKey}, 409);
    }

    await deps.settings.set(key, body.value);
    return c.json({key, value: body.value});
  });

  // Write-only from outside: no route returns a stored key, only its last 4.
  // The ERP pushes keys here; other processes see them within the cache TTL.
  app.get('/api/llm-keys', async (c) => c.json({keys: await deps.keys.summary()}));

  app.put('/api/llm-keys/:provider', async (c) => {
    const provider = c.req.param('provider');
    if (!isProvider(provider)) {
      return c.json({error: `unknown provider; expected one of ${PROVIDERS.join(', ')}`}, 400);
    }
    const body = await c.req.json().catch(() => null) as {key?: unknown} | null;
    const key = typeof body?.key === 'string' ? body.key.trim() : '';
    const invalid = invalidKeyReason(key);
    if (invalid) return c.json({error: invalid}, 400);
    await deps.keys.set(provider, key);
    return c.json({ok: true, last4: key.slice(-4)});
  });

  app.delete('/api/llm-keys/:provider', async (c) => {
    const provider = c.req.param('provider');
    if (!isProvider(provider)) {
      return c.json({error: `unknown provider; expected one of ${PROVIDERS.join(', ')}`}, 400);
    }
    // Straight from the database, as promote does: a cached read could miss
    // a model set a moment ago. Without its key the evaluate loop only waits.
    deps.settings.invalidate();
    const settings = await deps.settings.get();
    const models: Array<[string, string]> = [
      ['llm_model', settings.llmModel],
      ['candidate_llm_model', candidateConfig(settings)?.model ?? ''],
    ];
    const usedBy = models
      .filter(([, model]) => model !== '' && parseModelRef(model).provider === provider)
      .map(([key]) => key);
    if (usedBy.length > 0) {
      return c.json({
        error: `${usedBy.join(' and ')} still run${usedBy.length === 1 ? 's' : ''} on ${provider}: `
          + 'pick a model from another provider on the ERP\'s Reddit page before removing this key',
        usedBy,
      }, 409);
    }
    await deps.keys.remove(provider);
    return c.json({ok: true});
  });

  // The same rule as llm keys: written by the ERP, never read back out.
  app.get('/api/secrets', async (c) => c.json({secrets: await secretSummary(deps.sql)}));

  app.put('/api/secrets/:name', async (c) => {
    const name = c.req.param('name');
    if (!isSecretName(name)) {
      return c.json({error: `unknown secret; expected one of ${SECRET_NAMES.join(', ')}`}, 400);
    }
    const body = await c.req.json().catch(() => null) as {value?: unknown} | null;
    const value = typeof body?.value === 'string' ? body.value.trim() : '';
    // The same shape rule as a provider key: no spaces or control characters.
    const invalid = invalidKeyReason(value);
    if (invalid) return c.json({error: invalid.replace(/^key/, 'value')}, 400);
    await writeSecret(deps.sql, name, value);
    await requestVendorSync(deps.sql);
    return c.json({ok: true, last4: value.slice(-4)});
  });

  app.delete('/api/secrets/:name', async (c) => {
    const name = c.req.param('name');
    if (!isSecretName(name)) {
      return c.json({error: `unknown secret; expected one of ${SECRET_NAMES.join(', ')}`}, 400);
    }
    // In webhook mode the vendor sync needs this key: without it a subreddit
    // added or re-enabled never reaches the monitor and delivers nothing.
    // Read fresh, as the llm-keys route does.
    deps.settings.invalidate();
    if (name === 'redditapis_key' && (await deps.settings.get()).pollSource === 'webhook') {
      return c.json({
        error: 'poll_source is "webhook", and the vendor sync needs this key to keep the '
          + 'redditapis.com monitor in step: set poll_source to "reddit" on the tracker '
          + '(PUT /api/settings/poll_source) before removing it',
        usedBy: ['poll_source'],
      }, 409);
    }
    await removeSecret(deps.sql, name);
    return c.json({ok: true});
  });

  // `since` windows the status counts only. The oldest pending post and the
  // failed list stay current-state: they exist to show a stuck evaluator.
  app.get('/api/stats', async (c) => {
    const sinceDate = parseSince(c.req.query('since'));
    if (sinceDate === 'invalid') return c.json({error: SINCE_INVALID}, 400);

    const [byStatus, subreddits, oldest] = await Promise.all([
      deps.sql<Array<{status: string; count: string}>>`
        SELECT status, COUNT(*)::text AS count FROM posts
         ${sinceDate ? deps.sql`WHERE discovered_at >= ${sinceDate}` : deps.sql``}
         GROUP BY status`,
      deps.sql`
        SELECT name, enabled, last_status, consecutive_errors, last_polled_at, next_poll_at
          FROM subreddits ORDER BY name`,
      deps.sql<Array<{reddit_id: string; discovered_at: Date}>>`
        SELECT reddit_id, discovered_at FROM posts
         WHERE status = 'new' ORDER BY discovered_at LIMIT 1`,
    ]);

    // No column records when a post failed. releasePostFailure set
    // next_retry_at that moment plus the last backoff, so take the backoff off
    // again; the probe alerts only on fresh failures.
    const failed = await deps.sql<Array<{reddit_id: string; title: string; attempts: number; failed_at: Date | null}>>`
      SELECT reddit_id, title, attempts,
             next_retry_at - LEAST(make_interval(secs => 30 * POWER(2, GREATEST(attempts - 1, 0))),
                                   INTERVAL '15 minutes') AS failed_at
        FROM posts
       WHERE status = 'failed' ORDER BY discovered_at DESC LIMIT 50`;

    // For an outside health probe (scripts/health-probe.sh), which must not
    // read the database itself: the schema changes, and this answer does not.
    const [lastError] = await deps.sql<Array<{error: string | null; at: string | null}>>`
      SELECT loop_failures->'evaluate'->>'lastError' AS error,
             loop_failures->'evaluate'->>'lastErrorAt' AS at
        FROM workers
       WHERE (loop_failures->'evaluate'->>'lastErrorAt')::timestamptz > NOW() - INTERVAL '4 hours'
       ORDER BY (loop_failures->'evaluate'->>'lastErrorAt')::timestamptz DESC
       LIMIT 1`;

    return c.json({
      posts: Object.fromEntries(byStatus.map((r) => [r.status, Number(r.count)])),
      oldestPending: oldest[0] ?? null,
      subreddits,
      failed,
      lastEvaluateError: lastError ? {error: lastError.error, at: lastError.at} : null,
    });
  });

  app.post('/api/posts/:id/requeue', async (c) => {
    const ok = await requeuePost(deps.sql, c.req.param('id'));
    if (!ok) return c.json({error: 'not found'}, 404);
    return c.json({requeued: c.req.param('id')});
  });

  // How each prompt version has done: what it flagged, and how many of its
  // alerts drew a lead (any reaction but 👎) from buyers or the dev chat. A
  // candidate also gets its verdicts set against the live ones, post by post.
  app.get('/api/prompt-stats', async (c) => {
    const sinceDate = parseSince(c.req.query('since'));
    if (sinceDate === 'invalid') return c.json({error: SINCE_INVALID}, 400);

    const settings = await deps.settings.get();
    const enabledRules = (await listRules(deps.sql)).filter((r) => r.enabled);
    return c.json(await promptStats(deps.sql, {
      since: sinceDate,
      live: liveConfig(settings, enabledRules),
      candidate: candidateConfig(settings),
      enabledRules: enabledRules.length,
    }));
  });

  // The ERP's Analytics tab: volume, feedback and PM demand over one window.
  app.get('/api/analytics', async (c) => {
    const window = c.req.query('window') ?? '7d';
    if (!(ANALYTICS_WINDOWS as readonly string[]).includes(window)) {
      return c.json({error: `window must be one of ${ANALYTICS_WINDOWS.join(', ')}`}, 400);
    }
    const settings = await deps.settings.get();
    const enabledRules = (await listRules(deps.sql)).filter((r) => r.enabled);
    const candidate = candidateConfig(settings);
    return c.json(await analytics(deps.sql, {
      window: window as AnalyticsWindow,
      liveHash: promptHash(liveConfig(settings, enabledRules)),
      candidateHash: candidate ? promptHash(candidate) : null,
    }));
  });

  // The ERP's Seen tab: who read each buyer alert of the last day.
  app.get('/api/seen', async (c) =>
    c.json(await seen(deps.sql, (await deps.settings.get()).telegramChatIds)));

  // Starts or replaces the trial. Its own route rather than two settings PUTs
  // so the ERP can drive trials without being let at the rest of settings.
  app.put('/api/prompt-candidate', async (c) => {
    const body = await c.req.json().catch(() => null) as {prompt?: unknown; model?: unknown} | null;
    const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt) return c.json({error: 'prompt must be a non-empty string'}, 400);
    const model = body?.model === undefined ? '' : body.model;
    if (typeof model !== 'string' || (model !== '' && !isModelRef(model))) {
      return c.json({error: 'model must be "" (use llm_model) or a model ref like anthropic:claude-sonnet-5-5 or an OpenRouter id'}, 400);
    }
    if (model !== '') {
      const noKey = await missingKey(model);
      if (noKey) return c.json({error: noKey}, 409);
    }

    await deps.sql.begin(async (tx) => {
      const values: Array<[string, string]> =
        [['candidate_eval_prompt', prompt], ['candidate_llm_model', model]];
      for (const [key, value] of values) {
        await tx`
          INSERT INTO settings (key, value, updated_at)
          VALUES (${key}, ${tx.json(value)}, NOW())
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`;
      }
    });
    deps.settings.invalidate();

    const candidate = candidateConfig(await deps.settings.get())!;
    const [version] = await deps.sql<Array<{id: number}>>`
      SELECT id FROM prompt_versions WHERE hash = ${promptHash(candidate)}`;
    return c.json({candidate: {...candidate, promptVersionId: version?.id ?? null}});
  });

  // Ends the trial. Its verdicts stay, so its version keeps its numbers.
  app.delete('/api/prompt-candidate', async (c) => {
    await deps.sql`
      UPDATE settings SET value = '""'::jsonb, updated_at = NOW()
       WHERE key IN ('candidate_eval_prompt', 'candidate_llm_model')`;
    deps.settings.invalidate();
    return c.json({cleared: true});
  });

  // Makes the candidate the live prompt. Rules are disabled, not deleted: the
  // candidate was judged without them, and this keeps it judged the same way
  // — which also means it keeps its version id, so its numbers carry on.
  app.post('/api/prompt-candidate/promote', async (c) => {
    // Straight from the database: a cached read could promote a candidate
    // that was changed or cleared a moment ago.
    deps.settings.invalidate();
    const settings = await deps.settings.get();
    const candidate = candidateConfig(settings);
    if (!candidate) return c.json({error: 'no candidate_eval_prompt is set'}, 400);
    // The key may have been removed since the trial started.
    const noKey = await missingKey(candidate.model);
    if (noKey) return c.json({error: noKey}, 409);

    const disabled = await deps.sql.begin(async (tx) => {
      const put = (key: string, value: string) => tx`
        INSERT INTO settings (key, value, updated_at)
        VALUES (${key}, ${tx.json(value)}, NOW())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`;
      await put('eval_prompt', candidate.systemPrompt);
      await put('llm_model', candidate.model);
      await put('candidate_eval_prompt', '');
      await put('candidate_llm_model', '');
      return tx<Array<{id: number}>>`
        UPDATE rules SET enabled = FALSE, updated_at = NOW() WHERE enabled RETURNING id`;
    });
    deps.settings.invalidate();

    const [version] = await deps.sql<Array<{id: number}>>`
      SELECT id FROM prompt_versions WHERE hash = ${promptHash(candidate)}`;
    return c.json({
      evalPrompt: candidate.systemPrompt,
      llmModel: candidate.model,
      disabledRules: disabled.map((r) => r.id),
      promptVersionId: version?.id ?? null,
    });
  });

  app.post('/api/telegram/test', async (c) => {
    const body = await c.req.json().catch(() => ({})) as {message?: unknown};
    const message = typeof body.message === 'string' && body.message.trim() !== ''
      ? body.message
      : 'Test alert from the Recycle Servers Reddit tracker.';

    const {telegramChatIds} = await deps.settings.get();
    if (telegramChatIds.length === 0) {
      return c.json({error: 'no telegram_chat_ids configured'}, 400);
    }

    const report = await sendMessage(deps.botToken, telegramChatIds, message);
    return c.json(report, report.delivered.length > 0 ? 200 : 502);
  });

  return app;
}

function validateSetting(key: string, value: unknown): string | null {
  switch (key) {
    case 'eval_prompt':
      return typeof value === 'string' && value.trim().length > 0
        ? null
        : 'eval_prompt must be a non-empty string';
    case 'llm_model':
      return typeof value === 'string' && isModelRef(value)
        ? null
        : 'llm_model must be a model ref like anthropic:claude-sonnet-5-5 or an OpenRouter id, e.g. "openai/gpt-4o-mini"';
    case 'telegram_chat_ids':
    case 'telegram_dev_chat_ids':
      return Array.isArray(value)
        && value.every((v) => typeof v === 'string' || typeof v === 'number')
        ? null
        : `${key} must be an array of chat ids`;
    case 'candidate_eval_prompt':
      return typeof value === 'string'
        ? null
        : 'candidate_eval_prompt must be a string ("" ends the trial)';
    case 'candidate_llm_model':
      return typeof value === 'string' && (value === '' || isModelRef(value))
        ? null
        : 'candidate_llm_model must be "" (use llm_model) or a model ref like anthropic:claude-sonnet-5-5 or an OpenRouter id';
    case 'max_post_age_hours':
      return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 720
        ? null
        : 'max_post_age_hours must be a number between 1 and 720';
    case 'poll_source':
      return value === 'reddit' || value === 'webhook'
        ? null
        : 'poll_source must be "reddit" or "webhook"';
    case 'eval_stall_alert_min':
      return isEvalStallMin(value)
        ? null
        : `eval_stall_alert_min must be a whole number of minutes from 0 (off) to ${EVAL_STALL_MAX_MIN}`;
    case 'llm_max_tokens':
      return isLlmMaxTokens(value)
        ? null
        : `llm_max_tokens must be a whole number from ${LLM_MAX_TOKENS_MIN} to ${LLM_MAX_TOKENS_MAX}`;
    case 'llm_credit_alert_usd':
      return isLlmCreditAlertUsd(value)
        ? null
        : `llm_credit_alert_usd must be a number of dollars from 0 (off) to ${LLM_CREDIT_ALERT_MAX_USD}`;
    default:
      return 'unknown setting';
  }
}
