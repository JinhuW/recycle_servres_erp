// Picks the open sell order that an Inventory selection is added to. Lists
// Draft / Shipped / Awaiting payment orders; the caller opens the chosen one
// in the sell-order edit modal with the selection appended.

import { useRef } from 'react';
import { Icon } from './Icon';
import { OpenSellOrderList } from './OpenSellOrderList';
import { useEscapeKey } from '../lib/useEscapeKey';
import { useFocusTrap } from '../lib/useFocusTrap';
import { useT } from '../lib/i18n';

type Props = {
  lineCount: number;
  locale: string;
  onClose: () => void;
  onPick: (id: string) => void;
};

export function SellOrderPickerDialog({ lineCount, locale, onClose, onPick }: Props) {
  const { t } = useT();
  useEscapeKey(onClose);
  const trapRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(trapRef);

  return (
    <div
      className="modal-backdrop"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
      style={{ zIndex: 120 }}
    >
      <div ref={trapRef} className="modal-shell so-pick-dialog" style={{ maxWidth: 640, width: 'calc(100vw - 80px)', display: 'flex', flexDirection: 'column', maxHeight: 'calc(100vh - 80px)' }}>
        <div style={{ padding: '18px 24px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 12 }}>
          <Icon name="tag" size={18} />
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 16, fontWeight: 600 }}>{t('invAddToSoTitle')}</div>
            <div style={{ fontSize: 12, color: 'var(--fg-subtle)', marginTop: 2 }}>
              {t('invAddToSoSub', { n: lineCount })}
            </div>
          </div>
          <button className="btn icon sm" onClick={onClose} title={t('cancel')}>
            <Icon name="x" size={13} />
          </button>
        </div>

        <OpenSellOrderList locale={locale} autoFocus onPick={o => onPick(o.id)} />
      </div>
    </div>
  );
}
