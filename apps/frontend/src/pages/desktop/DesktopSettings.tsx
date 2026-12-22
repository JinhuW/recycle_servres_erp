import { lazy, Suspense, useEffect, useState } from 'react';
import { Icon, type IconName } from '../../components/Icon';
import type { AccessKey } from '@recycle-erp/shared';
import { useCan } from '../../lib/access';
import { useT } from '../../lib/i18n';
import { useAppVersion } from '../../lib/useAppVersion';
import { fmtDate } from '../../lib/format';
import { readHashQuery, replaceHashQuery } from '../../lib/route';
// The settings panels + their modals/dialogs/shared primitives were extracted
// verbatim into ./settings/* — pure code-motion, no logic or JSX changes.
// AccountPanel is the section Settings opens on, so it stays in this chunk;
// the rest load when their tab is picked.
import { AccountPanel } from './settings/AccountPanel';

const RolesPanel = lazy(() => import('./settings/RolesPanel').then(m => ({ default: m.RolesPanel })));
const MembersPanel = lazy(() => import('./settings/MembersPanel').then(m => ({ default: m.MembersPanel })));
const WarehousesPanel = lazy(() => import('./settings/WarehousesPanel').then(m => ({ default: m.WarehousesPanel })));
const CustomersPanel = lazy(() => import('./settings/CustomersPanel').then(m => ({ default: m.CustomersPanel })));
const CategoriesPanel = lazy(() => import('./settings/CategoriesPanel').then(m => ({ default: m.CategoriesPanel })));
const AiModelsPanel = lazy(() => import('./settings/AiModelsPanel').then(m => ({ default: m.AiModelsPanel })));
const GeneralPanel = lazy(() => import('./settings/GeneralPanel').then(m => ({ default: m.GeneralPanel })));
const FxRatesPanel = lazy(() => import('../../components/FxRatesPanel').then(m => ({ default: m.FxRatesPanel })));
const EbayPanel = lazy(() => import('./settings/EbayPanel').then(m => ({ default: m.EbayPanel })));
const DesktopSettingsConnectors = lazy(() => import('./DesktopSettingsConnectors').then(m => ({ default: m.DesktopSettingsConnectors })));

// ─── Shell ────────────────────────────────────────────────────────────────────
type SectionId = 'account' | 'members' | 'roles' | 'warehouses' | 'customers' | 'categories' | 'general' | 'ai' | 'fx' | 'ebay' | 'connectors';

// Section labels are looked up via t() at render time — id ↔ tKey is the
// only declarative mapping we need; pluralization / casing belongs to the
// dictionary.
// Everyone reaches Settings for the self-service sections: Account and
// Connectors, the MCP connect page, where a purchaser's OAuth consent yields
// read-only market access. The rest name the access their APIs ask for.
const SECTIONS: { id: SectionId; labelKey: string; subKey: string; icon: IconName; access?: AccessKey }[] = [
  { id: 'account',    labelKey: 'settingsNavAccount',    subKey: 'settingsNavAccountSub',    icon: 'lock' },
  { id: 'members',    labelKey: 'settingsNavMembers',    subKey: 'settingsNavMembersSub',    icon: 'user', access: 'access.manage' },
  { id: 'roles',      labelKey: 'settingsNavRoles',      subKey: 'settingsNavRolesSub',      icon: 'shield', access: 'access.manage' },
  { id: 'warehouses', labelKey: 'settingsNavWarehouses', subKey: 'settingsNavWarehousesSub', icon: 'warehouse', access: 'settings.manage' },
  { id: 'customers',  labelKey: 'settingsNavCustomers',  subKey: 'settingsNavCustomersSub',  icon: 'shield', access: 'settings.manage' },
  { id: 'categories', labelKey: 'settingsNavCategories', subKey: 'settingsNavCategoriesSub', icon: 'box', access: 'settings.manage' },
  { id: 'general',    labelKey: 'settingsNavGeneral',    subKey: 'settingsNavGeneralSub',    icon: 'settings', access: 'settings.manage' },
  { id: 'ai',         labelKey: 'settingsNavAi',         subKey: 'settingsNavAiSub',         icon: 'chip', access: 'settings.manage' },
  { id: 'fx',         labelKey: 'settingsNavFx',         subKey: 'settingsNavFxSub',         icon: 'refresh', access: 'settings.manage' },
  { id: 'ebay',       labelKey: 'settingsNavEbay',       subKey: 'settingsNavEbaySub',       icon: 'tag', access: 'settings.manage' },
  { id: 'connectors', labelKey: 'connectorsTab',         subKey: 'settingsNavConnectorsSub', icon: 'chip' },
];

export function DesktopSettings({ showToast }: { showToast?: (msg: string, kind?: 'success' | 'error') => void }) {
  const { t, locale } = useT();
  const can = useCan();
  const sections = SECTIONS.filter(s => !s.access || can(s.access));
  // `?section=` opens a section directly: the eBay consent comes back to
  // `#/settings?section=ebay`, and the open section stays in the address so
  // a copied link or a reload lands on it.
  const [picked, setSection] = useState<SectionId>(() => {
    const asked = readHashQuery().get('section');
    return sections.find(s => s.id === asked)?.id ?? 'account';
  });
  // The one open may have gone with an access taken away since.
  const section = sections.some(s => s.id === picked) ? picked : 'account';
  useEffect(() => {
    const q = readHashQuery();
    if (section === 'account') q.delete('section'); else q.set('section', section);
    replaceHashQuery(q);
  }, [section]);
  // Without a workspace section to manage, Settings is only about the viewer.
  const selfOnly = sections.every(s => !s.access);
  const build = useAppVersion();

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('settings')}</h1>
          <div className="page-sub">{t(selfOnly ? 'settingsSubSelf' : 'settingsSub')}</div>
        </div>
      </div>

      <div className="settings-shell">
        <nav className="settings-nav" aria-label={t('settingsNavAriaLabel')}>
          {sections.map(s => (
            <button
              key={s.id}
              className={'settings-nav-item ' + (section === s.id ? 'active' : '')}
              onClick={() => setSection(s.id)}
            >
              <span className="settings-nav-icon"><Icon name={s.icon} size={14} /></span>
              <span className="settings-nav-text">
                <span className="settings-nav-label">{t(s.labelKey)}</span>
                <span className="settings-nav-sub">{t(s.subKey)}</span>
              </span>
            </button>
          ))}
          {build && (
            // The sha stays reachable on hover — it's what a deploy check needs
            // and what the date can't tell you.
            <div className="settings-nav-version mono" title={build.commit}>
              v{build.version}
              {build.builtAt && ` · ${fmtDate(build.builtAt, locale)}`}
            </div>
          )}
        </nav>

        <div className="settings-body">
          <Suspense fallback={<div className="settings-panel-loading" />}>
            {section === 'account'    && <AccountPanel    showToast={showToast} />}
            {section === 'members'    && <MembersPanel    showToast={showToast} />}
            {section === 'roles'      && <RolesPanel />}
            {section === 'warehouses' && <WarehousesPanel showToast={showToast} />}
            {section === 'customers'  && <CustomersPanel  showToast={showToast} />}
            {section === 'categories' && <CategoriesPanel />}
            {section === 'general'    && <GeneralPanel showToast={showToast} />}
            {section === 'ai'         && <AiModelsPanel />}
            {section === 'fx'         && <FxRatesPanel />}
            {section === 'ebay'       && <EbayPanel showToast={showToast} />}
            {section === 'connectors' && <DesktopSettingsConnectors />}
          </Suspense>
        </div>
      </div>
    </>
  );
}
