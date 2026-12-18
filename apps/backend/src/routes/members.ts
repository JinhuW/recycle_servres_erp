// Members admin — manager-only except `/names`, the bare picker list every
// role may read. Persistence + business logic lives in `services/members.ts`;
// this file owns the HTTP shape only.

import { Hono } from 'hono';
import { MAX_PASSWORD_LEN, MIN_PASSWORD_LEN } from '@recycle-erp/shared';
import { getDb } from '../db';
import { isEmail } from '../lib/email';
import { requireAccess } from '../lib/access';
import { answerRefusal, jsonBody } from '../lib/accessRefusal';
import {
  listMembers,
  createMember,
  updateMember,
  deactivateMember,
  signOutMember,
  type MemberRole,
  type CreateMemberInput,
  type UpdateMemberInput,
} from '../services/members';
import { memberAccess, setMemberExtras } from '../services/roles';
import type { Env, User } from '../types';

const members = new Hono<{ Bindings: Env; Variables: { user: User } }>();

const VALID_ROLES: MemberRole[] = ['manager', 'purchaser', 'ebay'];

const TEXT_FIELDS = ['name', 'team', 'phone', 'title'] as const;

// Screens from before roles were editable send the type as `role`, and show a
// custom role as the purchaser it reads as. So `role` moves a member only to a
// different type; the same type sent back is not a move off a custom role.
type RoleInput = { role?: MemberRole; roleId?: string };

// Shared field validation for create/update. Returns an error string for the
// first invalid field, or null when every supplied field is acceptable.
// Fields are only checked when present so a partial PATCH stays valid.
function validateMemberFields(f: {
  email?: unknown; role?: unknown; roleId?: unknown; password?: unknown; active?: unknown;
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
  if (f.roleId !== undefined && typeof f.roleId !== 'string') {
    return 'roleId must be a role id';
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

members.use('*', requireAccess('access.manage'));

members.get('/', async (c) => {
  const includeInactive = c.req.query('includeInactive') === 'true';
  const sql = getDb(c.env);
  const items = await listMembers(sql, { includeInactive });
  return c.json({ items });
});

members.post('/', async (c) => {
  const body = (await c.req.json().catch(() => null)) as
    | (Partial<CreateMemberInput> & RoleInput)
    | null;
  const roleId = body?.roleId ?? body?.role;
  if (!body?.email || !body?.name || !roleId) {
    return c.json({ error: 'email, name, role required' }, 400);
  }
  const { email, name } = body;
  const invalid = validateMemberFields(body);
  if (invalid) return c.json({ error: invalid }, 400);
  const sql = getDb(c.env);
  return answerRefusal(c, async () => {
    try {
      const r = await createMember(sql, {
        email,
        name,
        roleId,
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
        SELECT active FROM users WHERE email = ${email.trim().toLowerCase()}
      `;
      return c.json({
        error: dup && dup.active === false
          ? 'A member with this email is archived — reactivate them instead of inviting again'
          : 'A member with this email already exists',
      }, 409);
    }
  });
});

members.patch('/:id', async (c) => {
  const id = c.req.param('id');
  const body = (await c.req.json().catch(() => null)) as (UpdateMemberInput & RoleInput) | null;
  if (!body) return c.json({ error: 'invalid body' }, 400);
  const invalid = validateMemberFields(body);
  if (invalid) return c.json({ error: invalid }, 400);

  if (body.active === false && id === c.var.user.id) {
    return c.json({ error: "You can't deactivate yourself" }, 400);
  }
  // Your own password changes through /api/me/password, which asks for the
  // current one; a stolen session must not be able to skip that here.
  if (body.password !== undefined && id === c.var.user.id) {
    return c.json({ error: 'Change your own password from your profile' }, 400);
  }
  // Everything else that can refuse this (the last manager, a role that can't
  // be given) is decided in the transaction, under the lock that keeps it true.
  return answerRefusal(c, async () => {
    const { role, ...rest } = body;
    await updateMember(getDb(c.env), id, { ...rest, legacyRole: role }, c.var.user.id);
    return c.json({ ok: true });
  });
});

// Soft delete: deactivate the account so they can't sign in and disappear
// from the member picker, while keeping their order/audit history intact
// (orders.user_id is ON DELETE CASCADE, so a hard delete would wipe history).
members.delete('/:id', async (c) => {
  const id = c.req.param('id');
  if (id === c.var.user.id) {
    return c.json({ error: "You can't remove yourself" }, 400);
  }
  return answerRefusal(c, async () => {
    if (!(await deactivateMember(getDb(c.env), id, c.var.user.id))) return c.json({ error: 'Member not found' }, 404);
    return c.json({ ok: true });
  });
});

members.get('/:id/access', (c) => answerRefusal(c, async () =>
  c.json(await memberAccess(getDb(c.env), c.req.param('id')))));

members.put('/:id/access', (c) => answerRefusal(c, async () => {
  await setMemberExtras(getDb(c.env), c.req.param('id'), (await jsonBody(c)).extras, c.var.user.id);
  return c.json({ ok: true });
}));

members.post('/:id/sign-out', (c) => answerRefusal(c, async () =>
  c.json(await signOutMember(getDb(c.env), c.req.param('id'), c.var.user.id))));

export default members;
