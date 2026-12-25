// Inventory's "Share catalog": one click copies the public buyer catalog link
// (minted on first use), with nothing to fill in. The caret holds the two ways
// to take a link back: switch it off, or replace it with a new one.
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useT } from '../lib/i18n';
import { Icon } from './Icon';
import { ConfirmDialog } from '../pages/desktop/settings/dialogs';

type Link = { enabled: boolean; token: string };
type Toast = (msg: string, kind?: 'success' | 'error') => void;

export const catalogUrl = (token: string) => `${window.location.origin}/shop/${token}`;

export function ShareCatalogButton({ showToast }: { showToast?: Toast }) {
  const { t } = useT();
  const [link, setLink] = useState<Link | null>(null);
  const [menu, setMenu] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);
  const [busy, setBusy] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setMenu(false); };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [menu]);

  const copy = async (l: Link) => {
    try {
      await navigator.clipboard.writeText(catalogUrl(l.token));
      showToast?.(t('invShareCopied'), 'success');
    } catch {
      showToast?.(t('invShareCopyFailed', { url: catalogUrl(l.token) }), 'error');
    }
  };

  const run = async (fn: () => Promise<Link>, after?: (l: Link) => Promise<void> | void) => {
    setBusy(true);
    try {
      const l = await fn();
      setLink(l);
      await after?.(l);
    } catch (e) {
      showToast?.(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const share = () => run(() => api.get<Link>('/api/catalog-link'), async (l) => {
    if (l.enabled) await copy(l);
    else showToast?.(t('invShareIsOff'), 'error');
  });

  return (
    <div ref={wrap} style={{ position: 'relative', display: 'inline-flex' }}>
      <button className="btn" disabled={busy} onClick={() => { void share(); }} title={t('invShareHint')}
              style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0 }}>
        <Icon name="copy" size={14} /> {t('invShareCatalog')}
      </button>
      <button className="btn" disabled={busy} aria-label={t('invShareMenu')}
              style={{ borderTopLeftRadius: 0, borderBottomLeftRadius: 0, marginLeft: -1, paddingLeft: 6, paddingRight: 6 }}
              onClick={() => {
                if (!menu && !link) void run(() => api.get<Link>('/api/catalog-link'));
                setMenu((m) => !m);
              }}>
        <Icon name="chevronDown" size={12} />
      </button>
      {menu && link && (
        <div className="card" role="menu" style={{
          // Anchored at the split button's left edge: it opens the page's
          // action row, so a right-anchored menu ran off the left of the screen.
          position: 'absolute', top: 'calc(100% + 4px)', left: 0, zIndex: 20, minWidth: 240,
          padding: 6, display: 'flex', flexDirection: 'column', gap: 2, boxShadow: '0 8px 24px rgb(0 0 0 / 0.12)',
        }}>
          <div style={{ fontSize: 12, color: 'var(--fg-subtle)', padding: '4px 8px' }}>
            {link.enabled ? t('invShareIsOn') : t('invShareIsOff')}
          </div>
          {link.enabled && (
            <button className="btn ghost" style={{ justifyContent: 'flex-start' }} role="menuitem"
                    onClick={() => { setMenu(false); window.open(catalogUrl(link.token), '_blank', 'noopener'); }}>
              {t('invShareOpen')}
            </button>
          )}
          <button className="btn ghost" style={{ justifyContent: 'flex-start' }} role="menuitem" disabled={busy}
                  onClick={() => {
                    setMenu(false);
                    void run(() => api.patch<Link>('/api/catalog-link', { enabled: !link.enabled }), (l) => {
                      showToast?.(t(l.enabled ? 'invShareTurnedOn' : 'invShareTurnedOff'), 'success');
                    });
                  }}>
            {t(link.enabled ? 'invShareTurnOff' : 'invShareTurnOn')}
          </button>
          <button className="btn ghost" style={{ justifyContent: 'flex-start' }} role="menuitem" disabled={busy}
                  onClick={() => { setMenu(false); setConfirmNew(true); }}>
            {t('invShareNewLink')}
          </button>
        </div>
      )}
      {confirmNew && (
        <ConfirmDialog
          title={t('invShareNewLink')}
          message={t('invShareNewLinkConfirm')}
          confirmLabel={t('invShareNewLinkGo')}
          danger
          busy={busy}
          onCancel={() => setConfirmNew(false)}
          onConfirm={() => {
            void run(() => api.post<Link>('/api/catalog-link/rotate', {}), async (l) => {
              setConfirmNew(false);
              if (l.enabled) await copy(l);
            });
          }}
        />
      )}
    </div>
  );
}
