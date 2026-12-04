import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { cookieUid, FLEET_CLOAK_MIN_WORKER_VERSION, cookieValue, type ClaimAnswer, type FleetCookie, type NextTaskAnswer } from '@recycle-erp/shared';
import { getTestDb, resetDb } from './helpers/db';
import { api, testEnv } from './helpers/app';
import { signWorkerToken, workerTokenKey } from '../src/fleet/auth';
import { sha256hex } from '../src/fleet/sql';
import { cookiesFromText, easternMinutes, isPaced, openHolds, pacedAllowance, setPollsDraining } from '../src/fleet/claim';
import { notifyReady } from '../src/fleet/scheduler';
import { ALEX, MARCUS, loginAs } from './helpers/auth';
import { poolKey, seal, unseal } from '../src/lib/sealed';

// The worker protocol end to end against the real schema. Every account, host,
// token, proxy and cookie here is made up; the sealing key is the one the test
// environment derives from its random JWT_SECRET.

const HOST_TOKEN = 'host-' + randomBytes(16).toString('hex');
const OTHER_HOST_TOKEN = 'host-' + randomBytes(16).toString('hex');
const key = () => poolKey(testEnv)!;

type Headers = Record<string, string>;
const bearer = (token: string): Headers => ({ Authorization: `Bearer ${token}` });

async function seedBase(): Promise<void> {
  const db = getTestDb();
  await db`INSERT INTO fleet_hosts (host_id, token_hash, capacity, authoritative)
           VALUES ('lab', ${sha256hex(HOST_TOKEN)}, 2, TRUE), ('other', ${sha256hex(OTHER_HOST_TOKEN)}, 1, TRUE)`;
  await db`INSERT INTO fleet_items (name, phrases, filters) VALUES
           ('server_ram', '["server ram"]', '{"date_listed": "last-24-hours"}'),
           ('enterprise_ssd', '["enterprise ssd"]', '{}')`;
  await db`INSERT INTO fleet_cities (slug, name, enabled) VALUES
           ('houston', 'Houston', TRUE), ('denver', 'Denver', TRUE), ('nyc', 'New York', TRUE), ('boise', 'Boise', FALSE)`;
}

type SlotOpts = {
  uid?: string; lastHost?: string | null; proxy?: string | null; cookie?: string;
  quarantinedUntil?: string | null; status?: string;
};

/** A made-up pool account in the fleet with its slot; answers the account number. */
async function seedSlot(n: number, o: SlotOpts = {}): Promise<number> {
  const db = getTestDb();
  const k = key();
  const uid = o.uid ?? `6155000000000${n}`;
  const cookie = o.cookie ?? `c_user=${uid}; xs=xs-secret-${n}; datr=datr-${n}`;
  const [a] = await db<{ no: number }[]>`
    INSERT INTO fb_pool_accounts (uid, batch, status, holder_name, password_enc, totp_enc, cookie_enc, cookie_uid, token_enc)
    VALUES (${uid}, 'fixtures', ${o.status ?? 'fleet'}, ${`old-worker-${n}`},
            ${seal(`pw-${n}`, k)}, ${seal(`abcd efgh-${n}`, k)}, ${seal(cookie, k)}, ${uid}, ${seal(`EAA-token-${n}`, k)})
    RETURNING no`;
  const proxy = o.proxy === undefined ? `http://proxy-user:proxy-pass@exit-${n}.example:10000` : o.proxy;
  await db`
    INSERT INTO fleet_slots (account_no, last_host_id, proxy_url, quarantined_until)
    VALUES (${a.no}, ${o.lastHost ?? null}, ${proxy ? seal(proxy, k) : null}, ${o.quarantinedUntil ?? null})`;
  return a.no;
}

async function addTask(city: string, item = 'server_ram', over: Record<string, unknown> = {}): Promise<number> {
  const db = getTestDb();
  const kind = (over.kind as string) ?? 'search';
  const priority = (over.priority as number) ?? 0;
  const reason = (over.reason as string) ?? 'cadence';
  const due = (over.due_at as string) ?? 'NOW()';
  const accountNo = (over.account_no as number) ?? null;
  const [t] = await db<{ id: number }[]>`
    INSERT INTO fleet_tasks (city, item, kind, due_at, priority, state, reason, account_no)
    VALUES (${city}, ${item}, ${kind}, ${due === 'NOW()' ? db`NOW()` : due}, ${priority}, 'ready', ${reason}, ${accountNo})
    RETURNING id::int AS id`;
  return t.id;
}

async function claim(workerId: string, token = HOST_TOKEN, hostId = 'lab', extra: Headers = {}) {
  return api<ClaimAnswer & { error?: string }>('POST', '/api/fleet/worker/claim', {
    headers: { ...bearer(token), ...extra },
    body: { host_id: hostId, worker_id: workerId, version: '0.14.0', vnc_port: 5901 },
  });
}

async function claimed(workerId: string): Promise<ClaimAnswer> {
  const r = await claim(workerId);
  expect(r.status).toBe(200);
  return r.body;
}

const nextTask = (token: string, done: unknown = null, wait = 0) =>
  api<NextTaskAnswer & { error?: string }>('POST', '/api/fleet/worker/next-task', { headers: bearer(token), body: { done, wait } });

const heartbeat = (token: string, state: string, more: Record<string, unknown> = {}) =>
  api<{ ok: boolean; directives: string[]; error?: string }>('POST', '/api/fleet/worker/heartbeat', {
    headers: bearer(token), body: { state, version: '0.14.0', vnc_port: 5901, last_search_at: null, ...more },
  });

async function taskRow(id: number) {
  const [t] = await getTestDb()<Record<string, unknown>[]>`SELECT * FROM fleet_tasks WHERE id = ${id}`;
  return t;
}

async function events(id: number): Promise<string[]> {
  const rows = await getTestDb()<{ kind: string }[]>`SELECT kind FROM fleet_task_events WHERE task_id = ${id} ORDER BY id`;
  return rows.map((r) => r.kind);
}

describe('POST /api/fleet/worker/claim', () => {
  beforeEach(async () => { await resetDb(); await seedBase(); });

  it('passes a CloakBrowser slot\'s engine, seed and GPU through in the device', async () => {
    const no = await seedSlot(1);
    await getTestDb()`UPDATE fleet_slots SET device = ${getTestDb().json({ viewport: [1440, 777], timezone: 'America/Denver', locale: 'en-US', browser_engine: 'cloak', cloak_seed: 48213, cloak_gpu: 'Intel' })} WHERE account_no = ${no}`;
    // The suite's 0.14.0 worker cannot launch CloakBrowser, so it is not handed one.
    expect((await claim('lab-1')).status).toBe(409);
    const r = await api<ClaimAnswer>('POST', '/api/fleet/worker/claim', {
      headers: bearer(HOST_TOKEN), body: { host_id: 'lab', worker_id: 'lab-2', version: FLEET_CLOAK_MIN_WORKER_VERSION, vnc_port: 5901 },
    });
    expect(r.status).toBe(200);
    expect(r.body.device).toMatchObject({ viewport: [1440, 777], browser_engine: 'cloak', cloak_seed: 48213, cloak_gpu: 'Intel' });
  });

  it('hands the slot with its secrets unsealed, opens the stint and mints a token for epoch 1', async () => {
    const no = await seedSlot(1, { lastHost: 'lab' });
    const r = await claim('lab-1');
    expect(r.status).toBe(200);
    const a = r.body;
    expect(a.epoch).toBe(1);
    expect(a.account).toMatchObject({ no, uid: '61550000000001', password: 'pw-1', totp_secret: 'ABCDEFGH1', token: 'EAA-token-1' });
    expect(a.account.cookies.map((c) => c.name)).toEqual(['c_user', 'xs', 'datr']);
    expect(a.account.cookies[1]).toMatchObject({ value: 'xs-secret-1', domain: '.facebook.com', path: '/', httpOnly: true, secure: true, sameSite: 'None' });
    expect(a.proxy).toEqual({ url: 'http://proxy-user:proxy-pass@exit-1.example:10000' });
    expect(a.device).toMatchObject({ viewport: [1366, 768], locale: 'en-US' });
    expect(a).not.toHaveProperty('home_cities');
    expect(a.items.map((i) => i.name)).toEqual(['enterprise_ssd', 'server_ram']);
    expect(a.settings).toMatchObject({ lease_minutes: 30, poll_hold_seconds: 50, coordinator_url: null });
    expect(a.settings.search).toEqual({});

    const db = getTestDb();
    const [slot] = await db<Record<string, unknown>[]>`SELECT * FROM fleet_slots WHERE account_no = ${no}`;
    expect(slot).toMatchObject({ worker_id: 'lab-1', host_id: 'lab', last_host_id: 'lab', epoch: 1 });
    expect((slot.lease_expires_at as Date).getTime()).toBeGreaterThan(Date.now() + 25 * 60_000);
    const [pool] = await db<{ holder_name: string; status: string }[]>`SELECT holder_name, status FROM fb_pool_accounts WHERE no = ${no}`;
    expect(pool).toEqual({ holder_name: 'lab-1', status: 'fleet' });
    // The trigger closed the previous worker's stint and opened lab-1's, with the proxy exit (no login) stamped on it.
    const stints = await db<{ worker_id: string; ended_at: Date | null; outcome: string | null; proxy_url: string | null }[]>`
      SELECT worker_id, ended_at, outcome, proxy_url FROM fb_worker_accounts WHERE account_no = ${no} ORDER BY started_at`;
    expect(stints.map((s) => [s.worker_id, s.outcome, s.proxy_url])).toEqual([
      ['old-worker-1', 'fleet', null], ['lab-1', null, 'http://exit-1.example:10000'],
    ]);
    const [ev] = await db<{ kind: string; actor_name: string; detail: string }[]>`
      SELECT kind, actor_name, detail FROM fb_pool_events WHERE account_no = ${no}`;
    expect(ev).toEqual({ kind: 'assigned', actor_name: 'fleet host lab', detail: 'lab-1' });
    const [w] = await db<Record<string, unknown>[]>`SELECT * FROM fleet_workers WHERE worker_id = 'lab-1'`;
    expect(w).toMatchObject({ host_id: 'lab', account_no: no, epoch: 1, version: '0.14.0', vnc_port: 5901, last_heartbeat_at: null });

    // The token admits the worker; nothing secret is in it.
    const hb = await heartbeat(a.worker_token, 'HEALTHY');
    expect(hb.status).toBe(200);
    expect(hb.body).toEqual({ ok: true, directives: [] });
    const claims = JSON.parse(Buffer.from(a.worker_token.split('.')[0], 'base64url').toString());
    expect(claims).toMatchObject({ worker_id: 'lab-1', account_no: no, epoch: 1 });
  });

  it('never hands one slot to two concurrent claims', async () => {
    await seedSlot(1);
    await seedSlot(2);
    const results = await Promise.all([claim('lab-1'), claim('lab-2'), claim('other-1', OTHER_HOST_TOKEN, 'other')]);
    const won = results.filter((r) => r.status === 200);
    const lost = results.filter((r) => r.status === 409);
    expect(won).toHaveLength(2);
    expect(lost).toHaveLength(1);
    expect(lost[0].body).toEqual({ error: 'no_slot' });
    expect(new Set(won.map((r) => r.body.account.no)).size).toBe(2);
    expect(won.map((r) => r.body.epoch)).toEqual([1, 1]);
  });

  it('prefers the slot that last ran on this host, then one that ran anywhere, then the lowest account', async () => {
    const never = await seedSlot(1);
    const elsewhere = await seedSlot(2, { lastHost: 'other' });
    const here = await seedSlot(3, { lastHost: 'lab' });
    expect((await claimed('lab-1')).account.no).toBe(here);
    expect((await claimed('lab-2')).account.no).toBe(elsewhere);
    expect((await claimed('lab-3')).account.no).toBe(never);
    expect((await claim('lab-4')).status).toBe(409);
  });

  it('skips accounts that left the fleet, parked slots and live leases, and takes an expired one with the next epoch', async () => {
    await seedSlot(1, { status: 'problem' });
    const parked = await seedSlot(2);
    await getTestDb()`UPDATE fleet_slots SET lease_expires_at = 'infinity' WHERE account_no = ${parked}`;
    const live = await seedSlot(3);
    const first = await claimed('lab-1');
    expect(first.account.no).toBe(live);
    expect((await claim('lab-2')).status).toBe(409);
    await getTestDb()`UPDATE fleet_slots SET lease_expires_at = NOW() - interval '1 second' WHERE account_no = ${live}`;
    const second = await claimed('lab-2');
    expect(second.account.no).toBe(live);
    expect(second.epoch).toBe(2);
    // The first worker is fenced out everywhere.
    expect((await heartbeat(first.worker_token, 'HEALTHY')).status).toBe(409);
  });

  it('dates a worker by its first claim and keeps the date on a later one', async () => {
    const no = await seedSlot(1);
    await claimed('lab-1');
    const db = getTestDb();
    await db`UPDATE fleet_workers SET created_at = '2026-11-01T00:00:00Z' WHERE worker_id = 'lab-1'`;
    await db`UPDATE fleet_slots SET lease_expires_at = NOW() - interval '1 second' WHERE account_no = ${no}`;
    expect((await claimed('lab-1')).epoch).toBe(2);
    const [w] = await db<{ created_at: Date }[]>`SELECT created_at FROM fleet_workers WHERE worker_id = 'lab-1'`;
    expect(w.created_at.toISOString()).toBe('2026-11-01T00:00:00.000Z');
  });

  it('is host scope and checks the body', async () => {
    await seedSlot(1);
    expect((await claim('lab-1', 'nope')).status).toBe(401);
    const mismatch = await claim('lab-1', HOST_TOKEN, 'other');
    expect(mismatch.status).toBe(422);
    expect(mismatch.body.error).toBe('bad_request');
    expect((await api('POST', '/api/fleet/worker/claim', { headers: bearer(HOST_TOKEN), body: { host_id: 'lab', worker_id: 'bad id!', version: '1' } })).status).toBe(422);
    // A worker token is not a host token.
    const wt = signWorkerToken({ worker_id: 'x', account_no: 1, epoch: 0, exp: Math.floor(Date.now() / 1000) + 60 }, workerTokenKey(testEnv)!);
    expect((await claim('lab-1', wt)).status).toBe(401);
  });

  it('needs no CSRF header: the worker has no cookie to forge', async () => {
    await seedSlot(1);
    const r = await claim('lab-1', HOST_TOKEN, 'lab', { 'X-Requested-By': 'a-python-container' });
    expect(r.status).toBe(200);
  });

  it('reads a cookie the pool holds as JSON, and a storage state', () => {
    const json = JSON.stringify([{ name: 'c_user', value: '1', domain: '.facebook.com', path: '/', expires: 1.5e9, httpOnly: false, secure: true, sameSite: 'None' }]);
    expect(cookiesFromText(json)).toEqual([{ name: 'c_user', value: '1', domain: '.facebook.com', path: '/', expires: 1.5e9, httpOnly: false, secure: true, sameSite: 'None' }]);
    expect(cookiesFromText(JSON.stringify({ cookies: [{ name: 'xs', value: 'v' }], origins: [] }))).toEqual([{ name: 'xs', value: 'v', domain: '.facebook.com', path: '/' }]);
    expect(cookiesFromText('')).toEqual([]);
    expect(cookiesFromText('{not json')).toEqual([]);
    expect(cookiesFromText('{"c_user":"1","xs":"v"}').map((c) => [c.name, c.value])).toEqual([['c_user', '1'], ['xs', 'v']]);
  });

  it.each([
    ['keyed by name', (uid: string) => JSON.stringify({ c_user: uid, xs: 'xs-secret' })],
    ['cookies with no origins', (uid: string) => JSON.stringify({ cookies: [{ name: 'c_user', value: uid }, { name: 'xs', value: 'xs-secret' }] })],
  ])('claims an account whose pool cookie is JSON %s', async (_, cookie) => {
    await seedSlot(1, { cookie: cookie('61550000000001') });
    const r = await claim('lab-1');
    expect(r.status).toBe(200);
    expect((r.body as { account: { storage_state: { cookies: { name: string }[]; origins: unknown[] } } }).account.storage_state)
      .toMatchObject({ cookies: [{ name: 'c_user' }, { name: 'xs' }], origins: [] });
  });
});

describe('the worker routes with a stale epoch', () => {
  beforeEach(async () => { await resetDb(); await seedBase(); });

  it('answer 409 stale_epoch on heartbeat, next-task, events and session once the slot moved on', async () => {
    const no = await seedSlot(1);
    const old = await claimed('lab-1');
    await getTestDb()`UPDATE fleet_slots SET lease_expires_at = NOW() - interval '1 second' WHERE account_no = ${no}`;
    await claimed('lab-2');
    const stale = old.worker_token;
    const h = bearer(stale);
    for (const r of await Promise.all([
      api('POST', '/api/fleet/worker/heartbeat', { headers: h, body: { state: 'HEALTHY' } }),
      api('POST', '/api/fleet/worker/next-task', { headers: h, body: { done: null, wait: 0 } }),
      api('POST', '/api/fleet/worker/next-task', { headers: h, body: { done: { task_id: 1, result: {} }, wait: 0, take: false } }),
      api('POST', '/api/fleet/worker/events', { headers: h, body: { task_id: 1, kind: 'started' } }),
      api('PUT', '/api/fleet/worker/session', { headers: h, body: { cookies: [] } }),
    ])) {
      expect(r.status).toBe(409);
      expect(r.body).toEqual({ error: 'stale_epoch' });
    }
  });

  it('answer 409 when the slot moved on during a held poll', async () => {
    const no = await seedSlot(1);
    const old = await claimed('lab-1');
    const held = nextTask(old.worker_token, null, 2);
    await new Promise((r) => setTimeout(r, 200));
    await getTestDb()`UPDATE fleet_slots SET lease_expires_at = NOW() - interval '1 second' WHERE account_no = ${no}`;
    await claimed('lab-2');
    await addTask('houston');
    await notifyReady(getTestDb(), ['server_ram']);
    const r = await held;
    expect(r.status).toBe(409);
    // The task went to nobody stale.
    const [t] = await getTestDb()<{ state: string }[]>`SELECT state FROM fleet_tasks`;
    expect(t.state).toBe('ready');
  });
});

describe('POST /api/fleet/worker/next-task', () => {
  beforeEach(async () => { await resetDb(); await seedBase(); });

  it('hands the due task, leases it with the epoch, closes it on done and hands the next', async () => {
    const no = await seedSlot(1);
    const { worker_token: token, epoch } = await claimed('lab-1');
    const empty = await nextTask(token);
    expect(empty.body).toEqual({ task: null, retry_after: 30, reason: 'nothing_due' });

    const first = await addTask('houston');
    const second = await addTask('denver', 'enterprise_ssd', { due_at: new Date(Date.now() + 60_000).toISOString() });
    const r1 = await nextTask(token);
    expect(r1.status).toBe(200);
    expect(r1.body.task).toMatchObject({ id: first, kind: 'search', city: { slug: 'houston', name: 'Houston', radius_km: 500 }, item: 'server_ram', why: 'other' });
    expect(await taskRow(first)).toMatchObject({ state: 'leased', worker_id: 'lab-1', account_no: no, epoch });
    expect(await events(first)).toEqual(['handed']);
    // Asking again without closing it (the answer was lost) hands the same lease back.
    expect((await nextTask(token)).body.task).toMatchObject({ id: first });
    expect(await events(first)).toEqual(['handed', 'handed']);

    const result = { cards: 115, opened: 9, reviewed: 9, alerted: 1, seconds: 412 };
    const r2 = await nextTask(token, { task_id: first, result });
    // denver is not due yet.
    expect(r2.body.task).toBeNull();
    const done = await taskRow(first);
    expect(done).toMatchObject({ state: 'done', result });
    expect(done.done_at).toBeInstanceOf(Date);
    expect(await events(first)).toEqual(['handed', 'handed', 'done']);
    await getTestDb()`UPDATE fleet_tasks SET due_at = NOW() WHERE id = ${second}`;
    expect((await nextTask(token)).body.task).toMatchObject({ id: second, item: 'enterprise_ssd' });
  });

  it('orders by priority, then familiar, then due', async () => {
    const no = await seedSlot(1);
    const { worker_token: token } = await claimed('lab-1');
    // denver is familiar: this account searched it two days ago.
    await getTestDb()`
      INSERT INTO fleet_tasks (city, item, due_at, state, account_no, leased_at, done_at)
      VALUES ('denver', 'server_ram', NOW() - interval '2 days', 'done', ${no}, NOW() - interval '2 days', NOW() - interval '2 days')`;
    const other = await addTask('houston', 'server_ram', { due_at: new Date(Date.now() - 3 * 3_600_000).toISOString() });
    const familiar = await addTask('denver', 'server_ram', { due_at: new Date(Date.now() - 2 * 3_600_000).toISOString() });
    const later = await addTask('nyc', 'server_ram', { due_at: new Date(Date.now() - 3_600_000).toISOString() });
    // On denver, which is familiar already: a done manual task would otherwise make its city familiar too.
    const manual = await addTask('denver', 'enterprise_ssd', { priority: 100, reason: 'manual' });

    const order: Array<[number, string]> = [];
    let done: unknown = null;
    for (let i = 0; i < 4; i++) {
      const r = await nextTask(token, done);
      const t = r.body.task!;
      order.push([t.id, t.why]);
      done = { task_id: t.id, result: {} };
    }
    expect(order).toEqual([[manual, 'manual'], [familiar, 'familiar'], [other, 'other'], [later, 'other']]);
  });

  it('wakes a held poll within a second of a manager\u2019s search-now', async () => {
    await seedSlot(1);
    const { worker_token: token } = await claimed('lab-1');
    const manager = await loginAs(ALEX);
    const held = nextTask(token, null, 10);
    await new Promise((r) => setTimeout(r, 300));
    const asked = Date.now();
    const made = await api<{ id: number }>('POST', '/api/fleet/tasks', { token: manager.token, body: { city: 'houston', item: 'server_ram' } });
    expect(made.status).toBe(201);
    const r = await held;
    expect(Date.now() - asked).toBeLessThan(1000);
    expect(r.body.task).toMatchObject({ id: made.body.id, why: 'manual' });
  });

  it('wakes a held poll within a second of a manager adding a city, with its slug check', async () => {
    await seedSlot(1);
    const { worker_token: token } = await claimed('lab-1');
    const manager = await loginAs(ALEX);
    const held = nextTask(token, null, 10);
    await new Promise((r) => setTimeout(r, 300));
    const asked = Date.now();
    const made = await api('POST', '/api/fleet/cities', { token: manager.token, body: { slug: 'austin', name: 'Austin' } });
    expect(made.status).toBe(201);
    const r = await held;
    expect(Date.now() - asked).toBeLessThan(1000);
    expect(r.body.task).toMatchObject({ kind: 'verify-slug', city: { slug: 'austin' } });
  });

  it('a notify sent inside a transaction wakes the poll only once the task has committed', async () => {
    await seedSlot(1);
    const { worker_token: token } = await claimed('lab-1');
    const held = nextTask(token, null, 5);
    await new Promise((r) => setTimeout(r, 300));
    let id = 0;
    await getTestDb().begin(async (tx) => {
      const [t] = await tx<{ id: number }[]>`
        INSERT INTO fleet_tasks (city, item, kind, due_at, priority, state, reason)
        VALUES ('houston', 'server_ram', 'search', NOW(), 0, 'ready', 'cadence') RETURNING id::int AS id`;
      id = t.id;
      await notifyReady(tx, ['server_ram']);
      await new Promise((r) => setTimeout(r, 400));
    });
    expect((await held).body.task).toMatchObject({ id });
  });

  it('caps the hold at poll_hold_seconds and answers null after it', async () => {
    await seedSlot(1);
    await getTestDb()`INSERT INTO fleet_settings (key, value) VALUES ('poll_hold_seconds', '1')`;
    const { worker_token: token, settings } = await claimed('lab-1');
    expect(settings.poll_hold_seconds).toBe(1);
    const started = Date.now();
    const r = await nextTask(token, null, 50);
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(r.body).toEqual({ task: null, retry_after: 30, reason: 'nothing_due' });
  });

  it('answers a held poll at once when the server starts draining, and holds no new one', async () => {
    await seedSlot(1);
    const { worker_token: token } = await claimed('lab-1');
    const held = nextTask(token, null, 50);
    for (let i = 0; i < 100 && openHolds() === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(openHolds()).toBe(1);
    const started = Date.now();
    setPollsDraining(true);
    try {
      const nothing = { task: null, retry_after: 30, reason: 'nothing_due' };
      expect((await held).body).toEqual(nothing);
      expect((await nextTask(token, null, 50)).body).toEqual(nothing);
      expect(Date.now() - started).toBeLessThan(3000);
      expect(openHolds()).toBe(0);
    } finally {
      setPollsDraining(false);
    }
  });

  it('answers budget once today’s leased minutes reach budget_minutes', async () => {
    const no = await seedSlot(1);
    const { worker_token: token } = await claimed('lab-1');
    const waiting = await addTask('houston');
    // Minutes belong to the lease's Eastern date (FLEET_TZ), whenever CI runs.
    await getTestDb()`
      WITH today AS (
        SELECT date_trunc('day', NOW() AT TIME ZONE 'America/New_York') AT TIME ZONE 'America/New_York' AS start
      )
      INSERT INTO fleet_tasks (city, item, due_at, state, account_no, leased_at, lease_expires_at, done_at)
      SELECT 'denver', 'server_ram', start, 'done', ${no}, start,
             start + interval '30 minutes', start + interval '7 hours'
      FROM today`;
    const r = await nextTask(token, null, 5);
    expect(r.body).toEqual({ task: null, retry_after: 300, reason: 'budget' });
    expect((await taskRow(waiting)).state).toBe('ready');
  });

  describe('paced budget', () => {
    afterEach(() => { vi.useRealTimers(); });

    // Noon Eastern: half the 360-minute budget plus the headroom is 210 minutes.
    const atEasternNoon = () => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-15T16:00:00Z') });
    async function spent(no: number, minutes: number) {
      await getTestDb()`
        WITH today AS (
          SELECT date_trunc('day', NOW() AT TIME ZONE 'America/New_York') AT TIME ZONE 'America/New_York' AS start
        )
        INSERT INTO fleet_tasks (city, item, due_at, state, account_no, leased_at, lease_expires_at, done_at)
        SELECT 'denver', 'server_ram', start, 'done', ${no}, start, start + interval '30 minutes',
               start + make_interval(mins => ${minutes})
        FROM today`;
    }
    const pace = (percent: number) => getTestDb()`
      INSERT INTO fleet_settings (key, value) VALUES ('pace_percent', ${getTestDb().json(percent)})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;

    it('holds a paced account over its share of the day, and leaves the others to the full budget', async () => {
      const no = await seedSlot(1);
      const { worker_token: token } = await claimed('lab-1');
      const waiting = await addTask('houston');
      await spent(no, 240);
      await pace(no % 100);
      atEasternNoon();
      expect((await nextTask(token, null, 1)).body).toMatchObject({ task: { id: waiting } });
      await getTestDb()`UPDATE fleet_tasks SET state = 'ready', worker_id = NULL, account_no = NULL, leased_at = NULL, lease_expires_at = NULL, epoch = NULL WHERE id = ${waiting}`;
      await pace(no % 100 + 1);
      expect((await nextTask(token, null, 1)).body).toEqual({ task: null, retry_after: 300, reason: 'budget' });
    });

    it('lets a paced account under its share search', async () => {
      const no = await seedSlot(1);
      const { worker_token: token } = await claimed('lab-1');
      const waiting = await addTask('houston');
      await spent(no, 60);
      await pace(100);
      atEasternNoon();
      expect((await nextTask(token, null, 1)).body).toMatchObject({ task: { id: waiting } });
    });

    it('grows with the Eastern day and never passes the budget', () => {
      expect(pacedAllowance(360, 0)).toBe(30);
      expect(pacedAllowance(360, 720)).toBe(210);
      expect(pacedAllowance(360, 1439)).toBe(360);
      expect(easternMinutes(new Date('2026-07-15T16:00:00Z'))).toBe(720);
      expect(easternMinutes(new Date('2026-01-15T05:30:00Z'))).toBe(30);
      expect(isPaced(114, 15)).toBe(true);
      expect(isPaced(115, 15)).toBe(false);
      expect(isPaced(1, 0)).toBe(false);
    });
  });

  it('take:false closes done and leases nothing, even with a task due, and answers at once', async () => {
    const no = await seedSlot(1);
    const { worker_token: token } = await claimed('lab-1');
    const first = await addTask('houston');
    expect((await nextTask(token)).body.task).toMatchObject({ id: first });
    const waiting = await addTask('denver');
    const result = { cards: 3, opened: 0, reviewed: 0, alerted: 0, seconds: 5 };
    const started = Date.now();
    const r = await api<NextTaskAnswer>('POST', '/api/fleet/worker/next-task', {
      headers: bearer(token), body: { done: { task_id: first, result }, wait: 10, take: false },
    });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ task: null, reason: 'done_only' });
    expect(await taskRow(first)).toMatchObject({ state: 'done', result });
    expect(await events(first)).toEqual(['handed', 'done']);
    expect(await taskRow(waiting)).toMatchObject({ state: 'ready', worker_id: null });
    expect(await events(waiting)).toEqual([]);
    // Without done it still takes nothing; budget and quarantine are not consulted.
    await getTestDb()`UPDATE fleet_slots SET quarantined_until = NOW() + interval '1 hour' WHERE account_no = ${no}`;
    const bare = await api<NextTaskAnswer>('POST', '/api/fleet/worker/next-task', { headers: bearer(token), body: { done: null, wait: 10, take: false } });
    expect(bare.body).toEqual({ task: null, reason: 'done_only' });
    expect((await taskRow(waiting)).state).toBe('ready');
  });

  it('takes as before when take is omitted or true, and refuses a take that is not a boolean', async () => {
    await seedSlot(1);
    const { worker_token: token } = await claimed('lab-1');
    const first = await addTask('houston');
    const second = await addTask('denver');
    expect((await nextTask(token)).body.task).toMatchObject({ id: first });
    const r = await api<NextTaskAnswer>('POST', '/api/fleet/worker/next-task', {
      headers: bearer(token), body: { done: { task_id: first, result: {} }, wait: 0, take: true },
    });
    expect(r.body.task).toMatchObject({ id: second });
    const bad = await api<{ error: string; detail?: string }>('POST', '/api/fleet/worker/next-task', {
      headers: bearer(token), body: { done: { task_id: second, result: {} }, wait: 0, take: 'no' },
    });
    expect(bad.status).toBe(422);
    expect(bad.body).toEqual({ error: 'bad_request', detail: 'take' });
    expect((await taskRow(second)).state).toBe('leased');
  });

  it('hands a quarantined slot only its own probe, and a healthy worker any search or slug check', async () => {
    const quarantined = await seedSlot(1, { quarantinedUntil: new Date(Date.now() + 3_600_000).toISOString() });
    const healthy = await seedSlot(2);
    const q = await claimed('lab-1');
    const h = await claimed('lab-2');
    expect(q.account.no).toBe(quarantined);
    expect(h.account.no).toBe(healthy);
    const search = await addTask('houston');
    const verify = await addTask('boise', 'server_ram', { kind: 'verify-slug', reason: 'verify', priority: 50 });
    expect((await nextTask(q.worker_token, null, 1)).body).toEqual({ task: null, retry_after: 300, reason: 'quarantined' });
    const probe = await addTask('denver', 'server_ram', { kind: 'probe', reason: 'probe', account_no: quarantined });
    expect((await nextTask(q.worker_token)).body.task).toMatchObject({ id: probe, kind: 'probe', why: 'probe' });
    // The healthy worker never sees the probe; it takes the slug check (priority 50) then the search.
    expect((await nextTask(h.worker_token)).body.task).toMatchObject({ id: verify, kind: 'verify-slug' });
    expect((await nextTask(h.worker_token, { task_id: verify, result: {} })).body.task).toMatchObject({ id: search });
  });
});

describe('POST /api/fleet/worker/heartbeat', () => {
  beforeEach(async () => { await resetDb(); await seedBase(); });

  it('renews the slot lease, records the worker, and HEALTHY renews the task lease', async () => {
    const no = await seedSlot(1);
    const { worker_token: token } = await claimed('lab-1');
    const id = await addTask('houston');
    await nextTask(token);
    const db = getTestDb();
    await db`UPDATE fleet_slots SET lease_expires_at = NOW() + interval '1 minute' WHERE account_no = ${no}`;
    await db`UPDATE fleet_tasks SET lease_expires_at = NOW() + interval '1 minute' WHERE id = ${id}`;
    const r = await heartbeat(token, 'HEALTHY', { detail: { page: 'marketplace' }, last_search_at: '2026-10-24T12:00:00Z' });
    expect(r.status).toBe(200);
    const [slot] = await db<{ lease_expires_at: Date }[]>`SELECT lease_expires_at FROM fleet_slots WHERE account_no = ${no}`;
    expect(slot.lease_expires_at.getTime()).toBeGreaterThan(Date.now() + 25 * 60_000);
    const t = await taskRow(id);
    expect((t.lease_expires_at as Date).getTime()).toBeGreaterThan(Date.now() + 25 * 60_000);
    expect(t.state).toBe('leased');
    const [w] = await db<Record<string, unknown>[]>`SELECT * FROM fleet_workers WHERE worker_id = 'lab-1'`;
    expect(w).toMatchObject({ state: 'HEALTHY', version: '0.14.0', vnc_port: 5901, host_id: 'lab', account_no: no, detail: { page: 'marketplace', last_search_at: '2026-10-24T12:00:00Z' } });
    expect(w.last_heartbeat_at).toBeInstanceOf(Date);
  });

  it('releases the task on a parked state, and keeps and renews it on DEGRADED, capped by task_max_minutes', async () => {
    await seedSlot(1);
    const { worker_token: token } = await claimed('lab-1');
    const id = await addTask('houston');
    await nextTask(token);
    // A lease about to lapse: a DEGRADED heartbeat renews it, as HEALTHY does.
    await getTestDb()`UPDATE fleet_tasks SET lease_expires_at = NOW() + interval '1 minute' WHERE id = ${id}`;
    expect((await heartbeat(token, 'DEGRADED')).status).toBe(200);
    expect(await taskRow(id)).toMatchObject({ state: 'leased', worker_id: 'lab-1' });
    const [renewed] = await getTestDb()<{ minutes: number }[]>`
      SELECT (EXTRACT(EPOCH FROM lease_expires_at - NOW()) / 60)::float8 AS minutes FROM fleet_tasks WHERE id = ${id}`;
    expect(renewed.minutes).toBeGreaterThan(25);
    expect(await events(id)).toEqual(['handed']);
    // Never past task_max_minutes (45) from the lease.
    await getTestDb()`UPDATE fleet_tasks SET leased_at = NOW() - interval '40 minutes' WHERE id = ${id}`;
    await heartbeat(token, 'DEGRADED');
    const [capped] = await getTestDb()<{ minutes: number }[]>`
      SELECT (EXTRACT(EPOCH FROM lease_expires_at - NOW()) / 60)::float8 AS minutes FROM fleet_tasks WHERE id = ${id}`;
    expect(capped.minutes).toBeLessThanOrEqual(5.01);
    expect(capped.minutes).toBeGreaterThan(4);

    expect((await heartbeat(token, 'CHALLENGE_CHECKPOINT')).status).toBe(200);
    const t = await taskRow(id);
    expect(t).toMatchObject({ state: 'ready', worker_id: null, account_no: null, epoch: null, leased_at: null, lease_expires_at: null });
    expect((t.due_at as Date).getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    expect(await events(id)).toEqual(['handed', 'released']);
    const [ev] = await getTestDb()<{ detail: unknown; worker_id: string }[]>`SELECT detail, worker_id FROM fleet_task_events WHERE task_id = ${id} AND kind = 'released'`;
    expect(ev).toEqual({ detail: { reason: 'CHALLENGE_CHECKPOINT' }, worker_id: 'lab-1' });
    // The slot's lease still renews: the account stays with this worker until a human acts.
    const [w] = await getTestDb()<{ state: string }[]>`SELECT state FROM fleet_workers WHERE worker_id = 'lab-1'`;
    expect(w.state).toBe('CHALLENGE_CHECKPOINT');
  });

  it('refuses a body without a state', async () => {
    await seedSlot(1);
    const { worker_token: token } = await claimed('lab-1');
    expect((await api('POST', '/api/fleet/worker/heartbeat', { headers: bearer(token), body: {} })).status).toBe(422);
  });
});

describe('POST /api/fleet/slots/:no/retire', () => {
  beforeEach(async () => { await resetDb(); await seedBase(); });

  it('retires a parked worker’s account, drops its slot and frees the worker for the next account', async () => {
    const lost = await seedSlot(1);
    const spare = await seedSlot(2);
    const { worker_token: token } = await claimed('lab-1');
    const id = await addTask('houston');
    await nextTask(token);
    const probe = await addTask('denver', 'server_ram', { kind: 'probe', account_no: lost });
    expect((await heartbeat(token, 'SESSION_EXPIRED')).status).toBe(200);

    const { token: manager } = await loginAs(ALEX);
    const r = await api<{ ok: boolean; account_no: number; worker_id: string }>('POST', `/api/fleet/slots/${lost}/retire`, { token: manager, body: {} });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, account_no: lost, worker_id: 'lab-1' });

    const db = getTestDb();
    const [a] = await db<{ status: string; holder_name: string | null }[]>`SELECT status, holder_name FROM fb_pool_accounts WHERE no = ${lost}`;
    expect(a).toEqual({ status: 'retired', holder_name: null });
    expect(await db`SELECT 1 FROM fleet_slots WHERE account_no = ${lost}`).toHaveLength(0);
    expect(await taskRow(id)).toMatchObject({ state: 'ready', worker_id: null });
    expect(await taskRow(probe)).toMatchObject({ state: 'cancelled' });
    const ev = await db<{ status: string; detail: string }[]>`
      SELECT status, detail FROM fb_pool_events WHERE account_no = ${lost} AND kind = 'retired'`;
    expect(ev).toEqual([{ status: 'retired', detail: 'retired from the ERP fleet' }]);

    // The worker is refused and exits; the container its host starts next takes the spare.
    expect((await heartbeat(token, 'SESSION_EXPIRED')).status).toBe(409);
    const next = await claimed('lab-1');
    expect(next.account.no).toBe(spare);

    expect((await api('POST', '/api/fleet/slots/999/retire', { token: manager, body: {} })).status).toBe(404);
    const { token: purchaser } = await loginAs(MARCUS);
    expect((await api('POST', `/api/fleet/slots/${spare}/retire`, { token: purchaser, body: {} })).status).toBe(403);
  });

  it('refuses a healthy, silent or operator-parked worker’s account until a manager parks it', async () => {
    const no = await seedSlot(1);
    const { worker_token: token } = await claimed('lab-1');
    const { token: manager } = await loginAs(ALEX);
    const retire = () => api<{ error: string }>('POST', `/api/fleet/slots/${no}/retire`, { token: manager, body: {} });
    expect((await heartbeat(token, 'HEALTHY')).status).toBe(200);
    expect(await retire()).toMatchObject({ status: 409, body: { error: 'not_lost' } });
    expect((await heartbeat(token, 'DEAD', { detail: { operator: true } })).status).toBe(200);
    expect(await retire()).toMatchObject({ status: 409, body: { error: 'not_lost' } });
    expect((await api('POST', `/api/fleet/slots/${no}/park`, { token: manager, body: {} })).status).toBe(200);
    expect((await retire()).status).toBe(200);
  });

  it('frees what the slot held when the pool had already taken the account out of the fleet', async () => {
    const no = await seedSlot(1);
    const { worker_token: token } = await claimed('lab-1');
    const id = await addTask('houston');
    await nextTask(token);
    const db = getTestDb();
    // The alive check marks it a problem straight in the table; the worker still holds its task.
    await db`UPDATE fb_pool_accounts SET status = 'problem' WHERE no = ${no}`;
    await db`UPDATE fleet_tasks SET state = 'leased', worker_id = 'lab-1', account_no = ${no}, leased_at = NOW(), lease_expires_at = NOW() + interval '10 minutes' WHERE id = ${id}`;
    const { token: manager } = await loginAs(ALEX);
    expect((await api('POST', `/api/fleet/slots/${no}/retire`, { token: manager, body: {} })).status).toBe(200);
    expect(await taskRow(id)).toMatchObject({ state: 'ready', worker_id: null });
    expect(await db`SELECT 1 FROM fleet_slots WHERE account_no = ${no}`).toHaveLength(0);
    // Retiring it again from the pool page writes no second event.
    expect((await api('POST', `/api/facebook-pool/${no}/retire`, { token: manager })).status).toBe(200);
    expect(await db`SELECT 1 FROM fb_pool_events WHERE account_no = ${no} AND kind = 'retired'`).toHaveLength(1);
  });

  it('drops the slot when the pool page retires the account', async () => {
    const no = await seedSlot(1);
    await claimed('lab-1');
    const { token: manager } = await loginAs(ALEX);
    expect((await api('POST', `/api/facebook-pool/${no}/retire`, { token: manager })).status).toBe(200);
    expect(await getTestDb()`SELECT 1 FROM fleet_slots WHERE account_no = ${no}`).toHaveLength(0);
  });
});

describe('POST /api/fleet/worker/events', () => {
  beforeEach(async () => { await resetDb(); await seedBase(); });

  it('appends to the task’s log, stamps started_at, and refuses another worker’s task', async () => {
    await seedSlot(1);
    await seedSlot(2);
    const a = await claimed('lab-1');
    const b = await claimed('lab-2');
    const id = await addTask('houston');
    expect((await nextTask(a.worker_token)).body.task).toMatchObject({ id });
    const post = (token: string, body: unknown) => api('POST', '/api/fleet/worker/events', { headers: bearer(token), body });
    expect((await post(a.worker_token, { task_id: id, kind: 'started' })).status).toBe(200);
    expect((await post(a.worker_token, { task_id: id, kind: 'searched', detail: { phrase: 'server ram', cards: 60 } })).status).toBe(200);
    expect((await post(b.worker_token, { task_id: id, kind: 'started' })).status).toBe(404);
    expect((await post(a.worker_token, { task_id: id, kind: 'handed' })).status).toBe(422);
    expect((await post(a.worker_token, { task_id: 9999, kind: 'started' })).status).toBe(404);
    expect(await events(id)).toEqual(['handed', 'started', 'searched']);
    expect((await taskRow(id)).started_at).toBeInstanceOf(Date);
  });

  it('a verify-slug result enables the city when the label matches, and leaves it disabled otherwise', async () => {
    await seedSlot(1);
    const { worker_token: token } = await claimed('lab-1');
    const post = (body: unknown) => api('POST', '/api/fleet/worker/events', { headers: bearer(token), body });
    const city = async (slug: string) => (await getTestDb()<Record<string, unknown>[]>`SELECT * FROM fleet_cities WHERE slug = ${slug}`)[0];

    const miss = await addTask('boise', 'server_ram', { kind: 'verify-slug', reason: 'verify', priority: 50 });
    expect((await nextTask(token)).body.task).toMatchObject({ id: miss });
    expect((await post({ task_id: miss, kind: 'finished', detail: { location: 'Boston, MA', matches: false } })).status).toBe(200);
    expect(await city('boise')).toMatchObject({ enabled: false, verified_as: 'Boston, MA' });
    expect((await city('boise')).verified_at).toBeInstanceOf(Date);

    await nextTask(token, { task_id: miss, result: {} });
    const hit = await addTask('boise', 'server_ram', { kind: 'verify-slug', reason: 'verify', priority: 50 });
    expect((await nextTask(token)).body.task).toMatchObject({ id: hit });
    expect((await post({ task_id: hit, kind: 'finished', detail: { location: 'Boise, Idaho', matches: true } })).status).toBe(200);
    expect(await city('boise')).toMatchObject({ enabled: true, verified_as: 'Boise, Idaho', disabled_at: null });
  });
});

describe('PUT /api/fleet/worker/session', () => {
  beforeEach(async () => { await resetDb(); await seedBase(); });

  it('preserves local storage, IndexedDB and partitioned cookies through save and claim, including older clients', async () => {
    const no = await seedSlot(1);
    const first = await claimed('lab-1');
    const cookies: FleetCookie[] = [...first.account.cookies, {
      name: 'embedded', value: 'made-up', domain: '.example.com', path: '/',
      secure: true, sameSite: 'None', partitionKey: 'https://www.facebook.com',
    }];
    const origins = [{
      origin: 'https://www.facebook.com', localStorage: [{ name: 'device', value: 'made-up-device' }],
      indexedDB: [{ name: 'client', version: 1, stores: [{ name: 'keys', keyPath: 'id', autoIncrement: false,
        indexes: [], records: [{ value: { id: 'device', data: { buffer: 'AQID', type: 'Uint8Array' } } }] }] }],
    }, { origin: 'https://www.fbsbx.com', localStorage: [] }];
    const state = { cookies, origins };
    const put = (token: string, body: unknown) => api('PUT', '/api/fleet/worker/session', { headers: bearer(token), body });
    expect((await put(first.worker_token, { cookies, storage_state: state })).status).toBe(200);
    const stored = async () => unseal((await getTestDb()<{ cookie_enc: string }[]>`
      SELECT cookie_enc FROM fb_pool_accounts WHERE no = ${no}`)[0].cookie_enc, key());
    expect(JSON.parse(await stored())).toEqual(state);
    expect(cookieUid(await stored())).toBe(first.account.uid);
    expect(cookieValue(await stored(), 'embedded')).toBe('made-up');
    await getTestDb()`UPDATE fleet_slots SET lease_expires_at = NOW() - interval '1 second' WHERE account_no = ${no}`;
    const next = await claimed('lab-2');
    expect(next.account.storage_state).toEqual(state);
    expect(next.account.cookies).toEqual(cookies);
    const refreshed = cookies.map((c) => c.name === 'xs' ? { ...c, value: 'refreshed-xs' } : c);
    expect((await put(next.worker_token, { cookies: refreshed })).status).toBe(200);
    expect(JSON.parse(await stored())).toEqual({ cookies: refreshed, origins });

    for (const invalid of [
      { cookies: refreshed, origins: null },
      { cookies: refreshed, origins: [{ origin: 'https://www.facebook.com', localStorage: [{}] }] },
      { cookies: refreshed, origins: [{ origin: 'file:///tmp/session', localStorage: [] }] },
      { cookies: refreshed, origins: [{ origin: 'https://www.facebook.com', localStorage: [], indexedDB: ['invalid'] }] },
      { cookies: [], origins },
    ]) expect((await put(next.worker_token, { cookies: refreshed, storage_state: invalid })).status).toBe(422);
    expect(JSON.parse(await stored())).toEqual({ cookies: refreshed, origins });
    const foreign = refreshed.map((c) => c.name === 'c_user' ? { ...c, value: '999999999999999' } : c);
    expect((await put(next.worker_token, { cookies: foreign, storage_state: { cookies: foreign, origins } })).status).toBe(422);
    expect(JSON.parse(await stored())).toEqual({ cookies: refreshed, origins });
    expect((await put(next.worker_token, { cookies: [], clear: true })).status).toBe(200);
    expect((await getTestDb()`SELECT cookie_enc FROM fb_pool_accounts WHERE no = ${no}`)[0].cookie_enc).toBeNull();
  });

  it('reseals the cookies and token into the pool row and stamps cookie_at', async () => {
    const no = await seedSlot(1, { uid: '61550000000099' });
    const { worker_token: token } = await claimed('lab-1');
    const cookies: FleetCookie[] = [
      { name: 'c_user', value: '61550000000099', domain: '.facebook.com', path: '/', expires: 1_800_000_000, httpOnly: false, secure: true, sameSite: 'None' },
      { name: 'xs', value: 'new-xs', domain: '.facebook.com', path: '/', httpOnly: true, secure: true, sameSite: 'None' },
    ];
    const r = await api('PUT', '/api/fleet/worker/session', { headers: bearer(token), body: { cookies, token: 'EAA-new' } });
    expect(r.status).toBe(200);
    const [row] = await getTestDb()<{ cookie_enc: string; cookie_uid: string; cookie_at: Date; cookie_by: string; token_enc: string }[]>`
      SELECT cookie_enc, cookie_uid, cookie_at, cookie_by, token_enc FROM fb_pool_accounts WHERE no = ${no}`;
    expect(JSON.parse(unseal(row.cookie_enc, key()))).toEqual(cookies);
    expect(row.cookie_uid).toBe('61550000000099');
    expect(row.cookie_at).toBeInstanceOf(Date);
    expect(row.cookie_by).toBe('lab-1');
    expect(unseal(row.token_enc, key())).toBe('EAA-new');
    // The next claim hands back exactly what was stored.
    await getTestDb()`UPDATE fleet_slots SET lease_expires_at = NOW() - interval '1 second' WHERE account_no = ${no}`;
    const again = await claimed('lab-2');
    expect(again.account.cookies).toEqual(cookies);
    expect(again.account.token).toBe('EAA-new');
    // Leaving `token` out keeps it; null clears it.
    expect((await api('PUT', '/api/fleet/worker/session', { headers: bearer(again.worker_token), body: { cookies } })).status).toBe(200);
    expect((await getTestDb()<{ token_enc: string | null }[]>`SELECT token_enc FROM fb_pool_accounts WHERE no = ${no}`)[0].token_enc).not.toBeNull();
    expect((await api('PUT', '/api/fleet/worker/session', { headers: bearer(again.worker_token), body: { cookies, token: null } })).status).toBe(200);
    expect((await getTestDb()<{ token_enc: string | null }[]>`SELECT token_enc FROM fb_pool_accounts WHERE no = ${no}`)[0].token_enc).toBeNull();
    expect((await api('PUT', '/api/fleet/worker/session', { headers: bearer(again.worker_token), body: { cookies: 'nope' } })).status).toBe(422);
  });

  it('saves the view of the session beside it', async () => {
    const no = await seedSlot(1);
    const w = await claimed('lab-1');
    const cookies = w.account.cookies;
    const origins = [{
      origin: 'https://www.facebook.com', localStorage: [{ name: 'device', value: 'made-up-device' }],
      indexedDB: [{ name: 'client', version: 1, stores: [] }],
    }, { origin: 'https://www.fbsbx.com', localStorage: [] }];
    const put = (body: unknown) => api('PUT', '/api/fleet/worker/session', { headers: bearer(w.worker_token), body });
    const row = async () => (await getTestDb()<{ cookie_enc: string | null; cookie_view_enc: string | null }[]>`
      SELECT cookie_enc, cookie_view_enc FROM fb_pool_accounts WHERE no = ${no}`)[0];
    expect((await put({ cookies, storage_state: { cookies, origins } })).status).toBe(200);
    const view = JSON.parse(unseal((await row()).cookie_view_enc!, key())) as { v: string; cookies: number; origins: number };
    expect(JSON.parse(view.v)).toEqual(cookies);
    expect(view).toMatchObject({ cookies: cookies.length, origins: 2 });
    expect(view.v).not.toContain('indexedDB');
    expect(view.v).not.toContain('made-up-device');
    // What the worker gets back is the whole state, as before.
    expect(JSON.parse(unseal((await row()).cookie_enc!, key()))).toEqual({ cookies, origins });

    // A save on the cookies-only protocol keeps the stored site storage, and the view says so.
    const refreshed = cookies.map((c) => c.name === 'xs' ? { ...c, value: 'refreshed-xs' } : c);
    expect((await put({ cookies: refreshed })).status).toBe(200);
    const next = JSON.parse(unseal((await row()).cookie_view_enc!, key())) as { v: string; origins: number };
    expect(JSON.parse(next.v)).toEqual(refreshed);
    expect(next.origins).toBe(2);

    expect((await put({ cookies: [], clear: true })).status).toBe(200);
    expect(await row()).toEqual({ cookie_enc: null, cookie_view_enc: null });
  });
});

describe('fleet recovery regressions', () => {
  beforeEach(async () => { await resetDb(); await seedBase(); });

  it('retries a claim without taking another slot or advancing the epoch', async () => {
    await seedSlot(1); await seedSlot(2);
    const request = () => api<ClaimAnswer>('POST', '/api/fleet/worker/claim', {
      headers: bearer(HOST_TOKEN), body: { host_id: 'lab', worker_id: 'lab-1', version: 'test', claim_id: 'same-boot' },
    });
    const first = await request(); const again = await request();
    expect(again.body.account.no).toBe(first.body.account.no);
    expect(again.body.epoch).toBe(first.body.epoch);
    expect((await getTestDb()`SELECT * FROM fleet_slots WHERE worker_id = 'lab-1'`).length).toBe(1);
  });

  it.each(['available', 'problem', 'retired'])('fences every worker surface when the pool becomes %s', async status => {
    const no = await seedSlot(1);
    const w = await claimed('lab-1');
    await addTask('denver');
    const taken = await nextTask(w.worker_token);
    await getTestDb()`UPDATE fb_pool_accounts SET status = ${status}, holder_name = NULL WHERE no = ${no}`;
    expect((await heartbeat(w.worker_token, 'HEALTHY')).status).toBe(409);
    expect((await nextTask(w.worker_token)).status).toBe(409);
    expect((await api('POST', '/api/fleet/worker/events', { headers: bearer(w.worker_token), body: { task_id: taken.body.task!.id, kind: 'finished' } })).status).toBe(409);
    expect((await api('PUT', '/api/fleet/worker/session', { headers: bearer(w.worker_token), body: { cookies: [] } })).status).toBe(409);
    await getTestDb()`UPDATE fb_pool_accounts SET status = 'fleet', holder_name = 'lab-1' WHERE no = ${no}`;
    expect((await heartbeat(w.worker_token, 'HEALTHY')).status).toBe(409);
  });

  it('rejects a session write admitted before a concurrent pool edit commits', async () => {
    const no = await seedSlot(1); const w = await claimed('lab-1');
    const db = getTestDb();
    let write: Promise<unknown>;
    await db.begin(async tx => {
      await tx`SELECT no FROM fb_pool_accounts WHERE no = ${no} FOR NO KEY UPDATE`;
      write = api('PUT', '/api/fleet/worker/session', { headers: bearer(w.worker_token), body: { cookies: [], clear: true } });
      await new Promise(resolve => setTimeout(resolve, 100));
      await tx`UPDATE fb_pool_accounts SET status = 'available', holder_name = NULL WHERE no = ${no}`;
    });
    expect(await write!).toMatchObject({ status: 409 });
    const [account] = await db`SELECT cookie_enc FROM fb_pool_accounts WHERE no = ${no}`;
    expect(account.cookie_enc).not.toBeNull();
  });

  it('renews a nearly expired token without changing account or epoch and refuses expiry', async () => {
    await seedSlot(1); const w = await claimed('lab-1');
    const token = signWorkerToken({ worker_id: 'lab-1', account_no: w.account.no, epoch: w.epoch, exp: Math.floor(Date.now() / 1000) + 60 }, workerTokenKey(testEnv)!);
    const r = await api<{ worker_token: string; token_expires_at: number }>('POST', '/api/fleet/worker/heartbeat', { headers: bearer(token), body: { state: 'HEALTHY' } });
    expect(r.body.token_expires_at).toBeGreaterThan(Date.now() / 1000 + 6 * 86400);
    expect((await heartbeat(r.body.worker_token, 'HEALTHY')).status).toBe(200);
    const expired = signWorkerToken({ worker_id: 'lab-1', account_no: w.account.no, epoch: w.epoch, exp: 1 }, workerTokenKey(testEnv)!);
    expect((await heartbeat(expired, 'HEALTHY')).status).toBe(401);
    expect((await getTestDb()`SELECT epoch FROM fleet_slots`)[0].epoch).toBe(w.epoch);
  });

  it('retains released minutes exactly once and splits a closed attempt at Eastern midnight', async () => {
    const no = await seedSlot(1); const w = await claimed('lab-1');
    const id = await addTask('denver'); await nextTask(w.worker_token);
    await getTestDb()`UPDATE fleet_tasks SET leased_at = NOW() - interval '10 minutes' WHERE id = ${id}`;
    await heartbeat(w.worker_token, 'CHECKPOINT'); await heartbeat(w.worker_token, 'CHECKPOINT');
    const [used] = await getTestDb()`SELECT SUM(minutes)::float8 AS minutes FROM fleet_minutes WHERE account_no = ${no}`;
    expect(used.minutes).toBeGreaterThanOrEqual(10);
    expect(used.minutes).toBeLessThan(10.2);
    await getTestDb()`INSERT INTO fleet_tasks (city, item, state, due_at, account_no, leased_at, done_at)
      VALUES ('nyc', 'server_ram', 'done', '2026-01-02T04:50Z', ${no}, '2026-01-02T04:50Z', '2026-01-02T05:10Z')`;
    const days = await getTestDb()`SELECT minutes::float8 AS minutes FROM fleet_minutes WHERE account_no = ${no} AND day IN ('2026-01-01','2026-01-02') ORDER BY day`;
    expect(days.map(d => d.minutes)).toEqual([10, 10]);
  });

  it.each(['remove', 'override'])('does not let a late slug verdict undo a manager %s', async action => {
    await seedSlot(1); const w = await claimed('lab-1');
    const id = await addTask('boise', 'server_ram', { kind: 'verify-slug' }); await nextTask(w.worker_token);
    const { token } = await loginAs(ALEX);
    if (action === 'remove') await api('DELETE', '/api/fleet/cities/boise', { token });
    else await api('PUT', '/api/fleet/cities/boise', { token, body: { override_verify: true } });
    await api('POST', '/api/fleet/worker/events', { headers: bearer(w.worker_token), body: { task_id: id, kind: 'finished', detail: { matches: action === 'remove', location: 'Wrong' } } });
    const [city] = await getTestDb()`SELECT enabled, disabled_at, verified_as FROM fleet_cities WHERE slug = 'boise'`;
    expect(city.enabled).toBe(action === 'override');
    if (action === 'remove') expect(city.disabled_at).not.toBeNull();
    else expect(city.verified_as).toBe('override');
  });
});


describe('long-running worker recovery', () => {
  beforeEach(async () => { await resetDb(); await seedBase(); });
  it('renews across fourteen simulated days without changing the slot epoch', async () => {
    await seedSlot(1); const w = await claimed('lab-1');
    let token = w.worker_token;
    const start = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (let halfDay = 1; halfDay <= 28; halfDay++) {
        vi.setSystemTime(start + halfDay * 12 * 3600000);
        const r = await api<{ worker_token?: string }>('POST', '/api/fleet/worker/heartbeat', { headers: bearer(token), body: { state: 'HEALTHY' } });
        expect(r.status).toBe(200);
        token = r.body.worker_token ?? token;
      }
      expect(token).not.toBe(w.worker_token);
      expect((await getTestDb()`SELECT epoch FROM fleet_slots`)[0].epoch).toBe(w.epoch);
    } finally { vi.useRealTimers(); }
  });

  it('a positive probe releases quarantine and does not create another normal search completion', async () => {
    const no = await seedSlot(1); const w = await claimed('lab-1');
    const db = getTestDb();
    await db`UPDATE fleet_slots SET quarantined_until = NOW() + interval '2 days' WHERE account_no = ${no}`;
    const probe = await addTask('denver', 'server_ram', { kind: 'probe', account_no: no });
    expect((await nextTask(w.worker_token)).body.task!.kind).toBe('probe');
    await api('POST', '/api/fleet/worker/next-task', { headers: bearer(w.worker_token), body: { take: false, done: { task_id: probe, result: { cards: 30, seconds: 10 } } } });
    const [slot] = await db`SELECT quarantined_until, quarantine_reset_at FROM fleet_slots WHERE account_no = ${no}`;
    expect(slot.quarantined_until).toBeNull(); expect(slot.quarantine_reset_at).not.toBeNull();
    expect((await db`SELECT * FROM fleet_tasks WHERE kind = 'search' AND state = 'done'`)).toHaveLength(0);
  });
});

describe('claim identity races', () => {
  beforeEach(async () => { await resetDb(); await seedBase(); });
  it('serializes simultaneous retries of one boot even with spare accounts', async () => {
    await seedSlot(1); await seedSlot(2);
    const request = (claim_id: string) => api<ClaimAnswer>('POST', '/api/fleet/worker/claim', { headers: bearer(HOST_TOKEN), body: { host_id: 'lab', worker_id: 'lab-1', version: 'test', claim_id } });
    const [a, b] = await Promise.all([request('one-boot'), request('one-boot')]);
    expect(a.status).toBe(200); expect(b.status).toBe(200);
    expect(b.body.account.no).toBe(a.body.account.no); expect(b.body.epoch).toBe(a.body.epoch);
    expect((await request('different-boot')).status).toBe(409);
  });
});

describe('deleted pool accounts', () => {
  beforeEach(async () => { await resetDb(); await seedBase(); });
  it('immediately releases the deleted account’s task and fences its token', async () => {
    const no = await seedSlot(1); const w = await claimed('lab-1');
    const id = await addTask('denver'); await nextTask(w.worker_token);
    await getTestDb()`DELETE FROM fb_pool_accounts WHERE no = ${no}`;
    expect((await nextTask(w.worker_token)).status).toBe(409);
    expect(await taskRow(id)).toMatchObject({ state: 'ready', worker_id: null });
    expect(await events(id)).toContain('released');
  });
});

describe('claim-core review fixes', () => {
  beforeEach(async () => { await resetDb(); await seedBase(); });

  const prodKeys = () => ({ NODE_ENV: 'production', FLEET_WORKER_TOKEN_KEY: workerTokenKey(testEnv)!.toString('hex'), FB_POOL_KEY: key().toString('hex') });

  it('answers 503 unavailable, not 401, when the ERP is missing a key of its own', async () => {
    await seedSlot(1);
    const body = { host_id: 'lab', worker_id: 'lab-1', version: 'test' };
    const noPool = await api('POST', '/api/fleet/worker/claim', { headers: bearer(HOST_TOKEN), body, env: { ...prodKeys(), FB_POOL_KEY: undefined } });
    expect(noPool).toMatchObject({ status: 503, body: { error: 'unavailable', detail: 'FB_POOL_KEY is not set' } });
    const noToken = await api('POST', '/api/fleet/worker/claim', { headers: bearer(HOST_TOKEN), body, env: { ...prodKeys(), FLEET_WORKER_TOKEN_KEY: undefined } });
    expect(noToken).toMatchObject({ status: 503, body: { error: 'unavailable', detail: 'FLEET_WORKER_TOKEN_KEY is not set' } });
    const w = await claimed('lab-1');
    const session = await api('PUT', '/api/fleet/worker/session', {
      headers: bearer(w.worker_token), body: { cookies: [], clear: true }, env: { ...prodKeys(), FB_POOL_KEY: undefined },
    });
    expect(session).toMatchObject({ status: 503, body: { error: 'unavailable', detail: 'FB_POOL_KEY is not set' } });
  });

  it('re-signs a token from the previous key on the next heartbeat', async () => {
    await seedSlot(1);
    const w = await claimed('lab-1');
    const fresh = '1f'.repeat(32);
    const env = { FLEET_WORKER_TOKEN_KEY: fresh, FLEET_WORKER_TOKEN_KEY_PREVIOUS: workerTokenKey(testEnv)!.toString('hex') };
    const r = await api<{ worker_token?: string }>('POST', '/api/fleet/worker/heartbeat', { headers: bearer(w.worker_token), body: { state: 'HEALTHY' }, env });
    expect(r.status).toBe(200);
    expect(r.body.worker_token).toBeTruthy();
    const again = await api<{ worker_token?: string }>('POST', '/api/fleet/worker/heartbeat', {
      headers: bearer(r.body.worker_token!), body: { state: 'HEALTHY' }, env: { FLEET_WORKER_TOKEN_KEY: fresh },
    });
    expect(again.status).toBe(200);
    expect(again.body.worker_token).toBeUndefined();
  });

  it('claims only for the host’s own <host_id>-<n> workers', async () => {
    await seedSlot(1);
    expect((await claim('other-1')).body).toMatchObject({ error: 'bad_request' });
    expect((await claim('other-1')).status).toBe(422);
    expect((await claim('lab-x')).status).toBe(422);
    expect((await claim('lab')).status).toBe(422);
    expect((await claim('lab-1')).status).toBe(200);
  });

  it('takes no verdict from a slug check that errored, stopped or never said', async () => {
    await seedSlot(1); const w = await claimed('lab-1');
    const id = await addTask('boise', 'server_ram', { kind: 'verify-slug', reason: 'verify', priority: 50 });
    await nextTask(w.worker_token);
    const post = (body: Record<string, unknown>) => api('POST', '/api/fleet/worker/events', { headers: bearer(w.worker_token), body: { task_id: id, ...body } });
    const city = async () => (await getTestDb()`SELECT verified_at, enabled FROM fleet_cities WHERE slug = 'boise'`)[0];
    expect((await post({ kind: 'finished', detail: { matches: false, location: null, error: 'TimeoutError: goto' } })).status).toBe(200);
    expect(await city()).toEqual({ verified_at: null, enabled: false });
    expect((await post({ kind: 'stopped', detail: { matches: true } })).status).toBe(200);
    expect(await city()).toEqual({ verified_at: null, enabled: false });
    // The 0.14.4 worker's shape for a wall or a login page: stopped, no matches.
    expect((await post({ kind: 'stopped', detail: { verdict: false, wall: 'login' } })).status).toBe(200);
    expect(await city()).toEqual({ verified_at: null, enabled: false });
    expect((await post({ kind: 'finished', detail: { matches: true, wall: 'checkpoint' } })).status).toBe(200);
    expect(await city()).toEqual({ verified_at: null, enabled: false });
    expect((await post({ kind: 'finished', detail: { location: 'Boise, Idaho' } })).status).toBe(200);
    expect(await city()).toEqual({ verified_at: null, enabled: false });
    expect((await post({ kind: 'finished', detail: { location: 'Boise, Idaho', matches: true } })).status).toBe(200);
    expect((await city()).enabled).toBe(true);
  });

  it('never leases a second task to an epoch that still holds one', async () => {
    const no = await seedSlot(1); const w = await claimed('lab-1');
    const first = await addTask('houston'); await addTask('denver');
    expect((await nextTask(w.worker_token)).body.task!.id).toBe(first);
    expect((await nextTask(w.worker_token)).body.task!.id).toBe(first);
    const leased = await getTestDb()`SELECT id FROM fleet_tasks WHERE state = 'leased' AND account_no = ${no}`;
    expect(leased).toHaveLength(1);
  });

  it('picks while another transaction holds the release row', async () => {
    await seedSlot(1); const w = await claimed('lab-1');
    await getTestDb()`INSERT INTO fleet_settings (key, value) VALUES ('release', ${getTestDb().json({ image: 'x', version: '1', state: 'done', started_at: new Date().toISOString(), finished_at: null, upgraded: [], skipped: [], current: null, failure: null })})`;
    await addTask('houston');
    let answer: unknown;
    await getTestDb().begin(async (tx) => {
      await tx`SELECT value FROM fleet_settings WHERE key = 'release' FOR UPDATE`;
      answer = await Promise.race([nextTask(w.worker_token), new Promise((r) => setTimeout(() => r('blocked'), 3000))]);
    });
    expect(answer).toMatchObject({ status: 200, body: { task: { city: { slug: 'houston' } } } });
  });

  it('drains the worker a roll replaces, not its replacement on a later epoch', async () => {
    await seedSlot(1); const w = await claimed('lab-1');
    await addTask('houston');
    const roll = (epoch: number) => getTestDb()`INSERT INTO fleet_settings (key, value) VALUES ('release', ${getTestDb().json({
      image: 'x', version: '1', state: 'rolling', started_at: new Date().toISOString(), finished_at: null, upgraded: [], skipped: [],
      current: { worker_id: 'lab-1', host_id: 'lab', started_at: new Date().toISOString(), pre_state: 'HEALTHY', epoch }, failure: null })})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    await roll(w.epoch);
    expect((await nextTask(w.worker_token)).body).toEqual({ task: null, reason: 'draining', retry_after: 30 });
    await roll(w.epoch - 1);
    expect((await nextTask(w.worker_token)).body.task).toMatchObject({ city: { slug: 'houston' } });
  });

  it('keeps holding after a wake that found nothing, and takes a task that comes later in the hold', async () => {
    await seedSlot(1); const w = await claimed('lab-1');
    const started = Date.now();
    const held = nextTask(w.worker_token, null, 4);
    await new Promise((r) => setTimeout(r, 400));
    await notifyReady(getTestDb(), ['server_ram']);
    await new Promise((r) => setTimeout(r, 400));
    const id = await addTask('houston');
    await notifyReady(getTestDb(), ['server_ram']);
    const r = await held;
    expect(r.body.task?.id).toBe(id);
    expect(Date.now() - started).toBeLessThan(3500);
  });

  it('refuses a session upload that is empty, lacks a Facebook session or names another account, unless clear', async () => {
    const no = await seedSlot(1, { uid: '61550000000077' }); const w = await claimed('lab-1');
    const put = (body: Record<string, unknown>) => api<{ detail?: string }>('PUT', '/api/fleet/worker/session', { headers: bearer(w.worker_token), body });
    const cookie = (name: string, value: string): FleetCookie => ({ name, value, domain: '.facebook.com', path: '/' });
    const stored = async () => (await getTestDb()<{ cookie_enc: string | null }[]>`SELECT cookie_enc FROM fb_pool_accounts WHERE no = ${no}`)[0].cookie_enc;
    const before = await stored();
    expect((await put({ cookies: [] })).status).toBe(422);
    expect((await put({ cookies: [cookie('datr', 'd')] })).status).toBe(422);
    expect((await put({ cookies: [cookie('c_user', '61550000000077')] })).status).toBe(422);
    const foreign = await put({ cookies: [cookie('c_user', '99999'), cookie('xs', 'x')] });
    expect(foreign).toMatchObject({ status: 422, body: { detail: 'cookies: c_user is not this account' } });
    expect(await stored()).toBe(before);
    expect((await put({ cookies: [cookie('c_user', '61550000000077'), cookie('xs', 'x')] })).status).toBe(200);
    expect((await put({ cookies: [], clear: true })).status).toBe(200);
    expect(await stored()).toBeNull();
  });
});

describe('POST /api/fleet/workers/:id/resume', () => {
  beforeEach(async () => { await resetDb(); await seedBase(); });

  type ResumeAnswer = { ok: boolean; resume: { id: string; requested_by: string | null; delivered_at: string | null }; error?: string };
  const resume = (token: string, id = 'lab-1') => api<ResumeAnswer>('POST', `/api/fleet/workers/${id}/resume`, { token });
  const connectFailed = { detail: { reason: 'connect_failed', operator: true, error: 'Page.goto: Timeout 60000ms exceeded.' } };

  it('queues one resume for a connect_failed park that the next heartbeat delivers once', async () => {
    await seedSlot(1);
    const { worker_token: wt } = await claimed('lab-1');
    await heartbeat(wt, 'DEAD', connectFailed);
    const { token } = await loginAs(ALEX);
    const q = await resume(token);
    expect(q.status).toBe(200);
    expect(q.body.resume).toMatchObject({ requested_by: ALEX, delivered_at: null });
    expect((await resume(token)).body.resume.id).toBe(q.body.resume.id);

    const first = await heartbeat(wt, 'DEAD', connectFailed);
    expect(first.body).toMatchObject({ ok: true, directives: ['resume'], resume_id: q.body.resume.id });
    expect((await heartbeat(wt, 'HEALTHY')).body.directives).toEqual([]);
    const detail = await api<{ worker: { resume: ResumeAnswer['resume'] } }>('GET', '/api/fleet/workers/lab-1', { token });
    expect(detail.body.worker.resume.delivered_at).not.toBeNull();
  });

  it('goes out beside a relogin on the same answer', async () => {
    await seedSlot(1);
    const { worker_token: wt } = await claimed('lab-1');
    await heartbeat(wt, 'DEAD', connectFailed);
    const { token } = await loginAs(ALEX);
    await api('POST', '/api/fleet/workers/lab-1/relogin', { token });
    await resume(token);
    expect((await heartbeat(wt, 'DEAD', connectFailed)).body.directives).toEqual(['relogin', 'resume']);
  });

  it('refuses a worker that is not parked on connect_failed, holds no slot, or is unknown', async () => {
    const no = await seedSlot(1);
    const { worker_token: wt } = await claimed('lab-1');
    const { token } = await loginAs(ALEX);
    await heartbeat(wt, 'HEALTHY');
    expect((await resume(token)).body.error).toBe('not_parked');
    await heartbeat(wt, 'DEAD', { detail: { reason: 'login_failed', operator: true } });
    const loginFailed = await resume(token);
    expect(loginFailed.status).toBe(409);
    expect(loginFailed.body.error).toBe('not_parked');
    await heartbeat(wt, 'CHECKPOINT');
    expect((await resume(token)).body.error).toBe('not_parked');
    expect((await resume(token, 'lab-7')).status).toBe(404);
    expect((await resume((await loginAs(MARCUS)).token)).status).toBe(403);
    await heartbeat(wt, 'DEAD', connectFailed);
    await api('POST', `/api/fleet/slots/${no}/park`, { token });
    expect((await resume(token)).body.error).toBe('not_running');
    const [w] = await getTestDb()<{ resume_id: string | null }[]>`SELECT resume_id FROM fleet_workers WHERE worker_id = 'lab-1'`;
    expect(w.resume_id).toBeNull();
  });

  it('a fresh claim drops a resume that never went out', async () => {
    await seedSlot(1);
    const { worker_token: old } = await claimed('lab-1');
    await heartbeat(old, 'DEAD', connectFailed);
    const { token } = await loginAs(ALEX);
    expect((await resume(token)).status).toBe(200);
    await getTestDb()`UPDATE fleet_slots SET lease_expires_at = NOW() - interval '1 minute'`;
    const { worker_token: wt } = await claimed('lab-1');
    expect((await heartbeat(wt, 'HEALTHY')).body.directives).toEqual([]);
  });
});

describe('automatic resume of a connect_failed park', () => {
  beforeEach(async () => { await resetDb(); await seedBase(); });

  const connectFailed = { version: '0.15.0 (3576db7)', detail: { reason: 'connect_failed', operator: true } };
  const age = (minutes: number) => getTestDb()`
    UPDATE fleet_workers SET state_since = state_since - make_interval(mins => ${minutes}),
      resume_requested_at = resume_requested_at - make_interval(mins => ${minutes})
    WHERE worker_id = 'lab-1'`;
  const row = async () => (await getTestDb()<{ auto_resumes: number; resume_requested_by: string | null }[]>`
    SELECT auto_resumes, resume_requested_by FROM fleet_workers WHERE worker_id = 'lab-1'`)[0];

  it('sends resume 10 min into the park, then 30 min after that try, and counts the tries', async () => {
    await seedSlot(1);
    const { worker_token: wt } = await claimed('lab-1');
    expect((await heartbeat(wt, 'DEAD', connectFailed)).body.directives).toEqual([]);
    await age(9);
    expect((await heartbeat(wt, 'DEAD', connectFailed)).body.directives).toEqual([]);
    await age(1);
    expect((await heartbeat(wt, 'DEAD', connectFailed)).body.directives).toEqual(['resume']);
    expect(await row()).toMatchObject({ auto_resumes: 1, resume_requested_by: 'auto' });
    // It parks again at once: a new park, timed from the later of it and the try.
    await heartbeat(wt, 'HEALTHY', { version: connectFailed.version });
    await heartbeat(wt, 'DEAD', connectFailed);
    await age(29);
    expect((await heartbeat(wt, 'DEAD', connectFailed)).body.directives).toEqual([]);
    await age(1);
    expect((await heartbeat(wt, 'DEAD', connectFailed)).body.directives).toEqual(['resume']);
    expect((await row()).auto_resumes).toBe(2);
  });

  it('stops after the last try, and starts again after an hour of HEALTHY', async () => {
    await seedSlot(1);
    const { worker_token: wt } = await claimed('lab-1');
    await heartbeat(wt, 'DEAD', connectFailed);
    await getTestDb()`UPDATE fleet_workers SET auto_resumes = 8 WHERE worker_id = 'lab-1'`;
    await age(600);
    expect((await heartbeat(wt, 'DEAD', connectFailed)).body.directives).toEqual([]);
    await heartbeat(wt, 'HEALTHY', { version: connectFailed.version });
    await heartbeat(wt, 'HEALTHY', { version: connectFailed.version });
    expect((await row()).auto_resumes).toBe(8);
    await age(61);
    await heartbeat(wt, 'HEALTHY', { version: connectFailed.version });
    expect((await row()).auto_resumes).toBe(0);
  });

  const onProxy = async (no: number) => {
    const db = getTestDb();
    const [{ id }] = await db<{ id: number }[]>`
      INSERT INTO fleet_proxies (label, url_enc, host, port, timezone)
      VALUES ('P', ${seal('http://u:p@isp.example:10007', key())}, 'isp.example', 10007, 'America/New_York') RETURNING id`;
    await db`UPDATE fleet_slots SET proxy_id = ${id} WHERE account_no = ${no}`;
    return id;
  };
  const check = (proxyId: number, ok: boolean, minutesAgo = 0) => getTestDb()`
    INSERT INTO fleet_proxy_checks (exit, source, proxy_id, ok, checked_at)
    VALUES ('http://isp.example:10007', 'erp', ${proxyId}, ${ok}, NOW() - make_interval(mins => ${minutesAgo}))`;

  it('spends no try while the proxy fails its checks, and sends the due one when it passes', async () => {
    const no = await seedSlot(1);
    const proxy = await onProxy(no);
    const { worker_token: wt } = await claimed('lab-1');
    await heartbeat(wt, 'DEAD', connectFailed);
    await check(proxy, false);
    await age(600);
    expect((await heartbeat(wt, 'DEAD', connectFailed)).body.directives).toEqual([]);
    expect((await row()).auto_resumes).toBe(0);
    await check(proxy, true);
    expect((await heartbeat(wt, 'DEAD', connectFailed)).body.directives).toEqual(['resume']);
    expect((await row()).auto_resumes).toBe(1);
  });

  it('keeps the timer when the failing check is stale or the proxy has none', async () => {
    const no = await seedSlot(1);
    const proxy = await onProxy(no);
    const { worker_token: wt } = await claimed('lab-1');
    await heartbeat(wt, 'DEAD', connectFailed);
    await age(10);
    expect((await heartbeat(wt, 'DEAD', connectFailed)).body.directives).toEqual(['resume']);
    await heartbeat(wt, 'DEAD', connectFailed);
    await check(proxy, false, 20);
    await age(30);
    expect((await heartbeat(wt, 'DEAD', connectFailed)).body.directives).toEqual(['resume']);
  });

  it('starts the tries over when the proxy fails after the last one and then passes', async () => {
    const no = await seedSlot(1);
    const proxy = await onProxy(no);
    const { worker_token: wt } = await claimed('lab-1');
    await heartbeat(wt, 'DEAD', connectFailed);
    const db = getTestDb();
    await db`UPDATE fleet_workers SET auto_resumes = 8, resume_id = gen_random_uuid(), resume_requested_at = NOW() - INTERVAL '10 hours',
      resume_requested_by = 'auto', resume_delivered_at = NOW() - INTERVAL '10 hours' WHERE worker_id = 'lab-1'`;
    await check(proxy, false, 300);
    await check(proxy, false, 1);
    expect((await heartbeat(wt, 'DEAD', connectFailed)).body.directives).toEqual([]);
    expect((await row()).auto_resumes).toBe(8);
    await check(proxy, true);
    expect((await heartbeat(wt, 'DEAD', connectFailed)).body.directives).toEqual(['resume']);
    expect((await row()).auto_resumes).toBe(1);
  });

  it('stays spent when the proxy passes throughout and the worker still fails', async () => {
    const no = await seedSlot(1);
    const proxy = await onProxy(no);
    const { worker_token: wt } = await claimed('lab-1');
    await heartbeat(wt, 'DEAD', connectFailed);
    const db = getTestDb();
    await db`UPDATE fleet_workers SET auto_resumes = 8, resume_id = gen_random_uuid(), resume_requested_at = NOW() - INTERVAL '10 hours',
      resume_requested_by = 'auto', resume_delivered_at = NOW() - INTERVAL '10 hours' WHERE worker_id = 'lab-1'`;
    await check(proxy, false, 700);
    await check(proxy, true);
    expect((await heartbeat(wt, 'DEAD', connectFailed)).body.directives).toEqual([]);
    expect((await row()).auto_resumes).toBe(8);
  });

  it('leaves old builds, other DEAD reasons and other parks alone, and does not stack on a waiting resume', async () => {
    await seedSlot(1);
    const { worker_token: wt } = await claimed('lab-1');
    await heartbeat(wt, 'DEAD', { ...connectFailed, version: '0.14.10 (f4d4fdf)' });
    await age(600);
    expect((await heartbeat(wt, 'DEAD', { ...connectFailed, version: '0.14.10 (f4d4fdf)' })).body.directives).toEqual([]);
    await heartbeat(wt, 'DEAD', { version: '0.15.0', detail: { reason: 'login_failed', operator: true } });
    await age(600);
    expect((await heartbeat(wt, 'DEAD', { version: '0.15.0', detail: { reason: 'login_failed', operator: true } })).body.directives).toEqual([]);
    await heartbeat(wt, 'SESSION_EXPIRED', { version: '0.15.0' });
    await age(600);
    expect((await heartbeat(wt, 'SESSION_EXPIRED', { version: '0.15.0' })).body.directives).toEqual([]);
    expect((await row()).auto_resumes).toBe(0);
  });
});

describe('POST /api/fleet/workers/:id/relogin', () => {
  beforeEach(async () => { await resetDb(); await seedBase(); });

  type ReloginAnswer = { ok: boolean; relogin: { id: string; requested_at: string; requested_by: string | null; delivered_at: string | null }; error?: string };
  const relogin = (token: string, id = 'lab-1') => api<ReloginAnswer>('POST', `/api/fleet/workers/${id}/relogin`, { token });

  it('queues one relogin that the next heartbeat delivers once, then clears', async () => {
    await seedSlot(1);
    const { worker_token: wt } = await claimed('lab-1');
    expect((await heartbeat(wt, 'HEALTHY')).body.directives).toEqual([]);
    const { token } = await loginAs(ALEX);
    const q = await relogin(token);
    expect(q.status).toBe(200);
    expect(q.body.relogin).toMatchObject({ requested_by: ALEX, delivered_at: null });
    // Pressed again while it waits: the same request, not a second login.
    const again = await relogin(token);
    expect(again.body.relogin.id).toBe(q.body.relogin.id);

    const first = await heartbeat(wt, 'SESSION_EXPIRED');
    expect(first.body).toMatchObject({ ok: true, directives: ['relogin'], relogin_id: q.body.relogin.id });
    const second = await heartbeat(wt, 'HEALTHY');
    expect(second.body.directives).toEqual([]);
    expect(second.body).not.toHaveProperty('relogin_id');

    // The worker page reads when it went out.
    const detail = await api<{ worker: { relogin: ReloginAnswer['relogin'] } }>('GET', '/api/fleet/workers/lab-1', { token });
    expect(detail.body.worker.relogin).toMatchObject({ id: q.body.relogin.id });
    expect(detail.body.worker.relogin.delivered_at).not.toBeNull();
    // A delivered one is history: the next press queues a fresh one.
    const next = await relogin(token);
    expect(next.body.relogin.id).not.toBe(q.body.relogin.id);
    expect((await heartbeat(wt, 'HEALTHY')).body.directives).toEqual(['relogin']);
  });

  it('a fresh claim drops a relogin that never went out', async () => {
    await seedSlot(1);
    await claimed('lab-1');
    const { token } = await loginAs(ALEX);
    expect((await relogin(token)).status).toBe(200);
    // The container restarted: a new boot signs in on its own.
    const db = getTestDb();
    await db`UPDATE fleet_slots SET lease_expires_at = NOW() - interval '1 minute'`;
    const { worker_token: wt } = await claimed('lab-1');
    expect((await heartbeat(wt, 'HEALTHY')).body.directives).toEqual([]);
  });

  it('refuses a worker that holds no slot, an unknown one, and anyone but a manager', async () => {
    const no = await seedSlot(1);
    await claimed('lab-1');
    const { token } = await loginAs(ALEX);
    expect((await relogin(token, 'lab-7')).status).toBe(404);
    expect((await relogin(token, 'not a worker')).status).toBe(404);
    const marcus = await loginAs(MARCUS);
    expect((await relogin(marcus.token)).status).toBe(403);
    expect((await api('POST', '/api/fleet/workers/lab-1/relogin', { token, headers: { 'X-Requested-By': 'nope' } })).status).toBe(403);
    await api('POST', `/api/fleet/slots/${no}/park`, { token });
    const parked = await relogin(token);
    expect(parked.status).toBe(409);
    expect(parked.body.error).toBe('not_running');
    const [w] = await getTestDb()<{ relogin_id: string | null }[]>`SELECT relogin_id FROM fleet_workers WHERE worker_id = 'lab-1'`;
    expect(w.relogin_id).toBeNull();
  });
});
