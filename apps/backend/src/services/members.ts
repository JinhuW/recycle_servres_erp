// Persistence + business logic for team members. No HTTP concerns here —
// callers pass in the `sql` client returned by `getDb(env)` so the same
// functions are usable from routes, scripts, or tests.

import type { Sql } from 'postgres';
import { GRANTABLE_ACCESS, type AccessKey } from '@recycle-erp/shared';
import type { SqlLike } from '../db';
import { UUID_RE } from '../lib/pagination';
import { AccessRefusal } from '../lib/accessRefusal';
import { epochSeconds, hashPassword, generateTempPassword, revokeUserRefreshTokens } from '../auth';
import { revokeUserOAuthTokens } from '../oauth/tokens';
import { effUnitCost, poFeeBasis } from '../lib/po-cost';
import {
  assignableRoleTx, beginAccessWriteTx, findMemberTx, loses, memberTx, recordEventTx, writeExtrasTx, type MemberHeld,
} from './roles';

export type MemberRole = 'manager' | 'purchaser' | 'ebay';

// Every change to active-manager membership runs under one advisory lock and
// counts under it: the count is only true for as long as the lock is held.
// Locking each target's own row did not protect the invariant — two managers
// demoting themselves at once each saw the other still standing, and both
// succeeded, leaving nobody who could put either back.
async function assertNotLastManagerTx(tx: SqlLike, member: MemberHeld): Promise<void> {
  if (member.role !== 'manager' || !member.active) return;
  const [others] = await tx<{ n: number }[]>`
    SELECT COUNT(*)::int AS n FROM users
    WHERE role = 'manager' AND active = TRUE AND id <> ${member.id}`;
  if (others!.n === 0) throw new AccessRefusal(400, "Can't remove the last active manager");
}

export interface MemberSummary {
  id: string;
  email: string;
  name: string;
  initials: string;
  // The type the older checks read: a custom role is 'purchaser' here.
  role: MemberRole;
  roleId: string;
  roleName: string;
  // Accesses given to this member on top of the role.
  extraCount: number;
  // A purchaser who also works the eBay desk; false for the other roles.
  ebayAccess: boolean;
  team: string | null;
  phone: string | null;
  title: string | null;
  active: boolean;
  created_at: Date;
  last_seen_at: Date | null;
  defaultWarehouseId: string | null;
  order_count: number;
  lifetime_profit: number;
}

export interface ListMembersOptions {
  includeInactive?: boolean;
}

export interface CreateMemberInput {
  email: string;
  name: string;
  roleId: string;
  ebayAccess?: boolean;
  team?: string;
  phone?: string;
  title?: string;
  password?: string;
}

export interface UpdateMemberInput {
  name?: string;
  team?: string;
  phone?: string;
  title?: string;
  roleId?: string;
  // The type an older screen sends; see `targetRoleId`.
  legacyRole?: MemberRole;
  ebayAccess?: boolean;
  active?: boolean;
  password?: string;
}

// A custom role is stored as 'purchaser', and an older screen shows and sends
// it as such: only a different type is a move.
function targetRoleId(input: UpdateMemberInput, member: MemberHeld): string | undefined {
  if (input.roleId !== undefined) return input.roleId;
  return input.legacyRole !== undefined && input.legacyRole !== member.role ? input.legacyRole : undefined;
}

function initialsFor(name: string): string {
  return (
    name
      .split(/\s+/)
      .map(s => s[0]?.toUpperCase() ?? '')
      .join('')
      .slice(0, 2) || 'NA'
  );
}

export async function listMembers(
  sql: Sql,
  opts: ListMembersOptions = {},
): Promise<MemberSummary[]> {
  const activeFilter = opts.includeInactive ? sql`TRUE` : sql`u.active = TRUE`;
  // lifetime_profit: realized revenue from sell_order_lines of Done sell orders,
  // attributed to the purchaser who created the source order (order_lines → orders).
  // Uses a scalar subquery to avoid inflating order_count via the sell-side joins.
  const rows = await sql`
    SELECT u.id, u.email, u.name, u.initials, u.role,
           (u.role = 'purchaser' AND EXISTS (
             SELECT 1 FROM member_access ma WHERE ma.user_id = u.id AND ma.access = 'ebay.view'
           )) AS "ebayAccess",
           u.role_id AS "roleId",
           (SELECT r.name FROM roles r WHERE r.id = u.role_id) AS "roleName",
           (SELECT COUNT(*)::int FROM member_access ma
             WHERE ma.user_id = u.id AND ma.access = ANY(${[...GRANTABLE_ACCESS]}::text[])) AS "extraCount",
           u.team, u.phone, u.title,
           u.active, u.created_at,
           u.last_seen_at,
           u.default_warehouse_id AS "defaultWarehouseId",
           COUNT(DISTINCT o.id)::int AS order_count,
           COALESCE((
             SELECT SUM((sol.unit_price - ${effUnitCost(sql)}) * sol.qty)
             FROM orders po
             JOIN order_lines ol ON ol.order_id = po.id AND ol.found_of IS NULL
             JOIN sell_order_lines sol ON sol.inventory_id = ol.id
             JOIN sell_orders so ON so.id = sol.sell_order_id AND so.status = 'Done'
             ${poFeeBasis(sql)}
             WHERE po.user_id = u.id
           ), 0)::float AS lifetime_profit
    FROM users u
    LEFT JOIN orders o ON o.user_id = u.id
    WHERE ${activeFilter}
    GROUP BY u.id
    ORDER BY u.role DESC, u.name
  `;
  return rows as unknown as MemberSummary[];
}

// Returns the plaintext password the caller can share with the new member.
// Equal to `input.password` when supplied, otherwise a freshly generated
// temporary password. The caller is expected to surface this to the inviting
// manager once — it is not retrievable after creation.
export async function createMember(
  sql: Sql,
  input: CreateMemberInput,
  actorId: string | null = null,
): Promise<{ id: string; password: string }> {
  const password = input.password || generateTempPassword();
  const hash = await hashPassword(password);
  const initials = initialsFor(input.name);
  const id = await sql.begin(async (tx) => {
    await beginAccessWriteTx(tx, actorId);
    const role = await assignableRoleTx(tx, input.roleId);
    const extras = withEbayDesk([], input.ebayAccess, role);
    // users.role is left to 0305's trigger, which derives it from role_id.
    const [r] = await tx<{ id: string }[]>`
      INSERT INTO users (email, name, initials, role_id, role, team, phone, title, password_hash)
      VALUES (
        ${input.email.trim().toLowerCase()}, ${input.name}, ${initials}, ${role.id}, 'purchaser',
        ${input.team ?? null}, ${input.phone ?? null}, ${input.title ?? null}, ${hash}
      )
      RETURNING id
    `;
    await writeExtrasTx(tx, r!.id, [], extras, actorId);
    await recordEventTx(tx, { kind: 'member_role', actorId, role, userId: r!.id, before: [], after: extras });
    return r!.id;
  });
  return { id, password };
}

// The Members screen's eBay switch: one extra, left out when the role gives it.
function withEbayDesk(
  extras: AccessKey[], on: boolean | undefined, role: { id: string; access: AccessKey[] },
): AccessKey[] {
  if (on === undefined) return extras;
  const others = extras.filter((k) => k !== 'ebay.view');
  if (!on) return others;
  if (role.id === 'manager' || role.id === 'ebay') {
    throw new AccessRefusal(400, 'Only a purchaser can be given the eBay desk');
  }
  return role.access.includes('ebay.view') ? extras : [...others, 'ebay.view'];
}

export async function updateMember(
  sql: Sql,
  id: string,
  input: UpdateMemberInput,
  actorId: string | null = null,
): Promise<void> {
  const hash = input.password ? await hashPassword(input.password) : null;
  // A reset also kills the access tokens already issued, which revoking the
  // refresh side alone leaves alive until they expire.
  const resetAt = hash !== null ? epochSeconds() : null;
  // A password reset or a deactivation has to take the member's live sessions
  // with it, atomically: a crash between the two writes would leave old
  // (possibly stolen) tokens working against the new state.
  const endsSessions = hash !== null || input.active === false;
  await sql.begin(async (tx) => {
    await beginAccessWriteTx(tx, actorId);
    const member = await memberTx(tx, id);
    const roleId = targetRoleId(input, member);
    const moving = roleId !== undefined && roleId !== member.roleRow.id;
    const role = moving ? await assignableRoleTx(tx, roleId) : member.roleRow;
    if (moving || input.active === false) await assertNotLastManagerTx(tx, member);
    const kept = moving ? [] : member.extras;
    const extras = withEbayDesk(kept, input.ebayAccess, role);
    // An OAuth token's scopes were ceilinged by what the member held when it
    // was granted; losing any of it has to end them now rather than at the
    // next refresh. The cv bump stops the access tokens already issued —
    // cookie sessions read the access from the row anyway and just re-mint.
    const losing = loses([...member.roleRow.access, ...member.extras], [...role.access, ...extras]);
    const bumpsCv = endsSessions || losing;
    await tx`
      UPDATE users SET
        name               = COALESCE(${input.name ?? null},       name),
        team               = COALESCE(${input.team ?? null},       team),
        phone              = COALESCE(${input.phone ?? null},      phone),
        title              = COALESCE(${input.title ?? null},      title),
        role_id            = ${role.id},
        active             = COALESCE(${input.active ?? null},     active),
        password_hash      = COALESCE(${hash},                     password_hash),
        tokens_valid_after = COALESCE(to_timestamp(${resetAt}),    tokens_valid_after),
        credential_version = credential_version + (CASE WHEN ${bumpsCv} THEN 1 ELSE 0 END)
      WHERE id = ${id}
    `;
    if (input.ebayAccess !== undefined) await writeExtrasTx(tx, id, kept, extras, actorId);
    if (endsSessions) await revokeUserRefreshTokens(tx, id);
    if (bumpsCv) await revokeUserOAuthTokens(tx, id);
    if (moving || loses(extras, member.extras) || loses(member.extras, extras)) {
      await recordEventTx(tx, {
        kind: moving ? 'member_role' : 'member_extras', actorId, role, userId: id,
        roleNameBefore: moving ? member.roleRow.name : null,
        before: member.extras, after: extras,
      });
    }
  });
}

// Who may be named as having handled money: an RMB Flow entry's manager and
// who paid a PO's commission. Purchasers never handle it.
export async function isActiveManager(sql: SqlLike, userId: string): Promise<boolean> {
  if (typeof userId !== 'string' || !UUID_RE.test(userId)) return false;
  const rows = await sql`
    SELECT 1 FROM users
    WHERE id = ${userId} AND active = TRUE AND role = 'manager' LIMIT 1
  `;
  return rows.length > 0;
}

// Who a card can be handed to: an active employee who can open the board.
// The eBay operator is kept to the eBay desk, so a card given to one would
// sit where nobody sees it.
export async function canHoldAction(sql: SqlLike, userId: string): Promise<boolean> {
  if (typeof userId !== 'string' || !UUID_RE.test(userId)) return false;
  const rows = await sql`SELECT 1 FROM users WHERE id = ${userId} AND active = TRUE AND role <> 'ebay' LIMIT 1`;
  return rows.length > 0;
}

// Soft-delete. Deactivation and the token revokes are one transaction so they
// are always consistent: a crash between the two would leave a deactivated
// user whose refresh tokens can still mint new access tokens. Returns true if
// a row was updated, false if no such user.
export async function deactivateMember(sql: Sql, id: string, actorId: string | null = null): Promise<boolean> {
  return sql.begin(async (tx) => {
    await beginAccessWriteTx(tx, actorId);
    const member = await findMemberTx(tx, id);
    if (!member) return false;
    await assertNotLastManagerTx(tx, member);
    await tx`UPDATE users SET active = FALSE WHERE id = ${id}`;
    await endSessionsTx(tx, id);
    return true;
  });
}

// Ends every session and connector and changes nothing else: the password
// still signs in.
export async function signOutMember(sql: Sql, id: string, actorId: string): Promise<{ sessionsEnded: number }> {
  return sql.begin(async (tx) => {
    await beginAccessWriteTx(tx, actorId);
    const member = await memberTx(tx, id);
    const sessionsEnded = await endSessionsTx(tx, id);
    await recordEventTx(tx, { kind: 'signed_out', actorId, role: member.roleRow, userId: id });
    return { sessionsEnded };
  });
}

// Returns how many sign-ins were live. The version bump is what refuses the
// access tokens already issued, and outlives a later reactivation: tokens
// minted before stay dead instead of coming back with the account.
async function endSessionsTx(tx: SqlLike, id: string): Promise<number> {
  await tx`UPDATE users SET credential_version = credential_version + 1 WHERE id = ${id}`;
  const [live] = await tx<{ n: number }[]>`
    SELECT COUNT(DISTINCT family_id)::int AS n FROM refresh_tokens
    WHERE user_id = ${id} AND revoked_at IS NULL AND expires_at > NOW()`;
  await revokeUserRefreshTokens(tx, id);
  await revokeUserOAuthTokens(tx, id);
  return live!.n;
}
