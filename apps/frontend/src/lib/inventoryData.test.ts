import { describe, it, expect } from 'vitest';
import { groupShare, inventoryDataFigures, inventoryDataQuery, type InventoryDataFilters } from './inventoryData';

const NONE: InventoryDataFilters = { category: 'all', warehouse: 'all', status: 'stock', purchaser: 'all', search: '' };

describe('inventoryDataQuery', () => {
  it('sends only the group for the unfiltered page', () => {
    expect(inventoryDataQuery(NONE, 'category')).toBe('groupBy=category');
  });

  it('speaks the list\'s parameters', () => {
    const q = new URLSearchParams(inventoryDataQuery(
      { category: 'RAM', warehouse: 'WH-LA1', status: 'Done', purchaser: 'u-1', search: '  m393  ' }, 'brand'));
    expect(Object.fromEntries(q)).toEqual({
      category: 'RAM', warehouse: 'WH-LA1', status: 'Done', purchaser: 'u-1', q: 'm393', groupBy: 'brand',
    });
  });

  it('turns "with sold" into the Show sold toggle, not a status', () => {
    const q = new URLSearchParams(inventoryDataQuery({ ...NONE, status: 'stock+sold' }, 'status'));
    expect(q.get('includeSold')).toBe('1');
    expect(q.has('status')).toBe(false);
  });
});

describe('inventoryDataFigures', () => {
  const totals = { lots: 3, units: 10, pos: 2, cost: 1000, sell: 900, priced_cost: 600, unpriced_units: 4, uncosted_units: 0 };

  it('takes profit and margin over the priced units only', () => {
    const f = inventoryDataFigures(totals);
    expect(f.avgUnitCost).toBe(100);
    expect(f.projectedProfit).toBe(300);
    expect(f.margin).toBeCloseTo(33.33, 2);
  });

  it('has no profit to state when nothing is priced, and no average with no units', () => {
    expect(inventoryDataFigures({ ...totals, sell: 0, priced_cost: 0, unpriced_units: 10 }))
      .toMatchObject({ projectedProfit: null, margin: null });
    expect(inventoryDataFigures({ ...totals, units: 0, unpriced_units: 0, cost: 0 }).avgUnitCost).toBeNull();
  });
});

describe('groupShare', () => {
  it('is the group\'s part of the total, and 0 of an empty total', () => {
    expect(groupShare(250, 1000)).toBe(25);
    expect(groupShare(0, 0)).toBe(0);
  });
});
