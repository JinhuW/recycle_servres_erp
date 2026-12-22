import { describe, expect, it } from 'vitest';
import { dueOf, linkGap, needsLinkConfirm, rankByGap } from './paymentLink';

describe('linkGap', () => {
  it('reads the payment unsigned against what is still due', () => {
    expect(linkGap(-1499.99, dueOf(1278.8))).toBe(221.19);
    expect(linkGap(500, dueOf(800, 300))).toBe(0);
    expect(linkGap(-100, dueOf(null))).toBeNull();
  });
  it('confirms only beyond a dollar', () => {
    expect(needsLinkConfirm(linkGap(-1499.99, 1278.8))).toBe(true);
    expect(needsLinkConfirm(linkGap(-1279.5, 1278.8))).toBe(false);
    expect(needsLinkConfirm(linkGap(-1000, 1278.8))).toBe(true);
    expect(needsLinkConfirm(null)).toBe(false);
  });
});

describe('rankByGap', () => {
  it('puts the closest first, keeps pinned rows on top, sinks unknowns', () => {
    const rows = [
      { id: 'far', gap: 300 },
      { id: 'none', gap: null },
      { id: 'txn', gap: 50, pin: true },
      { id: 'near', gap: -2 },
      { id: 'exact', gap: 0 },
    ];
    expect(rankByGap(rows, r => r.gap, r => !!r.pin).map(r => r.id))
      .toEqual(['txn', 'exact', 'near', 'far', 'none']);
  });
});
