import { useEffect, useState } from 'react';
import { useT } from '../lib/i18n';
import { ApiError, rawFetch, responseReason, safeJson } from '../lib/api';

/**
 * OAuth 2.1 consent screen.
 *
 * Backend flow:
 *   1. Client hits `/oauth/authorize?…` → backend parks the request and
 *      302-redirects to `/authorize?req=<handle>` (this page).
 *   2. SPA fetches `GET /oauth/authorize/pending/:req` to display client +
 *      scope details.
 *   3. On approve, SPA `POST /oauth/authorize/consent` with `{ req }` and
 *      `Accept: application/json`. The backend mints a code and replies with
 *      `{ redirectUri }`; the SPA navigates the top-level window there, so
 *      the OAuth client receives a normal browser request (with its `code`
 *      query param) and completes the flow.
 */

// Friendly label per scope, shared wording with Settings → Connectors. An
// unrecognised scope falls back to its raw id rather than rendering blank.
const SCOPE_LABEL_KEYS: Record<string, string> = {
  'market:read': 'connectorsScopeMarketRead',
  'market:write': 'connectorsScopeMarketWrite',
  'sellorder:read': 'connectorsScopeSellOrderRead',
  'sellorder:write': 'connectorsScopeSellOrderWrite',
  'wechat:read': 'connectorsScopeWechatRead',
  'wechat:write': 'connectorsScopeWechatWrite',
  'fleet:read': 'connectorsScopeFleetRead',
  'pool:write': 'connectorsScopePoolWrite',
  'fbchat:write': 'connectorsScopeFbChatWrite',
};

type Pending = {
  clientId: string;
  clientName: string;
  redirectUri: string;
  // Optional: a backend older than the SPA doesn't send them.
  redirectHost?: string | null;
  selfRegistered?: boolean;
  scopes: string[];
  codeChallenge: string;
  state: string | null;
};

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; pending: Pending }
  | { kind: 'error'; message: string }
  | { kind: 'approving' }
  | { kind: 'denying' }
  | { kind: 'approved'; clientName: string };

function readReqParam(): string | null {
  if (typeof window === 'undefined') return null;
  const q = new URLSearchParams(window.location.search);
  const r = q.get('req');
  return r && r.length > 0 ? r : null;
}

export function Authorize() {
  const { t } = useT();
  const [state, setState] = useState<State>({ kind: 'loading' });
  // Which of the requested scopes the user is actually granting. Starts as
  // everything requested, so approving without touching anything behaves the
  // way it always did.
  const [granted, setGranted] = useState<string[]>([]);
  const req = readReqParam();

  const toggleScope = (scope: string) =>
    setGranted(prev => prev.includes(scope) ? prev.filter(s => s !== scope) : [...prev, scope]);

  useEffect(() => {
    if (!req) {
      setState({ kind: 'error', message: t('oauthConsentMissingReq') });
      return;
    }
    let alive = true;
    (async () => {
      try {
        const res = await rawFetch('GET', `/oauth/authorize/pending/${encodeURIComponent(req)}`);
        if (!res.ok) {
          const text = await res.text();
          if (!alive) return;
          setState({ kind: 'error', message: responseReason(safeJson(text)) });
          return;
        }
        const pending = (await res.json()) as Pending;
        if (!alive) return;
        setGranted(pending.scopes);
        setState({ kind: 'ready', pending });
      } catch (e) {
        if (!alive) return;
        const msg = e instanceof ApiError ? e.message : (e instanceof Error ? e.message : String(e));
        setState({ kind: 'error', message: msg });
      }
    })();
    return () => { alive = false; };
    // Once per request: `t` is a new function every render, and re-running
    // would re-tick every requested scope over the user's unticking.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req]);

  async function approve() {
    if (state.kind !== 'ready' || !req) return;
    const clientName = state.pending.clientName;
    setState({ kind: 'approving' });
    try {
      const res = await rawFetch('POST', '/oauth/authorize/consent', { req, scopes: granted }, {
        Accept: 'application/json',
      });
      if (res.ok) {
        const body = (await res.json()) as { redirectUri?: string };
        if (body.redirectUri) {
          setState({ kind: 'approved', clientName });
          window.location.href = body.redirectUri;
          return;
        }
        setState({ kind: 'error', message: 'missing redirectUri' });
        return;
      }
      setState({ kind: 'error', message: responseReason(safeJson(await res.text())) });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setState({ kind: 'error', message: msg });
    }
  }

  async function deny() {
    if (state.kind !== 'ready' || !req) return;
    setState({ kind: 'denying' });
    try {
      const res = await rawFetch('POST', '/oauth/authorize/deny', { req }, {
        Accept: 'application/json',
      });
      if (res.ok) {
        const body = (await res.json()) as { redirectUri?: string };
        if (body.redirectUri) {
          window.location.href = body.redirectUri;
          return;
        }
        setState({ kind: 'error', message: 'missing redirectUri' });
        return;
      }
      setState({ kind: 'error', message: responseReason(safeJson(await res.text())) });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setState({ kind: 'error', message: msg });
    }
  }

  return (
    <div className="login-shell" style={{ position: 'relative' }}>
      <div className="login-card" style={{ maxWidth: 460 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 22 }}>
          <div className="brand-mark" style={{ width: 40, height: 40, fontSize: 16 }}>RS</div>
          <div>
            <div style={{ fontWeight: 600, letterSpacing: '-0.01em' }}>{t('appBrand')}</div>
            <div style={{ fontSize: 12, color: 'var(--fg-subtle)' }}>{t('oauthConsentOverline')}</div>
          </div>
        </div>

        {state.kind === 'loading' && (
          <div style={{ fontSize: 13, color: 'var(--fg-subtle)' }}>{t('oauthConsentLoading')}</div>
        )}

        {state.kind === 'error' && (
          <>
            <h1 style={{ fontSize: 20, margin: '0 0 4px', letterSpacing: '-0.02em' }}>
              {t('oauthConsentErrorTitle')}
            </h1>
            <p style={{ fontSize: 13, color: 'var(--fg-subtle)', margin: '0 0 18px' }}>
              {state.message}
            </p>
          </>
        )}

        {(state.kind === 'ready' || state.kind === 'approving' || state.kind === 'denying') && (
          <>
            <h1 style={{ fontSize: 20, margin: '0 0 4px', letterSpacing: '-0.02em' }}>
              {t('oauthConsentTitle', { client: state.kind === 'ready' ? state.pending.clientName : '' })}
            </h1>
            <p style={{ fontSize: 13, color: 'var(--fg-subtle)', margin: '0 0 18px' }}>
              {t('oauthConsentSub')}
            </p>
            {/* The name above is whatever the app registered with; where the
                approval is sent, and who made the app, are what can be checked. */}
            {state.kind === 'ready' && state.pending.redirectHost && (
              <p style={{ fontSize: 13, margin: '0 0 10px' }}>
                {t('oauthConsentSendsToPre')}<strong>{state.pending.redirectHost}</strong>{t('oauthConsentSendsToPost')}
              </p>
            )}
            {state.kind === 'ready' && state.pending.selfRegistered && (
              <p className="chip warn" style={{ fontSize: 12, margin: '0 0 14px', display: 'inline-block' }}>
                {t('oauthConsentUnverified')}
              </p>
            )}

            <div className="card" style={{ padding: 14, marginBottom: 14, background: 'var(--bg-elev)', borderRadius: 10 }}>
              <div style={{ fontSize: 12, color: 'var(--fg-subtle)', marginBottom: 6 }}>
                {t('oauthConsentScopesLabel')}
              </div>
              <ul style={{ margin: 0, paddingLeft: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 8 }}>
                {state.kind === 'ready' && state.pending.scopes.length === 0 && (
                  <li style={{ fontSize: 13, color: 'var(--fg-subtle)' }}>{t('oauthConsentScopesNone')}</li>
                )}
                {state.kind === 'ready' && state.pending.scopes.map((s) => (
                  <li key={s}>
                    <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={granted.includes(s)}
                        onChange={() => toggleScope(s)}
                        style={{ marginTop: 2 }}
                      />
                      <span>
                        {SCOPE_LABEL_KEYS[s] ? t(SCOPE_LABEL_KEYS[s]) : s}
                        {/* Everything the scope opens, not just its headline:
                            a label alone hid half of what was being granted. */}
                        {SCOPE_LABEL_KEYS[s] && (
                          <span style={{ display: 'block', fontSize: 12, lineHeight: 1.45, color: 'var(--fg-muted)', marginTop: 2 }}>
                            {t(`${SCOPE_LABEL_KEYS[s]}Detail`)}
                          </span>
                        )}
                        <code style={{ display: 'block', fontFamily: 'var(--mono, monospace)', fontSize: 11, color: 'var(--fg-subtle)', marginTop: 2 }}>
                          {s}
                        </code>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              {state.kind === 'ready' && state.pending.scopes.length > 0 && granted.length === 0 && (
                <div style={{ fontSize: 12, color: 'var(--fg-subtle)', marginTop: 10 }}>
                  {t('oauthConsentScopesNoneChosen')}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn"
                onClick={deny}
                disabled={state.kind !== 'ready'}
                style={{ flex: 1 }}
              >
                {state.kind === 'denying' ? t('oauthConsentDenying') : t('oauthConsentDeny')}
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={approve}
                // Nothing ticked is a deny, not an approve — the backend would
                // reject the empty grant anyway.
                disabled={state.kind !== 'ready' || granted.length === 0}
                style={{ flex: 1 }}
              >
                {state.kind === 'approving' ? t('oauthConsentApproving') : t('oauthConsentApprove')}
              </button>
            </div>
          </>
        )}

        {state.kind === 'approved' && (
          <>
            <h1 style={{ fontSize: 20, margin: '0 0 4px', letterSpacing: '-0.02em' }}>
              {t('oauthConsentApprovedTitle')}
            </h1>
            <p style={{ fontSize: 13, color: 'var(--fg-subtle)', margin: '0 0 18px' }}>
              {t('oauthConsentApprovedSub', { client: state.clientName })}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
