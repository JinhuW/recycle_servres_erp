import { useEffect, useState } from 'react';
import { Icon, type IconName } from './Icon';
import { api } from '../lib/api';
import { handleFetchError } from '../lib/errorToast';
import { fmtDate, relTime, fmtUSD, fmtMoney } from '../lib/format';
import { useT } from '../lib/i18n';
import { formatPaymentNo } from '@recycle-erp/shared';
import { feeLabel } from '../lib/sellOrderFees';
import { linkedSentence } from './RecordLink';
import type { SellOrderEvent } from '../lib/types';

type Props = {
  sellOrderId: string;
  // Bump this to force a refresh after a save commits new events.
  refreshKey?: number;
};

const KIND_ICON: Record<SellOrderEvent['kind'], IconName> = {
  created:             'plus',
  status_changed:      'flag',
  line_added:          'plus',
  line_removed:        'trash',
  line_edited:         'edit',
  meta_changed:        'settings',
  price_adjusted:      'dollar',
  amended:             'edit',
  status_meta_changed: 'paperclip',
  attachment_added:    'paperclip',
  attachment_removed:  'paperclip',
  archived:            'box',
  unarchived:          'rotate',
  closed:              'x',
  reopened:            'rotate',
  signed_off:          'check',
  signoff_withdrawn:   'rotate',
  stock_found:         'plus',
  lines_moved:         'arrow',
  fee_linked:          'dollar',
  fee_edited:          'edit',
  fee_unlinked:        'x',
};

type Tone = 'pos' | 'info' | 'warn' | 'muted';
const KIND_TONE: Record<SellOrderEvent['kind'], Tone> = {
  created:             'pos',
  status_changed:      'info',
  line_added:          'pos',
  line_removed:        'warn',
  line_edited:         'info',
  meta_changed:        'muted',
  price_adjusted:      'warn',
  amended:             'warn',
  status_meta_changed: 'muted',
  attachment_added:    'muted',
  attachment_removed:  'muted',
  archived:            'muted',
  unarchived:          'info',
  closed:              'warn',
  reopened:            'info',
  signed_off:          'pos',
  signoff_withdrawn:   'warn',
  stock_found:         'warn',
  lines_moved:         'info',
  fee_linked:          'info',
  fee_edited:          'info',
  fee_unlinked:        'warn',
};

// Tone palette mirrors the .chip rules in tokens.css so the bubbles read as
// part of the existing visual language. Background is the "soft" wash, the
// icon takes the "strong" hue for contrast.
const TONE_BG: Record<Tone, string> = {
  pos:   'var(--pos-soft)',
  info:  'var(--info-soft)',
  warn:  'var(--warn-soft)',
  muted: 'var(--bg-soft)',
};
const TONE_FG: Record<Tone, string> = {
  pos:   'var(--accent-strong)',
  info:  'oklch(0.45 0.13 250)',
  warn:  'oklch(0.45 0.13 75)',
  muted: 'var(--fg-subtle)',
};

type TFn = (key: string, vars?: Record<string, string | number>) => string;

// Translate backend lifecycle enum values to user-facing labels. Unknown
// values fall through to the raw string so a new backend state still renders.
const LIFECYCLE_KEY: Record<string, string> = {
  Draft:              'lifecycleDraft',
  Packing:            'lifecyclePacking',
  Shipped:            'lifecycleShipped',
  'Awaiting payment': 'lifecycleAwaiting',
  Done:               'lifecycleDone',
  Closed:             'lifecycleClosed',
};
function lifecycleLabel(t: TFn, raw: string): string {
  const k = LIFECYCLE_KEY[raw];
  return k ? t(k) : raw;
}

const FIELD_KEY: Record<string, string> = {
  notes:              'fieldNotes',
  customer_id:        'fieldCustomer',
  payment_received_by: 'fieldPaymentReceiver',
  qty:                'fieldQty',
  unit_price:         'fieldUnitPrice',
  condition:          'fieldCondition',
  category:           'fieldCategory',
  label:              'fieldLabel',
  sub_label:          'fieldSubLabel',
  part_number:        'fieldPartNumber',
  warehouse_id:       'fieldWarehouse',
  inventory_id:       'fieldInventoryLine',
  note:               'fieldStatusNote',
  invoiceAmount:      'fieldInvoiceAmount',
  dueDate:            'fieldDueDate',
  attachment_added:   'fieldAttachmentAdded',
  attachment_removed: 'fieldAttachmentRemoved',
};
function fieldLabel(t: TFn, raw: string): string {
  const k = FIELD_KEY[raw];
  return k ? t(k) : raw;
}

const MONEY_FIELDS = new Set(['unit_price']);

// The products an order was created with, by #. Events from before v1.235.0
// carry only the line count.
const productsOf = (d: Record<string, unknown>): number =>
  Number(d.productCount ?? d.lineCount);

function renderValue(field: string, v: unknown, locale: string): string {
  if (v == null || v === '') return '—';
  if (MONEY_FIELDS.has(field) && typeof v === 'number') return fmtUSD(v, locale);
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

// The market prices withdrawn with a reopened sale or a closed order's bids;
// their events are gone, so this is where they are still listed.
function withdrawnPrices(d: Record<string, unknown>, t: TFn, locale: string): React.ReactNode {
  const prices = Array.isArray(d.withdrawnPrices)
    ? d.withdrawnPrices as { partNumber: string; price: number }[]
    : [];
  if (prices.length === 0) return null;
  return <> · <span title={prices.map(p => `${p.partNumber} ${fmtUSD(p.price, locale)}`).join('\n')}>
    {t(prices.length === 1 ? 'historyWithdrewPricesOne' : 'historyWithdrewPricesMany', { n: prices.length })}
  </span></>;
}

type MovedLine = {
  label?: string; unitPrice?: number; newUnitPrice?: number; currency?: string; newCurrency?: string;
};

function summarize(event: SellOrderEvent, locale: string, t: TFn): React.ReactNode {
  const d = event.detail as Record<string, unknown>;
  switch (event.kind) {
    case 'created':
      return (
        <>
          {t('historyCreatedPrefix')} (
          {t('historyByActor', { name: event.actor?.name ?? t('historyDefaultManager') })}
          ){typeof (d.productCount ?? d.lineCount) === 'number'
              ? <> · {productsOf(d) === 1
                  ? t('historyLineCountOne', { n: 1 })
                  : t('historyLineCountMany', { n: productsOf(d) })}</>
              : null}
        </>
      );
    case 'status_changed': {
      const from = lifecycleLabel(t, String(d.from));
      const to   = lifecycleLabel(t, String(d.to));
      return <>{t('historyStatusLabel')}: <b>{from}</b> → <b>{to}</b></>;
    }
    case 'meta_changed': {
      const changes = (d.changes as Array<{ field: string; from: unknown; to: unknown }>) ?? [];
      return (
        <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
          {changes.map((c, i) => (
            <li key={i}>
              <b>{fieldLabel(t, c.field)}</b>: {renderValue(c.field, c.from, locale)} → {renderValue(c.field, c.to, locale)}
            </li>
          ))}
        </ul>
      );
    }
    case 'line_added':
    case 'line_removed': {
      const snap = (d.snapshot as Record<string, unknown>) ?? {};
      const verb = event.kind === 'line_added' ? t('historyAddedLine') : t('historyRemovedLine');
      return (
        <>
          {verb}: <b>{String(snap.label ?? '—')}</b>
          {snap.qty != null ? <> · {t('qtyShort', { n: String(snap.qty) })}</> : null}
          {snap.unit_price != null && typeof snap.unit_price === 'number'
            ? <> · {fmtUSD(snap.unit_price, locale)}</>
            : null}
          {d.reason === 'po_archived'
            ? <> · {linkedSentence(t('historyRemovedLinePoArchived'), String(d.orderId ?? ''), '/purchase-orders/' + String(d.orderId ?? ''))}</>
            : null}
        </>
      );
    }
    case 'line_edited': {
      const changes = (d.changes as Array<{ field: string; from: unknown; to: unknown }>) ?? [];
      const invId = String(d.inventoryId ?? '');
      // A typed line has no lot to name; its part # (or label) says which.
      const snap = (d.snapshot ?? {}) as { part_number?: string | null; label?: string };
      const typed = invId ? '' : snap.part_number || snap.label || '';
      return (
        <>
          <div>{t('historyEditedLine')} {invId ? <code>{invId}</code> : typed ? <code>{typed}</code> : null}</div>
          <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
            {changes.map((c, i) => (
              <li key={i}>
                <b>{fieldLabel(t, c.field)}</b>: {renderValue(c.field, c.from, locale)} → {renderValue(c.field, c.to, locale)}
              </li>
            ))}
          </ul>
        </>
      );
    }
    case 'price_adjusted': {
      const currency = typeof d.currency === 'string' ? d.currency : 'USD';
      const from = typeof d.fromTotal === 'number' ? fmtMoney(d.fromTotal, currency, locale) : '—';
      const to   = typeof d.toTotal === 'number' ? fmtMoney(d.toTotal, currency, locale) : '—';
      const pct  = typeof d.pct === 'number'
        ? ` (${d.pct > 0 ? '+' : ''}${d.pct}%)`
        : '';
      return <>{t('historyPriceAdjusted')}: <b>{from}</b> → <b>{to}</b>{pct}</>;
    }
    case 'amended':
      return <>{t('historyAmended')}: "{String(d.reason ?? '')}"</>;
    case 'status_meta_changed': {
      const status = lifecycleLabel(t, String(d.status));
      const field  = String(d.field);
      const label  = fieldLabel(t, field);
      if (field === 'note' || field === 'invoiceAmount' || field === 'dueDate') {
        return <>{label} {t('historyStatusMetaOn')} <b>{status}</b>: {renderValue(field, d.to, locale)}</>;
      }
      return <>{label} {t('historyStatusMetaOn')} <b>{status}</b>: {String(d.filename ?? '')}</>;
    }
    case 'attachment_added':   return <>{t('fieldAttachmentAdded')}: {String(d.filename ?? '')}</>;
    case 'attachment_removed': return <>{t('fieldAttachmentRemoved')}: {String(d.filename ?? '')}</>;
    case 'archived':   return <>{t('historyArchived')}</>;
    case 'unarchived': return <>{t('historyUnarchived')}</>;
    case 'closed': {
      const note = d.note ? <> · "{String(d.note)}"</> : null;
      return <>{t('historyClosedReason', { id: String(d.reasonId ?? '') })}{note}{withdrawnPrices(d, t, locale)}</>;
    }
    case 'reopened': {
      const note = d.note ? <> · "{String(d.note)}"</> : null;
      // A reopened sale lands in Awaiting payment, not Draft, so it names the move.
      const move = d.fromStatus === 'Done'
        ? <>: <b>{lifecycleLabel(t, 'Done')}</b> → <b>{lifecycleLabel(t, 'Awaiting payment')}</b></>
        : null;
      return <>{t('historyReopened')}{move}{note}{withdrawnPrices(d, t, locale)}</>;
    }
    case 'signed_off':        return <>{t('historySignedOff')}</>;
    case 'signoff_withdrawn': return <>{t('historySignoffWithdrawn')}</>;
    case 'lines_moved': {
      const other = String(d.otherOrderId ?? '');
      const moved = (d.lines as MovedLine[] | undefined) ?? [];
      const labels = [...new Set(moved.map(l => l.label).filter(Boolean))].join(', ');
      // Events from before prices were recorded have none.
      const repriced = [...new Set(moved.flatMap(l => (l.unitPrice !== undefined && l.newUnitPrice !== undefined
        && (l.unitPrice !== l.newUnitPrice || l.currency !== l.newCurrency)
        ? [`${fmtMoney(l.unitPrice, l.currency ?? 'USD', locale)} → ${fmtMoney(l.newUnitPrice, l.newCurrency ?? 'USD', locale)}`] : [])))];
      return (
        <>
          {linkedSentence(t(d.direction === 'in' ? 'historyMovedIn' : 'historyMovedOut', { n: String(d.units ?? '') }), other, '/sell-orders/' + other)}
          {labels && <> · <b>{labels}</b></>}
          {repriced.length > 0 && <> · {t('fieldUnitPrice')}: {repriced.join(', ')}</>}
        </>
      );
    }
    case 'fee_linked':
    case 'fee_edited':
    case 'fee_unlinked': {
      const was = d.was as { amountUsd?: number; type?: string; name?: string | null } | undefined;
      const say = (f: { type?: unknown; name?: unknown; amountUsd?: unknown }) =>
        `${feeLabel(String(f.type), f.name as string | null, t)} ${fmtUSD(Number(f.amountUsd), locale)}`;
      return (
        <>
          {t(event.kind === 'fee_linked' ? 'historyFeeLinked' : event.kind === 'fee_edited' ? 'historyFeeEdited' : 'historyFeeUnlinked')}:{' '}
          {was && say(was) !== say(d) ? <>{say(was)} → </> : null}<b>{say(d)}</b>
          {typeof d.paymentNo === 'number' && <> · {formatPaymentNo(d.paymentNo)}</>}
        </>
      );
    }
    case 'stock_found':
      return <>{t('historyStockFound', { n: String(d.qty ?? ''), lot: String(d.lot ?? '') })}{d.note ? <> · "{String(d.note)}"</> : null}</>;
  }
}

export function SellOrderHistory({ sellOrderId, refreshKey }: Props) {
  const { t, locale } = useT();
  const [events, setEvents] = useState<SellOrderEvent[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.get<{ events: SellOrderEvent[] }>(`/api/sell-orders/${sellOrderId}/events`)
      .then(r => { if (!cancelled) setEvents(r.events); })
      .catch(e => handleFetchError(e));
    return () => { cancelled = true; };
  }, [sellOrderId, refreshKey]);

  if (events === null) return <div style={{ color: 'var(--fg-subtle)' }}>{t('historyLoading')}</div>;
  if (events.length === 0) return <div style={{ color: 'var(--fg-subtle)' }}>{t('historyEmpty')}</div>;

  // The API returns events oldest-first (chronological); show the timeline
  // newest-first so the latest activity for the order sits at the top.
  const ordered = [...events].reverse();

  return (
    <ol style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 12 }}>
      {ordered.map(e => {
        const tone = KIND_TONE[e.kind];
        return (
          <li key={e.id} style={{ display: 'grid', gridTemplateColumns: '32px 1fr auto', gap: 12, alignItems: 'start' }}>
            <span style={{
              width: 32, height: 32, borderRadius: '50%',
              background: TONE_BG[tone], color: TONE_FG[tone],
              display: 'grid', placeItems: 'center',
            }}>
              <Icon name={KIND_ICON[e.kind]} />
            </span>
            <div style={{ minWidth: 0 }}>
              <div>{summarize(e, locale, t)}</div>
              {e.actor ? (
                <div style={{ fontSize: 12, color: 'var(--fg-subtle)' }}>
                  {t('historyByActorLine', { name: e.actor.name })}
                </div>
              ) : null}
            </div>
            <time title={fmtDate(e.createdAt, locale)} style={{ fontSize: 12, color: 'var(--fg-subtle)' }}>
              {relTime(e.createdAt, locale)}
            </time>
          </li>
        );
      })}
    </ol>
  );
}
