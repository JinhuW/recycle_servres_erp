import { describe, expect, it } from 'vitest';
import { hasLiveCostPayment, showCostPicker } from './poPayments';

describe('hasLiveCostPayment', () => {
  it('counts a settled or pending payment as linked', () => {
    expect(hasLiveCostPayment([{ linkKind: 'payment' }])).toBe(true);
    expect(hasLiveCostPayment([{ linkKind: 'payment', settleStatus: 'settled' }])).toBe(true);
    expect(hasLiveCostPayment([{ linkKind: 'payment', settleStatus: 'pending' }])).toBe(true);
  });

  it('does not count a reversed or failed payment, a refund or a commission', () => {
    expect(hasLiveCostPayment([])).toBe(false);
    expect(hasLiveCostPayment([{ linkKind: 'payment', settleStatus: 'reversed' }])).toBe(false);
    expect(hasLiveCostPayment([{ linkKind: 'payment', settleStatus: 'failed' }])).toBe(false);
    expect(hasLiveCostPayment([{ linkKind: 'refund' }])).toBe(false);
    expect(hasLiveCostPayment([{ linkKind: 'commission' }])).toBe(false);
    expect(hasLiveCostPayment([{ linkKind: null }])).toBe(false);
    expect(hasLiveCostPayment([
      { linkKind: 'payment', settleStatus: 'reversed' },
      { linkKind: 'payment', settleStatus: 'settled' },
    ])).toBe(true);
  });
});

describe('showCostPicker', () => {
  it("hides the picker until this PO's ledger has answered", () => {
    expect(showCostPicker(true, null, 'PO-1:0')).toBe(false);
    expect(showCostPicker(true, { key: 'PO-1:0', linked: false }, 'PO-1:0')).toBe(true);
    expect(showCostPicker(true, { key: 'PO-1:0', linked: true }, 'PO-1:0')).toBe(false);
    // The answer of the load before a link, and of another PO.
    expect(showCostPicker(true, { key: 'PO-1:0', linked: false }, 'PO-1:1')).toBe(false);
    expect(showCostPicker(true, { key: 'PO-1:0', linked: false }, 'PO-2:0')).toBe(false);
    expect(showCostPicker(false, { key: 'PO-1:0', linked: false }, 'PO-1:0')).toBe(false);
  });
});
