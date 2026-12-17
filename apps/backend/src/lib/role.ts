import type { MiddlewareHandler } from 'hono';
import type { Env, Role, User } from '../types';

// A manager can preview the app as any other role (`User.preview`). The
// frontend narrows what it shows; reads scoped by this narrow the same way,
// so a manager in preview sees only their own work.
//
// Write/edit paths intentionally still consult `user.role` directly — the
// preview is a viewing convenience, not a permission demotion.
export { effectiveRole } from '@recycle-erp/shared';

// Router-level gate for manager-only sub-apps. Raw `role`, per the rule above:
// a manager previewing another role keeps manager access.
export const requireManager: MiddlewareHandler<{
  Bindings: Env;
  Variables: { user: User };
}> = async (c, next) => {
  if (c.var.user.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  return next();
};

// Router- or route-level gate for an explicit set of roles, by raw `role` as
// above.
export function requireRole(...roles: Role[]): MiddlewareHandler<{
  Bindings: Env;
  Variables: { user: User };
}> {
  return async (c, next) => {
    if (!roles.includes(c.var.user.role)) return c.json({ error: 'Forbidden' }, 403);
    return next();
  };
}
