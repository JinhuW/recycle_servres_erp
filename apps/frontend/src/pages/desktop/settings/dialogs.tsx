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
