import { Icon, type IconName } from './Icon';
import { useT } from '../lib/i18n';
import { useHeld } from '../lib/access';
import { phoneTabs, type PhoneTab } from '../lib/phoneNav';
import { useEffectiveUser } from '../lib/tweaks';
import { MOBILE_VIEW_TO_PATH, hrefFor, onLinkClick } from '../lib/route';

export type View = 'home' | 'analysis' | 'history' | 'submit' | 'shipping' | 'market' | 'inventory' | 'accounting' | 'me';

type Props = {
  view: View;
  onCenterPress: () => void;
};

const TABS: Record<PhoneTab, { tKey: string; icon: IconName }> = {
  home:       { tKey: 'tabHome',            icon: 'dashboard' },
  history:    { tKey: 'tabOrders',          icon: 'history' },
  submit:     { tKey: 'tabCapture',         icon: 'camera' },
  market:     { tKey: 'tabMarket',          icon: 'tag' },
  inventory:  { tKey: 'homeInventoryLink',  icon: 'inventory' },
  accounting: { tKey: 'homeAccountingLink', icon: 'cash' },
  me:         { tKey: 'tabProfile',         icon: 'user' },
};

export function PhTabBar({ view, onCenterPress }: Props) {
  const { t } = useT();
  // Effective, not auth, user: a manager previewing a role gets its bar, the
  // same way the desktop sidebar does.
  const user = useEffectiveUser();
  // Shipping is unlisted for now: a box is handed off from the order itself
  // (the In Transit sheet), so the tab had nothing left to start. The screen
  // still resolves by URL.
  const tabs = phoneTabs(useHeld(), user?.role === 'manager');
  // The stylesheet's five columns keep the capture button where the thumb
  // expects it; a bar without one is spread evenly.
  const columns = tabs.includes('submit') ? undefined : { gridTemplateColumns: `repeat(${tabs.length}, 1fr)` };

  return (
    <div className="ph-tabbar" style={columns}>
      {tabs.map(id => {
        const label = t(TABS[id].tKey);
        const icon = TABS[id].icon;
        // Numbers opens from Home and keeps its tab lit.
        const on = view === id || (id === 'home' && view === 'analysis');
        const cls = 'ph-tab ' + (on ? 'active' : '');
        // A route tab is a real anchor (⌘-click / middle-click open a tab, plain
        // click routes in place); capture is an action, so it stays a button.
        if (id === 'submit') {
          return (
            <button key={id} className={cls + ' center'} onClick={onCenterPress} aria-label={label} data-tour="submit">
              <div className="center-fab"><Icon name={icon} size={22} /></div>
            </button>
          );
        }
        const path = MOBILE_VIEW_TO_PATH[id];
        return (
          <a
            key={id}
            className={cls}
            href={hrefFor(path)}
            onClick={onLinkClick(path)}
            aria-current={on ? 'page' : undefined}
            data-tour={id}
          >
            <Icon name={icon} size={20} />
            <span>{label}</span>
          </a>
        );
      })}
    </div>
  );
}
