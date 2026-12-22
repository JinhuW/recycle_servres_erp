import { describe, it, expect } from 'vitest';
import { groupMargin, knownShortCodes } from './InventoryProductTable';

describe('knownShortCodes', () => {
  it('drops the codes no lot recorded, and repeats', () => {
    expect(knownShortCodes([null, 'A1', undefined, 'A1', 'B2'])).toEqual(['A1', 'B2']);
    expect(knownShortCodes([null, null])).toEqual([]);
    expect(knownShortCodes(undefined)).toEqual([]);
  });
});

describe('groupMargin', () => {
  it('is the share of the sell price left over the average unit cost', () => {
    expect(groupMargin({ sell_price: 200, unit_cost_avg: 150 })).toBeCloseTo(0.25);
    expect(groupMargin({ sell_price: 100, unit_cost_avg: 120 })).toBeCloseTo(-0.2);
  });
  it('is unknown without a sell price or a cost', () => {
    expect(groupMargin({ sell_price: null, unit_cost_avg: 10 })).toBeNull();
    expect(groupMargin({ sell_price: 0, unit_cost_avg: 10 })).toBeNull();
    expect(groupMargin({ sell_price: 10 })).toBeNull();
  });
});
