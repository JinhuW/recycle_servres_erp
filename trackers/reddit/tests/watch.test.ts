import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {createLogger} from '../src/logger.ts';
import {
  FAILING_AFTER,
  resetLlmHealth,
  STANDING_GAP_MIN,
  WEBHOOK_QUIET_AFTER_MIN,
  watchOnce,
  type RelayAlert,
} from '../src/loops/watch.ts';
import {createTestDb, type TestDb} from './helpers/db.ts';

// The api's watch turns the fleet's heartbeats into ops alerts.

let db: TestDb;
let posted: RelayAlert[];
let relayStatus: number;

beforeAll(async () => {
  db = await createTestDb('watch');
}, 60_000);

afterAll(async () => {
  await db.drop();
});

beforeEach(async () => {
  await db.sql`DELETE FROM workers`;
  await db.sql`DELETE FROM worker_errors`;
  await db.sql`DELETE FROM watch_alerts`;
  await db.sql`DELETE FROM webhook_deliveries`;
  await db.sql`DELETE FROM posts`;
  await db.sql`DELETE FROM llm_keys`;
  await db.sql`DELETE FROM service_secrets`;
  await db.sql`DELETE FROM subreddits`;
  await db.sql`UPDATE vendor_sync_state
                  SET monitor_id = NULL, requested_at = NULL, last_run_at = NULL,
                      last_ok_at = NULL, last_error = NULL, failing_since = NULL,
                      health = NULL, health_at = NULL, health_tried_at = NULL, health_error = NULL,
                      health_failing_since = NULL, feeds_behind_since = NULL`;
  resetLlmHealth();
  await db.sql`UPDATE settings SET value = to_jsonb(60) WHERE key = 'eval_stall_alert_min'`;
  await db.sql`UPDATE settings SET value = to_jsonb('reddit'::text) WHERE key = 'poll_source'`;
  posted = [];
  relayStatus = 204;
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer relay-token');
    posted.push(JSON.parse(String(init.body)));
    return new Response(null, {status: relayStatus});
  }));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const watch = () => watchOnce({
  sql: db.sql,
  logger: createLogger('api-1', 'error'),
  selfId: 'api-1',
  relayUrl: 'https://relay.example/alert',
  relayToken: 'relay-token',
});

async function worker(id: string, opts: {silentS?: number; role?: string; failures?: Record<string, unknown>} = {}) {
  await db.sql`
    INSERT INTO workers (worker_id, role, started_at, last_heartbeat_at, loops, loop_failures)
    VALUES (${id}, ${opts.role ?? 'worker'}, NOW(), NOW() - make_interval(secs => ${opts.silentS ?? 0}),
            '{}'::jsonb, ${db.sql.json((opts.failures ?? {}) as never)})
    ON CONFLICT (worker_id) DO UPDATE
      SET last_heartbeat_at = EXCLUDED.last_heartbeat_at, loop_failures = EXCLUDED.loop_failures`;
}

const failing = (n: number, lastError = 'evaluation failed: 401 Unauthorized') => ({
  evaluate: {consecutiveFailures: n, lastError, lastErrorAt: '2026-10-23T19:00:00.000Z'},
});

describe('worker down', () => {
  it('raises once for a worker silent for ten minutes, then says it is back', async () => {
    await worker('w-1', {silentS: 11 * 60});

    await watch();
    await watch();

    expect(posted).toEqual([{
      topic: 'reddit_workers',
      status: 'firing',
      title: 'Reddit worker down: w-1',
      lines: ['No heartbeat for 11 min.'],
    }]);

    await worker('w-1', {silentS: 0});
    await watch();

    expect(posted[1]).toMatchObject({status: 'resolved', title: 'Reddit worker back: w-1'});
    expect(await db.sql`SELECT 1 FROM watch_alerts`).toHaveLength(0);
  });

  it('says a down worker is gone when its row is removed', async () => {
    await worker('w-1', {silentS: 11 * 60});
    await watch();
    await db.sql`DELETE FROM workers`;

    await watch();

    expect(posted[1]).toMatchObject({status: 'resolved', title: 'Reddit worker gone: w-1'});
  });

  it('leaves a merely stale worker and its own api row alone', async () => {
    await worker('w-1', {silentS: 5 * 60});
    await worker('api-1', {silentS: 60 * 60, role: 'api'});

    await watch();

    expect(posted).toEqual([]);
  });
});

describe('failing loop', () => {
  it(`raises at ${FAILING_AFTER} failed iterations in a row with the last error, and resolves on a clean one`, async () => {
    await worker('w-1', {failures: failing(FAILING_AFTER - 1)});
    await watch();
    expect(posted).toEqual([]);

    await worker('w-1', {failures: failing(FAILING_AFTER)});
    await watch();
    expect(posted[0]).toEqual({
      topic: 'reddit_workers',
      status: 'firing',
      title: 'Reddit evaluate failing on w-1',
      lines: ['3 iterations in a row.', 'Last error: evaluation failed: 401 Unauthorized', 'At 2026-10-23T19:00:00.000Z'],
    });

    await worker('w-1', {failures: failing(0)});
    await watch();
    expect(posted[1]).toMatchObject({status: 'resolved', title: 'Reddit evaluate recovered on w-1'});
  });

  it('does not call a failing loop recovered when its worker has died', async () => {
    await worker('w-1', {failures: failing(5)});
    await watch();
    await worker('w-1', {silentS: 11 * 60, failures: failing(5)});

    await watch();

    expect(posted.map((p) => p.title)).toEqual([
      'Reddit evaluate failing on w-1',
      'Reddit worker down: w-1',
    ]);
  });
});

describe('delivery', () => {
  it('retries an alert the relay refused, and does not page again after a restart', async () => {
    await worker('w-1', {silentS: 11 * 60});
    relayStatus = 502;
    await watch();
    expect(await db.sql`SELECT 1 FROM watch_alerts`).toHaveLength(0);

    relayStatus = 204;
    await watch();
    await watch();

    expect(posted.map((p) => p.title)).toEqual([
      'Reddit worker down: w-1',
      'Reddit worker down: w-1',
    ]);
  });
});

describe('error digest', () => {
  async function line(workerId: string, scope: string, message: string, fields: object = {}, daysAgo = 0) {
    await db.sql`
      INSERT INTO worker_errors (worker_id, scope, level, message, fields, at)
      VALUES (${workerId}, ${scope}, 'warn', ${message}, ${db.sql.json(fields as never)},
              NOW() - make_interval(days => ${daysAgo}))`;
  }

  it('sends every new line once, grouped by what it says', async () => {
    await line('w-2', 'evaluate', 'evaluation failed', {redditId: 't3_a', error: '401'});
    await line('w-1', 'evaluate', 'evaluation failed', {redditId: 't3_b', error: '401'});
    await line('w-1', 'reactions', 'getUpdates failed', {error: 'fetch failed'});

    await watch();
    await watch();

    expect(posted).toEqual([{
      topic: 'reddit_errors',
      status: 'info',
      title: 'Reddit: 3 warn/error lines',
      lines: [
        '2× evaluate · evaluation failed: 401 — w-1, w-2',
        '1× reactions · getUpdates failed: fetch failed — w-1',
      ],
    }]);
    expect(await db.sql`SELECT 1 FROM worker_errors WHERE sent_at IS NULL`).toHaveLength(0);
  });

  it('keeps lines unsent while the relay refuses them', async () => {
    await line('w-1', 'poll', 'blocked by reddit');
    relayStatus = 502;

    await watch();

    expect(await db.sql`SELECT 1 FROM worker_errors WHERE sent_at IS NULL`).toHaveLength(1);
  });

  it('deletes lines older than a week', async () => {
    await line('w-1', 'poll', 'old', {}, 8);
    await db.sql`UPDATE worker_errors SET sent_at = NOW()`;

    await watch();

    expect(await db.sql`SELECT 1 FROM worker_errors`).toHaveLength(0);
  });
});

describe('webhook quiet', () => {
  const pollSource = (value: string) => db.sql`
    UPDATE settings SET value = to_jsonb(${value}::text) WHERE key = 'poll_source'`;
  const delivery = (id: string, minutesAgo: number) => db.sql`
    INSERT INTO webhook_deliveries (delivery_id, monitor_id, items, inserted, received_at)
    VALUES (${id}, 'mon-1', 1, 1, NOW() - make_interval(mins => ${minutesAgo}))`;

  it('never fires while poll_source is reddit', async () => {
    await delivery('d-1', 10 * 60);

    await watch();

    expect(posted).toEqual([]);
  });

  it(`stays quiet while a delivery is newer than ${WEBHOOK_QUIET_AFTER_MIN} min`, async () => {
    await pollSource('webhook');
    await delivery('d-1', WEBHOOK_QUIET_AFTER_MIN - 5);

    await watch();

    expect(posted).toEqual([]);
  });

  it(`raises once after ${WEBHOOK_QUIET_AFTER_MIN} quiet min, and resolves when deliveries resume`, async () => {
    await pollSource('webhook');
    await delivery('d-1', 100);

    await watch();
    await watch();

    expect(posted).toEqual([{
      topic: 'reddit_workers',
      status: 'firing',
      title: 'Reddit webhook quiet',
      lines: [
        'No new post has arrived through the redditapis webhook for 100 min.',
        'The poll loop is idle, so no new posts are coming in.',
        'Check the subscription status on the ERP\'s Reddit page, then `pnpm redditapis status` for the vendor monitor\'s health and the api log for "webhook" lines.',
        'Setting poll_source back to reddit helps only with REDDIT_CLIENT_ID set: anonymous Reddit feeds are gone.',
      ],
    }]);

    await delivery('d-2', 0);
    await watch();

    expect(posted[1]).toMatchObject({status: 'resolved', title: 'Reddit webhook back'});
    expect(await db.sql`SELECT 1 FROM watch_alerts`).toHaveLength(0);
  });

  it('deletes deliveries older than a month', async () => {
    await delivery('d-old', 31 * 24 * 60);
    await delivery('d-recent', 29 * 24 * 60);

    await watch();

    expect((await db.sql`SELECT delivery_id FROM webhook_deliveries`).map((r) => r['delivery_id']))
      .toEqual(['d-recent']);
  });

  it('ignores deliveries that inserted no post', async () => {
    await pollSource('webhook');
    await db.sql`
      INSERT INTO webhook_deliveries (delivery_id, monitor_id, items, inserted, received_at)
      VALUES ('d-empty', 'mon-1', 3, 0, NOW())`;

    await watch();

    expect(posted.map((p) => p.title)).toEqual(['Reddit webhook quiet']);
  });

  it('raises when the webhook has never delivered', async () => {
    await pollSource('webhook');

    await watch();

    expect(posted[0]).toMatchObject({status: 'firing', title: 'Reddit webhook quiet'});
    expect(posted[0]!.lines[0]).toContain('never delivered a new post');
  });

  it('resolves when poll_source goes back to reddit', async () => {
    await pollSource('webhook');
    await watch();

    await pollSource('reddit');
    await watch();

    expect(posted.map((p) => [p.status, p.title])).toEqual([
      ['firing', 'Reddit webhook quiet'],
      ['resolved', 'Reddit webhook back'],
    ]);
  });
});

describe('evaluation stalled', () => {
  async function addPost(id: string, status: string, ageMin: number) {
    await db.sql`
      INSERT INTO posts (reddit_id, subreddit, title, url, posted_at, discovered_at, status)
      VALUES (${id}, 'homelab', ${id}, ${'https://reddit.com/' + id},
              NOW() - make_interval(mins => ${ageMin}), NOW() - make_interval(mins => ${ageMin}), ${status})`;
  }
  const stallAlerts = () => posted.filter((a) => a.title.startsWith('Reddit evaluation'));

  it('raises when posts behind the newest judged one wait past the threshold, then resolves', async () => {
    await addPost('t3_ok', 'rejected', 200);
    await addPost('t3_a', 'failed', 90);
    await addPost('t3_a2', 'failed', 80);
    await addPost('t3_b', 'new', 30);
    await worker('w-1', {failures: failing(0, 'evaluation failed: OpenRouter HTTP 401: User not found.')});

    await watch();
    await watch();

    expect(stallAlerts()).toEqual([{
      topic: 'reddit_workers',
      status: 'firing',
      title: 'Reddit evaluation stalled',
      lines: [
        'No post has been judged for 90 min; 1 waiting and 2 failed since.',
        'Last evaluate error: evaluation failed: OpenRouter HTTP 401: User not found.',
        'The usual cause is a provider key that is refused or out of credit: check ERP Settings ▸ AI models.',
        "Threshold 60 min, set on the ERP's Reddit page (Workflow ▸ Evaluate).",
      ],
    }]);

    await addPost('t3_c', 'rejected', 1);
    await watch();

    expect(stallAlerts()[1]).toMatchObject({status: 'resolved', title: 'Reddit evaluation resumed'});
    expect(await db.sql`SELECT 1 FROM watch_alerts`).toHaveLength(0);
  });

  it('stays quiet within the threshold, and when one old post is outrun by a judged one', async () => {
    await addPost('t3_stuck', 'failed', 300);
    await addPost('t3_ok', 'rejected', 120);
    await addPost('t3_fresh', 'new', 20);

    await watch();

    expect(stallAlerts()).toEqual([]);
  });

  it('raises on a fresh database with nothing judged yet', async () => {
    await addPost('t3_a', 'new', 61);

    await watch();

    expect(stallAlerts()[0]).toMatchObject({status: 'firing', title: 'Reddit evaluation stalled'});
    expect(stallAlerts()[0]!.lines[1]).toBe('Last evaluate error: none recorded');
  });

  it('stays quiet for one failed post on a quiet night', async () => {
    await addPost('t3_ok', 'rejected', 200);
    await addPost('t3_a', 'failed', 90);

    await watch();

    expect(stallAlerts()).toEqual([]);
  });

  it('counts a duplicate as judged', async () => {
    await addPost('t3_old', 'new', 300);
    await addPost('t3_dup', 'duplicate', 100);
    await addPost('t3_fresh', 'new', 20);

    await watch();

    expect(stallAlerts()).toEqual([]);
  });

  it('still raises for a dead key: several new posts and none judged', async () => {
    await addPost('t3_ok', 'rejected', 300);
    await addPost('t3_a', 'new', 120);
    await addPost('t3_b', 'new', 90);
    await addPost('t3_c', 'new', 5);

    await watch();

    expect(stallAlerts()).toHaveLength(1);
    expect(stallAlerts()[0]!.lines[0]).toBe('No post has been judged for 2 h; 3 waiting and 0 failed since.');
  });

  it('is off at 0, and resolves a raised alert when turned off', async () => {
    await addPost('t3_a', 'new', 90);
    await watch();
    expect(stallAlerts()).toHaveLength(1);

    await db.sql`UPDATE settings SET value = to_jsonb(0) WHERE key = 'eval_stall_alert_min'`;
    await watch();

    expect(stallAlerts()[1]).toMatchObject({status: 'resolved'});
  });
});

describe('openrouter key and credit', () => {
  /** What OpenRouter answers to GET /key; a function so a test can change it between passes. */
  let openRouter: () => Response | Promise<Response>;
  let asked: number;
  const keyInfo = (limitRemaining: number | null) =>
    new Response(JSON.stringify({data: {label: 'k', limit: 10, limit_remaining: limitRemaining}}), {status: 200});
  const llmAlerts = () => posted.filter((a) => a.title.startsWith('Reddit: OpenRouter'));

  beforeEach(async () => {
    await db.sql`INSERT INTO llm_keys (provider, api_key) VALUES ('openrouter', 'sk-or-stored')`;
    await db.sql`UPDATE settings SET value = to_jsonb(5) WHERE key = 'llm_credit_alert_usd'`;
    await db.sql`UPDATE settings SET value = to_jsonb('openai/gpt-4o-mini'::text) WHERE key = 'llm_model'`;
    await db.sql`UPDATE settings SET value = to_jsonb(''::text)
                  WHERE key IN ('candidate_eval_prompt', 'candidate_llm_model')`;
    asked = 0;
    openRouter = () => keyInfo(50);
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string, init: RequestInit) => {
      if (String(url).startsWith('https://openrouter.ai/')) {
        expect(String(url)).toBe('https://openrouter.ai/api/v1/key');
        expect(new Headers(init.headers).get('Authorization')).toBe('Bearer sk-or-stored');
        asked++;
        return openRouter();
      }
      posted.push(JSON.parse(String(init.body)));
      return new Response(null, {status: relayStatus});
    }));
  });

  it('pages once when credit is under the threshold, and resolves when it is topped up', async () => {
    openRouter = () => keyInfo(2);

    await watch();
    await watch();

    expect(llmAlerts()).toHaveLength(1);
    expect(llmAlerts()[0]).toMatchObject({topic: 'reddit_workers', status: 'firing', title: 'Reddit: OpenRouter credit low'});
    expect(llmAlerts()[0]!.lines[0]).toBe("$2.00 left of the key's credit limit, under the $5 threshold.");

    resetLlmHealth();
    openRouter = () => keyInfo(50);
    await watch();

    expect(llmAlerts()[1]).toMatchObject({
      status: 'resolved',
      title: 'Reddit: OpenRouter credit back above the threshold',
    });
    expect(await db.sql`SELECT 1 FROM watch_alerts`).toHaveLength(0);
  });

  it('says nothing about credit for a key with no limit', async () => {
    openRouter = () => keyInfo(null);

    await watch();

    expect(asked).toBe(1);
    expect(llmAlerts()).toEqual([]);
  });

  it('asks OpenRouter once an hour, not once a pass', async () => {
    await watch();
    await watch();
    await watch();

    expect(asked).toBe(1);
  });

  it('asks again at once for a different key', async () => {
    await watch();
    await db.sql`UPDATE llm_keys SET api_key = 'sk-or-other'`;
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => { asked++; return keyInfo(50); }));
    await watch();

    expect(asked).toBe(2);
  });

  it('pages when OpenRouter refuses the key, and resolves once a working one is stored', async () => {
    openRouter = () => new Response('{"error":{"message":"User not found.","code":401}}', {status: 401});

    await watch();
    await watch();

    expect(llmAlerts()).toHaveLength(1);
    expect(llmAlerts()[0]).toMatchObject({status: 'firing', title: 'Reddit: OpenRouter refuses the stored key'});
    expect(JSON.stringify(posted)).not.toContain('sk-or-stored');

    resetLlmHealth();
    openRouter = () => keyInfo(null);
    await watch();

    expect(llmAlerts()[1]).toMatchObject({status: 'resolved', title: 'Reddit: OpenRouter key accepted again'});
  });

  it('keeps a raised alert while OpenRouter does not answer', async () => {
    await db.sql`INSERT INTO watch_alerts (key, worker_id) VALUES ('llmcredit:openrouter', 'fleet')`;
    openRouter = () => { throw new Error('ETIMEDOUT'); };

    await watch();
    openRouter = () => new Response('bad gateway', {status: 502});
    resetLlmHealth();
    await watch();

    expect(llmAlerts()).toEqual([]);
    expect(await db.sql`SELECT 1 FROM watch_alerts`).toHaveLength(1);
  });

  it('is off at 0, with no key, and when no model runs on OpenRouter', async () => {
    openRouter = () => keyInfo(1);
    await db.sql`UPDATE settings SET value = to_jsonb(0) WHERE key = 'llm_credit_alert_usd'`;
    await watch();
    expect(llmAlerts()).toEqual([]);

    await db.sql`UPDATE settings SET value = to_jsonb(5) WHERE key = 'llm_credit_alert_usd'`;
    asked = 0;
    resetLlmHealth();
    await db.sql`UPDATE settings SET value = to_jsonb('anthropic:claude-sonnet-5-5'::text) WHERE key = 'llm_model'`;
    // A candidate model with no prompt on trial runs nothing.
    await db.sql`UPDATE settings SET value = to_jsonb('openai/gpt-4o-mini'::text) WHERE key = 'candidate_llm_model'`;
    await watch();
    await db.sql`UPDATE settings SET value = to_jsonb('openai/gpt-4o-mini'::text) WHERE key = 'llm_model'`;
    await db.sql`DELETE FROM llm_keys`;
    await watch();

    expect(asked).toBe(0);
    expect(llmAlerts()).toEqual([]);
  });
});

describe('vendor monitor', () => {
  const vendorAlerts = () => posted.filter((a) => a.title.startsWith('Reddit vendor monitor'));
  /** A subreddit whose vendor status last changed `changedMin` minutes ago. */
  async function sub(name: string, status: string | null, changedMin: number, enabled = true) {
    await db.sql`
      INSERT INTO subreddits (name, enabled, vendor_status, vendor_checked_at)
      VALUES (${name}, ${enabled}, ${status}, NOW() - make_interval(mins => ${changedMin}))`;
  }
  /** A vendor key stored `ageMin` minutes ago. */
  async function key(ageMin: number) {
    await db.sql`
      INSERT INTO service_secrets (name, value, updated_at)
      VALUES ('redditapis_key', 'rk-test', NOW() - make_interval(mins => ${ageMin}))`;
  }

  beforeEach(async () => {
    await db.sql`UPDATE settings SET value = to_jsonb('webhook'::text) WHERE key = 'poll_source'`;
    // Keeps the webhook-quiet alert out of these tests.
    await db.sql`
      INSERT INTO webhook_deliveries (delivery_id, monitor_id, items, inserted, received_at)
      VALUES ('d-fresh', 'm-1', 1, 1, NOW())`;
    await db.sql`UPDATE vendor_sync_state SET last_ok_at = NOW(), last_run_at = NOW()`;
  });

  it('fires for a subreddit not synced for 45 minutes, and resolves once it is', async () => {
    await key(600);
    await sub('homelabsales', 'synced', 600);
    await sub('minerswap', 'refused', 50);
    await sub('pcmasterrace', 'pending', 46);
    await sub('fresh', 'pending', 10);

    await watch();
    await watch();

    expect(vendorAlerts()).toEqual([{
      topic: 'reddit_workers',
      status: 'firing',
      title: 'Reddit vendor monitor out of sync',
      lines: [
        'Not on the redditapis.com monitor: minerswap, pcmasterrace. No post arrives from them.',
        "See the subreddit list on the ERP's Reddit page; `pnpm redditapis status` shows the vendor side.",
      ],
    }]);

    await db.sql`UPDATE subreddits SET vendor_status = 'synced'`;
    await watch();

    expect(vendorAlerts()[1]).toMatchObject({status: 'resolved', title: 'Reddit vendor monitor in sync again'});
  });

  it('fires for a sync that has failed for 45 minutes', async () => {
    await key(600);
    await sub('homelabsales', 'synced', 600);
    await db.sql`UPDATE vendor_sync_state
                    SET last_ok_at = NOW() - INTERVAL '50 minutes', last_error = 'GET list → HTTP 401',
                        failing_since = NOW() - INTERVAL '50 minutes'`;

    await watch();

    expect(vendorAlerts()).toHaveLength(1);
    expect(vendorAlerts()[0]!.lines[0]).toBe('Last sync error: GET list → HTTP 401');
  });

  it('stays quiet through a short failure and for a disabled subreddit', async () => {
    await key(600);
    await sub('homelabsales', 'synced', 600);
    await sub('parked', null, 600, false);
    await db.sql`UPDATE vendor_sync_state
                    SET last_ok_at = NOW() - INTERVAL '20 minutes', last_error = 'HTTP 503',
                        failing_since = NOW() - INTERVAL '20 minutes'`;

    await watch();

    expect(vendorAlerts()).toEqual([]);
  });

  it('times a failure from its start, not from a good pass before an idle gap', async () => {
    await key(600);
    await sub('homelabsales', 'synced', 600);
    // The sync idled for three hours (reddit mode), then its first pass failed.
    await db.sql`UPDATE vendor_sync_state
                    SET last_ok_at = NOW() - INTERVAL '3 hours', last_error = 'HTTP 503',
                        failing_since = NOW() - INTERVAL '1 minute'`;

    await watch();

    expect(vendorAlerts()).toEqual([]);
  });

  it('is silent with no key, in reddit mode, and right after the key is first stored', async () => {
    await sub('homelabsales', null, 600);
    await watch();
    expect(vendorAlerts()).toEqual([]);

    // The first pass has not run yet: every status is still empty.
    await key(1);
    await watch();
    expect(vendorAlerts()).toEqual([]);

    await db.sql`UPDATE service_secrets SET updated_at = NOW() - INTERVAL '2 hours'`;
    await db.sql`UPDATE settings SET value = to_jsonb('reddit'::text) WHERE key = 'poll_source'`;
    await watch();
    expect(vendorAlerts()).toEqual([]);
  });
});

describe('a refused provider key in the digest', () => {
  const refused = (minutesAgo: number, setting = 'llm_model', message = 'provider key refused') => db.sql`
    INSERT INTO worker_errors (worker_id, scope, level, message, fields, at)
    VALUES ('w-1', 'evaluate', 'error', ${message},
            ${db.sql.json({setting, provider: 'openrouter', error: 'HTTP 401'})},
            NOW() - make_interval(mins => ${minutesAgo}))`;
  const digests = () => posted.filter((a) => a.topic === 'reddit_errors');

  it('is sent once per outage, however long it lasts', async () => {
    for (const ago of [120, 105, 90, 75, 60]) {
      await refused(ago);
      await watch();
    }
    expect(digests()).toHaveLength(1);
    const [left] = await db.sql<Array<{n: number}>>`
      SELECT COUNT(*)::int AS n FROM worker_errors WHERE sent_at IS NULL`;
    expect(left!.n).toBe(0);

    // Nothing for longer than the gap: the next refusal is a new outage.
    await refused(60 - STANDING_GAP_MIN - 1);
    await watch();
    expect(digests()).toHaveLength(2);
  });

  it('holds back only the repeat, not another setting, class or line', async () => {
    await refused(30);
    await watch();
    await refused(15);
    await refused(15, 'candidate_llm_model');
    await refused(15, 'llm_model', 'provider account out of credit');
    await refused(15, 'llm_model', 'evaluation failed');
    await watch();
    expect(digests()[1]!.title).toBe('Reddit: 3 warn/error lines');
  });

  it('is sent again after a relay outage, not counted as carried', async () => {
    relayStatus = 502;
    await refused(30);
    await watch();
    relayStatus = 204;
    await refused(15);
    await watch();
    expect(digests().at(-1)!.lines).toEqual(['2× evaluate · provider key refused: HTTP 401 — w-1']);
  });
});

describe('vendor health', () => {
  const healthAlerts = () => posted.filter((a) => a.title.startsWith('Reddit: redditapis.com'));
  const HEALTHY = {
    active: true, pausedReason: null, destination: 'ok', destinationDetail: null,
    delivered24h: 273, failed24h: 0, feeds: 'live', feedsLive: 12, feedsExpected: 12, feedsBehind: [],
  };
  async function stored(over: Record<string, unknown>, opts: {ageMin?: number; behindMin?: number} = {}) {
    await db.sql`
      UPDATE vendor_sync_state
         SET health = ${db.sql.json({...HEALTHY, ...over} as never)},
             health_at = NOW() - make_interval(mins => ${opts.ageMin ?? 1}),
             feeds_behind_since = NOW() - make_interval(mins => ${opts.behindMin ?? null}::int)`;
  }

  beforeEach(async () => {
    await db.sql`UPDATE settings SET value = to_jsonb('webhook'::text) WHERE key = 'poll_source'`;
    await db.sql`INSERT INTO webhook_deliveries (delivery_id, items, inserted) VALUES ('d-health', 1, 1)`;
  });

  it('says nothing while the monitor is healthy', async () => {
    await stored({});
    await watch();
    expect(posted).toEqual([]);
  });

  it('pages a paused monitor once, then says it is back', async () => {
    await stored({active: false, pausedReason: 'payment_failed'});
    await watch();
    await watch();
    expect(healthAlerts()).toHaveLength(1);
    expect(healthAlerts()[0]).toMatchObject({
      topic: 'reddit_workers', status: 'firing', title: 'Reddit: redditapis.com monitor stopped',
    });
    expect(healthAlerts()[0]!.lines[0]).toBe('The monitor is paused: payment_failed.');

    await stored({});
    await watch();
    expect(healthAlerts()[1]).toMatchObject({
      status: 'resolved', title: 'Reddit: redditapis.com monitor delivering again',
    });
  });

  it('pages an active monitor whose webhook is off', async () => {
    await stored({destination: 'no_live_webhook', destinationDetail: 'every webhook is disabled'});
    await watch();
    expect(healthAlerts()[0]!.lines[0]).toBe('Its webhook is not being delivered to: every webhook is disabled.');
  });

  it('pages stalled feeds only once they have lasted', async () => {
    const behind = {feeds: 'degraded', feedsLive: 11, feedsBehind: [{subreddit: 'homelab', state: 'stalled'}]};
    await stored(behind, {behindMin: 20});
    await watch();
    expect(posted).toEqual([]);

    await stored(behind, {behindMin: 31});
    await watch();
    expect(healthAlerts()[0]!.lines.slice(0, 2)).toEqual([
      '11 of 12 feeds polled on time, for 31 min now.', 'Behind: r/homelab (stalled)',
    ]);
  });

  it('allows a few failed deliveries and pages many', async () => {
    await stored({failed24h: 10});
    await watch();
    expect(posted).toEqual([]);
    await stored({failed24h: 11});
    await watch();
    expect(healthAlerts()[0]!.lines[0]).toBe('11 deliveries failed and 273 arrived in the last 24 hours.');
  });

  it('neither raises nor clears from a stale snapshot', async () => {
    await stored({active: false}, {ageMin: 20});
    await watch();
    expect(posted).toEqual([]);

    await stored({active: false});
    await watch();
    await stored({}, {ageMin: 20});
    await watch();
    expect(healthAlerts()).toHaveLength(1);
  });

  it('pages a health that stays unreadable, unless the sync alert already covers it', async () => {
    await db.sql`UPDATE vendor_sync_state
                    SET health_error = 'GET health → HTTP 500', last_error = 'GET list → HTTP 401',
                        health_failing_since = NOW() - INTERVAL '50 minutes'`;
    await watch();
    expect(healthAlerts()).toEqual([]);

    await db.sql`UPDATE vendor_sync_state SET last_error = NULL`;
    await watch();
    expect(healthAlerts()[0]!.title).toBe("Reddit: redditapis.com health can't be read");
    expect(healthAlerts()[0]!.lines[0]).toContain('GET health → HTTP 500');
  });

  it('stays quiet while the tracker polls Reddit itself', async () => {
    await db.sql`UPDATE settings SET value = to_jsonb('reddit'::text) WHERE key = 'poll_source'`;
    await stored({active: false});
    await watch();
    expect(healthAlerts()).toEqual([]);
  });
});
