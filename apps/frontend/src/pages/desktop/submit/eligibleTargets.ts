import type { OrderSummary } from '../../../lib/types';

// Draft POs the current purchaser may append the in-progress submit lines to:
// their own, and never the throwaway draft this submit session created on mount
// (passed as excludeId).
//
// No category filter: a PO may hold lines of any mix, so there is nothing left
// for one to protect. It used to exist because appending an SSD line to a RAM
// order was rejected by the API.
export function eligibleDraftTargets(
  orders: ReadonlyArray<OrderSummary>,
  opts: { meId: string | undefined; excludeId: string | null },
): OrderSummary[] {
  const { meId, excludeId } = opts;
  if (!meId) return [];
  return orders.filter(o =>
    o.lifecycle === 'draft' &&
    o.userId === meId &&
    o.id !== excludeId,
  );
}

// The empty draft of the user's own a new submit resumes, newest first: one
// with no lines yet has nothing to merge into, so the picker can't offer it,
// and leaving it beside a fresh PO is how orphan drafts piled up. One that
// already records something (a package's note, a payment, a payer, fees) is a
// particular purchase, and the form's first save would overwrite it.
export function resumableDraft(
  orders: ReadonlyArray<OrderSummary>,
  meId: string | undefined,
): OrderSummary | null {
  const empty = eligibleDraftTargets(orders, { meId, excludeId: null }).filter(o =>
    o.lineCount === 0 && !o.notes && o.payment === 'company' && !o.paypalTxnId && !o.supplier &&
    !o.otherFees && !o.otherFeesNote && !o.totalCost);
  return empty.reduce<OrderSummary | null>((a, o) => (!a || o.createdAt > a.createdAt ? o : a), null);
}
