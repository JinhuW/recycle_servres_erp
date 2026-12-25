import { describe, it, expect } from 'vitest';
import { ALL_ACCESS, builtInAccess, type AccessKey } from '@recycle-erp/shared';
import { DESKTOP_NAV, desktopViewFor, mayFollow, mayOpen, shownNav, viewLabelKeys, type NavLeaf, type ShownLeaf, type ShownParent } from './desktopNav';
import { I18N } from './i18n';
import { DESKTOP_VIEW_TO_PATH, type DesktopViewId } from './route';
import type { Role } from './types';

const held = builtInAccess;
const withEbay: readonly AccessKey[] = [...held('purchaser'), 'ebay.view'];
const idsOf = (keys: readonly AccessKey[], view: DesktopViewId = 'home') => shownNav(keys, view)
  .flatMap(g => g.items).flatMap(i => (i.kind === 'leaf' ? [i.leaf.id] : i.children.map(c => c.leaf.id)));

function oversight(role: Role, view: DesktopViewId) {
  return shownNav(held(role), view).find(g => g.tKey === 'nav_group_oversight');
}

function monitors(view: DesktopViewId): ShownParent | undefined {
  return oversight('manager', view)?.items
    .find((i): i is ShownParent => i.kind === 'parent' && i.parent.tKey === 'nav_monitors');
}

function leaf(role: Role, view: DesktopViewId, id: DesktopViewId): ShownLeaf | undefined {
  for (const g of shownNav(held(role), view)) {
    for (const i of g.items) {
      const leaves = i.kind === 'parent' ? i.children : [i];
      const hit = leaves.find(l => l.leaf.id === id);
      if (hit) return hit;
    }
  }
  return undefined;
}

const allLeaves: NavLeaf[] = DESKTOP_NAV.flatMap(g =>
  g.items.flatMap(i => ('children' in i ? [...i.children] : [i])));

describe('shownNav', () => {
  it('gives both roles Leads ▸ Reddit, open only on its page', () => {
    for (const role of ['manager', 'purchaser'] as const) {
      expect(leaf(role, 'home', 'leadsReddit')?.active).toBe(false);
      expect(leaf(role, 'leadsReddit', 'leadsReddit')?.active).toBe(true);
      const parent = shownNav(held(role), 'home').flatMap(g => g.items)
        .find((i): i is ShownParent => i.kind === 'parent' && i.parent.tKey === 'nav_leads');
      expect(parent?.target).toBe('leadsReddit');
    }
  });

  it('puts Website under Leads for managers only, and Leads still opens on Reddit', () => {
    const leads = (role: Role, view: DesktopViewId) => shownNav(held(role), view).flatMap(g => g.items)
      .find((i): i is ShownParent => i.kind === 'parent' && i.parent.tKey === 'nav_leads');
    expect(leads('manager', 'home')?.children.map(c => c.leaf.id)).toEqual(['leadsReddit', 'websubmissions', 'leadsFacebook']);
    expect(leads('manager', 'home')?.target).toBe('leadsReddit');
    expect(leads('manager', 'websubmissions')?.open).toBe(true);
    expect(leads('manager', 'websubmissions')?.children.map(c => c.active)).toEqual([false, true, false]);
    expect(leads('manager', 'leadsFacebook')?.children.map(c => c.active)).toEqual([false, false, true]);
    expect(leads('purchaser', 'home')?.children.map(c => c.leaf.id)).toEqual(['leadsReddit', 'coordinator']);
    // Only ever a child now, never its own top-level row.
    expect(shownNav(held('manager'), 'home').flatMap(g => g.items)
      .some(i => i.kind === 'leaf' && i.leaf.id === 'websubmissions')).toBe(false);
  });

  it('gives purchasers the Facebook pool under Leads, not Oversight, with no Reddit monitor', () => {
    const items = oversight('purchaser', 'home')?.items ?? [];
    expect(items.map(i => (i.kind === 'leaf' ? i.leaf.id : i.parent.tKey))).toEqual(['settings']);
    const fb = leaf('purchaser', 'coordinator', 'coordinator');
    expect(fb?.leaf.tKey).toBe('nav_fb_accounts');
    expect(fb?.active).toBe(true);
    expect(viewLabelKeys('coordinator', held('purchaser'))).toEqual(['nav_leads', 'nav_fb_accounts']);
    // Whoever runs the fleet keeps it as a monitor.
    expect(viewLabelKeys('coordinator', held('manager'))).toEqual(['nav_monitors', 'nav_coordinator']);
    expect(leaf('manager', 'home', 'coordinator')?.leaf.tKey).toBe('nav_coordinator');
  });

  it('shows Monitors closed elsewhere, pointing at Facebook', () => {
    const m = monitors('home');
    expect(m?.open).toBe(false);
    expect(m?.target).toBe('coordinator');
    expect(m?.children.map(c => c.leaf.id)).toEqual(['coordinator', 'tracker', 'wechat']);
  });

  it('opens Monitors on the Facebook tracker and lights only Facebook', () => {
    const m = monitors('coordinator');
    expect(m?.open).toBe(true);
    expect(m?.children.map(c => [c.leaf.id, c.active])).toEqual([['coordinator', true], ['tracker', false], ['wechat', false]]);
  });

  it('opens Monitors on the Reddit tracker and lights only Reddit', () => {
    const m = monitors('tracker');
    expect(m?.open).toBe(true);
    expect(m?.children.map(c => [c.leaf.id, c.active])).toEqual([['coordinator', false], ['tracker', true], ['wechat', false]]);
  });

  it('opens Monitors on the WeChat market and lights only WeChat', () => {
    const m = monitors('wechat');
    expect(m?.open).toBe(true);
    expect(m?.children.map(c => [c.leaf.id, c.active])).toEqual([['coordinator', false], ['tracker', false], ['wechat', true]]);
  });

  it('keeps Payments lit on its tab', () => {
    expect(leaf('manager', 'internaltx', 'payments')?.active).toBe(true);
    expect(leaf('manager', 'home', 'analysis')?.active).toBe(false);
  });

  it('puts Home first and Analysis second for both roles', () => {
    for (const role of ['manager', 'purchaser'] as const) {
      const first = shownNav(held(role), 'home')[0].items.slice(0, 2)
        .map(i => (i.kind === 'leaf' ? i.leaf.id : i.parent.tKey));
      expect(first).toEqual(['home', 'analysis']);
    }
  });

  it('groups Payments and the RMB Flow under Accounting, pointing at Payments', () => {
    const accounting = (view: DesktopViewId) => oversight('manager', view)?.items
      .find((i): i is ShownParent => i.kind === 'parent' && i.parent.tKey === 'nav_accounting');
    const closed = accounting('home');
    expect(closed?.open).toBe(false);
    expect(closed?.target).toBe('payments');
    expect(closed?.children.map(c => [c.leaf.id, c.leaf.tKey])).toEqual([['payments', 'nav_payments'], ['accounting', 'nav_rmbFlow']]);
    expect(accounting('payments')?.children.map(c => c.active)).toEqual([true, false]);
    // Internal transactions is a Payments tab: the parent opens for it too.
    expect(accounting('internaltx')?.open).toBe(true);
    expect(accounting('accounting')?.children.map(c => c.active)).toEqual([false, true]);
    expect(oversight('purchaser', 'home')?.items.some(i => i.kind === 'parent' && i.parent.tKey === 'nav_accounting')).toBe(false);
  });
});

describe('DESKTOP_NAV', () => {
  it('lists each view once, and never lights two entries for one view', () => {
    const ids = allLeaves.map(l => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    const aliases = allLeaves.flatMap(l => l.alsoActiveOn ?? []);
    expect(aliases.filter(a => ids.includes(a))).toEqual([]);
    expect(new Set(aliases).size).toBe(aliases.length);
  });

  // The sidebar calls t(n.tKey), which the literal-call coverage test can't
  // see, so a key missing from both dictionaries would render as its slug.
  it('has an English label for every key', () => {
    const keys = DESKTOP_NAV.flatMap(g => [
      g.tKey,
      ...g.items.flatMap(i => ('children' in i ? [i.tKey, ...i.children.map(c => c.tKey)] : [i.tKey])),
    ]);
    expect(keys.filter(k => !(k in I18N.en!))).toEqual([]);
  });
});

const ALL_VIEWS = Object.keys(DESKTOP_VIEW_TO_PATH) as DesktopViewId[];

describe('the eBay role', () => {
  it('sees the eBay page and nothing else in the sidebar', () => {
    const groups = shownNav(held('ebay'), 'ebay');
    expect(groups.flatMap(g => g.items).map(i => (i.kind === 'leaf' ? i.leaf.id : i.parent.tKey))).toEqual(['ebay']);
    expect(leaf('ebay', 'ebay', 'ebay')?.active).toBe(true);
  });

  it('may open only the eBay page, and lands there from every other view', () => {
    expect(ALL_VIEWS.filter(v => mayOpen(held('ebay'), v))).toEqual(['ebay']);
    for (const v of ALL_VIEWS) expect(desktopViewFor(held('ebay'), v), v).toBe('ebay');
  });

  it('is a manager page too, but never a purchaser one', () => {
    expect(leaf('manager', 'home', 'ebay')).toBeDefined();
    expect(leaf('purchaser', 'home', 'ebay')).toBeUndefined();
    expect(desktopViewFor(held('manager'), 'ebay')).toBe('ebay');
    expect(desktopViewFor(held('purchaser'), 'ebay')).toBe('home');
  });

  it('opens to a purchaser given the eBay desk, on top of the purchaser pages', () => {
    const ids = (ebayAccess: boolean) => idsOf(ebayAccess ? withEbay : held('purchaser'));
    expect(ids(false)).not.toContain('ebay');
    expect(ids(true)).toContain('ebay');
    expect(ids(true).filter(id => id !== 'ebay')).toEqual(ids(false));
    expect(desktopViewFor(withEbay, 'ebay')).toBe('ebay');
    expect(desktopViewFor(withEbay, 'inventory')).toBe('home');
    expect(ALL_VIEWS.filter(v => mayOpen(held('ebay'), v))).toEqual(['ebay']);
  });
});

describe('Inventory', () => {
  const inv = (role: Role, view: DesktopViewId) => shownNav(held(role), view).flatMap(g => g.items)
    .find((i): i is ShownParent => i.kind === 'parent' && i.parent.tKey === 'nav_inventory');

  it('is a parent that leads to Stock, with Data beneath it', () => {
    expect(inv('manager', 'home')?.target).toBe('inventory');
    expect(inv('manager', 'home')?.open).toBe(false);
    expect(inv('manager', 'home')?.children.map(c => c.leaf.id)).toEqual(['inventory', 'inventorydata']);
  });

  it('opens on either page and lights only the one shown', () => {
    expect(inv('manager', 'inventory')?.children.map(c => c.active)).toEqual([true, false]);
    expect(inv('manager', 'inventorydata')?.open).toBe(true);
    expect(inv('manager', 'inventorydata')?.children.map(c => c.active)).toEqual([false, true]);
  });

  it('is not in a purchaser\'s sidebar', () => {
    expect(inv('purchaser', 'home')).toBeUndefined();
  });
});

describe('Sell orders', () => {
  const so = (keys: readonly AccessKey[], view: DesktopViewId) => shownNav(keys, view).flatMap(g => g.items)
    .find((i): i is ShownParent => i.kind === 'parent' && i.parent.tKey === 'nav_sellorders');

  it('is a parent that leads to the orders, with After-sales beneath it', () => {
    expect(so(held('manager'), 'home')?.target).toBe('sellorders');
    expect(so(held('manager'), 'home')?.open).toBe(false);
    expect(so(held('manager'), 'home')?.children.map(c => c.leaf.id)).toEqual(['sellorders', 'aftersales']);
  });

  it('opens on either page and lights only the one shown', () => {
    expect(so(held('manager'), 'sellorders')?.children.map(c => c.active)).toEqual([true, false]);
    expect(so(held('manager'), 'aftersales')?.open).toBe(true);
    expect(so(held('manager'), 'aftersales')?.children.map(c => c.active)).toEqual([false, true]);
  });

  it('leads to After-sales for someone who holds only that', () => {
    expect(so(['aftersales.view'], 'home')?.target).toBe('aftersales');
    expect(so(['aftersales.view'], 'home')?.children.map(c => c.leaf.id)).toEqual(['aftersales']);
  });

  it('is not in a purchaser\'s sidebar', () => {
    expect(so(held('purchaser'), 'home')).toBeUndefined();
  });
});

describe('desktopViewFor', () => {
  it('lets a manager open every view', () => {
    for (const v of ALL_VIEWS) expect(desktopViewFor(held('manager'), v), v).toBe(v);
  });

  it('sends a purchaser home from the manager pages', () => {
    const managerOnly = ['inventory', 'sellorders', 'aftersales', 'transfers', 'websubmissions', 'leadsFacebook',
      'activity', 'payments', 'internaltx', 'accounting', 'tracker', 'wechat', 'ebay', 'inventorydata'] as const;
    for (const v of managerOnly) expect(desktopViewFor(held('purchaser'), v), v).toBe('home');
    const open = ALL_VIEWS.filter(v => !(managerOnly as readonly string[]).includes(v));
    for (const v of open) expect(desktopViewFor(held('purchaser'), v), v).toBe(v);
  });
});

describe('a role made of accesses', () => {
  it('sees the pages it holds, and Home and Settings always', () => {
    expect(idsOf(['payments.view'])).toEqual(['home', 'payments', 'settings']);
    expect(idsOf([])).toEqual(['home', 'settings']);
    expect(idsOf(['payments.view', 'ebay.view'])).toEqual(['home', 'ebay', 'payments', 'settings']);
  });

  it('sees only eBay when that is all it holds', () => {
    expect(idsOf(['ebay.view'], 'ebay')).toEqual(['ebay']);
    expect(ALL_VIEWS.filter(v => mayOpen(['ebay.view'], v))).toEqual(['ebay']);
    expect(desktopViewFor(['ebay.view'], 'home')).toBe('ebay');
  });

  it('has no parent with nothing under it, and a parent opens the first child it holds', () => {
    expect(shownNav(['payments.view'], 'home').flatMap(g => g.items).filter(i => i.kind === 'parent')
      .map(i => (i.kind === 'parent' ? i.parent.tKey : ''))).toEqual(['nav_accounting']);
    const rmb = shownNav(['rmb.view'], 'home').flatMap(g => g.items).find((i): i is ShownParent => i.kind === 'parent');
    expect(rmb?.target).toBe('accounting');
  });

  it('opens the pages no entry lists by the access they belong to', () => {
    expect(mayOpen(['payments.view'], 'internaltx')).toBe(true);
    expect(mayOpen(['orders.view'], 'shipping')).toBe(true);
    expect(mayOpen(ALL_ACCESS.filter(k => k !== 'payments.view'), 'internaltx')).toBe(false);
    expect(mayOpen(ALL_ACCESS.filter(k => k !== 'orders.view'), 'shipping')).toBe(false);
  });

  it('lands on Home from every page it does not hold', () => {
    for (const v of ALL_VIEWS) {
      const open = ['home', 'settings', 'payments', 'internaltx'].includes(v);
      expect(desktopViewFor(['payments.view'], v), v).toBe(open ? v : 'home');
      expect(desktopViewFor([], v), v).toBe(v === 'settings' ? v : 'home');
    }
  });

  it('names an access for every page, so none is open by omission', () => {
    const open = allLeaves.filter(l => l.access === null).map(l => l.id);
    expect(open).toEqual(['home', 'settings']);
    expect(ALL_VIEWS.filter(v => mayOpen([], v))).toEqual(['home', 'settings']);
  });
});

describe('mayFollow', () => {
  it('is whether a link from another record opens for them', () => {
    expect(mayFollow(['payments.view'], '/sell-orders/SO-1')).toBe(false);
    expect(mayFollow(['payments.view', 'sellorders.view'], '/sell-orders/SO-1')).toBe(true);
    expect(mayFollow(['payments.view'], '/payments?month=2026-12')).toBe(true);
    expect(mayFollow(ALL_ACCESS, '/nowhere')).toBe(false);
  });

  it("keeps a purchase order for whoever opens everyone's", () => {
    expect(mayFollow(['inventory.view', 'orders.view'], '/purchase-orders/PO-1?line=2')).toBe(false);
    expect(mayFollow(ALL_ACCESS, '/purchase-orders/PO-1?line=2')).toBe(true);
    expect(mayFollow(ALL_ACCESS, '/purchase-orders/PO-1')).toBe(true);
  });

  it('opens one the caller knows is the viewer\'s own, still only with the PO page', () => {
    expect(mayFollow(['orders.view'], '/purchase-orders/PO-1', true)).toBe(true);
    expect(mayFollow(['activity.view'], '/purchase-orders/PO-1', true)).toBe(false);
  });
});

describe('viewLabelKeys', () => {
  it('names a view as the sidebar does, its group first', () => {
    expect(viewLabelKeys('analysis')).toEqual(['nav_analysis']);
    expect(viewLabelKeys('inventorydata')).toEqual(['nav_inventory', 'nav_inventory_data']);
    expect(viewLabelKeys('internaltx')).toEqual(['nav_accounting', 'nav_payments']);
  });
});

describe('sidebar icons', () => {
  it('gives every entry, parents included, an icon no other entry uses', () => {
    const icons = DESKTOP_NAV.flatMap(g => g.items)
      .flatMap(i => ('children' in i ? [i.icon, ...i.children.map(c => c.icon)] : [i.icon]));
    const twice = icons.filter((n, i) => icons.indexOf(n) !== i);
    expect(twice).toEqual([]);
  });
});
