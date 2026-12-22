// What the PO page reads off its cost ledger (GET /api/bank-transactions/by-order/:id).

export type LedgerLink = {
  linkKind: 'payment' | 'refund' | 'commission' | null;
  paymentNo?: number;
  // Optional: absent from an API older than v1.127.0, where it means settled.
  settleStatus?: 'settled' | 'pending' | 'failed' | 'reversed';
};

/** Whether the PO's cost has a payment that still stands. One that failed or
 *  was reversed stays on the ledger, badged, but paid nothing; one still
 *  pending counts, as the money is on its way. */
export function hasLiveCostPayment(payments: readonly LedgerLink[]): boolean {
  return payments.some(p => p.linkKind === 'payment' && p.settleStatus !== 'failed' && p.settleStatus !== 'reversed');
}

/** The first payment that still stands, for naming it. */
export function liveCostPayment<T extends LedgerLink>(payments: readonly T[]): T | null {
  return payments.find(p => hasLiveCostPayment([p])) ?? null;
}

/** What one read of the ledger said, and which read it was. */
export type CostLinkState = { key: string; linked: boolean } | null;

/** Whether the payment search shows: only once this PO's current ledger has
 *  answered and found no live payment. Before that it is not known, and an
 *  answer for another PO or an earlier load is not an answer. */
export function showCostPicker(canEdit: boolean, state: CostLinkState, key: string): boolean {
  return canEdit && state !== null && state.key === key && !state.linked;
}
