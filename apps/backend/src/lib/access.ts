import type { MiddlewareHandler } from 'hono';
import { ALL_ACCESS, GRANTABLE_ACCESS, parseAccess, withoutOrphans, type AccessKey } from '@recycle-erp/shared';
import type { SqlLike } from '../db';
import type { Env, Role, User } from '../types';
import { requireManager } from './role';

// A `users` row as accessCols leaves it: the stored keys, not yet checked
// against what this build knows.
export type RawUser = Omit<User, 'access' | 'viewAccess' | 'ebayAccess' | 'preview'> & {
  access: string[];
  preview?: RawPreview | null;
};
type RawPreview = { id: string; name: string; access: string[] };

/** Select-list columns for a query on `users` (unaliased), for withAccess to finish. */
export function accessCols(sql: SqlLike) {
  return sql`
    users.role_id AS "roleId",
    (SELECT r.name FROM roles r WHERE r.id = users.role_id) AS "roleName",
    ARRAY(
      SELECT ra.access FROM role_access ra WHERE ra.role_id = users.role_id
      UNION
      SELECT ma.access FROM member_access ma WHERE ma.user_id = users.id
    ) AS access`;
}

/**
 * The role a manager previews, for a signed-in caller's own query on `users`.
 * Anyone else's preference, Manager itself and a role since deleted come back
 * null. A query that leaves this out has no preview.
 */
export function previewCol(sql: SqlLike) {
  return sql`
    (SELECT json_build_object('id', p.id, 'name', p.name,
              'access', ARRAY(SELECT pa.access FROM role_access pa WHERE pa.role_id = p.id))
     FROM roles p
     WHERE users.role_id = 'manager' AND p.id <> 'manager'
       AND p.id = users.preferences->>'tweaks.previewRole') AS preview`;
}

// The Manager role's id and its users.role are the same word, so `role` may be
// either. Its set is the registry itself, so a key added by a release is theirs
// at once and no stored row can take one away. Nor can a stored row give
// anyone else an access only Managers may hold.
export function accessFrom(role: string, stored: readonly string[]): AccessKey[] {
  return role === 'manager' ? [...ALL_ACCESS]
    : withoutOrphans(parseAccess(stored).filter((key) => GRANTABLE_ACCESS.includes(key)));
}

export function withAccess<T extends RawUser>(row: T): Omit<T, 'access' | 'preview'> & User {
  const access = accessFrom(row.role, row.access);
  const preview = row.preview ?? null;
  return {
    ...row,
    access,
    viewAccess: preview ? accessFrom(preview.id, preview.access) : access,
    preview: preview && { id: preview.id, name: preview.name },
    // Tabs still open on a bundle that knows only this flag.
    ebayAccess: row.role === 'purchaser' && access.includes('ebay.view'),
  };
}

/** What an active member holds now, for a caller with only their id to go by. */
export async function liveAccess(
  sql: SqlLike, userId: string,
): Promise<{ role: Role; access: AccessKey[] } | null> {
  const [row] = await sql<{ role: Role; access: string[] }[]>`
    SELECT role, ${accessCols(sql)} FROM users WHERE id = ${userId} AND active`;
  return row ? { role: row.role, access: accessFrom(row.role, row.access) } : null;
}

export function can(user: User, key: AccessKey): boolean {
  return user.access.includes(key);
}

export function canRead(user: User, key: AccessKey): boolean {
  return user.viewAccess.includes(key);
}

export const isRead = (method: string): boolean => method === 'GET' || method === 'HEAD';

/** The accesses a call of this kind is judged by. */
export function heldFor(user: User, method: string): readonly AccessKey[] {
  return isRead(method) ? user.viewAccess : user.access;
}

// Router- or route-level gate: holding any one of the keys is enough.
export function requireAccess(...any: AccessKey[]): MiddlewareHandler<{
  Bindings: Env;
  Variables: { user: User };
}> {
  return async (c, next) => {
    const held = heldFor(c.var.user, c.req.method);
    if (!any.some((key) => held.includes(key))) return c.json({ error: 'Forbidden' }, 403);
    return next();
  };
}

// A whole tab's gate, for a router that was a Manager's alone: the key opens
// its reads, or only those on a path `reads` matches. Everything else stays a
// Manager's until the area is converted.
export function readsOpenTo(key: AccessKey, reads?: RegExp): MiddlewareHandler<{
  Bindings: Env;
  Variables: { user: User };
}> {
  const read = requireAccess(key);
  return (c, next) =>
    (isRead(c.req.method) && (!reads || reads.test(c.req.path)) ? read : requireManager)(c, next);
}
