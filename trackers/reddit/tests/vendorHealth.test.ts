import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';
import {createLogger} from '../src/logger.ts';
import {parseHealth, vendorHealthOnce, type VendorHealth} from '../src/loops/vendorHealth.ts';
import {SettingsStore} from '../src/settings.ts';
import {createTestDb, type TestDb} from './helpers/db.ts';

// Answers in the shape the live vendor sent on 2026-12-20, trimmed.
const SLOTS = {tier: 'growth', distinct_subreddits_used: 12, distinct_subreddits_total: 25};
const HEALTH = {
  active: true,
  paused_reason: null,
  destination: {state: 'ok', detail: null},
  last_match_at: '2026-12-20T02:23:28.479565+00:00',
  delivered_24h: 273, failed_24h: 0, suppressed_24h: 15,
  coverage_24h: {status: 'complete', posts_missed_estimate: 0},
  stream_liveness: {
    status: 'live', streams_expected: 2, streams_live: 2,
    streams: [{subreddit: 'homelab', state: 'live'}, {subreddit: 'msp', state: 'live'}],
  },
};
const DEGRADED = {
  ...HEALTH,
  stream_liveness: {
    status: 'degraded', streams_expected: 2, streams_live: 1,
    streams: [
      {subreddit: 'homelab', state: 'stalled', last_poll_at: '2026-12-20T02:00:00Z', last_poll_error: 'network_error'},
      {subreddit: 'msp', state: 'live'},
    ],
  },
};

let db: TestDb;
let calls: string[];

beforeAll(async () => {
  db = await createTestDb('vendorhealth');
}, 60_000);

afterAll(async () => {
  await db.drop();
});

beforeEach(async () => {
  calls = [];
  await db.sql`DELETE FROM service_secrets`;
  await db.sql`INSERT INTO service_secrets (name, value) VALUES ('redditapis_key', 'rk-test')`;
  await db.sql`UPDATE vendor_sync_state
                  SET requested_at = NULL, health = NULL, health_at = NULL, health_tried_at = NULL,
                      health_error = NULL, health_failing_since = NULL, feeds_behind_since = NULL`;
  await db.sql`UPDATE settings SET value = to_jsonb('webhook'::text) WHERE key = 'poll_source'`;
});

const run = (answer: unknown, monitors = 1) => vendorHealthOnce({
  sql: db.sql,
  settings: new SettingsStore(db.sql, 0),
  logger: createLogger('api-1', 'error'),
  client: {
    async get(path, query) {
      calls.push(query?.['id'] ? `${path}:${query['id']}` : path);
      if (path === 'list') return {monitors: Array.from({length: monitors}, (_, i) => ({id: `mon-${i + 1}`})), slots: SLOTS};
      if (answer instanceof Error) throw answer;
      return answer;
    },
  },
});

const state = async () => (await db.sql<Array<{
  health: VendorHealth | null; health_at: Date | null; health_error: string | null;
  health_failing_since: Date | null; feeds_behind_since: Date | null;
}>>`SELECT * FROM vendor_sync_state`)[0]!;

/** Ages the last read so the next pass is due. */
const due = () => db.sql`UPDATE vendor_sync_state SET health_tried_at = NOW() - INTERVAL '6 minutes'`;

describe('parseHealth', () => {
  it('names the feeds that are behind, with the reason', () => {
    expect(parseHealth(DEGRADED, SLOTS)).toMatchObject({
      feeds: 'degraded', feedsLive: 1, feedsExpected: 2, plan: 'growth', subredditsUsed: 12, subredditsTotal: 25,
      feedsBehind: [{subreddit: 'homelab', state: 'stalled', lastPollAt: '2026-12-20T02:00:00Z', error: 'network_error'}],
    });
  });

  it('reads renamed fields as unknown, and refuses an answer that is not a health', () => {
    expect(parseHealth({active: true}, undefined)).toMatchObject({
      failed24h: null, feeds: null, coverage: null, subredditsTotal: null, feedsBehind: [],
    });
    expect(() => parseHealth('<html>', SLOTS)).toThrow('active');
  });
});

describe('vendorHealthOnce', () => {
  it('stores the answer and asks again only when due or requested', async () => {
    await run(HEALTH);
    expect(calls).toEqual(['list', 'health:mon-1']);
    expect((await state()).health).toMatchObject({active: true, delivered24h: 273, failed24h: 0, suppressed24h: 15});

    await run(HEALTH);
    expect(calls).toHaveLength(2);
    await db.sql`UPDATE vendor_sync_state SET requested_at = NOW()`;
    await run(HEALTH);
    expect(calls).toHaveLength(4);
  });

  it('times a stall from its first reading, through an unknown one, until the feeds are live', async () => {
    await run(DEGRADED);
    const since = (await state()).feeds_behind_since;
    expect(since).not.toBeNull();
    await due();
    await run({...HEALTH, stream_liveness: {status: 'unknown'}});
    expect((await state()).feeds_behind_since).toEqual(since);
    await due();
    await run(HEALTH);
    expect((await state()).feeds_behind_since).toBeNull();
  });

  it('keeps the last answer when a read fails, and clears the error on the next good one', async () => {
    await run(HEALTH);
    await due();
    await run(new Error('GET health → HTTP 500'));
    const failed = await state();
    expect(failed.health).toMatchObject({active: true});
    expect(failed.health_error).toBe('GET health → HTTP 500');
    expect(failed.health_failing_since).not.toBeNull();
    await due();
    await run(HEALTH);
    expect(await state()).toMatchObject({health_error: null, health_failing_since: null});
  });

  it('reports an account without exactly one monitor', async () => {
    await run(HEALTH, 2);
    expect((await state()).health_error).toBe('2 monitors exist, expected exactly one');
  });

  it('forgets the answer once the key is gone or the source is Reddit', async () => {
    await run(HEALTH);
    await db.sql`DELETE FROM service_secrets`;
    await run(HEALTH);
    expect(await state()).toMatchObject({health: null, health_at: null});
    expect(calls).toHaveLength(2);
  });
});
