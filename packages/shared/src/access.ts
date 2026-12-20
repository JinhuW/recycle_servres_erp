// Every ability a member can hold. The list is code because each key needs a
// check in the API; roles and extras are only sets of these keys.
// `gives` is what a non-Manager gets from the key today: 'work' is the tab as
// purchasers (or the eBay operator) have it, or the part of it `noteKey` names;
// 'view' is read only, costs included unless a key under the tab holds them.

export type AccessKey =
  | 'analysis.view' | 'actions.view' | 'orders.view' | 'clients.view'
  | 'leads_reddit.view' | 'leads_website.view' | 'leads_facebook.view'
  | 'market.view' | 'inventory.view' | 'inventory_costs.view' | 'inventory_data.view'
  | 'sellorders.view' | 'aftersales.view' | 'ebay.view' | 'transfers.view'
  | 'activity.view' | 'payments.view' | 'rmb.view'
  | 'fleet.view' | 'tracker.view' | 'wechat.view'
  | 'access.manage' | 'settings.manage' | 'fleet.control';

export type BuiltInRoleId = 'manager' | 'purchaser' | 'ebay';

export type AccessDef = {
  key: AccessKey;
  labelKey: string;
  noteKey?: string;
  group: 'workspace' | 'oversight' | 'admin';
  gives: 'work' | 'view';
  grantable: boolean;
  /** The tab this is a part of. Held without it, it counts for nothing. */
  needs?: AccessKey;
  startsWith: readonly BuiltInRoleId[];
};

const M = ['manager'] as const;
const MP = ['manager', 'purchaser'] as const;
const ME = ['manager', 'ebay'] as const;

// Sidebar order.
export const ACCESSES: readonly AccessDef[] = [
  { key: 'analysis.view',       labelKey: 'nav_analysis',        group: 'workspace', gives: 'work', grantable: true, startsWith: MP },
  { key: 'actions.view',        labelKey: 'nav_actions',         group: 'workspace', gives: 'work', grantable: true, startsWith: MP },
  { key: 'orders.view',         labelKey: 'nav_history',         group: 'workspace', gives: 'work', grantable: true, startsWith: MP },
  { key: 'clients.view',        labelKey: 'nav_clients',         group: 'workspace', gives: 'work', grantable: true, startsWith: MP },
  { key: 'leads_reddit.view',   labelKey: 'nav_leads_reddit',    group: 'workspace', gives: 'work', grantable: true, startsWith: MP },
  { key: 'leads_website.view',  labelKey: 'nav_websubmissions',  group: 'workspace', gives: 'view', grantable: true, startsWith: M },
  { key: 'leads_facebook.view', labelKey: 'nav_leads_facebook',  group: 'workspace', gives: 'view', grantable: true, startsWith: M },
  { key: 'market.view',         labelKey: 'nav_market',          group: 'workspace', gives: 'work', grantable: true, startsWith: MP },
  { key: 'inventory.view',      labelKey: 'nav_inventory_stock', group: 'workspace', gives: 'view', grantable: true, startsWith: M },
  { key: 'inventory_costs.view', labelKey: 'access_inventory_costs', noteKey: 'access_inventory_costs_note', group: 'workspace', gives: 'view', grantable: true, startsWith: M, needs: 'inventory.view' },
  { key: 'inventory_data.view', labelKey: 'nav_inventory_data',  group: 'workspace', gives: 'view', grantable: true, startsWith: M },
  { key: 'sellorders.view',     labelKey: 'nav_sellorders',      group: 'workspace', gives: 'view', grantable: true, startsWith: M },
  { key: 'aftersales.view',     labelKey: 'nav_aftersales',      group: 'workspace', gives: 'view', grantable: true, startsWith: M },
  { key: 'ebay.view',           labelKey: 'nav_ebay',            group: 'workspace', gives: 'work', grantable: true, startsWith: ME },
  { key: 'transfers.view',      labelKey: 'nav_transfers',       noteKey: 'access_transfers_note', group: 'workspace', gives: 'work', grantable: true, startsWith: M },
  { key: 'activity.view',       labelKey: 'nav_activity',        group: 'oversight', gives: 'view', grantable: true, startsWith: M },
  { key: 'payments.view',       labelKey: 'nav_payments',        group: 'oversight', gives: 'view', grantable: true, startsWith: M },
  { key: 'rmb.view',            labelKey: 'nav_rmbFlow',         group: 'oversight', gives: 'view', grantable: true, startsWith: M },
  { key: 'fleet.view',          labelKey: 'nav_coordinator',     group: 'oversight', gives: 'work', grantable: true, startsWith: MP },
  { key: 'tracker.view',        labelKey: 'nav_tracker',         group: 'oversight', gives: 'view', grantable: true, startsWith: M },
  { key: 'wechat.view',         labelKey: 'nav_wechat',          group: 'oversight', gives: 'view', grantable: true, startsWith: M },
  { key: 'access.manage',       labelKey: 'access_manage',       group: 'admin',     gives: 'work', grantable: false, startsWith: M },
  { key: 'settings.manage',     labelKey: 'access_settings_manage', group: 'admin',  gives: 'work', grantable: false, startsWith: M },
  { key: 'fleet.control',       labelKey: 'access_fleet_control', group: 'admin',    gives: 'work', grantable: false, startsWith: M },
];

export const ALL_ACCESS: readonly AccessKey[] = ACCESSES.map((a) => a.key);
export const GRANTABLE_ACCESS: readonly AccessKey[] = ACCESSES.filter((a) => a.grantable).map((a) => a.key);

export function builtInAccess(role: BuiltInRoleId): AccessKey[] {
  return ACCESSES.filter((a) => a.startsWith.includes(role)).map((a) => a.key);
}

// A key saved by a later build is ignored here, never trusted: the result is
// what this build knows, once each, in registry order.
export function parseAccess(keys: readonly string[]): AccessKey[] {
  const asked = new Set(keys);
  return ALL_ACCESS.filter((k) => asked.has(k));
}

/** `keys` less any whose own tab (`needs`) isn't among them. */
export function withoutOrphans(keys: readonly AccessKey[]): AccessKey[] {
  const orphans = ACCESSES.filter((a) => a.needs && !keys.includes(a.needs)).map((a) => a.key);
  return keys.filter((k) => !orphans.includes(k));
}

/**
 * The role a member's reads are scoped by, and the app is drawn for: their
 * own, or the previewed one's type, as 0305's trigger derives it. The server
 * names a preview only for a manager.
 */
export function effectiveRole(user: { role: BuiltInRoleId; preview?: { id: string } | null }): BuiltInRoleId {
  if (!user.preview) return user.role;
  return user.preview.id === 'ebay' ? 'ebay' : 'purchaser';
}

/** 'log' until a manager turns refusing on; custom access can't be given before. */
export type AccessGateMode = 'log' | 'enforce';

export type AccessEventKind =
  | 'role_created' | 'role_edited' | 'role_deleted'
  | 'member_role' | 'member_extras' | 'signed_out' | 'mode';

// One change in the history. before/after are the role's set on a role_* row,
// the member's extras on a member_* row, and the mode on a 'mode' row. The keys
// are as stored, so one may be a key this build doesn't know.
export type AccessEvent = {
  id: string;
  at: string;
  actor: { id: string; name: string } | null;
  kind: AccessEventKind;
  roleId: string | null;
  roleName: string | null;
  /** A renamed role's old name, or the role a member was moved from. */
  roleNameBefore: string | null;
  userId: string | null;
  before: string[] | null;
  after: string[] | null;
};
