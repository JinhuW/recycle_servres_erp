import { useState } from 'react';
import { KIND_DEFAULT_DIRECTION, type AccountingKind } from '@recycle-erp/shared';
import { Icon } from '../../../components/Icon';
import { RouteLink } from '../../../components/RouteLink';
import { FIGURE_KEY, NET_KEY, Yuan, recordActionKey } from '../../../components/AccountingBits';
import { useCan, useMayWork } from '../../../lib/access';
import { useT } from '../../../lib/i18n';
import { showSuccessToast } from '../../../lib/errorToast';
import { fmtMoney } from '../../../lib/format';
import { accountingEntryPath, paymentsForOrderPath } from '../../../lib/route';
import { fmtBookDay, owedOnSale, signedCny, signedNative, type AcctLedger, type AcctScope } from '../../../lib/accounting';
import { useAccountingTarget } from '../../../lib/useAccountingTarget';
import type { SavedEntry } from '../../../lib/useAccountingEntryForm';
import type { EntryPreset } from '../../../lib/accountingForm';
import { EntryDialog } from './EntryDialog';
import '../../../styles/accounting.css';

// A sell order's fees have a card of their own.
type CardKind = Exclude<AccountingKind, 'other' | 'fee'>;

const EMPTY_KEY: Record<CardKind, string> = {
  purchase: 'acctCardEmptyPurchase',
  commission: 'acctCardEmptyCommission',
  sale: 'acctCardEmptySale',
  after_sales: 'acctCardEmptyAs',
};

export const scopeKind = (s: AcctScope): CardKind =>
  'orderId' in s ? s.kind : 'sellOrderId' in s ? 'sale' : 'after_sales';

/** What a new entry on the record starts as. */
export function recordPreset({ target, entries }: AcctLedger, kind: CardKind): EntryPreset {
  // Money a CNY order still has to bring in is the obvious amount to book.
  const owed = target.currency === 'CNY' && target.amount != null && kind === 'sale'
    ? owedOnSale(target.amount, entries) : 0;
  // The next receipt usually goes to whoever took the last one.
  const lastReceiver = kind === 'sale'
    ? entries.find(e => e.kind === 'sale' && e.direction === 'in')?.manager.id : undefined;
  return { kind, target, managerId: lastReceiver, ...(owed > 0 ? { amount: owed } : {}) };
}

/** The record's entries, each a link to itself, and what they come to.
 *  `native` reads a dollar order's entries in dollars, the book's yuan beside. */
export function LedgerRows({ ledger, kind, native }: { ledger: AcctLedger; kind: CardKind; native?: boolean }) {
  const { t, locale } = useT();
  const cur = ledger.target.currency;
  const inOrder = native && cur !== 'CNY';
  const nativeNet = inOrder
    ? Math.round(ledger.entries.reduce((s, e) => s + signedNative(e, cur, ledger.fx.rate), 0) * 100) / 100 : 0;
  const money = (n: number, signed?: boolean) =>
    (signed ? (n < 0 ? '−' : '+') : '') + fmtMoney(signed ? Math.abs(n) : n, cur, locale);
  return (
    <div className="acct-card-rows">
      {ledger.entries.map(e => (
        <RouteLink key={e.id} to={accountingEntryPath(e.id)} className="acct-card-row">
          <span className="acct-card-day">{fmtBookDay(e.occurredOn, locale)}</span>
          <span className="acct-card-what">
            {[kind === 'sale' && e.kind !== 'sale' ? t('acctKind_' + e.kind) : null, e.manager.name, t('acctMethod_' + e.method)]
              .filter(Boolean).join(' · ')}
          </span>
          {inOrder ? (
            <span className="acct-card-dual">
              <span className={'acct-fig' + (e.direction === 'in' ? ' acct-in' : '')}>{money(signedNative(e, cur, ledger.fx.rate), true)}</span>
              <Yuan value={signedCny(e)} locale={locale} signed className="acct-card-book" />
            </span>
          ) : (
            <Yuan value={signedCny(e)} locale={locale} signed className={e.direction === 'in' ? 'acct-in' : undefined} />
          )}
        </RouteLink>
      ))}
      <div className="acct-card-net">
        <span>{t(NET_KEY[kind])}</span>
        {inOrder ? (
          <span className="acct-card-dual">
            <span className="acct-fig">{money(nativeNet)}</span>
            <Yuan value={ledger.net} locale={locale} className="acct-card-book" />
          </span>
        ) : (
          <Yuan value={ledger.net} locale={locale} />
        )}
      </div>
    </div>
  );
}

/** The record's own figure, for weighing the entries against. */
export function LedgerFigure({ ledger: { target, fx }, kind }: { ledger: AcctLedger; kind: CardKind }) {
  const { t, locale } = useT();
  if (target.amount == null) return null;
  return (
    <div className="acct-card-ref">
      {t(FIGURE_KEY[kind])} {fmtMoney(target.amount, target.currency, locale)}
      {target.currency === 'USD' && target.amountCny != null && (
        <> ≈ <Yuan value={target.amountCny} locale={locale} /> · {t('acctRateNote', { rate: fx.rate.toFixed(4) })}</>
      )}
    </div>
  );
}

// A record's side of the managers' RMB book, on the record's own page: what
// has been booked against it, what that comes to, and a Record button with
// the record already chosen. The host shows it to whoever sees the book.
export function AccountingCard({ scope, className, onRecorded, recordLabel, recordHint }: {
  scope: AcctScope;
  className?: string;
  onRecorded?: (r: SavedEntry) => void;
  recordLabel?: string;
  recordHint?: string;
}) {
  const { t } = useT();
  const { ledger, reload } = useAccountingTarget(scope);
  const [recording, setRecording] = useState(false);
  const mayWork = useMayWork('rmb.view');
  const opensPayments = useCan()('payments.view');
  const kind = scopeKind(scope);
  if (!ledger) return null;

  const { target } = ledger;
  const action = t(recordLabel ?? recordActionKey(kind, KIND_DEFAULT_DIRECTION[kind]));

  return (
    <div className={className ?? 'oe-ledger'}>
      <div className="acct-card-head">
        <div className="acct-card-title">{t('acctCardTitle')}</div>
        {target.payerBusiness && 'orderId' in scope ? (
          // The Business Account's money is Payments', not the RMB Flow's.
          opensPayments && <RouteLink to={paymentsForOrderPath(scope.orderId)} className="btn sm ghost">{t('payLedgerOpen')}</RouteLink>
        ) : mayWork && (
          <button type="button" className="btn sm" onClick={() => setRecording(true)}>
            <Icon name="plus" size={12} /> {action}
          </button>
        )}
      </div>
      {mayWork && recordHint && !target.payerBusiness && <div className="acct-hint">{t(recordHint)}</div>}
      {target.payerBusiness && <div className="acct-card-empty">{t('acctPaidFromBusiness')}</div>}
      {ledger.entries.length === 0 ? (
        <div className="acct-card-empty">{t(EMPTY_KEY[kind])}</div>
      ) : (
        <LedgerRows ledger={ledger} kind={kind} />
      )}
      <LedgerFigure ledger={ledger} kind={kind} />
      {recording && (
        <EntryDialog
          preset={recordPreset(ledger, kind)}
          onClose={() => setRecording(false)}
          onSaved={r => {
            setRecording(false);
            showSuccessToast(t('acctRecordedToast', { id: r.id }));
            reload();
            onRecorded?.(r);
          }}
        />
      )}
    </div>
  );
}
