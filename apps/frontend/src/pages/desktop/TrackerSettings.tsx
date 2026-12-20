import { useCallback, useEffect, useState } from 'react';
import { useT } from '../../lib/i18n';
import { trackerApi, type VendorKeyStatus } from '../../lib/tracker';

// ─── Monitors ▸ Reddit ▸ Settings ─────────────────────────────────────────────
// A manager's tab: the routes behind it refuse everyone else.

export function SettingsCard({ onChanged }: { onChanged: () => void }) {
  const { t } = useT();
  return (
    <section className="card" aria-label={t('trkSettingsTitle')}>
      <div className="card-head">
        <div>
          <h2 className="card-title">{t('trkSettingsVendor')}</h2>
          <span className="card-sub">{t('trkSettingsVendorSub')}</span>
        </div>
      </div>
      <div className="card-body" style={{ maxWidth: 640 }}>
        <VendorKeyField onChanged={onChanged} />
      </div>
    </section>
  );
}

// The key is never pre-filled: the page only ever knows its last four.
function VendorKeyField({ onChanged }: { onChanged: () => void }) {
  const { t } = useT();
  const [status, setStatus] = useState<VendorKeyStatus | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState<'save' | 'remove' | 'sync' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [trackerError, setTrackerError] = useState<string | null>(null);

  const load = useCallback(() =>
    trackerApi.vendorKey().then(setStatus).catch(e => setError(e instanceof Error ? e.message : String(e))),
  []);
  useEffect(() => { void load(); }, [load]);

  async function run(kind: 'save' | 'remove' | 'sync') {
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'remove') {
        await trackerApi.removeVendorKey();
        setTrackerError(null);
      } else {
        const r = kind === 'save' ? await trackerApi.setVendorKey(value.trim()) : await trackerApi.resyncVendorKey();
        setTrackerError(r.trackerSynced ? null : (r.trackerError ?? ''));
      }
      if (kind !== 'sync') setValue('');
      await load();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const canStore = status?.canStore ?? false;
  const unsynced = status?.configured === true && (trackerError !== null || status.trackerSynced === false);
  return (
    <div className="field">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
        <label className="label" htmlFor="trk-vendor-key" style={{ margin: 0 }}>{t('trkVendorKeyLabel')}</label>
        {status && (
          <span className={`chip ${status.configured && !status.unreadable ? 'pos' : 'muted'}`}>
            {status.configured ? t('aiKeySetHere', { last4: status.last4 ?? '' }) : t('aiProviderNoKey')}
          </span>
        )}
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <input id="trk-vendor-key" className="input mono" type="password" autoComplete="off" style={{ flex: 1 }}
          placeholder={status?.configured ? t('aiKeyReplace') : t('aiKeyPaste')}
          value={value} disabled={!canStore || busy !== null}
          onChange={e => setValue(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && value.trim()) void run('save'); }} />
        <button className="btn primary" disabled={!canStore || !value.trim() || busy !== null} onClick={() => run('save')}>
          {busy === 'save' ? t('aiKeyTesting') : t('save')}
        </button>
        {status?.configured && (
          <button className="btn" disabled={busy !== null} onClick={() => run('remove')}>{t('aiKeyRemove')}</button>
        )}
      </div>
      <span className="help">{t('trkVendorKeyHelp')}</span>
      {error && <div className="help rt-help-invalid" role="alert">{error}</div>}
      {status && !status.canStore && <div className="help rt-help-invalid">{t('aiKeyCantStore')}</div>}
      {status?.unreadable && <div className="help rt-help-invalid">{t('aiKeyUnreadable')}</div>}
      {unsynced && (
        <div className="help rt-help-invalid" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span>{trackerError || t('aiKeyTrackerUnsynced')}</span>
          <button className="btn sm" disabled={busy !== null} onClick={() => run('sync')}>
            {busy === 'sync' ? t('aiKeyRetrying') : t('aiKeyRetrySync')}
          </button>
        </div>
      )}
    </div>
  );
}
