// Inventory ▸ Data: the shapes of GET /api/inventory/data and the arithmetic
// the page does on them.

export const INVENTORY_DATA_GROUPS = ['category', 'warehouse', 'status', 'brand', 'condition', 'purchaser', 'po'] as const;
export type InventoryDataGroupBy = typeof INVENTORY_DATA_GROUPS[number];

// The line statuses a lot can be picked by. Archived is left out: an archived
// PO's goods are not stock, and the page has nothing to say about them.
export const INVENTORY_DATA_STATUSES = ['Draft', 'In Transit', 'Reviewing', 'Done', 'Sold'] as const;

export type InventoryDataTotals = {
  lots: number; units: number; pos: number; cost: number; sell: number;
  priced_cost: number; unpriced_units: number; uncosted_units: number;
};
export type InventoryDataGroup = {
  key: string; label: string; lots: number; units: number; cost: number; sell: number; unpriced_units: number;
};
export type InventoryData = {
  groupBy: InventoryDataGroupBy;
  totals: InventoryDataTotals;
  groups: InventoryDataGroup[];
  groupCount: number;
  purchasers: { id: string; name: string }[];
};

export type InventoryDataFilters = {
  category: string;    // a category, or 'all'
  warehouse: string;   // a warehouse id, or 'all'
  // 'stock' is the list's default (everything not sold), 'stock+sold' its
  // Show sold toggle, anything else one line status.
  status: string;
  purchaser: string;   // a user id, or 'all'
  search: string;
};

/** The query string for one view of the page, in the list's own parameters. */
export function inventoryDataQuery(f: InventoryDataFilters, groupBy: InventoryDataGroupBy): string {
  const p = new URLSearchParams();
  if (f.category !== 'all') p.set('category', f.category);
  if (f.warehouse !== 'all') p.set('warehouse', f.warehouse);
  if (f.status === 'stock+sold') p.set('includeSold', '1');
  else if (f.status !== 'stock') p.set('status', f.status);
  if (f.purchaser !== 'all') p.set('purchaser', f.purchaser);
  if (f.search.trim()) p.set('q', f.search.trim());
  p.set('groupBy', groupBy);
  return p.toString();
}

/**
 * The figures derived from the totals. Profit and margin are over the priced
 * units only: an unpriced lot has a cost and no sell price, and counting its
 * cost against a sell total it adds nothing to would read as a loss.
 */
export function inventoryDataFigures(t: InventoryDataTotals): {
  avgUnitCost: number | null; projectedProfit: number | null; margin: number | null;
} {
  const priced = t.units - t.unpriced_units;
  return {
    avgUnitCost: t.units > 0 ? t.cost / t.units : null,
    projectedProfit: priced > 0 ? t.sell - t.priced_cost : null,
    margin: priced > 0 && t.sell > 0 ? ((t.sell - t.priced_cost) / t.sell) * 100 : null,
  };
}

/** A group's share of the total cost, 0–100. */
export function groupShare(cost: number, total: number): number {
  return total > 0 ? (cost / total) * 100 : 0;
}
