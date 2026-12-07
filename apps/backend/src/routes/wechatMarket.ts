import { Hono, type MiddlewareHandler } from 'hono';
import {
  WECHAT_ACTIVITY_DAYS_MAX,
  WECHAT_PROMPT_MAX,
  WECHAT_RERUN_STALE_MS,
  currentReportDate,
  shiftDate,
  isWechatRowKind,
  type WechatDay,
  type WechatDayPush,
  type WechatPoint,
  type WechatRerun,
  type WechatRerunClaim,
  type WechatSettings,
  type WechatSettingsPulled,
  type WechatWarningAck,
} from '@recycle-erp/shared';
import { authMiddleware } from '../auth';
import { getDb } from '../db';
import { log } from '../lib/log';
import { requireManager } from '../lib/role';
import { isReportDate, isUuid, parseDayPush, parsePointsPush, parseRerunFinish, PushError } from '../lib/wechatMarket';
import {
  EVIDENCE_LIMIT, HISTORY_DAYS_MAX, listDays, readActivity, readDay, readHistory, readPoints,
} from '../lib/wechatMarketRead';
import { bearerGuard } from '../oauth/guard';
import type { Env, OAuthCtx, User } from '../types';

// ─── WeChat market ────────────────────────────────────────────────────────────
// memtrade (an outside tool on the office Mac) reads the team's WeChat trading
// groups and builds a daily memory-module report. It pushes each day here with
// a wechat:write service token: the day first, which replaces whatever was
// stored for it, then the evidence points in batches. Managers read it on
// Monitors ▸ WeChat. Self-applies its auth (oauthAdmin pattern): Bearer on
// /push/*, the session cookie and a manager gate on everything else.

type Vars = { user: User; oauthCtx: OAuthCtx };

const PUSH_PREFIX = '/api/wechat-market/push/';
const isPush = (path: string) => path.startsWith(PUSH_PREFIX);

// The sub-app's context is a superset of each guard's; they only read and set
// their own variable.
const asVars = (mw: unknown) => mw as MiddlewareHandler<{ Bindings: Env; Variables: Vars }>;
const pushGuard = asVars(bearerGuard({ scopes: ['wechat:write'] }));

const wechat = new Hono<{ Bindings: Env; Variables: Vars }>()
  .use('*', (c, next) => (isPush(c.req.path) ? pushGuard(c, next) : asVars(authMiddleware)(c, next)))
  .use('*', (c, next) => (isPush(c.req.path) ? next() : asVars(requireManager)(c, next)));

function badDate(date: string) {
  return isReportDate(date) ? null : { error: 'invalid_date', detail: 'expected YYYY-MM-DD' };
}

// ── Push ──────────────────────────────────────────────────────────────────────

// memtrade names a day by the midnight ET its window ends; the ERP stores and
// shows it by the day the window starts. The push routes are the only place
// that speaks memtrade's date.
const dayOfPushDate = (pushed: string) => shiftDate(pushed, -1);
const pushDateOfDay = (day: string) => shiftDate(day, 1);

wechat.put('/push/days/:date', async (c) => {
  const pushed = c.req.param('date');
  const bad = badDate(pushed);
  if (bad) return c.json(bad, 400);
  const date = dayOfPushDate(pushed);
  let day: WechatDayPush;
  try {
    day = parseDayPush(await c.req.json().catch(() => null));
  } catch (err) {
    if (err instanceof PushError) return c.json({ error: 'invalid_request', detail: err.message }, 400);
    throw err;
  }
  const sql = getDb(c.env);
  const t = day.totals;
  // One that predates the flag sends the scheduled end, still to come.
  const incomingPartial = (day.partial ?? false) || Date.parse(day.windowEnd) > Date.now();
  const pushId = await sql.begin(async (tx): Promise<string | null> => {
    // FOR UPDATE alone doesn't serialize two pushes of one day: a full push
    // replaces the row by DELETE + INSERT, so a partial push waiting on the
    // old row reads no row once it commits and would replace the full day.
    // Pushes of the day take turns here instead.
    await tx`SELECT pg_advisory_xact_lock(hashtext(${'wechat-market-day:' + date}))`;
    const [stored] = await tx<{ complete: boolean }[]>`
      SELECT (NOT partial AND window_end <= pushed_at) AS complete
        FROM wechat_market_days WHERE report_date = ${date} FOR UPDATE
    `;
    // A Run now that lost the race with the scheduled run: the whole day is
    // already here, and a day cut short must not replace it. Its request is
    // closed here, since memtrade has nothing left to report on it.
    if (stored?.complete && incomingPartial) {
      await tx`
        UPDATE wechat_market_reruns
           SET status = 'done', finished_at = NOW(), error = NULL
         WHERE report_date = ${date} AND until_now AND status = 'running'
      `;
      return null;
    }
    // The cascade takes the old rows, groups and points with it: a redone day
    // can drop a line the first run had.
    await tx`DELETE FROM wechat_market_days WHERE report_date = ${date}`;
    const [{ push_id }] = await tx<{ push_id: string }[]>`
      INSERT INTO wechat_market_days (
        report_date, window_start, window_end, degraded, summary, warnings,
        messages, groups_total, groups_active, candidates, posts,
        buy_posts, sell_posts, buyers, sellers, point_count,
        buy_qty, sell_qty, buy_qty_posts, sell_qty_posts, buy_only, sell_only, both_sides,
        new_buyers, new_sellers, traders, sentiment, partial
      ) VALUES (
        ${date}, ${day.windowStart}, ${day.windowEnd}, ${day.degraded}, ${day.summary}, ${day.warnings},
        ${t.messages}, ${t.groupsTotal}, ${t.groupsActive}, ${t.candidates}, ${t.posts},
        ${t.buyPosts}, ${t.sellPosts}, ${t.buyers}, ${t.sellers}, ${day.pointCount},
        ${t.buyQty}, ${t.sellQty}, ${t.buyQtyPosts}, ${t.sellQtyPosts}, ${t.buyOnly}, ${t.sellOnly}, ${t.both},
        ${t.newBuyers}, ${t.newSellers},
        ${day.traders === null ? null : tx.json(day.traders as never)},
        ${day.sentiment === null ? null : tx.json(day.sentiment as never)},
        ${day.partial ?? false}
      )
      RETURNING push_id
    `;
    if (day.rows.length) {
      // One JSON parameter, not one per value: a day runs to a thousand rows
      // of 25 columns, past Postgres's 65535 bind parameters.
      await tx`
        INSERT INTO wechat_market_rows (
          report_date, kind, row_key, brand, capacity_gb, speed, code, ddr, form_factor,
          ranks, part_numbers, signal,
          buy_posts, buy_senders, buy_groups, buy_exposures, buy_qty, buy_prices,
          sell_posts, sell_senders, sell_groups, sell_exposures, sell_qty, sell_prices, sentiment
        )
        SELECT ${date}, r.kind, r.row_key, r.brand, r.capacity_gb, r.speed, r.code, r.ddr, r.form_factor,
               r.ranks, r.part_numbers, r.signal,
               (r.buy->>'posts')::int, (r.buy->>'senders')::int, (r.buy->>'groups')::int,
               (r.buy->>'exposures')::int, (r.buy->>'qty')::int, r.buy->'prices',
               (r.sell->>'posts')::int, (r.sell->>'senders')::int, (r.sell->>'groups')::int,
               (r.sell->>'exposures')::int, (r.sell->>'qty')::int, r.sell->'prices',
               NULLIF(r.sentiment, 'null'::jsonb)
          FROM jsonb_to_recordset(${tx.json(day.rows.map((r) => ({
            kind: r.kind, row_key: r.key, brand: r.brand, capacity_gb: r.capacityGb, speed: r.speed,
            code: r.code, ddr: r.ddr, form_factor: r.formFactor, ranks: r.ranks,
            part_numbers: r.partNumbers, signal: r.signal, buy: r.buy, sell: r.sell, sentiment: r.sentiment,
          })) as never)}::jsonb)
            AS r(kind text, row_key text, brand text, capacity_gb int, speed int, code text, ddr text,
                 form_factor text, ranks text[], part_numbers text[], signal text, buy jsonb, sell jsonb,
                 sentiment jsonb)
      `;
    }
    if (day.groups.length) {
      await tx`
        INSERT INTO wechat_market_groups (report_date, group_id, name, messages, candidates, first_seen)
        SELECT ${date}, g.id, g.name, g.messages, g.candidates, g.first_seen
          FROM jsonb_to_recordset(${tx.json(day.groups.map((g) => ({
            id: g.id, name: g.name, messages: g.messages, candidates: g.candidates, first_seen: g.firstSeen,
          })) as never)}::jsonb)
            AS g(id text, name text, messages int, candidates int, first_seen timestamptz)
      `;
    }
    return push_id;
  });
  if (pushId === null) {
    log.info('wechat market partial push refused over a complete day', {
      module: 'wechatMarket', date, clientId: c.var.oauthCtx.clientId,
    });
    return c.json({ error: 'day_complete', detail: 'the full day is already stored; nothing was replaced' }, 409);
  }
  log.info('wechat market day pushed', {
    module: 'wechatMarket', date, rows: day.rows.length, groups: day.groups.length,
    pointCount: day.pointCount, degraded: day.degraded, partial: day.partial ?? false, clientId: c.var.oauthCtx.clientId,
  });
  return c.json({ date: pushed, rows: day.rows.length, groups: day.groups.length, pushId });
});

wechat.post('/push/days/:date/points', async (c) => {
  const pushed = c.req.param('date');
  const bad = badDate(pushed);
  if (bad) return c.json(bad, 400);
  const date = dayOfPushDate(pushed);
  let points: WechatPoint[];
  let pushId: string | null;
  try {
    ({ points, pushId } = parsePointsPush(await c.req.json().catch(() => null)));
  } catch (err) {
    if (err instanceof PushError) return c.json({ error: 'invalid_request', detail: err.message }, 400);
    throw err;
  }
  const sql = getDb(c.env);
  const stored = await sql.begin(async (tx): Promise<number | 'missing' | 'replaced'> => {
    // Locked so a re-push of the day can't delete it under this batch (an FK
    // violation instead of the 404 below), and so batches of one day keep its
    // stored count one at a time.
    const [day] = await tx<{ push_id: string }[]>`
      SELECT push_id FROM wechat_market_days WHERE report_date = ${date} FOR NO KEY UPDATE
    `;
    if (!day) return 'missing';
    // A batch naming an earlier push of the day belongs to a run the day has
    // since replaced. Without a pushId it is taken as the current run's.
    if (pushId !== null && pushId !== day.push_id) return 'replaced';
    if (points.length) {
      // A retried batch carries the same points; the first copy stands.
      await tx`
        INSERT INTO wechat_market_points (
          report_date, post_key, item_index, sender_id, sender_name, group_ids, first_at, last_at,
          messages, source, direction, brands, capacity_gb, speed, ddr, rank, form_factor,
          part_codes, date_code, condition, price, price_approx, currency, tax, qty, location,
          raw_line, row_keys, mood, urgent
        )
        SELECT ${date}, p.post_key, p.item_index, p.sender_id, p.sender_name, p.group_ids, p.first_at, p.last_at,
               p.messages, p.source, p.direction, p.brands, p.capacity_gb, p.speed, p.ddr, p.rank, p.form_factor,
               p.part_codes, p.date_code, p.condition, p.price, p.price_approx, p.currency, p.tax, p.qty, p.location,
               p.raw_line, p.row_keys, p.mood, p.urgent
          FROM jsonb_to_recordset(${tx.json(points.map((p) => ({
            post_key: p.postKey, item_index: p.itemIndex, sender_id: p.senderId, sender_name: p.senderName,
            group_ids: p.groupIds, first_at: p.firstAt, last_at: p.lastAt, messages: p.messages,
            source: p.source, direction: p.direction, brands: p.brands, capacity_gb: p.capacityGb,
            speed: p.speed, ddr: p.ddr, rank: p.rank, form_factor: p.formFactor, part_codes: p.partCodes,
            date_code: p.dateCode, condition: p.condition, price: p.price, price_approx: p.priceApprox,
            currency: p.currency, tax: p.tax, qty: p.qty, location: p.location, raw_line: p.rawLine,
            row_keys: p.rowKeys, mood: p.mood, urgent: p.urgent,
          })) as never)}::jsonb)
            AS p(post_key text, item_index int, sender_id text, sender_name text, group_ids text[],
                 first_at timestamptz, last_at timestamptz, messages int, source text, direction text,
                 brands text[], capacity_gb int, speed int, ddr text, rank text, form_factor text,
                 part_codes text[], date_code text, condition text, price numeric, price_approx boolean,
                 currency text, tax text, qty int, location text, raw_line text, row_keys text[],
                 mood text, urgent boolean)
        ON CONFLICT (report_date, post_key, item_index) DO NOTHING
      `;
    }
    const [{ n }] = await tx<{ n: number }[]>`
      UPDATE wechat_market_days
         SET stored_points = (SELECT COUNT(*) FROM wechat_market_points WHERE report_date = ${date})
       WHERE report_date = ${date}
      RETURNING stored_points AS n
    `;
    return n;
  });
  if (stored === 'missing') return c.json({ error: 'day_not_found', detail: 'push the day before its points' }, 404);
  if (stored === 'replaced') {
    return c.json({ error: 'day_replaced', detail: 'the day was pushed again since; push it again from the start' }, 409);
  }
  return c.json({ date: pushed, stored });
});

// ── Re-run ────────────────────────────────────────────────────────────────────
// The ERP can't reach the Mac, so a manager's Re-run waits in
// wechat_market_reruns until memtrade's poller claims it. The day itself comes
// back through the ordinary push above.

const STALE_ERROR = 'memtrade did not report back within 2 hours';
const staleCutoff = () => new Date(Date.now() - WECHAT_RERUN_STALE_MS);

type RerunRow = {
  id: string;
  date: string;
  status: WechatRerun['status'];
  until_now: boolean;
  requested_by: string | null;
  requested_at: Date;
  claimed_at: Date | null;
  finished_at: Date | null;
  degraded: boolean;
  error: string | null;
  poll_seen_at: Date | null;
};

const RERUN_COLUMNS = (sql: ReturnType<typeof getDb>) => sql`
  r.id, to_char(r.report_date, 'YYYY-MM-DD') AS date, r.status, r.until_now, u.name AS requested_by,
  r.requested_at, r.claimed_at, r.finished_at, r.degraded, r.error,
  (SELECT seen_at FROM wechat_market_heartbeats WHERE kind = 'rerun_poll') AS poll_seen_at
`;

const rerunOut = (r: RerunRow): WechatRerun => ({
  id: r.id,
  date: r.date,
  status: r.status,
  untilNow: r.until_now,
  requestedBy: r.requested_by,
  requestedAt: r.requested_at.toISOString(),
  claimedAt: r.claimed_at?.toISOString() ?? null,
  finishedAt: r.finished_at?.toISOString() ?? null,
  degraded: r.degraded,
  error: r.error,
  pollSeenAt: r.poll_seen_at?.toISOString() ?? null,
});

// A claim memtrade never finished (the Mac slept, the process was killed)
// would hold the day's one open slot for good; past the cutoff it has failed.
async function expireStale(sql: ReturnType<typeof getDb>) {
  await sql`
    UPDATE wechat_market_reruns
       SET status = 'failed', finished_at = NOW(), error = ${STALE_ERROR}
     WHERE status = 'running' AND claimed_at < ${staleCutoff()}
  `;
}

async function latestRerun(sql: ReturnType<typeof getDb>, date: string): Promise<WechatRerun | null> {
  const [r] = await sql<RerunRow[]>`
    SELECT ${RERUN_COLUMNS(sql)}
      FROM wechat_market_reruns r LEFT JOIN users u ON u.id = r.requested_by
     WHERE r.report_date = ${date}
     ORDER BY r.requested_at DESC LIMIT 1
  `;
  if (!r) return null;
  // Read-only here: the next request or claim writes the expiry down.
  if (r.status === 'running' && r.claimed_at && r.claimed_at < staleCutoff()) {
    return rerunOut({ ...r, status: 'failed', error: STALE_ERROR });
  }
  return rerunOut(r);
}

wechat.post('/push/reruns/claim', async (c) => {
  const sql = getDb(c.env);
  // Every ask counts, so the page can tell a queue nobody is reading from
  // one memtrade is about to take.
  await sql`
    INSERT INTO wechat_market_heartbeats (kind) VALUES ('rerun_poll')
    ON CONFLICT (kind) DO UPDATE SET seen_at = NOW()
  `;
  await expireStale(sql);
  const [row] = await sql<{ id: string; date: string; until_now: boolean; claimed_at: Date }[]>`
    UPDATE wechat_market_reruns
       SET status = 'running', claimed_at = NOW()
     WHERE id = (
       SELECT id FROM wechat_market_reruns WHERE status = 'queued'
        ORDER BY requested_at LIMIT 1 FOR UPDATE SKIP LOCKED
     )
    RETURNING id, to_char(report_date, 'YYYY-MM-DD') AS date, until_now, claimed_at
  `;
  if (!row) return c.body(null, 204);
  // A Run now nobody took before its day ended is that whole day now.
  const stillOpen = row.until_now && row.date === currentReportDate();
  if (row.until_now && !stillOpen) {
    await sql`UPDATE wechat_market_reruns SET until_now = FALSE WHERE id = ${row.id}`;
  }
  // A plain rerun answers as it always has; only a Run now adds its cut-off.
  const claimed: WechatRerunClaim = stillOpen
    ? { id: row.id, date: pushDateOfDay(row.date), untilNow: true, until: row.claimed_at.toISOString() }
    : { id: row.id, date: pushDateOfDay(row.date) };
  log.info('wechat market rerun claimed', { module: 'wechatMarket', ...claimed, clientId: c.var.oauthCtx.clientId });
  return c.json(claimed);
});

wechat.post('/push/reruns/:id/finish', async (c) => {
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'not_found' }, 404);
  let result: ReturnType<typeof parseRerunFinish>;
  try {
    result = parseRerunFinish(await c.req.json().catch(() => null));
  } catch (err) {
    if (err instanceof PushError) return c.json({ error: 'invalid_request', detail: err.message }, 400);
    throw err;
  }
  const sql = getDb(c.env);
  // Only the running claim can finish: one expired as stale has already been
  // told to the page as failed, and may have been asked for again since.
  const [row] = await sql<{ id: string }[]>`
    UPDATE wechat_market_reruns
       SET status = ${result.ok ? 'done' : 'failed'}, finished_at = NOW(),
           degraded = ${result.degraded}, error = ${result.error || null}
     WHERE id = ${id} AND status = 'running'
    RETURNING id
  `;
  if (!row) {
    const [known] = await sql`SELECT 1 FROM wechat_market_reruns WHERE id = ${id}`;
    return known ? c.json({ error: 'not_running' }, 409) : c.json({ error: 'not_found' }, 404);
  }
  log.info('wechat market rerun finished', { module: 'wechatMarket', id, ...result });
  return c.json({ id, status: result.ok ? 'done' : 'failed' });
});

/** Queues a re-run of `date`, or joins the one already open, and answers the day's latest. */
async function queueRerun(
  sql: ReturnType<typeof getDb>, date: string, userId: string, untilNow: boolean,
): Promise<WechatRerun | null> {
  await expireStale(sql);
  // A second click while one is open joins it.
  await sql`
    INSERT INTO wechat_market_reruns (report_date, requested_by, until_now)
    VALUES (${date}, ${userId}, ${untilNow})
    ON CONFLICT (report_date) WHERE status IN ('queued', 'running') DO NOTHING
  `;
  return latestRerun(sql, date);
}

// Run now: the day in progress, read up to the minute memtrade takes the
// request. The server names the day; a page open across midnight ET, or a
// browser with a wrong clock, would name another.
wechat.post('/run-now', async (c) => {
  const today = currentReportDate();
  return c.json({ today, rerun: await queueRerun(getDb(c.env), today, c.var.user.id, true) });
});

wechat.post('/days/:date/rerun', async (c) => {
  const date = c.req.param('date');
  const bad = badDate(date);
  if (bad) return c.json(bad, 400);
  const sql = getDb(c.env);
  // Pages loaded before /run-now existed ask for the day in progress here.
  const untilNow = date === currentReportDate();
  const [day] = await sql`SELECT 1 FROM wechat_market_days WHERE report_date = ${date}`;
  if (!day && !untilNow) return c.json({ error: 'not_found' }, 404);
  return c.json({ rerun: await queueRerun(sql, date, c.var.user.id, untilNow) });
});

wechat.get('/days/:date/rerun', async (c) => {
  const date = c.req.param('date');
  const bad = badDate(date);
  if (bad) return c.json(bad, 400);
  return c.json({ rerun: await latestRerun(getDb(c.env), date) });
});

// ── Settings ──────────────────────────────────────────────────────────────────

const SUMMARY_PROMPT = 'summary_prompt';
const SUMMARY_PROMPT_DEFAULT = 'summary_prompt_default';

async function readSettings(sql: ReturnType<typeof getDb>): Promise<WechatSettings> {
  const rows = await sql<{ key: string; value: string; by: string | null; at: Date }[]>`
    SELECT s.key, s.value, u.name AS by, s.updated_at AS at
      FROM wechat_market_settings s LEFT JOIN users u ON u.id = s.updated_by
  `;
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const set = byKey.get(SUMMARY_PROMPT);
  return {
    summaryPrompt: {
      value: set?.value ?? null,
      default: byKey.get(SUMMARY_PROMPT_DEFAULT)?.value ?? null,
      updatedBy: set?.by ?? null,
      updatedAt: set?.at.toISOString() ?? null,
    },
  };
}

// memtrade asks before it writes a day, sending its built-in prompts so the
// page can show what an empty setting falls back to.
wechat.post('/push/settings', async (c) => {
  const body = await c.req.json().catch(() => null) as { defaults?: { summaryPrompt?: unknown } } | null;
  const dflt = body?.defaults?.summaryPrompt;
  if (dflt !== undefined && (typeof dflt !== 'string' || dflt.length > WECHAT_PROMPT_MAX)) {
    return c.json({ error: 'invalid_request', detail: 'defaults.summaryPrompt' }, 400);
  }
  const sql = getDb(c.env);
  if (typeof dflt === 'string' && dflt.trim()) {
    await sql`
      INSERT INTO wechat_market_settings (key, value) VALUES (${SUMMARY_PROMPT_DEFAULT}, ${dflt})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
        WHERE wechat_market_settings.value IS DISTINCT FROM EXCLUDED.value
    `;
  }
  const out: WechatSettingsPulled = { summaryPrompt: (await readSettings(sql)).summaryPrompt.value };
  return c.json(out);
});

wechat.get('/settings', async (c) => c.json(await readSettings(getDb(c.env))));

// `{ summaryPrompt }`: the text to use, or null (or blank) for memtrade's own.
wechat.put('/settings', async (c) => {
  const body = await c.req.json().catch(() => null) as { summaryPrompt?: unknown } | null;
  const v = body?.summaryPrompt;
  if (v !== null && typeof v !== 'string') {
    return c.json({ error: 'invalid_request', detail: 'expected { summaryPrompt: string | null }' }, 400);
  }
  if (typeof v === 'string' && v.length > WECHAT_PROMPT_MAX) {
    return c.json({ error: 'invalid_request', detail: `summaryPrompt is over ${WECHAT_PROMPT_MAX} characters` }, 400);
  }
  const sql = getDb(c.env);
  if (v === null || !v.trim()) {
    await sql`DELETE FROM wechat_market_settings WHERE key = ${SUMMARY_PROMPT}`;
  } else {
    await sql`
      INSERT INTO wechat_market_settings (key, value, updated_by) VALUES (${SUMMARY_PROMPT}, ${v}, ${c.var.user.id})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
    `;
  }
  log.info('wechat market settings updated', { module: 'wechatMarket', summaryPrompt: v?.trim() ? 'custom' : 'default' });
  return c.json(await readSettings(sql));
});

// ── Warning acknowledgements ──────────────────────────────────────────────────

async function warningAcks(sql: ReturnType<typeof getDb>, date: string): Promise<WechatWarningAck[]> {
  const rows = await sql<{ warning: string; by: string | null; at: Date }[]>`
    SELECT a.warning, u.name AS by, a.acked_at AS at
      FROM wechat_market_warning_acks a LEFT JOIN users u ON u.id = a.acked_by
     WHERE a.report_date = ${date}
     ORDER BY a.acked_at
  `;
  return rows.map((r) => ({ warning: r.warning, by: r.by, at: r.at.toISOString() }));
}

// `{ warning, acked }`: only a warning the day carries now can be acknowledged.
wechat.put('/days/:date/warning-acks', async (c) => {
  const date = c.req.param('date');
  const bad = badDate(date);
  if (bad) return c.json(bad, 400);
  const body = await c.req.json().catch(() => null) as { warning?: unknown; acked?: unknown } | null;
  if (typeof body?.warning !== 'string' || typeof body.acked !== 'boolean') {
    return c.json({ error: 'invalid_request', detail: 'expected { warning: string, acked: boolean }' }, 400);
  }
  const sql = getDb(c.env);
  const [day] = await sql<{ warnings: string[] }[]>`
    SELECT warnings FROM wechat_market_days WHERE report_date = ${date}
  `;
  if (!day) return c.json({ error: 'not_found' }, 404);
  if (body.acked) {
    if (!day.warnings.includes(body.warning)) return c.json({ error: 'unknown_warning' }, 404);
    await sql`
      INSERT INTO wechat_market_warning_acks (report_date, warning, acked_by)
      VALUES (${date}, ${body.warning}, ${c.var.user.id})
      ON CONFLICT (report_date, md5(warning)) DO NOTHING
    `;
  } else {
    await sql`
      DELETE FROM wechat_market_warning_acks
       WHERE report_date = ${date} AND md5(warning) = md5(${body.warning}) AND warning = ${body.warning}
    `;
  }
  return c.json({ warningAcks: await warningAcks(sql, date) });
});

// ── Read ──────────────────────────────────────────────────────────────────────

wechat.get('/days', async (c) => c.json({ days: await listDays(getDb(c.env)), today: currentReportDate() }));

wechat.get('/days/:date', async (c) => {
  const date = c.req.param('date');
  const bad = badDate(date);
  if (bad) return c.json(bad, 400);
  const kind = c.req.query('kind') ?? 'quote';
  if (!isWechatRowKind(kind)) return c.json({ error: 'invalid_kind' }, 400);
  const sql = getDb(c.env);
  const [read, rerun, acks] = await Promise.all([readDay(sql, date, kind), latestRerun(sql, date), warningAcks(sql, date)]);
  if (!read) return c.json({ error: 'not_found' }, 404);
  const out: WechatDay = {
    ...read.day,
    rerun,
    // A re-run may have dropped or reworded a warning; its old ack stays out.
    warningAcks: acks.filter((a) => read.day.warnings.includes(a.warning)),
  };
  return c.json({ day: out, rows: read.rows });
});

wechat.get('/days/:date/points', async (c) => {
  const date = c.req.param('date');
  const bad = badDate(date);
  if (bad) return c.json(bad, 400);
  const kind = c.req.query('kind');
  const key = c.req.query('key');
  const side = c.req.query('side');
  if (!isWechatRowKind(kind) || !key) return c.json({ error: 'kind and key are required' }, 400);
  if (side !== undefined && side !== 'buy' && side !== 'sell') return c.json({ error: 'invalid_side' }, 400);
  const points = await readPoints(getDb(c.env), date, kind, key, side ?? null);
  return c.json({ points, limit: EVIDENCE_LIMIT });
});

wechat.get('/history', async (c) => {
  const kind = c.req.query('kind');
  const key = c.req.query('key');
  const until = c.req.query('until');
  if (!isWechatRowKind(kind) || !key) return c.json({ error: 'kind and key are required' }, 400);
  if (until !== undefined && !isReportDate(until)) return c.json({ error: 'invalid_date' }, 400);
  const days = Math.min(HISTORY_DAYS_MAX, Math.max(2, Number.parseInt(c.req.query('days') ?? '30', 10) || 30));
  return c.json({ history: await readHistory(getDb(c.env), kind, key, days, until ?? null) });
});

wechat.get('/activity', async (c) => {
  const until = c.req.query('until');
  if (until !== undefined && !isReportDate(until)) return c.json({ error: 'invalid_date' }, 400);
  const days = Math.min(WECHAT_ACTIVITY_DAYS_MAX,
    Math.max(2, Number.parseInt(c.req.query('days') ?? '30', 10) || 30));
  return c.json(await readActivity(getDb(c.env), days, until ?? null));
});

export default wechat;
