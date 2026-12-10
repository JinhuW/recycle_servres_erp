import { useMemo, useState } from 'react';
import { Icon, type IconName } from './Icon';
import { fmtDate, relTime, fmtUSD } from '../lib/format';
import { useT } from '../lib/i18n';
import {
  createdEventParts, linePhotoEventDetail, managerChangedLine, ownerChangedLine, changeLine, renderValue,
  LIFECYCLE_LABEL, productsCount, type Translate,
} from '../lib/orderPresentation';
import type { OrderEvent, OrderEventChange } from '../lib/types';
import type { OrderEvents } from '../lib/useOrderEvents';
import { boxCheckEventLines } from '../lib/boxCheck';
import { aiReviewEventText } from '../lib/aiReview';

type Props = {
  // Lets a host lay the card out by class rather than by position. The desktop
  // order-edit side column needs that: this component renders nothing until the
  // log loads, and it has a conditional sibling above it, so no positional
  // selector can name it reliably.
  className?: string;
  // The timeline alone, no card and no header: the phone puts it inside a
  // fold that already has both.
  bare?: boolean;
  // The host's copy of the log (the desktop page shares a single fetch between
  // this tab and the status look-back).
  events: OrderEvents;
};

const KIND_ICON: Record<OrderEvent['kind'], IconName> = {
  created:      'file',
  submitted:    'inventory',
  advanced:     'flag',
  reverted:     'rotate',
  revert_ack:   'check',
  line_added:   'plus',
  line_removed: 'trash',
  line_edited:  'edit',
  meta_changed: 'settings',
  handoff:      'truck',
  owner_changed: 'user',
  manager_changed: 'user',
  status_meta_changed: 'paperclip',
  line_photo_added:   'image',
  line_photo_removed: 'image',
  archived:     'box',
  unarchived:   'rotate',
  box_check_flagged: 'flag',
  ai_review_done: 'sparkles',
  line_found:   'plus',
};

type Tone = 'pos' | 'info' | 'warn' | 'muted';
const KIND_TONE: Record<OrderEvent['kind'], Tone> = {
  created:      'muted',
  submitted:    'pos',
  advanced:     'info',
  // A submitted order moved backwards under whoever was reviewing it.
  reverted:     'warn',
  revert_ack:   'muted',
  line_added:   'pos',
  line_removed: 'warn',
  line_edited:  'info',
  meta_changed: 'muted',
  // The goods started moving — the same weight as the submit it rides with.
  handoff:      'pos',
  owner_changed: 'info',
  manager_changed: 'info',
  status_meta_changed: 'muted',
  // A photo is evidence hung off a line, so it tones like the attachment
  // events rather than like the line itself; losing one still warns.
  line_photo_added:   'muted',
  line_photo_removed: 'warn',
  archived:     'muted',
  unarchived:   'info',
  box_check_flagged: 'warn',
  ai_review_done: 'muted',
  line_found:   'warn',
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

// A product event names the product by its # (events since v1.234.0 carry
// it) and its part number.
const productRef = (d: Record<string, unknown>, t: Translate): string =>
  [typeof d.no === 'number' ? `#${d.no}` : null, (d.partNumber as string) ?? t('acNoPartNumber')]
    .filter(Boolean).join(' ');

function summary(ev: OrderEvent, locale: string, t: Translate): { title: string; lines: string[] } {
  const d = ev.detail as Record<string, unknown>;
  switch (ev.kind) {
    case 'created': {
      // Shared with DesktopActivity so the same event doesn't read two ways.
      const parts = createdEventParts(d, t);
      return { title: t('acCreatedTitle'), lines: parts.length ? [parts.join(' · ')] : [] };
    }
    case 'submitted': {
      const lineCount = (d.lineCount as number) ?? 0;
      const qty = (d.qty as number) ?? 0;
      const total = (d.totalCost as number) ?? 0;
      return {
        title: t('acSubmittedTitle'),
        lines: [`${productsCount(t, lineCount)} · ${t('acUnitsCount', { n: qty })} · ${fmtUSD(total, locale)}`],
      };
    }
    case 'advanced': {
      const from = LIFECYCLE_LABEL[(d.from as string) ?? ''] ?? (d.from as string);
      const to = LIFECYCLE_LABEL[(d.to as string) ?? ''] ?? (d.to as string);
      return { title: t('acAdvancedTitle', { from, to }), lines: [] };
    }
    case 'reverted': {
      // The change set itself is written out by the sibling meta/line events
      // sitting right beside this one — here it only needs to say what moved.
      const from = LIFECYCLE_LABEL[(d.from as string) ?? ''] ?? (d.from as string);
      return { title: t('acReverted'), lines: from ? [t('acRevertFrom', { stage: from })] : [] };
    }
    case 'revert_ack': {
      return { title: t('acRevertAck'), lines: [] };
    }
    case 'line_added': {
      const qty = (d.qty as number) ?? 0;
      const unitCost = (d.unitCost as number) ?? 0;
      return { title: `${t('historyAddedLine')} ${productRef(d, t)}`, lines: [t('acQtyAt', { qty, cost: fmtUSD(unitCost, locale) })] };
    }
    case 'line_removed': {
      const qty = (d.qty as number) ?? 0;
      const unitCost = (d.unitCost as number) ?? 0;
      return { title: `${t('historyRemovedLine')} ${productRef(d, t)}`, lines: [t('acWasQtyAt', { qty, cost: fmtUSD(unitCost, locale) })] };
    }
    case 'line_edited': {
      const changes = (d.changes as OrderEventChange[]) ?? [];
      return { title: `${t('historyEditedLine')} ${productRef(d, t)}`, lines: changes.map(c => changeLine(c, locale)) };
    }
    case 'meta_changed': {
      const changes = (d.changes as OrderEventChange[]) ?? [];
      return { title: t('acMetaChangedTitle'), lines: changes.map(c => changeLine(c, locale)) };
    }
    case 'handoff': {
      // The details are what the hand-off recorded: who collected it, or the
      // package a pasted tracking number became.
      if (d.method === 'pickup') {
        return { title: t('acHandoffPickup'), lines: [String(d.byName ?? '')].filter(Boolean) };
      }
      return {
        title: t('acHandoffLabel'),
        lines: [[d.carrier, d.trackingNumber].filter(Boolean).join(' ')].filter(Boolean),
      };
    }
    case 'owner_changed': {
      return { title: t('acOwnerChanged'), lines: [ownerChangedLine(d)] };
    }
    case 'manager_changed': {
      return { title: t('acManagerChanged'), lines: [managerChangedLine(d, t)] };
    }
    case 'status_meta_changed': {
      // The Payment and Commission buckets are not stages the way Submission
      // and Done are.
      const status = d.status === 'Payment' ? t('acPaymentProof')
        : d.status === 'Commission' ? t('acCommissionProof')
        : String(d.status ?? '');
      const field = String(d.field);
      if (field === 'note') {
        return { title: t('acNoteOnTitle', { status }), lines: [renderValue('note', d.to, locale)] };
      }
      const removed = field === 'attachment_removed';
      return {
        title: t(removed ? 'acAttachmentRemovedTitle' : 'acAttachmentAddedTitle', { status }),
        lines: [String(d.filename ?? '')],
      };
    }
    case 'line_photo_added':
    case 'line_photo_removed': {
      const detail = linePhotoEventDetail(d);
      return {
        title: t(ev.kind === 'line_photo_added' ? 'acPhotoAdded' : 'acPhotoRemoved'),
        lines: detail ? [detail] : [],
      };
    }
    case 'archived': {
      // Events from before archive touched stock carry no counts.
      if (typeof d.lines !== 'number') return { title: t('historyArchived'), lines: [t('acArchivedLegacy')] };
      const lines = [t('acArchivedLines', { n: String(d.lines) })];
      if (typeof d.removedSellOrderLines === 'number' && d.removedSellOrderLines > 0) {
        lines.push(t('acArchivedRemovedFromSo', { n: String(d.removedSellOrderLines) }));
      }
      return { title: t('historyArchived'), lines };
    }
    case 'unarchived': {
      if (typeof d.lines !== 'number') return { title: t('historyUnarchived'), lines: [t('acUnarchivedLegacy')] };
      return { title: t('historyUnarchived'), lines: [t('acUnarchivedLines', { n: String(d.lines) })] };
    }
    case 'box_check_flagged': {
      const { count, lines } = boxCheckEventLines(d, t);
      return { title: t('acBoxCheckFlagged', { n: String(count) }), lines };
    }
    case 'ai_review_done':
      return { title: aiReviewEventText(d, t), lines: [] };
    case 'line_found':
      return {
        title: t('acLineFound', { n: String(d.qty ?? ''), no: String(d.no ?? '') }),
        lines: [d.note ? `"${String(d.note)}"` : '', d.sellOrder ? String(d.sellOrder) : ''].filter(Boolean),
      };
    // The backend and this bundle deploy independently, so a browser holding
    // an older build can be handed a kind it has never heard of. Returning
    // undefined here would throw on `s.title` and unmount the whole app —
    // there is no ErrorBoundary above us. Degrade to the raw kind instead.
    default:
      return { title: ev.kind, lines: [] };
  }
}

export function OrderActivityLog({ className, bare = false, events: { events, loaded } }: Props) {
  const { t, locale } = useT();
  const [open, setOpen] = useState(true);

  // Newest first feels right for a long-lived order; show in reverse-chrono
  // without mutating the server's natural ASC order.
  const ordered = useMemo(() => [...events].reverse(), [events]);

  // Hide the section entirely until we've heard back. After that, render even
  // when empty so the user knows the panel exists (drafts will show empty).
  if (!loaded) return null;

  const timeline = (
    <div style={{ position: 'relative', padding: '6px 0' }}>
      {/* Timeline rail — a hairline running through the column of bubbles.
          Bubbles render with a 2px solid card-bg border so they "punch
          through" the rail and read as discrete waypoints. */}
      {ordered.length > 1 && (
        <div aria-hidden style={{
          position: 'absolute',
          left: 28, // 16 (row pad) + 12 (half of 24 bubble) = 28
          top: 28, bottom: 28,
          width: 1, background: 'var(--border)',
          pointerEvents: 'none',
        }} />
      )}

      {ordered.length === 0 && (
        <div style={{ padding: '16px', fontSize: 12.5, color: 'var(--fg-subtle)' }}>
          {t('activityEmpty')}
        </div>
      )}

      {ordered.map(ev => {
        const s = summary(ev, locale, t);
        // Same reason `summary` has a default branch: a kind this build
        // has never heard of otherwise lands in an untinted, empty bubble.
        const tone = KIND_TONE[ev.kind] ?? 'muted';
        return (
          <div key={ev.id} style={{
            display: 'grid', gridTemplateColumns: '24px 1fr auto',
            gap: 14, padding: '10px 16px',
            alignItems: 'flex-start',
            position: 'relative',
          }}>
            <span
              title={ev.kind}
              style={{
                width: 24, height: 24, borderRadius: '50%',
                background: TONE_BG[tone],
                border: '2px solid var(--bg-elev)',
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                flexShrink: 0,
                color: TONE_FG[tone],
              }}
            >
              <Icon name={KIND_ICON[ev.kind] ?? 'file'} size={11} />
            </span>
            <div style={{ minWidth: 0, paddingTop: 1 }}>
              <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fg)', lineHeight: 1.35 }}>
                {s.title}
              </div>
              {s.lines.length > 0 && (
                <ul style={{ margin: '4px 0 0', padding: 0, listStyle: 'none' }}>
                  {s.lines.map((ln, i) => (
                    <li key={i} className="mono" style={{
                      fontSize: 11.5, color: 'var(--fg-subtle)', lineHeight: 1.5,
                    }}>{ln}</li>
                  ))}
                </ul>
              )}
              {ev.actor && (
                <div style={{ fontSize: 11, color: 'var(--fg-subtle)', marginTop: 4 }}>
                  {ev.actor.name}
                </div>
              )}
            </div>
            <div title={fmtDate(ev.createdAt, locale)} style={{
              fontSize: 11, color: 'var(--fg-subtle)', whiteSpace: 'nowrap',
              paddingTop: 4,
            }}>
              {relTime(ev.createdAt, locale)}
            </div>
          </div>
        );
      })}
    </div>
  );
  if (bare) return timeline;

  return (
    <div className={'card' + (className ? ' ' + className : '')} style={{ padding: 0 }}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        style={{
          display: 'flex', alignItems: 'center', gap: 8, width: '100%',
          padding: '14px 16px', background: 'none', border: 'none',
          fontFamily: 'inherit', cursor: 'pointer', textAlign: 'left',
          borderBottom: open ? '1px solid var(--border)' : 'none',
        }}
      >
        <Icon name="clock" size={13} style={{ color: 'var(--fg-subtle)' }} />
        <span style={{ fontSize: 13, fontWeight: 600 }}>{t('activity')}</span>
        <span className="mono" style={{
          fontSize: 10.5, fontWeight: 600, padding: '1px 6px', borderRadius: 999,
          background: 'var(--bg-soft)', color: 'var(--fg-subtle)',
          border: '1px solid var(--border)',
        }}>{events.length}</span>
        <span style={{ marginLeft: 'auto', color: 'var(--fg-subtle)' }}>
          <Icon name={open ? 'chevronUp' : 'chevronDown'} size={13} />
        </span>
      </button>
      {open && timeline}
    </div>
  );
}
