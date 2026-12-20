// Roles, members' extra accesses, the gate's mode and the history of all
// three. Every write runs under one advisory lock (beginAccessWriteTx): what each of
// them checks (who is the last manager, who holds a role, whether the gate
// refuses yet) is something another of them changes.

import type { Sql } from 'postgres';
import {
  ALL_ACCESS, GRANTABLE_ACCESS, builtInAccess, parseAccess, withoutOrphans,
  type AccessEvent, type AccessEventKind, type AccessKey,
} from '@recycle-erp/shared';
import type { SqlLike } from '../db';
import { accessFrom, liveAccess } from '../lib/access';
import { AccessRefusal } from '../lib/accessRefusal';
import { forgetGateMode, storedGateMode, type GateMode } from '../lib/accessGate';
import { UUID_RE } from '../lib/pagination';
import { revokeUserOAuthTokens } from '../oauth/tokens';
import type { Role } from '../types';

const ROLE_NAME_MAX = 40;
const HISTORY_LIMIT = 200;
// The one role whose set is every access, so there is nothing to edit.
const LOCKED_ROLE_ID = 'manager';

/**
 * How every access write begins: the lock, then the actor again. The route
 * checked them before the wait, and what it waited for may have been their own
 * demotion. A null actor is a script, with nobody to check.
 */
export async function beginAccessWriteTx(tx: SqlLike, actorId: string | null): Promise<void> {
  await tx`SELECT pg_advisory_xact_lock(hashtext('members:active-managers'))`;
  if (actorId === null) return;
  const actor = await liveAccess(tx, actorId);
  if (!actor?.access.includes('access.manage')) throw new AccessRefusal(403, 'Forbidden');
}

// While the gate only logs, a custom role would still reach whatever a handler
// leaves to it, so nothing but today's roles and the eBay desk can be given.
async function assertEnforcingTx(tx: SqlLike): Promise<void> {
  if ((await storedGateMode(tx)) !== 'enforce') {
    throw new AccessRefusal(409, 'Turn on access limits first', 'gate_not_enforced');
  }
}

type RoleRow = { id: string; name: string; builtIn: boolean; access: AccessKey[] };

async function roleTx(tx: SqlLike, id: string): Promise<RoleRow | null> {
  const [row] = await tx<(Omit<RoleRow, 'access'> & { stored: string[] })[]>`
    SELECT id, name, built_in AS "builtIn",
           ARRAY(SELECT access FROM role_access WHERE role_id = roles.id) AS stored
    FROM roles WHERE id = ${id}`;
  if (!row) return null;
  const { stored, ...role } = row;
  return { ...role, access: accessFrom(role.id, stored) };
}

/** The role a member is being given, if it may be given now. */
export async function assignableRoleTx(tx: SqlLike, id: string): Promise<RoleRow> {
  const role = await roleTx(tx, id);
  if (!role) throw new AccessRefusal(400, 'Unknown role');
  if (!role.builtIn) await assertEnforcingTx(tx);
  return role;
}

type NewEvent = {
  kind: AccessEventKind;
  actorId: string | null;
  role?: { id: string; name: string };
  roleNameBefore?: string | null;
  userId?: string;
  before?: readonly string[] | null;
  after?: readonly string[] | null;
};

// clock_timestamp(), not NOW(): a write that waited for the lock began before
// the one it waited for, and would sort ahead of it.
export async function recordEventTx(tx: SqlLike, e: NewEvent): Promise<void> {
  await tx`
    INSERT INTO access_events
      (created_at, actor_id, kind, role_id, role_name, role_name_before, user_id, before, after)
    VALUES
      (clock_timestamp(), ${e.actorId}, ${e.kind}, ${e.role?.id ?? null}, ${e.role?.name ?? null},
       ${e.roleNameBefore ?? null}, ${e.userId ?? null},
       ${e.before ? [...e.before] : null}::text[], ${e.after ? [...e.after] : null}::text[])`;
}

async function history(sql: SqlLike, of: { roleId: string } | { userId: string }): Promise<AccessEvent[]> {
  const rows = await sql<(Omit<AccessEvent, 'actor' | 'at'> & {
    at: Date; actorId: string | null; actorName: string | null;
  })[]>`
    SELECT e.id, e.created_at AS at, e.actor_id AS "actorId", a.name AS "actorName", e.kind,
           e.role_id AS "roleId", e.role_name AS "roleName", e.role_name_before AS "roleNameBefore",
           e.user_id AS "userId", e.before, e.after
    FROM access_events e LEFT JOIN users a ON a.id = e.actor_id
    WHERE ${'roleId' in of
      ? sql`e.role_id = ${of.roleId} AND e.kind IN ('role_created', 'role_edited', 'role_deleted')`
      : sql`e.user_id = ${of.userId}`}
    ORDER BY e.created_at DESC
    LIMIT ${HISTORY_LIMIT}`;
  return rows.map(({ actorId, actorName, at, ...e }) => ({
    ...e,
    at: at.toISOString(),
    actor: actorId === null ? null : { id: actorId, name: actorName ?? '' },
  }));
}

// ── Asked-for values ────────────────────────────────────────────────────────

/** The list as given, once each in registry order; refused if it holds anything but a grantable key. */
function grantable(asked: unknown, field: string): AccessKey[] {
  if (!Array.isArray(asked)) throw new AccessRefusal(400, `${field} must be a list of accesses`);
  const known: readonly unknown[] = GRANTABLE_ACCESS;
  if (!asked.every((key) => known.includes(key))) {
    throw new AccessRefusal(400, `${field} holds an access that can't be given`);
  }
  return parseAccess(asked as string[]);
}

async function freeNameTx(tx: SqlLike, asked: unknown, exceptId: string | null): Promise<string> {
  const name = typeof asked === 'string' ? asked.trim() : '';
  if (name.length === 0 || name.length > ROLE_NAME_MAX) {
    throw new AccessRefusal(400, `name must be 1–${ROLE_NAME_MAX} characters`);
  }
  const taken = await tx`
    SELECT 1 FROM roles WHERE lower(name) = lower(${name}) AND id IS DISTINCT FROM ${exceptId}`;
  if (taken.length > 0) throw new AccessRefusal(409, `There is already a role called ${name}`);
  return name;
}

const without = (a: readonly AccessKey[], b: readonly AccessKey[]): AccessKey[] => a.filter((k) => !b.includes(k));

// ── Roles ───────────────────────────────────────────────────────────────────

export type RoleSummary = RoleRow & { locked: boolean; members: { id: string; name: string }[] };

export async function listRoles(sql: Sql): Promise<{ mode: GateMode; roles: RoleSummary[] }> {
  const rows = await sql<{
    id: string; name: string; builtIn: boolean; stored: string[]; members: { id: string; name: string }[];
  }[]>`
    SELECT r.id, r.name, r.built_in AS "builtIn",
           ARRAY(SELECT access FROM role_access WHERE role_id = r.id) AS stored,
           COALESCE((
             SELECT json_agg(json_build_object('id', u.id, 'name', u.name) ORDER BY u.name)
             FROM users u WHERE u.role_id = r.id AND u.active
           ), '[]'::json) AS members
    FROM roles r
    ORDER BY array_position(ARRAY['manager', 'purchaser', 'ebay'], r.id), lower(r.name)`;
  return {
    mode: await storedGateMode(sql),
    roles: rows.map(({ stored, ...r }) => ({
      ...r, locked: r.id === LOCKED_ROLE_ID, access: accessFrom(r.id, stored),
    })),
  };
}

export async function createRole(
  sql: Sql, input: { name?: unknown; access?: unknown }, actorId: string,
): Promise<{ id: string }> {
  const access = withoutOrphans(grantable(input.access ?? [], 'access'));
  return sql.begin(async (tx) => {
    await beginAccessWriteTx(tx, actorId);
    const name = await freeNameTx(tx, input.name, null);
    await assertEnforcingTx(tx);
    const id = crypto.randomUUID();
    await tx`INSERT INTO roles (id, name) VALUES (${id}, ${name})`;
    await tx`INSERT INTO role_access (role_id, access) SELECT ${id}, unnest(${access}::text[])`;
    await recordEventTx(tx, { kind: 'role_created', actorId, role: { id, name }, after: access });
    return { id };
  });
}

export async function editRole(
  sql: Sql, id: string, input: { name?: unknown; access?: unknown }, actorId: string,
): Promise<void> {
  if (input.name === undefined && input.access === undefined) {
    throw new AccessRefusal(400, 'name or access required');
  }
  const asked = input.access === undefined ? null : withoutOrphans(grantable(input.access, 'access'));
  await sql.begin(async (tx) => {
    await beginAccessWriteTx(tx, actorId);
    const role = await roleTx(tx, id);
    if (!role) throw new AccessRefusal(404, 'Role not found');
    if (asked && id === LOCKED_ROLE_ID) throw new AccessRefusal(400, "The Manager role's accesses can't be changed");
    const name = input.name === undefined ? role.name : await freeNameTx(tx, input.name, id);
    const access = asked ?? role.access;
    const added = without(access, role.access);
    const removed = without(role.access, access);
    const resized = added.length > 0 || removed.length > 0;
    if (!resized && name === role.name) return;
    if (resized && role.builtIn) await assertEnforcingTx(tx);

    await tx`UPDATE roles SET name = ${name}, updated_at = NOW() WHERE id = ${id}`;
    // Only the difference: a key saved by a later build isn't shown here, so
    // whoever saves this can't have meant to take it away.
    await tx`DELETE FROM role_access WHERE role_id = ${id} AND access = ANY(${removed}::text[])`;
    await tx`
      INSERT INTO role_access (role_id, access) SELECT ${id}, unnest(${added}::text[])
      ON CONFLICT DO NOTHING`;
    if (removed.length > 0) await endConnectorsTx(tx, id, removed);
    await recordEventTx(tx, {
      kind: 'role_edited', actorId, role: { id, name },
      roleNameBefore: name === role.name ? null : role.name,
      before: role.access, after: access,
    });
  });
}

// A connector's scopes were cut to what its owner held when it was approved,
// so losing an access ends it, for each member of the role who has no extra
// that still gives it. The version bump stops the access tokens already out;
// a cookie session refreshes past it.
async function endConnectorsTx(tx: SqlLike, roleId: string, removed: readonly AccessKey[]): Promise<void> {
  // In id order, as a warehouse delete takes them: an UPDATE locks rows as it
  // meets them, and two of those can each hold what the other waits for.
  await tx`SELECT 1 FROM users WHERE role_id = ${roleId} ORDER BY id FOR NO KEY UPDATE`;
  const lost = await tx<{ id: string }[]>`
    UPDATE users SET credential_version = credential_version + 1
    WHERE role_id = ${roleId} AND EXISTS (
      SELECT 1 FROM unnest(${[...removed]}::text[]) k
      WHERE NOT EXISTS (SELECT 1 FROM member_access ma WHERE ma.user_id = users.id AND ma.access = k)
    )
    RETURNING id`;
  for (const { id } of lost) await revokeUserOAuthTokens(tx, id);
}

export async function deleteRole(sql: Sql, id: string, actorId: string): Promise<void> {
  await sql.begin(async (tx) => {
    await beginAccessWriteTx(tx, actorId);
    const role = await roleTx(tx, id);
    if (!role) throw new AccessRefusal(404, 'Role not found');
    if (role.builtIn) throw new AccessRefusal(400, "A built-in role can't be deleted");
    const holders = await holderNames(tx, tx`role_id = ${id}`);
    if (holders) throw new AccessRefusal(409, `${role.name} is still held by ${holders}`, 'role_in_use');
    await tx`DELETE FROM roles WHERE id = ${id}`;
    await recordEventTx(tx, { kind: 'role_deleted', actorId, role, before: role.access });
  });
}

// Archived members count: their role is kept, and comes back with them.
async function holderNames(tx: SqlLike, where: ReturnType<SqlLike>): Promise<string> {
  const rows = await tx<{ name: string; active: boolean }[]>`
    SELECT name, active FROM users WHERE ${where} ORDER BY name`;
  return rows.map((u) => (u.active ? u.name : `${u.name} (archived)`)).join(', ');
}

export const roleHistory = (sql: Sql, id: string): Promise<AccessEvent[]> => history(sql, { roleId: id });

export async function setGateMode(sql: Sql, mode: unknown, actorId: string): Promise<void> {
  if (mode !== 'log' && mode !== 'enforce') throw new AccessRefusal(400, 'mode must be log or enforce');
  await sql.begin(async (tx) => {
    await beginAccessWriteTx(tx, actorId);
    const before = await storedGateMode(tx);
    if (before === mode) return;
    if (mode === 'log') await assertNothingCustomTx(tx);
    await tx`
      INSERT INTO workspace_settings (key, value, updated_at) VALUES ('access_gate', ${tx.json(mode)}, NOW())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`;
    await recordEventTx(tx, { kind: 'mode', actorId, before: [before], after: [mode] });
  });
  forgetGateMode();
}

async function assertNothingCustomTx(tx: SqlLike): Promise<void> {
  const refuse = (what: string) => new AccessRefusal(409, `Access limits can't be turned off while ${what}`, 'custom_access_in_use');
  const onCustom = await holderNames(tx, tx`role_id IN (SELECT id FROM roles WHERE NOT built_in)`);
  if (onCustom) throw refuse(`a custom role is held by ${onCustom}`);
  const widening = without(GRANTABLE_ACCESS, ['ebay.view']);
  const withExtras = await holderNames(tx, tx`
    id IN (SELECT user_id FROM member_access WHERE access = ANY(${widening}::text[]))`);
  if (withExtras) throw refuse(`extra accesses are held by ${withExtras}`);
  for (const id of ['purchaser', 'ebay'] as const) {
    const role = (await roleTx(tx, id))!;
    if (role.access.join() !== builtInAccess(id).join()) throw refuse(`${role.name} has been changed`);
  }
}

// ── A member's extras ───────────────────────────────────────────────────────

export type MemberHeld = {
  id: string; role: Role; active: boolean;
  roleRow: RoleRow;
  extras: AccessKey[];
};

/** The member with what they hold, their row locked; null if there is none. */
export async function findMemberTx(tx: SqlLike, id: string): Promise<MemberHeld | null> {
  const [row] = UUID_RE.test(id) ? await tx<{ role: Role; role_id: string; active: boolean }[]>`
    SELECT role, role_id, active FROM users WHERE id = ${id} FOR UPDATE` : [];
  if (!row) return null;
  const stored = await tx<{ access: string }[]>`SELECT access FROM member_access WHERE user_id = ${id}`;
  return {
    id, role: row.role, active: row.active,
    roleRow: (await roleTx(tx, row.role_id))!,
    extras: grantableOf(stored.map((s) => s.access)),
  };
}

export async function memberTx(tx: SqlLike, id: string): Promise<MemberHeld> {
  const member = await findMemberTx(tx, id);
  if (!member) throw new AccessRefusal(404, 'Member not found');
  return member;
}

const grantableOf = (stored: readonly string[]): AccessKey[] =>
  parseAccess(stored).filter((k) => GRANTABLE_ACCESS.includes(k));

/** Whether someone holding `before` would lose any of it. */
export const loses = (before: readonly AccessKey[], after: readonly AccessKey[]): boolean =>
  without(before, after).length > 0;

// After any role change, never in the same statement: 0305's triggers clear
// the extras and ebay_access of a member whose role_id moves. ebay_access is
// written with the extra until the column is dropped, so an older build reads
// the same answer; on any other role it means nothing, and stays off.
export async function writeExtrasTx(
  tx: SqlLike, id: string, before: readonly AccessKey[], after: readonly AccessKey[], actorId: string | null,
): Promise<void> {
  await tx`DELETE FROM member_access WHERE user_id = ${id} AND access = ANY(${without(before, after)}::text[])`;
  await tx`
    INSERT INTO member_access (user_id, access, granted_by)
    SELECT ${id}, unnest(${without(after, before)}::text[]), ${actorId}
    ON CONFLICT DO NOTHING`;
  await tx`
    UPDATE users SET ebay_access = (role = 'purchaser' AND ${after.includes('ebay.view')})
    WHERE id = ${id} AND ebay_access <> (role = 'purchaser' AND ${after.includes('ebay.view')})`;
}

export async function setMemberExtras(sql: Sql, id: string, asked: unknown, actorId: string): Promise<void> {
  const keys = grantable(asked, 'extras');
  await sql.begin(async (tx) => {
    await beginAccessWriteTx(tx, actorId);
    const member = await memberTx(tx, id);
    if (member.roleRow.id === LOCKED_ROLE_ID && keys.length > 0) {
      throw new AccessRefusal(400, 'A manager already has every access');
    }
    // The tab an extra is a part of may come from the role.
    const after = without(withoutOrphans([...member.roleRow.access, ...keys]), member.roleRow.access);
    if (after.some((k) => k !== 'ebay.view')) await assertEnforcingTx(tx);
    if (!loses(member.extras, after) && !loses(after, member.extras)) return;
    await writeExtrasTx(tx, id, member.extras, after, actorId);
    if (loses(member.extras, [...member.roleRow.access, ...after])) {
      await tx`UPDATE users SET credential_version = credential_version + 1 WHERE id = ${id}`;
      await revokeUserOAuthTokens(tx, id);
    }
    await recordEventTx(tx, {
      kind: 'member_extras', actorId, role: member.roleRow, userId: id, before: member.extras, after,
    });
  });
}

export type MemberAccess = {
  roleId: string;
  roleAccess: AccessKey[];
  extras: { access: AccessKey; grantedBy: { id: string; name: string } | null; grantedAt: Date }[];
  history: AccessEvent[];
};

export async function memberAccess(sql: Sql, id: string): Promise<MemberAccess> {
  const [user] = UUID_RE.test(id)
    ? await sql<{ roleId: string }[]>`SELECT role_id AS "roleId" FROM users WHERE id = ${id}` : [];
  if (!user) throw new AccessRefusal(404, 'Member not found');
  const extras = await sql<MemberAccess['extras']>`
    SELECT ma.access, ma.granted_at AS "grantedAt",
           CASE WHEN g.id IS NOT NULL THEN json_build_object('id', g.id, 'name', g.name) END AS "grantedBy"
    FROM member_access ma LEFT JOIN users g ON g.id = ma.granted_by
    WHERE ma.user_id = ${id} AND ma.access = ANY(${[...GRANTABLE_ACCESS]}::text[])`;
  return {
    roleId: user.roleId,
    roleAccess: (await roleTx(sql, user.roleId))!.access,
    extras: [...extras].sort((a, b) => ALL_ACCESS.indexOf(a.access) - ALL_ACCESS.indexOf(b.access)),
    history: await history(sql, { userId: id }),
  };
}
