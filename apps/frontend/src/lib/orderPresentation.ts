// Presentation rules that more than one purchase-order surface has to agree
// on. The phone list and the desktop table render the same row, and the order
// timeline and the global register render the same event — when the rule lives
// inside one of them the other drifts and the same PO reads two ways.

import { fmtBytes, fmtUSD, fmtUSD0 } from './format';
import { STATUS_CHIP, fmtEta } from './shippingList';
import { LIFECYCLE_STATUS } from './status';
import type { OrderEventChange, OrderSummary, PackageTracking } from './types';

/** `t` from useT(), passed down so these stay pure functions. */
export type Translate = (key: string, vars?: Record<string, string | number>) => string;

/**
 * Tone for a figure that can land on either side of zero. An order's profit
 * counts priced lines only while its fees are subtracted whole, so a PO whose
 * lines nobody has priced yet is a genuine loss and must not read green.
 */
export const profitTone = (n: number): 'pos' | 'neg' => (n < 0 ? 'neg' : 'pos');

/**
 * What the In Transit chip appends after the stage: the carrier, linked to
 * its tracking page, or "Local" for a pickup. Null on every other stage and
 * on a PO that left Draft before the hand-off existed. Tracking wins over the
 * method — a box on file is the better answer whatever the dialog recorded.
 */
export function inTransitDetail(
  o: Pick<OrderSummary, 'lifecycle' | 'handoffMethod' | 'tracking'>, t: Translate,
): { text: string; href: string | null } | null {
  if (o.lifecycle !== 'in_transit') return null;
  if (o.tracking) return { text: o.tracking.carrier, href: o.tracking.trackingUrl };
  if (o.handoffMethod === 'pickup') return { text: t('inboundLocal'), href: null };
  return null;
}

/**
 * The line under the In Transit chip: where the box stands, in one phrase.
 * A package the carrier has delivered or failed says so — the PO itself stays
 * In Transit until a person receives it, so the chip alone would be stale —
 * otherwise the ETA, and nothing at all before the carrier's first scan.
 */
export function trackingNote(
  trk: Pick<PackageTracking, 'status' | 'trackingEta'>, t: Translate, locale: string,
): string | null {
  if (trk.status === 'delivered' || trk.status === 'exception') return t(STATUS_CHIP[trk.status].key);
  const eta = fmtEta(trk.trackingEta ?? null, locale);
  return eta ? t('shipEstDelivery', { eta }) : null;
}

/**
 * What a PO cost: the goods (the stored total, else the line sum) plus the
 * fees charged on top. Null on a PO with nothing on it yet, which has no cost
 * to state, rather than a $0 that reads like a free lot.
 */
export function orderCost(o: Pick<OrderSummary, 'goodsTotal' | 'totalCost' | 'otherFees' | 'lineCount'>): number | null {
  const goods = o.goodsTotal ?? o.totalCost ?? 0;
  if (o.lineCount === 0 && goods === 0 && !o.otherFees) return null;
  return goods + (o.otherFees || 0);
}

/**
 * The profit a list row can honestly state: none while no line is priced,
 * since every unpriced line counts $0 of revenue against its full cost.
 */
export function listedProfit(o: Pick<OrderSummary, 'profit' | 'lineCount' | 'unpricedLineCount'>): number | null {
  return o.lineCount === 0 || (o.unpricedLineCount ?? 0) >= o.lineCount ? null : o.profit;
}

/** Signed money, in the ±$x form the per-category subtotals already use. */
export const signedUSD0 = (n: number, locale = 'en-US'): string =>
  (n > 0 ? '+' : n < 0 ? '−' : '') + fmtUSD0(Math.abs(n), locale);

// "N product(s)", the count the PO timeline and the activity page show.
export const productsCount = (t: Translate, n: number): string =>
  t(n === 1 ? 'acNLine' : 'acNLines', { n });

/**
 * The `created` event's detail line.
 *
 * Every part of it is optional: a draft started on the phone names no category
 * and holds no lines, and printing those absences gave "null · 0 lines · 0
 * units". Whatever the event doesn't know is left out.
 */
export function createdEventParts(detail: Record<string, unknown>, t: Translate): string[] {
  const category = typeof detail.category === 'string' ? detail.category : null;
  // Rows synthesised by migration 0076 counted their lines at backfill time
  // rather than at creation, so those numbers contradict the line events
  // beneath them. Category alone.
  if (detail.backfilled) return category ? [category] : [];
  const lineCount = Number(detail.lineCount ?? 0);
  const qty = Number(detail.qty ?? 0);
  // Present only when a manager filed the PO for a purchaser — the actor line
  // above the row names the manager, so this names the owner.
  const behalf = typeof detail.onBehalfOfName === 'string' ? detail.onBehalfOfName : null;
  return [
    category,
    lineCount > 0 ? productsCount(t, lineCount) : null,
    qty > 0 ? t(qty === 1 ? 'acNUnit' : 'acNUnits', { n: qty }) : null,
    behalf ? t('acCreatedFor', { name: behalf }) : null,
  ].filter((p): p is string => !!p);
}

/**
 * The `owner_changed` event's one-line body: who held the PO, who holds it
 * now. Names are snapshotted into the event, so a renamed or deactivated
 * user still reads as they were at the time.
 */
export function ownerChangedLine(detail: Record<string, unknown>): string {
  const from = typeof detail.from === 'string' && detail.from ? detail.from : '—';
  const to = typeof detail.to === 'string' && detail.to ? detail.to : '—';
  return `${from} → ${to}`;
}

/**
 * The `manager_changed` event's one-line body. A null `from` is the order's
 * first manager, set by the move into review; otherwise one manager took it
 * over from another. Names are snapshotted, as for `owner_changed`.
 */
export function managerChangedLine(detail: Record<string, unknown>, t: Translate): string {
  const to = typeof detail.to === 'string' && detail.to ? detail.to : '—';
  const from = typeof detail.from === 'string' && detail.from ? detail.from : null;
  return from ? t('acManagerTook', { to, from }) : t('acManagerSet', { name: to });
}

export const LIFECYCLE_LABEL: Record<string, string> = LIFECYCLE_STATUS;

const PO_STAGE_KEY: Record<string, string> = {
  draft: 'poStageDraft',
  in_transit: 'poStageInTransit',
  reviewing: 'poStageReviewing',
  ready_to_pay: 'poStageReadyToPay',
  done: 'poStageDone',
};

/** A PO stage named inside a sentence, from the lifecycle slug — never from
 *  `order.status`, which reads "Mixed" while an open order's lines disagree. */
export function poStageName(lifecycle: string, t: Translate): string {
  const key = PO_STAGE_KEY[lifecycle];
  return key ? t(key) : lifecycle;
}

const PO_STATUS_KEY: Record<string, string> = {
  'Draft': 'poStageDraft',
  'In Transit': 'poStageInTransit',
  'Reviewing': 'poStageReviewing',
  'Ready to Pay': 'poStageReadyToPay',
  'Done': 'poStageDone',
  'Mixed': 'poStatusMixed',
  'Sold': 'soldBadge',
  'Archived': 'poStatusArchived',
};

/** A PO or line status chip's words, from the English label the API and
 *  lib/status.ts carry (tone still keys on that label). */
export function poStatusLabel(status: string, t: Translate): string {
  const key = PO_STATUS_KEY[status];
  return key ? t(key) : status;
}

const SELL_STATUS_KEY: Record<string, string> = {
  'Draft': 'lifecycleDraft',
  'Packing': 'lifecyclePacking',
  'Shipped': 'lifecycleShipped',
  'Awaiting payment': 'lifecycleAwaiting',
  'Done': 'lifecycleDone',
  'Closed': 'lifecycleClosed',
};

/** A sell order's status in the viewer's language. `short` is the chip form
 *  ("Awaiting pay"); a status this build doesn't know shows as stored. */
export function sellStatusLabel(status: string, t: Translate, short = false): string {
  if (short && status === 'Awaiting payment') return t('lifecycleAwaitingShort');
  const key = SELL_STATUS_KEY[status];
  return key ? t(key) : status;
}

/** A category's name: the hardware ids read the same in every language, and
 *  the catch-all doesn't. */
export function categoryName(category: string, t: Translate): string {
  return category === 'Other' ? t('catOther') : category;
}

// Friendly labels for the fields we surface on line_edited / meta_changed
// events — purchase and sell orders alike — in the revert-review dialog and
// on the Activity page. Anything not listed falls back to the raw db column
// name. With a `t` the label is read from the dictionary (`fld_<field>`), so
// Chinese sees Chinese; the English below is the dictionary's English too.
const FIELD_LABEL: Record<string, string> = {
  sell_price:      'Sell price',
  qty:             'Qty',
  unit_cost:       'Unit cost',
  unit_price:      'Unit price',
  brand:           'Brand',
  capacity:        'Capacity',
  type:            'Type',
  generation:      'Generation',
  classification:  'Classification',
  rank:            'Rank',
  speed:           'Speed',
  interface:       'Interface',
  form_factor:     'Form factor',
  description:     'Description',
  part_number:     'Part number',
  serial_number:   'Serial number',
  chip_number:     'Chip number',
  condition:       'Condition',
  health:          'Health',
  rpm:             'RPM',
  notes:           'Notes',
  warehouse_id:    'Warehouse',
  payment:         'Payment',
  total_cost:      'Goods total',
  commission_rate: 'Commission rate',
  other_fees:      'Other fees',
  other_fees_note: 'Other fees note',
  paypal_txn_id:   'PayPal transaction ID',
  paid_by:         'Paid by',
  commission_paid_by: 'Commission paid by',
  source:          'Source',
  handoff_method:  'Delivery',
  handoff_by:      'Picked up by',
  tracking_number: 'Tracking number',
  carrier:         'Carrier',
  payment_method:  'Payment method',
  customer_id:     'Customer',
  currency_code:   'Currency',
  payment_received_by: 'Payment received by',
  label:           'Label',
  sub_label:       'Sub-label',
  inventory_id:    'Inventory lot',
  status:          'Status',
  price:           'Price',
};

export const fieldLabel = (field: string, t?: Translate): string =>
  FIELD_LABEL[field] ? (t ? t('fld_' + field) : FIELD_LABEL[field]) : field;

const MONEY_FIELDS = new Set(['sell_price', 'unit_cost', 'unit_price', 'total_cost', 'price', 'other_fees']);

// The hand-off writes lower-case ids; the timeline reads them as words.
const ENUM_VALUE_LABEL: Record<string, Record<string, string>> = {
  source:         { facebook: 'Facebook', local: 'Local', reddit: 'Reddit', other: 'Other' },
  handoff_method: { pickup: 'Local pickup', label: 'Shipping label' },
  payment_method: { paypal: 'PayPal', cash: 'Cash' },
  payment:        { company: 'Business Account', self: 'Self-paid' },
};

/**
 * Who paid the supplier, as the list cell, the tab summary and the hand-off
 * dialog read it: the Business Account, or the person. A self-paid PO from a
 * backend that predates the payer falls back to the old Self-paid label.
 */
export function costPayerLabel(
  o: { payment: 'company' | 'self'; paidBy?: { id: string; name: string } | null },
  t: Translate, compact = false,
): string {
  if (o.payment === 'company') return t(compact ? 'payBusinessShort' : 'payBusiness');
  return o.paidBy?.name ?? t(compact ? 'paySelfShort' : 'paySelf');
}

/**
 * Whether a payment names a manager but nothing backs it: no RMB Flow entry and
 * no bank row linked. Only a manager's list carries the figures, so a reader
 * without them (undefined) is never told.
 */
export function payerUnbacked(
  o: {
    userId: string; payment: 'company' | 'self'; paidBy?: { id: string } | null; linkedPaid?: number | null;
    acctPaidCost?: number | null; acctPaidCommission?: number | null;
    commissionPaidBy?: { kind: 'manager' | 'company' } | null;
  },
  kind: 'purchase' | 'commission',
): boolean {
  if (kind === 'purchase') {
    if (o.acctPaidCost === undefined) return false;
    // A cost's payer is a manager or the PO's own purchaser; only a manager's
    // money passes through the RMB Flow.
    return o.payment === 'self' && !!o.paidBy && o.paidBy.id !== o.userId
      && o.linkedPaid == null && !o.acctPaidCost;
  }
  if (o.acctPaidCommission === undefined) return false;
  return o.commissionPaidBy?.kind === 'manager' && !o.acctPaidCommission;
}

/**
 * Whether the purchaser's earnings carry the cost back: they paid it out of
 * pocket. Another manager who paid is reimbursed apart, and a PO with no
 * payer on file predates the field, when Self meant the purchaser.
 */
export function costReimbursedToOwner(
  payment: 'company' | 'self', paidById: string | null | undefined, ownerId: string,
): boolean {
  return payment === 'self' && (paidById == null || paidById === ownerId);
}

/** One side of a field change, in the units that field is read in. */
export function renderValue(field: string, v: unknown, locale: string, t?: Translate): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'string' && ENUM_VALUE_LABEL[field]?.[v]) {
    return t ? t(`fldv_${field}_${v}`) : ENUM_VALUE_LABEL[field][v];
  }
  if (field === 'commission_rate' && typeof v === 'number') return (v * 100).toFixed(2) + '%';
  if (MONEY_FIELDS.has(field) && typeof v === 'number') return fmtUSD(v, locale);
  return String(v);
}

/** `Qty: 4 → 8`, the one form a field change takes wherever it is shown. */
export function changeLine(c: OrderEventChange, locale: string, t?: Translate): string {
  const label = fieldLabel(c.field, t);
  return `${label}: ${renderValue(c.field, c.from, locale, t)} → ${renderValue(c.field, c.to, locale, t)}`;
}

/**
 * The detail line behind a line-photo event: what was attached, how big, and
 * of what type. A removal records only the filename.
 */
export function linePhotoEventDetail(detail: Record<string, unknown>): string {
  const filename = typeof detail.filename === 'string' ? detail.filename : null;
  const size = typeof detail.size === 'number' ? fmtBytes(detail.size) : null;
  const mime = typeof detail.mime === 'string' ? detail.mime : null;
  return [filename, size, mime].filter((p): p is string => !!p).join(' · ');
}
