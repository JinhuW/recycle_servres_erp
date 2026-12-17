import { useState, type ReactNode } from 'react';
import { formatPaymentNo } from '@recycle-erp/shared';
import { Yuan } from './AccountingBits';
import { AttachmentChip } from './AttachmentChip';
import { BankTxnLinkPicker } from './BankTxnLinkPicker';
import { Icon } from './Icon';
import { PaymentSourceSwitch } from './PaymentFields';
import { useT } from '../lib/i18n';
import { PAID_BY_COMPANY, paidByLabel, type CommissionPaidBy } from '../lib/useCommissionPaidBy';
import type { ProofAttachment } from '../lib/usePaymentProof';
import { ConfirmDialog } from '../pages/desktop/settings/dialogs';
import { RouteLink } from './RouteLink';
import { fmtBookDay, type AcctEntry } from '../lib/accounting';
import { accountingEntryPath, paymentPath, paymentsForOrderPath } from '../lib/route';
import { fmtDate, fmtMoney } from '../lib/format';
import { liveCommissionPayments, type CommissionBankPayment, type CommissionPayments } from '../lib/useCommissionPayments';
import '../styles/accounting.css';

// Legacy evidence stays readable while payments live in their own ledgers.
export type CommissionShots = {
  atts: ProofAttachment[];
  uploading: boolean;
  add: (files: FileList | null) => void;
  remove: (att: ProofAttachment) => void;
};

type Props = {
  orderId: string;
  paidBy: CommissionPaidBy;
  shots: CommissionShots;
  editable: boolean;
  payments: CommissionPayments;
  onLinked: () => void;
  rmbFlow?: ReactNode;
};

function LinkedPayment({ from, paid, party, amount, status, meta, open }: {
  from: string; paid: boolean; party: string; amount: ReactNode;
  status?: ReactNode; meta: ReactNode[]; open: ReactNode;
}) {
  const { t } = useT();
  return (
    <div className={'commission-paid' + (paid ? ' is-paid' : '')}>
      <div className="commission-paid-main">
        <div className="commission-paid-from">
          {paid && <Icon name="check" size={13} stroke={3} />}
          {t(paid ? 'cpPaidFrom' : 'cpPaymentFrom', { source: from })}
        </div>
        <div className="commission-paid-party">{party}</div>
        <div className="commission-paid-meta">{meta.map((m, i) => <span key={i}>{m}</span>)}</div>
      </div>
      <div className="commission-paid-side">
        <span className="commission-paid-amount mono">{amount}</span>
        {status}
        {open}
      </div>
    </div>
  );
}

const SETTLE_CHIP = { settled: 'pos', pending: 'warn', failed: 'muted', reversed: 'neg' } as const;

function BankPaymentCard({ orderId, payment: p }: { orderId: string; payment: CommissionBankPayment }) {
  const { t, locale } = useT();
  return (
    <LinkedPayment
      from={t('payBusiness')}
      paid={p.amount < 0 && p.settleStatus === 'settled'}
      party={p.counterparty ?? (p.source === 'paired' ? 'PayPal + Mercury' : p.source)}
      amount={(p.amount > 0 ? '+' : '') + fmtMoney(Math.abs(p.amount), 'USD', locale)}
      status={<span className={'chip dot ' + SETTLE_CHIP[p.settleStatus]}>
        {t('paySettle' + p.settleStatus[0].toUpperCase() + p.settleStatus.slice(1))}
      </span>}
      meta={[
        fmtDate(p.postedAt, locale),
        ...(p.paymentNo != null ? [<span className="mono">{formatPaymentNo(p.paymentNo)}</span>] : []),
        ...(p.paypalTxnId ? [<span className="mono">{p.paypalTxnId}</span>] : []),
      ]}
      open={<RouteLink to={p.paymentNo != null ? paymentPath(p.paymentNo) : paymentsForOrderPath(orderId, p.id)}
        className="btn sm commission-bank-open">{t('cpOpenPayment')}</RouteLink>}
    />
  );
}

function RmbPaymentCard({ entry: e }: { entry: AcctEntry }) {
  const { t, locale } = useT();
  const out = e.direction === 'out';
  return (
    <LinkedPayment
      from={t('acctCardTitle')}
      paid={out}
      party={e.manager.name}
      amount={<Yuan value={e.amountCny} locale={locale} signed={!out} />}
      meta={[fmtBookDay(e.occurredOn, locale), t('acctMethod_' + e.method)]}
      open={<RouteLink to={accountingEntryPath(e.id)} className="btn sm">{t('cpOpenPayment')}</RouteLink>}
    />
  );
}

export function CommissionPaymentFields({ orderId, paidBy, shots, editable, payments, onLinked, rmbFlow }: Props) {
  const { t, locale } = useT();
  const [source, setSource] = useState<'rmb' | 'business'>(paidBy.paidBy?.kind === 'company' ? 'business' : 'rmb');
  const [busy, setBusy] = useState(false);
  // How many payments stood when Add another was pressed, so the next one to
  // land closes the form by itself.
  const [addingAt, setAddingAt] = useState<number | null>(null);

  const { data, loading, hidden } = payments;
  const live = data ? liveCommissionPayments(data) : 0;
  const adding = live > 0 && addingAt === live;
  const picking = editable && !loading && !hidden && (live === 0 || adding);
  const bank = data?.bank ?? [];
  // The RMB Flow card lists its own entries.
  const rmb = picking && source === 'rmb' ? [] : (data?.book.entries ?? []).filter(e => !e.voided);

  return (
    <div className="commission-transactions">
      {hidden && <div className="acct-hint" role="status">{t('cpHiddenInPreview')}</div>}
      {live === 0 && (!hidden || paidBy.paidBy) && <div className="acct-hint">{t('cpPaidByLabel')}: {paidByLabel(paidBy.paidBy, t)}</div>}
      {(bank.length > 0 || rmb.length > 0) && (
        <div className="commission-paid-list">
          {bank.map(p => <BankPaymentCard key={p.id} orderId={orderId} payment={p} />)}
          {rmb.map(e => <RmbPaymentCard key={e.id} entry={e} />)}
          {data && bank.length > 1 && (
            <div className="acct-card-net"><span>{t('payLedgerNet')}</span><span className="mono">{fmtMoney(Math.abs(data.bankNet), 'USD', locale)}</span></div>
          )}
          {data && rmb.length > 1 && (
            <div className="acct-card-net"><span>{t('payLedgerNet')}</span><Yuan value={Math.abs(data.book.net)} locale={locale} /></div>
          )}
        </div>
      )}
      {editable && loading && !data && <div className="acct-hint" role="status">{t('cpPaymentsLoading')}</div>}
      {picking && (
        <>
          <PaymentSourceSwitch value={source} disabled={busy} onChange={setSource} />
          {source === 'rmb' ? rmbFlow : (
            <BankTxnLinkPicker orderId={orderId} kind="commission" onBusy={setBusy} onLinked={() => {
              setAddingAt(null);
              paidBy.sync({ kind: 'company', linked: true });
              payments.reload();
              onLinked();
            }} />
          )}
        </>
      )}
      {editable && live > 0 && !loading && (
        <button type="button" className="btn sm ghost commission-add" disabled={busy}
                onClick={() => setAddingAt(adding ? null : live)}>
          {adding ? t('cancel') : <><Icon name="plus" size={12} /> {t('cpAddAnother')}</>}
        </button>
      )}
      {shots.atts.length > 0 && (
        <div>
          <span className="label">{t('cpShotLabel')}</span>
          <div className="ho-chips">{shots.atts.map(a => <AttachmentChip key={a.id} a={a} />)}</div>
        </div>
      )}
    </div>
  );
}

// The yes behind every change to Paid by except an upload's first record: a
// pick in the select, or an upload by a manager other than the one on file.
// The page renders it once, beside its other dialogs, so an upload in the
// Done dialog asks too.
// Above the Done dialog (110), whose drop box can be what opened it.
const DIALOG_ABOVE_DONE = 120;

// Done is the step after the commission is paid, so the manager is asked
// right when the payment lands instead of having to remember Mark as Done.
export function CommissionDoneAsk({ orderId, onConfirm, onCancel }: {
  orderId: string; onConfirm: () => void; onCancel: () => void;
}) {
  const { t } = useT();
  return (
    <ConfirmDialog
      title={t('cpDoneAskTitle', { id: orderId })}
      message={t('cpDoneAskMsg')}
      confirmLabel={t('cpDoneAskConfirm')}
      cancelLabel={t('cpDoneAskLater')}
      zIndex={DIALOG_ABOVE_DONE}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

export function CommissionPaidByConfirm({ paidBy }: { paidBy: CommissionPaidBy }) {
  const { t } = useT();
  const change = paidBy.pending;
  if (!change) return null;
  const from = paidByLabel(paidBy.paidBy, t);
  const onConfirm = () => void paidBy.confirm();
  if (change.reason === 'upload') {
    return (
      <ConfirmDialog
        title={t('cpPaidByTakeTitle')}
        message={t('cpPaidByTakeMsg', { from })}
        confirmLabel={t('cpPaidByTakeConfirm')}
        zIndex={DIALOG_ABOVE_DONE}
        onCancel={paidBy.cancel}
        onConfirm={onConfirm}
      />
    );
  }
  const to = change.value === '' ? t('cpPaidByNone')
    : change.value === PAID_BY_COMPANY ? t('payBusiness')
    : paidBy.nameFor(change.value) ?? '';
  return (
    <ConfirmDialog
      title={t('cpPaidByChangeTitle')}
      message={t('cpPaidByChangeMsg', { from, to })}
      confirmLabel={t('cpPaidByChangeConfirm')}
      zIndex={DIALOG_ABOVE_DONE}
      onCancel={paidBy.cancel}
      onConfirm={onConfirm}
    />
  );
}
