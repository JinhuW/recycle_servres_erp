import type { AccountingDirection, AccountingKind, AccountingMismatch, AccountingTargetType } from '@recycle-erp/shared';
import { fmtCny, splitYuan, type AcctEntry, type AcctEvent } from '../lib/accounting';
import { afterSalesCasePath } from '../lib/route';
import { poStageName, sellStatusLabel, type Translate } from '../lib/orderPresentation';
import { fmtDate, fmtMoney } from '../lib/format';
import { feeLabel } from '../lib/sellOrderFees';

// The few pieces of the RMB book both shells draw the same way.

/** An RMB figure as the book prints it: a small ¥, the whole yuan, and the
 *  jiao/fen quieter. `signed` writes the + of money received too. */
export function Yuan({ value, locale, signed, className }: {
  value: number; locale: string; signed?: boolean; className?: string;
}) {
  const s = splitYuan(value, locale);
  const sign = signed ? (value < 0 ? '−' : '+') : s.sign;
  return (
    <span className={'acct-fig' + (className ? ' ' + className : '')}>
      {sign}<span className="acct-cur">¥</span>{s.whole}<span className="acct-fen">{s.fraction}</span>
    </span>
  );
}

/** A dollar record's figures as dollars first, the book's yuan beside them. */
export type MismatchInOrder = { currency: 'USD'; figure: number; recorded: number };

const both = (usd: number, cny: number, inOrder: MismatchInOrder, locale: string) =>
  `${fmtMoney(usd, inOrder.currency, locale)} (${fmtCny(cny, locale)})`;

/** The book's total for a record against the record's figure, as the red ! says it. */
const mismatchVars = (m: AccountingMismatch, locale: string, o?: MismatchInOrder | null) => ({
  recorded: o ? both(o.recorded, m.recordedCny, o, locale) : fmtCny(m.recordedCny, locale),
  figure: o ? both(o.figure, m.figureCny, o, locale) : fmtCny(m.figureCny, locale),
  pct: (m.pct > 0 ? '+' : '−') + (Math.abs(m.pct) * 100).toFixed(1) + '%',
});

/** The book holds less than the record's figure: paid in part so far. */
export const mismatchIsPartial = (m: AccountingMismatch): boolean => m.recordedCny < m.figureCny;

const partialVars = (m: AccountingMismatch, locale: string, o?: MismatchInOrder | null) => ({
  ...mismatchVars(m, locale, o),
  left: o ? both(o.figure - o.recorded, m.figureCny - m.recordedCny, o, locale) : fmtCny(m.figureCny - m.recordedCny, locale),
});

export function mismatchText(t: Translate, m: AccountingMismatch, locale: string): string {
  return mismatchIsPartial(m)
    ? t('acctPartialHint', partialVars(m, locale))
    : t('acctMismatchHint', mismatchVars(m, locale));
}

/** The form's line under Amount: red when the book total after this entry is
 *  more than 2% over the record, a plain note when it is a part payment. */
export function MismatchWarn({ m, t, locale, inOrder }: {
  m: AccountingMismatch | null; t: Translate; locale: string; inOrder?: MismatchInOrder | null;
}) {
  if (!m) return null;
  if (mismatchIsPartial(m)) {
    return <div className="acct-sub acct-partial" role="status">{t('acctPartialWarn', partialVars(m, locale, inOrder))}</div>;
  }
  return (
    <div className="acct-mismatch-warn" role="alert">
      <span className="acct-mismatch" aria-hidden>!</span>
      <span>{t('acctMismatchWarn', mismatchVars(m, locale, inOrder))}</span>
    </div>
  );
}

/** Why the form asks for a second click, said beside the button that takes it. */
export function mismatchConfirmText(t: Translate, m: AccountingMismatch): string {
  return t(mismatchIsPartial(m) ? 'acctConfirmPartial' : 'acctConfirmOver');
}

/** What an entry is for; a fee says which. */
export const kindLabel = (e: Pick<AcctEntry, 'kind' | 'feeType' | 'feeName'>, t: Translate): string =>
  e.kind === 'fee' && e.feeType ? t('acctFeeKind', { type: feeLabel(e.feeType, e.feeName, t) }) : t('acctKind_' + e.kind);

/** The verb a Record button carries: what the money does for that record. */
export function recordActionKey(kind: AccountingKind, direction: AccountingDirection): string {
  if (direction === 'in') return 'acctRecordReceipt';
  if (kind === 'fee') return 'acctRecordFee';
  return kind === 'after_sales' ? 'acctRecordRefund' : 'acctRecordPayment';
}

/** Where an entry's record lives; a PO opens on the tab the money belongs to. */
export function recordPath(e: Pick<AcctEntry, 'kind' | 'target'>): string | null {
  if (!e.target) return null;
  switch (e.target.type) {
    case 'po': return `/purchase-orders/${encodeURIComponent(e.target.id)}?tab=${e.kind === 'commission' ? 'commission' : 'payment'}`;
    case 'so': return `/sell-orders/${encodeURIComponent(e.target.id)}`;
    case 'as': return afterSalesCasePath(e.target.id);
  }
}

// The i18n key of what a record's own figure is.
export const FIGURE_KEY: Record<Exclude<AccountingKind, 'other'>, string> = {
  purchase: 'acctFigurePurchase',
  commission: 'acctFigureCommission',
  sale: 'acctFigureSale',
  after_sales: 'acctFigureAs',
  fee: 'acctFigureSale',
};

// The i18n key of what a record's side of the book comes to.
export const NET_KEY: Record<Exclude<AccountingKind, 'other'>, string> = {
  purchase: 'acctNetPaid',
  commission: 'acctNetPaid',
  sale: 'acctNetReceived',
  after_sales: 'acctNetRefunded',
  fee: 'acctNetPaid',
};

/** A record's stage in the words its own page uses. */
export function targetStatusLabel(type: AccountingTargetType, status: string, t: Translate): string {
  if (type === 'po') return poStageName(status, t);
  if (type === 'so') return sellStatusLabel(status, t, true);
  return t('asStatus_' + status.replace(/ /g, '_'));
}

export const FIELD_KEY: Record<string, string> = {
  direction: 'acctFieldDirection', kind: 'acctFieldKind', amount: 'acctFieldAmount', currency: 'acctFieldCurrency',
  fxRate: 'acctFieldRate', method: 'acctFieldMethod', occurredOn: 'acctFieldDate', managerId: 'acctFieldPaidBy',
  targetId: 'acctFieldRecord', counterparty: 'acctFieldCounterparty', reference: 'acctFieldReference', note: 'acctFieldNote',
  feeType: 'feeType', feeName: 'feeName',
};

const BACKFILL_KEY: Record<NonNullable<AcctEvent['detail']['backfilled']>, string> = {
  commission_paid_by: 'acctEvBackfilledPaidBy', payment_received_by: 'acctEvBackfilledReceiver', payer: 'acctEvBackfilledPayer',
};

/** What wrote an event nobody did: an entry filled in from a record's own
 *  payer, or moved or voided by its PO's side of the link. Null for an
 *  event a person made. The history and the Activity page both say it. */
export function eventAgent(e: Pick<AcctEvent, 'kind' | 'detail'>, t: Translate): string | null {
  const byPo = !!e.detail.synced || !!e.detail.backfilled;
  return e.kind === 'voided' && byPo ? t('acctEvVoidedPo')
    : e.detail.backfilled ? t(BACKFILL_KEY[e.detail.backfilled])
    : e.detail.synced === 'po' ? t(e.detail.clearedReview ? 'acctEvSyncedPoCleared' : 'acctEvSyncedPo')
    : null;
}

/** One line of an entry's history; an event nobody made says what did it. */
export function HistoryLine({ e, t, locale }: { e: AcctEvent; t: Translate; locale: string }) {
  const by = eventAgent(e, t);
  return (
    <div>
      {by ?? (
        <><span style={{ fontWeight: 600 }}>{e.actor?.name ?? '—'}</span> {eventLine(e, t)}</>
      )}
      <span className="acct-history-when">{fmtDate(e.at, locale)}</span>
    </div>
  );
}

function eventLine(e: AcctEvent, t: Translate): string {
  switch (e.kind) {
    case 'created': return t('acctEvCreated');
    case 'edited': return t(e.detail.clearedReview ? 'acctEvEditedCleared' : 'acctEvEdited', {
      fields: Object.keys(e.detail.changes ?? {}).map(k => FIELD_KEY[k] ? t(FIELD_KEY[k]) : k).join(', '),
    });
    case 'voided': return t('acctEvVoided', { reason: e.detail.reason ?? '' });
    case 'restored': return t('acctEvRestored');
    case 'unlinked': return t('acctEvUnlinked', { id: e.detail.orderId ?? '' });
    case 'reviewed': return t('acctEvReviewed');
    case 'unreviewed': return t('acctEvUnreviewed');
    case 'queried': return t('acctEvQueried', { text: e.detail.text ?? '' });
    case 'answered': return t('acctEvAnswered', { text: e.detail.text ?? '' });
    case 'query_withdrawn': return t('acctEvQueryWithdrawn');
    case 'attachment_added': return t('acctEvAttachAdded', { name: e.detail.filename ?? '' });
    case 'attachment_removed': return t('acctEvAttachRemoved', { name: e.detail.filename ?? '' });
  }
}

