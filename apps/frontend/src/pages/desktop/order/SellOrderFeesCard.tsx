import { useState } from 'react';
import { Icon } from '../../../components/Icon';
import { RouteLink } from '../../../components/RouteLink';
import { useMayWork } from '../../../lib/access';
import { acctEntry, type AcctEntryDetail } from '../../../lib/accounting';
import { handleFetchError, showSuccessToast } from '../../../lib/errorToast';
import { fmtMoney, fmtUSD } from '../../../lib/format';
import { useT } from '../../../lib/i18n';
import { accountingEntryPath, paymentPath } from '../../../lib/route';
import { feeLabel, type SellOrderFee, type SellOrderFees } from '../../../lib/sellOrderFees';
import { formatPaymentNo } from '@recycle-erp/shared';
import { EntryDialog } from '../accounting/EntryDialog';
import { FeeLinkDialog } from './FeeLinkDialog';
import '../../../styles/accounting.css';

type Open = { kind: 'record' } | { kind: 'link'; fee?: SellOrderFee } | { kind: 'entry'; entry: AcctEntryDetail };

// What the sale cost us beyond the goods. Record writes a new RMB Flow entry;
// Link files a payment already made.
export function SellOrderFeesCard({ sellOrderId, party, archived, fees, onChanged }: {
  sellOrderId: string;
  party: string;
  archived: boolean;
  fees: SellOrderFees;
  onChanged: () => void;
}) {
  const { t, locale } = useT();
  const worksRmb = useMayWork('rmb.view') && !archived;
  const worksBank = useMayWork('payments.view') && !archived;
  const [open, setOpen] = useState<Open | null>(null);

  const edit = (f: SellOrderFee) => {
    if (f.source === 'bank') { setOpen({ kind: 'link', fee: f }); return; }
    acctEntry(f.id).then(r => setOpen({ kind: 'entry', entry: r.entry })).catch(handleFetchError);
  };
  const done = (msg: string) => { setOpen(null); showSuccessToast(msg); onChanged(); };

  return (
    <div className="card so-page-card">
      <div className="acct-card-head">
        <div className="acct-card-title">{t('feesTitle')}</div>
        {(worksRmb || worksBank) && (
          <span className="fee-card-acts">
            {worksRmb && (
              <button type="button" className="btn sm" onClick={() => setOpen({ kind: 'record' })}>
                <Icon name="plus" size={12} /> {t('acctRecordFee')}
              </button>
            )}
            <button type="button" className="btn sm ghost" onClick={() => setOpen({ kind: 'link' })}>{t('feeLinkPayment')}</button>
          </span>
        )}
      </div>
      {fees.fees.length === 0 ? (
        <div className="acct-card-empty">{t(worksRmb || worksBank ? 'feesEmpty' : 'feesEmptyView')}</div>
      ) : (
        <ul className="fee-list">
          {fees.fees.map(f => {
            const label = feeLabel(f.type, f.name, t);
            return (
              <li key={f.id}>
                <span className="fee-name">{label}</span>
                <span className={'mono fee-amount' + (f.counts ? '' : ' fee-dead')}>
                  {f.amountUsd == null ? '—' : fmtUSD(f.amountUsd, locale)}
                </span>
                {f.note && <span className="fee-note">{f.note}</span>}
                <span className="fee-sub">
                  {f.entry ? (
                    <>
                      <RouteLink to={accountingEntryPath(f.id)} className="mono rec-link">{f.id}</RouteLink>
                      <span>
                        {[t('acctMethod_' + f.entry.method), f.entry.paidBy,
                          f.entry.currency === 'CNY' ? fmtMoney(f.entry.amount, 'CNY', locale) : null].filter(Boolean).join(' · ')}
                      </span>
                    </>
                  ) : f.payment ? (
                    <>
                      <RouteLink to={paymentPath(f.payment.paymentNo)} className="mono rec-link">{formatPaymentNo(f.payment.paymentNo)}</RouteLink>
                      {f.payment.counterparty && <span>{f.payment.counterparty}</span>}
                    </>
                  ) : null}
                  {!f.counts && <span className="chip dot neg" style={{ fontSize: 10.5 }}>{t('feeNotCounted')}</span>}
                  {(f.source === 'rmb' ? worksRmb : worksBank) && (
                    <button type="button" className="btn sm ghost fee-edit" aria-label={t('feeEditAria', { name: label })}
                            onClick={() => edit(f)}>
                      {t('feeEdit')}
                    </button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {open?.kind === 'record' && (
        <EntryDialog
          preset={{ kind: 'fee', target: { id: sellOrderId, party } }}
          onClose={() => setOpen(null)}
          onSaved={r => done(t('acctRecordedToast', { id: r.id }))}
        />
      )}
      {open?.kind === 'entry' && (
        <EntryDialog
          entry={open.entry}
          onClose={() => setOpen(null)}
          onSaved={() => done(t('feeSavedToast'))}
        />
      )}
      {open?.kind === 'link' && (
        <FeeLinkDialog
          sellOrderId={sellOrderId}
          fee={open.fee}
          onClose={() => setOpen(null)}
          onSaved={what => done(t(what === 'linked' ? 'feeLinkedToast' : what === 'saved' ? 'feeSavedToast' : 'feeUnlinkedToast'))}
        />
      )}
    </div>
  );
}
