import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {createLogger} from '../src/logger.ts';
import {
  RECONCILE_EVERY_S,
  requestVendorSync,
  vendorSyncOnce,
  type VendorApi,
} from '../src/loops/vendorSync.ts';
import {VendorError} from '../src/redditapis.ts';
import {SettingsStore} from '../src/settings.ts';
import {createTestDb, type TestDb} from './helpers/db.ts';

// The api keeps the redditapis.com monitor's subreddit list in step with the
// subreddits table. The vendor is a fake that holds one monitor.

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb('vendorsync');
}, 60_000);

afterAll(async () => {
  await db.drop();
});

beforeEach(async () => {
  await db.sql`DELETE FROM subreddits`;
  await db.sql`DELETE FROM service_secrets`;
  await db.sql`DELETE FROM loop_leases`;
  await db.sql`INSERT INTO service_secrets (name, value) VALUES ('redditapis_key', 'rk-test')`;
  await db.sql`UPDATE vendor_sync_state
                  SET monitor_id = NULL, requested_at = NULL, last_run_at = NULL,
                      last_ok_at = NULL, last_error = NULL, failing_since = NULL`;
  await db.sql`UPDATE settings SET value = to_jsonb('webhook'::text) WHERE key = 'poll_source'`;
});

/** The 503 the vendor sent on 2026-11-18 for a never-watched subreddit. */
const CAPACITY = {
  error: 'capacity_temporarily_unavailable',
  detail: {limit: 'new_subreddits', message: 'Email support@redditapis.com to raise the cap.'},
};

/** A vendor with one monitor. `refuse` names subreddits its capacity cap turns away. */
function vendor(
  subreddits: string[],
  options: {
    refuse?: string[]; monitors?: number; fail?: string; reject?: string[];
    rejectStatus?: number; rejectBody?: unknown;
  } = {},
) {
  const state = {subreddits: [...subreddits], updates: [] as string[][], lists: 0};
  const api: VendorApi = {
    async get(path) {
      expect(path).toBe('list');
      state.lists++;
      if (options.fail) throw new VendorError('GET', '/api/reddit/monitor/list', 500, options.fail);
      return {
        monitors: Array.from({length: options.monitors ?? 1}, (_, i) => ({
          id: `mon-${i + 1}`,
          filter_spec: {subreddit: state.subreddits, kind: 'post', stream_since: '2026-11-18T00:00:00Z'},
        })),
      };
    },
    async post(path, body) {
      expect(path).toBe('update');
      expect(body['id']).toBe('mon-1');
      const spec = body['filter_spec'] as {subreddit: string[]; kind: string; stream_since?: string};
      expect(spec.kind).toBe('post');
      expect(spec).not.toHaveProperty('stream_since');
      if (spec.subreddit.some((s) => options.refuse?.includes(s))) {
        throw new VendorError('POST', '/api/reddit/monitor/update', 503, CAPACITY);
      }
      if (spec.subreddit.some((s) => options.reject?.includes(s))) {
        throw new VendorError('POST', '/api/reddit/monitor/update', options.rejectStatus ?? 400,
          options.rejectBody ?? {error: 'invalid_subreddit'});
      }
      state.subreddits = [...spec.subreddit];
      state.updates.push([...spec.subreddit]);
      return {ok: true};
    },
  };
  return {api, state};
}

function deps(api: VendorApi, workerId = 'api-1') {
  return {
    sql: db.sql,
    workerId,
    settings: new SettingsStore(db.sql, 0),
    logger: createLogger(workerId, 'error'),
    client: api,
    pauseMs: 0,
  };
}

async function subs(...names: Array<string | [string, boolean]>) {
  for (const entry of names) {
    const [name, enabled] = typeof entry === 'string' ? [entry, true] : entry;
    await db.sql`INSERT INTO subreddits (name, enabled) VALUES (${name}, ${enabled})`;
  }
}

const statuses = async () => Object.fromEntries((await db.sql<Array<{name: string; vendor_status: string | null}>>`
  SELECT name, vendor_status FROM subreddits ORDER BY name`).map((r) => [r.name, r.vendor_status]));

const syncState = async () => (await db.sql<Array<{
  monitor_id: string | null; last_error: string | null; ok: boolean; ran: boolean;
}>>`
  SELECT monitor_id, last_error, last_ok_at IS NOT NULL AS ok, last_run_at IS NOT NULL AS ran
    FROM vendor_sync_state`)[0]!;

const failingSince = async () => (await db.sql<Array<{failing_since: Date | null}>>`
  SELECT failing_since FROM vendor_sync_state`)[0]!.failing_since;

describe('vendorSyncOnce', () => {
  it('adds a new subreddit to the monitor and marks it synced', async () => {
    await subs('homelabsales', 'hardwareswap');
    const {api, state} = vendor(['homelabsales']);

    await vendorSyncOnce(deps(api));

    expect(state.subreddits).toEqual(['homelabsales', 'hardwareswap']);
    expect(await statuses()).toEqual({hardwareswap: 'synced', homelabsales: 'synced'});
    expect(await syncState()).toEqual({monitor_id: 'mon-1', last_error: null, ok: true, ran: true});
    expect(await db.sql`SELECT 1 FROM loop_leases`).toHaveLength(0);
  });

  it('removes a disabled subreddit, keeping the vendor\'s spelling of the rest', async () => {
    await subs('homelabsales', 'hardwareswap', ['buildapcsales', false]);
    const {api, state} = vendor(['HomelabSales', 'hardwareswap', 'buildapcsales']);

    await vendorSyncOnce(deps(api));

    expect(state.updates).toEqual([['HomelabSales', 'hardwareswap']]);
    expect(await statuses()).toEqual({buildapcsales: null, hardwareswap: 'synced', homelabsales: 'synced'});
  });

  it('changes nothing at the vendor when the lists already match', async () => {
    await subs('homelabsales');
    const {api, state} = vendor(['homelabsales']);

    await vendorSyncOnce(deps(api));

    expect(state.updates).toEqual([]);
    expect(await statuses()).toEqual({homelabsales: 'synced'});
  });

  it('marks a subreddit the vendor refuses for capacity and still adds the rest', async () => {
    await subs('homelabsales', 'minerswap', 'serverparts');
    const {api, state} = vendor(['homelabsales'], {refuse: ['minerswap']});

    await vendorSyncOnce(deps(api));

    expect(state.subreddits).toEqual(['homelabsales', 'serverparts']);
    expect(await statuses()).toEqual({homelabsales: 'synced', minerswap: 'refused', serverparts: 'synced'});
    const [row] = await db.sql<Array<{vendor_error: string}>>`
      SELECT vendor_error FROM subreddits WHERE name = 'minerswap'`;
    expect(row?.vendor_error).toContain('support@redditapis.com');
    // A refusal is the vendor's answer, not a failed pass.
    expect((await syncState()).last_error).toBeNull();
  });

  it('marks a subreddit the vendor rejects by name and still adds the rest', async () => {
    await subs('homelabsales', 'aaa_sub', 'bad_sub', 'zzz_sub');
    await db.sql`UPDATE subreddits SET vendor_status = 'pending'`;
    const {api, state} = vendor(['homelabsales'], {
      reject: ['bad_sub'],
      rejectBody: {error: 'invalid_subreddit', message: 'r/bad_sub is banned'},
    });

    await vendorSyncOnce(deps(api));

    expect(state.subreddits).toEqual(['homelabsales', 'aaa_sub', 'zzz_sub']);
    expect(await statuses()).toEqual({
      aaa_sub: 'synced', bad_sub: 'refused', homelabsales: 'synced', zzz_sub: 'synced',
    });
    const [row] = await db.sql<Array<{vendor_error: string}>>`
      SELECT vendor_error FROM subreddits WHERE name = 'bad_sub'`;
    expect(row?.vendor_error).toBe('HTTP 400: r/bad_sub is banned');
    expect((await syncState()).last_error).toBeNull();

    // The next pass tries it again, and it is synced once the vendor takes it.
    await requestVendorSync(db.sql);
    const fixed = vendor(state.subreddits);
    await vendorSyncOnce(deps(fixed.api));
    expect(await statuses()).toMatchObject({bad_sub: 'synced'});
    const [after] = await db.sql<Array<{vendor_error: string | null}>>`
      SELECT vendor_error FROM subreddits WHERE name = 'bad_sub'`;
    expect(after?.vendor_error).toBeNull();
  });

  it('marks a subreddit the vendor answers 404 for while the monitor is still there', async () => {
    await subs('homelabsales', 'aaa_sub', 'misspeled_sub', 'zzz_sub');
    const {api, state} = vendor(['homelabsales'], {reject: ['misspeled_sub'], rejectStatus: 404});

    await vendorSyncOnce(deps(api));

    expect(state.subreddits).toEqual(['homelabsales', 'aaa_sub', 'zzz_sub']);
    expect(await statuses()).toMatchObject({misspeled_sub: 'refused', zzz_sub: 'synced'});
    expect((await syncState()).last_error).toBeNull();
  });

  it('stops the pass on a 404 once the monitor is gone', async () => {
    await subs('homelabsales', 'aaa_sub', 'zzz_sub');
    const {api, state} = vendor(['homelabsales'], {reject: ['aaa_sub'], rejectStatus: 404});
    const gone: VendorApi = {
      ...api,
      async get(path) {
        return state.lists === 0 ? api.get(path) : (state.lists++, {monitors: []});
      },
    };

    await vendorSyncOnce(deps(gone));

    expect(state.subreddits).toEqual(['homelabsales']);
    expect((await syncState()).last_error)
      .toBe('adding r/aaa_sub: POST /api/reddit/monitor/update → HTTP 404');
  });

  it.each([401, 403, 429, 500])(
    'stops the pass on an HTTP %i to an addition, writes what it knows, and names the subreddit',
    async (status) => {
      await subs('homelabsales', 'aaa_sub', 'bad_sub', 'zzz_sub');
      await db.sql`UPDATE subreddits SET vendor_status = 'pending'`;
      const {api, state} = vendor(['homelabsales'], {reject: ['bad_sub'], rejectStatus: status});

      await vendorSyncOnce(deps(api));

      expect(state.subreddits).toEqual(['homelabsales', 'aaa_sub']);
      expect(await statuses()).toEqual({
        aaa_sub: 'synced', bad_sub: 'pending', homelabsales: 'synced', zzz_sub: 'pending',
      });
      expect((await syncState()).last_error)
        .toBe(`adding r/bad_sub: POST /api/reddit/monitor/update → HTTP ${status}`);
    });

  it('moves vendor_checked_at only when the status changes', async () => {
    await subs('homelabsales', 'minerswap');
    const {api} = vendor(['homelabsales'], {refuse: ['minerswap']});
    await vendorSyncOnce(deps(api));
    await db.sql`UPDATE subreddits SET vendor_checked_at = NOW() - INTERVAL '2 hours'`;

    await requestVendorSync(db.sql);
    await vendorSyncOnce(deps(api));

    const rows = await db.sql<Array<{name: string; old: boolean}>>`
      SELECT name, vendor_checked_at < NOW() - INTERVAL '1 hour' AS old FROM subreddits ORDER BY name`;
    expect(rows.map((r) => [r.name, r.old])).toEqual([['homelabsales', true], ['minerswap', true]]);
  });

  it('does nothing in reddit mode, or without a key', async () => {
    await subs('homelabsales', 'hardwareswap');
    const {api, state} = vendor(['homelabsales']);

    await db.sql`UPDATE settings SET value = to_jsonb('reddit'::text) WHERE key = 'poll_source'`;
    await vendorSyncOnce(deps(api));
    await db.sql`UPDATE settings SET value = to_jsonb('webhook'::text) WHERE key = 'poll_source'`;
    await db.sql`DELETE FROM service_secrets`;
    await vendorSyncOnce(deps(api));

    expect(state.lists).toBe(0);
    expect((await syncState()).ran).toBe(false);
  });

  it('starts a failure\'s clock afresh after the sync idled', async () => {
    await subs('homelabsales');
    await db.sql`UPDATE vendor_sync_state SET failing_since = NOW() - INTERVAL '3 hours', last_error = 'old'`;
    await db.sql`UPDATE settings SET value = to_jsonb('reddit'::text) WHERE key = 'poll_source'`;
    await vendorSyncOnce(deps(vendor(['homelabsales']).api));
    expect(await failingSince()).toBeNull();

    await db.sql`UPDATE settings SET value = to_jsonb('webhook'::text) WHERE key = 'poll_source'`;
    await vendorSyncOnce(deps(vendor([], {fail: 'down'}).api));
    expect((await failingSince())!.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('refuses to remove more than half the list in one pass', async () => {
    await subs('homelabsales');
    const {api, state} = vendor(['homelabsales', 'a_sub', 'b_sub', 'c_sub']);

    await vendorSyncOnce(deps(api));

    expect(state.updates).toEqual([]);
    expect((await syncState()).last_error).toContain("would remove 3 of the monitor's 4 subreddits");
    // It is on the monitor whatever else the pass refused to do.
    expect(await statuses()).toEqual({homelabsales: 'synced'});
  });

  it('refuses when no subreddit is enabled, or the vendor has not exactly one monitor', async () => {
    await subs(['homelabsales', false]);
    const none = vendor(['homelabsales']);
    await vendorSyncOnce(deps(none.api));
    expect(none.state.updates).toEqual([]);
    expect((await syncState()).last_error).toContain('no subreddit is enabled');

    await db.sql`UPDATE subreddits SET enabled = TRUE`;
    await requestVendorSync(db.sql);
    const two = vendor(['homelabsales'], {monitors: 2});
    await vendorSyncOnce(deps(two.api));
    expect((await syncState()).last_error).toContain('2 monitors exist');
  });

  it('records a vendor failure at info, and tries again when asked', async () => {
    await subs('homelabsales', 'hardwareswap');
    const down = vendor(['homelabsales'], {fail: 'upstream down'});
    const logger = createLogger('api-1', 'error');
    const warn = vi.spyOn(logger, 'warn');
    const error = vi.spyOn(logger, 'error');

    expect(await vendorSyncOnce({...deps(down.api), logger})).toBe(false);

    expect(await syncState()).toMatchObject({last_error: 'GET /api/reddit/monitor/list → HTTP 500', ok: false});
    const firstFailure = await failingSince();
    expect(firstFailure).not.toBeNull();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(await db.sql`SELECT 1 FROM loop_leases`).toHaveLength(0);

    // Not due again straight away: a failing vendor is not asked every minute.
    await vendorSyncOnce(deps(down.api));
    expect(down.state.lists).toBe(1);

    // A second failure keeps the run's start.
    await requestVendorSync(db.sql);
    await vendorSyncOnce(deps(down.api));
    expect(down.state.lists).toBe(2);
    expect(await failingSince()).toEqual(firstFailure);

    await requestVendorSync(db.sql);
    const up = vendor(['homelabsales']);
    await vendorSyncOnce(deps(up.api));
    expect(up.state.subreddits).toEqual(['homelabsales', 'hardwareswap']);
    expect(await syncState()).toMatchObject({last_error: null, ok: true});
    expect(await failingSince()).toBeNull();
  });

  it('runs at once after a change, then not again until the reconcile interval', async () => {
    await subs('homelabsales');
    const {api, state} = vendor(['homelabsales']);

    await vendorSyncOnce(deps(api));
    await vendorSyncOnce(deps(api));
    expect(state.lists).toBe(1);

    await requestVendorSync(db.sql);
    await vendorSyncOnce(deps(api));
    expect(state.lists).toBe(2);

    await db.sql`UPDATE vendor_sync_state
                    SET last_run_at = NOW() - make_interval(secs => ${RECONCILE_EVERY_S + 5}),
                        requested_at = NULL`;
    await vendorSyncOnce(deps(api));
    expect(state.lists).toBe(3);
  });

  it('stands down while another api holds the lease', async () => {
    await subs('homelabsales', 'hardwareswap');
    await db.sql`
      INSERT INTO loop_leases (name, worker_id, expires_at)
      VALUES ('vendor-sync', 'api-old', NOW() + INTERVAL '5 minutes')`;
    const {api, state} = vendor(['homelabsales']);

    await vendorSyncOnce(deps(api, 'api-new'));

    expect(state.lists).toBe(0);
    expect((await syncState()).ran).toBe(false);
  });
});
