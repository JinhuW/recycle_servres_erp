import {
  KIND_DEFAULT_DIRECTION, KIND_TARGET, isIsoDate, recordMismatch,
  type AccountingCurrency, type AccountingMismatch, type AccountingDirection, type AccountingKind, type AccountingMethod, type IsoDate,
  type SellOrderFeeType,
} from '@recycle-erp/shared';
import type { AcctEntry, AcctEntryBody, AcctTarget } from './accounting';

// The entry form both shells render: the state, the rules that move it, and
// the one place it turns into a request. One module so the desktop dialog and
// the phone sheet can't drift.

// A record named by its id, with whatever the opener knew about it.
export type FormTarget = Pick<AcctTarget, 'id'> & Partial<AcctTarget>;

export type EntryForm = {
  direction: AccountingDirection;
  // Once the manager flips it, a kind change no longer resets it.
  directionTouched: boolean;
  kind: AccountingKind;
  target: FormTarget | null;
  // Opened from a record's own page: the record is the point, not a field.
  targetLocked: boolean;
  amount: string;
  amountSource: 'order' | 'receipt' | 'manual';
  // The order card may already know the unpaid part of a sale.
  orderAmountOverride?: number;
  currency: AccountingCurrency;
  fxRate: string;
  method: AccountingMethod;
  occurredOn: IsoDate;
  // Who paid: a person's id. The Business Account's money is Payments'.
  managerId: string;
  // Once the manager picks a payer, a record's payer no longer moves it.
  managerTouched: boolean;
  counterparty: string;
  counterpartyTouched: boolean;
  note: string;
  // Read only while the kind is `fee`.
  feeType: SellOrderFeeType;
  feeName: string;
};

export type EntryPreset = {
  kind: AccountingKind;
  target?: FormTarget;
  direction?: AccountingDirection;
  managerId?: string;
  amount?: number;
};

// Whom a record says the money was with. A fee goes to a carrier or a broker,
// not to the order's customer.
const partyOf = (kind: AccountingKind, t: FormTarget | null | undefined): string => kind === 'fee' ? '' : t?.party ?? '';

// The record's own payer, as the form picks it: the person, or nothing to say.
const payerOf = (t: FormTarget | null | undefined): string | undefined => t?.payerId ?? undefined;

/**
 * A PO the Business Account paid — its cost from the company's account, its
 * commission flagged so or a Mercury/PayPal row standing as it — takes no
 * paid-out RMB entry: that money is Payments'. The form says so and will not
 * save. Money coming back (a refund, a clawback) is the book's, and an edit
 * that leaves the entry's record, direction and payer alone isn't judged
 * against the PO, so an entry restored there stays editable — the server's
 * rule (routes/accounting.ts payerAllowedTx).
 */
export function payerLock(
  f: Pick<EntryForm, 'target' | 'direction' | 'kind' | 'managerId'>, entry?: AcctEntry,
): boolean {
  if (!f.target?.payerBusiness || f.direction !== 'out') return false;
  return !entry || f.kind !== entry.kind || f.direction !== entry.direction
    || f.target.id !== entry.target?.id || f.managerId !== entry.manager.id;
}

export function initialForm(opts: { meId: string; today: IsoDate; preset?: EntryPreset; entry?: AcctEntry }): EntryForm {
  const { entry, preset } = opts;
  if (entry) {
    return {
      direction: entry.direction, directionTouched: true, kind: entry.kind,
      target: entry.target ? { id: entry.target.id } : null, targetLocked: false,
      amount: String(entry.amount), amountSource: 'manual', currency: entry.currency,
      fxRate: entry.fxRate === null ? '' : String(entry.fxRate),
      method: entry.method, occurredOn: entry.occurredOn, managerId: entry.manager.id, managerTouched: true,
      counterparty: entry.counterparty ?? '', counterpartyTouched: true, note: entry.note ?? '',
      feeType: entry.feeType ?? 'shipping', feeName: entry.feeName ?? '',
    };
  }
  const kind = preset?.kind ?? 'other';
  return {
    direction: preset?.direction ?? KIND_DEFAULT_DIRECTION[kind],
    directionTouched: preset?.direction !== undefined,
    kind,
    target: preset?.target ?? null,
    targetLocked: !!preset?.target,
    amount: (preset?.amount ?? preset?.target?.amount) ? Number(preset?.amount ?? preset?.target?.amount).toFixed(2) : '',
    amountSource: 'order',
    orderAmountOverride: preset?.amount,
    currency: (preset?.target?.amount != null ? preset.target.currency : null) ?? 'CNY',
    fxRate: '',
    method: 'bank',
    occurredOn: opts.today,
    // The record's own payer when it names one (a PO's cost or commission
    // payer), else the recorder. A pre-filled person the picker does not
    // list is swapped for the recorder by the hook.
    managerId: preset?.managerId ?? payerOf(preset?.target) ?? opts.meId,
    managerTouched: preset?.managerId !== undefined,
    counterparty: partyOf(kind, preset?.target),
    counterpartyTouched: false,
    note: '',
    feeType: 'shipping',
    feeName: '',
  };
}

// A kind change drops the record, even between purchase and commission: they
// name the same PO, but its payer, figure, party and Business Account lock
// are each kind's own (the cost's payer is not the commission's), and the
// facts in hand were read for the old one.
export function applyKind(f: EntryForm, kind: AccountingKind): EntryForm {
  if (f.targetLocked || kind === f.kind) return f;
  return {
    ...f,
    kind,
    direction: f.directionTouched ? f.direction : KIND_DEFAULT_DIRECTION[kind],
    target: null,
    orderAmountOverride: undefined,
    ...(f.amountSource === 'order' ? { amount: '' } : {}),
    counterparty: f.counterpartyTouched ? f.counterparty : '',
  };
}

export function pickTarget(f: EntryForm, t: FormTarget | null): EntryForm {
  return {
    ...f,
    target: t,
    orderAmountOverride: undefined,
    ...(f.amountSource === 'order' ? { amount: t?.amount ? t.amount.toFixed(2) : '', // A record with no figure says nothing about the currency paid in.
      currency: t?.amount != null ? t.currency ?? f.currency : f.currency } : {}),
    counterparty: f.counterpartyTouched ? f.counterparty : partyOf(f.kind, t),
    // The record's payer, unless one was picked by hand (or the entry is
    // being edited, which counts as picked).
    managerId: f.managerTouched ? f.managerId : payerOf(t) ?? f.managerId,
  };
}

export function convertAmount(amount: number, from: AccountingCurrency, to: AccountingCurrency, rate: number | null): number | null {
  if (from === to) return Math.round(amount * 100) / 100;
  if (!rate || !Number.isFinite(rate) || rate <= 0) return null;
  return Math.round((from === 'USD' ? amount * rate : amount / rate) * 100) / 100;
}

/** The linked record's own figure, converted only with a known rate. */
export function orderAmount(f: Pick<EntryForm, 'target' | 'currency' | 'fxRate' | 'orderAmountOverride'>, latestRate: number | null): number | null {
  const target = f.target;
  if (target?.amount == null || !target.currency) return null;
  const rate = f.fxRate ? Number(f.fxRate) : latestRate;
  return convertAmount(f.orderAmountOverride ?? target.amount, target.currency, f.currency, rate);
}

// The figure a dollar entry adds to the book, for the form's hint.
export function previewCny(f: EntryForm, latestRate: number | null): number | null {
  const amount = Number(f.amount);
  if (!f.amount || !Number.isFinite(amount) || amount <= 0) return null;
  if (f.currency === 'CNY') return amount;
  const rate = f.fxRate ? Number(f.fxRate) : latestRate;
  return rate && Number.isFinite(rate) && rate > 0 ? Math.round(amount * rate * 100) / 100 : null;
}

/** What a fee comes to on its sell order, which reads in dollars. */
export function previewFeeUsd(f: EntryForm, latestRate: number | null): number | null {
  const amount = Number(f.amount);
  if (f.kind !== 'fee' || f.currency !== 'CNY' || !f.amount || !(amount > 0)) return null;
  return convertAmount(amount, 'CNY', 'USD', latestRate);
}

// What the book would hold against the record once this entry is saved, and
// the book's 2% flag on it. The record's `recordedCny` already counts the
// entry being edited, so its old figure comes out first. Signed the way the
// record reads it: a sale is received, a PO and a case are paid.
const recordSign = (kind: AccountingKind, d: AccountingDirection) => (kind === 'sale') === (d === 'in') ? 1 : -1;

function priorCny(t: FormTarget, f: EntryForm, entry?: Pick<AcctEntry, 'kind' | 'direction' | 'amountCny' | 'target' | 'voided'>): number {
  const before = entry && !entry.voided && entry.kind === f.kind && entry.target?.id === t.id
    ? recordSign(entry.kind, entry.direction) * entry.amountCny : 0;
  return (t.recordedCny ?? 0) - before;
}

export function formMismatch(
  f: EntryForm, latestRate: number | null, entry?: Pick<AcctEntry, 'kind' | 'direction' | 'amountCny' | 'target' | 'voided'>,
): AccountingMismatch | null {
  const t = f.target;
  if (!t || t.amount == null || !t.currency || t.recordedCny == null) return null;
  const cny = previewCny(f, latestRate);
  if (cny === null) return null;
  const total = priorCny(t, f, entry) + recordSign(f.kind, f.direction) * cny;
  return recordMismatch({ amount: t.amount, currency: t.currency }, total, latestRate);
}

/** The same weighing in a dollar record's own terms: its figure as written and
 *  the book's total in dollars, this entry as typed and the rest at the latest
 *  rate. Null for a yuan record, which reads in the book's own currency. */
export function formMismatchInOrder(
  f: EntryForm, latestRate: number | null, entry?: Pick<AcctEntry, 'kind' | 'direction' | 'amountCny' | 'target' | 'voided'>,
): { currency: 'USD'; figure: number; recorded: number } | null {
  const t = f.target;
  if (!t || t.amount == null || t.currency !== 'USD' || !latestRate) return null;
  const amount = Number(f.amount);
  if (!f.amount || !Number.isFinite(amount) || amount <= 0) return null;
  const usd = f.currency === 'USD' ? amount : amount / latestRate;
  const recorded = priorCny(t, f, entry) / latestRate + recordSign(f.kind, f.direction) * usd;
  return { currency: 'USD', figure: t.amount, recorded: Math.round(recorded * 100) / 100 };
}

export type FormError =
  | 'acctErrAmount' | 'acctErrRate' | 'acctErrTarget' | 'acctErrDate' | 'acctErrManager' | 'acctErrFeeName' | 'acctPaidFromBusiness';

/** The request the form stands for, or the i18n key of what is missing. */
export function toRequestBody(
  f: EntryForm, opts: { orphan?: boolean; entry?: AcctEntry } = {},
): { body: AcctEntryBody } | { error: FormError } {
  if (payerLock(f, opts.entry)) return { error: 'acctPaidFromBusiness' };
  const amount = Number(f.amount);
  if (!f.amount.trim() || !Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000) {
    return { error: 'acctErrAmount' };
  }
  let fxRate: number | null = null;
  if (f.currency === 'USD' && f.fxRate.trim()) {
    fxRate = Number(f.fxRate);
    if (!Number.isFinite(fxRate) || fxRate <= 0 || fxRate > 100) return { error: 'acctErrRate' };
  }
  if (KIND_TARGET[f.kind] && !f.target && !opts.orphan) return { error: 'acctErrTarget' };
  if (f.kind === 'fee' && f.feeType === 'other' && !f.feeName.trim()) return { error: 'acctErrFeeName' };
  if (!isIsoDate(f.occurredOn)) return { error: 'acctErrDate' };
  if (!f.managerId) return { error: 'acctErrManager' };
  const text = (s: string) => s.trim() || null;
  return {
    body: {
      direction: f.direction, kind: f.kind, amount: Math.round(amount * 100) / 100, currency: f.currency,
      fxRate, method: f.method, occurredOn: f.occurredOn, managerId: f.managerId,
      targetId: KIND_TARGET[f.kind] ? f.target?.id ?? null : null,
      counterparty: text(f.counterparty), note: text(f.note),
      feeType: f.kind === 'fee' ? f.feeType : null,
      feeName: f.kind === 'fee' && f.feeType === 'other' ? text(f.feeName) : null,
    },
  };
}
