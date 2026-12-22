import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { SHELL_PATHS } from './shellPaths';
import {
  navigateWechatDay,
  accountingEntryPath, afterSalesCasePath, ebayListingPath, matchEbayListing, afterSalesNewPath, FLEET_TABS, fleetRedirect, fleetTabPath, matchFleetTab, fleetWorkerPath, hrefFor, matchFleetWorker, matchPoCheck, matchPurchaseOrder, matchSellOrderPack, matchWebsiteLead, websiteLeadPath, navigate, navigateBack, onLinkClick,
  knownDesktopView, parseShippingRoute, paymentPath, transactionPath, pathToDesktopView, pathToMobileView, poCheckPath, poLinePath, readPath, readPoLineQuery, readSafeNext,
  replaceRoute, sellOrderPackPath, splitHash, fbChatTabPath, fbChatThreadPath, matchFbChatRoute,
  DESKTOP_VIEW_TO_PATH, MOBILE_VIEW_TO_PATH, type LinkClick,
} from './route';

// The PWA's shortcuts and the share-target landing are real document paths.
// Read as `/`, every one of them landed on the dashboard.
describe('real-path launches', () => {
  afterEach(() => { delete (globalThis as { window?: unknown }).window; });
  const at = (pathname: string, hash = '') => {
    (globalThis as { window?: unknown }).window = { location: { hash, pathname, search: '' } };
  };

  it('reads a manifest shortcut or the share landing as the route it names', () => {
    at('/inventory'); expect(readPath()).toBe('/inventory');
    at('/sell-orders'); expect(readPath()).toBe('/sell-orders');
    at('/submit'); expect(readPath()).toBe('/submit');
    at('/share-target'); expect(readPath()).toBe('/share-target');
  });

  it('reads a page typed without the hash as that page', () => {
    at('/analysis'); expect(readPath()).toBe('/analysis');
    at('/settings'); expect(readPath()).toBe('/settings');
    // Every page root the sidebar links to is one, on both shells.
    for (const p of [...Object.values(DESKTOP_VIEW_TO_PATH), ...Object.values(MOBILE_VIEW_TO_PATH)]) {
      if (p !== '/') expect(SHELL_PATHS).toContain(p);
    }
  });

  it('reads an unknown real path as itself, so it is not found, and the hash first', () => {
    at('/vnc/homelab-1'); expect(readPath()).toBe('/vnc/homelab-1');
    expect(knownDesktopView('/vnc/homelab-1')).toBeNull();
    at('/login'); expect(readPath()).toBe('/');
    at('/inventory', '#/market'); expect(readPath()).toBe('/market');
  });

  it('opens the phone Submit shortcut on Home, where the capture flow starts', () => {
    expect(pathToMobileView('/submit')).toBe('home');
  });
});

describe('Home and Analysis routes', () => {
  it('lands both shells on Home at the root and on any unknown path', () => {
    expect(pathToDesktopView('/')).toBe('home');
    expect(pathToDesktopView('/no-such-page')).toBe('home');
    expect(pathToMobileView('/')).toBe('home');
    expect(pathToMobileView('/no-such-page')).toBe('home');
  });

  it('tells an unknown path apart from Home for whoever needs to', () => {
    expect(knownDesktopView('/')).toBe('home');
    expect(knownDesktopView('/settings')).toBe('settings');
    expect(knownDesktopView('/no-such-page')).toBeNull();
  });

  it('serves the money dashboard as Analysis', () => {
    expect(pathToDesktopView('/analysis')).toBe('analysis');
    expect(pathToMobileView('/analysis')).toBe('analysis');
  });

  it('serves Inventory ▸ Data as a tab, not as a lot id', () => {
    expect(pathToDesktopView('/inventory/data')).toBe('inventorydata');
    expect(pathToDesktopView('/inventory')).toBe('inventory');
    expect(pathToDesktopView('/inventory/3f6bc6ca-a01f-4bd3-af5a-f94cc3591215')).toBe('inventory');
  });

  it('keeps the old Dashboard path working, and sends the removed stock analysis to Inventory ▸ Data', () => {
    expect(pathToDesktopView('/dashboard')).toBe('analysis');
    expect(pathToDesktopView('/inventory/analysis')).toBe('inventorydata');
    expect(pathToDesktopView('/analysis/inventory')).toBe('inventorydata');
    expect(pathToMobileView('/dashboard')).toBe('analysis');
  });
});

describe('box check route', () => {
  it('is its own desktop route under the PO, not a phone screen', () => {
    expect(poCheckPath('PO-1448')).toBe('/purchase-orders/PO-1448/check');
    expect(matchPoCheck('/purchase-orders/PO-1448/check')).toEqual({ id: 'PO-1448' });
    expect(matchPoCheck('/purchase-orders/PO-1448')).toBeNull();
    expect(matchPurchaseOrder('/purchase-orders/PO-1448/check')).toBeNull();
    expect(pathToDesktopView('/purchase-orders/PO-1448/check')).toBe('history');
  });
});

describe('PO product link', () => {
  afterEach(() => { delete (globalThis as { window?: unknown }).window; });

  it('carries the # in the query, so the router still matches the PO', () => {
    expect(poLinePath('PO-1483', 22)).toBe('/purchase-orders/PO-1483?line=22');
    expect(poLinePath('PO-1483', null)).toBe('/purchase-orders/PO-1483');
    expect(matchPurchaseOrder(splitHash(poLinePath('PO-1483', 22)).path))
      .toEqual({ id: 'PO-1483', screen: 'info' });
  });

  it('reads back only a plain number', () => {
    (globalThis as { window?: unknown }).window = { location: { hash: '#/purchase-orders/PO-1483?line=22' } };
    expect(readPoLineQuery()).toBe(22);
    (globalThis as { window?: unknown }).window = { location: { hash: '#/purchase-orders/PO-1483?line=x' } };
    expect(readPoLineQuery()).toBeNull();
    (globalThis as { window?: unknown }).window = { location: { hash: '#/purchase-orders/PO-1483' } };
    expect(readPoLineQuery()).toBeNull();
  });
});

describe('pack mode route', () => {
  it('is a desktop route under the sell order', () => {
    expect(sellOrderPackPath('SO-0042')).toBe('/sell-orders/SO-0042/pack');
    expect(matchSellOrderPack('/sell-orders/SO-0042/pack')).toEqual({ id: 'SO-0042' });
    expect(matchSellOrderPack('/sell-orders/SO-0042')).toBeNull();
    expect(matchSellOrderPack('/sell-orders/SO-0042/edit')).toBeNull();
    expect(pathToDesktopView('/sell-orders/SO-0042/pack')).toBe('sellorders');
  });
});

describe('after-sales routes', () => {
  it('are one desktop view for the list, a case and the new form', () => {
    expect(afterSalesCasePath('AS-1001')).toBe('/after-sales/AS-1001');
    expect(afterSalesNewPath('SO-0042')).toBe('/after-sales/new?order=SO-0042');
    expect(afterSalesNewPath()).toBe('/after-sales/new');
    expect(pathToDesktopView('/after-sales')).toBe('aftersales');
    expect(pathToDesktopView('/after-sales/AS-1001')).toBe('aftersales');
    expect(pathToDesktopView('/after-sales/new')).toBe('aftersales');
  });
});

describe('eBay routes', () => {
  it('are one desktop view for the desk and a listing open on it', () => {
    expect(ebayListingPath('EB-118')).toBe('/ebay/EB-118');
    expect(matchEbayListing('/ebay/EB-118')).toBe('EB-118');
    expect(pathToDesktopView('/ebay')).toBe('ebay');
    expect(pathToDesktopView('/ebay/EB-118')).toBe('ebay');
    expect(knownDesktopView('/ebay/EB-118')).toBe('ebay');
  });

  it('claims no other path under /ebay', () => {
    expect(matchEbayListing('/ebay')).toBeNull();
    expect(matchEbayListing('/ebay/SO-1')).toBeNull();
    expect(matchEbayListing('/ebay/EB-1/x')).toBeNull();
    expect(knownDesktopView('/ebay/settings')).toBeNull();
  });
});

describe('accounting routes', () => {
  it('are one view in each shell for the book and an entry', () => {
    expect(accountingEntryPath('AC-1001')).toBe('/accounting/AC-1001');
    expect(pathToDesktopView('/accounting')).toBe('accounting');
    expect(pathToDesktopView('/accounting/AC-1001')).toBe('accounting');
    expect(pathToMobileView('/accounting')).toBe('accounting');
    expect(pathToMobileView('/accounting/AC-1001')).toBe('accounting');
  });
});

describe('parseShippingRoute', () => {
  it('parses the dashboard and the add-label routes', () => {
    expect(parseShippingRoute('/shipping')).toEqual({ kind: 'dashboard' });
    expect(parseShippingRoute('/shipping/add')).toEqual({ kind: 'addLabel' });
  });

  it('returns null off the shipping tree', () => {
    expect(parseShippingRoute('/purchase-orders/PO-1372')).toBeNull();
    expect(parseShippingRoute('/shipping/PO-1372')).toBeNull();
  });

  it('keeps every shipping shape on the shipping view', () => {
    for (const p of ['/shipping', '/shipping/add']) {
      expect(pathToDesktopView(p)).toBe('shipping');
    }
  });

  // Internal transactions is a tab under Payments — its own view, so the page
  // renders, but the sidebar keeps Payments lit.
  it('separates the internal-transactions tab from the payments list', () => {
    expect(pathToDesktopView('/payments')).toBe('payments');
    expect(pathToDesktopView('/payments/internal')).toBe('internaltx');
    // A PO's deep link is the payments list, focused — same view, same sidebar.
    expect(pathToDesktopView('/payments/po/PO-1372')).toBe('payments');
    expect(pathToDesktopView('/payments/so/SO-4089')).toBe('payments');
    // One payment's own link, and the payment holding one transaction.
    expect(paymentPath(42)).toBe('/payments/pay/PAY-42');
    expect(pathToDesktopView(paymentPath(42))).toBe('payments');
    expect(transactionPath(7)).toBe('/payments/tx/TX-7');
    expect(pathToDesktopView(transactionPath(7))).toBe('payments');
  });

  // A client is a shareable link, so the detail path has to resolve too.
  it('maps /clients and a deep link to one client', () => {
    expect(pathToDesktopView('/clients')).toBe('clients');
    expect(pathToDesktopView('/clients/2f1c0b7e-0000-4000-8000-000000000000')).toBe('clients');
  });

  it('maps Leads ▸ Facebook, its tabs and one open chat', () => {
    expect(pathToDesktopView('/leads/facebook')).toBe('leadsFacebook');
    expect(matchFbChatRoute(fbChatTabPath('chats'))).toEqual({ tab: 'chats', threadId: null });
    expect(matchFbChatRoute(fbChatTabPath('accounts'))).toEqual({ tab: 'accounts', threadId: null });
    expect(matchFbChatRoute(fbChatTabPath('settings'))).toEqual({ tab: 'settings', threadId: null });
    expect(matchFbChatRoute(fbChatThreadPath(42))).toEqual({ tab: 'chats', threadId: 42 });
    expect(pathToDesktopView(fbChatThreadPath(42))).toBe('leadsFacebook');
    expect(matchFbChatRoute('/leads/facebook/chat/abc')).toBeNull();
    expect(matchFbChatRoute('/leads/facebook/chat/0')).toBeNull();
    expect(matchFbChatRoute('/leads/facebook/nope')).toBeNull();
  });

  it('maps Leads ▸ Website and one lead, by the old paths too', () => {
    expect(pathToDesktopView('/leads/website')).toBe('websubmissions');
    expect(pathToDesktopView(websiteLeadPath('WS-1001'))).toBe('websubmissions');
    expect(pathToDesktopView('/web-submissions')).toBe('websubmissions');
    expect(pathToDesktopView('/web-submissions/WS-1001')).toBe('websubmissions');
    expect(matchWebsiteLead('/leads/website/WS-1001')).toEqual({ id: 'WS-1001' });
    expect(matchWebsiteLead('/web-submissions/WS-1001')).toEqual({ id: 'WS-1001' });
    expect(matchWebsiteLead('/leads/website')).toBeNull();
  });
});

// `next` comes back from the backend's /oauth/authorize bounce and is then fed
// straight to window.location.replace, so anything that escapes the origin here
// is an open redirect on the login page.
describe('readSafeNext', () => {
  it('returns a same-origin absolute path', () => {
    expect(readSafeNext('?next=%2Foauth%2Fauthorize%3Freq%3Dabc'))
      .toBe('/oauth/authorize?req=abc');
  });

  it('returns null when absent or empty', () => {
    expect(readSafeNext('')).toBeNull();
    expect(readSafeNext('?foo=1')).toBeNull();
    expect(readSafeNext('?next=')).toBeNull();
  });

  it.each([
    '//evil.com',              // protocol-relative — navigates off-origin
    'https://evil.com',
    'http://evil.com',
    '/\\evil.com',             // backslash form some browsers normalise to //
    'javascript:alert(1)',
    'oauth/authorize',         // relative, not rooted
    // The URL parser drops tab/LF/CR, so each of these resolves to //evil.com.
    '/\t/evil.com',
    '/\n/evil.com',
    '/\r/evil.com',
    // Dot segments collapse in the parser, leaving //evil.com as the pathname.
    '/.//evil.com',
    '/..//evil.com',
    '/%2e//evil.com',
    '/%2E%2E//evil.com',
    '/a/..//evil.com',
  ])('rejects %j', (candidate) => {
    expect(readSafeNext(`?next=${encodeURIComponent(candidate)}`)).toBeNull();
  });

  it('rejects the percent-encoded tab form as it arrives in the address bar', () => {
    expect(readSafeNext('?next=%2F%09%2Fevil.com')).toBeNull();
  });

  it('rejects the dot-segment form as it arrives in the address bar', () => {
    expect(readSafeNext('?next=/.//evil.com')).toBeNull();
  });

  it('still accepts a path whose dot segments resolve on-origin', () => {
    expect(readSafeNext('?next=' + encodeURIComponent('/a/../oauth/authorize?req=x')))
      .toBe('/oauth/authorize?req=x');
  });
});

describe('match', () => {
  it('treats a malformed percent escape as a non-match instead of throwing', () => {
    expect(() => matchPurchaseOrder('/purchase-orders/%E0%A4%A')).not.toThrow();
    expect(matchPurchaseOrder('/purchase-orders/%E0%A4%A')).toBeNull();
    expect(matchPurchaseOrder('/purchase-orders/100%')).toBeNull();
  });

  it('still decodes a well-formed escape', () => {
    expect(matchPurchaseOrder('/purchase-orders/PO%2D1')).toEqual({ id: 'PO-1', screen: 'info' });
  });
});

// A history stack the size of the real one: entries carry their own state, so
// walking back exposes the depth stamp navigate() left on the earlier entry.
function installFakeWindow(entryHash = '') {
  const stack: Array<{ hash: string; state: unknown }> = [{ hash: entryHash, state: null }];
  let i = 0;
  const win = {
    location: {
      get hash() { return stack[i]!.hash; },
      set hash(v: string) {
        stack.length = i + 1;
        stack.push({ hash: v.startsWith('#') ? v : '#' + v, state: null });
        i++;
      },
      replace(v: string) { stack[i] = { hash: v.startsWith('#') ? v : '#' + v, state: null }; },
    },
    history: {
      get state() { return stack[i]!.state; },
      replaceState(s: unknown) { stack[i]!.state = s; },
      back() { if (i > 0) i--; },
    },
  };
  globalThis.window = win as unknown as Window & typeof globalThis;
  return { hash: () => stack[i]!.hash };
}

describe('navigateBack', () => {
  afterEach(() => { delete (globalThis as { window?: unknown }).window; });

  it('returns to the screen the user came from', () => {
    const w = installFakeWindow();
    navigate('/purchase-orders');
    navigate('/purchase-orders/PO-1372');
    navigateBack('/dashboard');
    expect(w.hash()).toBe('#/purchase-orders');
  });

  it('walks back one screen at a time', () => {
    const w = installFakeWindow();
    navigate('/dashboard');
    navigate('/purchase-orders');
    navigate('/purchase-orders/PO-1372');
    navigateBack('/dashboard');
    navigateBack('/dashboard');
    expect(w.hash()).toBe('#/dashboard');
  });

  // A deep-linked order has nothing of ours behind it — going back there would
  // step off the site entirely.
  it('uses the fallback when nothing of ours is behind', () => {
    const w = installFakeWindow('#/purchase-orders/PO-1372');
    navigateBack('/purchase-orders');
    expect(w.hash()).toBe('#/purchase-orders');
  });
});

// A redirect must not leave the page that bounced behind it, or Back lands
// there and bounces forward again.
describe('replaceRoute', () => {
  afterEach(() => { delete (globalThis as { window?: unknown }).window; });

  it('takes the bounced entry\'s place, so Back skips it', () => {
    const w = installFakeWindow();
    navigate('/purchase-orders');
    navigate('/purchase-orders/PO-1/check');
    replaceRoute('/purchase-orders/PO-1');
    expect(w.hash()).toBe('#/purchase-orders/PO-1');
    navigateBack('/dashboard');
    expect(w.hash()).toBe('#/purchase-orders');
  });
});

describe('hrefFor', () => {
  it('writes the hash out so the anchor stays in-app', () => {
    expect(hrefFor('/purchase-orders/PO-1438')).toBe('#/purchase-orders/PO-1438');
    expect(hrefFor('inventory')).toBe('#/inventory');
  });
});

// An anchor routes in place on a plain click and is left to the browser
// otherwise, so ⌘-click / middle-click open a tab the way any link does.
describe('onLinkClick', () => {
  afterEach(() => { delete (globalThis as { window?: unknown }).window; });

  function click(over: Partial<LinkClick> = {}) {
    const calls = { prevented: 0, stopped: 0 };
    const e: LinkClick = {
      button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false,
      defaultPrevented: false,
      preventDefault() { calls.prevented++; },
      stopPropagation() { calls.stopped++; },
      ...over,
    };
    return { e, calls };
  }

  it('routes a plain left-click through navigate()', () => {
    const w = installFakeWindow();
    const { e, calls } = click();
    let sideEffects = 0;
    onLinkClick('/inventory', () => { sideEffects++; })(e);
    expect(w.hash()).toBe('#/inventory');
    expect(calls).toEqual({ prevented: 1, stopped: 1 });
    expect(sideEffects).toBe(1);
  });

  it.each([
    ['meta', { metaKey: true }],
    ['ctrl', { ctrlKey: true }],
    ['shift', { shiftKey: true }],
    ['alt', { altKey: true }],
    ['middle button', { button: 1 }],
    ['already handled', { defaultPrevented: true }],
  ] as const)('leaves a %s click to the browser', (_label, over) => {
    const w = installFakeWindow('#/dashboard');
    const { e, calls } = click(over);
    let sideEffects = 0;
    onLinkClick('/inventory', () => { sideEffects++; })(e);
    expect(w.hash()).toBe('#/dashboard');
    expect(calls).toEqual({ prevented: 0, stopped: 1 });
    expect(sideEffects).toBe(0);
  });
});

// A history that fires hashchange the way a browser does: after the change,
// not inside it (flush() delivers them), with old and new URLs.
function installEventedWindow(entryHash: string) {
  const stack: Array<{ hash: string; state: unknown }> = [{ hash: entryHash, state: null }];
  let i = 0;
  const queue: Array<{ oldURL: string; newURL: string }> = [];
  const url = (hash: string) => 'https://erp.test/' + hash;
  const hashOf = (u: string) => (u.includes('#') ? u.slice(u.indexOf('#')) : '');
  const norm = (v: string) => (v.startsWith('#') ? v : '#' + v);
  const move = (change: () => void) => {
    const before = url(stack[i]!.hash);
    change();
    const after = url(stack[i]!.hash);
    if (before !== after) queue.push({ oldURL: before, newURL: after });
  };
  const win = {
    location: {
      get hash() { return stack[i]!.hash; },
      set hash(v: string) {
        move(() => { stack.length = i + 1; stack.push({ hash: norm(v), state: null }); i++; });
      },
      replace(v: string) { move(() => { stack[i] = { hash: norm(v), state: null }; }); },
    },
    history: {
      get state() { return stack[i]!.state; },
      replaceState(s: unknown, _t: string, u?: string) {
        stack[i]!.state = s;
        if (u) stack[i]!.hash = hashOf(u);
      },
      pushState(s: unknown, _t: string, u: string) {
        stack.length = i + 1;
        stack.push({ hash: hashOf(u), state: s });
        i++;
      },
      back() { move(() => { if (i > 0) i--; }); },
      forward() { move(() => { if (i < stack.length - 1) i++; }); },
      go(delta: number) { move(() => { i = Math.min(stack.length - 1, Math.max(0, i + delta)); }); },
    },
    addEventListener() {},
  };
  globalThis.window = win as unknown as Window & typeof globalThis;
  return { win, queue, hash: () => stack[i]!.hash };
}

describe('leaving unsaved edits', () => {
  // The route module counts its own navigations; a fresh copy per test keeps
  // one test's count out of the next.
  let route: typeof import('./route');
  let w: ReturnType<typeof installEventedWindow>;
  const flush = () => {
    while (w.queue.length) route.onHashChange(w.queue.shift()!);
  };
  beforeEach(async () => {
    vi.resetModules();
    route = await import('./route');
    w = installEventedWindow('#/dashboard');
  });
  afterEach(() => { delete (globalThis as { window?: unknown }).window; });

  function guard(answer: () => Promise<boolean>) {
    const asked: string[] = [];
    route.setLeaveGuard({
      wouldAsk: () => true,
      ask: (p) => { asked.push(p); return answer(); },
    });
    return asked;
  }
  const plainClick = (): LinkClick => ({
    button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false,
    defaultPrevented: false, preventDefault() {}, stopPropagation() {},
  });

  it('asks before a link leaves, and stays on a no', async () => {
    const asked = guard(async () => false);
    let prevented = false;
    route.onLinkClick('/inventory')({ ...plainClick(), preventDefault() { prevented = true; } });
    expect(prevented).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(asked).toEqual(['/inventory']);
    expect(w.hash()).toBe('#/dashboard');
  });

  it('follows the link on a yes', async () => {
    guard(async () => true);
    route.onLinkClick('/inventory')(plainClick());
    await new Promise((r) => setTimeout(r, 0));
    expect(w.hash()).toBe('#/inventory');
  });

  it('never asks for its own navigate(), which follows a save or an answered Cancel', () => {
    const asked = guard(async () => false);
    route.navigate('/purchase-orders');
    flush();
    expect(w.hash()).toBe('#/purchase-orders');
    expect(asked).toEqual([]);
  });

  it('undoes a Back while it asks, asks once, and goes back on a yes', async () => {
    route.navigate('/purchase-orders');
    route.navigate('/purchase-orders/PO-1');
    flush();
    let answer!: (ok: boolean) => void;
    const asked = guard(() => new Promise((r) => { answer = r; }));
    w.win.history.back();
    flush();
    expect(w.hash()).toBe('#/purchase-orders/PO-1');
    // A second Back while the dialog is up is undone without a second dialog.
    w.win.history.back();
    flush();
    expect(w.hash()).toBe('#/purchase-orders/PO-1');
    expect(asked).toEqual(['/purchase-orders']);
    answer(true);
    await new Promise((r) => setTimeout(r, 0));
    flush();
    expect(w.hash()).toBe('#/purchase-orders');
  });

  // A navigate() to the page already shown changes nothing, so it must not
  // leave a pass behind for the user's next Back.
  it('leaves no pass behind for a navigate() that changed nothing', () => {
    route.navigate('/purchase-orders');
    flush();
    route.navigate('/purchase-orders');
    const asked = guard(async () => false);
    w.win.history.back();
    flush();
    expect(asked).toEqual(['/dashboard']);
    expect(w.hash()).toBe('#/purchase-orders');
  });

  // A refused Forward used to be undone by pushing the page again after the
  // refused entry, which left that entry behind the page: the next in-app Back
  // landed on it with a pass, and the edits went unasked.
  it('keeps a refused Forward ahead of the page, not behind it', async () => {
    route.navigate('/purchase-orders');
    route.navigate('/inventory');
    flush();
    route.navigateBack('/dashboard');
    flush();
    const asked = guard(async () => false);
    w.win.history.forward();
    flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(w.hash()).toBe('#/purchase-orders');
    w.win.history.forward();
    flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(w.hash()).toBe('#/purchase-orders');
    expect(asked).toEqual(['/inventory', '/inventory']);
    route.navigateBack('/dashboard');
    flush();
    expect(w.hash()).toBe('#/dashboard');
  });

  it('keeps a refused typed address ahead of the page too', async () => {
    route.navigate('/purchase-orders');
    flush();
    const asked = guard(async () => false);
    w.win.location.hash = '#/clients';
    flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(w.hash()).toBe('#/purchase-orders');
    w.win.history.back();
    flush();
    expect(asked).toEqual(['/clients', '/dashboard']);
    expect(w.hash()).toBe('#/purchase-orders');
  });

  it('undoes a Back onto the first entry, and goes there on a yes', async () => {
    route.navigate('/purchase-orders');
    flush();
    let answer!: (ok: boolean) => void;
    const asked = guard(() => new Promise((r) => { answer = r; }));
    w.win.history.back();
    flush();
    expect(w.hash()).toBe('#/purchase-orders');
    expect(asked).toEqual(['/dashboard']);
    answer(true);
    await new Promise((r) => setTimeout(r, 0));
    flush();
    expect(w.hash()).toBe('#/dashboard');
  });

  // The history menu's long-press jumps several entries at once.
  it('steps a refused multi-entry Forward all the way back', async () => {
    route.navigate('/a');
    route.navigate('/b');
    route.navigate('/c');
    flush();
    route.navigateBack('/dashboard');
    flush();
    route.navigateBack('/dashboard');
    flush();
    expect(w.hash()).toBe('#/a');
    const asked = guard(async () => false);
    w.win.history.go(2);
    flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(w.hash()).toBe('#/a');
    // The screen is still /a's: Back asks about what is really behind it.
    w.win.history.back();
    flush();
    expect(asked).toEqual(['/c', '/dashboard']);
    expect(w.hash()).toBe('#/a');
  });

  it('lands on a Forward target with its query on a yes', async () => {
    route.navigate('/purchase-orders');
    route.navigate('/purchase-orders/PO-1?tab=payment');
    flush();
    route.navigateBack('/dashboard');
    flush();
    guard(async () => true);
    w.win.history.forward();
    flush();
    await new Promise((r) => setTimeout(r, 0));
    flush();
    expect(w.hash()).toBe('#/purchase-orders/PO-1?tab=payment');
  });

  // A reload restarts the module's counter while the stack keeps its numbers.
  it('still reads a Back as Back after a reload', async () => {
    route.navigate('/a');
    route.navigate('/b');
    route.navigate('/c');
    flush();
    route.navigateBack('/dashboard');
    flush();
    vi.resetModules();
    route = await import('./route');
    w.win.history.forward();
    flush();
    route.navigate('/e');
    flush();
    const asked = guard(async () => false);
    w.win.history.back();
    flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(asked).toEqual(['/c']);
    expect(w.hash()).toBe('#/e');
  });

  it('lands on the Forward target on a yes', async () => {
    route.navigate('/purchase-orders');
    route.navigate('/inventory');
    flush();
    route.navigateBack('/dashboard');
    flush();
    expect(w.hash()).toBe('#/purchase-orders');
    guard(async () => true);
    w.win.history.forward();
    flush();
    await new Promise((r) => setTimeout(r, 0));
    flush();
    expect(w.hash()).toBe('#/inventory');
  });
});

describe('Facebook pool route', () => {
  it('keeps the Facebook sidebar entry active on the pool', () => {
    expect(pathToDesktopView('/fleet/pool')).toBe('coordinator');
    expect(pathToDesktopView('/fleet')).toBe('coordinator');
  });

  it('routes a worker page under the fleet and round-trips odd ids', () => {
    expect(pathToDesktopView(fleetWorkerPath('denver-1'))).toBe('coordinator');
    expect(matchFleetWorker(fleetWorkerPath('ne 1/x'))).toEqual({ workerId: 'ne 1/x' });
    expect(matchFleetWorker('/fleet/watch/denver-1')).toBeNull();
    expect(matchFleetWorker('/fleet')).toBeNull();
  });
});


describe('fleet tab routes', () => {
  it('keeps the new tabs under the Facebook sidebar entry', () => {
    expect(FLEET_TABS).toEqual(['tasks', 'cities', 'analysis', 'proxies', 'settings']);
    for (const tab of FLEET_TABS) {
      expect(matchFleetTab(fleetTabPath(tab))).toBe(tab);
      expect(pathToDesktopView(fleetTabPath(tab))).toBe('coordinator');
    }
  });
  it('redirects the retired tabs without consuming worker or pool routes', () => {
    for (const [from, to] of [['/fleet/queue', '/fleet/tasks'], ['/fleet/hosts', '/fleet'], ['/fleet/slots', '/fleet']]) {
      expect(fleetRedirect(from)).toBe(to);
      expect(pathToDesktopView(from)).toBe('coordinator');
      expect(matchFleetTab(from)).toBeNull();
    }
    expect(fleetRedirect('/fleet/pool')).toBeNull();
    expect(fleetRedirect('/fleet/worker/hosts')).toBeNull();
  });
});

describe('navigateWechatDay', () => {
  afterEach(() => { delete (globalThis as { window?: unknown }).window; });

  it('keeps the open view when the day changes, and leaves the last day its own', () => {
    const w = installFakeWindow('#/wechat/2026-12-18?view=popular&ddr=ddr4');
    navigateWechatDay('2026-12-17');
    expect(w.hash()).toBe('#/wechat/2026-12-17?view=popular&ddr=ddr4');
    navigateBack('/wechat');
    expect(w.hash()).toBe('#/wechat/2026-12-18?view=popular&ddr=ddr4');
  });

  it('adds no query when the page has none', () => {
    const w = installFakeWindow('#/wechat');
    navigateWechatDay('2026-12-17');
    expect(w.hash()).toBe('#/wechat/2026-12-17');
  });
});
