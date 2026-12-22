import { describe, it, expect } from 'vitest';
import { heldAccess, isEbayOnly } from './access';
import { userRoleName } from './roles';
import { effectiveUser } from './rolePreview';
import { phoneMayOpen, phoneTabs } from './phoneNav';
import type { User } from './types';
import { ACCESSES, ALL_ACCESS, GRANTABLE_ACCESS, builtInAccess, parseAccess, withoutOrphans } from '@recycle-erp/shared';

describe('the list of accesses', () => {
  it('gives the built-in roles what they have today', () => {
    expect(builtInAccess('manager')).toEqual([...ALL_ACCESS]);
    expect(builtInAccess('purchaser')).toEqual(parseAccess(['analysis.view', 'actions.view',
      'orders.view', 'clients.view', 'leads_reddit.view', 'market.view', 'fleet.view']));
    expect(builtInAccess('ebay')).toEqual(['ebay.view']);
  });
  it('never offers the admin accesses', () => {
    for (const k of ['access.manage', 'settings.manage', 'fleet.control']) expect(GRANTABLE_ACCESS).not.toContain(k);
    expect(GRANTABLE_ACCESS).toHaveLength(21);
  });
  it('drops unknown and repeated keys', () => {
    expect(parseAccess(['market.view', 'nope.view', 'market.view'])).toEqual(['market.view']);
  });
  it('drops a part of a tab held without the tab', () => {
    expect(withoutOrphans(['inventory_costs.view', 'transfers.view'])).toEqual(['transfers.view']);
    expect(withoutOrphans(['inventory.view', 'inventory_costs.view'])).toEqual(['inventory.view', 'inventory_costs.view']);
    expect(ACCESSES.filter((a) => a.needs).map((a) => [a.key, a.needs])).toEqual([['inventory_costs.view', 'inventory.view']]);
  });
  it('lists 24 accesses once each, grantable exactly when not admin', () => {
    expect(ALL_ACCESS).toHaveLength(24);
    expect(new Set(ALL_ACCESS).size).toBe(24);
    expect(ACCESSES.filter((a) => a.group === 'admin').map((a) => a.key)).toEqual(
      ['access.manage', 'settings.manage', 'fleet.control']);
    expect(ACCESSES.every((a) => a.grantable === (a.group !== 'admin'))).toBe(true);
  });
});

const user: User = {
  id: 'u1', email: 'a@x.io', name: 'Alex', initials: 'A', role: 'purchaser', team: null, language: 'en',
};

describe('heldAccess', () => {
  it('is what the server says the reads are answered by', () => {
    expect(heldAccess({ ...user, role: 'manager', access: [...ALL_ACCESS], viewAccess: ['payments.view'] })).toEqual(['payments.view']);
    expect(heldAccess({ ...user, access: [], viewAccess: [] })).toEqual([]);
    expect(heldAccess(null)).toEqual([]);
  });

  it('falls back to the role\'s built-in set on a backend older than roles', () => {
    expect(heldAccess(user)).toEqual(builtInAccess('purchaser'));
    expect(heldAccess({ ...user, role: 'manager' })).toEqual([...ALL_ACCESS]);
    expect(heldAccess({ ...user, role: 'ebay' })).toEqual(['ebay.view']);
    expect([...heldAccess({ ...user, ebayAccess: true })].sort()).toEqual([...builtInAccess('purchaser'), 'ebay.view'].sort());
  });
});

describe('isEbayOnly', () => {
  it('is for the eBay desk alone, not for holding nothing', () => {
    expect(isEbayOnly(['ebay.view'])).toBe(true);
    expect(isEbayOnly([])).toBe(false);
    expect(isEbayOnly(['ebay.view', 'market.view'])).toBe(false);
  });
});

describe('userRoleName', () => {
  const t = (k: string) => `t:${k}`;
  it('is the role\'s own name, translated only for a built-in that still has its first one', () => {
    expect(userRoleName(t, { ...user, roleId: 'acc', roleName: 'Accountant' })).toBe('Accountant');
    expect(userRoleName(t, { ...user, roleId: 'purchaser', roleName: 'Purchaser' })).toBe('t:role_purchaser');
    expect(userRoleName(t, { ...user, roleId: 'purchaser', roleName: 'Buyer' })).toBe('Buyer');
  });
  it('is the previewed role in a preview, and the kind on an older backend', () => {
    const m: User = { ...user, role: 'manager', roleId: 'manager', roleName: 'Manager', viewAccess: [] };
    expect(userRoleName(t, effectiveUser({ ...m, preview: { id: 'acc', name: 'Accountant' } })!)).toBe('Accountant');
    expect(userRoleName(t, user)).toBe('t:role_purchaser');
  });
});

describe('the phone', () => {
  it('keeps the bars the built-in roles have', () => {
    expect(phoneTabs(builtInAccess('manager'), true)).toEqual(['home', 'history', 'submit', 'inventory', 'me']);
    expect(phoneTabs(builtInAccess('purchaser'), false)).toEqual(['home', 'history', 'submit', 'market', 'me']);
    expect(phoneTabs([...builtInAccess('purchaser'), 'ebay.view'], false)).toEqual(['home', 'history', 'submit', 'market', 'me']);
  });

  it('always has Home and Profile, and orders and capture only together', () => {
    expect(phoneTabs([], false)).toEqual(['home', 'me']);
    expect(phoneTabs(['payments.view'], false)).toEqual(['home', 'me']);
    expect(phoneTabs(['market.view', 'inventory.view', 'rmb.view'], false)).toEqual(['home', 'market', 'inventory', 'accounting', 'me']);
    expect(phoneTabs(['orders.view', 'inventory.view', 'rmb.view'], false)).toEqual(['home', 'history', 'submit', 'inventory', 'me']);
  });

  it('opens Profile to everyone and the rest by access', () => {
    expect(phoneMayOpen([], 'me')).toBe(true);
    expect(phoneMayOpen([], 'home')).toBe(true);
    expect(phoneMayOpen([], 'analysis')).toBe(false);
    expect(phoneMayOpen(['rmb.view'], 'accounting')).toBe(true);
    expect(phoneMayOpen(['rmb.view'], 'shipping')).toBe(false);
  });

  it('opens Inventory to whoever may read lots: all of them, or their own', () => {
    expect(phoneMayOpen(['inventory.view'], 'inventory')).toBe(true);
    expect(phoneMayOpen(['orders.view'], 'inventory')).toBe(true);
    expect(phoneMayOpen(['market.view'], 'inventory')).toBe(false);
  });
});
