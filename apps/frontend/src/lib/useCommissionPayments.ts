import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { acctLedgerPath, type AcctLedger } from './accounting';

export type CommissionBankPayment = {
  id: string; paymentNo?: number; postedAt: string; amount: number; source: string;
  paypalTxnId?: string | null;
  counterparty: string | null; settleStatus: 'settled' | 'pending' | 'failed' | 'reversed';
};

export type CommissionPaymentsData = { book: AcctLedger; bank: CommissionBankPayment[]; bankNet: number };
// Paid, as the move to Done reads it: a bank payment still pending is not.
const hasPayment = (r: CommissionPaymentsData) => r.book.entries.some(e => e.direction === 'out' && !e.voided)
  || r.bank.some(e => e.amount < 0 && e.settleStatus === 'settled');

/** The payments that still stand. One pending counts, as the money is on its
 *  way; one that failed or was reversed stays listed but paid nothing. */
export function liveCommissionPayments(r: CommissionPaymentsData): number {
  return r.book.entries.filter(e => e.direction === 'out' && !e.voided).length
    + r.bank.filter(p => p.amount < 0 && p.settleStatus !== 'failed' && p.settleStatus !== 'reversed').length;
}

export function useCommissionPayments(orderId: string, enabled: boolean) {
  const [version, setVersion] = useState(0);
  const [data, setData] = useState<CommissionPaymentsData | null>(null);
  // The load that last answered, read or refused: until this version has, what
  // is linked is not known.
  const [answered, setAnswered] = useState(-1);
  const read = useCallback(async () => {
    const [book, bank] = await Promise.all([
      api.get<AcctLedger>(acctLedgerPath({ orderId, kind: 'commission' })),
      api.get<{ payments: CommissionBankPayment[]; net: number }>(`/api/bank-transactions/by-order/${encodeURIComponent(orderId)}?kind=commission`),
    ]);
    return { book, bank: bank.payments, bankNet: bank.net };
  }, [orderId]);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    read().then(r => { if (alive) setData(r); }).catch(() => {})
      .finally(() => { if (alive) setAnswered(version); });
    return () => { alive = false; };
  }, [enabled, read, version]);
  const check = async () => {
    const r = await read();
    setData(r);
    return hasPayment(r);
  };
  return { data, loading: enabled && answered !== version, check, hasPayment: data ? hasPayment(data) : false, reload: () => setVersion(v => v + 1), version };
}

export type CommissionPayments = ReturnType<typeof useCommissionPayments>;
