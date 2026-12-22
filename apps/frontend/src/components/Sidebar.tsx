import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import { useT } from '../lib/i18n';
import { useAuth } from '../lib/auth';
import { useEffectiveUser } from '../lib/tweaks';
import { shownNav, type ShownLeaf } from '../lib/desktopNav';
import { userRoleName } from '../lib/roles';
import { useCan, useHeld } from '../lib/access';
import { useAcctReviewCount } from '../lib/accounting';
import { useLeadsAttention } from '../lib/redditLeads';
import { refreshActionsCount, useMyActionsCount } from '../lib/actions';
import { useWebSubNewCount } from '../lib/webSubmissions';
import { useFbChatSummary } from '../lib/fbChat';
import { TweaksMenu } from './TweaksPanel';
import { DESKTOP_VIEW_TO_PATH, hrefFor, onLinkClick, type DesktopViewId } from '../lib/route';

export type DesktopView = DesktopViewId;

type Props = {
  view: DesktopView;
  // Folded = the icon rail at any width. Under 900px the rail is forced by
  // CSS and the toggle is hidden, whatever this says.
  folded: boolean;
  onToggleFold: () => void;
};

// Nav items are real anchors so ⌘-click / middle-click open a tab; a plain
// click still routes through navigate() (see onLinkClick).
function NavLink({ view, className, label, icon, current, tour, children }: {
  view: DesktopViewId;
  className: string;
  label: string;
  icon: IconName;
  current?: boolean;
  // The walkthrough's anchor. A parent row targets its first child's view, so
  // it carries it only while folded, when that child isn't drawn.
  tour?: boolean;
  children?: ReactNode;
}) {
  const path = DESKTOP_VIEW_TO_PATH[view];
  return (
    <a
      className={className}
      href={hrefFor(path)}
      onClick={onLinkClick(path)}
      aria-current={current ? 'page' : undefined}
      // The rail hides the label with display:none, which takes it out of
      // the accessibility tree too.
      aria-label={label}
      title={label}
      data-tour={tour ? view : undefined}
    >
      <Icon name={icon} size={15} className="nav-icon" />
      <span>{label}</span>
      {children}
    </a>
  );
}

const COUNT_HINTS: Record<string, string> = {
  leadsReddit: 'rlNavHint', actions: 'actNavHint', websubmissions: 'webSubNavHint', leadsFacebook: 'fbc_navHint',
};
const countHint = (id: string) => COUNT_HINTS[id] ?? 'acctReviewModeHint';

// `count` is live work waiting on the viewer, where the leaf's static badge
// is a mark.
function LeafLink({ item, sub, count }: { item: ShownLeaf; sub?: boolean; count?: number }) {
  const { t } = useT();
  const { leaf, active } = item;
  return (
    <NavLink
      view={leaf.id}
      className={'nav-item' + (sub ? ' nav-sub' : '') + (active ? ' active' : '')}
      label={t(leaf.tKey)}
      icon={leaf.icon}
      current={active}
      tour
    >
      {leaf.badge && <span className="badge">{leaf.badge}</span>}
      {!leaf.badge && !!count && (
        <span className="badge due" title={t(countHint(leaf.id), { n: count })}>{count}</span>
      )}
    </NavLink>
  );
}

export function Sidebar({ view, folded, onToggleFold }: Props) {
  const { t } = useT();
  const { logout } = useAuth();
  const user = useEffectiveUser();
  const held = useHeld();
  const can = useCan();
  // The Accounting entries and questions waiting on the viewer.
  const reviewCount = useAcctReviewCount(can('rmb.view'));
  const leadsCount = useLeadsAttention(can('leads_reddit.view'));
  const hasActions = can('actions.view');
  const actionsCount = useMyActionsCount(hasActions);
  useEffect(() => { if (hasActions) refreshActionsCount(); }, [view, hasActions]);
  const webSubCount = useWebSubNewCount(can('leads_website.view'));
  const fbChatUnread = useFbChatSummary(can('leads_facebook.view')).unread;
  const counts: Partial<Record<string, number>> = {
    accounting: reviewCount, actions: actionsCount, leadsReddit: leadsCount, websubmissions: webSubCount, leadsFacebook: fbChatUnread,
  };
  const countOf = (item: ShownLeaf) => counts[item.leaf.id];
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  if (!user) return null;
  const foldLabel = folded ? t('sidebarExpand') : t('sidebarCollapse');
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark">RS</div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="brand-name">{t('appBrand')}</div>
          <div className="brand-sub">{t('brandSub')}</div>
        </div>
        <button
          type="button"
          className="btn ghost icon sm sidebar-toggle"
          onClick={onToggleFold}
          aria-expanded={!folded}
          aria-label={foldLabel}
          title={foldLabel}
        >
          <Icon name={folded ? 'chevronRight' : 'chevronLeft'} size={14} />
        </button>
      </div>

      {shownNav(held, view).map(group => (
        <div key={group.tKey} className="nav-group">
          <div className="nav-section">{t(group.tKey)}</div>
          {group.items.map(item => {
            if (item.kind === 'leaf') {
              return <LeafLink key={item.leaf.id} item={item} count={countOf(item)} />;
            }
            const label = t(item.parent.tKey);
            // A folded parent carries the count its children would show.
            const folded = item.open ? 0 : item.children.reduce((n, c) => n + (countOf(c) ?? 0), 0);
            // One child's wording would misdescribe a sum across several.
            const due = item.children.filter(c => countOf(c));
            const foldedHint = due.length === 1 ? countHint(due[0].leaf.id) : 'acctReviewModeHint';
            return (
              <Fragment key={item.parent.tKey}>
                {/* Not aria-current: while it is open, the page is one of its
                    children. */}
                <NavLink
                  view={item.target}
                  className={'nav-item nav-parent' + (item.open ? ' open' : '')}
                  label={label}
                  icon={item.parent.icon}
                  tour={!item.open}
                >
                  {!!folded && <span className="badge due" title={t(foldedHint, { n: folded })}>{folded}</span>}
                  <span className="nav-caret">
                    <Icon name={item.open ? 'chevronDown' : 'chevronRight'} size={13} />
                  </span>
                </NavLink>
                {item.open && (
                  <div className="nav-children" role="group" aria-label={label}>
                    {item.children.map(c => <LeafLink key={c.leaf.id} item={c} sub count={countOf(c)} />)}
                  </div>
                )}
              </Fragment>
            );
          })}
        </div>
      ))}

      <div className="sidebar-foot">
        <button
          ref={menuButton}
          type="button"
          className="user-menu-btn"
          onClick={() => setMenuOpen(v => !v)}
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          aria-label={t('userMenuLabel', { name: user.name })}
          title={t('userMenuHint')}
        >
          <span className="avatar">{user.initials}</span>
          <span className="user-menu-text">
            <span className="avatar-name">{user.name}</span>
            <span className="avatar-role">{userRoleName(t, user)}</span>
          </span>
          <Icon name="settings" size={13} className="user-menu-cog" />
        </button>
        <button type="button" className="btn icon sm" onClick={logout} title={t('signOut')} aria-label={t('signOut')}>
          <Icon name="logout" size={14} />
        </button>
        {menuOpen && <TweaksMenu onClose={closeMenu} anchor={menuButton} />}
      </div>
    </aside>
  );
}
