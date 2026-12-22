import type { AccessKey } from '@recycle-erp/shared';
import type { MobileViewId } from './route';

// Which accesses open each phone screen; any one will do, null is everyone.
// Inventory answers someone with Purchase orders with their own lots, so it
// opens for them by address, though only Inventory's own access lists it.
const PHONE_ACCESS: Record<MobileViewId, readonly AccessKey[] | null> = {
  home: null,
  me: null,
  analysis: ['analysis.view'],
  history: ['orders.view'],
  shipping: ['orders.view'],
  market: ['market.view'],
  inventory: ['inventory.view', 'orders.view'],
  accounting: ['rmb.view'],
};

export function phoneMayOpen(held: readonly AccessKey[], view: MobileViewId): boolean {
  const keys = PHONE_ACCESS[view];
  return keys === null || keys.some(k => held.includes(k));
}

export type PhoneTab = 'home' | 'history' | 'submit' | 'market' | 'inventory' | 'accounting' | 'me';

const SIDE_TABS = [['market', 'market.view'], ['inventory', 'inventory.view'], ['accounting', 'rmb.view']] as const;

/**
 * The tab bar, five at most. Orders and capture leave one slot, which goes to
 * the first page held; Home links the rest. A manager's slot goes to
 * Inventory: Market is a purchaser's buying aid, and stock is what a manager
 * checks from the floor.
 */
export function phoneTabs(held: readonly AccessKey[], manager: boolean): PhoneTab[] {
  const side = SIDE_TABS.filter(([, key]) => held.includes(key)).map(([id]) => id);
  const spare = manager ? side.filter(id => id === 'inventory') : side.slice(0, 1);
  return held.includes('orders.view')
    ? ['home', 'history', 'submit', ...spare, 'me']
    : ['home', ...side, 'me'];
}
