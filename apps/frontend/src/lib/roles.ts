import type { PreviewRole, Role, User } from './types';

// Every role a member can hold, in the order the Members page lists them.
export const ROLES: readonly Role[] = ['manager', 'purchaser', 'ebay'];

export const roleLabelKey = (role: Role): string => 'role_' + role;

// The names 0305 gave the built-in roles. One a manager has since renamed, or a
// role of their own, goes by its stored name in every language.
const SEEDED: Record<string, string> = { manager: 'Manager', purchaser: 'Purchaser', ebay: 'eBay operator' };

export const roleName = (t: (key: string) => string, role: PreviewRole): string =>
  SEEDED[role.id] === role.name ? t('role_' + role.id) : role.name;

/** The name of the role the app is drawn for: the previewed one, or the member's own. */
export function userRoleName(t: (key: string) => string, user: User): string {
  if (user.preview) return roleName(t, user.preview);
  // A backend older than roles names only the kind.
  if (!user.roleId || !user.roleName) return t(roleLabelKey(user.role));
  return roleName(t, { id: user.roleId, name: user.roleName });
}

/** Whether it is a role of the managers' own making, not one of the three built in. */
export function isCustomRole(user: User): boolean {
  const id = user.preview?.id ?? user.roleId;
  return id !== undefined && !(id in SEEDED);
}

// What a role may do, as the Members page's role cards say it.
export const roleDescKey = (role: Role): string =>
  role === 'manager' ? 'memRoleMgrDesc' : role === 'purchaser' ? 'memRolePurchDesc' : 'memRoleEbayDesc';
