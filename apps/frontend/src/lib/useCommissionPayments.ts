import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api';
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

const refused = (e: unknown) => e instanceof ApiError && e.status === 403;

export type CommissionReads = {
  /** A manager looking as another role, whose ledgers may be refused. */
  previewing: boolean;
  /** Whether the role the page is drawn for holds RMB Flow and Payments. */
  readable: boolean;
};

/** Null when a preview hides a ledger: whether it is paid is then not known. */
async function readPayments(orderId: string, { previewing, readable }: CommissionReads): Promise<CommissionPaymentsData | null> {
  // Asking anyway only collects a refusal, and each one has the app re-read
  // the member's access.
  if (previewing && !readable) return null;
  const [book, bank] = await Promise.allSettled([
    api.get<AcctLedger>(acctLedgerPath({ orderId, kind: 'commission' })),
    api.get<{ payments: CommissionBankPayment[]; net: number }>(`/api/bank-transactions/by-order/${encodeURIComponent(orderId)}?kind=commission`),
  ]);
  if (book.status === 'fulfilled' && bank.status === 'fulfilled') {
    return { book: book.value, bank: bank.value.payments, bankNet: bank.value.net };
  }
  // Only the preview's own refusal is "not known"; anything else is a load
  // that failed, and stops whatever was waiting on it.
  for (const r of [book, bank]) {
    if (r.status === 'rejected' && !(previewing && refused(r.reason))) throw r.reason;
  }
  return null;
}

export function useCommissionPayments(orderId: string, enabled: boolean, { previewing, readable }: CommissionReads) {
  const [version, setVersion] = useState(0);
  const [data, setData] = useState<CommissionPaymentsData | null>(null);
  // The load that last answered, read or refused: until this version has, what
  // is linked is not known.
  const [answered, setAnswered] = useState(-1);
  const [hidden, setHidden] = useState(false);
  const read = useCallback(() => readPayments(orderId, { previewing, readable }), [orderId, previewing, readable]);
  const take = (r: CommissionPaymentsData | null) => { setData(r); setHidden(r === null); };
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    read().then(r => { if (alive) take(r); }).catch(() => {})
      .finally(() => { if (alive) setAnswered(version); });
    return () => { alive = false; };
  }, [enabled, read, version]);
  // Not known counts as not paid here, so Done asks for its evidence.
  const check = async () => {
    const r = await read();
    take(r);
    return r !== null && hasPayment(r);
  };
  return { data, hidden, loading: enabled && answered !== version, check, hasPayment: data ? hasPayment(data) : false, reload: () => setVersion(v => v + 1), version };
}

export type CommissionPayments = ReturnType<typeof useCommissionPayments>;
