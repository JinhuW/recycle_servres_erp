import { useCallback, useEffect, useState } from 'react';
import { useT } from '../../../lib/i18n';
import { handleFetchError } from '../../../lib/errorToast';
import { relTime } from '../../../lib/format';
import {
  loadSoldPriceKey, removeSoldPriceKey, saveSoldPriceKey, type SoldPriceKey,
} from '../../../lib/ebayConnection';

// The sold-data service's key for the Market's eBay sold price column.
// Separate from the seller connection above, which never sees other sellers'
// sales.
export function SoldPriceKeyCard({ showToast }: { showToast?: (msg: string, kind?: 'success' | 'error') => void }) {
  const { t, locale } = useT();
  const [state, setState] = useState<SoldPriceKey | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => loadSoldPriceKey().then(setState).catch(handleFetchError), []);
  useEffect(() => { void reload(); }, [reload]);

  async function run(action: () => Promise<SoldPriceKey>, done?: () => void) {
    if (busy) return;
    setBusy(true);
    try {
      setState(await action());
      done?.();
    } catch (e) {
      handleFetchError(e);
    } finally {
      setBusy(false);
    }
  }

  const save = () => run(() => saveSoldPriceKey(apiKey.trim()), () => {
    setApiKey('');
    showToast?.(t('soldKeyToast'), 'success');
  });

  const s = state?.stats;
  const u = state?.usage;
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div className="card-head">
        <div>
          <div className="card-title">{t('soldKeyTitle')}</div>
          <div className="card-sub">{t('soldKeySub')}</div>
        </div>
      </div>
      <div className="card-body" style={{ display: 'grid', gap: 12 }}>
        {state && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {state.saved
                ? <span className="chip pos">{t('soldKeySaved', { last4: state.last4 ?? '' })}</span>
                : <span className="chip muted">{t('soldKeyNone')}</span>}
              {state.saved && state.updatedAt && (
                <span style={{ fontSize: 12, color: 'var(--fg-subtle)' }}>
                  {t('soldKeyUpdated', { ago: relTime(state.updatedAt, locale), name: state.updatedBy ?? '—' })}
                </span>
              )}
            </div>
            {state.storedUnreadable && <div className="help rt-help-invalid">{t('soldKeyUnreadable')}</div>}
            {!state.keyAvailable && <div className="help rt-help-invalid">{t('soldKeyNoSeal')}</div>}
            {u && <div style={{ fontSize: 13 }}>{t('soldKeyUsage', { used: u.used, quota: u.quota, plan: u.plan })}</div>}
            {s && state.saved && (
              <div style={{ fontSize: 13 }}>
                {t('soldKeyStats', {
                  priced: s.priced, noMatch: s.noMatch, skipped: s.skipped, unchecked: s.unchecked,
                  ago: s.lastCheckedAt ? relTime(s.lastCheckedAt, locale) : '—',
                })}
              </div>
            )}
          </>
        )}
        <div>
          <label className="label" htmlFor="sold-price-key">{t('soldKeyLabel')}</label>
          <input id="sold-price-key" className="input" type="password" autoComplete="new-password" value={apiKey} onChange={e => setApiKey(e.target.value)} />
        </div>
        <div className="help">{t('soldKeyHelp')}</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn primary" disabled={busy || !apiKey.trim() || state?.keyAvailable === false} onClick={save}>
            {busy ? t('aiKeyTesting') : t('soldKeySave')}
          </button>
          {state?.saved && (
            <button className="btn" disabled={busy} onClick={() => run(removeSoldPriceKey)}>{t('soldKeyRemove')}</button>
          )}
        </div>
      </div>
    </div>
  );
}
