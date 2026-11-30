import { useCallback, useEffect, useState } from 'react';
import { useT } from '../../../lib/i18n';
import { handleFetchError } from '../../../lib/errorToast';
import { fmtDate, relTime } from '../../../lib/format';
import { takeHashParam } from '../../../lib/route';
import {
  disconnectEbay, ebayCallbackErrorKey, loadEbayApp, loadEbayConnection, saveEbayApp, startEbayConnect, syncEbayNow,
  type EbayApp, type EbayConnection, type EbayDefaultsField, type EbayEnvironment,
} from '../../../lib/ebayConnection';

// ─── eBay ─────────────────────────────────────────────────────────────────────
// Two cards: the eBay developer app's keys, and the seller account the eBay
// desk publishes to and the order sync reads, which is connected with them.
// Connecting is eBay's own consent page; the backend sends the browser back
// here with `?ebay=connected` or `?ebay=error&reason=…`. The owner chose no
// policy or location pickers: the account's defaults are used, and only what
// is missing is named.

const FIELD_KEY: Record<EbayDefaultsField, string> = {
  merchantLocationKey: 'ebayFieldLocation',
  fulfillmentPolicyId: 'ebayFieldFulfillment',
  paymentPolicyId: 'ebayFieldPayment',
  returnPolicyId: 'ebayFieldReturn',
};

// The developer app's keyset. The Cert ID is write-only: the server returns
// its last four characters, and a blank field keeps the saved one. Saving
// tests the pair with eBay before it is stored. There is no Remove: replacing
// the keys covers every real case.
function EbayAppCard({ connected, onSaved }: { connected: boolean; onSaved: () => void }) {
  const { t } = useT();
  const [app, setApp] = useState<EbayApp | null>(null);
  const [environment, setEnvironment] = useState<EbayEnvironment>('sandbox');
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [ruName, setRuName] = useState('');
  const [busy, setBusy] = useState(false);

  const fill = useCallback((a: EbayApp) => {
    setApp(a);
    setEnvironment(a.environment ?? 'sandbox');
    setClientId(a.clientId ?? '');
    setRuName(a.ruName ?? '');
    setSecret('');
  }, []);
  useEffect(() => { loadEbayApp().then(fill).catch(handleFetchError); }, [fill]);

  if (!app) return null;
  const dirty = environment !== (app.environment ?? 'sandbox') || clientId.trim() !== (app.clientId ?? '')
    || ruName.trim() !== (app.ruName ?? '') || secret.trim() !== '';
  const complete = clientId.trim() !== '' && ruName.trim() !== '' && (secret.trim() !== '' || app.configured);
  // The stored sign-in belongs to the saved keyset, so these two are fixed while connected.
  const locked = connected && app.saved;

  async function save() {
    setBusy(true);
    try {
      fill(await saveEbayApp({
        environment, clientId: clientId.trim(), ruName: ruName.trim(),
        ...(secret.trim() ? { clientSecret: secret.trim() } : {}),
      }));
      onSaved();
    } catch (e) {
      handleFetchError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="card-head">
        <div>
          <div className="card-title">{t('ebayAppTitle')}</div>
          <div className="card-sub">{t('ebayAppSub')}</div>
        </div>
      </div>
      <div className="card-body" style={{ display: 'grid', gap: 12 }}>
        {!app.canStore && <div className="help rt-help-invalid">{t('ebayNoKey')}</div>}
        {app.saved && !app.configured && app.canStore && <div className="help rt-help-invalid">{t('ebayAppUnreadable')}</div>}
        <div className="field">
          <label className="label" htmlFor="ebay-app-env">{t('ebayAppEnv')}</label>
          <select id="ebay-app-env" className="select" value={environment} disabled={locked || busy}
            onChange={e => setEnvironment(e.target.value as EbayEnvironment)}>
            <option value="sandbox">{t('ebayAppEnvSandbox')}</option>
            <option value="production">{t('ebayAppEnvProduction')}</option>
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor="ebay-app-id">{t('ebayAppClientId')}</label>
          <input id="ebay-app-id" className="input mono" value={clientId} disabled={locked || busy} autoComplete="off"
            onChange={e => setClientId(e.target.value)} />
        </div>
        <div className="field">
          <label className="label" htmlFor="ebay-app-secret">{t('ebayAppSecret')}</label>
          <input id="ebay-app-secret" className="input mono" type="password" value={secret} disabled={busy}
            autoComplete="new-password"
            placeholder={app.secretLast4 ? t('ebayAppSecretSaved', { last4: app.secretLast4 }) : ''}
            onChange={e => setSecret(e.target.value)} />
        </div>
        <div className="field">
          <label className="label" htmlFor="ebay-app-ru">{t('ebayAppRuName')}</label>
          <input id="ebay-app-ru" className="input mono" value={ruName} disabled={busy} autoComplete="off"
            onChange={e => setRuName(e.target.value)} />
        </div>
        {locked && <div className="help">{t('ebayAppLocked')}</div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn primary" disabled={busy || !dirty || !complete || !app.canStore} onClick={save}>
            {busy ? t('ebayAppTesting') : t('ebayAppSave')}
          </button>
        </div>
      </div>
    </div>
  );
}

export function EbayPanel({ showToast }: { showToast?: (msg: string, kind?: 'success' | 'error') => void }) {
  const { t, locale } = useT();
  const [conn, setConn] = useState<EbayConnection | null>(null);
  const [busy, setBusy] = useState<'sync' | 'disconnect' | null>(null);
  const [confirming, setConfirming] = useState(false);
  // What the consent round trip came back with, read once from the URL.
  const [callback] = useState(() => {
    const outcome = takeHashParam('ebay');
    const reason = takeHashParam('reason');
    return outcome ? { ok: outcome === 'connected', reason } : null;
  });

  const reload = useCallback(() => loadEbayConnection().then(setConn).catch(handleFetchError), []);
  useEffect(() => { void reload(); }, [reload]);

  async function syncNow() {
    setBusy('sync');
    try {
      const r = await syncEbayNow();
      showToast?.(t('ebaySyncDone', { n: r.result.newSales }), 'success');
    } catch (e) {
      handleFetchError(e);
    } finally {
      setBusy(null);
      void reload();
    }
  }

  async function disconnect() {
    setBusy('disconnect');
    try {
      await disconnectEbay();
      setConfirming(false);
    } catch (e) {
      handleFetchError(e);
    } finally {
      setBusy(null);
      void reload();
    }
  }

  const sync = conn?.sync ?? null;
  const flags = sync?.lastResult?.flags ?? [];
  const newSales = sync?.lastResult?.newSales ?? 0;
  const skipped = sync?.lastResult?.skipped_lines ?? [];
  const unreadable = conn?.tokenReadable === false;
  const lastSyncLine = !sync?.lastSyncAt
    ? t('ebayNeverSynced')
    : sync.lastError
      ? t('ebaySyncFailed', { ago: relTime(sync.lastSyncAt, locale), error: sync.lastError })
      : t(newSales === 0 ? 'ebayLastSyncNone' : newSales === 1 ? 'ebayLastSyncOne' : 'ebayLastSyncMany',
        { ago: relTime(sync.lastSyncAt, locale), n: newSales });
  const canConnect = Boolean(conn?.configured && conn.keyAvailable);

  return (
    <>
      <div className="settings-header">
        <div>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600, letterSpacing: '-0.01em' }}>{t('settingsNavEbay')}</h2>
          <div style={{ fontSize: 13, color: 'var(--fg-subtle)', marginTop: 3 }}>{t('ebayPanelSub')}</div>
        </div>
      </div>

      {callback && (
        <div className={`help ${callback.ok ? '' : 'rt-help-invalid'}`} role="status" style={{ marginBottom: 12 }}>
          {callback.ok ? t('ebayCbConnected') : t(ebayCallbackErrorKey(callback.reason), { reason: callback.reason ?? '' })}
        </div>
      )}

      <EbayAppCard connected={Boolean(conn?.connected)} onSaved={() => void reload()} />

      <div className="card">
        <div className="card-head">
          <div>
            <div className="card-title">{t('ebayConnTitle')}</div>
            <div className="card-sub">{t('ebayConnSub')}</div>
          </div>
        </div>
        <div className="card-body" style={{ display: 'grid', gap: 12 }}>
          {!conn ? null : !conn.configured ? (
            <div className="help rt-help-invalid">{t('ebayNotConfigured')}</div>
          ) : (
            <>
              {!conn.keyAvailable && <div className="help rt-help-invalid">{t('ebayNoKey')}</div>}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {conn.connected && unreadable ? (
                  <span className="chip muted">{t('ebayReconnectNeededChip')}</span>
                ) : conn.connected ? (
                  <span className={`chip ${conn.expired ? 'muted' : 'pos'}`}>
                    {conn.account?.username
                      ? t('ebayConnectedAs', { name: conn.account.username })
                      : t('ebayConnectedUnknown')}
                  </span>
                ) : (
                  <span className="chip muted">{t('ebayNotConnected')}</span>
                )}
                {conn.environment === 'sandbox' && <span className="chip accent">{t('ebaySandbox')}</span>}
                {conn.connected && conn.refreshTokenExpiresAt && !conn.expired && (
                  <span className="mono" style={{ fontSize: 12, color: 'var(--fg-subtle)' }}>
                    {t('ebayReconnectBy', { date: fmtDate(conn.refreshTokenExpiresAt, locale) })}
                  </span>
                )}
              </div>
              {conn.otherEnvironment && (
                <div className="help">{t('ebayOtherEnv', { env: conn.otherEnvironment })}</div>
              )}
              {unreadable && <div className="help rt-help-invalid">{t('ebayReconnectNeeded')}</div>}
              {conn.connected && conn.account?.userId === null && conn.publishedListings > 0 && (
                <div className="help rt-help-invalid">{t('ebayAccountUnknown', { n: conn.publishedListings })}</div>
              )}
              {conn.connected && conn.expired && <div className="help rt-help-invalid">{t('ebayExpired')}</div>}
              {conn.connected && !conn.expired && conn.reconnectSoon && conn.refreshTokenExpiresAt && (
                <div className="help rt-help-invalid">
                  {t('ebayReconnectSoon', { date: fmtDate(conn.refreshTokenExpiresAt, locale) })}
                </div>
              )}

              {conn.connected && (
                <>
                  <div style={{ fontSize: 13 }}>{lastSyncLine}</div>
                  {flags.length > 0 && (
                    <div className="help rt-help-invalid">
                      {t('ebayFlagged', {
                        n: flags.length,
                        ids: flags.map(f => f.sellOrderId ?? f.listingId).join(', '),
                      })}
                    </div>
                  )}
                  {skipped.length > 0 && (
                    <div className="help rt-help-invalid">
                      {t('ebaySkippedLines', { n: skipped.length, ids: skipped.map(x => x.ebayOrderId).join(', ') })}
                    </div>
                  )}
                  <div className="help">{t('ebayPoliciesNote')}</div>
                  {conn.missingDefaults.length > 0 && (
                    <div className="help rt-help-invalid">
                      {t('ebayMissingDefaults', { fields: conn.missingDefaults.map(f => t(FIELD_KEY[f])).join(', ') })}
                    </div>
                  )}
                </>
              )}

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {conn.connected ? (
                  <>
                    <button className="btn primary" disabled={busy !== null || conn.expired || unreadable} onClick={syncNow}>
                      {busy === 'sync' ? t('ebaySyncing') : t('ebaySyncNow')}
                    </button>
                    <button className="btn" disabled={busy !== null || !canConnect} onClick={startEbayConnect}>
                      {t('ebayReconnect')}
                    </button>
                    {!confirming && (
                      <button className="btn" disabled={busy !== null} onClick={() => setConfirming(true)}>
                        {t('ebayDisconnect')}
                      </button>
                    )}
                  </>
                ) : (
                  <button className="btn primary" disabled={!canConnect} onClick={startEbayConnect}>
                    {t('ebayConnect')}
                  </button>
                )}
              </div>
              {confirming && (
                <div className="help" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span>
                    {conn.publishedListings > 0
                      ? t('ebayDisconnectConfirmPublished', { n: conn.publishedListings })
                      : t('ebayDisconnectConfirm')}
                  </span>
                  <button className="btn sm" disabled={busy !== null} onClick={disconnect}>
                    {t('ebayDisconnectYes')}
                  </button>
                  <button className="btn sm" disabled={busy !== null} onClick={() => setConfirming(false)}>
                    {t('cancel')}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}
