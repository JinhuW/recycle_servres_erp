import { describe, it, expect } from 'vitest';
import {
  costSegments, inventoryDataQuery, pricedReturn, shareOf, unlistedWarehouse, NO_INVENTORY_DATA_FILTERS as NONE,
} from './inventoryData';
import { NO_WAREHOUSE } from '@recycle-erp/shared';

describe('inventoryDataQuery', () => {
  it('sends only the group for the unfiltered page', () => {
    expect(inventoryDataQuery(NONE, 'category')).toBe('groupBy=category');
  });

  it('speaks the list\'s parameters, plus purchaser and age', () => {
    const q = new URLSearchParams(inventoryDataQuery(
      { category: 'RAM', warehouse: 'WH-LA1', status: 'Done', purchaser: 'u-1', age: '181+', search: '  m393  ' }, 'brand'));
    expect(Object.fromEntries(q)).toEqual({
      category: 'RAM', warehouse: 'WH-LA1', status: 'Done', purchaser: 'u-1', age: '181+', q: 'm393', groupBy: 'brand',
    });
  });

  it('never asks for sold stock', () => {
    const q = new URLSearchParams(inventoryDataQuery(NONE, 'status'));
    expect(q.has('includeSold')).toBe(false);
    expect(q.has('status')).toBe(false);
  });
});

describe('pricedReturn', () => {
  const t = { units: 10, sell: 900, priced_cost: 600, unpriced_units: 4 };

  it('takes profit and margin over the priced units only', () => {
    const r = pricedReturn(t);
    expect(r.profit).toBe(300);
    expect(r.margin).toBeCloseTo(33.33, 2);
  });

  it('has no profit to state when nothing is priced', () => {
    expect(pricedReturn({ ...t, sell: 0, priced_cost: 0, unpriced_units: 10 })).toEqual({ profit: null, margin: null });
  });
});

describe('shareOf', () => {
  it('is the part of the whole, and 0 of an empty whole', () => {
    expect(shareOf(250, 1000)).toBe(25);
    expect(shareOf(0, 0)).toBe(0);
  });
});

describe('costSegments', () => {
  const groups = [
    { key: 'a', label: 'A', cost: 500 }, { key: 'b', label: 'B', cost: 300 },
    { key: 'c', label: 'C', cost: 150 }, { key: 'd', label: 'D', cost: 50 }, { key: 'e', label: 'E', cost: 0 },
  ];

  it('keeps every group when they fit, dropping the ones that cost nothing', () => {
    expect(costSegments(groups, 1000, 5).map(s => s.key)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('folds what does not fit into one closing segment that fills the bar', () => {
    const segs = costSegments(groups, 1000, 2);
    expect(segs.map(s => [s.key, s.cost, s.rest])).toEqual([['a', 500, undefined], ['b', 300, undefined], ['', 200, 2]]);
    expect(segs.reduce((s, x) => s + x.share, 0)).toBeCloseTo(100);
  });

  it('is empty for an empty total', () => {
    expect(costSegments([], 0, 5)).toEqual([]);
  });
});

describe('unlistedWarehouse', () => {
  const listed = [{ id: 'WH-DEN' }, { id: 'WH-LA' }];
  it('names a filter to a warehouse the list leaves out, such as an archived one', () => {
    expect(unlistedWarehouse('WH-OLD', listed)).toBe('WH-OLD');
  });
  it('is null for a listed warehouse, All, not recorded, and while the list loads', () => {
    expect(unlistedWarehouse('WH-LA', listed)).toBeNull();
    expect(unlistedWarehouse('all', listed)).toBeNull();
    expect(unlistedWarehouse(NO_WAREHOUSE, listed)).toBeNull();
    expect(unlistedWarehouse('WH-OLD', null)).toBeNull();
  });
});
