import { describe, it, expect } from 'vitest';
import { ACCESSES, ALL_ACCESS, GRANTABLE_ACCESS, builtInAccess, parseAccess } from '@recycle-erp/shared';

describe('the list of accesses', () => {
  it('gives the built-in roles what they have today', () => {
    expect(builtInAccess('manager')).toEqual([...ALL_ACCESS]);
    expect(builtInAccess('purchaser')).toEqual(parseAccess(['analysis.view', 'actions.view',
      'orders.view', 'clients.view', 'leads_reddit.view', 'market.view', 'fleet.view']));
    expect(builtInAccess('ebay')).toEqual(['ebay.view']);
  });
  it('never offers the admin accesses', () => {
    for (const k of ['access.manage', 'settings.manage', 'fleet.control']) expect(GRANTABLE_ACCESS).not.toContain(k);
    expect(GRANTABLE_ACCESS).toHaveLength(20);
  });
  it('drops unknown and repeated keys', () => {
    expect(parseAccess(['market.view', 'nope.view', 'market.view'])).toEqual(['market.view']);
  });
  it('lists 23 accesses once each, grantable exactly when not admin', () => {
    expect(ALL_ACCESS).toHaveLength(23);
    expect(new Set(ALL_ACCESS).size).toBe(23);
    expect(ACCESSES.filter((a) => a.group === 'admin').map((a) => a.key)).toEqual(
      ['access.manage', 'settings.manage', 'fleet.control']);
    expect(ACCESSES.every((a) => a.grantable === (a.group !== 'admin'))).toBe(true);
  });
});
