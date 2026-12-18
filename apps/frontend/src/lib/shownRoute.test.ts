import { describe, expect, it } from 'vitest';
import { builtInAccess, type AccessKey } from '@recycle-erp/shared';
import { effectiveUser } from './rolePreview';
import { desktopRoute, leavesPage, phoneRoute } from './shownRoute';
import type { User } from './types';

const base: User = {
  id: 'u1', email: 'a@x.io', name: 'Alex', initials: 'A', role: 'purchaser', team: null, language: 'en',
};
const custom = (...viewAccess: AccessKey[]): User => ({ ...base, viewAccess, access: viewAccess });
const manager: User = { ...base, role: 'manager' };
const previewing = (id: string, ...viewAccess: AccessKey[]): User => ({ ...manager, preview: { id, name: id }, viewAccess });
const asPurchaser = previewing('purchaser', ...builtInAccess('purchaser'));
const at = (user: User | null, path: string, pendingRoleChoice = false) =>
  ({ user: effectiveUser(user), path, pendingRoleChoice });

describe('the desktop address', () => {
  it('stays on a page held, and goes to the one shown instead of one that is not', () => {
    expect(desktopRoute(at(custom('payments.view'), '/payments'))).toEqual({ view: 'payments', ordersOpen: false, landing: null });
    expect(desktopRoute(at(custom('payments.view'), '/sell-orders/SO-1'))).toEqual({ view: 'home', ordersOpen: false, landing: '/' });
    expect(desktopRoute(at(custom('ebay.view'), '/')).landing).toBe('/ebay');
    expect(desktopRoute(at(custom('orders.view'), '/purchase-orders/PO-1'))).toEqual({ view: 'history', ordersOpen: true, landing: null });
  });

  it('is left alone until a manager has chosen which role to enter as', () => {
    for (const path of ['/sell-orders/SO-1', '/purchase-orders/PO-1', '/purchase-orders/PO-1/check']) {
      expect(desktopRoute(at(asPurchaser, path, true)), path).toMatchObject({ ordersOpen: false, landing: null });
    }
    expect(desktopRoute(at(asPurchaser, '/sell-orders/SO-1')).landing).toBe('/');
    expect(desktopRoute(at(manager, '/sell-orders/SO-1')).landing).toBeNull();
  });

  it('is left alone, and no order asked for, before the user is known', () => {
    expect(desktopRoute(at(null, '/purchase-orders/PO-1'))).toMatchObject({ ordersOpen: false, landing: null });
  });

  it('sends a box check to the PO for anyone but a manager, and Home without orders', () => {
    const check = '/purchase-orders/PO-1/check';
    expect(desktopRoute(at(manager, check)).landing).toBeNull();
    expect(desktopRoute(at(asPurchaser, check)).landing).toBe('/purchase-orders/PO-1');
    expect(desktopRoute(at(custom('payments.view'), check)).landing).toBe('/');
  });

  it('sends someone who can only view from a screen that changes things to its record or list', () => {
    const moves: [AccessKey, string, string][] = [
      ['sellorders.view', '/sell-orders/SO-1/edit', '/sell-orders/SO-1'],
      ['sellorders.view', '/sell-orders/SO-1/pack', '/sell-orders/SO-1'],
      ['aftersales.view', '/after-sales/new', '/after-sales'],
      ['rmb.view', '/accounting/review', '/accounting'],
      ['leads_facebook.view', '/leads/facebook/settings', '/leads/facebook'],
    ];
    for (const [key, path, to] of moves) {
      expect(desktopRoute(at(custom(key), path)).landing, path).toBe(to);
      expect(desktopRoute(at(previewing('acc', key), path)).landing, path).toBe(to);
      expect(desktopRoute(at(manager, path)).landing, path).toBeNull();
    }
    for (const [key, path] of [['sellorders.view', '/sell-orders/SO-1'], ['aftersales.view', '/after-sales/AS-1'], ['rmb.view', '/accounting/abc'], ['leads_facebook.view', '/leads/facebook/accounts']] as const) {
      expect(desktopRoute(at(custom(key), path)).landing, path).toBeNull();
    }
  });

  it('keeps a connector consent for a manager previewing the eBay desk', () => {
    expect(desktopRoute(at(previewing('ebay', 'ebay.view'), '/authorize')).landing).toBeNull();
    expect(desktopRoute(at({ ...base, role: 'ebay' }, '/authorize')).landing).toBe('/ebay');
  });
});

describe('the phone address', () => {
  it('goes Home from a screen not held, a shared photo included', () => {
    expect(phoneRoute(at(custom('payments.view'), '/analysis'))).toEqual({ view: 'home', ordersOpen: false, landing: '/' });
    expect(phoneRoute(at(custom('orders.view'), '/purchase-orders/PO-1'))).toEqual({ view: 'history', ordersOpen: true, landing: null });
    expect(phoneRoute(at(custom('payments.view'), '/share-target')).landing).toBe('/');
    expect(phoneRoute(at(custom('orders.view'), '/share-target')).landing).toBeNull();
  });

  it('is left alone while the role is being chosen, and before the user is known', () => {
    const saved = previewing('acc', 'payments.view');
    expect(phoneRoute(at(saved, '/accounting', true))).toMatchObject({ ordersOpen: false, landing: null });
    expect(phoneRoute(at(saved, '/accounting')).landing).toBe('/');
    expect(phoneRoute(at(null, '/purchase-orders/PO-1'))).toMatchObject({ ordersOpen: false, landing: null });
  });
});

describe('leavesPage', () => {
  it('is whether the page they are on is closed to them now', () => {
    expect(leavesPage('desktop', custom('orders.view'), '/payments')).toBe(true);
    expect(leavesPage('desktop', custom('orders.view'), '/purchase-orders/PO-1')).toBe(false);
    expect(leavesPage('phone', custom(), '/market')).toBe(true);
    expect(leavesPage('phone', custom(), '/profile')).toBe(false);
  });
});
