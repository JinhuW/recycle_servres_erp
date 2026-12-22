import { useEffect } from 'react';
import { useT } from '../../lib/i18n';
import { fmtDate } from '../../lib/format';
import type { TransferOrder } from './DesktopTransfers';
import { lineItem, lineLot } from './DesktopTransfers';

export function printManifest(): void {
  window.print();
}

type Props = {
  order: TransferOrder;
  onClose: () => void;
  onReady: () => void;
};

// Renders a print-only packing list. `.transfer-manifest` is hidden on screen
// and shown for print; the app shell is hidden for print. See index.css.
export function TransferManifest({ order, onClose, onReady }: Props) {
  const { t, locale } = useT();

  useEffect(() => {
    const after = () => onClose();
    window.addEventListener('afterprint', after);
    const id = window.setTimeout(onReady, 50);
    return () => {
      window.removeEventListener('afterprint', after);
      window.clearTimeout(id);
    };
  }, [onClose, onReady]);

  const to = order.to_short ?? order.to_warehouse_id;
  const from = order.from_short ?? order.from_warehouse_id ?? t('transfersMixed');

  return (
    <div className="transfer-manifest">
      <h1 style={{ marginBottom: 4 }}>{t('transfersManifestTitle')}</h1>
      <div style={{ fontFamily: 'monospace', fontSize: 18, marginBottom: 12 }}>{order.id}</div>
      {/* Metadata labels are intentionally not i18n'd — internal print artifact. */}
      <table style={{ width: '100%', marginBottom: 16, fontSize: 13 }}>
        <tbody>
          <tr><td><strong>From</strong></td><td>{from}</td>
              <td><strong>To</strong></td><td>{to}</td></tr>
          <tr><td><strong>Created</strong></td><td>{fmtDate(order.created_at, locale)}</td>
              <td><strong>By</strong></td><td>{order.created_by_name ?? ''}</td></tr>
          <tr><td><strong>Status</strong></td><td>{order.status}</td>
              <td><strong>Note</strong></td><td>{order.note ?? ''}</td></tr>
        </tbody>
      </table>
      <table className="data-table" style={{ width: '100%' }}>
        <thead>
          <tr>
            <th style={{ textAlign: 'left' }}>{t('transfersColLot')}</th>
            <th style={{ textAlign: 'left' }}>{t('transfersColItem')}</th>
            <th style={{ textAlign: 'left' }}>{t('transfersColPart')}</th>
            <th style={{ textAlign: 'right' }}>{t('transfersColQty')}</th>
            <th style={{ textAlign: 'left' }}>{t('transfersColFrom')}</th>
            <th style={{ textAlign: 'left' }}>{t('transfersColTo')}</th>
            {/* Blank for the dock to fill in by hand. */}
            <th style={{ textAlign: 'left', width: 90 }}>{t('transfersColCounted')}</th>
          </tr>
        </thead>
        <tbody>
          {order.lines.map((l) => (
            <tr key={l.id}>
              <td style={{ fontFamily: 'monospace', whiteSpace: 'nowrap' }}>{lineLot(l)}</td>
              <td>{lineItem(l)}</td>
              <td style={{ fontFamily: 'monospace' }}>
                {l.part_number ?? ''}
                {l.serial_number && <div>S/N {l.serial_number}</div>}
              </td>
              <td style={{ textAlign: 'right' }}>{l.qty}</td>
              <td>{l.from_short ?? l.from_wh ?? ''}</td>
              <td>{to}</td>
              <td style={{ borderBottom: '1px solid #000' }}>&nbsp;</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ marginTop: 16, fontSize: 13 }}>
        <strong>{order.item_count === 1 ? t('transfersItemsOne') : t('transfersItems', { n: order.item_count })}</strong> · {t('units', { n: order.unit_count })}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 48, marginTop: 56, fontSize: 12 }}>
        {[t('transfersSignShipped', { wh: from }), t('transfersSignReceived', { wh: to })].map((label) => (
          <div key={label}>
            <div style={{ borderBottom: '1px solid #000', height: 36 }} />
            <div style={{ marginTop: 6 }}>{label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
