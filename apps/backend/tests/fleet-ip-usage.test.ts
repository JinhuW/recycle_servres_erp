import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ClaimAnswer, FleetIpUsageAnswer, FleetProxy } from '@recycle-erp/shared';
import { ipWaitingSlots, lockIpUse, recordIpUse, releaseIpTake, takeIpOnExit, type IpTake } from '../src/fleet/ipUsage';
import { recordExitChanges, slotWaits } from '../src/fleet/proxyExit';
import { sha256hex } from '../src/fleet/sql';
import { poolKey, seal } from '../src/lib/sealed';
import { ALEX, MARCUS, loginAs } from './helpers/auth';
import { api, testEnv } from './helpers/app';
import { endFleetRests, getTestDb, resetDb } from './helpers/db';

// Once max_accounts_per_ip accounts have used an exit IP, it takes no new one
// until a manager marks it reusable or its port moves. Every proxy, IP and
// account here is made up.

const PORT = 10001;
const EXIT = `http://isp.example.net:${PORT}`;
const OLD_IP = '198.51.100.1';
const NEW_IP = '198.51.100.2';
const HOST_TOKEN = 'host-' + randomBytes(16).toString('hex');
const db = () => getTestDb();
const hours = (n: number) => new Date(Date.now() - n * 3_600_000);

let token: string;

beforeEach(async () => {
  await resetDb();
  token = (await loginAs(ALEX)).token;
  // The per-proxy limit is another rule; it stays out of the way here.
  await settings({ max_accounts_per_proxy: 10, max_accounts_per_ip: 2 });
});

async function settings(patch: Record<string, number>) {
  const r = await api('PUT', '/api/fleet/settings', { token, body: patch });
  expect(r.status).toBe(200);
}

const addProxy = async (port = PORT) => (await api<FleetProxy>('POST', '/api/fleet/proxies', {
  token, body: { label: `Decodo ${port}`, url: `http://user:pass@isp.example.net:${port}`, timezone: 'America/New_York' },
})).body;

const measure = (proxyId: number, ip: string, agoHours = 0.1, port = PORT) => db()`
  INSERT INTO fleet_proxy_checks (exit, source, proxy_id, checked_at, ok, latency_ms, exit_ip, city)
  VALUES (${`http://isp.example.net:${port}`}, 'erp', ${proxyId}, ${hours(agoHours)}, TRUE, 100, ${ip}, 'Ashburn')`;

async function account(n: number): Promise<number> {
  const key = poolKey(testEnv)!;
  const [a] = await db()<{ no: number }[]>`
    INSERT INTO fb_pool_accounts (uid, batch, status, password_enc, totp_enc)
    VALUES (${`6156000000000${n}`}, 'fixtures', 'available', ${seal('pw', key)}, ${seal('ABCDEFGH', key)}) RETURNING no`;
  return a.no;
}

/** An account Facebook has seen on `ip`, `agoHours` back. */
const seen = (no: number, ip: string, agoHours = 1) => db()`
  INSERT INTO fb_ip_accounts (exit_ip, account_no, uid, proxy_url, first_seen_at, last_seen_at)
  VALUES (${ip}, ${no}, ${`615${no}`}, ${EXIT}, ${hours(agoHours + 1)}, ${hours(agoHours)})`;

const addSlot = (accountNo: number, proxyId: number) =>
  api<{ error?: string; detail?: string }>('POST', '/api/fleet/slots', { token, body: { account_no: accountNo, proxy_id: proxyId } }).then(async (r) => { await endFleetRests(); return r; });

const usage = async () => (await api<FleetIpUsageAnswer>('GET', '/api/fleet/ips', { token })).body;

const claim = async (worker = 'lab-1') => {
  await db()`INSERT INTO fleet_hosts (host_id, token_hash, capacity, authoritative)
             VALUES ('lab', ${sha256hex(HOST_TOKEN)}, 2, TRUE) ON CONFLICT (host_id) DO NOTHING`;
  return api<ClaimAnswer & { error?: string }>('POST', '/api/fleet/worker/claim', {
    headers: { Authorization: `Bearer ${HOST_TOKEN}` },
    body: { host_id: 'lab', worker_id: worker, version: '0.14.0', vnc_port: 5901 },
  });
};

const round = (proxyId: number, ip: string) => db().begin((tx) => recordExitChanges(tx, [{
  exit: EXIT, source: 'erp', proxy_id: proxyId, workers: [], ok: true, latency_ms: 100, exit_ip: ip,
  city: null, region: null, country: null, org: null, timezone: null, error: null,
}], new Date()));

describe('what an IP has carried', () => {
  it('records the account at its claim, and keeps the IP its port left at the next round', async () => {
    const proxy = await addProxy();
    const no = await account(1);
    expect((await addSlot(no, proxy.id)).status).toBe(201);
    await measure(proxy.id, OLD_IP, 2);
    expect((await claim()).status).toBe(200);
    const rows = () => db()<{ exit_ip: string; account_no: number }[]>`
      SELECT exit_ip, account_no FROM fb_ip_accounts ORDER BY exit_ip`;
    expect(await rows()).toEqual([{ exit_ip: OLD_IP, account_no: no }]);

    await round(proxy.id, NEW_IP);
    expect(await rows()).toEqual([{ exit_ip: OLD_IP, account_no: no }, { exit_ip: NEW_IP, account_no: no }]);
  });

  it('is backfilled from the stints\' IPs', async () => {
    await db()`
      INSERT INTO fb_worker_accounts (worker_id, account_no, uid, proxy_url, proxy_known, exit_ip, started_at, ended_at, outcome)
      VALUES ('lab-1', 1, '6151', ${EXIT}, TRUE, ${OLD_IP}, ${hours(50)}, ${hours(40)}, 'retired'),
             ('lab-2', 1, '6151', ${EXIT}, TRUE, ${OLD_IP}, ${hours(30)}, ${hours(20)}, 'available'),
             ('lab-1', 2, '6152', ${EXIT}, TRUE, NULL, ${hours(30)}, ${hours(20)}, 'available')`;
    const migration = readFileSync(new URL('../migrations/0289_fb_ip_accounts.sql', import.meta.url), 'utf8');
    await db().unsafe(migration.slice(migration.indexOf('INSERT INTO fb_ip_accounts')));
    const rows = await db()<{ exit_ip: string; account_no: number; first_seen_at: Date; last_seen_at: Date }[]>`
      SELECT * FROM fb_ip_accounts`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ exit_ip: OLD_IP, account_no: 1 });
    expect(rows[0]!.first_seen_at.getTime()).toBeLessThan(hours(49).getTime());
    expect(rows[0]!.last_seen_at.getTime()).toBeGreaterThan(hours(21).getTime());
  });
});

describe('a used-up IP takes no new account', () => {
  it('counts the slots waiting to sign in there, so Add to fleet stops at the limit', async () => {
    const proxy = await addProxy();
    await measure(proxy.id, OLD_IP);
    expect((await addSlot(await account(1), proxy.id)).status).toBe(201);
    expect((await addSlot(await account(2), proxy.id)).status).toBe(201);
    const refused = await addSlot(await account(3), proxy.id);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('ip_used_up');
    expect(refused.body.detail).toContain(OLD_IP);
  });

  it('counts across ports, lets a counted account back on, and lifts with Mark reusable', async () => {
    const proxy = await addProxy();
    await measure(proxy.id, OLD_IP);
    const old = await account(1);
    await seen(old, OLD_IP);
    await seen(9001, OLD_IP);
    const listed = (await api<FleetProxy[]>('GET', '/api/fleet/proxies', { token })).body;
    // Who it counts, so the pickers can let `old` back on as the server does.
    expect(listed[0]).toMatchObject({ ip_used: 2, ip_used_up: true, ip_counted: [old, 9001], ip_reserved: [], ip_limit: 2 });

    expect((await addSlot(await account(2), proxy.id)).body.error).toBe('ip_used_up');
    expect((await addSlot(old, proxy.id)).status).toBe(201);

    const reset = await api<FleetIpUsageAnswer>('POST', `/api/fleet/ips/${OLD_IP}/reusable`, { token });
    expect(reset.status).toBe(200);
    const row = reset.body.ips.find((u) => u.ip === OLD_IP)!;
    // The slot just added still waits to sign in there.
    expect(row).toMatchObject({ used: 1, reserved: [old], used_up: false, reset_by: expect.any(String) });
    expect(row.accounts.every((a) => a.before_reset)).toBe(true);
    expect((await addSlot(await account(3), proxy.id)).status).toBe(201);
  });

  it('frees the port when it moves to a new IP', async () => {
    const proxy = await addProxy();
    await measure(proxy.id, OLD_IP, 1);
    await seen(9001, OLD_IP);
    await seen(9002, OLD_IP);
    expect((await addSlot(await account(1), proxy.id)).body.error).toBe('ip_used_up');
    await measure(proxy.id, NEW_IP);
    expect((await addSlot(await account(2), proxy.id)).status).toBe(201);
  });

  it('refuses Change proxy and Unpark onto it too', async () => {
    const full = await addProxy();
    const other = await addProxy(10002);
    await measure(other.id, NEW_IP, 0.1, 10002);
    const moving = await account(1);
    expect((await addSlot(moving, other.id)).status).toBe(201);
    await measure(full.id, OLD_IP);
    await seen(9001, OLD_IP);
    await seen(9002, OLD_IP);
    const change = await api<{ error?: string }>('POST', `/api/fleet/slots/${moving}/proxy`, {
      token, body: { proxy_id: full.id, from_proxy_id: other.id, confirm: true },
    });
    expect(change.body.error).toBe('ip_used_up');

    await db()`UPDATE fleet_slots SET proxy_id = ${full.id}, lease_expires_at = 'infinity' WHERE account_no = ${moving}`;
    const unpark = await api<{ error?: string }>('POST', `/api/fleet/slots/${moving}/unpark`, { token });
    expect(unpark.body.error).toBe('ip_used_up');
  });

  it('makes an uncounted slot\'s claim wait, while a counted one still claims', async () => {
    const proxy = await addProxy();
    await measure(proxy.id, OLD_IP);
    const fresh = await account(1);
    expect((await addSlot(fresh, proxy.id)).status).toBe(201);
    await seen(9001, OLD_IP);
    await seen(9002, OLD_IP);
    expect(await ipWaitingSlots(db(), poolKey(testEnv))).toEqual([fresh]);
    expect((await claim()).status).toBe(409);

    await seen(fresh, OLD_IP, 0.5);
    expect(await ipWaitingSlots(db(), poolKey(testEnv))).toEqual([]);
    const claimed = await claim();
    expect(claimed.status).toBe(200);
    expect(claimed.body.account.no).toBe(fresh);
  });

  it('judges a homelab worker\'s port by whichever side measured it', async () => {
    await db()`
      INSERT INTO fleet_proxy_checks (exit, source, checked_at, ok, latency_ms, exit_ip)
      VALUES ('http://lab.example.net:7000', 'coordinator', NOW(), TRUE, 100, ${OLD_IP})`;
    const gate = (no: number) => db().begin((tx) => takeIpOnExit(tx, 'http://lab.example.net:7000', no, `615${no}`, false));
    await seen(9001, OLD_IP);
    expect(await gate(5)).toBeNull();
    await seen(9002, OLD_IP);
    expect(await gate(5)).toEqual({ usedUp: { ip: OLD_IP, used: 2, limit: 2 } });
    expect(await gate(9001)).toBeNull();
  });

  it('gives back what a failed Assign\'s gate recorded: a new row goes, a bumped one gets its old time', async () => {
    await db()`
      INSERT INTO fleet_proxy_checks (exit, source, checked_at, ok, latency_ms, exit_ip)
      VALUES ('http://lab.example.net:7000', 'coordinator', NOW(), TRUE, 100, ${OLD_IP})`;
    const take = (no: number) => db().begin((tx) => takeIpOnExit(tx, 'http://lab.example.net:7000', no, `615${no}`, true));
    const fresh = await take(5);
    expect(fresh).toMatchObject({ ip: OLD_IP, inserted: true, prevSeenAt: null });
    await releaseIpTake(db(), fresh as IpTake, 5);
    expect(await db()`SELECT 1 FROM fb_ip_accounts WHERE account_no = 5`).toHaveLength(0);

    await seen(6, OLD_IP, 48);
    const [before] = await db()<{ last_seen_at: Date }[]>`SELECT last_seen_at FROM fb_ip_accounts WHERE account_no = 6`;
    const bumped = await take(6);
    expect(bumped).toMatchObject({ ip: OLD_IP, inserted: false });
    await releaseIpTake(db(), bumped as IpTake, 6);
    const [after] = await db()<{ last_seen_at: Date }[]>`SELECT last_seen_at FROM fb_ip_accounts WHERE account_no = 6`;
    expect(after.last_seen_at.getTime()).toBe(before.last_seen_at.getTime());
  });

  it('is off at 0', async () => {
    await settings({ max_accounts_per_ip: 0 });
    const proxy = await addProxy();
    await measure(proxy.id, OLD_IP);
    for (const n of [9001, 9002, 9003]) await seen(n, OLD_IP);
    expect((await addSlot(await account(1), proxy.id)).status).toBe(201);
    expect((await usage()).ips[0]).toMatchObject({ used: 4, used_up: false, limit: 0 });
  });
});

describe('the gate holds', () => {
  it('keeps counting an account still on the IP after Mark reusable', async () => {
    const proxy = await addProxy();
    await measure(proxy.id, OLD_IP);
    const on = await account(1);
    expect((await addSlot(on, proxy.id)).status).toBe(201);
    expect((await claim()).status).toBe(200);
    // Added while the limit had room; slots already waiting are what's tested.
    await settings({ max_accounts_per_ip: 3 });
    const waiting = await account(2);
    expect((await addSlot(waiting, proxy.id)).status).toBe(201);
    await settings({ max_accounts_per_ip: 2 });
    await seen(9001, OLD_IP);
    expect(await ipWaitingSlots(db(), poolKey(testEnv))).toEqual([waiting]);

    const reset = await api<FleetIpUsageAnswer>('POST', `/api/fleet/ips/${OLD_IP}/reusable`, { token });
    const row = reset.body.ips.find((u) => u.ip === OLD_IP)!;
    expect(row.accounts.find((a) => a.account_no === on)).toMatchObject({ on_now: true, before_reset: false });
    expect(row.accounts.find((a) => a.account_no === 9001)).toMatchObject({ on_now: false, before_reset: true });
    // The account on it now is one; the waiting slot is the second, which the
    // limit of two still allows.
    expect(row).toMatchObject({ used: 2, used_up: true });
    expect(await ipWaitingSlots(db(), poolKey(testEnv))).toEqual([]);

    await settings({ max_accounts_per_ip: 1 });
    expect(await ipWaitingSlots(db(), poolKey(testEnv))).toEqual([waiting]);
    expect((await claim('lab-2')).body.error).toBe('no_slot');
  });

  it('lets only one of two claims at once onto an IP one short of the limit', async () => {
    const proxy = await addProxy();
    await measure(proxy.id, OLD_IP);
    await settings({ max_accounts_per_ip: 3 });
    expect((await addSlot(await account(1), proxy.id)).status).toBe(201);
    expect((await addSlot(await account(2), proxy.id)).status).toBe(201);
    await settings({ max_accounts_per_ip: 2 });
    await seen(9001, OLD_IP);
    const out = await Promise.all([claim('lab-1'), claim('lab-2')]);
    expect(out.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(out.find((r) => r.status === 409)!.body.error).toBe('no_slot');
    const [{ n }] = await db()<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM fb_ip_accounts WHERE exit_ip = ${OLD_IP}`;
    expect(n).toBe(2);
  });

  it('makes a claim wait for whoever holds the IP gate', async () => {
    const proxy = await addProxy();
    await measure(proxy.id, OLD_IP);
    expect((await addSlot(await account(1), proxy.id)).status).toBe(201);
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    let locked!: () => void;
    const gotLock = new Promise<void>((r) => { locked = r; });
    const holder = db().begin(async (tx) => { await lockIpUse(tx); locked(); await held; });
    await gotLock;
    let done = false;
    const claimed = claim().then((r) => { done = true; return r; });
    await new Promise((r) => setTimeout(r, 300));
    expect(done).toBe(false);
    release();
    await holder;
    expect((await claimed).status).toBe(200);
  });

  it('runs a round alongside a claim writing the same account\'s stint, without a deadlock', async () => {
    const proxy = await addProxy();
    await measure(proxy.id, OLD_IP, 2);
    const no = await account(1);
    expect((await addSlot(no, proxy.id)).status).toBe(201);
    expect((await claim()).status).toBe(200);
    // A claim's order: the stint, then fb_ip_accounts. The round now waits
    // for the stint instead of taking the account's IP row first.
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const claimSide = db().begin(async (tx) => {
      await tx`UPDATE fb_worker_accounts SET exit_ip = ${OLD_IP} WHERE account_no = ${no} AND ended_at IS NULL`;
      await held;
      await recordIpUse(tx, no);
    });
    await new Promise((r) => setTimeout(r, 100));
    // The port moved, so the round has the stint to rewrite.
    const roundSide = round(proxy.id, NEW_IP);
    await new Promise((r) => setTimeout(r, 300));
    release();
    await expect(Promise.all([claimSide, roundSide])).resolves.toBeDefined();
  });
});

describe('a slot whose listed proxy was removed', () => {
  async function orphan(parked: boolean): Promise<number> {
    const proxy = await addProxy();
    await measure(proxy.id, OLD_IP);
    const no = await account(1);
    expect((await addSlot(no, proxy.id)).status).toBe(201);
    await db()`UPDATE fleet_slots SET lease_expires_at = 'infinity' WHERE account_no = ${no}`;
    expect((await api('DELETE', `/api/fleet/proxies/${proxy.id}`, { token })).status).toBe(200);
    if (!parked) await db()`UPDATE fleet_slots SET lease_expires_at = NULL WHERE account_no = ${no}`;
    return no;
  }

  it('is not unparked until it is given a listed proxy', async () => {
    const no = await orphan(true);
    const refused = await api<{ error?: string; detail?: string }>('POST', `/api/fleet/slots/${no}/unpark`, { token });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: 'proxy_unlisted', detail: expect.stringContaining('change its proxy first') });

    const next = await addProxy(10002);
    await measure(next.id, NEW_IP, 0.1, 10002);
    const moved = await api('POST', `/api/fleet/slots/${no}/proxy`, { token, body: { proxy_id: next.id, from_proxy_id: null, confirm: true } });
    expect(moved.status).toBe(200);
    expect((await api('POST', `/api/fleet/slots/${no}/unpark`, { token })).status).toBe(200);
  });

  it('is claimed only while the IP its own URL last exited from has room for it', async () => {
    const no = await orphan(false);
    await seen(9001, OLD_IP);
    await seen(9002, OLD_IP);
    expect(await ipWaitingSlots(db(), poolKey(testEnv))).toEqual([no]);
    // The worker gets the no_slot it already exits on, before any login.
    const r = await claim();
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('no_slot');

    await settings({ max_accounts_per_ip: 3 });
    expect(await ipWaitingSlots(db(), poolKey(testEnv))).toEqual([]);
    expect((await claim()).status).toBe(200);
  });

  /** Failed accounts past FB_PROXY_EXHAUSTED_AFTER on `ip` through the orphan's own port. */
  async function burn(ip: string) {
    for (let i = 0; i < 5; i++) {
      const n = await account(20 + i);
      await db()`
        INSERT INTO fb_worker_accounts (worker_id, account_no, uid, proxy_url, proxy_known, exit_ip, started_at, ended_at, outcome)
        VALUES (${`old-${i}`}, ${n}, ${`615${n}`}, ${EXIT}, TRUE, ${ip}, ${hours(3)}, ${hours(2)}, 'problem')`;
    }
  }

  it('waits while its own port\'s IP is exhausted, with the per-IP limit off too', async () => {
    const no = await orphan(false);
    expect(await ipWaitingSlots(db(), poolKey(testEnv))).toEqual([]);
    await burn(OLD_IP);
    expect(await ipWaitingSlots(db(), poolKey(testEnv))).toEqual([no]);
    expect((await claim()).body.error).toBe('no_slot');
    await settings({ max_accounts_per_ip: 0 });
    expect(await ipWaitingSlots(db(), poolKey(testEnv))).toEqual([no]);
    // Burned on an IP the port has since left, it goes again.
    await db()`UPDATE fleet_proxy_checks SET exit_ip = ${NEW_IP}`;
    expect(await ipWaitingSlots(db(), poolKey(testEnv))).toEqual([]);
  });

  it('waits on an exhausted port even when its URL was never measured', async () => {
    const no = await orphan(false);
    await db()`DELETE FROM fleet_proxy_checks`;
    expect(await ipWaitingSlots(db(), poolKey(testEnv))).toEqual([]);
    await burn(OLD_IP);
    expect(await ipWaitingSlots(db(), poolKey(testEnv))).toEqual([no]);
    expect((await claim()).body.error).toBe('no_slot');
  });

  it('waits on a URL that will not unseal, and every other slot still claims', async () => {
    const no = await orphan(false);
    await db()`UPDATE fleet_slots SET proxy_url = 'not-a-sealed-value' WHERE account_no = ${no}`;
    const proxy = await addProxy(10002);
    await measure(proxy.id, NEW_IP, 0.1, 10002);
    const other = await account(2);
    expect((await addSlot(other, proxy.id)).status).toBe(201);
    expect(await ipWaitingSlots(db(), poolKey(testEnv))).toEqual([no]);
    const r = await claim();
    expect(r.status).toBe(200);
    expect(r.body.account.no).toBe(other);
  });

  it('is not held up by an exhausted proxy elsewhere, nor is a slot with no proxy at all', async () => {
    const no = await orphan(false);
    const bare = await account(2);
    await db()`INSERT INTO fleet_slots (account_no, device) VALUES (${bare}, ${db().json({ timezone: 'America/New_York' })})`;
    const free = (exhausted: number[]) => db()<{ account_no: number }[]>`
      SELECT s.account_no FROM fleet_slots s WHERE NOT ${slotWaits(db(), exhausted, [])} ORDER BY s.account_no`;
    for (const exhausted of [[], [9999]]) {
      expect((await free(exhausted)).map((r) => r.account_no)).toEqual([no, bare]);
    }
  });
});

describe('GET /api/fleet/ips', () => {
  it('lists each IP with its ports and accounts, used-up first', async () => {
    const proxy = await addProxy();
    await measure(proxy.id, NEW_IP);
    await seen(9001, OLD_IP);
    await seen(9002, OLD_IP, 2);
    await seen(9003, NEW_IP);
    const { limit, ips } = await usage();
    expect(limit).toBe(2);
    expect(ips.map((u) => [u.ip, u.used, u.used_up, u.ports.map((p) => p.proxy_id)])).toEqual([
      [OLD_IP, 2, true, []],
      [NEW_IP, 1, false, [proxy.id]],
    ]);
    expect(ips[0]!.accounts.map((a) => a.account_no)).toEqual([9001, 9002]);
    expect(ips[1]!.city).toBe('Ashburn');
  });

  it('is the manager\'s, and Mark reusable takes only an IP it knows', async () => {
    const marcus = (await loginAs(MARCUS)).token;
    expect((await api('GET', '/api/fleet/ips', { token: marcus })).status).toBe(403);
    expect((await api('POST', `/api/fleet/ips/${OLD_IP}/reusable`, { token: marcus })).status).toBe(403);
    expect((await api('POST', '/api/fleet/ips/not-an-ip/reusable', { token })).status).toBe(422);
    expect((await api('POST', `/api/fleet/ips/${OLD_IP}/reusable`, { token })).status).toBe(404);
  });

  it('keeps the setting in bounds', async () => {
    expect((await api('PUT', '/api/fleet/settings', { token, body: { max_accounts_per_ip: 51 } })).status).toBe(422);
    expect((await api('PUT', '/api/fleet/settings', { token, body: { max_accounts_per_ip: -1 } })).status).toBe(422);
  });
});
