import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { builtInAccess, type AccessKey } from '@recycle-erp/shared';
import type { User } from './lib/types';

// Markup only, no DOM: what each shell draws, mounts and asks for, for a role
// made of accesses. A page that is not in the markup was never mounted, so it
// never fetched.
const { auth, at, asked, page, home } = vi.hoisted(() => ({
  auth: { user: null as User | null, loading: false, pendingRoleChoice: false, logout: () => undefined },
  at: { path: '/' },
  asked: {} as Record<string, boolean>,
  page: (name: string) => () => <div>{`mounted:${name}`}</div>,
  home: { asked: false },
}));
vi.mock('./lib/auth', () => ({ useAuth: () => auth }));
vi.mock('./lib/preferences', () => ({ useSavePreference: () => vi.fn(), usePreference: (_k: string, v: unknown) => [v, vi.fn()] }));
vi.mock('./lib/route', async (real) => ({ ...await real<typeof import('./lib/route')>(), useRoute: () => ({ path: at.path }) }));
vi.mock('./lib/onboarding', async (real) => ({ ...await real<typeof import('./lib/onboarding')>(), useWalkthroughOpen: () => false }));
const count = (key: string) => (on: boolean) => { asked[key] = on; return 0; };
vi.mock('./lib/actions', async (real) => ({ ...await real<typeof import('./lib/actions')>(), useMyActionsCount: count('actions') }));
vi.mock('./lib/redditLeads', async (real) => ({ ...await real<typeof import('./lib/redditLeads')>(), useLeadsAttention: count('reddit') }));
vi.mock('./lib/webSubmissions', async (real) => ({ ...await real<typeof import('./lib/webSubmissions')>(), useWebSubNewCount: count('website') }));
vi.mock('./lib/accounting', async (real) => ({ ...await real<typeof import('./lib/accounting')>(), useAcctReviewCount: count('rmb') }));
vi.mock('./lib/fbChat', async (real) => ({
  ...await real<typeof import('./lib/fbChat')>(), useFbChatSummary: (on: boolean) => { asked.facebook = on; return { unread: 0 }; },
}));
vi.mock('./lib/home', async (real) => ({
  ...await real<typeof import('./lib/home')>(),
  useHomeData: (on = true) => {
    home.asked = on;
    return on ? {
      role: 'purchaser',
      purchaser: {
        stages: { draft: 1, in_transit: 0, reviewing: 0, ready_to_pay: 0, done: 0 }, openPos: { count: 0, items: [] },
        packages: { moving: 0, needs: 0, items: [] }, commission: { owed: 0, owedCount: 0, paidRecent: 0, recentDays: 30 },
        followUps: { due: 1, soon: 0, items: [] },
      },
    } : null;
  },
}));
vi.mock('./pages/Dashboard', () => ({ Dashboard: page('analysis') }));
vi.mock('./pages/Orders', () => ({ Orders: page('orders') }));
vi.mock('./pages/Shipping', () => ({ MobileShipping: page('shipping') }));
vi.mock('./pages/Market', () => ({ Market: page('market') }));
vi.mock('./pages/Inventory', () => ({ Inventory: page('inventory') }));
vi.mock('./pages/Accounting', () => ({ Accounting: page('accounting') }));
vi.mock('./pages/ShareTarget', () => ({ ShareTarget: page('share') }));
vi.stubGlobal('navigator', { language: 'en-US' });
vi.stubGlobal('document', { documentElement: { setAttribute: () => undefined }, body: { classList: { contains: () => false } } });
vi.stubGlobal('window', { location: { hash: '', search: '', pathname: '/' }, matchMedia: () => ({ matches: false }), addEventListener: () => undefined });

const { LangProvider } = await import('./lib/i18n');
const { MobileApp } = await import('./MobileApp');
const { DesktopHome } = await import('./pages/desktop/DesktopHome');
const { DesktopSettings } = await import('./pages/desktop/DesktopSettings');
const { Sidebar } = await import('./components/Sidebar');
const { Topbar } = await import('./components/Topbar');
const { useMayWork } = await import('./lib/access');
const show = (el: JSX.Element) => renderToString(<LangProvider>{el}</LangProvider>).replace(/<!-- -->/g, '');
const phone = (path: string) => { at.path = path; return show(<MobileApp />); };

const base: User = {
  id: 'u1', email: 'a@x.io', name: 'Alex', initials: 'A', role: 'purchaser', team: null, language: 'en',
};
const custom = (...access: AccessKey[]): User => ({ ...base, access, viewAccess: access, roleId: 'acc', roleName: 'Accountant' });
const builtIn = (role: User['role'], ...extra: AccessKey[]): User => {
  const access = [...builtInAccess(role), ...extra];
  return { ...base, role, access, viewAccess: access, roleId: role, roleName: { manager: 'Manager', purchaser: 'Purchaser', ebay: 'eBay operator' }[role] };
};
const PHONE_PAGES: [string, string, AccessKey][] = [
  ['/analysis', 'analysis', 'analysis.view'],
  ['/purchase-orders', 'orders', 'orders.view'],
  ['/shipping', 'shipping', 'orders.view'],
  ['/market', 'market', 'market.view'],
  ['/inventory', 'inventory', 'inventory.view'],
  ['/accounting', 'accounting', 'rmb.view'],
];

beforeEach(() => { for (const k of Object.keys(asked)) delete asked[k]; });

describe('the phone shell', () => {
  it('mounts a page only for its access, and Home in its place otherwise', () => {
    for (const [path, name, key] of PHONE_PAGES) {
      auth.user = custom(key);
      expect(phone(path), path).toContain(`mounted:${name}`);
      for (const other of [custom(), custom('payments.view')]) {
        auth.user = other;
        const html = phone(path);
        expect(html, path).not.toContain('mounted:');
        expect(html, path).toContain('ph-tabbar');
        expect(html, path).toContain('Needs you');
      }
    }
  });

  it('keeps a tab bar on the address of a focused screen it does not hold', () => {
    auth.user = custom('payments.view');
    for (const path of ['/shipping/add', '/accounting/abc', '/purchase-orders/PO-1']) expect(phone(path), path).toContain('ph-tabbar');
  });

  it('takes a shared photo only from someone who can capture', () => {
    auth.user = custom('orders.view');
    expect(phone('/share-target')).toContain('mounted:share');
    auth.user = custom('payments.view');
    expect(phone('/share-target')).toContain('Needs you');
  });

  it('spreads the bar over the tabs left when there is no capture button', () => {
    auth.user = custom('orders.view');
    expect(phone('/')).toContain('center-fab');
    auth.user = custom();
    const html = phone('/');
    expect(html).not.toContain('center-fab');
    expect(html).toContain('grid-template-columns:repeat(2, 1fr)');
  });

  it('shows the eBay notice to anyone with nothing but the eBay desk', () => {
    for (const u of [builtIn('ebay'), custom('ebay.view')]) {
      auth.user = u;
      expect(phone('/')).toContain('eBay is on desktop');
    }
    auth.user = custom('ebay.view', 'market.view');
    expect(phone('/market')).toContain('mounted:market');
  });

  it('keeps the built-in purchaser on every page they open today', () => {
    auth.user = builtIn('purchaser');
    for (const [path, name] of PHONE_PAGES) {
      if (name !== 'accounting') expect(phone(path), path).toContain(`mounted:${name}`);
    }
    expect(phone('/accounting')).not.toContain('mounted:');
  });

  it('shows purchase-order figures on Profile only with purchase orders', () => {
    auth.user = custom('orders.view');
    expect(phone('/profile')).toContain('Lifetime stats');
    auth.user = custom('payments.view');
    expect(phone('/profile')).not.toContain('Lifetime stats');
  });

  it('offers the guide to someone who submits orders', () => {
    auth.user = custom('orders.view');
    expect(phone('/profile')).toContain('Getting started');
    auth.user = custom('payments.view');
    expect(phone('/profile')).not.toContain('Getting started');
  });
});

describe('Home', () => {
  it('leaves out the rows about pages not held, and asks for nothing it would not show', () => {
    auth.user = custom('payments.view');
    for (const html of [phone('/'), show(<DesktopHome />)]) {
      for (const text of ['Scan', 'open purchase orders', 'Analysis', 'Client follow-ups', 'Your numbers', 'Market prices']) {
        expect(html).not.toContain(text);
      }
      expect(home.asked).toBe(false);
    }
  });

  it('says why it is empty', () => {
    auth.user = custom();
    const none = "Your role doesn&#x27;t open any pages yet. Ask a manager for access.";
    expect(show(<DesktopHome />)).toContain(none);
    expect(phone('/')).toContain(none);
    auth.user = custom('payments.view');
    expect(show(<DesktopHome />)).toContain('Your pages are in the menu.');
    expect(phone('/')).toContain('on a computer');
  });

  it('shows the parts that are held', () => {
    auth.user = custom('clients.view');
    const desk = show(<DesktopHome />);
    expect(desk).toContain('Client follow-ups');
    expect(desk).not.toContain('open purchase orders');
    auth.user = custom('market.view', 'inventory.view');
    const html = phone('/');
    expect(html).toContain('Market prices');
    expect(html).toContain('Inventory');
    expect(html).not.toContain('RMB Flow');
  });
});

describe('the sidebar', () => {
  it('counts only for tabs held', () => {
    auth.user = custom('actions.view', 'rmb.view');
    show(<Sidebar view="home" folded={false} onToggleFold={() => undefined} />);
    expect(asked).toEqual({ actions: true, rmb: true, reddit: false, website: false, facebook: false });
    auth.user = builtIn('ebay');
    show(<Sidebar view="ebay" folded={false} onToggleFold={() => undefined} />);
    expect(Object.values(asked)).toEqual([false, false, false, false, false]);
  });

  it('names the member\'s own role, or the one previewed', () => {
    const foot = () => /avatar-role">([^<]*)</.exec(show(<Sidebar view="home" folded={false} onToggleFold={() => undefined} />))?.[1];
    auth.user = custom('payments.view');
    expect(foot()).toBe('Accountant');
    auth.user = { ...builtIn('manager'), preview: { id: 'x', name: 'Warehouse' }, viewAccess: [] };
    expect(foot()).toBe('Warehouse');
    auth.user = builtIn('purchaser');
    expect(foot()).toBe('Purchaser');
    auth.user = builtIn('ebay');
    expect(foot()).toBe('eBay');
  });
});

describe('the top bar', () => {
  it('keeps the built-in workspaces, and calls another role by its name', () => {
    auth.user = builtIn('manager');
    expect(show(<Topbar />)).toContain('Admin workspace');
    auth.user = builtIn('purchaser');
    expect(show(<Topbar />)).toContain('Purchaser workspace');
    auth.user = builtIn('ebay');
    expect(show(<Topbar />)).toMatch(/eBay workspace/);
    auth.user = custom('payments.view');
    const html = show(<Topbar />);
    expect(html).toContain('Accountant');
    expect(html).not.toContain('Purchaser workspace');
    expect(html).not.toContain('data-tour="guide"');
  });
});

describe('Settings', () => {
  const sections = () => [...show(<DesktopSettings />).matchAll(/settings-nav-label">([^<]*)</g)].map(m => m[1]);
  it('keeps Members and Roles behind access.manage and the rest behind settings.manage', () => {
    auth.user = custom();
    expect(sections()).toHaveLength(2);
    auth.user = custom('access.manage');
    expect(sections()).toEqual(['Account', 'Members', 'Roles', 'Connectors']);
    auth.user = custom('settings.manage');
    expect(sections()).toHaveLength(9);
    auth.user = builtIn('manager');
    expect(sections()).toHaveLength(11);
  });
});

describe('useMayWork', () => {
  const Probe = ({ k }: { k: AccessKey }) => <>{useMayWork(k) ? 'yes' : 'no'}</>;
  const may = (k: AccessKey) => show(<Probe k={k} />);
  it('is a Manager, or someone holding a tab that is worked in rather than read', () => {
    auth.user = builtIn('manager');
    expect(may('payments.view')).toBe('yes');
    auth.user = custom('payments.view', 'orders.view');
    expect([may('payments.view'), may('orders.view'), may('clients.view')]).toEqual(['no', 'yes', 'no']);
    auth.user = { ...builtIn('manager'), preview: { id: 'acc', name: 'Accountant' }, viewAccess: ['payments.view'] };
    expect(may('payments.view')).toBe('no');
  });
});
