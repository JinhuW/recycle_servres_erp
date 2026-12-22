import { describe, it, expect } from 'vitest';
import { parseManualPrice, maxBuyAt, paidTone, priceHint } from './marketPrice';

describe('parseManualPrice', () => {
  it('reads a typed price', () => {
    expect(parseManualPrice('42.5')).toBe(42.5);
  });
  it('refuses a blank field rather than reading it as $0', () => {
    expect(parseManualPrice('')).toBeNull();
    expect(parseManualPrice('   ')).toBeNull();
  });
  it('refuses zero, negative and non-numeric prices', () => {
    expect(parseManualPrice('0')).toBeNull();
    expect(parseManualPrice('-3')).toBeNull();
    expect(parseManualPrice('abc')).toBeNull();
  });
});

describe('maxBuyAt', () => {
  it('takes the target margin off the sell price', () => {
    expect(maxBuyAt(100, 0.3)).toBe(70);
    expect(maxBuyAt(37.2, 0.3)).toBe(26.04);
  });
});

describe('paidTone', () => {
  // Sell $100 at a 30% margin: max buy $70, red past $85.
  it('is neutral without a paid price or a max buy', () => {
    expect(paidTone(null, 70, 0.3)).toBe('none');
    expect(paidTone(50, null, 0.3)).toBe('none');
  });
  it('is on target at or under the max buy', () => {
    expect(paidTone(70, 70, 0.3)).toBe('on');
    expect(paidTone(60, 70, 0.3)).toBe('on');
  });
  it('warns, not alarms, for a buy a little over the ceiling', () => {
    expect(paidTone(75, 70, 0.3)).toBe('over');
    expect(paidTone(85, 70, 0.3)).toBe('over');
  });
  it('is material once more than half the margin is gone', () => {
    expect(paidTone(85.5, 70, 0.3)).toBe('material');
    expect(paidTone(110, 70, 0.3)).toBe('material');
  });
});

describe('priceHint', () => {
  const base = { lastPrice: null, avgSell: null, internalSales: { avgPrice: null }, ebaySold: { price: null } };
  it('prefers the recorded price, then the average, our sales, eBay', () => {
    expect(priceHint({ ...base, lastPrice: 5, avgSell: 6 })).toEqual({ price: 5, source: 'last' });
    expect(priceHint({ ...base, avgSell: 6, ebaySold: { price: 7 } })).toEqual({ price: 6, source: 'avg' });
    expect(priceHint({ ...base, internalSales: { avgPrice: 8.123 }, ebaySold: { price: 7 } }))
      .toEqual({ price: 8.12, source: 'internal' });
    expect(priceHint({ ...base, ebaySold: { price: 7 } })).toEqual({ price: 7, source: 'ebay' });
  });
  it('has nothing to offer for a part never priced anywhere', () => {
    expect(priceHint(base)).toBeNull();
  });
});
