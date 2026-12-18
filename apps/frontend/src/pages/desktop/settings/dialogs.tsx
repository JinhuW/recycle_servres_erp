import type { ReactNode } from 'react';
import { Icon } from '../../../components/Icon';
import { Modal } from '../../../components/Modal';
import { useT } from '../../../lib/i18n';

export function ConfirmDialog({
  title, message, confirmLabel, cancelLabel, danger, zIndex, busy = false, onCancel, onConfirm,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  /** See Modal: raised for a confirm that can open over another dialog. */
  zIndex?: number;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useT();

  return (
    <Modal onClose={() => { if (!busy) onCancel(); }} shellStyle={{ maxWidth: 420 }} zIndex={zIndex}>
      <div className="modal-head">
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
          <div style={{
            width: 36, height: 36, borderRadius: 8,
            background: danger ? 'var(--neg-soft)' : 'var(--accent-soft)',
            color: danger ? 'var(--neg)' : 'var(--accent-strong)',
            display: 'grid', placeItems: 'center', flexShrink: 0,
          }}>
            <Icon name={danger ? 'alert' : 'info'} size={18} />
          </div>
          <div>
            <div className="modal-title">{title}</div>
            <div className="modal-sub">{message}</div>
          </div>
        </div>
      </div>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>{cancelLabel ?? t('cancel')}</button>
        <button
          type="button"
          disabled={busy}
          className="btn"
          style={danger
            ? { background: 'var(--neg)', color: 'white', borderColor: 'var(--neg)' }
            : { background: 'var(--accent)', color: 'white', borderColor: 'var(--accent)' }}
          onClick={onConfirm}
          autoFocus
        >
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

/**
 * A confirm whose action the API may refuse. The refusal is shown in the
 * dialog, in place of the action: what was asked is no longer what holds.
 */
export function AccessConfirm({
  title, children, confirmLabel, danger, busy, error, zIndex, onCancel, onConfirm,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy: boolean;
  error: string | null;
  zIndex?: number;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useT();
  return (
    <Modal onClose={() => { if (!busy) onCancel(); }} shellClassName="access-confirm" zIndex={zIndex}>
      <div className="modal-head">
        <div className="modal-title">{title}</div>
      </div>
      <div className="modal-body access-confirm-body">
        {children}
        {error && <div className="access-refusal" role="alert">{error}</div>}
      </div>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>{t(error ? 'close' : 'cancel')}</button>
        {!error && (
          <button
            type="button"
            className={'btn ' + (danger ? 'danger-ink' : 'primary')}
            disabled={busy}
            onClick={onConfirm}
            autoFocus
          >
            {busy ? '…' : confirmLabel}
          </button>
        )}
      </div>
    </Modal>
  );
}
