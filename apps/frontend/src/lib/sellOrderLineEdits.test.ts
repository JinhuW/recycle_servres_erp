import { describe, it, expect } from 'vitest';
import { lotRoom, priceScope } from './sellOrderLineEdits';

const L = (_cid: string, o: Partial<{ pn: string; unitPrice: number; inventoryId: string | null; qty: number; maxQty: number }> = {}) =>
  ({ _cid, pn: 'P', unitPrice: 10, inventoryId: 'lot' as string | null, qty: 3, maxQty: 10, ...o });

describe('priceScope', () => {
  const scope = (lines: ReturnType<typeof L>[], ...edited: string[]) =>
    [...priceScope(lines, new Set(edited), l => l.pn)].sort();

  it("reaches every line of a product sold at one price, and no other product's", () => {
    expect(scope([L('a'), L('b'), L('c', { pn: 'Q' })], 'a')).toEqual(['a', 'b']);
  });

  it('stays on the edited line once the product is at two prices', () => {
    expect(scope([L('a', { unitPrice: 12 }), L('b')], 'b')).toEqual(['b']);
  });

  it('judges each product of a folded row on its own', () => {
    const lines = [L('a'), L('b', { pn: 'Q' }), L('c', { pn: 'Q', unitPrice: 12 }), L('d')];
    expect(scope(lines, 'a', 'b')).toEqual(['a', 'b', 'd']);
  });
});

describe('lotRoom', () => {
  it("leaves out what the order's other lines of the lot hold", () => {
    const lines = [L('a', { qty: 3 }), L('b', { qty: 4 }), L('c', { inventoryId: 'other', qty: 5 })];
    expect(lines.map(l => lotRoom(lines, l))).toEqual([6, 7, 10]);
  });

  it('is never below 0, and typed lines share no lot', () => {
    const lines = [L('a', { qty: 9 }), L('b', { qty: 4, maxQty: 5 })];
    expect(lotRoom(lines, lines[1]!)).toBe(0);
    const typed = [L('a', { inventoryId: null }), L('b', { inventoryId: null })];
    expect(lotRoom(typed, typed[0]!)).toBe(10);
  });
});
