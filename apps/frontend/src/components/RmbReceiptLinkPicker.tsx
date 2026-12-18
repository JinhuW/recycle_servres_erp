import { useCallback } from 'react';
import { acctEntries, acctPatch, fmtBookDay, type AcctRow } from '../lib/accounting';
import { showSuccessToast } from '../lib/errorToast';
import { fmtMoney } from '../lib/format';
import { useT } from '../lib/i18n';
import { TxnLinkPicker } from './TxnLinkPicker';

// Money already in the RMB Flow that names no order yet, and the link that
// makes it this sell order's receipt.
export function RmbReceiptLinkPicker({ sellOrderId, onLinked }: { sellOrderId: string; onLinked: () => void }) {
  const { t, locale } = useT();
  const search = useCallback(async (q: string, cursor?: string) => {
    const r = await acctEntries(new URLSearchParams({
      q, direction: 'in', unlinked: '1', limit: '30', ...(cursor ? { cursor } : {}),
    }).toString());
    // Money in on a purchase, a commission or a case is a refund to us, not a
    // customer paying; one loses its record when that record is deleted.
    return { ...r, rows: r.rows.filter(e => e.kind === 'other' || e.kind === 'sale') };
  }, []);
  const party = (e: AcctRow) => e.counterparty ?? t('soPayNoPayer');
  const figure = (e: AcctRow) => fmtMoney(e.amount, e.currency, locale);

  return (
    <TxnLinkPicker
      search={search}
      link={async e => {
        await acctPatch(e.id, {
          kind: 'sale', targetId: sellOrderId, onlyUnlinked: true, expectedVersion: e.review?.version,
        });
        onLinked();
        showSuccessToast(t('payCostLinked'));
      }}
      describe={e => ({
        party: party(e), id: e.id, figure: figure(e),
        detail: [fmtBookDay(e.occurredOn, locale, true), e.manager.name, t('acctMethod_' + e.method), e.note]
          .filter(Boolean).join(' · '),
      })}
      confirm={e => (e.counterparty
        ? t('soPayLinkConfirm', { amount: figure(e), party: e.counterparty, id: sellOrderId })
        : t('soPayLinkConfirmNoPayer', { amount: figure(e), manager: e.manager.name, id: sellOrderId }))}
      placeholder={t('soPaySearchRmbPh')}
      hint={t('soPaySearchRmbHint')}
    />
  );
}
