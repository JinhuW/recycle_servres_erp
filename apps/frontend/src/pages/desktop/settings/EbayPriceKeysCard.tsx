import { useCallback, useEffect, useState } from 'react';
import { useT } from '../../../lib/i18n';
import { handleFetchError } from '../../../lib/errorToast';
import { relTime } from '../../../lib/format';
import {
  loadEbayPriceKeys, removeEbayPriceKeys, saveEbayPriceKeys, type EbayPriceKeys,
} from '../../../lib/ebayConnection';

// The eBay developer app keyset the Market's eBay price column searches with.
// Separate from the seller connection above: searching needs no seller, only
// the app's own production Client ID and Secret.
export function EbayPriceKeysCard({ showToast }: { showToast?: (msg: string, kind?: 'success' | 'error') => void }) {
  const { t, locale } = useT();
  const [keys, setKeys] = useState<EbayPriceKeys | null>(null);
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => loadEbayPriceKeys().then(setKeys).catch(handleFetchError), []);
  useEffect(() => { void reload(); }, [reload]);

  async function save() {
    if (busy) return;
    setBusy(true);
    try {
      setKeys(await saveEbayPriceKeys(clientId.trim(), secret.trim()));
      setClientId('');
      setSecret('');
      showToast?.(t('ebayPriceKeysSaved'), 'success');
    } catch (e) {
      handleFetchError(e);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (busy) return;
    setBusy(true);
    try {
      setKeys(await removeEbayPriceKeys());
    } catch (e) {
      handleFetchError(e);
    } finally {
      setBusy(false);
    }
  }

  const s = keys?.stats;
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div className="card-head">
        <div>
          <div className="card-title">{t('ebayPriceKeysTitle')}</div>
          <div className="card-sub">{t('ebayPriceKeysSub')}</div>
        </div>
      </div>
      <div className="card-body" style={{ display: 'grid', gap: 12 }}>
        {keys && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {keys.source ? (
                <span className="chip pos">
                  {t(keys.source === 'stored' ? 'ebayPriceKeysStored' : 'ebayPriceKeysEnv', {
                    id: keys.clientId ?? '', last4: keys.secretLast4 ?? '',
                  })}
                </span>
              ) : (
                <span className="chip muted">{t('ebayPriceKeysNone')}</span>
              )}
              {keys.source === 'stored' && keys.updatedAt && (
                <span style={{ fontSize: 12, color: 'var(--fg-subtle)' }}>
                  {t('ebayPriceKeysUpdated', { ago: relTime(keys.updatedAt, locale), name: keys.updatedBy ?? '—' })}
                </span>
              )}
            </div>
            {keys.storedUnreadable && <div className="help rt-help-invalid">{t('ebayPriceKeysUnreadable')}</div>}
            {!keys.keyAvailable && <div className="help rt-help-invalid">{t('ebayPriceKeysNoSeal')}</div>}
            {s && keys.source && (
              <div style={{ fontSize: 13 }}>
                {t('ebayPriceKeysStats', {
                  priced: s.priced, noMatch: s.noMatch, skipped: s.skipped, unchecked: s.unchecked,
                  ago: s.lastCheckedAt ? relTime(s.lastCheckedAt, locale) : '—',
                })}
              </div>
            )}
          </>
        )}
        <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
          <div>
            <label className="label" htmlFor="ebay-price-client-id">{t('ebayPriceKeysClientId')}</label>
            <input id="ebay-price-client-id" className="input" autoComplete="off" value={clientId} onChange={e => setClientId(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="ebay-price-secret">{t('ebayPriceKeysSecret')}</label>
            <input id="ebay-price-secret" className="input" type="password" autoComplete="new-password" value={secret} onChange={e => setSecret(e.target.value)} />
          </div>
        </div>
        <div className="help">{t('ebayPriceKeysHelp')}</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn primary" disabled={busy || !clientId.trim() || !secret.trim() || keys?.keyAvailable === false} onClick={save}>
            {busy ? t('aiKeyTesting') : t('ebayPriceKeysSave')}
          </button>
          {keys?.source === 'stored' && (
            <button className="btn" disabled={busy} onClick={remove}>{t('ebayPriceKeysRemove')}</button>
          )}
        </div>
      </div>
    </div>
  );
}
