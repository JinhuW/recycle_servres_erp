import { useCallback, useState } from 'react';
import { BankTxnLinkPicker } from '../../../components/BankTxnLinkPicker';
import { Icon } from '../../../components/Icon';
import { PaymentSourceSwitch } from '../../../components/PaymentFields';
import { RmbReceiptLinkPicker } from '../../../components/RmbReceiptLinkPicker';
import { useCan, useMayWork } from '../../../lib/access';
import { showSuccessToast } from '../../../lib/errorToast';
import { useT } from '../../../lib/i18n';
import { useAccountingTarget } from '../../../lib/useAccountingTarget';
import { EntryDialog } from '../accounting/EntryDialog';
import { LedgerFigure, LedgerRows, recordPreset } from '../accounting/AccountingCard';
import { PoPaymentsLedger } from './PoPaymentsLedger';
import '../../../styles/accounting.css';

// How a sell order was paid: the managers' RMB Flow receipts and the bank
// payments linked to it. One order can have both, so the switch picks only
// which kind to add; everything linked stays listed.
export function SellOrderPaymentCard({ sellOrderId, takesBank, locale, version, onMoneyChanged }: {
  sellOrderId: string;
  /** False where the API refuses a bank link: a Closed or archived order. */
  takesBank: boolean;
  locale: string;
  /** Changes when the page changed the order, whose total the ledger carries. */
  version: string;
  /** Money was recorded or linked: the order's Received and Balance due moved. */
  onMoneyChanged: () => void;
}) {
  const { t } = useT();
  const can = useCan();
  const seesRmb = can('rmb.view');
  const seesBank = can('payments.view');
  const addsRmb = useMayWork('rmb.view');
  const addsBank = useMayWork('payments.view') && takesBank;
  const [picked, setPicked] = useState<'rmb' | 'business'>('rmb');
  const source = addsRmb && addsBank ? picked : addsBank ? 'business' : 'rmb';
  const [recording, setRecording] = useState(false);
  const [linking, setLinking] = useState(false);
  const [bankGen, setBankGen] = useState(0);
  // Null until the read answers, and after a failed one: not known is not none.
  const [bankCount, setBankCount] = useState<number | null>(null);
  const { ledger, reload } = useAccountingTarget(seesRmb ? { sellOrderId } : null, version);
  const onBankLoaded = useCallback((rows: readonly unknown[] | null) => setBankCount(rows?.length ?? null), []);

  if (!seesRmb && !seesBank) return null;

  const empty = (!seesRmb || ledger?.entries.length === 0) && (!seesBank || bankCount === 0);

  return (
    <div className="card so-page-card so-pay">
      <div className="acct-card-head">
        <div className="acct-card-title">{t('soPayTitle')}</div>
      </div>
      {addsRmb && addsBank && (
        <PaymentSourceSwitch value={source} onChange={s => { setPicked(s); setLinking(false); }} />
      )}
      {addsRmb && source === 'rmb' && (
        <>
          <div className="so-pay-acts">
            {ledger && (
              <button type="button" className="btn sm" onClick={() => setRecording(true)}>
                <Icon name="plus" size={12} /> {t('acctRecordReceipt')}
              </button>
            )}
            <button type="button" className="btn sm ghost" aria-expanded={linking} onClick={() => setLinking(v => !v)}>
              {linking ? t('cancel') : t('soPayLinkExisting')}
            </button>
          </div>
          {linking && (
            <div>
              <RmbReceiptLinkPicker sellOrderId={sellOrderId} onLinked={() => { setLinking(false); reload(); onMoneyChanged(); }} />
            </div>
          )}
        </>
      )}
      {addsBank && source === 'business' && (
        <div>
          <BankTxnLinkPicker orderId={sellOrderId} kind="sale" onLinked={() => { setBankGen(g => g + 1); onMoneyChanged(); }} />
        </div>
      )}

      {empty && <div className="acct-card-empty">{t(seesRmb && seesBank ? 'soPayEmpty' : seesRmb ? 'acctCardEmptySale' : 'soPayEmptyBank')}</div>}
      {seesBank && (
        <PoPaymentsLedger key={bankGen} scope={{ sellOrderId }} locale={locale} className="so-pay-part" onLoaded={onBankLoaded} />
      )}
      {ledger && ledger.entries.length > 0 && (
        <div className="so-pay-part">
          <div className="acct-card-title">{t('acctCardTitle')}</div>
          <LedgerRows ledger={ledger} kind="sale" native />
        </div>
      )}
      {ledger && <LedgerFigure ledger={ledger} kind="sale" />}

      {recording && ledger && (
        <EntryDialog
          preset={recordPreset(ledger, 'sale')}
          onClose={() => setRecording(false)}
          onSaved={r => {
            setRecording(false);
            showSuccessToast(t('acctRecordedToast', { id: r.id }));
            reload();
            onMoneyChanged();
          }}
        />
      )}
    </div>
  );
}
