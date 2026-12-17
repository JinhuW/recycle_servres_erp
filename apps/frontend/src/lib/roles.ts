import type { AccessGateMode, AccessKey } from '@recycle-erp/shared';
import type { PreviewRole, Role, User } from './types';

export const roleLabelKey = (role: Role): string => 'role_' + role;

// The names 0305 gave the built-in roles. One a manager has since renamed, or a
// role of their own, goes by its stored name in every language.
const SEEDED: Record<string, string> = { manager: 'Manager', purchaser: 'Purchaser', ebay: 'eBay operator' };

export const roleName = (t: (key: string) => string, role: PreviewRole): string =>
  SEEDED[role.id] === role.name ? t('role_' + role.id) : role.name;

/** A role named without its id, as the history records it. */
export function storedRoleName(t: (key: string) => string, name: string): string {
  const id = Object.keys(SEEDED).find(k => SEEDED[k] === name);
  return id ? t('role_' + id) : name;
}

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

/** A role as Settings ▸ Roles lists it. `members` are the active ones. */
export type RoleSummary = {
  id: string;
  name: string;
  builtIn: boolean;
  locked: boolean;
  access: AccessKey[];
  members: { id: string; name: string }[];
};

export type RolesAnswer = { mode: AccessGateMode; roles: RoleSummary[] };

export const roleChipTone = (id: string): string => (id === 'manager' ? 'accent' : id === 'ebay' ? 'warn' : 'muted');

/** What a role's card says it does: the built-in ones in words, others by size. */
export function roleCardDesc(t: (key: string, vars?: Record<string, number>) => string, role: RoleSummary): string {
  return role.id in SEEDED ? t(roleDescKey(role.id as Role)) : t('roleCustomDesc', { n: role.access.length });
}
