import { createHash, randomBytes, randomInt } from 'node:crypto';
import {
  FB_CHAT_DEVICE_BEARER_PREFIX,
  type FbChatApproveRefusal,
  type FbChatDeviceApproval,
  type FbChatDeviceRow,
  type FbChatDeviceStatus,
  type FbChatEnrollAnswer,
} from '@recycle-erp/shared';
import type postgres from 'postgres';
import type { SqlLike } from '../db';

// ─── Chat bridge devices ─────────────────────────────────────────────
// Each extension enrolls itself and waits for a manager's approval. The token
// is minted here and only its sha256 is kept, as with fleet host tokens. The
// enroll route is open to anyone, so it is bounded per address, both in new
// requests and in requests left waiting, and overall. A waiting extension says
// hello every half minute, and one that finds its request gone enrolls again,
// so a request not heard from in an hour is forgotten: requests made and then
// abandoned cannot hold the list shut for long.

/** Enrollments one address may make in an hour. */
export const ENROLL_PER_IP_HOUR = 5;
/** Waiting requests from one address. */
export const ENROLL_PENDING_PER_IP = 5;
/** Waiting requests the list holds; past this the route answers 429. */
export const ENROLL_MAX_PENDING = 100;
/** A pending request not heard from in this long is deleted. */
export const PENDING_FORGET_HOURS = 1;

// No 0/O, 1/I/L: the code is read off one screen and compared with another.
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

const sha256hex = (s: string): string => createHash('sha256').update(s).digest('hex');

function pairingCode(): string {
  let s = '';
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

export type DeviceInfo = {
  label: string | null;
  extVersion: string | null;
  fbUid: string | null;
};

export type EnrollOrigin = { ip: string | null; ipKey: string; userAgent: string | null };

export type EnrollOutcome = FbChatEnrollAnswer | 'ip_limit' | 'pending_limit';

/** Records a pending device and hands back its one-time token. */
export async function enrollDevice(sql: postgres.Sql, info: DeviceInfo, origin: EnrollOrigin): Promise<EnrollOutcome> {
  return sql.begin(async (tx) => {
    // The counts and the insert are one step, or requests arriving together
    // all pass the limits.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('fb-chat-enroll', 0))`;
    await tx`
      DELETE FROM fb_chat_devices
       WHERE status = 'pending' AND last_seen_at < NOW() - make_interval(hours => ${PENDING_FORGET_HOURS})`;
    const [counts] = await tx<{ from_ip: number; pending_ip: number; pending: number }[]>`
      SELECT COUNT(*) FILTER (WHERE ip_key = ${origin.ipKey} AND created_at > NOW() - INTERVAL '1 hour')::int AS from_ip,
             COUNT(*) FILTER (WHERE ip_key = ${origin.ipKey} AND status = 'pending')::int AS pending_ip,
             COUNT(*) FILTER (WHERE status = 'pending')::int AS pending
        FROM fb_chat_devices`;
    if (counts!.from_ip >= ENROLL_PER_IP_HOUR || counts!.pending_ip >= ENROLL_PENDING_PER_IP) return 'ip_limit';
    if (counts!.pending >= ENROLL_MAX_PENDING) return 'pending_limit';
    return insertPending(tx, info, origin);
  }) as Promise<EnrollOutcome>;
}

async function insertPending(sql: SqlLike, info: DeviceInfo, origin: EnrollOrigin): Promise<FbChatEnrollAnswer> {
  const deviceId = randomBytes(9).toString('hex');
  const token = randomBytes(32).toString('base64url');
  const code = pairingCode();
  await sql`
    INSERT INTO fb_chat_devices
      (id, token_hash, code, label, fb_uid, ext_version, created_ip, ip_key, user_agent)
    VALUES
      (${deviceId}, ${sha256hex(token)}, ${code}, ${info.label ?? ''}, ${info.fbUid}, ${info.extVersion},
       ${origin.ip}, ${origin.ipKey}, ${origin.userAgent})`;
  return { deviceId, token, code, status: 'pending' };
}

/** True when the header's bearer is a device's rather than an OAuth token. */
export function isDeviceBearer(header: string | undefined): boolean {
  return /^bearer\s+/i.test(header ?? '') && header!.replace(/^bearer\s+/i, '').startsWith(FB_CHAT_DEVICE_BEARER_PREFIX);
}

export type DeviceRow = { id: string; code: string; status: FbChatDeviceStatus };

/** The device a `fbd_<id>_<token>` bearer names, or null when it names none. */
export async function deviceForBearer(sql: SqlLike, header: string): Promise<DeviceRow | null> {
  const bearer = header.replace(/^bearer\s+/i, '').trim();
  const m = /^fbd_([0-9a-f]{18})_([A-Za-z0-9_-]{43})$/.exec(bearer);
  if (!m) return null;
  const [row] = await sql<DeviceRow[]>`
    SELECT id, code, status FROM fb_chat_devices
     WHERE id = ${m[1]!} AND token_hash = ${sha256hex(m[2]!)}`;
  return row ?? null;
}

/** Notes the device was heard from, and what it now says about itself. */
export async function helloDevice(sql: SqlLike, id: string, info: DeviceInfo): Promise<void> {
  await sql`
    UPDATE fb_chat_devices SET
      last_seen_at = NOW(),
      label = COALESCE(${info.label}, label),
      fb_uid = COALESCE(${info.fbUid}, fb_uid),
      ext_version = COALESCE(${info.extVersion}, ext_version)
     WHERE id = ${id}`;
}

/** Marks an approved device seen, at most once a minute, from the push routes. */
export async function touchDevice(sql: SqlLike, id: string): Promise<void> {
  await sql`
    UPDATE fb_chat_devices SET last_seen_at = NOW()
     WHERE id = ${id} AND last_seen_at < NOW() - INTERVAL '1 minute'`;
}

export async function listDevices(sql: SqlLike): Promise<FbChatDeviceRow[]> {
  // matches_account: the Facebook user the device reports is an account the
  // hub already has. relayed_by: another approved Chrome relays it now, so
  // approving this one would disconnect that one. The device reports the
  // user itself and anyone may enroll, so such a request's pairing code is
  // withheld: the approver has to read it off the Chrome they are connecting.
  return sql<FbChatDeviceRow[]>`
    SELECT d.id,
           CASE WHEN d.status <> 'approved' AND h.id IS NOT NULL THEN NULL ELSE d.code END AS code,
           d.status, d.label, d.fb_uid, d.ext_version, d.created_ip, d.user_agent,
           d.created_at, d.last_seen_at, u.name AS decided_by, d.decided_at,
           CASE WHEN a.id IS NULL THEN NULL
                ELSE jsonb_build_object(
                  'id', a.id::int, 'no', a.no, 'label', a.label,
                  'relayed_by', CASE WHEN h.id IS NULL THEN NULL
                    ELSE jsonb_build_object('id', h.id, 'label', h.label, 'last_seen_at', h.last_seen_at) END)
           END AS matches_account
      FROM fb_chat_devices d LEFT JOIN users u ON u.id = d.decided_by
      LEFT JOIN fb_chat_accounts a ON a.fb_uid = d.fb_uid
      LEFT JOIN fb_chat_devices h
        ON 'device:' || h.id = a.client_id AND h.status = 'approved' AND h.id <> d.id
     ORDER BY (d.status = 'pending') DESC, d.created_at DESC`;
}

export type DeviceDecision = 'approve' | 'reject' | 'revoke';

const DECISIONS: Record<DeviceDecision, { to: FbChatDeviceStatus; from: FbChatDeviceStatus[] }> = {
  approve: { to: 'approved', from: ['pending', 'rejected', 'revoked'] },
  reject: { to: 'rejected', from: ['pending'] },
  revoke: { to: 'revoked', from: ['approved'] },
};

/** Applies a manager's decision. False when the device is not in a state it applies to. */
export async function decideDevice(sql: SqlLike, id: string, decision: DeviceDecision, userId: string): Promise<boolean> {
  const { to, from } = DECISIONS[decision];
  const rows = await sql`
    UPDATE fb_chat_devices SET status = ${to}, decided_by = ${userId}, decided_at = NOW()
     WHERE id = ${id} AND status = ANY(${from})
     RETURNING id`;
  return rows.length > 0;
}

export type ApproveOutcome = 'ok' | FbChatApproveRefusal;

const codeKey = (code: string) => code.toUpperCase().replace(/[^0-9A-Z]/g, '');

/**
 * Approves a device. When its Facebook user is an account the hub already
 * has and nobody approved relays it, this Chrome takes the account, and the
 * name and pause asked for are dropped, since the account keeps its own.
 *
 * When another approved Chrome relays it, approving would disconnect that
 * one on the word of a device that says who it is. That needs `takeOver`:
 * what the manager saw, so a request changed since is refused, and the
 * pairing code, which only the Chrome being connected shows.
 *
 * Otherwise the name and pause wait on the device for the account's first
 * push (services/fbChat.ts → touchAccount).
 */
export async function approveDevice(
  tx: postgres.TransactionSql, id: string, approval: FbChatDeviceApproval, userId: string,
): Promise<ApproveOutcome> {
  const [device] = await tx<{ fb_uid: string | null; code: string; label: string }[]>`
    SELECT fb_uid, code, label FROM fb_chat_devices
     WHERE id = ${id} AND status = ANY(${DECISIONS.approve.from}) FOR UPDATE`;
  if (!device) return 'conflict';
  const [account] = device.fb_uid === null ? [] : await tx<{
    id: number; no: number; label: string; holder_id: string | null; holder_label: string | null;
  }[]>`
    SELECT a.id::int AS id, a.no, a.label, h.id AS holder_id, h.label AS holder_label
      FROM fb_chat_accounts a
      LEFT JOIN fb_chat_devices h
        ON 'device:' || h.id = a.client_id AND h.status = 'approved' AND h.id <> ${id}
     WHERE a.fb_uid = ${device.fb_uid} FOR UPDATE OF a`;
  const take = approval.takeOver;
  // What the manager decided on is not what the row says now.
  if (take && (take.fbUid !== device.fb_uid || take.accountId !== account?.id
      || take.fromDeviceId !== account?.holder_id)) return 'device_changed';
  if (account?.holder_id) {
    if (!take) return 'takeover_required';
    if (codeKey(take.code) !== codeKey(device.code)) return 'wrong_code';
    await tx`
      UPDATE fb_chat_devices SET status = 'revoked', decided_by = ${userId}, decided_at = NOW()
       WHERE id = ${account.holder_id} AND status = 'approved'`;
    const [by] = await tx<{ name: string | null }[]>`SELECT name FROM users WHERE id = ${userId}`;
    const detail = { from_device: account.holder_id, to_device: id, by: userId } as postgres.JSONValue;
    // The alert goes to the hub's Telegram group, where a replacement nobody
    // on the team made gets noticed.
    await tx`
      INSERT INTO fb_chat_events (account_id, kind, detail, alert)
      VALUES (${account.id}, 'device_takeover', ${tx.json(detail)},
              ${`🔁 #${account.no} ${account.label}: now relayed by "${device.label || id}", approved by ${by?.name ?? 'a manager'}. "${account.holder_label || account.holder_id}" was disconnected.`})`;
  }
  if (account) {
    await tx`UPDATE fb_chat_accounts SET client_id = ${`device:${id}`} WHERE id = ${account.id}`;
  }
  await tx`
    UPDATE fb_chat_devices SET
      status = 'approved', decided_by = ${userId}, decided_at = NOW(),
      account_label = ${account ? null : approval.label ?? null},
      start_paused = ${account ? false : approval.startPaused ?? false}
     WHERE id = ${id}`;
  return 'ok';
}

/** Forgets a device. Its extension, if still running, enrolls again. */
export async function deleteDevice(sql: SqlLike, id: string): Promise<boolean> {
  const rows = await sql`DELETE FROM fb_chat_devices WHERE id = ${id} RETURNING id`;
  return rows.length > 0;
}
