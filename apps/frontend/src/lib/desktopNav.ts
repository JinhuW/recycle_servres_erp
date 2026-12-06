import type { IconName } from '../components/Icon';
import type { DesktopViewId } from './route';
import type { Role } from './types';

export interface NavLeaf {
  id: DesktopViewId;
  tKey: string;
  icon: IconName;
  roles: readonly Role[];
  badge?: string;
  // Views reached through this entry's own tabs; they keep it lit.
  alsoActiveOn?: readonly DesktopViewId[];
}

// A second level: the children show only while one of them is the page, and
// the parent itself links to its first child the viewer can see.
export interface NavParent {
  tKey: string;
  icon: IconName;
  children: readonly NavLeaf[];
}

export interface NavGroup {
  tKey: string;
  items: readonly (NavLeaf | NavParent)[];
}

// Two groups: where you do the work, and where you check it. Activity and
// Settings are the latter — neither is a place a purchase gets made.
export const DESKTOP_NAV: readonly NavGroup[] = [
  {
    tKey: 'workspace',
    items: [
      { id: 'home',       tKey: 'nav_home',       icon: 'dashboard',  roles: ['manager', 'purchaser'] },
      { id: 'analysis',   tKey: 'nav_analysis',   icon: 'analytics',  roles: ['manager', 'purchaser'] },
      { id: 'actions',    tKey: 'nav_actions',    icon: 'check2',     roles: ['manager', 'purchaser'] },
      { id: 'submit',     tKey: 'nav_submit',     icon: 'submit',     roles: ['manager', 'purchaser'], badge: '+' },
      { id: 'history',    tKey: 'nav_history',    icon: 'history',    roles: ['manager', 'purchaser'] },
      // Shipping is unlisted for now: tracking numbers are handed off from the
      // PO itself (the In Transit dialog). The routes still resolve by URL.
      { id: 'clients',    tKey: 'nav_clients',    icon: 'book',       roles: ['manager', 'purchaser'] },
      // Sellers to buy from, one child per source: found on Reddit, arriving
      // through the public website forms, or writing to a buyer account on
      // Facebook Marketplace.
      {
        tKey: 'nav_leads',
        icon: 'target',
        children: [
          { id: 'leadsReddit', tKey: 'nav_leads_reddit', icon: 'globe', roles: ['manager', 'purchaser'] },
          { id: 'websubmissions', tKey: 'nav_websubmissions', icon: 'mail', roles: ['manager'] },
          { id: 'leadsFacebook', tKey: 'nav_leads_facebook', icon: 'chats', roles: ['manager'] },
        ],
      },
      { id: 'market',     tKey: 'nav_market',     icon: 'tag',        roles: ['manager', 'purchaser'] },
      // The stock list, and what that stock cost.
      {
        tKey: 'nav_inventory',
        icon: 'inventory',
        children: [
          { id: 'inventory',     tKey: 'nav_inventory_stock', icon: 'inventory', roles: ['manager'] },
          { id: 'inventorydata', tKey: 'nav_inventory_data',  icon: 'analytics', roles: ['manager'] },
        ],
      },
      { id: 'sellorders', tKey: 'nav_sellorders', icon: 'tag',        roles: ['manager'] },
      { id: 'aftersales', tKey: 'nav_aftersales', icon: 'refresh',    roles: ['manager'] },
      // The eBay operator's whole app: this page and nothing else.
      { id: 'ebay',       tKey: 'nav_ebay',       icon: 'package',    roles: ['manager', 'ebay'] },
      { id: 'transfers',  tKey: 'nav_transfers',  icon: 'truck',      roles: ['manager'] },
    ],
  },
  {
    tKey: 'nav_group_oversight',
    items: [
      { id: 'activity',   tKey: 'nav_activity',   icon: 'clock',      roles: ['manager'] },
      // The company's money and the managers' RMB books, side by side.
      {
        tKey: 'nav_accounting',
        icon: 'cash',
        children: [
          { id: 'payments',   tKey: 'nav_payments', icon: 'dollar', roles: ['manager'], alsoActiveOn: ['internaltx'] },
          { id: 'accounting', tKey: 'nav_rmbFlow',  icon: 'cash',   roles: ['manager'] },
        ],
      },
      {
        tKey: 'nav_monitors',
        icon: 'eye',
        children: [
          { id: 'coordinator', tKey: 'nav_coordinator', icon: 'shield', roles: ['manager', 'purchaser'] },
          { id: 'tracker',     tKey: 'nav_tracker',     icon: 'globe',  roles: ['manager'] },
          { id: 'wechat',      tKey: 'nav_wechat',      icon: 'chats',  roles: ['manager'] },
        ],
      },
      // Purchasers get Settings too (Account + Connectors — the MCP connect
      // page); the admin sections are filtered inside DesktopSettings.
      { id: 'settings',   tKey: 'nav_settings',   icon: 'settings',   roles: ['manager', 'purchaser'] },
    ],
  },
];

export interface ShownLeaf {
  kind: 'leaf';
  leaf: NavLeaf;
  active: boolean;
}

export interface ShownParent {
  kind: 'parent';
  parent: NavParent;
  target: DesktopViewId;
  open: boolean;
  children: ShownLeaf[];
}

export interface ShownGroup {
  tKey: string;
  items: (ShownLeaf | ShownParent)[];
}

// A purchaser given the eBay desk on Settings → Members (`User.ebayAccess`)
// opens it on top of everything a purchaser opens.
function opensView(roles: readonly Role[], id: DesktopViewId, role: Role, ebayAccess: boolean): boolean {
  return roles.includes(role) || (ebayAccess && role === 'purchaser' && id === 'ebay');
}

function showLeaves(leaves: readonly NavLeaf[], role: Role, view: DesktopViewId, ebayAccess: boolean): ShownLeaf[] {
  return leaves
    .filter(l => opensView(l.roles, l.id, role, ebayAccess))
    .map(l => ({ kind: 'leaf', leaf: l, active: l.id === view || !!l.alsoActiveOn?.includes(view) }));
}

/** The sidebar as one role sees it on one view. */
export function shownNav(role: Role, view: DesktopViewId, ebayAccess = false): ShownGroup[] {
  const groups: ShownGroup[] = [];
  for (const g of DESKTOP_NAV) {
    const items: (ShownLeaf | ShownParent)[] = [];
    for (const item of g.items) {
      if (!('children' in item)) {
        items.push(...showLeaves([item], role, view, ebayAccess));
        continue;
      }
      const children = showLeaves(item.children, role, view, ebayAccess);
      if (!children.length) continue;
      items.push({
        kind: 'parent',
        parent: item,
        target: children[0].leaf.id,
        open: children.some(c => c.active),
        children,
      });
    }
    if (items.length) groups.push({ tKey: g.tKey, items });
  }
  return groups;
}

// Views no sidebar entry names, reached through a tab or a link: who may open
// each. Everything else is open to exactly the roles its entry lists.
const UNLISTED_VIEW_ROLES: Partial<Record<DesktopViewId, readonly Role[]>> = {
  internaltx: ['manager'],
  shipping: ['manager', 'purchaser'],
};

const LEAF_ROLES = new Map<DesktopViewId, readonly Role[]>(
  DESKTOP_NAV.flatMap(g => g.items.flatMap(i => ('children' in i ? [...i.children] : [i])))
    .map(l => [l.id, l.roles]),
);

export function roleMayOpen(role: Role, view: DesktopViewId, ebayAccess = false): boolean {
  return opensView(LEAF_ROLES.get(view) ?? UNLISTED_VIEW_ROLES[view] ?? [], view, role, ebayAccess);
}

/**
 * The view a role actually lands on when it asks for `view`: the view itself
 * when its role may open it, else the role's home. The eBay operator's home
 * is the eBay desk.
 */
export function desktopViewFor(role: Role, view: DesktopViewId, ebayAccess = false): DesktopViewId {
  if (roleMayOpen(role, view, ebayAccess)) return view;
  if (role === 'ebay') return 'ebay';
  return 'home';
}
