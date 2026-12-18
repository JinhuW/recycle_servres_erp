import { describe, expect, it } from 'vitest';
import { takeUnits } from './takeUnits';

const lot = (sourceOrderId: string | null, qty: number, sourceLineNo: number | null = 1, found?: object) =>
  ({ sourceOrderId, qty, sourceLineNo, found });
const read = (r: ReturnType<typeof takeUnits<ReturnType<typeof lot>>>) =>
  r.map(t => [t.line.sourceOrderId, t.take]);

describe('takeUnits', () => {
  const lots = [lot('PO-1552', 5), lot('PO-999', 4), lot('PO-1503', 6)];

  it('takes the oldest PO first, by number', () => {
    expect(read(takeUnits(lots, 7, 'oldest'))).toEqual([['PO-999', 4], ['PO-1503', 3], ['PO-1552', 0]]);
  });
  it('takes the newest PO first, still listed oldest first', () => {
    expect(read(takeUnits(lots, 7, 'newest'))).toEqual([['PO-999', 0], ['PO-1503', 2], ['PO-1552', 5]]);
  });
  it('never takes more than there is', () => {
    expect(takeUnits(lots, 99, 'oldest').reduce((a, t) => a + t.take, 0)).toBe(15);
  });
  it('orders one PO by line, a found lot after the lot it was found on', () => {
    const r = takeUnits([lot('PO-1', 1, 2), lot('PO-1', 1, 1, { note: null }), lot('PO-1', 1, 1)], 3, 'oldest');
    expect(r.map(t => [t.line.sourceLineNo, !!t.line.found])).toEqual([[1, false], [1, true], [2, false]]);
  });
  it('leaves a hand-typed line for last and passes over a line held at 0', () => {
    expect(read(takeUnits([lot(null, 3, null), lot('PO-1', 0), lot('PO-2', 2)], 3, 'oldest')))
      .toEqual([['PO-1', 0], ['PO-2', 2], [null, 1]]);
  });
});
