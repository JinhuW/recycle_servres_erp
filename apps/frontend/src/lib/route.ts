import { useEffect, useState } from 'react';
import { formatPaymentNo, formatTxnNo, type ActivityArea } from '@recycle-erp/shared';
import { SHELL_PATHS, isShellPath } from './shellPaths';

/**
 * Tiny hash-based router. No external deps. The app's "URL" is the part after
 * `#`, e.g. `#/purchase-orders/SO-1289` → path `/purchase-orders/SO-1289`.
 * Both mobile and desktop shells subscribe to this and react to changes.
 */

// A hash route may carry a query — `#/purchase-orders/PO-1/?tab=payment` — for
// page-local state a link should land on (the open tab). The path is what the
// router matches; the query never reaches it.
export function splitHash(hash: string): { path: string; query: string } {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const q = raw.indexOf('?');
  return q < 0 ? { path: raw, query: '' } : { path: raw.slice(0, q), query: raw.slice(q + 1) };
}

// The real document paths that name a route of ours: the PWA's manifest
// shortcuts (/submit, /inventory, /sell-orders) and the share-target landing
// the service worker redirects to. The app is hash-routed, so a cold load at
// one of these used to read as `/` and land on the dashboard — every shortcut
// and every shared image did. They read as the route they name, and useRoute
// moves them into the hash on first render so what follows builds on `/#/…`.
const LAUNCH_PATHS = new Set(SHELL_PATHS.filter((p) => p !== '/' && p !== '/authorize' && p !== '/login'));

export function readPath(): string {
  if (typeof window === 'undefined') return '/';
  const h = window.location.hash || '';
  if (h.startsWith('#')) return splitHash(h).path || '/';
  // OAuth consent lands on `/authorize?req=…` as a real path, not a hash
  // route — the backend redirects there from `/oauth/authorize`. Fall back to
  // pathname so the SPA can recognise that route on the cold load.
  const p = window.location.pathname || '/';
  if (p === '/authorize') return '/authorize';
  if (LAUNCH_PATHS.has(p)) return p;
  // A path that is no page of ours reads as itself, so the shell says "Page
  // not found" as it does for an unknown hash route. The edge 404s these;
  // a dev server or a stale cache may still hand the shell over.
  return isShellPath(p) ? '/' : p;
}

// Moves a real-path launch into the hash, query included, so a reload lands
// on the same screen and the next navigation has a hash to build on.
export function adoptLaunchPath(): void {
  if (typeof window === 'undefined' || window.location.hash) return;
  const p = window.location.pathname || '/';
  if (!LAUNCH_PATHS.has(p)) return;
  window.history.replaceState(window.history.state, '', '/#' + p + window.location.search);
}

// How many entries this app has pushed, stamped onto each one. A back button
// can then step through the real browser history (which restores the previous
// screen's scroll position) when there is an entry of ours behind it, and fall
// back to a path when there isn't — an order opened from a shared link or a
// cold load has nothing behind it but the site the user came from.
function historyDepth(): number {
  const s = window.history.state as { erpDepth?: number } | null;
  return typeof s?.erpDepth === 'number' ? s.erpDepth : 0;
}

// Each entry the app shows or leaves also carries a sequence number, handed out
// in the order entries are made, so it rises along the history stack. The entry
// a hash change lands on against the one on screen tells Back from Forward; an
// entry with none is one the browser has just added ahead of the screen (a
// typed address, a plain link).
let lastSeq = 0;

function seqOf(state: unknown): number | null {
  const s = (state as { erpSeq?: number } | null)?.erpSeq;
  return typeof s === 'number' ? s : null;
}

// A reload restarts the counter while the stack keeps its numbers; catching up
// on every entry seen keeps a new one from repeating an old one's.
function catchUpSeq(): void {
  lastSeq = Math.max(lastSeq, seqOf(window.history.state) ?? 0);
}

function stampSeq(): void {
  catchUpSeq();
  if (seqOf(window.history.state) !== null) return;
  window.history.replaceState({ ...(window.history.state ?? {}), erpSeq: ++lastSeq }, '');
}

// Leaving a screen with unsaved edits asks first. The check is installed by
// lib/unsavedGuard, so routing knows nothing about edits; with none installed
// every navigation goes through. `wouldAsk` answers synchronously, because a
// Back already under way has to be undone before the dialog opens.
export type LeaveGuard = {
  wouldAsk(nextPath: string): boolean;
  ask(nextPath: string): Promise<boolean>;
};
let leaveGuard: LeaveGuard | null = null;

export function setLeaveGuard(guard: LeaveGuard | null): void {
  leaveGuard = guard;
}

// Hash changes this module started. They pass the guard: whoever calls
// navigate() has asked already, or has just saved. Counted, not flagged, since
// two can be made before the first one's event arrives.
let selfNavs = 0;

export function navigate(path: string): void {
  const target = path.startsWith('/') ? path : '/' + path;
  // Avoid setting the same hash twice — that would emit a redundant
  // hashchange event and cause downstream effects to fire pointlessly. The
  // path decides: a page that only changed its own query is still that page.
  if (splitHash(window.location.hash).path === splitHash(target).path) return;
  const depth = historyDepth() + 1;
  stampSeq();
  selfNavs++;
  window.location.hash = target;
  // The hash assignment has already pushed the entry, so this stamps the one
  // we just landed on, not the one we left.
  window.history.replaceState({ ...(window.history.state ?? {}), erpDepth: depth, erpSeq: ++lastSeq }, '');
}

/** Like `navigate`, but the new route takes the current history entry's place —
 *  for a redirect, so Back doesn't land on the page that bounced. */
export function replaceRoute(path: string): void {
  const target = path.startsWith('/') ? path : '/' + path;
  if (splitHash(window.location.hash).path === splitHash(target).path) return;
  const depth = historyDepth();
  catchUpSeq();
  const seq = seqOf(window.history.state) ?? ++lastSeq;
  selfNavs++;
  window.location.replace('#' + target);
  // replace() drops the entry's state; keep the depth and place the entry
  // already had.
  window.history.replaceState({ ...(window.history.state ?? {}), erpDepth: depth, erpSeq: seq }, '');
}

/** The current route's query, e.g. `tab=payment`. */
export function readHashQuery(): URLSearchParams {
  if (typeof window === 'undefined') return new URLSearchParams();
  return new URLSearchParams(splitHash(window.location.hash).query);
}

/** Rewrites the route's query in place — no history entry, no hashchange
 *  the shells react to — so page-local state such as the open tab survives a
 *  reload and travels in a copied link. Empty params drop the `?`. */
export function replaceHashQuery(params: URLSearchParams): void {
  const { path } = splitHash(window.location.hash);
  const q = params.toString();
  const next = '#' + path + (q ? '?' + q : '');
  if (next === window.location.hash) return;
  window.history.replaceState(window.history.state, '', next);
}

/** Reads a one-shot query param a link opened the page with (Home's
 *  `?stage=`), and drops it so the page's own state rules from then on. */
export function takeHashParam(name: string): string | null {
  const q = readHashQuery();
  const v = q.get(name);
  if (v === null) return null;
  q.delete(name);
  replaceHashQuery(q);
  return v;
}

/** Back to wherever the user came from, or `fallback` when that's off-site. */
export function navigateBack(fallback: string): void {
  if (historyDepth() > 0) {
    selfNavs++;
    window.history.back();
    return;
  }
  navigate(fallback);
}

// One hashchange listener for the whole app, so a change the guard refuses is
// refused once, before any shell re-renders.
const routeSubscribers = new Set<() => void>();
let listening = false;
// The entry the app is showing, for putting it back when a change is refused.
let shownState: unknown = null;
let askingToLeave = false;
// A refused Forward or typed address being stepped back off: `toSeq` is the
// entry on screen, `then` a target the user has agreed to go to since.
let undo: { toSeq: number; then: string | null } | null = null;

function acceptRoute(): void {
  stampSeq();
  shownState = window.history.state;
  for (const notify of routeSubscribers) notify();
}

/** Exported for tests; the app reaches it through useRoute(). */
export function onHashChange(e: { oldURL: string; newURL: string }): void {
  if (undo) {
    // A Forward can jump several entries; step until the screen's own is back.
    const seq = seqOf(window.history.state);
    if (seq === null || seq > undo.toSeq) {
      window.history.back();
      return;
    }
    const then = undo.then;
    undo = null;
    if (then !== null) navigate(then);
    return;
  }
  if (selfNavs > 0) {
    selfNavs--;
    acceptRoute();
    return;
  }
  // Back, Forward, or a typed address. Undo it while the user is asked, so the
  // address bar and the screen keep agreeing; a second one while the dialog is
  // up is undone without asking again.
  const next = readPath();
  if (!askingToLeave && !leaveGuard?.wouldAsk(next)) {
    acceptRoute();
    return;
  }
  const landedSeq = seqOf(window.history.state);
  const shownSeq = seqOf(shownState);
  // With nothing accepted yet there is no direction to go on; putting the
  // screen's entry back on top is right for Back and harmless otherwise.
  const wentBack = shownSeq === null || (landedSeq !== null && landedSeq < shownSeq);
  if (wentBack) {
    window.history.pushState(shownState, '', e.oldURL);
  } else {
    // Forward or a new entry: step back onto the screen's own entry, so the
    // refused one stays ahead of it. A copy pushed after it (as for Back) left
    // it behind the screen, for the next in-app Back to land on unasked.
    undo = { toSeq: shownSeq, then: null };
    window.history.back();
  }
  if (askingToLeave || !leaveGuard) return;
  askingToLeave = true;
  const hashAt = e.newURL.indexOf('#');
  const target = hashAt < 0 ? '/' : e.newURL.slice(hashAt + 1);
  void leaveGuard.ask(next).then((ok) => {
    askingToLeave = false;
    if (!ok) return;
    if (wentBack) {
      // Back: step onto the real entry, which keeps its scroll position.
      selfNavs++;
      window.history.back();
      return;
    }
    // Forward or a typed address: go where it was headed, once the undo is
    // done if a quick answer beat it.
    if (undo) undo.then = target;
    else navigate(target);
  });
}

/** Runs `notify` on every route change the app accepts, one that moves only the
 *  query included, which useRoute() doesn't re-render for. */
export function subscribeRoute(notify: () => void): () => void {
  if (!listening) {
    listening = true;
    stampSeq();
    shownState = window.history.state;
    window.addEventListener('hashchange', onHashChange);
  }
  routeSubscribers.add(notify);
  return () => { routeSubscribers.delete(notify); };
}

export function useRoute(): { path: string } {
  const [path, setPath] = useState<string>(readPath);
  useEffect(() => {
    adoptLaunchPath();
    return subscribeRoute(() => setPath(readPath()));
  }, []);
  return { path };
}

/**
 * Returns the params object if `template` (e.g. `/purchase-orders/:id`)
 * matches `path`, or null otherwise. Trailing segments in `path` are not
 * allowed unless the template's last segment is a param.
 */
/**
 * The phone shows a PO on two screens: the order itself at
 * `/purchase-orders/:id` and its lines at `/purchase-orders/:id/products`.
 * Both map to the same PO; `matchPurchaseOrder` answers "which PO, which
 * screen" for every shell so the desktop, which has one page, still opens the
 * PO when handed the products link.
 */
export type PoScreen = 'info' | 'products';

export function poProductsPath(id: string): string {
  return '/purchase-orders/' + id + '/products';
}

// A PO opened at one of its products: the page scrolls to the row holding
// that # and flags it. A transfer clone shares its source's #, so the first
// row with it is the one landed on.
export function poLinePath(id: string, no: number | null | undefined): string {
  return '/purchase-orders/' + id + (no != null ? '?line=' + no : '');
}

/** The product # a PO link asked to land on, if any. */
export function readPoLineQuery(): number | null {
  const raw = readHashQuery().get('line');
  return raw && /^\d{1,9}$/.test(raw) ? Number(raw) : null;
}

export function matchPurchaseOrder(path: string): { id: string; screen: PoScreen } | null {
  const info = match('/purchase-orders/:id', path);
  if (info) return { id: info.id!, screen: 'info' };
  const products = match('/purchase-orders/:id/products', path);
  if (products) return { id: products.id!, screen: 'products' };
  return null;
}

// Box check is desktop-only, so it is kept out of PoScreen: the phone never
// has to learn a screen it cannot show.
export function poCheckPath(id: string): string {
  return '/purchase-orders/' + id + '/check';
}

export function matchPoCheck(path: string): { id: string } | null {
  const m = match('/purchase-orders/:id/check', path);
  return m ? { id: m.id! } : null;
}

// Pack mode is desktop-only too — an iPad gets the desktop shell.
export function sellOrderPackPath(id: string): string {
  return '/sell-orders/' + id + '/pack';
}

export function matchSellOrderPack(path: string): { id: string } | null {
  const m = match('/sell-orders/:id/pack', path);
  return m ? { id: m.id! } : null;
}

export function match(template: string, path: string): Record<string, string> | null {
  const t = template.split('/').filter(Boolean);
  const p = path.split('/').filter(Boolean);
  if (t.length !== p.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < t.length; i++) {
    const seg = t[i]!;
    if (seg.startsWith(':')) {
      // A hand-typed or truncated link can carry a stray `%`; that is a
      // non-match, not a URIError thrown through every render.
      try {
        params[seg.slice(1)] = decodeURIComponent(p[i]!);
      } catch {
        return null;
      }
    } else if (seg !== p[i]) {
      return null;
    }
  }
  return params;
}

// Shipping sub-routes. Parsed here (not ad-hoc in the shell) so the two
// shells agree on which paths belong to the Shipping page.
export type ShippingRoute =
  | { kind: 'dashboard' }
  | { kind: 'addLabel' };

export function parseShippingRoute(path: string): ShippingRoute | null {
  if (path === '/shipping') return { kind: 'dashboard' };
  if (path === '/shipping/add') return { kind: 'addLabel' };
  return null;
}

// Desktop view ids ↔ URL paths. Source of truth for the sidebar/router.
export const DESKTOP_VIEW_TO_PATH = {
  home:       '/',
  analysis:   '/analysis',
  actions:    '/actions',
  submit:     '/submit',
  history:    '/purchase-orders',
  shipping:   '/shipping',
  clients:    '/clients',
  market:     '/market',
  inventory:  '/inventory',
  inventorydata: '/inventory/data',
  sellorders: '/sell-orders',
  aftersales: '/after-sales',
  ebay:       '/ebay',
  transfers:  '/transfers',
  websubmissions: '/leads/website',
  activity:   '/activity',
  payments:   '/payments',
  internaltx: '/payments/internal',
  accounting: '/accounting',
  tracker:    '/tracker',
  wechat:     '/wechat',
  coordinator: '/fleet',
  leadsReddit: '/leads/reddit',
  leadsFacebook: '/leads/facebook',
  settings:   '/settings',
} as const;

export type DesktopViewId = keyof typeof DESKTOP_VIEW_TO_PATH;

export function pathToDesktopView(path: string): DesktopViewId {
  return knownDesktopView(path) ?? 'home';
}

/** The view a path names, or null for one no view claims, which the shell lands on Home. */
export function knownDesktopView(path: string): DesktopViewId | null {
  if (path === '/' || path === '/home') return 'home';
  // /dashboard is Analysis's old path, kept for bookmarks and old links.
  if (path === '/analysis' || path === '/dashboard') return 'analysis';
  // The stock analysis page is gone; its two old paths open Inventory ▸ Data,
  // which replaced it. Checked before /inventory/:id, which would read
  // "analysis" as a lot id.
  if (path === '/analysis/inventory' || path === '/inventory/analysis') return 'inventorydata';
  if (path === '/submit') return 'submit';
  if (path === ACTIONS_PATH || path === ACTIONS_ARCHIVE_PATH || matchActionCard(path)) return 'actions';
  if (path === '/purchase-orders' || matchPurchaseOrder(path) || matchPoCheck(path)) return 'history';
  if (parseShippingRoute(path)) return 'shipping';
  if (path === '/clients' || match('/clients/:id', path)) return 'clients';
  if (path === '/market') return 'market';
  // A tab under Inventory; checked first, or `data` would read as a lot's id.
  if (path === '/inventory/data') return 'inventorydata';
  if (path === '/inventory' || match('/inventory/:id', path)) return 'inventory';
  if (path === '/sell-orders' || match('/sell-orders/:id', path) || match('/sell-orders/:id/edit', path)
    || matchSellOrderPack(path)) return 'sellorders';
  if (path === '/after-sales' || match('/after-sales/:id', path)) return 'aftersales';
  if (path === '/ebay' || matchEbayListing(path)) return 'ebay';
  if (path === '/transfers') return 'transfers';
  if (path === '/leads/website' || path === '/web-submissions' || matchWebsiteLead(path)) return 'websubmissions';
  if (path === '/activity') return 'activity';
  // A tab under Payments, like Inventory under Analysis.
  if (path === '/payments/internal') return 'internaltx';
  if (path === '/payments' || match('/payments/po/:id', path) || match('/payments/so/:id', path)
    || match('/payments/pay/:no', path) || match('/payments/tx/:no', path)) return 'payments';
  if (path === '/accounting' || match('/accounting/:id', path)) return 'accounting';
  if (path === '/tracker' || path === '/tracker/workflow' || path === '/tracker/prompts' || path === '/tracker/analytics' || path === '/tracker/seen'
    || path === '/tracker/status' || path === '/tracker/settings') return 'tracker';
  if (path === '/wechat' || matchWechatDay(path)) return 'wechat';
  if (path === '/fleet' || path === '/fleet/pool' || matchFleetTab(path) || fleetRedirect(path) || matchFleetWatch(path) || matchFleetWorker(path)) return 'coordinator';
  if (path === '/leads/reddit' || matchLeadsTab(path)) return 'leadsReddit';
  if (matchFbChatRoute(path)) return 'leadsFacebook';
  if (path === '/settings') return 'settings';
  return null;
}

// The Actions board, its archive, and one card open over the board.
export const ACTIONS_PATH = '/actions';
export const ACTIONS_ARCHIVE_PATH = '/actions/archive';
export const actionPath = (id: string) => `/actions/${encodeURIComponent(id)}`;
export function matchActionCard(path: string): string | null {
  const m = /^\/actions\/(TK-\d+)$/.exec(path);
  return m ? m[1] : null;
}

// An after-sales case's page. `new` is the create form; `?order=SO-…`
// preselects the sell order it is opened from.
export function afterSalesCasePath(id: string): string {
  return `/after-sales/${encodeURIComponent(id)}`;
}

export function afterSalesNewPath(sellOrderId?: string): string {
  return '/after-sales/new' + (sellOrderId ? `?order=${encodeURIComponent(sellOrderId)}` : '');
}

// The eBay desk with one listing open in its side panel.
export function ebayListingPath(id: string): string {
  return `/ebay/${encodeURIComponent(id)}`;
}

export function matchEbayListing(path: string): string | null {
  const m = /^\/ebay\/(EB-\d+)$/.exec(path);
  return m ? m[1] : null;
}

// An Accounting entry: the ledger with that entry open (a drawer on desktop,
// its own screen on the phone).
export function accountingEntryPath(id: string): string {
  return `/accounting/${encodeURIComponent(id)}`;
}

// Review mode for the book: a desktop page of its own, no sidebar.
export const ACCOUNTING_REVIEW_PATH = '/accounting/review';

/** The entry an Accounting path opens. Review mode's path is not an entry —
 *  on the phone, which has no Review mode, it is just the book. */
export function matchAccountingEntry(path: string): string | null {
  if (path === ACCOUNTING_REVIEW_PATH) return null;
  return match('/accounting/:id', path)?.id ?? null;
}

// One report day on Monitors ▸ WeChat; bare /wechat is the newest one.
export function wechatDayPath(date: string): string {
  return `/wechat/${encodeURIComponent(date)}`;
}

/** Another report day, with the open view coming along in the query. */
export function navigateWechatDay(date: string): void {
  const q = readHashQuery().toString();
  navigate(wechatDayPath(date) + (q ? `?${q}` : ''));
}

export function matchWechatDay(path: string): { date: string } | null {
  const m = match('/wechat/:date', path);
  return m && /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? { date: m.date } : null;
}

// Leads ▸ Reddit's tabs beside Pool at /leads/reddit itself. Team and Import
// are the managers'.
export const LEADS_TABS = ['mine', 'network', 'team', 'import'] as const;
export type LeadsTab = (typeof LEADS_TABS)[number];

export function leadsTabPath(tab: LeadsTab | 'pool'): string {
  return tab === 'pool' ? '/leads/reddit' : `/leads/reddit/${tab}`;
}

export function matchLeadsTab(path: string): LeadsTab | null {
  const m = match('/leads/reddit/:tab', path);
  return m && (LEADS_TABS as readonly string[]).includes(m.tab) ? (m.tab as LeadsTab) : null;
}

// Leads ▸ Facebook: Chats at /leads/facebook itself, one open chat under it,
// and the Accounts and Settings tabs beside it.
export const FB_CHAT_TABS = ['chats', 'accounts', 'settings'] as const;
export type FbChatTab = (typeof FB_CHAT_TABS)[number];
export type FbChatRoute = { tab: FbChatTab; threadId: number | null };

export function fbChatTabPath(tab: FbChatTab): string {
  return tab === 'chats' ? '/leads/facebook' : `/leads/facebook/${tab}`;
}

export function fbChatThreadPath(threadId: number): string {
  return `/leads/facebook/chat/${threadId}`;
}

export function matchFbChatRoute(path: string): FbChatRoute | null {
  if (path === '/leads/facebook') return { tab: 'chats', threadId: null };
  if (path === '/leads/facebook/accounts') return { tab: 'accounts', threadId: null };
  if (path === '/leads/facebook/settings') return { tab: 'settings', threadId: null };
  const id = match('/leads/facebook/chat/:id', path)?.id;
  return id && /^[1-9]\d{0,14}$/.test(id) ? { tab: 'chats', threadId: Number(id) } : null;
}

// One lead on Leads ▸ Website. It lived at /web-submissions/:id until it moved
// under Leads; that path keeps resolving for bookmarks and old links.
export function websiteLeadPath(id: string): string {
  return `/leads/website/${encodeURIComponent(id)}`;
}

export function matchWebsiteLead(path: string): { id: string } | null {
  const m = match('/leads/website/:id', path) ?? match('/web-submissions/:id', path);
  return m?.id ? { id: m.id } : null;
}

// The ERP-owned fleet's tabs under Monitors ▸ Facebook beside the Fleet tab
// at /fleet itself: the task belt, the city catalog, the analysis, the
// proxies' health and the accounts each one's IP has carried, and every
// fleet-wide setting (pages/desktop/fleet/*).
export const FLEET_TABS = ['tasks', 'cities', 'analysis', 'proxies', 'settings'] as const;
export type FleetTab = (typeof FLEET_TABS)[number];

export function fleetTabPath(tab: FleetTab): string {
  return `/fleet/${tab}`;
}

export function matchFleetTab(path: string): FleetTab | null {
  const m = match('/fleet/:tab', path);
  return m && (FLEET_TABS as readonly string[]).includes(m.tab) ? (m.tab as FleetTab) : null;
}

// The tabs the fleet page had before its rework, kept as redirects so an old
// bookmark still lands: the queue became Tasks, hosts and slots folded into
// the Fleet tab, and the IPs tab's rows became the proxies' own.
const FLEET_TAB_MOVED: Record<string, string> = {
  '/fleet/queue': '/fleet/tasks', '/fleet/hosts': '/fleet', '/fleet/slots': '/fleet', '/fleet/ips': '/fleet/proxies',
};

/** Where a retired fleet path now lives, or null for any other path. */
export function fleetRedirect(path: string): string | null {
  return FLEET_TAB_MOVED[path] ?? null;
}

// The fleet page's live-browser viewer for one Facebook worker. A sub-route of
// /fleet (same view, same sidebar entry) so the back button returns to the
// fleet with its filters intact.
export function fleetWatchPath(workerId: string): string {
  return `/fleet/watch/${encodeURIComponent(workerId)}`;
}

export function matchFleetWatch(path: string): { workerId: string } | null {
  const m = match('/fleet/watch/:workerId', path);
  return m?.workerId ? { workerId: m.workerId } : null;
}

// One Facebook worker's page: its account, session, cities and the actions
// that change it. The fleet list only shows and folds; every edit lives here.
export function fleetWorkerPath(workerId: string): string {
  return `/fleet/worker/${encodeURIComponent(workerId)}`;
}

export function matchFleetWorker(path: string): { workerId: string } | null {
  const m = match('/fleet/worker/:workerId', path);
  return m?.workerId ? { workerId: m.workerId } : null;
}

// The Payments page focused on one PO's linked payments. A path for
// navigate(); the page reads the id back with match('/payments/po/:id').
// With a transaction id the page opens that row instead of the first.
export function paymentsForOrderPath(orderId: string, txnId?: string): string {
  const base = `/payments/po/${encodeURIComponent(orderId)}`;
  return txnId ? `${base}?txn=${encodeURIComponent(txnId)}` : base;
}

// The Accounting book filtered to one PO's entries of one kind, all dates.
// The page reads both back with takeHashParam.
export function accountingForOrderPath(orderId: string, kind: 'purchase' | 'commission'): string {
  return `/accounting?po=${encodeURIComponent(orderId)}&kind=${kind}`;
}

// One payment's own address: the page pinned to it, read back with
// match('/payments/pay/:no'). A number folded into another payment opens that.
export function paymentPath(paymentNo: number): string {
  return `/payments/pay/${formatPaymentNo(paymentNo)}`;
}

// The payment holding one transaction, read back with match('/payments/tx/:no').
export function transactionPath(txnNo: number): string {
  return `/payments/tx/${formatTxnNo(txnNo)}`;
}

// The same page pinned to a sell order's payments, read back with
// match('/payments/so/:id').
export function paymentsForSellOrderPath(sellOrderId: string, txnId?: string): string {
  const base = `/payments/so/${encodeURIComponent(sellOrderId)}`;
  return txnId ? `${base}?txn=${encodeURIComponent(txnId)}` : base;
}

// An in-app anchor's href. Anchors — unlike navigate() — need the `#` written
// out: a bare `/purchase-orders/<id>` is a real navigation, and the index.html
// served back has no hash, so the shell resolves it to the dashboard instead
// of the record.
export function hrefFor(path: string): string {
  return '#' + (path.startsWith('/') ? path : '/' + path);
}

// Structural, so this module stays free of React types.
export type LinkClick = {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
  preventDefault(): void;
  stopPropagation(): void;
};

// Click handler for an in-app anchor. A plain left-click routes through
// navigate() so the back-button depth stamp stays right; ⌘/ctrl/shift/alt or
// a non-left button is left to the browser, which opens the tab or window
// like it would for any link. Propagation stops either way — a link inside a
// clickable row must never also toggle the row. `onNavigate` is for in-page
// side effects (closing a sheet) that must not run when the link opens
// elsewhere.
export function onLinkClick(path: string, onNavigate?: () => void): (e: LinkClick) => void {
  return (e) => {
    e.stopPropagation();
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    // Before anything async, or the anchor's own href navigates as well.
    e.preventDefault();
    const go = () => {
      onNavigate?.();
      navigate(path);
    };
    if (!leaveGuard?.wouldAsk(path)) {
      go();
      return;
    }
    void leaveGuard.ask(path).then((ok) => { if (ok) go(); });
  };
}

// Deep link from an activity row back to the record it describes.
// Null when the event has no target to open.
export function activityRecordHref(area: ActivityArea, targetRef: string | null): string | null {
  if (area === 'price') return hrefFor('/market');
  if (!targetRef) return null;
  if (area === 'acct') return hrefFor(accountingEntryPath(targetRef));
  const base = area === 'po' ? '/purchase-orders/' : area === 'so' ? '/sell-orders/' : '/inventory/';
  return hrefFor(base + encodeURIComponent(targetRef));
}

// OAuth consent screen — a real-path route (not hash) because the backend
// redirects to it from `/oauth/authorize`. Kept off DESKTOP_VIEW_TO_PATH so
// it stays out of the sidebar and the DesktopView discriminant.
export function isAuthorizePath(path: string): boolean {
  return path === '/authorize';
}

// Post-login continuation for the OAuth bounce: `/oauth/authorize` sends an
// unauthenticated (or expired) caller to `/login?next=…`, and without
// something reading `next` back the user lands on the dashboard and the
// connector's popup waits forever.
//
// Only same-origin absolute paths are honoured, so an attacker-supplied `next`
// can't turn the login page into an open redirect. `//host` and `/\host` are
// protocol-relative forms that navigate off-origin. Prefix checks alone are
// not enough: the URL parser drops tab, CR and LF anywhere in the string, so
// `/\t/evil.com` passes a `//` test and still lands on //evil.com. Control
// characters and backslashes are refused outright, and the survivor is
// resolved against a placeholder origin and must still be on it — the
// returned path is the parser's reading, not the raw input. That reading is
// checked again: dot segments collapse, so `/.//evil.com` and `/%2e//evil.com`
// pass the raw test and normalise to `//evil.com`.
const UNSAFE_NEXT_CHARS = /[\x00-\x1f\\]/;
const NEXT_BASE_ORIGIN = 'https://erp.invalid';

export function readSafeNext(search: string): string | null {
  const raw = new URLSearchParams(search).get('next');
  if (!raw) return null;
  if (UNSAFE_NEXT_CHARS.test(raw)) return null;
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  const u = new URL(raw, NEXT_BASE_ORIGIN);
  if (u.origin !== NEXT_BASE_ORIGIN) return null;
  const out = u.pathname + u.search + u.hash;
  if (!out.startsWith('/') || out.startsWith('//') || out.startsWith('/\\')) return null;
  return out;
}

// Mobile view ids ↔ URL paths.
export const MOBILE_VIEW_TO_PATH = {
  home:      '/',
  analysis:  '/analysis',
  history:   '/purchase-orders',
  shipping:  '/shipping',
  market:    '/market',
  inventory: '/inventory',
  accounting: '/accounting',
  me:        '/profile',
} as const;

export type MobileViewId = keyof typeof MOBILE_VIEW_TO_PATH;

export function pathToMobileView(path: string): MobileViewId {
  // The Submit shortcut has no screen of its own: the shell opens the capture
  // flow on it and lands on Home.
  if (path === '/' || path === '/home' || path === '/submit') return 'home';
  if (path === '/analysis' || path === '/dashboard') return 'analysis';
  if (path === '/purchase-orders' || matchPurchaseOrder(path)) return 'history';
  if (parseShippingRoute(path)) return 'shipping';
  if (path === '/market') return 'market';
  if (path === '/inventory') return 'inventory';
  if (path === '/accounting' || match('/accounting/:id', path)) return 'accounting';
  if (path === '/profile') return 'me';
  return 'home';
}
