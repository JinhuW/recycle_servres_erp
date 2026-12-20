import { describe, it, expect } from 'vitest';
import { fillFoundSpare, foundSpare, knownFoundFree, lotRoom, priceScope, withFoundLots, type FoundLot } from './sellOrderLineEdits';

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

describe('found units of a product', () => {
  type Line = {
    _cid: string; inventoryId: string | null; qty: number; maxQty: number;
    sourceOrderId: string | null; sourceLineNo: number | null; warehouse: string | null;
    found?: object; foundLots?: FoundLot[];
  };
  const line = (_cid: string, o: Partial<Line> = {}): Line => ({
    _cid, inventoryId: _cid, qty: 3, maxQty: 3, sourceOrderId: 'PO-1', sourceLineNo: 1, warehouse: 'LA1', ...o,
  });
  const lot = (inventoryId: string, free: number): FoundLot => ({ inventoryId, free, note: 'box' });
  const make = (l: Line, f: FoundLot, qty: number): Line =>
    ({ ...l, _cid: `new-${f.inventoryId}`, inventoryId: f.inventoryId, qty, maxQty: f.free, found: {} });

  it('counts and takes units found earlier that never reached the order', () => {
    const l = line('a', { foundLots: [lot('f', 2)] });
    expect(foundSpare([l], l)).toBe(2);
    expect(fillFoundSpare([l], l, 1, make)).toEqual([l, make(l, lot('f', 2), 1)]);
  });

  it("uses the order's own found line first, and counts its lot once", () => {
    const l = line('a', { foundLots: [lot('f', 4), lot('g', 2)] });
    const f = line('f', { qty: 1, maxQty: 4, found: {} });
    expect(foundSpare([l, f], l)).toBe(5);
    expect(fillFoundSpare([l, f], l, 4, make).map(x => [x.inventoryId, x.qty])).toEqual([['a', 3], ['f', 4], ['g', 1]]);
  });

  it('goes by the newest report on the draft, not the line a dialog was opened with', () => {
    const opened = line('a');
    const other = line('b', { sourceLineNo: 2 });
    const lines = withFoundLots([opened, other], opened, [lot('f', 2)]);
    expect(foundSpare(lines, opened)).toBe(2);
    expect(knownFoundFree(lines, opened)).toBe(2);
    expect(knownFoundFree(lines, other)).toBe(0);
  });

  it('a newer report moves the cap of a found line already on the order', () => {
    const f = line('f', { qty: 1, maxQty: 4, found: {} });
    expect(withFoundLots([line('a'), f], f, [lot('f', 2)]).map(x => x.maxQty)).toEqual([3, 2]);
  });
});
