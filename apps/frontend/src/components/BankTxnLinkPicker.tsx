import { useCallback } from 'react';
import { ApiError, api } from '../lib/api';
import { showSuccessToast, showWarnToast } from '../lib/errorToast';
import { fmtDate, fmtMoney } from '../lib/format';
import { useT } from '../lib/i18n';
import { TxnLinkPicker, type TxnPage } from './TxnLinkPicker';

// A Business Account payment is a PayPal or Mercury transaction: the search
// over the unlinked, settled ones, and the link that files the picked one
// against a PO's cost, its commission, or a sell order the buyer paid.

type BankCandidate = {
  id: string; postedAt: string; counterparty: string | null; amount: number; currency: string;
  source: string; paypalTxnId: string | null; description: string | null;
};

type Kind = 'cost' | 'commission' | 'sale';

type Props = {
  /** The PO, or for `sale` the sell order. */
  orderId: string;
  kind: Kind;
  onLinked: () => void;
  /** The PO page's rule: refuse when the PO already has a live payment. */
  sole?: boolean;
  /** The search runs only while it is shown. */
  active?: boolean;
  disabled?: boolean;
  onBusy?: (busy: boolean) => void;
};

const LINKED: Record<Kind, string> = { cost: 'payCostLinked', commission: 'cpPaymentLinked', sale: 'payCostLinked' };
const CONFIRM: Record<Kind, string> = {
  cost: 'payCostLinkConfirm', commission: 'cpLinkBusinessConfirm', sale: 'soPayLinkConfirm',
};

const party = (e: BankCandidate) => e.counterparty ?? e.source;

export function BankTxnLinkPicker({ orderId, kind, onLinked, sole = false, ...rest }: Props) {
  const { t, locale } = useT();
  const sale = kind === 'sale';
  const direction = sale ? 'in' : 'out';
  const search = useCallback((q: string, cursor?: string) =>
    api.get<TxnPage<BankCandidate>>('/api/bank-transactions?' + new URLSearchParams({
      q, direction, limit: '30', ...(cursor ? { cursor } : {}), status: 'unlinked', settle: 'settled',
    })), [direction]);
  const figure = (e: BankCandidate) => fmtMoney(Math.abs(e.amount), e.currency, locale);

  const link = async (row: BankCandidate) => {
    try {
      await api.post(`/api/bank-transactions/${encodeURIComponent(row.id)}/link`, {
        ...(sale ? { sellOrderId: orderId } : { orderId, kind }), onlyUnlinked: true, ...(sole ? { sole: true } : {}),
      });
    } catch (e) {
      // Someone linked a payment to this PO meanwhile: the reloaded ledger
      // shows it, and this picker steps aside.
      if (!(sole && e instanceof ApiError && e.status === 409)) throw e;
      showWarnToast(e.message);
      onLinked();
      return;
    }
    onLinked();
    showSuccessToast(t(LINKED[kind]));
  };

  return (
    <TxnLinkPicker
      {...rest}
      search={search}
      link={link}
      describe={e => ({
        party: party(e), id: e.id, figure: figure(e),
        detail: `${fmtDate(e.postedAt, locale)} · ${e.paypalTxnId ?? e.description ?? e.source}`,
      })}
      confirm={e => t(CONFIRM[kind], { amount: figure(e), party: party(e), id: orderId })}
      placeholder={t('cpSearchBusinessPh')}
      hint={t(sale ? 'soPaySearchBankHint' : 'cpSearchHint')}
    />
  );
}
