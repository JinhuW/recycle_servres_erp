import { useState } from 'react';
import { Icon } from '../components/Icon';
import { useT } from '../lib/i18n';
import { useAuth } from '../lib/auth';
import { usePreviewChoices, useSwitchPreview } from '../lib/rolePreview';
import { roleName } from '../lib/roles';

// Post-login gate for managers. The auth row stays role='manager' (the server
// keeps full trust), but a role picked here narrows what the app shows to what
// that role sees. Rendered by DesktopApp / MobileApp when
// useAuth().pendingRoleChoice is true. Reload doesn't re-arm the flag — the
// stored preview governs from then on; users can flip it from Settings →
// Tweaks at any time.
type Props = { variant?: 'desktop' | 'mobile' };

export function RolePicker({ variant = 'mobile' }: Props) {
  const { t } = useT();
  const { user, confirmRoleChoice } = useAuth();
  const choices = usePreviewChoices();
  const switchTo = useSwitchPreview();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = user?.preview?.id ?? null;

  const pick = async (roleId: string | null) => {
    if (roleId === current) { confirmRoleChoice(); return; }
    setBusy(true);
    setFailed(false);
    // Saved, it loads the app afresh, which doesn't ask again.
    try { await switchTo(roleId); }
    catch { setFailed(true); setBusy(false); }
  };

  const options: Array<{
    id: string | null;
    icon: 'shield' | 'user';
    title: string;
    sub: string;
    chip: string;
  }> = [
    {
      id: null,
      icon: 'shield',
      title: t('continueAsManager'),
      sub: t('managerFullAccess'),
      chip: t('role_manager'),
    },
    ...choices.map(r => {
      const name = roleName(t, r);
      return {
        id: r.id,
        icon: 'user' as const,
        title: t('continueAsRole', { name }),
        sub: t(r.id === 'purchaser' ? 'purchaserOwn' : 'rolePreviewSub'),
        chip: name,
      };
    }),
  ];
  const footer = (
    <>
      {failed && <div role="alert" style={{ textAlign: 'center', fontSize: 12.5, color: 'var(--neg)', marginTop: 14 }}>{t('previewStartFailed')}</div>}
      <div style={{ textAlign: 'center', fontSize: 12, color: 'var(--fg-subtle)', marginTop: 18 }}>
        {t('rolePickerHint')}
        {current && <div style={{ marginTop: 6 }}>{t('rolePickerMore')}</div>}
      </div>
    </>
  );

  return variant === 'desktop' ? renderDesktop() : renderMobile();

  function renderDesktop() {
    return (
      <div className="login-shell" style={{ position: 'relative' }}>
        <div className="login-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 22 }}>
            <div className="brand-mark" style={{ width: 40, height: 40, fontSize: 16 }}>RS</div>
            <div>
              <div style={{ fontWeight: 600, letterSpacing: '-0.01em' }}>{t('appBrand')}</div>
              <div style={{ fontSize: 12, color: 'var(--fg-subtle)' }}>{t('inventoryProfit')}</div>
            </div>
          </div>

          <h1 style={{ fontSize: 20, margin: '0 0 4px', letterSpacing: '-0.02em' }}>
            {t('rolePickerTitle', { name: user?.name ?? '' })}
          </h1>
          <p style={{ fontSize: 13, color: 'var(--fg-subtle)', margin: '0 0 18px' }}>
            {t('rolePickerSub')}
          </p>

          <div className="col" style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '50vh', overflowY: 'auto' }}>
            {options.map(o => {
              const active = o.id === current;
              return (
                <button
                  key={o.id ?? 'manager'}
                  disabled={busy}
                  className="card"
                  onClick={() => { void pick(o.id); }}
                  style={{
                    padding: 14, display: 'flex', alignItems: 'center', gap: 12,
                    cursor: 'pointer', textAlign: 'left',
                    background: active ? 'var(--accent-soft, var(--bg-elev))' : 'var(--bg-elev)',
                    borderRadius: 10,
                    border: `1px solid ${active ? 'var(--accent-strong)' : 'var(--border)'}`,
                    fontFamily: 'inherit',
                  }}
                >
                  <div className="avatar lg"><Icon name={o.icon} size={16} /></div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{o.title}</div>
                    <div style={{ fontSize: 12, color: 'var(--fg-subtle)' }}>{o.sub}</div>
                  </div>
                  <span className="chip">
                    <Icon name={o.icon} size={12} />
                    {o.chip}
                  </span>
                </button>
              );
            })}
          </div>

          {footer}
        </div>
      </div>
    );
  }

  function renderMobile() {
    return (
      <div className="phone-app">
        <div className="ph-login-shell" style={{ overflowY: 'auto' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 30 }}>
            <div className="brand-mark" style={{ width: 44, height: 44, fontSize: 18 }}>RS</div>
            <div>
              <div style={{ fontWeight: 600, fontSize: 16 }}>{t('appBrand')}</div>
              <div style={{ fontSize: 12, color: 'var(--fg-subtle)' }}>{t('brandSub')}</div>
            </div>
          </div>

          <h1 style={{ fontSize: 22, margin: '0 0 4px', letterSpacing: '-0.02em', fontWeight: 600 }}>
            {t('rolePickerTitle', { name: user?.name ?? '' })}
          </h1>
          <p style={{ fontSize: 13, color: 'var(--fg-subtle)', margin: '0 0 18px' }}>
            {t('rolePickerSubMobile')}
          </p>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {options.map(o => {
              const active = o.id === current;
              return (
                <button
                  key={o.id ?? 'manager'}
                  disabled={busy}
                  className="ph-cat-card"
                  onClick={() => { void pick(o.id); }}
                  style={{
                    border: `1px solid ${active ? 'var(--accent-strong)' : 'var(--border)'}`,
                    background: active ? 'var(--accent-soft, var(--bg-elev))' : 'var(--bg-elev)',
                  }}
                >
                  <div className="avatar lg"><Icon name={o.icon} size={16} /></div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{o.title}</div>
                    <div style={{ fontSize: 12, color: 'var(--fg-subtle)' }}>{o.sub}</div>
                  </div>
                  <span className="chip">
                    <Icon name={o.icon} size={12} />
                    {o.chip}
                  </span>
                </button>
              );
            })}
          </div>

          {footer}
        </div>
      </div>
    );
  }
}
