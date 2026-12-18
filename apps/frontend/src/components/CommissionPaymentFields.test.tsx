import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CommissionBankPayment, CommissionPayments, CommissionPaymentsData } from '../lib/useCommissionPayments';

// Rendered without a DOM or language provider, so `t` returns its key.
vi.mock('../lib/api', () => ({ ApiError: class extends Error {}, api: { get: vi.fn(() => new Promise(() => undefined)) } }));

const { CommissionPaymentFields } = await import('./CommissionPaymentFields');
const { liveCommissionPayments } = await import('../lib/useCommissionPayments');

const bank = (over: Partial<CommissionBankPayment> = {}): CommissionBankPayment => ({
  id: 'b1', paymentNo: 123, postedAt: '2026-11-04T18:00:00Z', amount: -360, source: 'paypal',
  counterparty: 'C&MTRADING LLC', settleStatus: 'settled', paypalTxnId: '9D639532M4786334W', ...over,
});
const entry = (over: object = {}) => ({
  id: 'RMB-1', direction: 'out', kind: 'commission', amount: 2500, currency: 'CNY', amountCny: 2500,
  method: 'wechat', occurredOn: '2026-11-04', manager: { id: 'u1', name: 'Alex' }, voided: null, ...over,
});
const data = (b: CommissionBankPayment[], entries: object[] = []) =>
  ({ bank: b, bankNet: -360, book: { entries, net: -2500 } }) as unknown as CommissionPaymentsData;

const render = (d: CommissionPaymentsData | null, { loading = false, editable = true, hidden = false } = {}) => renderToString(
  <CommissionPaymentFields
    orderId="PO-1" editable={editable} onLinked={() => {}} rmbFlow={<div>rmb-flow</div>}
    paidBy={{ paidBy: { kind: 'company', linked: true } } as never}
    shots={{ atts: [], uploading: false, add: () => {}, remove: () => {} }}
    payments={{ data: d, loading, hidden } as CommissionPayments}
  />);

describe('liveCommissionPayments', () => {
  it('counts what still stands', () => {
    expect(liveCommissionPayments(data([bank(), bank({ settleStatus: 'pending' })], [entry()]))).toBe(3);
  });
  it('leaves out failed, reversed, voided and incoming money', () => {
    expect(liveCommissionPayments(data(
      [bank({ settleStatus: 'failed' }), bank({ settleStatus: 'reversed' }), bank({ amount: 360 })],
      [entry({ voided: { at: '', by: null, reason: '' } }), entry({ direction: 'in' })],
    ))).toBe(0);
  });
});

describe('the commission payment', () => {
  it('shows a linked payment in place of the search', () => {
    const html = render(data([bank()]));
    expect(html).toContain('C&amp;MTRADING LLC');
    expect(html).toContain('$360.00');
    expect(html).toContain('PAY-123');
    expect(html).toContain('cpAddAnother');
    expect(html).not.toContain('cpSearchTransactions');
    expect(html).not.toContain('cpPaymentSource');
  });
  it('shows an RMB payment in place of Create', () => {
    const html = render(data([], [entry()]));
    expect(html).toContain('Alex');
    expect(html).toContain('cpAddAnother');
    expect(html).not.toContain('rmb-flow');
    expect(html).not.toContain('cpPaymentSource');
  });
  it('searches when nothing is linked, or the payments could not be read', () => {
    expect(render(data([]))).toContain('cpSearchTransactions');
    expect(render(null)).toContain('cpSearchTransactions');
  });
  it('keeps a reversed payment listed and searches again', () => {
    const html = render(data([bank({ settleStatus: 'reversed' })]));
    expect(html).toContain('paySettleReversed');
    expect(html).toContain('cpSearchTransactions');
    expect(html).not.toContain('cpPaidFrom');
  });
  it('asks nothing until the payments have answered', () => {
    const html = render(null, { loading: true });
    expect(html).toContain('cpPaymentsLoading');
    expect(html).not.toContain('cpSearchTransactions');
  });
  it('says so, and offers no second payment, when a preview hides them', () => {
    const html = render(null, { hidden: true });
    expect(html).toContain('cpHiddenInPreview');
    expect(html).not.toContain('cpPaymentSource');
    expect(html).not.toContain('cpSearchTransactions');
    expect(html).not.toContain('cpAddAnother');
  });
  it('offers a reader nothing to add', () => {
    expect(render(data([bank()]), { editable: false })).not.toContain('cpAddAnother');
  });
});
