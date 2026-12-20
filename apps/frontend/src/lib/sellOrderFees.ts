import { useCallback, useEffect, useState } from 'react';
import type { SellOrderFeeType } from '@recycle-erp/shared';
import { api } from './api';
import type { Translate } from './orderPresentation';

// What a sale cost us beyond the goods. Each fee is a payment: an RMB Flow
// entry of kind `fee`, or this order's share of a Business Account payment.

export type SellOrderFee = {
  id: string; source: 'rmb' | 'bank';
  type: SellOrderFeeType; name: string | null; note: string | null;
  // Dollars; negative for money back. Null with no rate to convert at.
  amountUsd: number | null;
  // False once its payment failed or was reversed.
  counts: boolean;
  // Null to a reader without that book.
  entry: { direction: 'in' | 'out'; amount: number; currency: 'CNY' | 'USD'; method: string; paidBy: string } | null;
  payment: {
    txnId: string; paymentNo: number; counterparty: string | null; settleStatus: string;
    amountUsd: number; othersUsd: number;
  } | null;
};
export type SellOrderFees = { totalUsd: number; fees: SellOrderFee[] };

export type FeeShareBody = { feeType: SellOrderFeeType; feeName: string | null; amountUsd: number; note: string | null };

const enc = encodeURIComponent;
export const feeLinkPayment = (txnId: string, body: FeeShareBody & { sellOrderId: string }) =>
  api.post<{ id: string }>(`/api/bank-transactions/${enc(txnId)}/fees`, body);
export const feeEditShare = (feeId: string, body: FeeShareBody) =>
  api.patch<{ ok: true }>(`/api/bank-transactions/fees/${enc(feeId)}`, body);
export const feeUnlink = (feeId: string) =>
  api.delete<{ ok: true }>(`/api/bank-transactions/fees/${enc(feeId)}`);

/** What a fee is called: its type, or the name given to an Other one. */
export const feeLabel = (type: string, name: string | null | undefined, t: Translate): string =>
  type === 'other' && name ? name : t('feeType_' + type);

/** What is left of a payment after its shares, to the cent. */
export const feeLeft = (total: number, used: number): number => (Math.round(total * 100) - Math.round(used * 100)) / 100;

export function useSellOrderFees(id: string | undefined) {
  const [fees, setFees] = useState<SellOrderFees | null>(null);
  const [gen, setGen] = useState(0);
  useEffect(() => {
    if (!id) return;
    let alive = true;
    api.get<SellOrderFees>(`/api/sell-orders/${enc(id)}/fees`)
      .then(r => { if (alive) setFees(r); })
      // Silent: a side panel must not throw a dialog over an order being edited.
      .catch(() => {});
    return () => { alive = false; };
  }, [id, gen]);
  const reload = useCallback(() => setGen(g => g + 1), []);
  return { fees, reload };
}
