// What the signed-in member may open. The API decides; this is how the app
// keeps from drawing a page, or sending a call, the API would refuse.

import { useMemo } from 'react';
import { ACCESSES, builtInAccess, type AccessKey } from '@recycle-erp/shared';
import { useEffectiveUser } from './tweaks';
import type { User } from './types';

/**
 * The accesses the app is drawn by: in a preview the previewed role's. A
 * backend older than roles sends none, and then the role's built-in set is
 * what it allows.
 */
export function heldAccess(user: User | null): readonly AccessKey[] {
  if (!user) return [];
  if (user.viewAccess) return user.viewAccess;
  const base = builtInAccess(user.role);
  return user.ebayAccess && !base.includes('ebay.view') ? [...base, 'ebay.view'] : base;
}

/** Holds the eBay desk and nothing else: the one member Home is closed to. */
export function isEbayOnly(held: readonly AccessKey[]): boolean {
  return held.length === 1 && held[0] === 'ebay.view';
}

export function useHeld(): readonly AccessKey[] {
  const user = useEffectiveUser();
  return useMemo(() => heldAccess(user), [user]);
}

/** Whether the viewer may open what `key` covers. */
export function useCan(): (key: AccessKey) => boolean {
  const held = useHeld();
  return (key) => held.includes(key);
}

/**
 * Which figures the stock screens show. Someone without the whole stock sees
 * their own lots, priced but without what they cost.
 */
export function useStockMoney(): { cost: boolean; price: boolean } {
  const can = useCan();
  const cost = can('inventory.view') && can('inventory_costs.view');
  return { cost, price: cost || !can('inventory.view') };
}

const WORKS = new Set<AccessKey>(ACCESSES.filter(a => a.gives === 'work').map(a => a.key));

/**
 * Whether `user` may change things under `key`, not only read them. Some tabs
 * are read only for everyone but a Manager.
 */
export function mayWork(user: User | null, key: AccessKey): boolean {
  return user?.role === 'manager' || (WORKS.has(key) && heldAccess(user).includes(key));
}

export function useMayWork(key: AccessKey): boolean {
  return mayWork(useEffectiveUser(), key);
}
