import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './components/Icon';
import { Sidebar, type DesktopView } from './components/Sidebar';
import { Topbar } from './components/Topbar';
import { RolePreviewBanner } from './components/RolePreviewBanner';
import { useAuth } from './lib/auth';
import { useT } from './lib/i18n';
import { usePreference } from './lib/preferences';
import { useEffectiveUser } from './lib/tweaks';
import {
  useRoute, match, matchPurchaseOrder, matchPoCheck, matchSellOrderPack, navigate, parseShippingRoute,
  isAuthorizePath, readSafeNext, replaceRoute, knownDesktopView, ACCOUNTING_REVIEW_PATH,
} from './lib/route';
import { api, ApiError } from './lib/api';
import { showErrorDialog } from './lib/errorToast';
import { ErrorDialog, useErrorDialogQueue } from './components/ErrorDialog';
import { useWalkthroughAutoStart, useWalkthroughOpen } from './lib/onboarding';
import { confirmDiscard } from './lib/unsavedGuard';
import { desktopRoute, isSharePath } from './lib/shownRoute';
import { viewLabelKeys } from './lib/desktopNav';
import { RouteLink } from './components/RouteLink';

// Eager: the landing view, and the two gates a logged-out or freshly-logged-in
// user hits before anything else. Making these lazy would only buy a spinner.
import { DesktopHome } from './pages/desktop/DesktopHome';
import { Login } from './pages/Login';
import { RolePicker } from './pages/RolePicker';
import { FormSkeleton } from './components/Skeleton';

// Every other view is its own chunk — they were ~14k lines of eager imports
// that a user who only opened the dashboard still paid for.
const DesktopOrders = lazy(() => import('./pages/desktop/DesktopOrders').then(m => ({ default: m.DesktopOrders })));
const DesktopEditOrder = lazy(() => import('./pages/desktop/DesktopEditOrder').then(m => ({ default: m.DesktopEditOrder })));
const DesktopInventory = lazy(() => import('./pages/desktop/DesktopInventory').then(m => ({ default: m.DesktopInventory })));
const DesktopInventoryEdit = lazy(() => import('./pages/desktop/DesktopInventoryEdit').then(m => ({ default: m.DesktopInventoryEdit })));
const DesktopDashboard = lazy(() => import('./pages/desktop/DesktopDashboard').then(m => ({ default: m.DesktopDashboard })));
const DesktopInventoryData = lazy(() => import('./pages/desktop/DesktopInventoryData').then(m => ({ default: m.DesktopInventoryData })));
const DesktopMarket = lazy(() => import('./pages/desktop/DesktopMarket').then(m => ({ default: m.DesktopMarket })));
const DesktopSellOrders = lazy(() => import('./pages/desktop/DesktopSellOrders').then(m => ({ default: m.DesktopSellOrders })));
const DesktopEbay = lazy(() => import('./pages/desktop/DesktopEbay').then(m => ({ default: m.DesktopEbay })));
const DesktopAfterSales = lazy(() => import('./pages/desktop/DesktopAfterSales').then(m => ({ default: m.DesktopAfterSales })));
const DesktopTransfers = lazy(() => import('./pages/desktop/DesktopTransfers').then(m => ({ default: m.DesktopTransfers })));
const DesktopWebSubmissions = lazy(() => import('./pages/desktop/DesktopWebSubmissions').then(m => ({ default: m.DesktopWebSubmissions })));
const DesktopActivity = lazy(() => import('./pages/desktop/DesktopActivity').then(m => ({ default: m.DesktopActivity })));
const DesktopPayments = lazy(() => import('./pages/desktop/DesktopPayments').then(m => ({ default: m.DesktopPayments })));
const DesktopInternalTxns = lazy(() => import('./pages/desktop/DesktopInternalTxns').then(m => ({ default: m.DesktopInternalTxns })));
const DesktopAccounting = lazy(() => import('./pages/desktop/DesktopAccounting').then(m => ({ default: m.DesktopAccounting })));
const DesktopAccountingReview = lazy(() => import('./pages/desktop/DesktopAccountingReview').then(m => ({ default: m.DesktopAccountingReview })));
const DesktopSettings = lazy(() => import('./pages/desktop/DesktopSettings').then(m => ({ default: m.DesktopSettings })));
const DesktopTracker = lazy(() => import('./pages/desktop/DesktopTracker').then(m => ({ default: m.DesktopTracker })));
const DesktopWechat = lazy(() => import('./pages/desktop/DesktopWechat').then(m => ({ default: m.DesktopWechat })));
const DesktopActions = lazy(() => import('./pages/desktop/DesktopActions').then(m => ({ default: m.DesktopActions })));
const LeadsReddit = lazy(() => import('./pages/desktop/LeadsReddit').then(m => ({ default: m.LeadsReddit })));
const FbChatsPage = lazy(() => import('./pages/desktop/leads/fbchat/FbChatsPage').then(m => ({ default: m.FbChatsPage })));
const DesktopCoordinator = lazy(() => import('./pages/desktop/DesktopCoordinator').then(m => ({ default: m.DesktopCoordinator })));
const DesktopSubmit = lazy(() => import('./pages/desktop/DesktopSubmit').then(m => ({ default: m.DesktopSubmit })));
const DesktopShipping = lazy(() => import('./pages/desktop/DesktopShipping').then(m => ({ default: m.DesktopShipping })));
const DesktopClients = lazy(() => import('./pages/desktop/DesktopClients').then(m => ({ default: m.DesktopClients })));
const DesktopBoxCheck = lazy(() => import('./pages/desktop/DesktopBoxCheck').then(m => ({ default: m.DesktopBoxCheck })));
const Authorize = lazy(() => import('./pages/Authorize').then(m => ({ default: m.Authorize })));
// Most sessions never open it: only a new purchaser, or a replay from Guide.
const Walkthrough = lazy(() => import('./components/Walkthrough').then(m => ({ default: m.Walkthrough })));

import type { Order } from './lib/types';

type Toast = { msg: string; kind: 'success' | 'error' | 'warn' };

export function DesktopApp() {
  const { loading, user: realUser, pendingRoleChoice } = useAuth();
  const user = useEffectiveUser();
  const { t } = useT();
  const [toast, setToast] = useState<Toast | null>(null);
  const { current: errorDialog, push: pushErrorDialog, dismiss: dismissErrorDialog } = useErrorDialogQueue();
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);
  const [loadingOrderId, setLoadingOrderId] = useState<string | null>(null);
  const [sidebarFolded, setSidebarFolded] = usePreference('sidebar.folded', false);
  // Bumped when the edit page asks to be re-read in place (after a stage
  // move). It keys the page, so the fresh order reseeds every field instead
  // of the page reconciling itself against props it never watched.
  const [orderReloads, setOrderReloads] = useState(0);

  const { path } = useRoute();
  // The page shown: the one asked for, or where someone without its access
  // lands instead. Everything below that mounts or fetches goes by this one.
  const { view: shownView, ordersOpen, landing } = desktopRoute({ user, pendingRoleChoice, path });
  // /inventory/:id opens the edit page; otherwise no item is being edited.
  const editingItemId = shownView === 'inventory' ? (match('/inventory/:id', path)?.id ?? null) : null;
  // Dashboard / add-label — the parser owns the shapes.
  const shippingRoute = parseShippingRoute(path);
  // Box check takes over the whole window — no sidebar, no top bar — and
  // shares the loaded order with the PO page it opens from.
  const boxCheck = shownView === 'history' ? matchPoCheck(path) : null;
  const walkthroughOpen = useWalkthroughOpen();
  useWalkthroughAutoStart(!loading && !!realUser && !pendingRoleChoice && !boxCheck && !isAuthorizePath(path));

  // Sync editingOrder with the URL hash. Loading the app at
  // `#/purchase-orders/<id>` opens that order's edit page; clearing the hash
  // closes it.
  // Moving between the PO page and its box check re-reads the order: each
  // writes lines the other's copy doesn't know about (Confirm line, a count),
  // and the PO page re-sends every line on a stage save.
  const orderRouteKind = useRef<'page' | 'check' | null>(null);
  useEffect(() => {
    const m = ordersOpen ? matchPurchaseOrder(path) ?? boxCheck : null;
    const kind = boxCheck ? 'check' : 'page';
    const kindChanged = orderRouteKind.current !== null && orderRouteKind.current !== kind;
    orderRouteKind.current = m ? kind : null;
    if (!m) {
      // No id in URL → ensure no order is open, and nothing is still loading:
      // leaving mid-fetch skips the `finally` below, which would otherwise
      // leave the list's row spinner on for good.
      if (editingOrder) setEditingOrder(null);
      setLoadingOrderId(null);
      return;
    }
    if (editingOrder?.id === m.id && !kindChanged) return; // already showing the right one
    if (kindChanged) setEditingOrder(null);
    let alive = true;
    setLoadingOrderId(m.id);
    api.get<{ order: Order }>(`/api/orders/${m.id}`)
      .then(r => { if (alive) setEditingOrder(r.order); })
      .catch((err) => {
        // Purchase orders were closed to them meanwhile: they are already off the page.
        if (!alive || (err instanceof ApiError && err.pageLost)) return;
        // Clear the unreachable URL so the failing fetch doesn't re-fire on
        // every re-render, and tell the user why nothing opened. Common case:
        // a manager in role-preview mode follows a link to a PO they don't own.
        navigate('/purchase-orders');
        const status = err instanceof ApiError ? err.status : 0;
        showErrorDialog(t(
          status === 403 ? 'poNoAccess'
          : status === 404 ? 'poNotFound'
          : 'poOpenFailed',
        ));
      })
      .finally(() => { if (alive) setLoadingOrderId(null); });
    return () => {
      alive = false;
      // Superseded mid-fetch: the `finally` above is now a no-op, so the flag
      // is cleared here, unless a newer fetch has already claimed it.
      setLoadingOrderId(cur => (cur === m.id ? null : cur));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ordersOpen]);

  // In place of the bounced entry, so Back doesn't return to it. A page the
  // viewer may not open says so, or the bounce reads as a broken link; Home
  // is where an eBay-only member always lands, which is not news.
  const asked = knownDesktopView(path);
  useEffect(() => {
    if (!landing) return;
    replaceRoute(landing);
    if (asked && asked !== 'home' && asked !== shownView) {
      const page = viewLabelKeys(asked).map(k => t(k)).join(' › ');
      showToast(page ? t('routeDenied', { page }) : t('routeDeniedAny'), 'warn');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [landing, path]);
  // An address no page claims, typed or from an old link.
  const unknownPath = !!user && !pendingRoleChoice && asked === null && !isAuthorizePath(path) && !isSharePath(path);

  // Apply 'desktop' class to <html> so the desktop CSS overrides take effect
  // and undo the mobile shell's overflow lock.
  useEffect(() => {
    document.body.classList.remove('phone-mode');
    document.body.classList.add('desktop');
    return () => { document.body.classList.remove('desktop'); };
  }, []);

  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);
  // Stable identity: children put this in effect dep arrays (DesktopTransfers
  // keys its reload on it). A fresh function each render makes any such effect
  // re-run on every toast — and an error toast raised BY that effect then loops.
  // Errors never become toasts: they go to the blocking dialog so the user can
  // read and act on them.
  // 'warn' is the exception: a nudge for something not yet attempted (a line
  // still missing fields), so it clears itself and reads longer than a
  // confirmation does.
  const showToast = useCallback((msg: string, kind: Toast['kind'] = 'success') => {
    if (kind === 'error') { pushErrorDialog({ msg }); return; }
    setToast({ msg, kind });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), kind === 'warn' ? 4500 : 2600);
  }, [pushErrorDialog]);

  // Register the global hooks so `handleFetchError` / `showErrorDialog` in
  // lib/errorToast.ts can surface errors from anywhere without prop-drilling.
  useEffect(() => {
    window.__showErrorDialog = (msg, details, title) => pushErrorDialog({ msg, details, title });
    window.__showToast = (msg, kind) => showToast(msg, kind ?? 'success');
    return () => { delete window.__showToast; delete window.__showErrorDialog; };
  }, [pushErrorDialog, showToast]);

  // Resume an OAuth authorize that bounced through the login screen. Must be a
  // real navigation, not navigate(), because the target is a backend route.
  // Lives up here with the other effects (hook order) and fires ahead of the
  // RolePicker gate below, which would otherwise strand a manager mid-connect.
  useEffect(() => {
    if (!user) return;
    const next = readSafeNext(window.location.search);
    if (next) window.location.replace(next);
  }, [user]);

  if (loading) {
    return <div style={{ padding: 60, color: 'var(--fg-subtle)' }}>{t('loadingApp')}</div>;
  }
  if (!user) return <Login variant="desktop" />;
  // Fresh manager login: gate the app until they pick a role to enter as.
  // Tested on realUser so the preview useEffectiveUser applies
  // doesn't accidentally close the gate.
  if (pendingRoleChoice && realUser?.role === 'manager') return <RolePicker variant="desktop" />;
  // OAuth consent screen — render standalone (no sidebar/topbar). Reached via
  // the backend's `/oauth/authorize` 302 to `/authorize?req=…`.
  if (isAuthorizePath(path)) {
    return <Suspense fallback={<FormSkeleton fields={4} />}><Authorize /></Suspense>;
  }

  // Review mode and Pack mode take over the whole window — no sidebar, no top
  // bar. Pack mode only once the view stands: a bounced purchaser lands on
  // Home, which keeps its chrome.
  const accountingReview = !landing && shownView === 'accounting' && path === ACCOUNTING_REVIEW_PATH;
  const focus = !!boxCheck || (!landing && shownView === 'sellorders' && matchSellOrderPack(path) !== null) || accountingReview;

  // Edit page is rendered in place of the inventory list when an item is open.
  const inventoryOrEdit = editingItemId
    ? <DesktopInventoryEdit
        itemId={editingItemId}
        onCancel={() => navigate('/inventory')}
        onSaved={() => { navigate('/inventory'); showToast(t('savedShort')); }}
      />
    : <DesktopInventory onEditItem={(id) => navigate('/inventory/' + id)} showToast={showToast} />;

  // When the user opens an order's edit page we replace the orders list with
  // it. Cancel / save returns to the list.
  const reloadOrder = async () => {
    if (!editingOrder) return;
    const r = await api.get<{ order: Order }>(`/api/orders/${editingOrder.id}`);
    setEditingOrder(r.order);
    setOrderReloads(n => n + 1);
  };
  const ordersOrEdit = boxCheck
    ? (editingOrder?.id === boxCheck.id && user.role === 'manager'
      ? <DesktopBoxCheck
          key={editingOrder.id + ':' + orderReloads}
          order={editingOrder}
          onExit={() => navigate('/purchase-orders/' + editingOrder.id)}
          onReload={reloadOrder}
          onApproved={() => {
            // Leaving the check re-reads the order, so it opens at its new
            // stage. The check has already said it was approved.
            navigate('/purchase-orders/' + editingOrder.id);
          }}
          showToast={showToast}
        />
      : <FormSkeleton fields={8} />)
    : editingOrder
    ? <DesktopEditOrder
        key={editingOrder.id + ':' + orderReloads}
        order={editingOrder}
        onCancel={() => { navigate('/purchase-orders'); setEditingOrder(null); }}
        onSaved={(msg) => { navigate('/purchase-orders'); setEditingOrder(null); showToast(msg); }}
        onReload={reloadOrder}
      />
    : loadingOrderId
      ? <FormSkeleton fields={8} />
      : <DesktopOrders onToast={(m) => showToast(m)} />;

  return (
    <div className={'app' + (focus ? ' app-focus' : sidebarFolded ? ' sidebar-folded' : '')}>
      {/* Hash-routed, so not an href: a `#main` link would read as a route. */}
      {!focus && (
        <button type="button" className="skip-link" onClick={() => document.getElementById('main-content')?.focus()}>
          {t('skipToContent')}
        </button>
      )}
      {!focus && (
        <Sidebar view={shownView} folded={sidebarFolded} onToggleFold={() => setSidebarFolded(!sidebarFolded)} />
      )}
      <main className="main" id="main-content" tabIndex={-1}>
        {!focus && <Topbar />}
        {!focus && <RolePreviewBanner />}
        <div className={'page'
          + (shownView === 'history' && boxCheck ? ' page-box-check' : '')
          + (shownView === 'history' && !editingOrder && !boxCheck ? ' page-history' : '')
          + (shownView === 'history' && editingOrder && !boxCheck ? ' page-order-edit' : '')
          + (shownView === 'market' ? ' page-market' : '')
          + (shownView === 'inventory' && !editingItemId ? ' page-inventory' : '')
          + (shownView === 'home' ? ' page-home' : '')
          + (shownView === 'analysis' ? ' page-dashboard' : '')
          + (shownView === 'shipping' && shippingRoute?.kind === 'dashboard' ? ' page-shipping' : '')
          + (shownView === 'activity' ? ' page-activity' : '')
          + (shownView === 'leadsFacebook' ? ' page-fbchat' : '')}>
          {/* One boundary for the whole page area: every view below except the
              Home is a lazy chunk, and they are mutually exclusive. */}
          <Suspense fallback={<FormSkeleton fields={8} />}>
            {/* About to move: what stands here must not mount, or it would ask for what the reader can't have. */}
            {landing ? <FormSkeleton fields={8} /> : <>
            {shownView === 'home'       && (unknownPath ? <NotFound path={path} /> : <DesktopHome />)}
            {shownView === 'analysis'   && <DesktopDashboard />}
            {shownView === 'actions'    && <DesktopActions showToast={showToast} />}
            {shownView === 'submit'     && (
              <DesktopSubmit
                onDone={(toast, orderId) => {
                  if (toast) showToast(toast.msg, toast.kind ?? 'success');
                  // A saved PO opens on its own page, where its next step is.
                  navigate(orderId ? '/purchase-orders/' + orderId : '/purchase-orders');
                }}
              />
            )}
            {shownView === 'history'    && ordersOrEdit}
            {shownView === 'shipping'   && shippingRoute && <DesktopShipping route={shippingRoute} showToast={showToast} />}
            {shownView === 'clients'    && <DesktopClients showToast={showToast} />}
            {shownView === 'market'     && <DesktopMarket />}
            {shownView === 'inventory'  && inventoryOrEdit}
            {shownView === 'inventorydata' && <DesktopInventoryData />}
            {shownView === 'sellorders' && (
              <DesktopSellOrders onNewFromInventory={() => navigate('/inventory')} onToast={showToast} />
            )}
            {shownView === 'aftersales' && <DesktopAfterSales onToast={showToast} />}
            {shownView === 'ebay'      && <DesktopEbay onToast={showToast} />}
            {shownView === 'transfers' && <DesktopTransfers onToast={showToast} />}
            {shownView === 'websubmissions' && <DesktopWebSubmissions onToast={showToast} />}
            {shownView === 'activity'  && <DesktopActivity />}
            {shownView === 'payments'  && <DesktopPayments onToast={showToast} />}
            {shownView === 'internaltx' && <DesktopInternalTxns onToast={showToast} />}
            {shownView === 'accounting' && (accountingReview
              ? <DesktopAccountingReview onToast={showToast} />
              : <DesktopAccounting onToast={showToast} />)}
            {shownView === 'tracker'   && <DesktopTracker showToast={showToast} />}
            {shownView === 'wechat'    && <DesktopWechat />}
            {shownView === 'coordinator' && <DesktopCoordinator showToast={showToast} />}
            {shownView === 'leadsReddit' && <LeadsReddit showToast={showToast} />}
            {shownView === 'leadsFacebook' && <FbChatsPage showToast={showToast} />}
            {shownView === 'settings'   && <DesktopSettings showToast={showToast} />}
            </>}
          </Suspense>
        </div>
      </main>

      {toast && (
        <div className="toast-wrap">
          <div className={'toast ' + toast.kind}>
            <Icon name={toast.kind === 'warn' ? 'alert' : 'check2'} size={16} />
            <span>{toast.msg}</span>
          </div>
        </div>
      )}

      {/* Keyed on the entry so the next problem in the queue mounts its own
          dialog — focus and the OK button belong to one message at a time. */}
      {errorDialog && (
        <ErrorDialog key={errorDialog.seq} content={errorDialog} onClose={dismissErrorDialog} />
      )}

      {walkthroughOpen && !focus && (
        <Suspense fallback={null}>
          <Walkthrough
            shell="desktop"
            onStartOrder={() => { void confirmDiscard('/submit').then(ok => { if (ok) navigate('/submit'); }); }}
          />
        </Suspense>
      )}
    </div>
  );
}


function NotFound({ path }: { path: string }) {
  const { t } = useT();
  return (
    <div className="page-head">
      <div>
        <h1 className="page-title">{t('routeNotFoundTitle')}</h1>
        <div className="page-sub">{t('routeNotFoundSub', { path })}</div>
        <RouteLink to="/" className="btn" style={{ marginTop: 14 }}>
          <Icon name="dashboard" size={14} /> {t('routeNotFoundHome')}
        </RouteLink>
      </div>
    </div>
  );
}
