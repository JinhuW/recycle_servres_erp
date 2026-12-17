// Members admin — manager-only except `/names`, the bare picker list every
// role may read. Persistence + business logic lives in `services/members.ts`;
// this file owns the HTTP shape only.

import { Hono } from 'hono';
import { MAX_PASSWORD_LEN, MIN_PASSWORD_LEN } from '@recycle-erp/shared';
import { getDb } from '../db';
import { isEmail } from '../lib/email';
import { requireManager } from '../lib/role';
import {
  listMembers,
  createMember,
  updateMember,
  deactivateMember,
  getMemberStatus,
  countOtherActiveManagers,
  type MemberRole,
  type CreateMemberInput,
  type UpdateMemberInput, LastManagerError } from '../services/members';
import type { Env, User } from '../types';

const members = new Hono<{ Bindings: Env; Variables: { user: User } }>();

const VALID_ROLES: MemberRole[] = ['manager', 'purchaser', 'ebay'];

const TEXT_FIELDS = ['name', 'team', 'phone', 'title'] as const;

// A manager has the eBay desk already and the eBay operator has nothing else.
const EBAY_ACCESS_PURCHASERS_ONLY = 'Only a purchaser can be given the eBay desk';

// Shared field validation for create/update. Returns an error string for the
// first invalid field, or null when every supplied field is acceptable.
// Fields are only checked when present so a partial PATCH stays valid.
function validateMemberFields(f: {
  email?: unknown; role?: unknown; password?: unknown; active?: unknown;
  ebayAccess?: unknown;
  name?: unknown; team?: unknown; phone?: unknown; title?: unknown;
}): string | null {
  if (f.ebayAccess !== undefined && typeof f.ebayAccess !== 'boolean') {
    return 'ebayAccess must be true or false';
  }
  if (f.email !== undefined && (typeof f.email !== 'string' || !isEmail(f.email.trim()))) {
    return 'email is not a valid address';
  }
  if (f.role !== undefined && !VALID_ROLES.includes(f.role as MemberRole)) {
    return `role must be one of: ${VALID_ROLES.join(', ')}`;
  }
  // null keeps meaning "leave unchanged", as the update's COALESCE reads it.
  for (const k of TEXT_FIELDS) {
    if (f[k] !== undefined && f[k] !== null && typeof f[k] !== 'string') {
      return `${k} must be a string`;
    }
  }
  // Strictly boolean: Postgres would read the string 'false' as false, and the
  // lockout guards and session revoke key on `active === false`.
  if (f.active !== undefined && typeof f.active !== 'boolean') {
    return 'active must be true or false';
  }
  if (f.password !== undefined &&
      (typeof f.password !== 'string' ||
       f.password.length < MIN_PASSWORD_LEN || f.password.length > MAX_PASSWORD_LEN)) {
    return `password must be ${MIN_PASSWORD_LEN}–${MAX_PASSWORD_LEN} characters`;
  }
  return null;
}

// Deactivating or demoting the only active manager would lock everyone out of
// the admin pages.
async function lastManagerError(
  sql: ReturnType<typeof getDb>,
  id: string,
  target: { role: MemberRole; active: boolean },
): Promise<string | null> {
  if (target.role !== 'manager' || !target.active) return null;
  const others = await countOtherActiveManagers(sql, id);
  return others === 0 ? "Can't remove the last active manager" : null;
}

// Registered before the manager guard on purpose: the "Picked up by" picker on
// the hand-off dialog is for every role, and a purchaser collecting a colleague's
// order needs the names. Ids and names only — `listMembers` also computes each
// member's lifetime profit, which is neither theirs to see nor cheap.
members.get('/names', async (c) => {
  const sql = getDb(c.env);
  // Members who have left too, for a manager reading back a name a record
  // already holds: a payer on the book, an actor in the audit. The pickers
  // offer active members only.
  const includeInactive = c.req.query('includeInactive') === 'true' && c.var.user.role === 'manager';
  // The role rides along so a purchaser's Paid by picker can offer the
  // managers; who is a manager is no secret to anyone who can log in.
  const items = await sql<{ id: string; name: string; role: string; active: boolean }[]>`
    SELECT id, name, role, COALESCE(active, TRUE) AS active FROM users
    WHERE ${includeInactive ? sql`TRUE` : sql`COALESCE(active, TRUE)`} ORDER BY name
  `;
  return c.json({ items });
});

members.use('*', requireManager);

members.get('/', async (c) => {
  const includeInactive = c.req.query('includeInactive') === 'true';
  const sql = getDb(c.env);
  const items = await listMembers(sql, { includeInactive });
  return c.json({ items });
});

members.post('/', async (c) => {
  const body = (await c.req.json().catch(() => null)) as
    | Partial<CreateMemberInput>
    | null;
  if (!body?.email || !body?.name || !body?.role) {
    return c.json({ error: 'email, name, role required' }, 400);
  }
  const invalid = validateMemberFields(body);
  if (invalid) return c.json({ error: invalid }, 400);
  if (body.ebayAccess === true && body.role !== 'purchaser') {
    return c.json({ error: EBAY_ACCESS_PURCHASERS_ONLY }, 400);
  }
  const sql = getDb(c.env);
  try {
    const r = await createMember(sql, {
      email: body.email,
      name: body.name,
      role: body.role as MemberRole,
      ebayAccess: body.ebayAccess,
      team: body.team,
      phone: body.phone,
      title: body.title,
      password: body.password,
    }, c.var.user.id);
    return c.json(r, 201);
  } catch (err) {
    if ((err as { code?: string }).code !== '23505') throw err;
    const [dup] = await sql<{ active: boolean | null }[]>`
      SELECT active FROM users WHERE email = ${body.email.trim().toLowerCase()}
    `;
    return c.json({
      error: dup && dup.active === false
        ? 'A member with this email is archived — reactivate them instead of inviting again'
        : 'A member with this email already exists',
    }, 409);
  }
});

members.patch('/:id', async (c) => {
  const id = c.req.param('id');
  const body = (await c.req.json().catch(() => null)) as UpdateMemberInput | null;
  if (!body) return c.json({ error: 'invalid body' }, 400);
  const invalid = validateMemberFields(body);
  if (invalid) return c.json({ error: invalid }, 400);
  const sql = getDb(c.env);

  // Same lockout protections as DELETE: PATCH accepts {active} and {role}, so
  // it can deactivate or demote a manager just as destructively. Deactivating
  // ends the member's sessions too, inside updateMember's transaction.
  const deactivating = body.active === false;
  const demoting = body.role !== undefined && body.role !== 'manager';
  if (deactivating && id === c.var.user.id) {
    return c.json({ error: "You can't deactivate yourself" }, 400);
  }
  // Your own password changes through /api/me/password, which asks for the
  // current one; a stolen session must not be able to skip that here.
  if (body.password !== undefined && id === c.var.user.id) {
    return c.json({ error: 'Change your own password from your profile' }, 400);
  }
  if (deactivating || demoting || body.ebayAccess === true) {
    const target = await getMemberStatus(sql, id);
    if (!target) return c.json({ error: 'Member not found' }, 404);
    if (body.ebayAccess === true && (body.role ?? target.role) !== 'purchaser') {
      return c.json({ error: EBAY_ACCESS_PURCHASERS_ONLY }, 400);
    }
    const lastManager = await lastManagerError(sql, id, target);
    if (lastManager) return c.json({ error: lastManager }, 400);
  }

  // The pre-check above answers the ordinary case cheaply; the transaction's
  // own count, under the membership lock, is the one that holds under a race.
  try {
    await updateMember(sql, id, body, c.var.user.id);
  } catch (e) {
    if (e instanceof LastManagerError) return c.json({ error: e.message }, 400);
    throw e;
  }
  return c.json({ ok: true });
});

// Soft delete: deactivate the account so they can't sign in and disappear
// from the member picker, while keeping their order/audit history intact
// (orders.user_id is ON DELETE CASCADE, so a hard delete would wipe history).
members.delete('/:id', async (c) => {
  const id = c.req.param('id');
  if (id === c.var.user.id) {
    return c.json({ error: "You can't remove yourself" }, 400);
  }
  const sql = getDb(c.env);
  const target = await getMemberStatus(sql, id);
  if (!target) return c.json({ error: 'Member not found' }, 404);
  const lastManager = await lastManagerError(sql, id, target);
  if (lastManager) return c.json({ error: lastManager }, 400);
  let updated: boolean;
  try {
    updated = await deactivateMember(sql, id);
  } catch (e) {
    if (e instanceof LastManagerError) return c.json({ error: e.message }, 400);
    throw e;
  }
  if (!updated) return c.json({ error: 'Member not found' }, 404);
  return c.json({ ok: true });
});

export default members;
