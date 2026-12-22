import { Icon } from '../../../components/Icon';
import { fmtUSD } from '../../../lib/format';
import { useT } from '../../../lib/i18n';

// The page's sticky foot: the money the page is about, what is unsaved, and
// Save. The line and unit counts that used to sit here are the items card's
// head; the total is the one figure worth keeping in view while the table
// scrolls.

type Props = {
  total: number;
  fees: number;
  goodsOverridden: boolean;
  earnName: string;
  /** Null until every product is priced. */
  commission: number | null;
  /** The cost owed back on a self-paid PO; null when there is none. */
  reimbursement: number | null;
  /** Names of the sections with unsaved edits, already translated. */
  dirtySections: string[];
  retryablePhotos: number;
  onRetryPhotos: () => void;
  retryDisabled: boolean;
  onCancel: () => void;
  onSave: () => void;
  saving: boolean;
  /** False on a clean page: Save greys out rather than offer a no-op. */
  hasChanges: boolean;
  /** A view-only page: no Cancel or Save until there is something to save. */
  viewOnly?: boolean;
  saveTitle?: string;
  locale: string;
};

export function OrderFooter(p: Props) {
  const { t } = useT();
  return (
    <div className="oe-foot">
      <div className="oe-foot-stat">
        <div style={{ fontSize: 11, color: 'var(--fg-subtle)' }}>
          {t('totalCost')} {p.goodsOverridden && (
            <span style={{ color: 'var(--accent-strong)', fontWeight: 500 }}> · {t('subOverride')}</span>
          )}
        </div>
        <div className="mono" style={{ fontWeight: 600, fontSize: 17 }}>{fmtUSD(p.total, p.locale)}</div>
        {p.fees > 0 && (
          <div style={{ fontSize: 11, color: 'var(--accent-strong)', marginTop: 1 }}>
            {t('inclFees', { fees: fmtUSD(p.fees, p.locale) })}
          </div>
        )}
      </div>
      <div className="oe-foot-stat" title={p.commission === null ? t('eoCommissionUnpricedTip') : undefined}>
        <div style={{ fontSize: 11, color: 'var(--fg-subtle)' }}>{t('eoCommissionFor', { name: p.earnName })}</div>
        <div className="mono" style={{ fontWeight: 600, fontSize: 17, color: p.commission ? 'var(--pos)' : 'var(--fg-subtle)' }}>
          {p.commission === null ? '—' : fmtUSD(p.commission, p.locale)}
        </div>
      </div>
      {p.reimbursement !== null && (
        <div className="oe-foot-stat">
          <div style={{ fontSize: 11, color: 'var(--fg-subtle)' }}>{t('eoReimburseFor', { name: p.earnName })}</div>
          <div className="mono" style={{ fontWeight: 600, fontSize: 17 }}>{fmtUSD(p.reimbursement, p.locale)}</div>
        </div>
      )}
      <div className="oe-foot-state">
        {p.dirtySections.length > 0 && (
          <span className="oe-foot-dirty">
            <span className="oe-tab-dot blue" aria-hidden="true" />
            {t('eoUnsavedIn', { sections: p.dirtySections.join(', ') })}
          </span>
        )}
      </div>
      {(!p.viewOnly || p.hasChanges) && <div className="oe-foot-actions">
        <button className="btn" onClick={p.onCancel}>{t('cancel')}</button>
        {/* Only ever shown for photos whose upload failed: a queued photo on a
            line that has no id yet is waiting for Save, not for this. */}
        {p.retryablePhotos > 0 && (
          <button className="btn" disabled={p.retryDisabled} onClick={p.onRetryPhotos}>
            <Icon name="refresh" size={14} /> {t('linePhotoRetryAction', { n: p.retryablePhotos })}
          </button>
        )}
        <button className="btn primary" disabled={p.saving || !p.hasChanges} title={p.saveTitle} onClick={p.onSave}>
          <Icon name="check2" size={14} />
          {' '}{p.saving ? '…' : t('save')}
        </button>
      </div>}
    </div>
  );
}
