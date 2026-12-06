import { describe, it, expect } from 'vitest';
import { DESKTOP_NAV, desktopViewFor, roleMayOpen, shownNav, type NavLeaf, type ShownLeaf, type ShownParent } from './desktopNav';
import { I18N } from './i18n';
import { DESKTOP_VIEW_TO_PATH, type DesktopViewId } from './route';
import type { Role } from './types';

function oversight(role: Role, view: DesktopViewId) {
  return shownNav(role, view).find(g => g.tKey === 'nav_group_oversight');
}

function monitors(view: DesktopViewId): ShownParent | undefined {
  return oversight('manager', view)?.items
    .find((i): i is ShownParent => i.kind === 'parent' && i.parent.tKey === 'nav_monitors');
}

function leaf(role: Role, view: DesktopViewId, id: DesktopViewId): ShownLeaf | undefined {
  for (const g of shownNav(role, view)) {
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
      const parent = shownNav(role, 'home').flatMap(g => g.items)
        .find((i): i is ShownParent => i.kind === 'parent' && i.parent.tKey === 'nav_leads');
      expect(parent?.target).toBe('leadsReddit');
    }
  });

  it('puts Website under Leads for managers only, and Leads still opens on Reddit', () => {
    const leads = (role: Role, view: DesktopViewId) => shownNav(role, view).flatMap(g => g.items)
      .find((i): i is ShownParent => i.kind === 'parent' && i.parent.tKey === 'nav_leads');
    expect(leads('manager', 'home')?.children.map(c => c.leaf.id)).toEqual(['leadsReddit', 'websubmissions', 'leadsFacebook']);
    expect(leads('manager', 'home')?.target).toBe('leadsReddit');
    expect(leads('manager', 'websubmissions')?.open).toBe(true);
    expect(leads('manager', 'websubmissions')?.children.map(c => c.active)).toEqual([false, true, false]);
    expect(leads('manager', 'leadsFacebook')?.children.map(c => c.active)).toEqual([false, false, true]);
    expect(leads('purchaser', 'home')?.children.map(c => c.leaf.id)).toEqual(['leadsReddit']);
    // Only ever a child now, never its own top-level row.
    expect(shownNav('manager', 'home').flatMap(g => g.items)
      .some(i => i.kind === 'leaf' && i.leaf.id === 'websubmissions')).toBe(false);
  });

  it('gives purchasers the Facebook pool and Settings, with no Reddit monitor', () => {
    const items = oversight('purchaser', 'home')?.items ?? [];
    expect(items.map(i => (i.kind === 'leaf' ? i.leaf.id : i.parent.tKey))).toEqual(['nav_monitors', 'settings']);
    const parent = items.find((i): i is ShownParent => i.kind === 'parent');
    expect(parent?.children.map(c => c.leaf.id)).toEqual(['coordinator']);
    expect(parent?.target).toBe('coordinator');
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
      const first = shownNav(role, 'home')[0].items.slice(0, 2)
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
    const groups = shownNav('ebay', 'ebay');
    expect(groups.flatMap(g => g.items).map(i => (i.kind === 'leaf' ? i.leaf.id : i.parent.tKey))).toEqual(['ebay']);
    expect(leaf('ebay', 'ebay', 'ebay')?.active).toBe(true);
  });

  it('may open only the eBay page, and lands there from every other view', () => {
    expect(ALL_VIEWS.filter(v => roleMayOpen('ebay', v))).toEqual(['ebay']);
    for (const v of ALL_VIEWS) expect(desktopViewFor('ebay', v), v).toBe('ebay');
  });

  it('is a manager page too, but never a purchaser one', () => {
    expect(leaf('manager', 'home', 'ebay')).toBeDefined();
    expect(leaf('purchaser', 'home', 'ebay')).toBeUndefined();
    expect(desktopViewFor('manager', 'ebay')).toBe('ebay');
    expect(desktopViewFor('purchaser', 'ebay')).toBe('home');
  });

  it('opens to a purchaser given the eBay desk, on top of the purchaser pages', () => {
    const ids = (ebayAccess: boolean) => shownNav('purchaser', 'home', ebayAccess)
      .flatMap(g => g.items).flatMap(i => (i.kind === 'leaf' ? [i.leaf.id] : i.children.map(c => c.leaf.id)));
    expect(ids(false)).not.toContain('ebay');
    expect(ids(true)).toContain('ebay');
    expect(ids(true).filter(id => id !== 'ebay')).toEqual(ids(false));
    expect(desktopViewFor('purchaser', 'ebay', true)).toBe('ebay');
    expect(desktopViewFor('purchaser', 'inventory', true)).toBe('home');
    expect(ALL_VIEWS.filter(v => roleMayOpen('ebay', v, true))).toEqual(['ebay']);
  });
});

describe('Inventory', () => {
  const inv = (role: Role, view: DesktopViewId) => shownNav(role, view).flatMap(g => g.items)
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

describe('desktopViewFor', () => {
  it('lets a manager open every view', () => {
    for (const v of ALL_VIEWS) expect(desktopViewFor('manager', v), v).toBe(v);
  });

  it('sends a purchaser home from the manager pages', () => {
    const managerOnly = ['inventory', 'sellorders', 'aftersales', 'transfers', 'websubmissions', 'leadsFacebook',
      'activity', 'payments', 'internaltx', 'accounting', 'tracker', 'wechat', 'ebay', 'inventorydata'] as const;
    for (const v of managerOnly) expect(desktopViewFor('purchaser', v), v).toBe('home');
    const open = ALL_VIEWS.filter(v => !(managerOnly as readonly string[]).includes(v));
    for (const v of open) expect(desktopViewFor('purchaser', v), v).toBe(v);
  });
});
