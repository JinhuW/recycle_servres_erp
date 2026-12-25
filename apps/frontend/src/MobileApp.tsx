import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Icon } from './components/Icon';
import { PhTabBar, type View } from './components/PhTabBar';
import { PhDraftPickerSheet } from './components/PhDraftPickerSheet';
import { PhLanguageSheet } from './components/PhLanguageSheet';
import { PhNotificationsSheet } from './components/PhNotificationsSheet';
import { PhAboutSheet } from './components/PhAboutSheet';
import { PhPasswordSheet } from './components/PhPasswordSheet';
import { ErrorDialog, useErrorDialogQueue } from './components/ErrorDialog';

import { Login } from './pages/Login';
import { RolePicker } from './pages/RolePicker';
import { LeavePreview, RolePreviewBanner } from './components/RolePreviewBanner';
import { useEffectiveUser } from './lib/tweaks';
import { Dashboard } from './pages/Dashboard';
import { Home } from './pages/Home';
import { Camera } from './pages/Camera';
import { SubmitForm } from './pages/SubmitForm';
import { OrderReview } from './pages/OrderReview';
import { Orders } from './pages/Orders';
import { OrderDetail, type OrderMetaDraft, type ProductsLanding } from './pages/OrderDetail';
import { Market } from './pages/Market';
import { Inventory } from './pages/Inventory';
import { Accounting } from './pages/Accounting';
import { Profile } from './pages/Profile';
import { ShareTarget } from './pages/ShareTarget';
import { MobileShipping } from './pages/Shipping';

import {
  linePhotos, deleteLinePhoto, uploadedPhotoCount, useLinePhotoBuffer,
  type LinePhoto, type PendingPhoto,
} from './lib/linePhotos';
import { lineRequirements, missingFieldNames } from './lib/lineRequirements';

import { heldAccess, isEbayOnly } from './lib/access';
import { effectiveUser } from './lib/rolePreview';
import { isSharePath, phoneRoute } from './lib/shownRoute';
import { useAuth } from './lib/auth';
import { useT, translateIn } from './lib/i18n';
import { api, ApiError, createDraftOrder, deleteOrder } from './lib/api';
import { takeSharedFile } from './lib/sharedFile';
import { handleFetchError, isNetworkError, showErrorDialog } from './lib/errorToast';
import {
  navigate, navigateBack, useRoute, match, matchPurchaseOrder, poProductsPath, parseShippingRoute,
  MOBILE_VIEW_TO_PATH, readSafeNext, isAuthorizePath,
  readHashQuery,
  replaceRoute,
  matchAccountingEntry,
} from './lib/route';
import { confirmDiscard } from './lib/unsavedGuard';
import { hasTour, openWalkthrough, useWalkthroughAutoStart, useWalkthroughOpen } from './lib/onboarding';
import type { Category, DraftLine, Notification, Order, OrderLine, OrderSummary, ScanResponse } from './lib/types';
import { buildOrderSubmit, toAddLine } from './lib/orderSubmit';
import { findDuplicateLine } from './lib/dupParts';
import { lineRef, newOrdinals } from './lib/productNo';
import { lineSpecLabel } from './lib/lineGroups';

// Same consent page the desktop shell shows; a connector's popup on a phone
// lands here too.
const Authorize = lazy(() => import('./pages/Authorize').then(m => ({ default: m.Authorize })));
// Most sessions never open it: only a new purchaser, or a replay from Profile.
const Walkthrough = lazy(() => import('./components/Walkthrough').then(m => ({ default: m.Walkthrough })));

// Where a line form goes when it closes. 'detail' is an existing order: the
// form was opened from its detail screen, which owns the order, so the trip
// ends back there rather than on a review screen that would re-ask for the
// order's warehouse/payment/notes.
type ReturnTo = 'idle' | 'review' | 'detail';

// The one line `camera` and `form` are working on, and the order around it.
type LineEdit = {
  category: Category;
  detected: ScanResponse | null;
  lines: DraftLine[];
  editingId?: string | null;
  originalLineIds?: string[];
  editingLineIdx?: number | null;
  returnTo: ReturnTo;
  draftId?: string;
  rescanDraft?: DraftLine | null;
};

type CaptureState =
  | { phase: 'idle' }
  | { phase: 'draftPicker'; drafts: OrderSummary[] }
  | ({ phase: 'camera' } & LineEdit)
  | ({ phase: 'form' } & LineEdit)
  // Review holds a heterogeneous list, so it has no single category — each
  // line carries its own. `camera` and `form` keep theirs: they edit ONE line,
  // and both the scan endpoint and the field groups need to know which kind.
  // It only ever holds a NEW order; an existing one never enters this phase.
  // `originalLineIds` is what a RESUMED draft already had on the server, so
  // submit can name the ones deleted since.
  | { phase: 'review';  detected: ScanResponse | null; lines: DraftLine[]; originalLineIds?: string[]; draftId?: string };

type Toast = { msg: string; kind: 'success' | 'error' | 'warn' };

// An order's line as the capture form wants it. Shared by the draft-resume
// path and the detail screen's line edits so the two can't drift.
const toDraftLine = (l: OrderLine, i: number): DraftLine => ({
  id: l.id,
  // An older backend sends no #; its lines came in # order.
  no: l.no ?? i + 1,
  // It came out of the DB, so it is already there. Without this a resumed
  // draft's lines look brand new to buildOrderSubmit and it appends a second
  // copy of every one of them on submit.
  _confirmed: true,
  _savedQty: l.qty,
  category: l.category,
  brand: l.brand,
  capacity: l.capacity,
  type: l.type,
  generation: l.generation,
  classification: l.classification,
  rank: l.rank,
  speed: l.speed,
  interface: l.interface,
  formFactor: l.formFactor,
  description: l.description,
  // Required on an Other line: the save echoes every line back, and the
  // per-line guard reads a missing one as an explicit null.
  itemType: l.itemType,
  partNumber: l.partNumber,
  serialNumber: l.serialNumber,
  chipNumber: l.chipNumber,
  condition: l.condition,
  qty: l.qty,
  unitCost: l.unitCost,
  sellPrice: l.sellPrice ?? null,
  scanImageId: l.scanImageId,
  scanConfidence: l.scanConfidence,
  scanImageUrl: l.scanImageUrl,
  health: l.health,
  rpm: l.rpm,
  label: lineSpecLabel(l) ?? ((l.description ?? '').trim() || (l.partNumber ?? '').trim() || 'Product'),
});

function Shell() {
  const { user, loading, logout, pendingRoleChoice } = useAuth();
  const { t, lang } = useT();
  const { path } = useRoute();
  // The screen shown: the one asked for, or Home for someone without its
  // access. Everything below that mounts or fetches goes by this one.
  // `ordersOpen` is capture too.
  const route = phoneRoute({ user: effectiveUser(user), pendingRoleChoice, path });
  const view: View = route.view;
  const { ordersOpen, landing } = route;
  const ordersOpenRef = useRef(ordersOpen);
  ordersOpenRef.current = ordersOpen;
  // The 'submit' tab triggers the capture flow (onCenterPress) and has no
  // URL of its own, so we ignore it here.
  // Asks first, like a tab-bar link: navigate() alone passes the unsaved-edit
  // guard, since it is what callers use once they have asked.
  const setView = (v: View) => {
    if (v === 'submit') return;
    const to = MOBILE_VIEW_TO_PATH[v];
    void confirmDiscard(to).then((ok) => { if (ok) navigate(to); });
  };
  // Lock body overflow on mobile so the phone shell behaves like a native screen.
  useEffect(() => {
    document.body.classList.add('phone-mode');
    document.body.classList.remove('desktop');
    return () => { document.body.classList.remove('phone-mode'); };
  }, []);
  const [capture, setCapture] = useState<CaptureState>({ phase: 'idle' });
  // The draft order is created on demand by `ensureDraftId`, and its id lands
  // in `capture` a round trip later. Hold the in-flight POST here so a second
  // save awaits the same one instead of opening a second order.
  const draftIdPromise = useRef<Promise<string> | null>(null);
  // Bumped whenever a capture session ends. An autosave that is mid-flight
  // across the draft-creation round trip reads this after the await to tell
  // whether the session it belongs to is still the live one.
  const captureGen = useRef(0);
  // Every write to the draft — its creation, each line's autosave — runs
  // through one queue, and Submit waits for the queue before it reads the
  // list. Saving a line opened Review while its PATCH was still in flight,
  // and a quick Submit built its request from the list as it stood: the
  // unconfirmed line was appended a second time, or, with the draft POST
  // still pending, a second PO was created. Same shape as the desktop
  // editor's save queue.
  const writeQueue = useRef<Promise<unknown>>(Promise.resolve());
  const [pendingWrites, setPendingWrites] = useState(0);
  const enqueueWrite = <T,>(run: () => Promise<T>): Promise<T> => {
    setPendingWrites(n => n + 1);
    const next = writeQueue.current.then(run, run);
    writeQueue.current = next.catch(() => undefined).finally(() => setPendingWrites(n => n - 1));
    return next;
  };
  // The list as it stands when an awaited write settles, for Submit.
  const captureRef = useRef(capture);
  captureRef.current = capture;
  // A photo shared into the app, waiting for the next new product's camera.
  // Held by the session, not left in sessionStorage: the camera used to take
  // it on any mount, so a share abandoned earlier was scanned into whatever
  // camera opened next — a rescan of an existing line included. A ref the
  // camera takes from, not a prop: StrictMode runs the camera's mount effect
  // twice, and a prop would still hold the photo the second time.
  const sharedPhotoRef = useRef<string | null>(null);
  const takeSharedPhoto = () => {
    const shared = sharedPhotoRef.current;
    sharedPhotoRef.current = null;
    return shared;
  };
  useEffect(() => {
    if (capture.phase === 'idle') sharedPhotoRef.current = null;
  }, [capture.phase]);
  // A saved line whose later save failed stays on the list marked unsaved,
  // so Submit retries it rather than dropping it as already confirmed.
  // `savedQty`: the qty the server now holds, after a save that landed.
  const markDirty = (line: DraftLine, dirty: boolean, savedQty?: number) => {
    const same = (l: DraftLine) => (line._cid && l._cid === line._cid) || (line.id && l.id === line.id);
    setCapture(c =>
      c.phase === 'idle' || c.phase === 'draftPicker'
        ? c
        : {
          ...c,
          lines: c.lines.map(l => same(l)
            ? { ...l, _dirty: dirty, ...(savedQty !== undefined && l._savedQty !== undefined ? { _savedQty: savedQty } : {}) }
            : l),
        },
    );
  };
  // ── Line photos ──────────────────────────────────────────────────────────
  // Held here rather than in SubmitForm: that screen unmounts the moment a line
  // is saved, and a picked file has to outlive it — a line has nowhere to put a
  // photo until the save gives it an id. Keyed by the line's client id, or its
  // server id for a line that arrived already persisted.
  const [savedPhotos, setSavedPhotos] = useState<Record<string, LinePhoto[]>>({});
  const photoBuffer = useLinePhotoBuffer((key, saved) =>
    setSavedPhotos(prev => ({ ...prev, [key]: [...(prev[key] ?? []), ...saved] })));

  const [toast, setToast] = useState<Toast | null>(null);
  // Errors queue rather than overwrite: a line save and its photo upload can
  // fail in the same tap, and the second problem used to replace the first
  // before it had been read. Shared with the desktop shell.
  const {
    current: errorDialog, push: pushErrorDialog, dismiss: dismissErrorDialog,
  } = useErrorDialogQueue();
  const [langSheet, setLangSheet] = useState(false);
  const [notifSheet, setNotifSheet] = useState(false);
  const [aboutSheet, setAboutSheet] = useState(false);
  const [pwSheet, setPwSheet] = useState(false);
  const [notifs, setNotifs] = useState<Notification[]>([]);
  // The list is only the newest 50, so the badge takes the server's own count;
  // null until it answers (or on a backend that predates the field).
  const [serverUnread, setServerUnread] = useState<number | null>(null);
  const [detailOrder, setDetailOrder] = useState<Order | null>(null);
  // The detail screen's unsaved fees / notes / warehouse / payment. Held here
  // because opening a line form unmounts that screen — typing a fee and then
  // adding the line it is for used to blank the fee.
  const [detailMeta, setDetailMeta] = useState<OrderMetaDraft | null>(null);
  // Where the products screen opens on the way back from the line form. Held
  // here for the same reason: the form unmounts that screen.
  const [productsLanding, setProductsLanding] = useState<ProductsLanding | null>(null);
  const orderDetailMatch = ordersOpen ? matchPurchaseOrder(path) : null;
  const orderDetailOpen = view === 'history' && !!orderDetailMatch && !!detailOrder;
  const shippingRoute = view === 'shipping' ? parseShippingRoute(path) : null;
  // Add / focus / wizard-handoff are focused task screens like the order
  // detail: the header's back button is the way out, not the tab bar.
  const shippingTaskOpen = !!shippingRoute && shippingRoute.kind !== 'dashboard';
  // One Accounting entry is a focused screen too.
  const accountingEntryOpen = view === 'accounting' && !!matchAccountingEntry(path);

  // The walkthrough points at the tab bar, so it waits for a screen that has
  // one: not the capture flow, an order, or a shipping task.
  const walkthroughOpen = useWalkthroughOpen();
  useWalkthroughAutoStart(
    !loading && !!user && !pendingRoleChoice && capture.phase === 'idle'
    && !orderDetailOpen && !shippingTaskOpen && !accountingEntryOpen && !isAuthorizePath(path) && !isSharePath(path),
  );

  // The PWA's Submit shortcut and the share-target landing both arrive at
  // `/submit`, which is no screen: it opens the capture flow and lands on
  // Home underneath. A shared photo (lib/sharedFile.ts) waits for the
  // camera, which the next product's Scan opens. A capture already open is
  // left as it is — the photo joins it — rather than reset under the user.
  useEffect(() => {
    if (path !== '/submit' || !user || pendingRoleChoice) return;
    const lost = readHashQuery().has('sharedLost');
    replaceRoute('/');
    const shared = takeSharedFile();
    if (!ordersOpen) return;
    if (shared) sharedPhotoRef.current = shared;
    if (captureRef.current.phase === 'idle') startNewDraft();
    if (shared) showToast(t('sharedPhotoReady'));
    else if (lost) showToast(t('sharedPhotoLost'), 'warn');
    // startNewDraft and showToast are stable for the component's lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, user?.id, pendingRoleChoice]);

  // The address of a screen they don't hold is rewritten to Home's.
  useEffect(() => {
    if (landing) replaceRoute(landing);
  }, [landing, path]);

  // A capture under way when their access is taken away has nowhere to save.
  useEffect(() => {
    if (user && !ordersOpen) { captureGen.current++; setCapture({ phase: 'idle' }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, ordersOpen]);

  // Load notifications when the user is signed in.
  useEffect(() => {
    if (!user) return;
    let alive = true;
    api.get<{ items: Notification[]; unreadCount?: number }>('/api/notifications')
      .then(r => {
        if (!alive) return;
        setNotifs(r.items);
        setServerUnread(r.unreadCount ?? null);
      })
      .catch(handleFetchError);
    return () => { alive = false; };
  }, [user?.id]);

  // Resume an OAuth authorize that bounced through the login screen. Must be a
  // real navigation, not navigate(), because the target is a backend route.
  // Fires ahead of the RolePicker gate below, which would otherwise strand a
  // manager mid-connect.
  useEffect(() => {
    if (!user) return;
    const next = readSafeNext(window.location.search);
    if (next) window.location.replace(next);
  }, [user]);

  // Drive the order-detail screen from the URL. Suspended while a capture
  // flow is active so the camera/form/review screens take over the shell.
  useEffect(() => {
    if (!orderDetailMatch || capture.phase !== 'idle') {
      if (detailOrder) setDetailOrder(null);
      // Off the PO with no line form on top: whatever was typed there was
      // discarded on the way out, and must not come back on the next visit.
      if (!orderDetailMatch && capture.phase === 'idle' && detailMeta) setDetailMeta(null);
      if (!orderDetailMatch && capture.phase === 'idle' && productsLanding) setProductsLanding(null);
      return;
    }
    if (detailOrder?.id === orderDetailMatch.id) return;
    let alive = true;
    api.get<{ order: Order }>(`/api/orders/${orderDetailMatch.id}`)
      .then(r => { if (alive) setDetailOrder(r.order); })
      .catch((err) => {
        // Purchase orders were closed to them meanwhile: they are already off the page.
        if (!alive || (err instanceof ApiError && err.pageLost)) return;
        // Clear the unreachable URL so the failing fetch doesn't re-fire on
        // every re-render, and tell the user why nothing opened. Common case:
        // a manager in role-preview mode follows a link to a PO they don't own.
        navigate('/purchase-orders');
        const status = err instanceof ApiError ? err.status : 0;
        showErrorDialog(
          status === 403 ? t('poNoAccess')
          : status === 404 ? t('poNotFound')
          : t('poOpenFailed'),
        );
      });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, capture.phase, ordersOpen]);

  // A landing belongs to the PO whose line form set it. Another PO opening
  // first means that return never came, and the landing must not reach a
  // later visit by link. Keyed on the PO actually shown, not the address:
  // Back from the form goes idle a render before its navigation lands, so
  // the address can still name another PO for that one render.
  useEffect(() => {
    if (detailOrder && productsLanding && detailOrder.id !== productsLanding.orderId) setProductsLanding(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailOrder]);

  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);
  // Errors never become toasts: they go to the blocking dialog so the user can
  // read and act on them.
  const showToast = (msg: string, kind: Toast['kind'] = 'success') => {
    if (kind === 'error') { pushErrorDialog({ msg }); return; }
    setToast({ msg, kind });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), kind === 'warn' ? 4500 : 2600);
  };

  // Register the global hooks so `handleFetchError` / `showErrorDialog` in
  // lib/errorToast.ts can surface errors from anywhere without prop-drilling.
  useEffect(() => {
    window.__showErrorDialog = (msg, details, title) => pushErrorDialog({ msg, details, title });
    // showToast reads only pushErrorDialog (the dep) plus stable setters/refs.
    window.__showToast = (msg, kind) => showToast(msg, kind);
    return () => { delete window.__showToast; delete window.__showErrorDialog; };
  }, [pushErrorDialog]);

  // ── Line photo handlers ──────────────────────────────────────────────────
  const photoKey = (l: DraftLine) => l._cid ?? l.id ?? '';
  const photosFor = (l: DraftLine): LinePhoto[] => savedPhotos[photoKey(l)] ?? linePhotos(l);
  const pendingFor = (l: DraftLine): PendingPhoto[] => photoBuffer.queuedFor(photoKey(l));
  // The order the line form is writing into. A session that has not needed a
  // draft row yet has none, and neither does a line still being captured.
  const formOrderId = capture.phase === 'form'
    ? (capture.editingId ?? capture.draftId ?? null)
    : null;

  const seedPhotos = (order: Order) => setSavedPhotos(prev => {
    const next = { ...prev };
    for (const l of order.lines) next[l.id] = linePhotos(l);
    return next;
  });

  const addLinePhotos = (l: DraftLine, files: FileList | null) => {
    photoBuffer.add(photoKey(l), uploadedPhotoCount(photosFor(l)), files);
  };

  const removePendingPhoto = (l: DraftLine, p: PendingPhoto) =>
    photoBuffer.remove(photoKey(l), p);

  const removeSavedPhoto = async (l: DraftLine, photo: LinePhoto) => {
    const lineId = l.id;
    if (!lineId || !formOrderId) return;
    const key = photoKey(l);
    const base = photosFor(l);
    try {
      await deleteLinePhoto(formOrderId, lineId, photo.id);
      setSavedPhotos(prev => ({
        ...prev, [key]: (prev[key] ?? base).filter(p => p.id !== photo.id),
      }));
    } catch {
      showErrorDialog(t('linePhotoDeleteFailed'));
    }
  };

  // Sends what was buffered for a line, now that it has an id. Non-fatal: the
  // line itself is already saved, so a photo that fails is a warning — and the
  // buffer keeps it, bytes and preview intact, for the next save to retry.
  const flushLinePhotos = async (l: DraftLine, orderId: string, lineId: string) => {
    const { failed } = await photoBuffer.flush(photoKey(l), orderId, lineId);
    if (failed.length) showErrorDialog(t('linePhotoUploadFailed'));
  };

  // ── Capture flow handlers ────────────────────────────────────────────────
  const startSubmit = async () => {
    // Which PO comes first; the category is a property of a line, and the line
    // list's add row asks for it at the moment it matters. Probing here also
    // keeps every session from silently spawning another empty draft.
    try {
      const r = await api.get<{ orders: OrderSummary[] }>(
        '/api/orders?status=Draft&limit=20&mine=true',
      );
      if (r.orders.length > 0) {
        setCapture({ phase: 'draftPicker', drafts: r.orders });
        return;
      }
    } catch {
      // Purchase orders may have been taken away meanwhile, with nothing left to start.
      if (!ordersOpenRef.current) return;
      // Better to let them work than to block on a probe failure.
    }
    startNewDraft();
  };
  const cancelCapture = () => {
    // Best-effort delete an abandoned draft, but only one this session minted
    // (draftIdPromise is set by ensureDraftId alone) that holds no confirmed
    // line. A resumed draft is never thrown away here: it may be empty and
    // still carry payment screenshots or a linked package (Shipping › Create
    // PO makes one with no lines), and Back is not a delete.
    if (
      capture.phase === 'camera' ||
      capture.phase === 'form' ||
      capture.phase === 'review'
    ) {
      const { draftId, lines } = capture;
      // The id may not have landed in state yet — a draft POST fired by a
      // save that is still in flight publishes it asynchronously. Resolve the
      // in-flight promise rather than reading state, or cancelling during
      // that window leaves the order (and the line the save is about to
      // append to it) behind as a ghost PO in everyone's draft picker.
      const minted = draftIdPromise.current;
      if (minted && !lines.some(l => l._confirmed)) {
        minted
          .then(id => { if (id && (!draftId || id === draftId)) return deleteOrder(id); })
          .catch(() => {/* best-effort */});
      }
    }
    captureGen.current++;
    draftIdPromise.current = null;
    setCapture({ phase: 'idle' });
    // The URL is left alone: a capture opened from an order's detail screen
    // (its "Edit items") runs on top of `/purchase-orders/:id`, so dropping the
    // session there uncovers the order the user was editing. Clearing the id
    // dumped them on the full list instead.
  };

  // A new PO opens on its (empty) line list, where the add row asks which kind
  // of thing is going in. Nothing is written until there's a line to write.
  const startNewDraft = () => {
    setCapture({ phase: 'review', detected: null, lines: [] });
    captureGen.current++;
    draftIdPromise.current = null;
  };

  // The PO row is created by the first line that needs one, never by opening
  // the flow — a session backed out of at the line list would otherwise leave
  // an empty order behind, and those pile up in everyone's draft picker.
  // Memoised in the ref so two quick saves share one POST; cleared on failure
  // so the next save retries instead of inheriting the rejection.
  const ensureDraftId = (): Promise<string> => {
    // No category on the draft: it has no lines to derive one from yet, and the
    // first line will carry its own.
    draftIdPromise.current ??= createDraftOrder()
      .then(r => {
        setCapture(c =>
          c.phase === 'idle' || c.phase === 'draftPicker' ? c : { ...c, draftId: r.id },
        );
        return r.id;
      })
      .catch((e: unknown) => {
        draftIdPromise.current = null;
        throw e;
      });
    return draftIdPromise.current;
  };

  // Reopen an existing draft on the review screen so the user sees the lines
  // they've already accumulated; "Add another item" then routes them back into
  // the scan/form path with the draft id carried through, so new lines merge
  // into the same PO instead of a fresh one.
  // Accepts anything carrying the order id — the draft picker hands a full
  // OrderSummary, the shipping screen just the id the create-po call returned.
  const resumeDraft = async (summary: { id: string }) => {
    // Whatever an earlier session minted is not this draft; cancel must not
    // mistake it for one it may delete.
    draftIdPromise.current = null;
    try {
      const { order } = await api.get<{ order: Order }>(`/api/orders/${summary.id}`);
      seedPhotos(order);
      setCapture({
        phase: 'review',
        detected: null,
        draftId: order.id,
        originalLineIds: order.lines.map(l => l.id),
        lines: order.lines.map(toDraftLine),
      });
    } catch (e) {
      if (isNetworkError(e)) {
        pushErrorDialog({
          title: t('noConnTitle'), msg: t('noConnOpenBody'),
          action: { label: t('noConnRetry'), run: () => { void resumeDraft(summary); } },
        });
        return;
      }
      showToast(t('draftOpenFailed'), 'error');
    }
  };

  const onDetected = (s: ScanResponse) => {
    if (capture.phase === 'camera') {
      const pn = (s.extracted?.partNumber as string | undefined) ?? '';
      const dupLine = findDuplicateLine(capture.lines, pn);
      if (dupLine != null && pn) {
        // Surface the alert immediately. The form still opens so the user
        // can compare against the existing line and decide whether to save.
        showToast(t('dupPartScanWarn', {
          pn, line: lineRef(dupLine, t, newOrdinals(capture.lines)[capture.lines.indexOf(dupLine)]),
        }), 'error');
      }
    }
    setCapture(c => c.phase === 'camera' ? { ...c, phase: 'form', detected: s } : c);
  };

  // The backstop before a line is written to the server. The form gates on the
  // same shared rule first, so reaching this with something missing means the
  // line arrived from somewhere else — a resumed draft, or a category switch
  // that emptied the fields the new category needs. Surfaced to the user so a
  // line never fails to sync silently. A saved line of an existing order may
  // be counted down to 0; a line being captured needs at least 1.
  const lineSyncBlock = (l: DraftLine, allowZeroQty = false): string | null => {
    const fields = missingFieldNames(lineRequirements(l, { allowZeroQty, allowZeroCost: true }).missingKeys, t, lang);
    return fields ? t('drawerStillNeeded', { fields }) : null;
  };

  // A save that never reached the server for want of a signal. Nothing is
  // queued for later (the app makes no offline promise): the line stays on the
  // list unsaved, and Retry sends it again once there is a connection.
  const noConnection = (retry: () => void) => pushErrorDialog({
    title: t('noConnTitle'),
    msg: t('noConnLineBody'),
    action: { label: t('noConnRetry'), run: retry },
  });

  const onSaveLine = async (line: DraftLine, opts: { addAnother?: boolean } = {}) => {
    // Capture current state synchronously so we can read draftId and compute
    // the new lines array before the async PATCH.
    if (capture.phase !== 'form') return;
    const { draftId, editingLineIdx, category, editingId, returnTo, originalLineIds } = capture;

    // Build the updated lines array.
    // The form hands back the fields it edits; the qty the server last had
    // rides along from the line it replaced.
    const prior = editingLineIdx != null ? capture.lines[editingLineIdx] : undefined;
    const newLines = (editingLineIdx != null)
      ? capture.lines.map((l, i) => i === editingLineIdx ? { ...line, _savedQty: l._savedQty } : l)
      : [...capture.lines, line];

    // An existing order has no review step and no Submit — the PATCH below is
    // the whole save. Hold the form until it lands so the detail screen can't
    // refetch ahead of the write, and so a failure leaves the user somewhere
    // they can retry from rather than back on a screen with no save button.
    const backToDetail = returnTo === 'detail' && !!editingId;

    if (!backToDetail) {
      // Move on immediately (optimistic UI): to the list, or to a blank form
      // of the same kind for the next one of a pile.
      if (opts.addAnother) {
        setCapture({
          phase: 'form', category, detected: null, lines: newLines, draftId, originalLineIds,
          editingLineIdx: null, returnTo: 'review',
        });
        showToast(t('phAddedNext', { cat: category }));
      } else {
        setCapture({ phase: 'review', detected: null, lines: newLines, draftId, originalLineIds });
      }
    }

    await writeLine(line, { editingId, draftId, prior, backToDetail, gen: captureGen.current });
  };

  type LineWrite = {
    editingId?: string | null;
    draftId?: string;
    prior?: DraftLine;
    backToDetail: boolean;
    gen: number;
  };

  // Sends one line to the server through the write queue. Its own function so
  // a save that failed for want of a connection can be sent again as it was.
  const writeLine = (line: DraftLine, w: LineWrite) => enqueueWrite(async () => {
    const { editingId, draftId, prior, backToDetail, gen } = w;
    // Back to the products screen, the only place the form opens from.
    const doneToDetail = () => {
      // The session is over: a save queued behind this one (a second tap
      // while the PATCH was in flight) must drop, not add the line again.
      captureGen.current++;
      setCapture({ phase: 'idle' });
      if (editingId) navigate(poProductsPath(editingId));
      showToast(t('savedShort'));
    };
    // Sent again from the capture as it stands then, if this session is still
    // the one on screen and still holds the line.
    const retry = () => {
      const c = captureRef.current;
      if (c.phase === 'idle' || c.phase === 'draftPicker') return;
      const same = (l: DraftLine) => (line._cid && l._cid === line._cid) || (line.id && l.id === line.id);
      const now = c.lines.find(same);
      if (!backToDetail && !now) return;
      // An existing order's edit is never written to the capture's list, so
      // the copy there is the line as it was before the edit.
      void writeLine(backToDetail ? line : now ?? line, { ...w, draftId: c.draftId, gen: captureGen.current });
    };
    // The draft is created by the first line that needs it.
    const targetOrder = async (): Promise<string | null> => {
      try {
        return editingId ?? draftId ?? await ensureDraftId();
      } catch (e) {
        if (isNetworkError(e)) noConnection(retry);
        else showToast(t('draftStartFailed'), 'error');
        return null;
      }
    };

    // A line that already exists in the DB carries an id — an existing-order
    // line opened for edit, or a draft line we autosaved earlier. Re-saving it
    // must UPDATE that row so the edit syncs now, instead of sitting
    // browser-only until final submit (or being dropped as a "confirmed" line).
    if (line.id) {
      const blocked = lineSyncBlock(line, !!editingId);
      if (blocked) {
        showToast(blocked, 'error');
        // Review already shows the edit; it stays marked unsaved so Submit
        // refuses with this reason rather than shipping the old row.
        if (!backToDetail) markDirty(line, true);
        return;
      }
      const orderId = await targetOrder();
      if (!orderId) {
        if (!backToDetail) markDirty(line, true);
        return;
      }
      // Cancelled while the draft POST was in flight — cancelCapture is already
      // deleting that order, so writing to it now would resurrect a PO the user
      // discarded.
      if (gen !== captureGen.current) return;
      try {
        // Omit status: the backend COALESCEs it, so leaving it out preserves
        // the line's lifecycle (Done, etc.) instead of forcing In Transit.
        const { status, ...fields } = toAddLine(line);
        void status;
        // toAddLine reads a 0 qty as 1, as a new line must; an existing
        // order's line may stand at 0.
        const qty = editingId ? Number(line.qty) || 0 : fields.qty;
        // An existing order's qty goes only when it changed, with the
        // bought qty it was changed from: a line part of which has sold
        // can't be read safely without it.
        // A resumed draft's line counts too: a PO reverted to Draft can
        // hold a partly sold one.
        const loaded = prior?._savedQty ?? (editingId ? prior?.qty : undefined);
        const { qty: _sent, ...rest } = fields;
        void _sent;
        const qtyPart = loaded === undefined ? { qty }
          : qty === Number(loaded) ? {} : { qty, expectQty: Number(loaded) };
        await api.patch('/api/orders/' + orderId, { lines: [{ id: line.id, ...rest, ...qtyPart }] });
        await flushLinePhotos(line, orderId, line.id);
        if (backToDetail) doneToDetail();
        else markDirty(line, false, qty);
      } catch (e) {
        // A purchaser may edit until Done; past Draft it costs the order its
        // stage, and the detail screen warns before it sends anyone here. What
        // still refuses is a line an open sell or transfer order has claimed.
        if (isNetworkError(e)) noConnection(retry);
        else handleFetchError(e);
        // The edit stays on the list, marked unsaved; Submit retries it by id.
        if (!backToDetail) markDirty(line, true);
      }
      return;
    }

    // Brand-new line (no DB id yet). Autosave it whether this is a fresh draft
    // or an existing order opened for edit — both append via addLines. Without
    // targeting editingId here, a line added to an existing order sat
    // browser-only until final submit (the reported "Add item doesn't sync").

    // Never skip silently: if the line isn't complete enough to persist, tell
    // the user exactly which field is missing.
    const blocked = lineSyncBlock(line);
    if (blocked) {
      showToast(blocked, 'error');
      return;
    }

    // The existing order being edited, or the new draft — whose creation is
    // async, so on a fast Save await the in-flight POST instead of dropping the
    // line to local-only.
    const mintedHere = !editingId && !draftId;
    const targetId = await targetOrder();
    if (!targetId) return;
    if (gen !== captureGen.current) return;

    try {
      // Capture the inserted row's id so a later re-edit UPDATEs it in place
      // (and the final submit updates rather than inserting a duplicate).
      const res = await api.patch<{ addedLineIds?: string[]; addedLineNos?: number[] }>(
        '/api/orders/' + targetId, { addLines: [toAddLine(line)] },
      );
      const newId = res.addedLineIds?.[0];
      const newNo = res.addedLineNos?.[0];
      if (newId) await flushLinePhotos(line, targetId, newId);
      if (backToDetail) { doneToDetail(); return; }
      // Match by stable client id, not array index: the user may have added,
      // removed, or navigated past this line before the PATCH resolved.
      setCapture(c => {
        if (c.phase === 'idle' || c.phase === 'draftPicker') return c;
        const updated = c.lines.map(l =>
          l._cid === line._cid ? { ...l, _confirmed: true, id: newId ?? l.id, no: newNo ?? l.no } : l,
        );
        // Track what the draft holds server-side, not just what the screen
        // shows: a line autosaved and then deleted here has to be named in
        // removeLineIds at submit or it ships as stock nobody bought.
        const known = c.originalLineIds ?? [];
        const originalLineIds = newId && !known.includes(newId) ? [...known, newId] : known;
        return { ...c, lines: updated, originalLineIds };
      });
    } catch (e) {
      // Keep the line locally unconfirmed; it will be sent on final submit.
      // On the detail path there is no final submit, so the reason matters.
      if (isNetworkError(e)) noConnection(retry);
      else if (backToDetail) handleFetchError(e);
      else showToast(t('syncFailed'), 'error');
      if (backToDetail) return;
      // The order was minted for this line and the line didn't land, so the
      // order is empty and nothing points at it — take it back out. Submit
      // creates it again, atomically, from the whole list.
      if (mintedHere) {
        deleteOrder(targetId).catch(() => {/* best-effort */});
        draftIdPromise.current = null;
        setCapture(c =>
          c.phase === 'idle' || c.phase === 'draftPicker' ? c : { ...c, draftId: undefined },
        );
      }
    }
  });

  // `cat` comes from the four-button row on the review screen, so adding a
  // different kind of item is one tap and the PO is never in a category mode.
  const addAnotherItem = (cat: Category) => {
    setCapture(c => {
      if (c.phase !== 'review') return c;
      return {
        phase: 'form', category: cat, detected: null,
        lines: c.lines, draftId: c.draftId, originalLineIds: c.originalLineIds,
        editingLineIdx: null, returnTo: 'review',
      };
    });
  };

  const editLine = (idx: number) => {
    setCapture(c => {
      if (c.phase !== 'review') return c;
      return {
        phase: 'form',
        // From the LINE, not the session — the list is mixed.
        category: c.lines[idx]?.category ?? 'RAM',
        detected: null,
        lines: c.lines,
        editingLineIdx: idx,
        returnTo: 'review',
        draftId: c.draftId,
        originalLineIds: c.originalLineIds,
      };
    });
  };

  // ── Line edits on an order that already exists ───────────────────────────
  // Both open the line form directly. There is no review step: the order has
  // already answered for its warehouse, payment and notes, and its detail
  // screen is what owns them.
  const openOrderLineForm = (order: Order, category: Category, editingLineIdx: number | null) => {
    seedPhotos(order);
    // Recorded on the way in, so save, Back, cancel and a rescan all land the
    // same: on the line edited, or at the bottom where an added line goes.
    setProductsLanding({
      orderId: order.id,
      lineId: editingLineIdx != null ? order.lines[editingLineIdx]?.id ?? null : null,
    });
    setCapture({
      phase: 'form',
      category,
      detected: null,
      lines: order.lines.map(toDraftLine),
      editingId: order.id,
      editingLineIdx,
      returnTo: 'detail',
    });
  };
  const startEditLine = (order: Order, idx: number) =>
    openOrderLineForm(order, (order.lines[idx]?.category as Category) ?? 'RAM', idx);
  const startAddLine = (order: Order, cat: Category) => openOrderLineForm(order, cat, null);

  const goBack = () => {
    if (
      (capture.phase === 'camera' || capture.phase === 'form') &&
      capture.returnTo === 'detail' && capture.editingId
    ) {
      const id = capture.editingId;
      setCapture({ phase: 'idle' });
      navigate(poProductsPath(id));
      return;
    }
    setCapture(c => {
      if (c.phase !== 'camera' && c.phase !== 'form') return c;
      if (c.returnTo === 'review') {
        return { phase: 'review', detected: null, lines: c.lines, draftId: c.draftId, originalLineIds: c.originalLineIds };
      }
      return { phase: 'idle' };
    });
  };

  // Re-open the Camera page from the line form (any ai_capture category).
  // The in-progress draft is carried through so the new scan merges into it
  // (auto-fill semantics) rather than rebuilding the line from scratch.
  const rescanLine = (draft: DraftLine) => {
    setCapture(c => {
      if (c.phase !== 'form') return c;
      return {
        phase: 'camera', category: c.category, detected: null, lines: c.lines,
        editingId: c.editingId, originalLineIds: c.originalLineIds, editingLineIdx: c.editingLineIdx ?? null,
        returnTo: c.returnTo, draftId: c.draftId, rescanDraft: draft,
      };
    });
  };

  const removeLine = (idx: number) => {
    setCapture(c => c.phase === 'review' ? { ...c, lines: c.lines.filter((_, i) => i !== idx) } : c);
  };

  const submitOrder = async () => {
    if (capture.phase !== 'review') return;
    // Every save still in flight lands first, and the list is read as it
    // stands after them: a line still being appended is then confirmed, and
    // a draft still being created has its id.
    await writeQueue.current.catch(() => undefined);
    const cur = captureRef.current;
    if (cur.phase !== 'review') return;

    // A line whose sync was refused stays on the list unconfirmed, or marked
    // unsaved, and would ship from here without ever passing the rule — the
    // phone's last door.
    for (const l of cur.lines) {
      const blocked = l.id && !l._dirty ? null : lineSyncBlock(l);
      if (blocked) { showToast(blocked, 'error'); return; }
    }

    // A draft that exists is PATCHed; a session whose lines never synced (so
    // no order was ever created) POSTs the whole thing at once — atomic, so an
    // invalid line 400s without leaving an empty PO behind.
    const req = buildOrderSubmit(
      { draftId: cur.draftId, lines: cur.lines, originalLineIds: cur.originalLineIds },
    );
    if (req.kind === 'error') {
      showToast(req.message, 'error');
      return;
    }
    try {
      // The order just submitted is where the user goes next, not the list
      // it sits in. Only a draft reaches PATCH or noop, so its id is known.
      let id: string;
      if (req.kind === 'create') {
        id = (await api.post<{ id: string }>(req.url, req.body)).id;
      } else {
        if (req.kind === 'patch') await api.patch(req.url, req.body);
        id = cur.draftId!;
      }
      setCapture({ phase: 'idle' });
      navigate('/purchase-orders/' + id);
      showToast(t('subSavedAsDraft', { id }));
    } catch (e) {
      if (isNetworkError(e)) {
        pushErrorDialog({
          title: t('noConnTitle'), msg: t('noConnSubmitBody'),
          action: { label: t('noConnRetry'), run: () => { void submitOrder(); } },
        });
        return;
      }
      showToast(e instanceof Error ? e.message : t('subSubmitFailed'), 'error');
    }
  };

  // ── Render ───────────────────────────────────────────────────────────────
  if (loading) {
    return <div className="phone-app" style={{ display: 'grid', placeItems: 'center', color: 'var(--fg-subtle)' }}>{t('loadingApp')}</div>;
  }

  if (!user) return <Login />;
  // Fresh manager login: gate the app until they pick a role to enter as.
  if (pendingRoleChoice && user.role === 'manager') return <RolePicker variant="mobile" />;
  // OAuth consent — standalone, no tab bar. Reached via the backend's
  // `/oauth/authorize` 302 to `/authorize?req=…`.
  if (isAuthorizePath(path)) {
    return <Suspense fallback={<div className="phone-app" />}><Authorize /></Suspense>;
  }
  // Web Share Target landing — the SW redirects POST /share-target here so
  // the page can claim the stashed file and forward it into the AI flow.
  // Placed after the auth gate so the downstream /api/scan/label call has a
  // session; unauth users bounce through Login first.
  if (isSharePath(path) && ordersOpen) return <ShareTarget />;

  // Full-screen camera/form/review intercept the normal tab UI
  // The capture-flow screens (camera/form/review) are early returns, so the
  // toast/dialog block in the main shell below never mounts while they're on
  // screen — every error raised during scan / line-save / submit was set into
  // state but rendered nowhere, leaving buttons that look like they did
  // nothing. Render these alongside each of those screens too. Fixed
  // positioning anchors them to the viewport regardless of which screen's root
  // is mounted.
  // On the capture screens the bottom holds the buttons the user taps next
  // (Add product, Save & add another), so the toast drops in from the top.
  const overlay = (atTop: boolean) => (
    <>
      {toast && (
        <div className={'ph-toast-wrap' + (atTop ? ' top' : '')}>
          <div className={'ph-toast ' + (toast.kind || '')}>
            <Icon name={toast.kind === 'warn' ? 'alert' : 'check2'} size={14} /><span>{toast.msg}</span>
          </div>
        </div>
      )}
      {/* Keyed on the entry so the next problem in the queue mounts its own
          dialog — focus and the OK button belong to one message at a time. */}
      {errorDialog && (
        <ErrorDialog
          key={errorDialog.seq}
          content={errorDialog}
          onClose={dismissErrorDialog}
        />
      )}
    </>
  );

  if (capture.phase === 'camera') {
    return (
      <>
        <Camera
          category={capture.category}
          // A new product only: an existing line's rescan must never be
          // filled from a photo shared for something else.
          takeSharedPhoto={capture.editingLineIdx == null ? takeSharedPhoto : undefined}
          onDetected={onDetected}
          onClose={cancelCapture}
          onBack={goBack}
        />
        {overlay(true)}
      </>
    );
  }
  if (capture.phase === 'form') {
    const existing = capture.editingLineIdx != null ? capture.lines[capture.editingLineIdx] : undefined;
    return (
      <>
        <SubmitForm
          // A fresh form per line: Save & add another stays on this screen,
          // and a kept instance would carry the saved line's fields over.
          key={(capture.editingLineIdx ?? 'new') + ':' + capture.lines.length}
          category={capture.category}
          detected={capture.detected}
          lineCount={capture.lines.length}
          editingLineIdx={capture.editingLineIdx ?? null}
          newNo={capture.editingLineIdx != null
            ? newOrdinals(capture.lines)[capture.editingLineIdx]
            : newOrdinals(capture.lines).filter(n => n != null).length + 1}
          existingLine={existing}
          allowZeroQty={!!capture.editingId && !!existing?.id}
          onSaveLine={onSaveLine}
          canAddAnother={capture.returnTo === 'review' && capture.editingLineIdx == null}
          // Only an existing order's form waits on its write; a draft's moves
          // on to the review list at once.
          saving={capture.returnTo === 'detail' && !!capture.editingId && pendingWrites > 0}
          onCancel={cancelCapture}
          onBack={goBack}
          onRescan={rescanLine}
          rescanDraft={capture.rescanDraft ?? null}
          photoCtx={{
            photosFor,
            pendingFor,
            busy: photoBuffer.busy,
            onAddFiles: addLinePhotos,
            onRemovePending: removePendingPhoto,
            onRemoveSaved: removeSavedPhoto,
          }}
        />
        {overlay(true)}
      </>
    );
  }
  if (capture.phase === 'review') {
    return (
      <>
        <OrderReview
          saving={pendingWrites > 0}
          lines={capture.lines}
          onAddItem={addAnotherItem}
          onEditLine={editLine}
          onRemoveLine={removeLine}
          onSubmit={submitOrder}
          onCancel={cancelCapture}
        />
        {overlay(true)}
      </>
    );
  }

  const unreadCount = serverUnread ?? notifs.filter(n => n.unread).length;

  return (
    <div className="phone-app">
      {/* The order screen lies over this one and has its own. */}
      {!orderDetailOpen && <RolePreviewBanner />}
      {view === 'home' && (
        <Home
          goSubmit={startSubmit}
          onOpenNotifications={() => setNotifSheet(true)}
          unreadCount={unreadCount}
        />
      )}
      {view === 'analysis' && <Dashboard goHistory={() => setView('history')} />}
      {orderDetailOpen && (
        <OrderDetail
          order={detailOrder}
          section={orderDetailMatch.screen}
          meta={detailMeta}
          onMetaChange={setDetailMeta}
          // The products screen backs out to the order, the order to the
          // list — the fallback only matters when the screen was deep-linked.
          onCancel={() => navigateBack(orderDetailMatch.screen === 'products'
            ? '/purchase-orders/' + orderDetailMatch.id
            : '/purchase-orders')}
          onSaved={(msg) => showToast(msg)}
          onDeleted={() => navigate('/purchase-orders')}
          onEditLine={startEditLine}
          onAddLine={startAddLine}
          landing={productsLanding?.orderId === detailOrder.id ? productsLanding : null}
          onLanded={() => setProductsLanding(null)}
        />
      )}
      {view === 'history' && (!orderDetailMatch || !detailOrder) && (
        <Orders onToast={showToast} />
      )}
      {view === 'shipping' && shippingRoute && (
        <MobileShipping
          route={shippingRoute}
          showToast={showToast}
          onCreatedPo={(id) => void resumeDraft({ id })}
        />
      )}
      {view === 'market' && <Market />}
      {view === 'inventory' && <Inventory onNewEntry={ordersOpen ? startSubmit : undefined} />}
      {view === 'accounting' && <Accounting showToast={showToast} />}
      {view === 'me' && (
        <Profile
          onOpenLanguage={() => setLangSheet(true)}
          onOpenNotifications={() => setNotifSheet(true)}
          onOpenAbout={() => setAboutSheet(true)}
          onOpenSecurity={() => setPwSheet(true)}
          onOpenGuide={hasTour(heldAccess(user)) ? openWalkthrough : undefined}
        />
      )}

      {capture.phase === 'draftPicker' && (
        <PhDraftPickerSheet
          drafts={capture.drafts}
          onResume={resumeDraft}
          onStartNew={startNewDraft}
          onClose={cancelCapture}
        />
      )}

      {notifSheet && (
        <PhNotificationsSheet
          items={notifs}
          unreadCount={unreadCount}
          onClose={() => setNotifSheet(false)}
          onMarkAllRead={async () => {
            setNotifs(ns => ns.map(n => ({ ...n, unread: false })));
            // mark-read clears every unread row, including those past the list.
            setServerUnread(0);
            try { await api.post('/api/notifications/mark-read', {}); } catch {}
          }}
        />
      )}

      {aboutSheet && <PhAboutSheet onClose={() => setAboutSheet(false)} />}

      {pwSheet && (
        <PhPasswordSheet
          onClose={() => setPwSheet(false)}
          onSuccess={(msg) => showToast(msg, 'success')}
        />
      )}

      {langSheet && (
        <PhLanguageSheet onClose={(picked) => {
          setLangSheet(false);
          // Confirms in the language just picked, whose table may still be
          // in flight the first time it is chosen.
          if (picked) void translateIn(picked, 'saved').then((m) => showToast(m));
        }} />
      )}

      {/* The order screen owns the bottom of the phone: its action bar sits at
          z-index 25 and the tab bar at 30, so every control down there — save,
          download, archive, delete — was covered by the nav and untappable.
          It is a focused task screen like the capture flow, and the header's
          back button is the way out of it. */}
      {!orderDetailOpen && !shippingTaskOpen && !accountingEntryOpen && (
        <PhTabBar view={view} onCenterPress={startSubmit} />
      )}

      {walkthroughOpen && !orderDetailOpen && !shippingTaskOpen && !accountingEntryOpen && (
        <Suspense fallback={null}>
          <Walkthrough shell="phone" onStartOrder={() => { void startSubmit(); }} />
        </Suspense>
      )}

      {overlay(false)}
    </div>
  );
}

// MobileApp is mounted by App.tsx when the viewport is phone-sized.
// LangProvider is set up at the top of App.tsx so both shells share state.
export function MobileApp() {
  const { pendingRoleChoice } = useAuth();
  const user = useEffectiveUser();
  const { path } = useRoute();
  // What a connector is granted is the manager's own, whatever they preview.
  const consenting = !!user?.previewing && isAuthorizePath(path);
  // The eBay desk is desktop only, and the backend refuses someone with nothing
  // else every screen of the phone app, Home included: they get this one
  // notice, ahead of the shell's loads, which would only collect 403s. A
  // manager fresh from signing in is asked which role first, by the shell.
  if (user && isEbayOnly(heldAccess(user)) && !pendingRoleChoice && !consenting) return <EbayOnDesktop />;
  return <Shell />;
}

function EbayOnDesktop() {
  const { user, logout } = useAuth();
  const { t } = useT();
  useEffect(() => {
    document.body.classList.add('phone-mode');
    document.body.classList.remove('desktop');
    return () => { document.body.classList.remove('phone-mode'); };
  }, []);
  return (
    <div className="phone-app" style={{ display: 'grid', placeItems: 'center', padding: 24 }}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14, textAlign: 'center', maxWidth: 320 }}>
        <div style={{
          width: 56, height: 56, borderRadius: 14, display: 'grid', placeItems: 'center',
          background: 'var(--accent-soft)', color: 'var(--accent-strong)',
        }}>
          <Icon name="package" size={26} />
        </div>
        <h1 style={{ margin: 0, fontSize: 20, fontWeight: 600 }}>{t('ebayDesktopOnlyTitle')}</h1>
        <p style={{ margin: 0, fontSize: 14, color: 'var(--fg-muted)', lineHeight: 1.5 }}>{t('ebayDesktopOnlyBody')}</p>
        <p style={{ margin: 0, fontSize: 12.5, color: 'var(--fg-subtle)' }}>{t('ebayDesktopOnlySignedIn', { name: user?.name ?? '' })}</p>
        {user?.preview && <LeavePreview />}
        <button type="button" className="btn" onClick={logout}>
          <Icon name="logout" size={14} /> {t('signOut')}
        </button>
      </div>
    </div>
  );
}
