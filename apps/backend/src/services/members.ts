// Persistence + business logic for team members. No HTTP concerns here —
// callers pass in the `sql` client returned by `getDb(env)` so the same
// functions are usable from routes, scripts, or tests.

import type { Sql } from 'postgres';
import type { SqlLike } from '../db';
import { UUID_RE } from '../lib/pagination';
import { epochSeconds, hashPassword, generateTempPassword, revokeUserRefreshTokens } from '../auth';
import { revokeUserOAuthTokens } from '../oauth/tokens';
import { effUnitCost, poFeeBasis } from '../lib/po-cost';

export type MemberRole = 'manager' | 'purchaser' | 'ebay';

export class LastManagerError extends Error {
  constructor() {
    super("Can't remove the last active manager");
    this.name = 'LastManagerError';
  }
}

// Every change to active-manager membership runs under one advisory lock and
// counts under it: the count is only true for as long as the lock is held.
// Locking each target's own row did not protect the invariant — two managers
// demoting themselves at once each saw the other still standing, and both
// succeeded, leaving nobody who could put either back.
async function assertNotLastManagerTx(tx: SqlLike, id: string): Promise<void> {
  await tx`SELECT pg_advisory_xact_lock(hashtext('members:active-managers'))`;
  const [target] = await tx<{ role: MemberRole; active: boolean }[]>`
    SELECT role, active FROM users WHERE id = ${id}
  `;
  if (!target || target.role !== 'manager' || !target.active) return;
  if ((await countOtherActiveManagers(tx, id)) === 0) throw new LastManagerError();
}

export interface MemberSummary {
  id: string;
  email: string;
  name: string;
  initials: string;
  role: MemberRole;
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
  role: MemberRole;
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
  role?: MemberRole;
  ebayAccess?: boolean;
  active?: boolean;
  password?: string;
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
    const [r] = await tx<{ id: string }[]>`
      INSERT INTO users (email, name, initials, role, ebay_access, team, phone, title, password_hash)
      VALUES (
        ${input.email.trim().toLowerCase()}, ${input.name}, ${initials}, ${input.role},
        ${input.role === 'purchaser' && input.ebayAccess === true},
        ${input.team ?? null}, ${input.phone ?? null}, ${input.title ?? null}, ${hash}
      )
      RETURNING id
    `;
    if (input.ebayAccess === true) await grantEbayDeskTx(tx, r.id, actorId);
    return r.id;
  });
  return { id, password };
}

// `ebay_access` is written with the extra until the column is dropped, so a
// build from before extras reads the same answer. A trigger (0305) makes the
// extra from the column, without knowing who gave it; this names them.
async function grantEbayDeskTx(tx: SqlLike, id: string, actorId: string | null): Promise<void> {
  await tx`
    INSERT INTO member_access (user_id, access, granted_by)
    SELECT id, 'ebay.view', ${actorId} FROM users WHERE id = ${id} AND role = 'purchaser'
    ON CONFLICT (user_id, access) DO UPDATE SET granted_by = EXCLUDED.granted_by
  `;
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
  const endsManagership = input.active === false || (input.role !== undefined && input.role !== 'manager');
  await sql.begin(async (tx) => {
    if (endsManagership) await assertNotLastManagerTx(tx, id);
    // An OAuth token's scopes were ceilinged by the role it was granted under;
    // a demotion has to end them now rather than at the next refresh. The cv
    // bump stops the access tokens already issued — cookie sessions read the
    // role from the row anyway and just re-mint.
    const [cur] = await tx<{ role: MemberRole; hadEbay: boolean }[]>`
      SELECT role, EXISTS (
               SELECT 1 FROM member_access ma WHERE ma.user_id = users.id AND ma.access = 'ebay.view'
             ) AS "hadEbay"
      FROM users WHERE id = ${id} FOR UPDATE`;
    // Becoming the eBay operator drops every scope too (restrictScopesToRole).
    const demoted = input.role !== undefined && input.role !== cur?.role
      && (cur?.role === 'manager' || input.role === 'ebay');
    const bumpsCv = endsSessions || demoted;
    await tx`
      UPDATE users SET
        name               = COALESCE(${input.name ?? null},       name),
        team               = COALESCE(${input.team ?? null},       team),
        phone              = COALESCE(${input.phone ?? null},      phone),
        title              = COALESCE(${input.title ?? null},      title),
        role               = COALESCE(${input.role ?? null},       role),
        -- Cleared on leaving purchaser, so a later move back starts without it.
        ebay_access        = COALESCE(${input.role ?? null}, role) = 'purchaser'
                             AND COALESCE(${input.ebayAccess ?? null}, ebay_access),
        active             = COALESCE(${input.active ?? null},     active),
        password_hash      = COALESCE(${hash},                     password_hash),
        tokens_valid_after = COALESCE(to_timestamp(${resetAt}),    tokens_valid_after),
        credential_version = credential_version + (CASE WHEN ${bumpsCv} THEN 1 ELSE 0 END)
      WHERE id = ${id}
    `;
    // A role change cleared the extras (0305's trigger), so this grant is new.
    const roleChanged = input.role !== undefined && input.role !== cur?.role;
    if (input.ebayAccess === true && (roleChanged || !cur?.hadEbay)) await grantEbayDeskTx(tx, id, actorId);
    if (input.ebayAccess === false) {
      await tx`DELETE FROM member_access WHERE user_id = ${id} AND access = 'ebay.view'`;
    }
    if (endsSessions) await revokeUserRefreshTokens(tx, id);
    if (bumpsCv) await revokeUserOAuthTokens(tx, id);
  });
}

export async function getMemberStatus(
  sql: Sql,
  id: string,
): Promise<{ role: MemberRole; active: boolean } | null> {
  const r = await sql`SELECT role, active FROM users WHERE id = ${id}`;
  if (r.length === 0) return null;
  const row = r[0] as { role: MemberRole; active: boolean };
  return { role: row.role, active: row.active };
}

// Number of active managers other than the given id. Used by the soft-delete
// safeguard so we don't deactivate the last manager.
export async function countOtherActiveManagers(sql: SqlLike, exceptId: string): Promise<number> {
  const r = await sql`
    SELECT COUNT(*)::int AS n FROM users
    WHERE role = 'manager' AND active = TRUE AND id <> ${exceptId}
  `;
  return (r[0] as { n: number }).n;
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

// Soft-delete. Returns true if a row was updated, false if no such user.
export async function deactivateMember(sql: Sql, id: string): Promise<boolean> {
  let updated = false;
  // Wrap deactivation + token revoke in a single transaction so they are
  // always consistent: a crash between the two would leave a deactivated
  // user whose refresh tokens can still mint new access tokens.
  await sql.begin(async (tx) => {
    await assertNotLastManagerTx(tx, id);
    // The version bump outlives a later reactivation: tokens minted before
    // the deactivation stay dead instead of coming back with the account.
    const r = await tx`
      UPDATE users SET active = FALSE, credential_version = credential_version + 1
      WHERE id = ${id} RETURNING id
    `;
    if (r.length === 0) return; // no such user — nothing to revoke
    updated = true;
    // Close the refresh path immediately so they can't mint new access tokens.
    // (Their current access token still expires naturally within its TTL — and
    // authMiddleware re-checks `active = TRUE` on every request, so the block
    // takes effect on their very next call regardless.)
    await revokeUserRefreshTokens(tx, id);
    await revokeUserOAuthTokens(tx, id);
  });
  return updated;
}
