import { useEffect, useRef, useState } from 'react';
import { Icon, type IconName } from '../components/Icon';
import { PhHeader } from '../components/PhHeader';
import { useCan } from '../lib/access';
import { useT } from '../lib/i18n';
import { useAuth } from '../lib/auth';
import { RolePreviewSelect } from '../components/RolePreviewSelect';
import { api } from '../lib/api';
import { handleFetchError } from '../lib/errorToast';
import { fmtUSD0 } from '../lib/format';
import { profitTone, signedUSD0 } from '../lib/orderPresentation';
import { usePhScrolled } from '../lib/usePhScrolled';
import { useAppVersion } from '../lib/useAppVersion';
import { Skeleton } from '../components/Skeleton';
import type { Warehouse } from '../lib/types';
import { loadWarehouses } from '../lib/warehouses';

// `orders` is the POs they bought; profit and commission count only what has
// sold on a closed sell order. An older backend sends no `orders`.
type Stats = { orders?: number; count: number; profit: number; commission: number };

type Props = {
  onOpenLanguage: () => void;
  onOpenNotifications: () => void;
  onOpenAbout: () => void;
  onOpenSecurity: () => void;
  /** Absent for someone the tour has nothing to teach. */
  onOpenGuide?: () => void;
};

export function Profile({ onOpenLanguage, onOpenNotifications, onOpenAbout, onOpenSecurity, onOpenGuide }: Props) {
  const { t, lang, locale } = useT();
  // The same build the About sheet names, so the two never disagree.
  const build = useAppVersion();
  const { user, logout, setDefaultWarehouse } = useAuth();
  const can = useCan();
  const [stats, setStats] = useState<Stats | null>(null);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrolled = usePhScrolled(scrollRef);

  useEffect(() => {
    let alive = true;
    api.get<{ stats: Stats }>('/api/me').then(r => { if (alive) setStats(r.stats); }).catch(handleFetchError);
    loadWarehouses()
      .then(items => { if (alive) setWarehouses(items); })
      .catch(handleFetchError);
    return () => { alive = false; };
  }, []);

  if (!user) return null;

  type Item = { id: string; icon: IconName; label: string; sub: string; trailing?: JSX.Element; onClick?: () => void };
  const items: Item[] = [
    { id: 'notif', icon: 'bell', label: t('notifications'), sub: t('notificationsSub'), onClick: onOpenNotifications },
    { id: 'sec',   icon: 'lock', label: t('pwMobileItemLabel'), sub: t('pwMobileItemSub'),  onClick: onOpenSecurity },
    {
      id: 'lang',  icon: 'globe', label: t('language'),     sub: lang === 'zh' ? '简体中文' : 'English',
      trailing: (
        <span style={{ fontSize: 12, color: 'var(--fg-subtle)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span className="mono" style={{ fontSize: 11, color: 'var(--accent-strong)', fontWeight: 600 }}>{lang === 'zh' ? 'ZH' : 'EN'}</span>
        </span>
      ),
      onClick: onOpenLanguage,
    },
    {
      id: 'wh', icon: 'warehouse', label: t('defaultWarehouse'), sub: t('defaultWarehouseSub'),
      trailing: (
        <select
          className="select"
          value={user.defaultWarehouseId ?? ''}
          onChange={e => setDefaultWarehouse(e.target.value || null).catch(handleFetchError)}
          style={{ maxWidth: 130, minHeight: 44, fontSize: 12, padding: '6px 8px' }}
        >
          <option value="">{t('defaultWarehouseNone')}</option>
          {warehouses.map(w => (
            <option key={w.id} value={w.id}>{w.short}</option>
          ))}
        </select>
      ),
    },
    ...(onOpenGuide
      ? [{ id: 'guide', icon: 'book' as const, label: t('onbGuidePhone'), sub: t('onbGuidePhoneSub'), onClick: onOpenGuide }]
      : []),
    { id: 'about', icon: 'info', label: t('about'),         sub: t('aboutSub', { v: build ? `v${build.version}` : '…' }), onClick: onOpenAbout },
  ];
  // Managers only: the RolePicker gate shows on login, but a restored session
  // never re-asks — without this row a mobile manager who once picked another
  // role has no way back until their next fresh login.
  if (user.role === 'manager') {
    items.splice(items.length - 1, 0, {
      id: 'role', icon: 'shield', label: t('roleViewLabel'), sub: t('roleViewSub'),
      trailing: <RolePreviewSelect style={{ maxWidth: 130, minHeight: 44, fontSize: 12, padding: '6px 8px' }} />,
    });
  }

  return (
    <>
      <PhHeader title={t('profile')} scrolled={scrolled} />
      <div className="ph-scroll" ref={scrollRef}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '10px 0 16px' }}>
          <div className="avatar xl">{user.initials}</div>
          <div style={{ fontSize: 18, fontWeight: 600, marginTop: 12 }}>{user.name}</div>
          <div style={{ fontSize: 12, color: 'var(--fg-subtle)' }}>{user.email}</div>
        </div>

        {can('orders.view') && <>
          <div className="ph-section-h"><span>{t('lifetimeStats')}</span></div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
            {!stats ? (
              Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="ph-kpi" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <Skeleton width={60} height={10} />
                  <Skeleton width={70} height={18} radius={5} />
                </div>
              ))
            ) : (
              <>
                <div className="ph-kpi"><div className="ph-kpi-label">{t('profStatPos')}</div><div className="ph-kpi-value" style={{ fontSize: 18 }}>{stats.orders ?? '—'}</div></div>
                <div className="ph-kpi"><div className="ph-kpi-label">{t('profStatProfit')}</div><div className="ph-kpi-value" style={{ fontSize: 18, color: `var(--${profitTone(stats.profit)})` }}>{signedUSD0(stats.profit, locale)}</div></div>
                <div className="ph-kpi"><div className="ph-kpi-label">{t('profStatCommission')}</div><div className="ph-kpi-value" style={{ fontSize: 18 }}>{fmtUSD0(stats.commission, locale)}</div></div>
              </>
            )}
          </div>
          <div style={{ fontSize: 11, color: 'var(--fg-subtle)', marginTop: 6, lineHeight: 1.4 }}>{t('profStatsHint')}</div>
        </>}

        <div className="ph-section-h"><span>{t('settings')}</span></div>
        <div className="ph-card" style={{ padding: '4px 0' }}>
          {items.map((it, i, arr) => {
            const body = (
              <>
                <div style={{ width: 32, height: 32, borderRadius: 9, background: 'var(--bg-soft)', display: 'grid', placeItems: 'center', color: 'var(--fg-muted)' }}>
                  <Icon name={it.icon} size={15} />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 500 }}>{it.label}</div>
                  <div style={{ fontSize: 11, color: 'var(--fg-subtle)' }}>{it.sub}</div>
                </div>
                {it.trailing}
                {it.onClick && <Icon name="chevronRight" size={14} style={{ color: 'var(--fg-subtle)' }} />}
              </>
            );
            const style = {
              display: 'flex', alignItems: 'center', gap: 12,
              padding: '12px 14px', width: '100%',
              borderBottom: i < arr.length - 1 ? '1px solid var(--border)' : 'none',
            } as const;
            // A row that opens something is a button, so it is reachable and
            // announced; a row holding its own select is not.
            return it.onClick ? (
              <button
                key={it.id}
                type="button"
                onClick={it.onClick}
                style={{
                  border: 'none', background: 'transparent', ...style,
                  textAlign: 'left', font: 'inherit', color: 'inherit', cursor: 'pointer',
                }}
              >
                {body}
              </button>
            ) : (
              <div key={it.id} style={style}>{body}</div>
            );
          })}
        </div>

        <button onClick={logout} style={{ width: '100%', marginTop: 16, padding: 14, background: 'transparent', border: '1px solid var(--border-strong)', borderRadius: 12, color: 'var(--neg)', fontWeight: 500, fontFamily: 'inherit', fontSize: 14 }}>
          {t('signOut')}
        </button>
      </div>
    </>
  );
}
