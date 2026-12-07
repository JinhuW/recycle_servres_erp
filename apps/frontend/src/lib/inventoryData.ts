// Inventory ▸ Data: the shapes of GET /api/inventory/data and the arithmetic
// the page does on them.

import { NO_WAREHOUSE } from '@recycle-erp/shared';

export const INVENTORY_DATA_GROUPS = ['category', 'warehouse', 'status', 'brand', 'condition', 'purchaser', 'po'] as const;
export type InventoryDataGroupBy = typeof INVENTORY_DATA_GROUPS[number];

// The line statuses a lot can be picked by. Sold and Archived are left out:
// neither is stock, and this page counts stock only.
export const INVENTORY_DATA_STATUSES = ['Draft', 'In Transit', 'Reviewing', 'Done'] as const;

// Days since the PO was placed, in the server's buckets, youngest first.
export const INVENTORY_DATA_AGES = ['0-30', '31-60', '61-90', '91-180', '181+'] as const;
export type InventoryDataAge = typeof INVENTORY_DATA_AGES[number];

export type InventoryDataTotals = {
  lots: number; units: number; pos: number; cost: number; sell: number;
  priced_cost: number; unpriced_units: number; uncosted_units: number;
  /** Days on hand, weighted by cost. */
  age_days: number;
  /** Bought and not yet received. Part of `units` and `cost`. */
  inbound_units: number; inbound_cost: number;
  /** On a sell order that shipped or awaits payment. Not part of any other figure. */
  sold_units: number; sold_cost: number;
};
export type InventoryDataGroup = {
  key: string; label: string; lots: number; units: number; cost: number; sell: number;
  priced_cost: number; unpriced_units: number; age_days: number;
};
export type InventoryDataAgeBucket = { key: InventoryDataAge; lots: number; units: number; cost: number };
export type InventoryDataLot = {
  id: string; label: string; category: string; part_number: string | null; status: string;
  order_id: string; po_line_no: number; warehouse: string;
  units: number; unit_cost: number; cost: number; sell_price: number | null; age_days: number;
};
export type InventoryData = {
  groupBy: InventoryDataGroupBy;
  totals: InventoryDataTotals;
  ages: InventoryDataAgeBucket[];
  groups: InventoryDataGroup[];
  groupCount: number;
  topLots: InventoryDataLot[];
  purchasers: { id: string; name: string }[];
};

export type InventoryDataFilters = {
  category: string;    // a category, or 'all'
  warehouse: string;   // a warehouse id, or 'all'
  status: string;      // a line status, or 'all'
  purchaser: string;   // a user id, or 'all'
  age: string;         // an age bucket, or 'all'
  search: string;
};

export const NO_INVENTORY_DATA_FILTERS: InventoryDataFilters = {
  category: 'all', warehouse: 'all', status: 'all', purchaser: 'all', age: 'all', search: '',
};

/**
 * The warehouse the page is filtered to when the warehouse list leaves it out,
 * an archived one stock still sits in; null otherwise, and while the list loads.
 */
export function unlistedWarehouse(filter: string, listed: readonly { id: string }[] | null): string | null {
  if (!listed || filter === 'all' || filter === NO_WAREHOUSE) return null;
  return listed.some(w => w.id === filter) ? null : filter;
}

/** The query string for one view of the page, in the list's own parameters. */
export function inventoryDataQuery(f: InventoryDataFilters, groupBy: InventoryDataGroupBy): string {
  const p = new URLSearchParams();
  if (f.category !== 'all') p.set('category', f.category);
  if (f.warehouse !== 'all') p.set('warehouse', f.warehouse);
  if (f.status !== 'all') p.set('status', f.status);
  if (f.purchaser !== 'all') p.set('purchaser', f.purchaser);
  if (f.age !== 'all') p.set('age', f.age);
  if (f.search.trim()) p.set('q', f.search.trim());
  p.set('groupBy', groupBy);
  return p.toString();
}

/**
 * Profit and margin over the priced units only: an unpriced lot has a cost and
 * no sell price, and counting its cost against a sell total it adds nothing to
 * would read as a loss. Margin is profit ÷ sell.
 */
export function pricedReturn(t: { units: number; unpriced_units: number; sell: number; priced_cost: number }): {
  profit: number | null; margin: number | null;
} {
  const priced = t.units - t.unpriced_units;
  return {
    profit: priced > 0 ? t.sell - t.priced_cost : null,
    margin: priced > 0 && t.sell > 0 ? ((t.sell - t.priced_cost) / t.sell) * 100 : null,
  };
}

/** A part's share of a whole, 0–100; 0 of an empty whole. */
export function shareOf(part: number, whole: number): number {
  return whole > 0 ? (part / whole) * 100 : 0;
}

export type CostSegment = { key: string; label: string; cost: number; share: number; rest?: number };

/**
 * The groups as the segments of one bar: the `max` largest by cost, and the
 * remainder of the total as a last segment with no key. The remainder is taken
 * from the total rather than the rows, so it also carries any groups past the
 * server's row cap.
 */
export function costSegments(
  groups: readonly { key: string; label: string; cost: number }[], total: number, max: number,
): CostSegment[] {
  const top = groups.filter(g => g.cost > 0).slice(0, max);
  const segs: CostSegment[] = top.map(g => ({ key: g.key, label: g.label, cost: g.cost, share: shareOf(g.cost, total) }));
  const rest = total - top.reduce((s, g) => s + g.cost, 0);
  const others = groups.filter(g => g.cost > 0).length - top.length;
  // A cent of float drift is not a segment.
  if (others > 0 && rest > 0.005) segs.push({ key: '', label: '', cost: rest, share: shareOf(rest, total), rest: others });
  return segs;
}
