// Captures per-status evidence when a sell order advances into Shipped /
// Awaiting payment / Done. Ported from design/sell-orders.jsx with two
// changes: (1) saves go to the backend immediately (live save), so files
// survive a parent-modal Cancel; (2) attachments come back as URLs the
// frontend can render.

import { useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import { api, MAX_UPLOAD_BYTES } from '../lib/api';
import { useEscapeKey } from '../lib/useEscapeKey';
import { useT } from '../lib/i18n';
import { fmtMoney } from '../lib/format';
import { AttachmentChip } from './AttachmentChip';
import { AttachmentDropzone } from './AttachmentDropzone';
import type { CommissionShots } from './CommissionPaymentFields';
import type { ProofAttachment } from '../lib/usePaymentProof';

export type StatusAttachment = ProofAttachment;

export type MetaStatus = 'Shipped' | 'Awaiting payment' | 'Done';

type Preset = {
  title: string;
  sub: string;
  icon: IconName;
  tone: 'info' | 'warn' | 'pos' | 'accent';
  // What the note is for at this step: shipping, the invoice, the payment.
  noteLabel: string;
  placeholder: string;
  acceptHint: string;
};

/** The invoice a move to Awaiting payment records; in the order's currency. */
export type InvoiceTerms = { amount: number | null; dueDate: string | null };

type TFn = (key: string, vars?: Record<string, string | number>) => string;

// Purchase orders reuse this dialog for their single evidence point (Done),
// with PO-flavored copy — the sell presets talk about customers and invoices.
function poDonePreset(t: TFn): Preset {
  return {
    title: t('poStatusDoneTitle'),
    sub: t('poStatusDoneSub'),
    icon: 'check',
    tone: 'pos',
    noteLabel: t('poStatusNoteLabel'),
    placeholder: t('poStatusDonePlaceholder'),
    acceptHint: t('poStatusDoneAcceptHint'),
  };
}

function presetsFor(t: TFn): Record<MetaStatus, Preset> {
  return {
    'Shipped': {
      title: t('statusShippedTitle'),
      sub: t('statusShippedSub'),
      icon: 'truck',
      tone: 'info',
      noteLabel: t('statusShippedNoteLabel'),
      placeholder: t('statusShippedPlaceholder'),
      acceptHint: t('statusShippedAcceptHint'),
    },
    'Awaiting payment': {
      title: t('statusAwaitingTitle'),
      sub: t('statusAwaitingSub'),
      icon: 'invoice',
      tone: 'warn',
      noteLabel: t('statusAwaitingNoteLabel'),
      placeholder: t('statusAwaitingPlaceholder'),
      acceptHint: t('statusAwaitingAcceptHint'),
    },
    'Done': {
      title: t('statusDoneTitle'),
      sub: t('statusDoneSub'),
      icon: 'check',
      tone: 'pos',
      noteLabel: t('statusDoneNoteLabel'),
      placeholder: t('statusDonePlaceholder'),
      acceptHint: t('statusDoneAcceptHint'),
    },
  };
}

type Props = {
  orderId: string;
  to: MetaStatus;
  currentStatus: string;
  initialNote: string;
  initialAttachments: StatusAttachment[];
  onCancel: () => void;
  // Called once the user confirms — parent stages the status change and
  // commits on Save. The dialog has already persisted note + attachments.
  onConfirm: (next: { note: string; attachments: StatusAttachment[]; invoice?: InvoiceTerms }) => void;
  // Fires after any internal mutation (attachment add/remove, note PUT) so
  // the parent can refresh views that depend on backend-emitted audit events.
  onMutated?: () => void;
  // Endpoint prefix the live saves target. Purchase orders pass '/api/orders'
  // (and variant 'purchase' for PO-flavored copy); sell orders are the default.
  apiBase?: string;
  variant?: 'sell' | 'purchase';
  // An attachment list owned by the page instead of this dialog. The PO pages
  // hand over the order's commission-screenshot store, so a file attached
  // here is the same file the Commission tab shows — a private copy would
  // leave a Cancel-after-upload invisible on the tab. Only the note still
  // goes to `status-meta/<to>`; `initialAttachments` is ignored.
  attachments?: CommissionShots;
  // Something the move needs said first, above the note.
  notice?: ReactNode;
  // A sell order moving to Awaiting payment: the invoice's amount and due
  // date, saved with the note. `total` is the order's, offered as the amount.
  invoice?: InvoiceTerms & { currency: string; total: number; locale: string };
};

export function StatusChangeDialog({
  orderId, to, currentStatus, initialNote, initialAttachments, onCancel, onConfirm, onMutated,
  apiBase = '/api/sell-orders', variant = 'sell', attachments: store, notice, invoice,
}: Props) {
  const { t } = useT();
  const [note, setNote] = useState(initialNote);
  const [amountText, setAmountText] = useState(invoice?.amount == null ? '' : String(invoice.amount));
  const [dueDate, setDueDate] = useState(invoice?.dueDate ?? '');
  const [ownAttachments, setAttachments] = useState<StatusAttachment[]>(initialAttachments);
  const [ownUploading, setUploading] = useState(false);
  const attachments = store ? store.atts : ownAttachments;
  const uploading = store ? store.uploading : ownUploading;
  const [error, setError] = useState<string | null>(null);
  const cfg = variant === 'purchase' ? poDonePreset(t) : presetsFor(t)[to];

  const [saving, setSaving] = useState(false);
  // Refs, not state: a second click and a Cancel both land before the
  // in-flight PUT's continuation would see a re-render.
  const savingRef = useRef(false);
  const cancelled = useRef(false);
  const cancel = () => {
    cancelled.current = true;
    onCancel();
  };

  // Escape closes the dialog.
  useEscapeKey(cancel);

  const addFiles = async (fileList: FileList | null) => {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    setUploading(true);
    setError(null);
    try {
      for (const f of files) {
        // Matches the server's 50 MiB hard cap; oversized images are shrunk
        // server-side to the workspace limit, so the old 10 MiB client reject
        // would block uploads the backend now accepts.
        if (f.size > MAX_UPLOAD_BYTES) {
          setError(t('fileTooLarge', { name: f.name }));
          continue;
        }
        const form = new FormData();
        form.append('file', f);
        const r = await api.upload<{ attachment: StatusAttachment }>(
          `${apiBase}/${orderId}/status-meta/${encodeURIComponent(to)}/attachments`,
          form,
        );
        setAttachments(prev => [...prev, r.attachment]);
        onMutated?.();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t('uploadFailed'));
    } finally {
      setUploading(false);
    }
  };

  const removeAttachment = async (att: StatusAttachment) => {
    setError(null);
    try {
      await api.delete(
        `${apiBase}/${orderId}/status-meta/${encodeURIComponent(to)}/attachments/${att.id}`,
      );
      setAttachments(prev => prev.filter(a => a.id !== att.id));
      onMutated?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('deleteFailed'));
    }
  };

  // Persist the note (attachments already uploaded live), then tell the
  // parent the user accepted the transition.
  const confirm = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    cancelled.current = false;
    const amount = amountText.trim() === '' ? null : Number(amountText);
    if (invoice && amount !== null && !(Number.isFinite(amount) && amount >= 0)) {
      savingRef.current = false;
      setError(t('statusInvoiceAmountBad'));
      return;
    }
    const terms: InvoiceTerms | undefined = invoice
      ? { amount: amount === null ? null : +amount.toFixed(2), dueDate: dueDate || null }
      : undefined;
    setSaving(true);
    setError(null);
    try {
      await api.put<{ ok: true }>(
        `${apiBase}/${orderId}/status-meta/${encodeURIComponent(to)}`,
        { note: note.trim(), ...(terms ? { invoiceAmount: terms.amount, dueDate: terms.dueDate } : {}) },
      );
      onMutated?.();
      // A Cancel pressed while the note was saving still cancels the move.
      if (cancelled.current) return;
      onConfirm({ note: note.trim(), attachments, ...(terms ? { invoice: terms } : {}) });
    } catch (e) {
      if (!cancelled.current) setError(e instanceof Error ? e.message : t('saveFailed'));
    } finally {
      savingRef.current = false;
      if (!cancelled.current) setSaving(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onClick={e => { if (e.target === e.currentTarget) cancel(); }}
      style={{ zIndex: 110 }}
    >
      <div className="modal-shell" style={{ maxWidth: 560, width: 'calc(100vw - 80px)' }}>
        {/* Header */}
        <div style={{
          padding: '18px 24px', borderBottom: '1px solid var(--border)',
          display: 'flex', alignItems: 'flex-start', gap: 14,
        }}>
          <span
            className={'chip ' + cfg.tone}
            style={{
              width: 38, height: 38, padding: 0, borderRadius: 10,
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
            }}
          >
            <Icon name={cfg.icon} size={18} />
          </span>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--fg)' }}>{cfg.title}</div>
            <div style={{ fontSize: 13, color: 'var(--fg-subtle)', marginTop: 2 }}>{cfg.sub}</div>
            <div style={{ marginTop: 8, fontSize: 12, color: 'var(--fg-subtle)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className="chip" style={{ fontSize: 11 }}>{currentStatus}</span>
              <Icon name="arrow" size={10} />
              <span className={'chip ' + cfg.tone} style={{ fontSize: 11 }}>{to}</span>
            </div>
          </div>
          <button className="btn icon sm" onClick={cancel} title={t('cancel')}>
            <Icon name="x" size={13} />
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: 24, display: 'grid', gap: 18 }}>
          {notice}
          {invoice && (
            <div className="field-row" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div className="field" style={{ marginBottom: 0 }}>
                <label className="label" htmlFor="scd-invoice-amount">{t('statusInvoiceAmount', { cur: invoice.currency })}</label>
                <input
                  id="scd-invoice-amount"
                  className="input mono"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="0.01"
                  value={amountText}
                  onChange={e => setAmountText(e.target.value)}
                />
                {amountText.trim() === '' && invoice.total > 0 && (
                  <button type="button" className="btn ghost sm" style={{ marginTop: 6, paddingLeft: 0 }}
                          onClick={() => setAmountText(invoice.total.toFixed(2))}>
                    {t('statusInvoiceUseTotal', { amt: fmtMoney(invoice.total, invoice.currency, invoice.locale) })}
                  </button>
                )}
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label className="label" htmlFor="scd-invoice-due">{t('statusInvoiceDue')}</label>
                <input id="scd-invoice-due" className="input" type="date" value={dueDate}
                       onChange={e => setDueDate(e.target.value)} />
              </div>
            </div>
          )}
          <div className="field" style={{ marginBottom: 0 }}>
            <label className="label" htmlFor="scd-note">{cfg.noteLabel}</label>
            <textarea
              id="scd-note"
              className="input"
              rows={4}
              value={note}
              onChange={e => setNote(e.target.value)}
              placeholder={cfg.placeholder}
              style={{ resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5 }}
              autoFocus
            />
          </div>

          <div className="field" style={{ marginBottom: 0 }}>
            <AttachmentDropzone
              label={t('attachmentsLabel')}
              acceptHint={cfg.acceptHint}
              uploading={uploading}
              onFiles={store ? store.add : addFiles}
              accept={store ? 'image/*' : undefined}
              boxHint={store ? t('cpShotHint') : undefined}
            />

            {uploading && (
              <div style={{
                marginTop: 10, padding: '8px 12px', borderRadius: 8,
                background: 'var(--accent-soft)', color: 'var(--accent-strong)', fontSize: 12.5,
                display: 'flex', alignItems: 'center', gap: 8,
              }}>
                <span className="busy-spinner" />
                {t('receiptOcrWaitHint')}
              </div>
            )}

            {attachments.length > 0 && (
              <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                {attachments.map(a => (
                  <AttachmentChip key={a.id} a={a} onRemove={() => (store ? store.remove(a) : removeAttachment(a))} />
                ))}
              </div>
            )}
          </div>

          {error && (
            <div style={{
              padding: '8px 12px', borderRadius: 8,
              background: 'var(--neg-soft)', color: 'var(--neg)', fontSize: 12.5,
            }}>{error}</div>
          )}
        </div>

        {/* Footer */}
        <div style={{
          padding: '14px 24px', borderTop: '1px solid var(--border)',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
        }}>
          <div style={{ fontSize: 11.5, color: 'var(--fg-subtle)' }}>
            {t('editLaterHint')}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn" onClick={cancel}>{t('cancel')}</button>
            <button className="btn accent" onClick={confirm} disabled={uploading || saving}>
              {t('confirmAdvance')} <Icon name="check" size={13} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
