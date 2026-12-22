import type { IconName } from '../components/Icon';
import { knownDesktopView, type DesktopViewId } from './route';
import type { AccessKey } from '@recycle-erp/shared';
import { isEbayOnly } from './access';

export interface NavLeaf {
  id: DesktopViewId;
  tKey: string;
  icon: IconName;
  /** What opens it; null is everyone but a member with only the eBay desk. */
  access: AccessKey | null;
  badge?: string;
  // Views reached through this entry's own tabs; they keep it lit.
  alsoActiveOn?: readonly DesktopViewId[];
  /** Whoever lacks `without` finds the entry under the `parent` entry instead,
   *  named `tKey`: for them the page is work, not something they oversee. */
  workUnder?: { parent: string; without: AccessKey; tKey: string };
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

// No two entries share an icon: folded to the rail, the icon is the only name
// a sidebar entry has (lib/desktopNav.test.ts).
// Two groups: where you do the work, and where you check it. Activity and
// Settings are the latter — neither is a place a purchase gets made.
export const DESKTOP_NAV: readonly NavGroup[] = [
  {
    tKey: 'workspace',
    items: [
      { id: 'home',       tKey: 'nav_home',       icon: 'dashboard',  access: null },
      { id: 'analysis',   tKey: 'nav_analysis',   icon: 'analytics',  access: 'analysis.view' },
      { id: 'actions',    tKey: 'nav_actions',    icon: 'check2',     access: 'actions.view' },
      { id: 'submit',     tKey: 'nav_submit',     icon: 'submit',     access: 'orders.view', badge: '+' },
      { id: 'history',    tKey: 'nav_history',    icon: 'history',    access: 'orders.view' },
      // Shipping is unlisted for now: tracking numbers are handed off from the
      // PO itself (the In Transit dialog). The routes still resolve by URL.
      { id: 'clients',    tKey: 'nav_clients',    icon: 'book',       access: 'clients.view' },
      // Sellers to buy from, one child per source: found on Reddit, arriving
      // through the public website forms, or writing to a buyer account on
      // Facebook Marketplace.
      {
        tKey: 'nav_leads',
        icon: 'target',
        children: [
          { id: 'leadsReddit', tKey: 'nav_leads_reddit', icon: 'globe', access: 'leads_reddit.view' },
          { id: 'websubmissions', tKey: 'nav_websubmissions', icon: 'mail', access: 'leads_website.view' },
          { id: 'leadsFacebook', tKey: 'nav_leads_facebook', icon: 'message', access: 'leads_facebook.view' },
        ],
      },
      { id: 'market',     tKey: 'nav_market',     icon: 'trending',        access: 'market.view' },
      // The stock list, and what that stock cost.
      {
        tKey: 'nav_inventory',
        icon: 'inventory',
        children: [
          { id: 'inventory',     tKey: 'nav_inventory_stock', icon: 'warehouse', access: 'inventory.view' },
          { id: 'inventorydata', tKey: 'nav_inventory_data',  icon: 'database', access: 'inventory_data.view' },
        ],
      },
      // The sales, and the cases customers open on them.
      {
        tKey: 'nav_sellorders',
        icon: 'cart',
        children: [
          { id: 'sellorders', tKey: 'nav_sellorders_list', icon: 'invoice',     access: 'sellorders.view' },
          { id: 'aftersales', tKey: 'nav_aftersales',      icon: 'refresh', access: 'aftersales.view' },
        ],
      },
      // For someone who holds nothing else, the whole app: no Home, no Settings.
      { id: 'ebay',       tKey: 'nav_ebay',       icon: 'package',    access: 'ebay.view' },
      { id: 'transfers',  tKey: 'nav_transfers',  icon: 'truck',      access: 'transfers.view' },
    ],
  },
  {
    tKey: 'nav_group_oversight',
    items: [
      { id: 'activity',   tKey: 'nav_activity',   icon: 'clock',      access: 'activity.view' },
      // The company's money and the managers' RMB books, side by side.
      {
        tKey: 'nav_accounting',
        icon: 'cash',
        children: [
          { id: 'payments',   tKey: 'nav_payments', icon: 'dollar', access: 'payments.view', alsoActiveOn: ['internaltx'] },
          { id: 'accounting', tKey: 'nav_rmbFlow',  icon: 'wallet',   access: 'rmb.view' },
        ],
      },
      {
        tKey: 'nav_monitors',
        icon: 'eye',
        children: [
          // A purchaser takes a Facebook account here to buy on Marketplace;
          // only someone who runs the fleet watches it as a monitor.
          { id: 'coordinator', tKey: 'nav_coordinator', icon: 'shield', access: 'fleet.view',
            workUnder: { parent: 'nav_leads', without: 'fleet.control', tKey: 'nav_fb_accounts' } },
          { id: 'tracker',     tKey: 'nav_tracker',     icon: 'pulse',  access: 'tracker.view' },
          { id: 'wechat',      tKey: 'nav_wechat',      icon: 'chats',  access: 'wechat.view' },
        ],
      },
      // Everyone has Account and Connectors (the MCP connect page); the admin
      // sections are filtered inside DesktopSettings.
      { id: 'settings',   tKey: 'nav_settings',   icon: 'settings',   access: null },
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

function opens(access: AccessKey | null, held: readonly AccessKey[]): boolean {
  return access === null ? !isEbayOnly(held) : held.includes(access);
}

const ALL_LEAVES: readonly NavLeaf[] = DESKTOP_NAV.flatMap(g => g.items.flatMap(i => ('children' in i ? [...i.children] : [i])));

const movedFor = (l: NavLeaf, held: readonly AccessKey[]) => !!l.workUnder && !held.includes(l.workUnder.without);

function showLeaves(leaves: readonly NavLeaf[], held: readonly AccessKey[], view: DesktopViewId): ShownLeaf[] {
  return leaves
    .filter(l => opens(l.access, held))
    .map(l => ({ kind: 'leaf', leaf: l, active: l.id === view || !!l.alsoActiveOn?.includes(view) }));
}

/** The sidebar as someone holding `held` sees it on one view. */
export function shownNav(held: readonly AccessKey[], view: DesktopViewId): ShownGroup[] {
  const moved = ALL_LEAVES.filter(l => movedFor(l, held));
  const groups: ShownGroup[] = [];
  for (const g of DESKTOP_NAV) {
    const items: (ShownLeaf | ShownParent)[] = [];
    for (const item of g.items) {
      if (!('children' in item)) {
        items.push(...showLeaves([item], held, view));
        continue;
      }
      const children = showLeaves([
        ...item.children.filter(c => !moved.includes(c)),
        ...moved.filter(l => l.workUnder!.parent === item.tKey).map(l => ({ ...l, tKey: l.workUnder!.tKey })),
      ], held, view);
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

// What opens each view: its sidebar entry's access, or for the two reached
// only through a tab or a link, the access of the page they belong to.
const VIEW_ACCESS = new Map<DesktopViewId, AccessKey | null>([
  ['internaltx', 'payments.view'],
  ['shipping', 'orders.view'],
  ...ALL_LEAVES.map((l): [DesktopViewId, AccessKey | null] => [l.id, l.access]),
]);

export function mayOpen(held: readonly AccessKey[], view: DesktopViewId): boolean {
  const access = VIEW_ACCESS.get(view);
  return access !== undefined && opens(access, held);
}

/**
 * Whether a link to another record opens for them. A purchase order is open
 * only to its purchaser and to a Manager, and a link does not know whose it
 * is, so it is offered to whoever opens every one of them, or with `own`,
 * where the server has already kept the rows to the viewer's own.
 */
export function mayFollow(held: readonly AccessKey[], to: string, own = false): boolean {
  const path = to.split('?')[0]!;
  const view = knownDesktopView(path);
  if (!view || !mayOpen(held, view)) return false;
  return own || !path.startsWith('/purchase-orders/') || held.includes('settings.manage');
}

/**
 * The view someone actually lands on when they ask for `view`: the view itself
 * when they may open it, else Home, or the eBay desk when that is all they
 * hold.
 */
export function desktopViewFor(held: readonly AccessKey[], view: DesktopViewId): DesktopViewId {
  if (mayOpen(held, view)) return view;
  return isEbayOnly(held) ? 'ebay' : 'home';
}

/** How the sidebar names a view: its group's entry, then its own. Pass what
 *  the viewer holds where an entry moves for them (`workUnder`). */
export function viewLabelKeys(view: DesktopViewId, held?: readonly AccessKey[]): string[] {
  if (view === 'internaltx') return viewLabelKeys('payments');
  if (view === 'shipping') return ['nav_shipping'];
  for (const group of DESKTOP_NAV) {
    for (const item of group.items) {
      if (!('children' in item)) { if (item.id === view) return [item.tKey]; continue; }
      const child = item.children.find(c => c.id === view);
      if (!child) continue;
      if (held && movedFor(child, held)) return [child.workUnder!.parent, child.workUnder!.tKey];
      return [item.tKey, child.tKey];
    }
  }
  return [];
}
