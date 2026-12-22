// Asked when a PO moves to Ready to Pay with products nobody ticked in the box
// check. Review mode's Approve waits for every one; the PO page and the phone
// sheet move the stage without that list, and Ready to Pay is where the
// commission becomes owed — so they ask rather than slip past it.

import { Icon } from './Icon';
import { Modal } from './Modal';
import { useT } from '../lib/i18n';

export function UncountedApproveDialog({ checked, total, onCancel, onConfirm, onReview }: {
  checked: number;
  total: number;
  onCancel: () => void;
  onConfirm: () => void;
  /** Where the count is done, when the host can open it. */
  onReview?: () => void;
}) {
  const { t } = useT();
  const title = t('poUncountedTitle', { n: checked, m: total });
  return (
    <Modal onClose={onCancel} shellStyle={{ maxWidth: 460 }} ariaLabel={title}>
      <div className="modal-head">
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
          <div style={{
            width: 36, height: 36, borderRadius: 8,
            background: 'var(--warn-soft)', color: 'var(--warn)',
            display: 'grid', placeItems: 'center', flexShrink: 0,
          }}>
            <Icon name="package" size={18} />
          </div>
          <div>
            <div className="modal-title">{title}</div>
            <div className="modal-sub">{t('poUncountedMsg')}</div>
          </div>
        </div>
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onCancel} autoFocus>{t('cancel')}</button>
        {onReview && <button className="btn" onClick={onReview}>{t('poUncountedReview')}</button>}
        <button className="btn accent" onClick={onConfirm}>{t('poUncountedApprove')}</button>
      </div>
    </Modal>
  );
}
