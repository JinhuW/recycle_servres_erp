import { isIP } from 'node:net';
import { Hono } from 'hono';
import type { FleetIpAccount, FleetIpPort, FleetIpUsage, FleetIpUsageAnswer, FleetProxySource } from '@recycle-erp/shared';
import { getDb, type SqlLike } from '../db';
import { log } from '../lib/log';
import { unseal } from '../lib/sealed';
import { managerOnly, type ManagerEnv } from './auth';
import { loadSettings } from './cities';
import { ENGINE_LOCK } from './profile';
import { exitIpForStint, hostPort, latestExitOf, proxyWithoutLogin } from './proxyExit';
import { exhaustedPorts, portName } from './proxyMarks';
import { conflict, iso, type Refusal } from './sql';

// ─── How many accounts an IP has carried ──────────────────────────────────────
// Facebook grows suspicious of an IP that many different accounts sign in from,
// and it remembers. So unlike max_accounts_per_proxy, which counts who is on an
// IP now, this counts everyone who has ever been, and an IP that reached
// max_accounts_per_ip takes no new account. Accounts it already counts keep
// going: Facebook has seen them there. A manager's Mark reusable restarts the
// count, and a port that moves to another IP leaves the count with the old one.

const ilog = log.child({ module: 'fleet' });

/**
 * Held from the IP gate to the write that records the account there, by the
 * claim and Assign, the two that record one: without it two of them can each
 * read the IP one short of the limit and both go on. Take it before any row
 * lock, as a claim holds it while it locks pool and slot rows. Add to fleet,
 * Unpark and Change proxy count the slots waiting on an IP, so a claim of one
 * changes nothing they read; they serialise with Assign on the engine lock.
 */
export async function lockIpUse(tx: SqlLike): Promise<void> {
  await tx`SELECT pg_advisory_xact_lock(hashtext('fleet-ip-use'))`;
}

/** Open stints whose account is going out through `w.exit_ip` now. A parked slot's account is going out through nothing. */
const onIpNow = (sql: SqlLike) => sql`
  w.ended_at IS NULL AND w.exit_ip IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM fleet_slots s
    WHERE s.account_no = w.account_no AND s.lease_expires_at = 'infinity'::timestamptz)`;

/**
 * Notes every open stint's account as on its stint's IP now. Called wherever a
 * stint's IP is set: the claim, Assign, and each health round both before and
 * after it moves the open stints to their ports' new IPs, so the IP left behind
 * is kept.
 */
export async function recordIpUse(tx: SqlLike, accountNo?: number): Promise<void> {
  await tx`
    INSERT INTO fb_ip_accounts AS a (exit_ip, account_no, uid, proxy_url)
    SELECT w.exit_ip, w.account_no, w.uid, w.proxy_url
    FROM fb_worker_accounts w
    WHERE ${onIpNow(tx)}
      ${accountNo === undefined ? tx`` : tx`AND w.account_no = ${accountNo}`}
    ON CONFLICT (exit_ip, account_no) DO UPDATE SET
      last_seen_at = NOW(), uid = EXCLUDED.uid, proxy_url = COALESCE(EXCLUDED.proxy_url, a.proxy_url)`;
}

/**
 * The accounts each IP counts: seen there since its last Mark reusable, and
 * any on it right now. A reset doesn't take an account off its IP, and the
 * round that sees it again is up to five minutes away.
 */
const counted = (sql: SqlLike) => sql`
  SELECT a.exit_ip, a.account_no FROM fb_ip_accounts a
  LEFT JOIN fb_ip_resets r ON r.exit_ip = a.exit_ip
  WHERE a.last_seen_at > COALESCE(r.reset_at, '-infinity'::timestamptz)
  UNION
  SELECT w.exit_ip, w.account_no FROM fb_worker_accounts w WHERE ${onIpNow(sql)}`;

/** Non-parked ERP slots by the IP their listed proxy last exited from: they will sign in there. */
const reserved = (sql: SqlLike) => sql`
  SELECT latest.exit_ip, s.account_no FROM fleet_slots s
  CROSS JOIN LATERAL (${latestExitOf(sql, sql`s.proxy_id`)}) latest
  WHERE s.proxy_id IS NOT NULL AND s.lease_expires_at IS DISTINCT FROM 'infinity'::timestamptz`;

export type UsedUp = { ip: string; used: number; limit: number };

/**
 * Whether `ip` is used up for account `no`. Its count includes the slots
 * already waiting to sign in there, or two adds in a row would both fit. An
 * account the IP has counted already is let back on.
 */
async function usedUpFor(tx: SqlLike, ip: string, no: number): Promise<UsedUp | null> {
  const limit = (await loadSettings(tx)).max_accounts_per_ip;
  if (limit === 0) return null;
  const [row] = await tx<{ n: number; mine: boolean }[]>`
    WITH c AS (${counted(tx)}), r AS (${reserved(tx)})
    SELECT (SELECT COUNT(*) FROM (
              SELECT account_no FROM c WHERE exit_ip = ${ip} AND account_no <> ${no}
              UNION SELECT account_no FROM r WHERE exit_ip = ${ip} AND account_no <> ${no}) ids)::int AS n,
           EXISTS (SELECT 1 FROM c WHERE exit_ip = ${ip} AND account_no = ${no}) AS mine`;
  return row.mine || row.n < limit ? null : { ip, used: row.n, limit };
}

/** Why account `no` can't be put on listed proxy `proxyId`, or null. */
export async function ipUsedUpRefusal(tx: SqlLike, proxyId: number, name: string, no: number): Promise<Refusal | null> {
  const [exit] = await tx<{ exit_ip: string }[]>`${latestExitOf(tx, tx`${proxyId}::int`)}`;
  const out = exit ? await usedUpFor(tx, exit.exit_ip, no) : null;
  return out && conflict('ip_used_up',
    `${name} exits from ${out.ip}, which ${out.used} accounts have used (the limit is ${out.limit}); mark it reusable on Facebook ▸ Proxies, rotate its IP, or pick another proxy`);
}

/**
 * The same for a homelab worker's port, `scheme://host:port`, by whichever side
 * last measured it: Assign's gate and record in one. Under the lock, it refuses
 * account `no` when the IP `url` exits from is used up, and otherwise, with
 * `record`, notes the account there at once, since the login Assign is about to
 * queue can't wait for the stint. The answer carries what the row held before,
 * for releaseIpTake to put back if nothing reached the worker after all.
 */
export type IpTake = { ip: string; inserted: boolean; prevSeenAt: Date | null };

export async function takeIpOnExit(
  tx: SqlLike, url: string, no: number, uid: string, record: boolean,
): Promise<{ usedUp: UsedUp } | IpTake | null> {
  await tx`SELECT pg_advisory_xact_lock(hashtext(${ENGINE_LOCK}))`;
  await lockIpUse(tx);
  const ip = await exitIpForStint(tx, url);
  if (!ip) return null;
  const usedUp = await usedUpFor(tx, ip, no);
  if (usedUp) return { usedUp };
  if (!record) return null;
  const [prev] = await tx<{ last_seen_at: Date }[]>`
    SELECT last_seen_at FROM fb_ip_accounts WHERE exit_ip = ${ip} AND account_no = ${no} FOR UPDATE`;
  await tx`
    INSERT INTO fb_ip_accounts AS a (exit_ip, account_no, uid, proxy_url) VALUES (${ip}, ${no}, ${uid}, ${url})
    ON CONFLICT (exit_ip, account_no) DO UPDATE SET last_seen_at = NOW(), uid = EXCLUDED.uid`;
  return { ip, inserted: !prev, prevSeenAt: prev?.last_seen_at ?? null };
}

/**
 * Takes back what takeIpOnExit recorded, for an Assign that never reached the
 * worker. A row it only bumped gets its old time back: an account seen there
 * before a Mark reusable would otherwise count on the IP again.
 */
export async function releaseIpTake(sql: SqlLike, take: IpTake, no: number): Promise<void> {
  if (take.inserted) await sql`DELETE FROM fb_ip_accounts WHERE exit_ip = ${take.ip} AND account_no = ${no}`;
  else await sql`UPDATE fb_ip_accounts SET last_seen_at = ${take.prevSeenAt} WHERE exit_ip = ${take.ip} AND account_no = ${no}`;
}

/**
 * The slots no worker may claim: ones whose proxy exits from an IP that has
 * counted max_accounts_per_ip accounts, none of them this slot's. The claim is
 * a login, and this one would be a new account on that IP. A slot whose proxy
 * isn't listed (seeded before linking, or its proxy removed while parked) is
 * judged by the IP its own URL last exited from, unsealed with `key`, and has
 * no proxy id for exhaustedProxyIds to catch, so its port's exhausted mark is
 * checked here. One whose URL won't unseal or parse waits, logged, rather than
 * failing every claim. One never measured has no IP to count against; nothing
 * measures an unlisted URL, so holding those would stop every one of them.
 */
export async function ipWaitingSlots(tx: SqlLike, key: Buffer | null): Promise<number[]> {
  const limit = (await loadSettings(tx)).max_accounts_per_ip;
  const waiting = limit === 0 ? [] : (await tx<{ account_no: number }[]>`
    WITH c AS (${counted(tx)}),
         full_ips AS (SELECT exit_ip FROM c GROUP BY exit_ip HAVING COUNT(*) >= ${limit})
    SELECT s.account_no FROM fleet_slots s
    CROSS JOIN LATERAL (${latestExitOf(tx, tx`s.proxy_id`)}) latest
    JOIN full_ips f ON f.exit_ip = latest.exit_ip
    WHERE s.proxy_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM c WHERE c.exit_ip = latest.exit_ip AND c.account_no = s.account_no)`)
    .map((r) => r.account_no);
  if (!key) return waiting;
  // Parked slots are left out: none is claimed, and Unpark refuses one off the list.
  const unlisted = await tx<{ account_no: number; proxy_url: string }[]>`
    SELECT account_no, proxy_url FROM fleet_slots
    WHERE proxy_id IS NULL AND proxy_url IS NOT NULL AND proxy_url <> ''
      AND lease_expires_at IS DISTINCT FROM 'infinity'::timestamptz`;
  if (!unlisted.length) return waiting;
  const spent = await exhaustedPorts(tx);
  for (const slot of unlisted) {
    let exit: string | null;
    try {
      exit = proxyWithoutLogin(unseal(slot.proxy_url, key));
    } catch (err) {
      ilog.warn('fleet slot proxy unreadable; slot waits', { account_no: slot.account_no, err: String(err) });
      waiting.push(slot.account_no);
      continue;
    }
    if (!exit || spent.has(portName(exit))) {
      waiting.push(slot.account_no);
      continue;
    }
    const ip = limit === 0 ? null : await exitIpForStint(tx, exit);
    if (!ip) continue;
    const [row] = await tx<{ n: number; mine: boolean }[]>`
      WITH c AS (${counted(tx)})
      SELECT COUNT(*)::int AS n, COALESCE(BOOL_OR(account_no = ${slot.account_no}), FALSE) AS mine FROM c WHERE exit_ip = ${ip}`;
    if (!row.mine && row.n >= limit) waiting.push(slot.account_no);
  }
  return waiting;
}

type PortRow = {
  exit: string; source: FleetProxySource; proxy_id: number | null; label: string | null; exit_ip: string;
  city: string | null; region: string | null; country: string | null; org: string | null;
};
type AccountRow = {
  exit_ip: string; account_no: number; uid: string; proxy_url: string | null;
  first_seen_at: Date; last_seen_at: Date; before_reset: boolean; on_now: boolean;
};
type Geo = Pick<FleetIpUsage, 'city' | 'region' | 'country' | 'org'>;

/**
 * Every IP a port exits from now or an account was seen on, with what counts
 * against it, used-up IPs first. A homelab port also on the ERP's list is the
 * ERP's row, as on the Proxies tab.
 */
export async function ipUsage(sql: SqlLike): Promise<FleetIpUsageAnswer> {
  const limit = (await loadSettings(sql)).max_accounts_per_ip;
  const erp = await sql<PortRow[]>`
    SELECT latest.exit, 'erp'::text AS source, p.id AS proxy_id, p.label, latest.exit_ip,
           latest.city, latest.region, latest.country, latest.org
    FROM fleet_proxies p
    CROSS JOIN LATERAL (
      SELECT c.exit, c.exit_ip, c.city, c.region, c.country, c.org FROM fleet_proxy_checks c
      WHERE c.source = 'erp' AND c.proxy_id = p.id AND c.exit_ip IS NOT NULL
      ORDER BY c.checked_at DESC, c.id DESC LIMIT 1) latest`;
  const homelab = await sql<PortRow[]>`
    SELECT c.exit, 'coordinator'::text AS source, NULL::int AS proxy_id, NULL::text AS label, c.exit_ip,
           c.city, c.region, c.country, c.org
    FROM fleet_proxy_checks c JOIN fleet_proxy_rounds r ON c.checked_at = r.coordinator_at
    WHERE c.source = 'coordinator' AND c.exit_ip IS NOT NULL`;
  const listed = new Set(erp.map((p) => { const { host, port } = hostPort(p.exit); return `${host.toLowerCase()}:${port}`; }));
  const ports = [...erp, ...homelab.filter((p) => { const { host, port } = hostPort(p.exit); return !listed.has(`${host.toLowerCase()}:${port}`); })];

  const accounts = await sql<AccountRow[]>`
    SELECT x.*, x.seen_before_reset AND NOT x.on_now AS before_reset FROM (
      SELECT a.exit_ip, a.account_no, a.uid, a.proxy_url, a.first_seen_at, a.last_seen_at,
             a.last_seen_at <= COALESCE(r.reset_at, '-infinity'::timestamptz) AS seen_before_reset,
             EXISTS (SELECT 1 FROM fb_worker_accounts w
                     WHERE w.account_no = a.account_no AND w.exit_ip = a.exit_ip AND ${onIpNow(sql)}) AS on_now
      FROM fb_ip_accounts a LEFT JOIN fb_ip_resets r ON r.exit_ip = a.exit_ip) x
    ORDER BY x.last_seen_at DESC, x.account_no`;
  const slots = await sql<{ exit_ip: string; account_no: number }[]>`${reserved(sql)}`;
  const resets = await sql<{ exit_ip: string; reset_at: Date; reset_by_name: string | null }[]>`
    SELECT exit_ip, reset_at, reset_by_name FROM fb_ip_resets`;

  const ips = [...new Set([...ports.map((p) => p.exit_ip), ...accounts.map((a) => a.exit_ip)])];
  // An IP no port is on now still has a place, from the checks still kept.
  const geo = new Map<string, Geo>(ports.map((p) => [p.exit_ip, { city: p.city, region: p.region, country: p.country, org: p.org }]));
  const unplaced = ips.filter((ip) => !geo.has(ip));
  if (unplaced.length) {
    const seen = await sql<(Geo & { exit_ip: string })[]>`
      SELECT DISTINCT ON (exit_ip) exit_ip, city, region, country, org FROM fleet_proxy_checks
      WHERE exit_ip = ANY(${sql.array(unplaced)}::text[]) AND ok
      ORDER BY exit_ip, checked_at DESC, id DESC`;
    for (const g of seen) geo.set(g.exit_ip, g);
  }

  const answer = ips.map((ip): FleetIpUsage => {
    const mine = accounts.filter((a) => a.exit_ip === ip);
    const counting = new Set(mine.filter((a) => !a.before_reset).map((a) => a.account_no));
    const waiting = [...new Set(slots.filter((s) => s.exit_ip === ip && !counting.has(s.account_no)).map((s) => s.account_no))].sort((a, b) => a - b);
    const used = counting.size + waiting.length;
    const reset = resets.find((r) => r.exit_ip === ip);
    return {
      ip,
      ...(geo.get(ip) ?? { city: null, region: null, country: null, org: null }),
      ports: ports.filter((p) => p.exit_ip === ip)
        .map((p): FleetIpPort => ({ exit: p.exit, source: p.source, proxy_id: p.proxy_id, label: p.label })),
      used,
      reserved: waiting,
      limit,
      used_up: limit > 0 && used >= limit,
      reset_at: iso(reset?.reset_at ?? null),
      reset_by: reset?.reset_by_name ?? null,
      accounts: mine.map((a): FleetIpAccount => ({
        account_no: a.account_no, uid: a.uid, proxy_url: a.proxy_url,
        first_seen_at: a.first_seen_at.toISOString(), last_seen_at: a.last_seen_at.toISOString(),
        before_reset: a.before_reset, on_now: a.on_now,
      })),
    };
  });
  answer.sort((a, b) => Number(b.used_up) - Number(a.used_up) || b.used - a.used || a.ip.localeCompare(b.ip));
  return { limit, ips: answer };
}

export type IpCount = { used: number; used_up: boolean; counted: number[]; reserved: number[]; limit: number };

/** Each IP's count, whether it is used up and who it counts, for the Proxies tab's rows and the proxy pickers. */
export async function ipCounts(sql: SqlLike): Promise<Map<string, IpCount>> {
  const { ips } = await ipUsage(sql);
  return new Map(ips.map((u) => [u.ip, {
    used: u.used, used_up: u.used_up, reserved: u.reserved, limit: u.limit,
    counted: [...new Set(u.accounts.filter((a) => !a.before_reset).map((a) => a.account_no))].sort((a, b) => a - b),
  }]));
}

// ─── Routes ───────────────────────────────────────────────────────────────────

export const ips = new Hono<ManagerEnv>().use('*', managerOnly);

ips.get('/', async (c) => c.json(await ipUsage(getDb(c.env))));

// After the manager judges the IP safe again, as when Facebook took nothing
// from it for a while: accounts seen there before now stop counting. Ones still
// on it keep counting.
ips.post('/:ip/reusable', async (c) => {
  const ip = c.req.param('ip');
  if (!isIP(ip)) return c.json({ error: 'bad_request', detail: 'not an IP address' }, 422);
  const sql = getDb(c.env);
  const user = c.var.user;
  const [known] = await sql`
    SELECT 1 FROM fb_ip_accounts WHERE exit_ip = ${ip}
    UNION ALL SELECT 1 FROM fleet_proxy_checks WHERE exit_ip = ${ip} LIMIT 1`;
  if (!known) return c.json({ error: 'not_found', detail: `no account or port has used ${ip}` }, 404);
  await sql`
    INSERT INTO fb_ip_resets (exit_ip, reset_at, reset_by, reset_by_name)
    VALUES (${ip}, NOW(), ${user.id}, ${user.name})
    ON CONFLICT (exit_ip) DO UPDATE SET
      reset_at = NOW(), reset_by = EXCLUDED.reset_by, reset_by_name = EXCLUDED.reset_by_name`;
  ilog.info('fleet ip marked reusable', { ip, by: user.email });
  return c.json(await ipUsage(sql));
});
