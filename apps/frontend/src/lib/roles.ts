import type { PreviewRole, Role } from './types';

// Every role a member can hold, in the order the Members page lists them.
export const ROLES: readonly Role[] = ['manager', 'purchaser', 'ebay'];

export const roleLabelKey = (role: Role): string => 'role_' + role;

// The names 0305 gave the built-in roles. One a manager has since renamed, or a
// role of their own, goes by its stored name in every language.
const SEEDED: Record<string, string> = { manager: 'Manager', purchaser: 'Purchaser', ebay: 'eBay operator' };

export const roleName = (t: (key: string) => string, role: PreviewRole): string =>
  SEEDED[role.id] === role.name ? t('role_' + role.id) : role.name;

// What a role may do, as the Members page's role cards say it.
export const roleDescKey = (role: Role): string =>
  role === 'manager' ? 'memRoleMgrDesc' : role === 'purchaser' ? 'memRolePurchDesc' : 'memRoleEbayDesc';
