import { useEffect, useState } from 'react';
import {
  cancelEbayBatch, decideEbayBatch, listEbayBatches, type EbayBatch, type EbayBatchStatus,
} from '../../../lib/api';
import { ebayBatchesChanged } from '../../../lib/ebayBatchCount';
import { handleFetchError } from '../../../lib/errorToast';
import { fmtDateShort, fmtUSD } from '../../../lib/format';
import { useT } from '../../../lib/i18n';

const STATUSES: readonly EbayBatchStatus[] = ['Pending', 'Confirmed', 'Rejected', 'Cancelled'];

/**
 * Lots a manager handed to an eBay worker. The worker ticks what is really
 * there and confirms: ticked lines go on their desk to post, the rest go back
 * to stock with the reason given.
 */
export function BatchesPanel({ userId, isManager, onToast, onChanged }: {
  userId: string;
  isManager: boolean;
  onToast: (msg: string) => void;
  /** The desk's counts moved. */
  onChanged: () => void;
}) {
  const { t } = useT();
  const [status, setStatus] = useState<EbayBatchStatus>('Pending');
  const [batches, setBatches] = useState<EbayBatch[] | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    setBatches(null);
    listEbayBatches(status).then(r => { if (alive) setBatches(r.batches); }).catch(handleFetchError);
    return () => { alive = false; };
  }, [status, reload]);

  const done = (msg: string) => {
    onToast(msg);
    ebayBatchesChanged();
    onChanged();
    setReload(n => n + 1);
  };

  return (
    <div className="eb-cards">
      <label className="eb-label" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {t('ebBatchShow')}
        <select className="input" style={{ width: 'auto' }} value={status} onChange={e => setStatus(e.target.value as EbayBatchStatus)}>
          {STATUSES.map(s => <option key={s} value={s}>{t('ebBatchStatus_' + s)}</option>)}
        </select>
      </label>
      {batches === null ? <p className="eb-empty">…</p>
        : batches.length === 0 ? <p className="eb-empty" style={{ padding: 4 }}>{t('ebBatchEmpty')}</p>
        : batches.map(b => (
          <BatchCard key={b.id} b={b} mayAnswer={isManager || b.assignee.id === userId} isManager={isManager} onDone={done} />
        ))}
    </div>
  );
}

function BatchCard({ b, mayAnswer, isManager, onDone }: {
  b: EbayBatch; mayAnswer: boolean; isManager: boolean; onDone: (msg: string) => void;
}) {
  const { t, locale } = useT();
  const pending = b.status === 'Pending';
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(b.lines.map(l => l.id)));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const rejected = b.lines.filter(l => !ticked.has(l.id));
  const reasonNeeded = rejected.length > 0 && !reason.trim();

  const toggle = (id: string) => setTicked(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const run = async (fn: () => Promise<string>) => {
    if (busy) return;
    setBusy(true);
    try {
      onDone(await fn());
    } catch (e) {
      handleFetchError(e);
      setBusy(false);
    }
  };
  const decide = () => run(async () => {
    const r = await decideEbayBatch(b.id, {
      accept: [...ticked], reject: rejected.map(l => l.id), rejectNote: reason.trim() || null,
    });
    return t(r.status === 'Confirmed' ? 'ebBatchToastConfirmed' : 'ebBatchToastRejected', { id: b.id, n: ticked.size });
  });
  const cancel = () => run(async () => {
    await cancelEbayBatch(b.id);
    return t('ebBatchToastCancelled', { id: b.id });
  });

  return (
    <article className="eb-card">
      <header>
        <span>
          <span className="mono" style={{ fontWeight: 600 }}>{b.id}</span>
          {' · '}{t('ebBatchFrom', { name: b.createdBy?.name ?? '—' })}
          {isManager && <>{' → '}{b.assignee.name}</>}
        </span>
        <span style={{ color: 'var(--fg-muted)' }}>
          {fmtDateShort(b.createdAt, locale)} · {t('ebBatchSize', { n: b.lines.length, units: b.units })}
        </span>
      </header>
      {b.note && <p style={{ margin: '0 0 8px', whiteSpace: 'pre-wrap' }}>{b.note}</p>}
      <table className="data-table">
        <thead>
          <tr>
            {pending && mayAnswer && <th style={{ width: 28 }} />}
            <th>{t('ebColItem')}</th><th>{t('ebColListing')}</th><th>{t('ebBulkLot')}</th>
            <th>{t('ebBatchWh')}</th>
            <th style={{ textAlign: 'right' }}>{t('ebColQty')}</th>
            <th style={{ textAlign: 'right' }}>{t('ebColAsking')}</th>
            {!pending && <th>{t('ebBatchOutcome')}</th>}
          </tr>
        </thead>
        <tbody>
          {b.lines.map(l => (
            <tr key={l.id} style={pending && !ticked.has(l.id) ? { opacity: 0.55 } : undefined}>
              {pending && mayAnswer && (
                <td>
                  <input
                    type="checkbox" aria-label={t('ebBatchTick', { id: l.id })}
                    checked={ticked.has(l.id)} disabled={busy} onChange={() => toggle(l.id)}
                  />
                </td>
              )}
              <td>
                <div style={{ fontWeight: 500 }}>{l.title || l.spec || l.product?.label || l.id}</div>
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--fg-muted)' }}>{l.product?.partNumber ?? '—'}</div>
              </td>
              <td className="mono">{l.id}</td>
              <td className="mono">{l.lot ? `${l.lot.orderId} #${l.lot.productNo}` : '—'}</td>
              <td>{l.warehouse?.short ?? '—'}</td>
              <td className="mono" style={{ textAlign: 'right' }}>{l.qty}</td>
              <td className="mono" style={{ textAlign: 'right' }}>{fmtUSD(l.listPrice, locale)}</td>
              {!pending && (
                <td>{l.status === 'Ended' && l.endReason ? t('ebReason_' + l.endReason) : t('ebBatchKept')}</td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {!pending && b.rejectNote && (
        <p className="help" style={{ marginTop: 8 }}>{t('ebBatchRejectNote', { note: b.rejectNote })}</p>
      )}
      {pending && mayAnswer && (
        <footer style={{ flexWrap: 'wrap' }}>
          {rejected.length > 0 && (
            <input
              className="input" style={{ flex: 1, minWidth: 220 }} placeholder={t('ebBatchReasonPh', { n: rejected.length })}
              value={reason} onChange={e => setReason(e.target.value)}
            />
          )}
          {isManager && <button type="button" className="btn" disabled={busy} onClick={cancel}>{t('ebBatchCancel')}</button>}
          <button type="button" className="btn accent" disabled={busy || reasonNeeded} onClick={decide}>
            {ticked.size === 0 ? t('ebBatchRejectAll') : t('ebBatchConfirm', { n: ticked.size })}
          </button>
        </footer>
      )}
    </article>
  );
}
