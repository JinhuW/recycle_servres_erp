import { Icon } from './Icon';
import { useT } from '../lib/i18n';

// Done's dialog opens only when no commission payment is on the PO, so it says
// so: closing the book here leaves the purchaser's commission unpaid.
export function CommissionUnpaidNotice({ hidden }: {
  /** A role preview can't see commission payments, so it can't say none exist. */
  hidden: boolean;
}) {
  const { t } = useT();
  if (hidden) return <>{t('cpHiddenInPreview')}</>;
  return (
    <div role="note" style={{
      display: 'flex', gap: 8, alignItems: 'flex-start',
      padding: '10px 12px', borderRadius: 8, fontSize: 12.5, lineHeight: 1.45,
      background: 'var(--warn-soft)', color: 'var(--warn-strong)', border: '1px solid var(--warn)',
    }}>
      <Icon name="alert" size={14} style={{ flexShrink: 0, marginTop: 1 }} />
      <span>{t('poDoneCommissionUnpaid')}</span>
    </div>
  );
}
