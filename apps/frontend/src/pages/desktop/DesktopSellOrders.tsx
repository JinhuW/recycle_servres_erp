import { Fragment, lazy, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { CurrencyPicker, type Currency } from '../../components/CurrencyPicker';
import { Icon, type IconName } from '../../components/Icon';
import { Modal } from '../../components/Modal';
import {
  StatusChangeDialog, type MetaStatus, type StatusAttachment,
} from '../../components/StatusChangeDialog';
import {
  CloseSellOrderDialog, ReopenSellOrderDialog,
} from '../../components/CloseSellOrderDialog';
import { useCan, useMayWork } from '../../lib/access';
import { balanceState, signColor, STAGE_LOCKED_STATUSES, type SellOrderMoney } from '../../lib/sellOrderMoney';
import { useT } from '../../lib/i18n';
import { sellStatusLabel } from '../../lib/orderPresentation';
import { statusTone } from '../../lib/status';
import { forEachKeysetPage } from '../../lib/keysetPages';
import { confirmDiscard, useUnsavedGuard } from '../../lib/unsavedGuard';
import { api, afterSalesForOrder, type AfterSalesOrderCase, ApiError, archiveSellOrder, unarchiveSellOrder } from '../../lib/api';
import { handleFetchError, showErrorDialog, showSuccessToast } from '../../lib/errorToast';
import { foundQty } from '../../lib/foundStock';
import { fillFoundSpare, foundSpare, knownFoundFree, lotRoom, priceScope, withFoundLots, type FoundLot } from '../../lib/sellOrderLineEdits';
import {
  useRoute, navigate, match, matchSellOrderPack, sellOrderPackPath, poLinePath,
  afterSalesCasePath, afterSalesNewPath, hrefFor, onLinkClick, takeHashParam,
} from '../../lib/route';
import { RouteLink } from '../../components/RouteLink';
import { RecordLink } from '../../components/RecordLink';
import { ViewOnlyNote } from '../../components/ViewOnlyNote';
import { shareOrCopy } from '../../lib/shareOrCopy';
import { fmtUSD, fmtUSD0, fmtMoney, fmtOrderTotal0, fmtDate, fmtDateShort, CURRENCY_SYMBOL, canonicalPartNumber } from '../../lib/format';
import { fetchRateToUsd, type FxInfo } from '../../lib/fxRate';
import { sellOrderStatuses } from '../../lib/lookups';
import { CASEABLE_SELL_STATUSES, ramFamily, ramFamilyLabel } from '@recycle-erp/shared';
import { closeReasonLabelKey } from '../../lib/closeReasons';
import { usePersisted } from '../../lib/listMemory';
import { TableSkeleton, FormSkeleton } from '../../components/Skeleton';
import { SellOrderHistory } from '../../components/SellOrderHistory';
import { CustomerPicker, type Customer } from './DesktopSellOrderDraft';
import { SellOrderRowMenu, SellOrderTakeDialog, type TakeMode } from './SellOrderTakeDialog';
import { useAuth } from '../../lib/auth';
import { AddInventoryPicker, type SellableItem } from '../../components/AddInventoryPicker';
import { AttachmentChip } from '../../components/AttachmentChip';
import { SellOrderAttachments, type SellAttachment } from '../../components/SellOrderAttachments';
import { MarketSyncCheck, MarketSyncDialog, PriceImportSection } from './SellOrderPriceImportDialog';
import { applyPriceRows, marketSyncParts } from '../../lib/priceImport';
import { usePreference } from '../../lib/preferences';
import { LineSpecChips, lineHasSpecChips } from '../../components/LineSpecChips';
import { filterLineGroups, foldEntries, groupSellOrderLines, noRange, type SellOrderLineGroup, type SellOrderLineGroupBy, type SeriesFold } from '../../lib/sellOrderLineGroups';
import { isPackable, lotWarehouse, packWarehouseOptions, UNASSIGNED } from '../../lib/sellOrderPack';
import { peekSellOrderPrefill, clearSellOrderPrefill } from '../../lib/sellOrderPrefill';
import { missingSigners, signoffSig } from '../../lib/sellOrderSignoff';
import type { SellOrderSignoff } from '../../lib/types';
import { SellOrderSignoffCard } from './SellOrderSignoff';
import { SellOrderFeesCard } from './order/SellOrderFeesCard';
import { useSellOrderFees } from '../../lib/sellOrderFees';
import { SellOrderPaymentCard } from './order/SellOrderPaymentCard';
import { productCount } from '../../lib/productNo';
import { useEscapeKey } from '../../lib/useEscapeKey';
import { useScanFilterText } from '../../lib/useScanFilter';
import { useFixedPopover } from './popoverPlacement';
import { ActionsPanel, useRecordActions } from './actions/ActionsPanel';

// Its own chunk: only a packer opens it.
const DesktopSellOrderPack = lazy(() => import('./DesktopSellOrderPack'));

// Statuses that capture per-status evidence (text note + attachments). The
// `needs_meta` flag lives on the sell_order_statuses row.
const needsDialog = (s: string): s is MetaStatus =>
  sellOrderStatuses.some(o => o.id === s && o.needsMeta);

type StatusMetaEntry = {
  note: string | null;
  when: string | null;
  attachments: StatusAttachment[];
  // Awaiting payment's invoice; absent on the other steps.
  invoiceAmount?: number | null;
  dueDate?: string | null;
};
type StatusMetaMap = Record<MetaStatus, StatusMetaEntry>;

// The per-status evidence (note + attachments) captured at Shipped / Awaiting
// payment / Done. The editor surfaces it through the stepper + StatusChangeDialog;
// a locked order has no stepper, so without this the attachments are unreachable.
function evidenceEntries(meta: StatusMetaMap | null) {
  if (!meta) return [];
  return sellOrderStatuses
    .filter(o => o.needsMeta)
    .map(o => [o.id as MetaStatus, (meta as Record<string, StatusMetaEntry>)[o.id]] as const)
    .filter(([, m]) => m && (!!m.note || m.attachments.length > 0 || m.invoiceAmount != null || !!m.dueDate));
}

type SellOrderSummary = {
  id: string;
  status: 'Draft' | 'Packing' | 'Shipped' | 'Awaiting payment' | 'Done' | 'Closed';
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  currency: Currency;
  customer: { id: string; name: string; short: string; region: string };
  feesUsd?: number;
  lineCount: number;
  qty: number;
  subtotal: number;
  total: number;
  nativeTotal: number;
  adjusted: boolean;
  // Absent from a backend older than this bundle.
  money?: SellOrderMoney;
  dueDate?: string | null;
};

// The lot's structured spec, read live from it — sell_order_lines keeps only
// the `sub` text snapshot. Absent from a backend older than this bundle, and
// null on a hand-typed line.
type LineSpec = {
  shortCode?: string | null;
  type?: string | null;
  classification?: string | null;
  rank?: string | null;
  speed?: string | null;
  interface?: string | null;
  formFactor?: string | null;
  health?: number | null;
};

const specOf = (l: LineSpec): LineSpec => ({
  type: l.type, classification: l.classification, rank: l.rank, speed: l.speed,
  interface: l.interface, formFactor: l.formFactor, health: l.health, shortCode: l.shortCode,
});

type SellOrderLine = LineSpec & {
  id: string;
  // The product's # on this order, shared by its lines, the packing lists and
  // Pack mode: given when the product was put on the order, never changed.
  no: number;
  category: 'RAM' | 'SSD' | 'HDD' | 'Other';
  label: string;
  sub: string | null;
  partNumber: string | null;
  qty: number;
  unitPrice: number;        // USD
  nativeUnitPrice: number;  // order-currency price (== unitPrice for USD)
  condition: string | null;
  warehouse: string | null;
  // Where the line's lot is now, which the packing lists go by. Absent from a
  // backend older than this bundle.
  packWarehouse?: string | null;
  lineTotal: number;        // USD
  position: number;
  inventoryId: string | null;
  warehouseId: string | null;
  // The PO the line's inventory came from; null for a free-typed line.
  sourceOrderId?: string | null;
  // The lot's # on that PO's page. Absent from a backend older than this bundle.
  sourceLineNo?: number | null;
  // The lot holds units found beyond what the PO lot counted, added at $0.
  found?: FoundMark;
  // The product's found lots and their free units, on this order or not. Absent
  // from a backend older than this bundle.
  foundLots?: FoundLot[];
  maxQty: number;
};

type FoundMark = { note: string | null };

// Editable line shape used by the edit modal (mirrors the new-order builder).
type EditLine = LineSpec & {
  _cid: string;                 // stable client id for React keys (never sent to the API)
  // On the order before this edit. Only such a line may go to 0 — held there
  // as a record that it was on the order; a line being added needs at least 1.
  saved: boolean;
  // The row it was saved as, sent back so the server keeps the line's # through
  // the rewrite; null for a line added here.
  id: string | null;
  // The product's # as last saved; a line added here has none until the save.
  no: number | null;
  inventoryId: string | null;
  sourceOrderId: string | null; // display only — the server derives it from the lot
  sourceLineNo: number | null;  // display only, as sourceOrderId
  found?: FoundMark;
  // As SellOrderLine's; unset on a lot added here until a find is tried on it.
  foundLots?: FoundLot[];
  category: SellOrderLine['category'];
  label: string;
  subLabel: string | null;
  partNumber: string | null;
  qty: number;
  maxQty: number;
  unitPrice: number;        // native (order-currency) price — sent to the API
  warehouseId: string | null;
  warehouse: string | null;
  // Where a saved line's lot is now. Left unset for a typed line, which goes by
  // its own warehouse, and for a lot added here, whose warehouse is already
  // where it is.
  packWarehouse?: string | null;
  condition: string | null;
};

const toEditLine = (l: SellOrderLine): EditLine => ({
  _cid:        crypto.randomUUID(),
  saved:       true,
  id:          l.id,
  no:          l.no,
  inventoryId: l.inventoryId,
  category:    l.category,
  label:       l.label,
  subLabel:    l.sub,
  partNumber:  l.partNumber,
  qty:         l.qty,
  maxQty:      l.maxQty,
  unitPrice:   l.nativeUnitPrice,
  warehouseId: l.warehouseId,
  warehouse:   l.warehouse,
  packWarehouse: l.inventoryId ? l.packWarehouse : undefined,
  condition:   l.condition,
  sourceOrderId: l.sourceOrderId ?? null,
  sourceLineNo: l.sourceLineNo ?? null,
  found:       l.found,
  foundLots:   l.foundLots,
  ...specOf(l),
});

// A line for a found lot of `l`'s product: the same product at the same price.
const foundLine = (l: EditLine, lot: FoundLot, qty: number): EditLine => ({
  ...l, _cid: crypto.randomUUID(), saved: false, id: null, no: null,
  inventoryId: lot.inventoryId, qty, maxQty: lot.free, found: { note: lot.note },
});

// The found lots as they stand, when the server refused a find because the
// page didn't know of units already added.
const foundChangedLots = (e: unknown): FoundLot[] | null => {
  const body = e instanceof ApiError ? (e.body as { code?: string; foundLots?: FoundLot[] } | undefined) : undefined;
  return body?.code === 'found_changed' && body.foundLots ? body.foundLots : null;
};

// The same product can sit in several warehouses; price is a per-product
// figure, keyed on (part, label, condition). The part is canonical because the
// server folds products — and numbers them — that way, so two spellings of one
// part share a # and must share a price.
const productKey = (l: { partNumber: string | null; label: string; condition: string | null }) =>
  `${canonicalPartNumber(l.partNumber)}|${l.label}|${l.condition ?? ''}`;

// The server caps a line's qty here (the list sums qty as an int); a typed
// line has no lot to cap it lower.
const MAX_LINE_QTY = 100_000;

// What a USD figure is in the order's currency; null while the rate for a
// CNY order hasn't loaded, when a lot's sell price can't be seeded.
type UsdToNative = ((usd: number) => number) | null;

// Picked sellable lots merged into the draft. Price follows the per-product
// rule: reuse the unit price the order already carries for that product, else
// the lot's sell price — the PO line's, set in Review mode — in the order's
// currency, else 0 for the user to fill in. A lot already on the draft is not
// added twice (the server only excludes lots on *saved* open orders, not
// session-local adds) — but one held there at 0 was picked to be sold again,
// so it takes what is available. `changed` counts both.
function mergeSellable(
  lines: EditLine[], picked: SellableItem[], usdToNative: UsdToNative,
): { lines: EditLine[]; changed: number } {
  const byLot = new Map(picked.map(it => [it.inventoryId, it]));
  let changed = 0;
  const merged = lines.map((l) => {
    const it = l.inventoryId ? byLot.get(l.inventoryId) : undefined;
    if (!it || l.qty !== 0 || it.availableQty <= 0) return l;
    changed++;
    return { ...l, qty: it.availableQty, maxQty: Math.max(l.maxQty, it.availableQty) };
  });
  const fresh = appendSellable(lines, picked, usdToNative);
  return { lines: [...merged, ...fresh], changed: changed + fresh.length };
}

function appendSellable(lines: EditLine[], picked: SellableItem[], usdToNative: UsdToNative): EditLine[] {
  const have = new Set(lines.map(l => l.inventoryId).filter(Boolean));
  return picked
    .filter(it => !have.has(it.inventoryId))
    .map(it => ({
      _cid:        crypto.randomUUID(),
      saved:       false,
      id:          null,
      no:          null,
      inventoryId: it.inventoryId,
      category:    it.category as EditLine['category'],
      label:       it.label,
      subLabel:    it.subLabel,
      partNumber:  it.partNumber,
      qty:         it.availableQty,
      maxQty:      it.availableQty,
      unitPrice:   lines.find(l => productKey(l) === productKey(it))?.unitPrice
        ?? (it.sellPrice != null && usdToNative ? +usdToNative(it.sellPrice).toFixed(2) : 0),
      warehouseId: it.warehouseId,
      warehouse:   it.warehouseName,
      condition:   it.condition,
      sourceOrderId: it.sourceOrderId ?? null,
      sourceLineNo: it.sourceLineNo ?? null,
      ...specOf(it),
    }));
}

// Stable signature for change detection — order matters (position = index).
const linesSig = (ls: EditLine[]) =>
  JSON.stringify(ls.map(l => [l.inventoryId, l.qty, l.unitPrice, l.label, l.partNumber, l.warehouseId, l.condition]));

type SellOrderDetailType = {
  id: string;
  status: SellOrderSummary['status'];
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  // The line set as loaded; the editor's save sends it back so a write since
  // (Pack mode's count, another save) is refused, not reverted. Absent from a
  // backend older than this bundle.
  linesVersion?: string;
  // Canonical part numbers this order has synced to the Market. Absent from a
  // backend older than this bundle.
  marketSyncedParts?: string[];
  archivedAt: string | null;
  closeReasonId: string | null;
  // Set once the order has been Done, and kept through a reopen. Absent from
  // a backend older than this bundle.
  doneAt?: string | null;
  createdBy: string | null;
  currency: Currency;
  fxRateToUsd: number;
  fxSource: string;
  customer: { id: string; name: string; short: string; region: string };
  lines: SellOrderLine[];
  subtotal: number;        // USD
  total: number;           // USD
  nativeSubtotal: number;  // order currency
  nativeTotal: number;
  // Set once the final total was negotiated down (or up) via adjust-price.
  // preAdjustNativeTotal is the first pre-negotiation total (badge baseline).
  priceAdjustment: {
    preAdjustNativeTotal: number;
    adjustedAt: string;
    adjustedBy: { id: string; name: string } | null;
  } | null;
  statusMeta: StatusMetaMap;
  // Absent from a backend older than this bundle.
  money?: SellOrderMoney;
  // Absent from a backend older than this bundle; nothing waits on it then.
  signoff?: SellOrderSignoff;
  // The order's own files, apart from the per-status evidence. Absent from a
  // backend older than this bundle.
  attachments?: SellAttachment[];
};

// Driven by sell_order_statuses; ids match sell_orders.status CHECK constraint.
type SellStatusId = SellOrderSummary['status'];

const toneFor  = (s: string) => sellOrderStatuses.find(o => o.id === s)?.tone  ?? 'muted';

// Closed & Done are the terminal statuses — orders that have left the working
// pipeline. They're hidden from the default list (which shows only orders still
// in flight: Draft / Shipped / Awaiting payment); the "Show closed & done"
// toggle reveals them.
const CLOSED_DONE_STATUSES = new Set<SellStatusId>(['Done', 'Closed']);

type SellOrdersProps = {
  onNewFromInventory?: () => void;
  onToast?: (msg: string, kind?: 'success' | 'error') => void;
};

export function DesktopSellOrders({ onNewFromInventory, onToast }: SellOrdersProps = {}) {
  const { t, locale } = useT();
  const mayWork = useMayWork('sellorders.view');
  const mayOpenCase = useMayWork('aftersales.view');
  const [orders, setOrders] = useState<SellOrderSummary[]>([]);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | SellStatusId>('all');
  const [search, setSearch] = useState('');
  // Off by default: the list opens on active orders only. Turning it on reveals
  // the terminal ones (Done / Closed) and also pulls in archived orders, so the
  // detail-modal Archive action never strands an order out of reach.
  const [showClosedDone, setShowClosedDone] = usePersisted<boolean>('desktop.sellOrders.showClosedDone', false);
  // A Home row opens the list on one status.
  useEffect(() => {
    const status = takeHashParam('status');
    if (status && sellOrderStatuses.some(o => o.id === status)) setStatusFilter(status as SellStatusId);
  }, []);
  const [exporting, setExporting] = useState(false);
  const { path } = useRoute();

  const listQuery = useMemo(() => {
    const p = new URLSearchParams();
    if (statusFilter !== 'all') p.set('status', statusFilter);
    if (showClosedDone) p.set('includeArchived', 'true');
    return p.toString();
  }, [statusFilter, showClosedDone]);

  const runExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      await api.download(`/api/sell-orders/export?${listQuery}`, 'sell-orders.xlsx');
    } catch (e) {
      handleFetchError(e);
    } finally {
      setExporting(false);
    }
  };
  // `/edit` is the old editor's address; links to it still open the order.
  const detailMatch = match('/sell-orders/:id', path) ?? match('/sell-orders/:id/edit', path);
  const packMatch = matchSellOrderPack(path);
  const open: { id: string; mode: 'detail' | 'pack' } | null =
    detailMatch ? { id: detailMatch.id, mode: 'detail' }
    : packMatch ? { id: packMatch.id, mode: 'pack' }
    : null;

  // An open order replaces the list but this component stays mounted, so the
  // filters survive — and the list refetches on every return, which is what
  // shows a save, archive or discard made on the page.
  const listShown = !open;
  // The tiles count every order in scope, not the pages the list has loaded;
  // summing the list capped them at the API's first page.
  const [serverStats, setServerStats] = useState<Record<string, { count: number; revenue: number }> | null>(null);
  useEffect(() => {
    if (!listShown) return;
    let alive = true;
    // Search and the closed/done toggle filter client-side, so the list holds
    // every order in scope, a page at a time; the first page paints at once.
    forEachKeysetPage<SellOrderSummary>(
      cursor => api.get<{ rows: SellOrderSummary[]; nextCursor: string | null }>(
        `/api/sell-orders?${listQuery}&limit=200${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`,
      ).then(r => ({ items: r.rows, nextCursor: r.nextCursor ?? null })),
      (items, { first }) => {
        if (!alive) return false;
        setOrders(prev => first ? items : [...prev, ...items]);
        setLoadedOnce(true);
      },
    )
      .catch(handleFetchError)
      .finally(() => { if (alive) setLoadedOnce(true); });
    api.get<{ byStatus: Record<string, { count: number; revenue: number }> }>(
      `/api/sell-orders/stats${showClosedDone ? '?includeArchived=true' : ''}`,
    )
      .then(r => { if (alive) setServerStats(r.byStatus); })
      // An older backend has no /stats; the tiles fall back to the list.
      .catch(() => { if (alive) setServerStats(null); });
    return () => { alive = false; };
  }, [listQuery, listShown, showClosedDone]);

  // The page shares the list's scroll box; opening an order from far down the
  // list would otherwise land mid-page.
  const openId = open?.id ?? null;
  useLayoutEffect(() => {
    if (openId) document.querySelector('.main > .page')?.scrollTo(0, 0);
  }, [openId]);

  const visible = useMemo(() => {
    let list = orders;
    // Hide terminal orders from the default all-status view unless the toggle
    // is on. A specific status pick is an explicit request, so don't prune it.
    if (!showClosedDone && statusFilter === 'all') {
      list = list.filter(o => !CLOSED_DONE_STATUSES.has(o.status));
    }
    if (!search.trim()) return list;
    const q = search.toLowerCase();
    return list.filter(o =>
      o.id.toLowerCase().includes(q) || o.customer.name.toLowerCase().includes(q),
    );
  }, [orders, search, showClosedDone, statusFilter]);

  const stats = useMemo(() => {
    const m: Record<string, { count: number; revenue: number }> = {};
    for (const o of sellOrderStatuses) m[o.id] = { count: 0, revenue: 0 };
    if (serverStats) {
      for (const [status, v] of Object.entries(serverStats)) if (m[status]) m[status] = v;
      return m;
    }
    // Guard: if lookups didn't load, or an order carries an unknown status,
    // skip it rather than crashing the page.
    orders.forEach(o => {
      const entry = m[o.status];
      if (!entry) return;
      entry.count++;
      entry.revenue += o.total;
    });
    return m;
  }, [orders, serverStats]);

  if (open?.mode === 'pack') {
    return <DesktopSellOrderPack key={open.id} id={open.id} onToast={onToast} />;
  }
  if (open) {
    return <SellOrderDetail key={open.id} id={open.id} onToast={onToast} />;
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('sellOrders')}</h1>
          {mayWork && <div className="page-sub">{t('sellOrdersSub')}</div>}
          <ViewOnlyNote access="sellorders.view" />
        </div>
        <div className="page-actions">
          <button className="btn" onClick={runExport} disabled={exporting}>
            <Icon name="download" size={14} /> {exporting ? `${t('export')}…` : t('export')}
          </button>
          {mayWork && onNewFromInventory && (
            <button className="btn accent" onClick={onNewFromInventory}>
              <Icon name="plus" size={14} /> {t('sodNewFromInventory')}
            </button>
          )}
        </div>
      </div>

      {/* Status pipeline tiles — click to filter, matches design's so-stat */}
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${sellOrderStatuses.length || 4}, 1fr)`, gap: 12 }}>
        {sellOrderStatuses.map(({ id: s }) => {
          const active = statusFilter === s;
          return (
            <button
              key={s}
              type="button"
              className="so-stat"
              onClick={() => setStatusFilter(active ? 'all' : s)}
              style={{
                ...(active ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 3px var(--accent-soft)' } : {}),
                fontFamily: 'inherit', textAlign: 'left',
              }}
            >
              <div className="so-stat-head">
                <span className={'chip ' + toneFor(s) + ' dot'} style={{ fontSize: 10.5 }}>{sellStatusLabel(s, t, true)}</span>
              </div>
              <div className="so-stat-num">{stats[s].count}</div>
              <div className="so-stat-sub">{fmtUSD0(stats[s].revenue, locale)}</div>
            </button>
          );
        })}
      </div>

      <div className="card">
        <div className="card-head" style={{ flexWrap: 'wrap', gap: 12 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <select
              className="select"
              style={{ width: 160, height: 32, fontSize: 12.5, padding: '0 12px' }}
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value as typeof statusFilter)}
            >
              <option value="all">{t('invAllStatuses')}</option>
              {sellOrderStatuses.map(o => <option key={o.id} value={o.id}>{sellStatusLabel(o.id, t)}</option>)}
            </select>
          </div>
          <div style={{ position: 'relative' }}>
            <Icon name="search" size={13} style={{
              position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)',
              color: 'var(--fg-subtle)',
            }} />
            <input
              className="input"
              placeholder={t('soSearchPlaceholder')}
              value={search}
              onChange={e => setSearch(e.target.value)}
              style={{ paddingLeft: 30, height: 32, fontSize: 12.5, width: 260 }}
            />
          </div>
          <button
            className="btn"
            onClick={() => setShowClosedDone(v => !v)}
            aria-pressed={showClosedDone}
            disabled={statusFilter !== 'all'}
            title={statusFilter !== 'all'
              ? t('closedDoneToggleAllOnly')
              : showClosedDone ? t('hideClosedDoneSOs') : t('showClosedDoneSOs')}
            style={{
              marginLeft: 'auto',
              height: 32, fontSize: 12.5, display: 'inline-flex', alignItems: 'center', gap: 6,
              background: showClosedDone ? 'var(--bg-soft)' : undefined,
              borderColor: showClosedDone ? 'var(--border-strong)' : undefined,
              color: showClosedDone ? 'var(--fg)' : 'var(--fg-muted)',
            }}
          >
            <Icon name="check2" size={12} />
            {showClosedDone ? t('hideClosedDoneBtn') : t('showClosedDoneBtn')}
          </button>
        </div>

        <div className="table-scroll">
          {!loadedOnce ? (
            <TableSkeleton rows={8} cols={10} />
          ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{t('soColOrder')}</th>
                <th>{t('fieldCustomer')}</th>
                <th>{t('soColCreated')}</th>
                <th>{t('soColUpdated')}</th>
                <th className="num">{t('lines')}</th>
                <th className="num">{t('sodUnits')}</th>
                <th className="num">{t('eoTotal')}</th>
                <th className="num">{t('soColDue')}</th>
                <th>{t('status')}</th>
                <th className="col-actions">{t('actions')}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map(o => (
                <tr
                  key={o.id}
                  className="row-hover"
                  style={{ cursor: 'pointer', opacity: o.archivedAt ? 0.55 : 1 }}
                  onClick={() => navigate('/sell-orders/' + o.id)}
                >
                  <td className="mono" style={{ fontWeight: 600, fontSize: 11.5 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <RouteLink to={'/sell-orders/' + o.id} className="rec-link">{o.id}</RouteLink>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          shareOrCopy({
                            url: `${location.origin}${location.pathname}#/sell-orders/${o.id}`,
                            title: t('shareOrder'),
                            copiedMsg: t('orderIdCopied'),
                            failedMsg: t('orderIdCopyFailed'),
                            onToast,
                          });
                        }}
                        aria-label={t('shareOrder')}
                        title={t('shareOrder')}
                        style={{ background: 'transparent', border: 'none', color: 'var(--fg-subtle)', padding: 0, marginLeft: 2, lineHeight: 0, cursor: 'pointer', verticalAlign: 'middle' }}
                      >
                        <Icon name="paperclip" size={12} />
                      </button>
                      {o.archivedAt && (
                        <span className="chip muted" style={{ fontSize: 10, padding: '1px 6px', marginLeft: 6 }}>
                          <Icon name="box" size={9} style={{ marginRight: 3 }} />
                          archived
                        </span>
                      )}
                    </span>
                  </td>
                  <td>
                    <div style={{ fontWeight: 500, display: 'flex', alignItems: 'center', gap: 6 }}>
                      {o.customer.name}
                      {o.notes?.trim() && <NoteHint note={o.notes.trim()} />}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--fg-subtle)' }}>{o.customer.region}</div>
                  </td>
                  <td className="muted nowrap">{fmtDateShort(o.createdAt, locale)}</td>
                  <td className="muted nowrap">{fmtDateShort(o.updatedAt, locale)}</td>
                  <td className="num mono">{o.lineCount}</td>
                  <td className="num mono">{o.qty}</td>
                  <td className="num mono" style={{ fontWeight: 600 }}>
                    {o.adjusted && (
                      <span
                        className="chip warn"
                        title={t('soAdjustedListTooltip')}
                        style={{ fontSize: 9.5, padding: '1px 5px', marginRight: 6, verticalAlign: 'middle' }}
                      >
                        {t('soAdjustedShort')}
                      </span>
                    )}
                    {fmtOrderTotal0(o.nativeTotal, o.currency, o.total, locale)}
                    {!!o.feesUsd && (
                      <span style={{ display: 'block', fontSize: 11.5, fontWeight: 400, color: 'var(--fg-subtle)' }}>
                        {t('feesInList', { amount: fmtUSD(o.feesUsd, locale) })}
                      </span>
                    )}
                  </td>
                  <td className="num"><DueCell o={o} locale={locale} /></td>
                  <td><span className={'chip dot ' + toneFor(o.status)}>{sellStatusLabel(o.status, t, true)}</span></td>
                  <td className="col-actions" onClick={e => e.stopPropagation()}>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <RouteLink to={'/sell-orders/' + o.id} className="btn icon sm" title={t('soViewTooltip')}>
                        <Icon name="eye" size={12} />
                      </RouteLink>
                      {mayOpenCase && CASEABLE_SELL_STATUSES.has(o.status) && (
                        <RouteLink to={afterSalesNewPath(o.id)} className="btn icon sm" title={t('soAfterSalesOpen')} aria-label={t('soAfterSalesOpen')}>
                          <Icon name="refresh" size={12} />
                        </RouteLink>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {visible.length === 0 && (
                <tr>
                  <td colSpan={10} style={{ padding: 40, textAlign: 'center', color: 'var(--fg-subtle)' }}>
                    No orders match these filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          )}
        </div>
      </div>
    </>
  );
}

// ─── Money rows ──────────────────────────────────────────────────────────────
// Under the order's total: what the customer paid in the order's currency,
// what is left, and the margin on the goods — coloured by sign, never by
// default green.
function MoneyRows({ money, currency, status, locale }: {
  money: SellOrderMoney; currency: string; status: string; locale: string;
}) {
  const { t } = useT();
  const b = money.balanceDue == null ? null : balanceState(money.balanceDue);
  return (
    <div className="so-money">
      {money.received != null && (
        <div className="so-row">
          <span>{t('soMoneyReceived')}</span>
          <span className="mono">{fmtMoney(money.received, currency, locale)}</span>
        </div>
      )}
      {b ? (
        <div className="so-row">
          <span>{t('soMoneyBalanceDue')}</span>
          {b.key === 'soMoneyRemaining'
            ? <span className="chip warn mono" style={{ fontSize: 11.5 }}>{t(b.key, { amt: fmtMoney(b.amount, currency, locale) })}</span>
            : <span className={'chip ' + b.tone} style={{ fontSize: 11.5 }}>{t(b.key, { amt: fmtMoney(b.amount, currency, locale) })}</span>}
        </div>
      ) : money.received != null && (status === 'Draft' || status === 'Packing') && (
        <div className="so-row muted" style={{ fontSize: 11.5 }}>
          <span>{t('soMoneyBalanceDue')}</span>
          <span>{t('soMoneyNotDueYet')}</span>
        </div>
      )}
      {money.marginPct != null && (
        <div className="so-row" title={t('soMoneyMarginHint')}>
          <span>{t('soMoneyMargin')}</span>
          <span className="mono" style={{ color: signColor(money.profitUsd) }}>
            {money.marginPct.toFixed(1)}% · {fmtUSD(money.profitUsd, locale)}
          </span>
        </div>
      )}
    </div>
  );
}

// ─── Due ─────────────────────────────────────────────────────────────────────
// What the customer still owes, in the order's currency, and by when — so the
// Awaiting payment filter reads as a collections list. A Done order nobody
// recorded a receipt for says so here too.
function DueCell({ o, locale }: { o: SellOrderSummary; locale: string }) {
  const { t } = useT();
  const m = o.money;
  if (m?.doneUnpaid) {
    return <span className="chip neg" title={t('soDoneUnpaid')} style={{ fontSize: 10.5 }}>{t('soNoReceiptChip')}</span>;
  }
  if (!m || m.balanceDue == null) return <span className="muted">—</span>;
  const b = balanceState(m.balanceDue);
  const overdue = !!o.dueDate && b.key === 'soMoneyRemaining' && o.dueDate < todayIso();
  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', gap: 1 }}>
      {b.key === 'soMoneyRemaining'
        ? <span className="mono" style={{ fontWeight: 600 }}>{fmtMoney(b.amount, o.currency, locale)}</span>
        : <span className={'chip ' + b.tone} style={{ fontSize: 10.5 }}>{t(b.key, { amt: fmtMoney(b.amount, o.currency, locale) })}</span>}
      {o.dueDate && b.key === 'soMoneyRemaining' && (
        <span style={{ fontSize: 11, color: overdue ? 'var(--neg)' : 'var(--fg-subtle)', whiteSpace: 'nowrap' }}>
          {t(overdue ? 'soDueOverdue' : 'soDueBy', { date: fmtDateShort(o.dueDate + 'T00:00:00', locale) })}
        </span>
      )}
    </span>
  );
}

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// ─── Note hint ───────────────────────────────────────────────────────────────
// The order's internal notes behind an icon beside the customer, so a row
// says it has one without being opened.  Memoized: the list re-renders on
// every search keystroke, and a row's note doesn't change with it.
const NoteHint = memo(function NoteHint({ note }: { note: string }) {
  const { t } = useT();
  const anchor = useRef<HTMLButtonElement | null>(null);
  const descId = useId();
  const [hover, setHover] = useState(false);
  // A click, a tap or keyboard focus pins the card; hover shows it only while
  // the pointer is there.
  const [pinned, setPinned] = useState(false);
  const open = hover || pinned;

  const close = useCallback(() => {
    setHover(false);
    setPinned(false);
  }, []);

  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-label={t('ieInternalNotes')}
        aria-describedby={descId}
        // Mouse only: a touch "hover" never gets its leave, so a tapped card
        // could not be closed by tapping the icon again.
        onPointerEnter={e => { if (e.pointerType === 'mouse') setHover(true); }}
        onPointerLeave={e => { if (e.pointerType === 'mouse') setHover(false); }}
        // A mouse click focuses the button too, and its click does the
        // pinning; only keyboard focus pins here.
        onFocus={e => { if (focusVisible(e.currentTarget)) setPinned(true); }}
        onBlur={() => setPinned(false)}
        // Not the row's click: that opens the order.
        onClick={e => { e.stopPropagation(); setPinned(p => !p); }}
        // The padding widens a 13px target in a row whose every other pixel
        // opens the order; the margin keeps the layout as it was.
        style={{
          background: 'transparent', border: 'none', color: 'var(--fg-subtle)',
          padding: 4, margin: -4, lineHeight: 0, cursor: 'pointer',
        }}
      >
        <Icon name="note" size={13} />
        {/* Always present, so a screen reader hears the note on the button
            itself instead of depending on a card it can't see. */}
        <span id={descId} hidden>{note}</span>
      </button>
      {open && <NoteCard anchor={anchor} note={note} onClose={close} />}
    </>
  );
});

// `:focus-visible` in `matches()` throws before Safari 15.4.
function focusVisible(el: Element): boolean {
  try {
    return el.matches(':focus-visible');
  } catch {
    return false;
  }
}

// Portalled: an archived row's `opacity` would otherwise fade the card with it.
// It takes no pointer: hanging below its row, it covers the next row's icon,
// and a card the mouse could enter would block running down the column.
function NoteCard({ anchor, note, onClose }: {
  anchor: RefObject<HTMLButtonElement | null>;
  note: string;
  onClose: () => void;
}) {
  const { t } = useT();
  const ref = useRef<HTMLDivElement | null>(null);
  const pos = useFixedPopover(anchor, ref, { align: 'left', gap: 6 }, onClose);
  // Here, not in NoteHint: the card exists only while open, so with two open
  // the one opened last is the one Escape closes.
  useEscapeKey(onClose);

  // Taking no pointer, the card lets a press through to the row beneath it.
  // The press still dismisses the card, but its click must not then open
  // that other row's order.
  const shown = !!pos && !pos.hidden;
  useEffect(() => {
    if (!shown) return;
    const onDown = (e: PointerEvent) => {
      const box = ref.current?.getBoundingClientRect();
      if (!box || e.clientX < box.left || e.clientX > box.right
        || e.clientY < box.top || e.clientY > box.bottom) return;
      const swallow = (c: MouseEvent) => { c.stopPropagation(); c.preventDefault(); };
      window.addEventListener('click', swallow, { capture: true, once: true });
      // A press dragged off before release fires no click; the swallow must
      // not wait around for the next one.
      window.addEventListener('pointerdown', () => window.removeEventListener('click', swallow, true),
        { capture: true, once: true });
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [shown]);

  return createPortal(
    <div
      ref={ref}
      aria-hidden="true"
      style={{
        position: 'fixed', top: pos?.top ?? 0, left: pos?.left ?? 0, maxHeight: pos?.maxHeight,
        visibility: shown ? 'visible' : 'hidden', pointerEvents: 'none', overflow: 'hidden',
        width: 'max-content', minWidth: 160, maxWidth: 320,
        padding: '10px 12px',
        background: 'var(--bg-elev)', border: '1px solid var(--border)', borderRadius: 10,
        boxShadow: '0 12px 28px rgba(15,23,42,0.14)', zIndex: 90,
      }}
    >
      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--fg-subtle)', marginBottom: 4 }}>
        {t('ieInternalNotes')}
      </div>
      {/* Clamped, not scrolled: a card that takes no pointer can't be scrolled.
          The order page has the rest. */}
      <div style={{
        fontSize: 12.5, lineHeight: 1.5, color: 'var(--fg)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
        display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 14, overflow: 'hidden',
      }}>
        {note}
      </div>
    </div>,
    document.body,
  );
}

// ─── Download menu ───────────────────────────────────────────────────────────
// Three exports off one order behind one button, and they go to different
// people: the bid sheet is emailed to a vendor, the packing lists stay in the
// warehouse. Separate files so the vendor's copy never carries the picking
// checklist.
//
// The warehouse picker narrows both packing lists, never the bid sheet: a
// vendor prices the whole order. 'Unassigned' is the backend's own tab name
// for lines with no warehouse.
function DownloadMenu({ orderId, lines }: { orderId: string; lines: SellOrderLine[] }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [warehouse, setWarehouse] = useState('');
  // A line held at 0 has no row on either packing list, so a warehouse holding
  // only those would download as a 400.
  const warehouses = useMemo(() => packWarehouseOptions(lines.filter(isPackable)), [lines]);
  const nothingToPack = warehouses.length === 0;
  // A picked warehouse the order no longer has (a line was moved) falls back
  // to All rather than 400ing.
  const picked = warehouses.includes(warehouse) ? warehouse : '';
  // A second click while a file is being prepared would only download it twice.
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setOpen(false); trigger.current?.focus(); }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const download = (kind: 'price-template' | 'packing-list', byPo = false) => async () => {
    const params = new URLSearchParams();
    if (kind === 'packing-list') {
      if (byPo) params.set('groupBy', 'po');
      if (picked) params.set('warehouse', picked);
    }
    const qs = params.toString() ? `?${params}` : '';
    const name = `${orderId}-${kind}${byPo ? '-by-po' : ''}.xlsx`;
    setOpen(false);
    setBusy(true);
    try {
      await api.download(`/api/sell-orders/${orderId}/${kind}${qs}`, name);
    } catch (e) {
      handleFetchError(e);
    } finally {
      setBusy(false);
    }
  };

  const row = (icon: IconName, label: string, hint: string, disabled: boolean, onClick: () => void) => (
    <button type="button" role="menuitem" className="so-download-row" disabled={disabled} onClick={onClick}>
      <Icon name={icon} size={15} />
      <span>
        <span className="so-download-label">{label}</span>
        <span className="so-download-hint">{hint}</span>
      </span>
    </button>
  );
  const packHint = (key: string) => t(nothingToPack ? 'soNothingToPackHint' : key);

  return (
    <div className="so-download" ref={wrap}>
      <button
        ref={trigger}
        type="button"
        className="btn"
        style={{ whiteSpace: 'nowrap' }}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy}
        onClick={() => setOpen(o => !o)}
      >
        <Icon name="download" size={14} /> {t('soDownload')} <Icon name="chevronDown" size={13} />
      </button>
      {open && (
        <div className="so-download-pop" role="menu">
          {row('dollar', t('soDownloadPriceTemplate'), t('soDownloadPriceTemplateHint'), false, download('price-template'))}
          {row('box', t('soDownloadPackingList'), packHint('soDownloadPackingListHint'), nothingToPack, download('packing-list'))}
          {row('box', t('soDownloadPackingListByPo'), packHint('soDownloadPackingListByPoHint'), nothingToPack, download('packing-list', true))}
          {warehouses.length > 1 && (
            <label className="so-download-warehouse" title={t('soPackWarehouseHint')}>
              <span>{t('warehouse')}</span>
              <select className="select" value={picked} onChange={e => setWarehouse(e.target.value)}>
                <option value="">{t('soPackAllWarehouses')}</option>
                {warehouses.map(w => (
                  <option key={w} value={w}>{w === UNASSIGNED ? t('sodNoWarehouse') : w}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Line rendering ──────────────────────────────────────────────────────────
// Shared by the read-only and the edit tables. PO references link only in view
// mode: the edit page has no leave guard, so a link there would drop unsaved
// edits.
type ItemCellLine = LineSpec & {
  category: SellOrderLine['category'];
  label: string;
  partNumber: string | null;
  condition: string | null;
  sourceOrderId?: string | null;
  sourceLineNo?: number | null;
  found?: FoundMark;
};

function LineItemCell({ line, lineNo, sub, showPo, showLineNo }: {
  line: ItemCellLine;
  // The product's # on this sell order — the number its items are labelled
  // with. Null for a line added in the editor: the save numbers it.
  lineNo: number | null;
  // The spec text snapshot saved with the line — shown only when the lot
  // can't supply chips (a hand-typed line, a deleted lot, an "Other" item).
  sub: string | null;
  showPo: boolean;
  // By PO: the card already names the PO, so the line's # on it rides as a
  // badge by the name — a "#" column read as the sell order's own row number.
  showLineNo: boolean;
}) {
  const { t } = useT();
  // Condition stays in the text row, so the SSD/HDD chips don't repeat it.
  const chipLine = { ...line, condition: null };
  const po = showPo ? line.sourceOrderId : null;
  const n = line.sourceLineNo;
  const from = po && (n != null ? t('sodFromPOLine', { po, n }) : t('sodFromPO', { po }));
  return (
    <td>
      <div style={{ fontWeight: 500, fontSize: 13 }}>
        {lineNo === null ? (
          <span className="chip muted" style={{ fontSize: 10, padding: '1px 6px', marginRight: 8 }} title={t('sodLineNewTitle')}>
            {t('sodLineNew')}
          </span>
        ) : (
          <span
            className="mono"
            style={{ color: 'var(--fg-subtle)', fontWeight: 600, marginRight: 8 }}
            title={t('sodLineNoTitle', { n: lineNo })}
          >
            #{lineNo}
          </span>
        )}
        {line.label}
        {line.category === 'RAM' && line.shortCode && <ShortCodeChip code={line.shortCode} />}
        {showLineNo && n != null && line.sourceOrderId && (
          <span
            className="chip muted mono"
            style={{ fontSize: 10, padding: '1px 6px', marginLeft: 6 }}
            title={t('sodPoLineTitle', { po: line.sourceOrderId, n })}
          >
            {t('sodPoLineBadge', { n })}
          </span>
        )}
        {line.found && (
          <span
            className="chip warn found-chip"
            title={line.found.note ? t('sodFoundTitle', { note: line.found.note }) : undefined}
          >
            {t('sodFoundBadge')}
          </span>
        )}
      </div>
      {lineHasSpecChips(chipLine, true)
        ? <LineSpecChips line={chipLine} withType />
        : sub && <div style={{ fontSize: 11.5, color: 'var(--fg-muted)', marginTop: 3 }}>{sub}</div>}
      <div className="so-fold-meta">
        {line.category === 'RAM' && !line.shortCode && <span>{t('ramShortCode')}: {t('ramShortCodeUnknown')}</span>}
        <span className="mono so-line-pn">{line.partNumber ?? '—'}</span>
        {line.condition && (<><span>·</span><span>{line.condition}</span></>)}
        {po && (<><span>·</span>
          <RecordLink to={poLinePath(po, n)} className="mono rec-link">{from}</RecordLink>
        </>)}
      </div>
    </td>
  );
}

function ShortCodeChip({ code }: { code: string }) {
  const { t } = useT();
  return (
    <span className="chip mono so-short-code" title={t('ramShortCode')}>{code}</span>
  );
}

// What a folded row's chips say: each spec its lines share, and a spec they
// differ on as its values joined — RDIMM/LRDIMM.
function mergedSpec(lines: readonly ItemCellLine[]): ItemCellLine {
  const join = <K extends 'type' | 'classification' | 'rank' | 'speed'>(k: K) => {
    const vals = [...new Set(lines.map(l => l[k]).filter((v): v is string => !!v))];
    if (k === 'speed') vals.sort((a, b) => Number(a) - Number(b));
    return vals.length ? vals.join('/') : null;
  };
  return {
    ...lines[0]!, condition: null,
    type: join('type'), classification: join('classification'), rank: join('rank'), speed: join('speed'),
  };
}

// One RAM series folded into a row: its #s, the code and spec its lots carry,
// and the module family its part numbers share, each one listed on hover.
function FoldItemCell({ lines, nos, open, onToggle, showPo }: {
  lines: readonly ItemCellLine[];
  // Null for a line the save has yet to number.
  nos: readonly (number | null)[];
  open: boolean;
  onToggle: () => void;
  showPo: boolean;
}) {
  const { t } = useT();
  const first = lines[0]!;
  const saved = nos.filter((n): n is number => n != null);
  const codes = [...new Set(lines.map(l => l.shortCode).filter((c): c is string => !!c))];
  const parts = [...new Map(lines.filter(l => l.partNumber).map(l => [canonicalPartNumber(l.partNumber), l.partNumber!])).values()];
  const pos = showPo ? [...new Set(lines.map(l => l.sourceOrderId).filter((p): p is string => !!p))] : [];
  // Split so the list wraps between POs, never inside one.
  const [fromBefore, fromAfter] = t('sodFromPO').split('{po}');
  const conditions = [...new Set(lines.map(l => l.condition).filter((c): c is string => !!c))];
  return (
    <td>
      <div style={{ fontWeight: 500, fontSize: 13, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0 }}>
        <button
          type="button"
          className="so-fold-toggle"
          aria-expanded={open}
          title={t(open ? 'sodFoldCollapse' : 'sodFoldExpand')}
          onClick={onToggle}
        >
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
        </button>
        {saved.length > 0 && (
          <span className="mono" style={{ color: 'var(--fg-subtle)', fontWeight: 600, marginRight: 8 }}>
            #{noRange(saved)}
          </span>
        )}
        {saved.length < nos.length && (
          <span className="chip muted" style={{ fontSize: 10, padding: '1px 6px', marginRight: 8 }} title={t('sodLineNewTitle')}>
            {t('sodLineNew')}
          </span>
        )}
        {first.label}
        {codes.map(c => <ShortCodeChip key={c} code={c} />)}
      </div>
      <LineSpecChips line={mergedSpec(lines)} withType />
      <div className="so-fold-meta">
        <span className="mono" title={parts.join('\n')}>{ramFamilyLabel(first.partNumber!, ramFamily(first.partNumber)!)}</span>
        <span>·</span>
        <span title={parts.join('\n')}>
          {t('sodFoldLots', { n: lines.length })}
          {parts.length > 1 && <>, {t('sodFoldParts', { n: parts.length })}</>}
        </span>
        {conditions.length > 0 && (<><span>·</span><span>{conditions.join(' / ')}</span></>)}
        {pos.length > 0 && (<span className="mono so-fold-pos">
          {fromBefore}
          {pos.map((po, i) => <Fragment key={po}>{i > 0 && ' '}<span>{po}{i < pos.length - 1 && ','}</span></Fragment>)}
          {fromAfter}
        </span>)}
      </div>
    </td>
  );
}

type FoldRowLine = { line: ItemCellLine; warehouse: string | null; no: number | null; qty: number; price: number; lot: string | null; maxQty: number | null };

// A folded series' row: its lots' qty and total summed, and its unit price —
// one value, editable for all its lots at once, or the range they span, which
// is edited lot by lot once it is open.
function FoldRow({ rows, open, onToggle, lineGroup, currency, locale, onPrice, onPriceDone, onTake, moveBlocked }: {
  rows: readonly FoldRowLine[];
  open: boolean;
  onToggle: () => void;
  lineGroup: SellOrderLineGroupBy;
  currency: Currency;
  locale: string;
  // Set in the editor, as are the three below.
  onPrice?: (price: number) => void;
  onPriceDone?: () => void;
  onTake?: (mode: TakeMode) => void;
  moveBlocked?: string | null;
}) {
  const { t } = useT();
  const prices = [...new Set(rows.map(r => r.price))].sort((a, b) => a - b);
  const qty = rows.reduce((a, r) => a + r.qty, 0);
  const total = rows.reduce((a, r) => a + r.qty * r.price, 0);
  // A lot on two lines, at two prices, counts once.
  const maxQty = rows.every(r => r.maxQty != null)
    ? [...new Map(rows.map(r => [r.lot, Math.max(0, r.maxQty!)])).values()].reduce((a, n) => a + n, 0) : null;
  const warehouses = [...new Set(rows.map(r => r.warehouse ?? t('sodNoWarehouse')))];
  return (
    <tr className="so-fold-row">
      <FoldItemCell
        lines={rows.map(r => r.line)}
        nos={rows.map(r => r.no)}
        open={open}
        onToggle={onToggle}
        showPo={lineGroup !== 'po'}
      />
      {lineGroup !== 'warehouse' && <td style={{ fontSize: 12 }}>{warehouses.join(', ')}</td>}
      <td className="num mono">
        {qty}
        {onPrice && maxQty != null && <span style={{ fontSize: 10.5, color: 'var(--fg-subtle)', marginLeft: 6 }}>/ {maxQty}</span>}
      </td>
      <td className="num mono">
        {onPrice && prices.length === 1 ? (
          <input
            className="so-mini-input"
            type="number"
            step="0.01"
            value={prices[0]}
            onChange={e => onPrice(Number(e.target.value) || 0)}
            onBlur={onPriceDone}
            style={{ width: 90 }}
          />
        ) : prices.length === 1 ? fmtMoney(prices[0]!, currency, locale) : (
          <span title={t('sodFoldMixedTitle')}>
            {fmtMoney(prices[0]!, currency, locale)}–{fmtMoney(prices[prices.length - 1]!, currency, locale)}
          </span>
        )}
      </td>
      <td className="num mono" style={{ fontWeight: 500 }}>{fmtMoney(total, currency, locale)}</td>
      {onPrice && (
        <td className="so-line-actions">
          {onTake && <SellOrderRowMenu onTake={onTake} moveBlocked={moveBlocked ?? null} />}
        </td>
      )}
    </tr>
  );
}

function LineGroupHead({ group, by }: {
  group: SellOrderLineGroup<unknown>;
  by: 'warehouse' | 'po';
}) {
  const { t } = useT();
  return (
    <div className="so-wh-head">
      {by === 'po' ? (
        <>
          <Icon name="history" size={12} />
          {group.poId === null
            ? <span>{t('sodNoPo')}</span>
            : <RecordLink to={'/purchase-orders/' + group.poId} className="mono rec-link">{group.poId}</RecordLink>}
        </>
      ) : (
        <>
          <Icon name="warehouse" size={12} />
          <span>{group.warehouse ?? t('sodNoWarehouse')}</span>
        </>
      )}
      <span className="so-wh-count">{group.items.length}</span>
    </div>
  );
}

const GROUP_LABEL = { warehouse: 'sodGroupByWarehouse', po: 'sodGroupByPo', none: 'sodGroupCombined' } as const;

function LineGroupSwitch({ value, onChange }: {
  value: SellOrderLineGroupBy;
  onChange: (v: SellOrderLineGroupBy) => void;
}) {
  const { t } = useT();
  return (
    <div className="seg so-group-seg" role="group" aria-label={t('sodGroupLabel')}>
      {(['warehouse', 'po', 'none'] as const).map(v => (
        <button
          key={v}
          type="button"
          className={value === v ? 'active' : ''}
          aria-pressed={value === v}
          onClick={() => onChange(v)}
        >
          {t(GROUP_LABEL[v])}
        </button>
      ))}
    </div>
  );
}

// ─── Detail page ─────────────────────────────────────────────────────────────
// An open order is the full builder (same as a new sell order): re-pick the
// customer, edit line qty / unit price, drop lines, plus advance the status and
// edit internal notes. Saved via PATCH /sell-orders/:id. Done and Closed are
// locked, so they read as a record whose notes still save alone.
function SellOrderDetail({ id, onToast }: {
  id: string;
  onToast?: (msg: string, kind?: 'success' | 'error') => void;
}) {
  const recActions = useRecordActions('so', id, { label: id });
  const { t, locale } = useT();
  const { user } = useAuth();
  const mayWork = useMayWork('sellorders.view');
  const mayOpenCase = useMayWork('aftersales.view');
  const can = useCan();
  const showCases = can('aftersales.view');
  // Lots Inventory's "Add to sell order" left for this order to append. That
  // path only wants a line save out of the page, so the lifecycle exits
  // (Archive / Discard / Unarchive) are hidden while it is in play. Held in
  // state: the stash is cleared on unmount, and StrictMode's rehearsal unmount
  // keeps state.
  const [prefillEntry, setPrefillEntry] = useState(() => peekSellOrderPrefill(id));
  const prefill = prefillEntry?.items;
  useEffect(() => () => clearSellOrderPrefill(id), [id]);
  const [lineGroup, setLineGroup] = usePreference('sellOrders.lineGroup', 'warehouse');

  const toList = () => navigate('/sell-orders');
  // The page stays on the order after a save, so the prefill's errand ends here
  // and the lifecycle exits come back.
  const afterSave = () => {
    prefillEntry?.onSaved?.();
    if (prefillEntry) {
      clearSellOrderPrefill(id);
      setPrefillEntry(null);
      setPrefillAllPresent(false);
    }
    onToast?.(t('invAddToSoSavedToast', { id }), 'success');
    refreshOrder();
  };
  const [order, setOrder] = useState<SellOrderDetailType | null>(null);
  const [draft, setDraft] = useState<{
    status: SellOrderDetailType['status'];
    notes: string;
    customerId: string;
    currency: Currency;
    lines: EditLine[];
  } | null>(null);
  // FX snapshot for the draft's currency (null for USD or until it loads).
  const [fx, setFx] = useState<FxInfo | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [saving, setSaving] = useState(false);
  // Per-status evidence — loaded from the order, mutated live by the dialog,
  // and used to render paperclip badges on each step.
  const [statusMeta, setStatusMeta] = useState<StatusMetaMap | null>(null);
  // Pending transition into a meta-status. null = no dialog showing.
  const [pending, setPending] = useState<MetaStatus | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  // Saved lines already ticked in Pack mode. Removing one drops its tick on
  // save, so the ✕ asks first.
  const [packedIds, setPackedIds] = useState<ReadonlySet<string>>(new Set());
  const [confirmRemove, setConfirmRemove] = useState<EditLine | null>(null);
  // A manager asked a lot line for more than the lot has free: the shelf had
  // more than the ERP counted. Confirming adds the rest as found units, $0.
  // `spare` is what the product's found lots can still give this order;
  // `qtyText` is text so the field can sit empty while a number is retyped.
  // `already` is how many turned out to be found when the server was asked.
  const [foundAsk, setFoundAsk] = useState<{
    line: EditLine; free: number; spare: number; qtyText: string; note: string; busy: boolean; already?: number;
  } | null>(null);
  const [adding, setAdding] = useState(false);
  const [unarchiving, setUnarchiving] = useState(false);
  // Close (Draft/Shipped/Awaiting → Closed) and Reopen (Closed → Draft).
  // Both go through dedicated dialogs because the backend gates differ from
  // the standard meta-status dialog: Close needs a structured reason +
  // freeform note; Reopen needs a freeform note (and clears the reason).
  const [showCloseDialog, setShowCloseDialog] = useState(false);
  const [showReopenDialog, setShowReopenDialog] = useState(false);
  // Bumped after a Close/Reopen succeeds so the order effect re-fetches —
  // simpler than pulling a stale callback through the dialog props.
  const [refreshKey, setRefreshKey] = useState(0);
  const [refreshing, setRefreshing] = useState(true);
  const refreshOrder = () => {
    setRefreshing(true);
    setRefreshKey(k => k + 1);
  };
  // Bumped after every successful mutation so <SellOrderHistory> re-fetches.
  const [historyKey, setHistoryKey] = useState(0);
  // Only the money moves when a receipt is recorded or linked: re-reading the
  // whole order would reset a draft being edited.
  const refreshMoney = () => {
    api.get<{ order: SellOrderDetailType }>(`/api/sell-orders/${id}`)
      .then(r => setOrder(o => o && o.id === r.order.id ? { ...o, money: r.order.money } : o))
      .catch(handleFetchError);
    setHistoryKey(k => k + 1);
  };
  // Inline negotiated-total editor. An applied target becomes part of the
  // draft (`pendingAdjust`) and is applied on Save alongside the other edits.
  const [adjusting, setAdjusting] = useState(false);
  const [adjustInput, setAdjustInput] = useState('');
  const [pendingAdjust, setPendingAdjust] = useState<number | null>(null);
  const prefilled = useRef(false);
  const [prefillAllPresent, setPrefillAllPresent] = useState(false);
  // What the next line save is checked against: the version loaded, then the
  // one each save of this session wrote.
  const linesBase = useRef<string | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    api.get<{ order: SellOrderDetailType }>(`/api/sell-orders/${id}`)
      .then(r => {
        if (!alive) return;
        setOrder(r.order);
        setStatusMeta(r.order.statusMeta);
        linesBase.current = r.order.linesVersion;
        const loaded = r.order.lines.map(toEditLine);
        // Marked here, past the `alive` check, not when the effect starts:
        // StrictMode's discarded first run would otherwise eat the prefill.
        const canPrefill = !!prefill && !prefilled.current
          && r.order.status !== 'Done' && r.order.status !== 'Closed';
        // The rate for a CNY order loads after this, so its prefilled lots
        // start at 0 as before; a USD order's start at their sell price.
        const merged = canPrefill
          ? mergeSellable(loaded, prefill, r.order.currency === 'USD' ? v => v : null)
          : { lines: loaded, changed: 0 };
        if (canPrefill) {
          prefilled.current = true;
          setPrefillAllPresent(merged.changed === 0);
        }
        setDraft({
          status: r.order.status,
          notes: r.order.notes ?? '',
          customerId: r.order.customer.id,
          currency: r.order.currency,
          lines: merged.lines,
        });
        setPendingAdjust(null);
        setAmendReason(null);
      })
      .catch(handleFetchError)
      .finally(() => { if (alive) setRefreshing(false); });
    return () => { alive = false; };
  }, [id, refreshKey]);

  // Only feeds the confirm: a failed read means no confirm, not a broken editor.
  useEffect(() => {
    if (!mayWork) return;
    let alive = true;
    api.get<{ lines: { lineId: string; packedAt: string | null }[] }>(`/api/sell-orders/${id}/pack`)
      .then(r => { if (alive) setPackedIds(new Set(r.lines.filter(l => l.packedAt).map(l => l.lineId))); })
      .catch(() => { if (alive) setPackedIds(new Set()); });
    return () => { alive = false; };
  }, [id, refreshKey, mayWork]);

  // Keep an FX snapshot for whatever currency the draft is in, so totals can
  // show a USD-equivalent and saves re-price against a fresh rate.
  const draftCurrency = draft?.currency ?? 'USD';
  useEffect(() => {
    if (draftCurrency === 'USD' || !mayWork) { setFx(null); return; }
    let alive = true;
    fetchRateToUsd(draftCurrency)
      .then(info => { if (alive) setFx(info); })
      .catch(handleFetchError);
    return () => { alive = false; };
  }, [draftCurrency, mayWork]);

  // Customer list — the editor re-picks the customer.
  useEffect(() => {
    if (!mayWork) return;
    let alive = true;
    api.get<{ items: Customer[] }>('/api/customers')
      .then(r => { if (alive) setCustomers(r.items); })
      .catch(handleFetchError);
    return () => { alive = false; };
  }, [mayWork]);

  // After-sales cases on this order. Read whenever the page opens: a case
  // made from the button comes back here through the browser's Back.
  const [asCases, setAsCases] = useState<AfterSalesOrderCase[]>([]);
  useEffect(() => {
    if (!showCases) return;
    let alive = true;
    afterSalesForOrder(id)
      .then(r => { if (alive) setAsCases(r.cases); })
      .catch(handleFetchError);
    return () => { alive = false; };
  }, [id, showCases]);
  const asEligible = !!order && CASEABLE_SELL_STATUSES.has(order.status);

  // "locked" = no structural edits or status moves allowed. Done is the
  // terminal happy path; Closed is the off-ramp (line set + customer + status
  // are all frozen until the order is Reopened). Both the list-page edit
  // pencil and the in-page status stepper / line inputs respect this guard.
  const locked = !!order && (order.status === 'Done' || order.status === 'Closed');
  // Someone who can only view reads any order the way a locked one reads.
  const editable = mayWork && !locked;
  // From Shipped on, what was sold and for how much is what the customer was
  // sent: the products, prices, customer and currency read as on a locked
  // order until an amendment with a reason opens them. Status moves and notes
  // stay open. The API refuses the change without the reason too.
  const stageLocked = !!order && STAGE_LOCKED_STATUSES.has(order.status);
  const [amendReason, setAmendReason] = useState<string | null>(null);
  const [amendAsk, setAmendAsk] = useState<string | null>(null);
  const editsCommercial = editable && (!stageLocked || amendReason !== null);

  const customerChanged = !!order && !!draft && draft.customerId !== order.customer.id;
  const currencyChanged = !!order && !!draft && draft.currency !== order.currency;
  const linesChanged = !!order && !!draft
    && linesSig(draft.lines) !== linesSig(order.lines.map(toEditLine));
  const editsUnsaved = !!order && !!draft && (
    (draft.notes ?? '') !== (order.notes ?? '')
    || customerChanged
    || currencyChanged
    || linesChanged
    || pendingAdjust != null
  );
  const dirty = order && draft && (draft.status !== order.status || editsUnsaved);
  // Done waits on every manager's sign-off of the order as saved. Edits that
  // void it are read the way the server reads them: a reorder or a warehouse
  // move doesn't, so linesChanged would over-warn.
  const voidsSignoff = !!order && !!draft && (
    pendingAdjust != null
    || signoffSig(draft.lines, draft.customerId, draft.currency)
      !== signoffSig(order.lines.map(toEditLine), order.customer.id, order.currency)
  );
  const signoffMissing = order?.signoff ? missingSigners(order.signoff) : [];
  const doneBlockedReason = !order?.signoff ? null
    : voidsSignoff ? t('sodDoneSignoffVoided')
    : signoffMissing.length > 0 ? t('sodDoneNeedsSignoff', { names: signoffMissing.join(', ') })
    : null;
  const leaving = (go: () => void) => () => { void confirmDiscard().then(ok => { if (ok) go(); }); };

  // The stepper shows only the forward lifecycle. Closed is an off-ramp
  // reached via the Discard button (CloseSellOrderDialog needs a reason the
  // stepper can't supply), so it's omitted here — the status still exists in
  // the backend, the list filter, and the stat cards.
  const Step = mayWork ? 'button' : 'span';
  const stepperStatuses = sellOrderStatuses.filter(o => o.id !== 'Closed');

  // draft.lines hold native prices. rateToUsd is null for CNY until fx loads.
  const draftRateToUsd = draftCurrency === 'USD' ? 1 : (fx?.rateToUsd ?? null);
  const editTotals = useMemo(() => {
    if (!draft || !order) return null;
    const subtotalNative = draft.lines.reduce((a, l) => a + l.qty * l.unitPrice, 0);
    const subtotalUsd = draftRateToUsd == null ? null : +(subtotalNative * draftRateToUsd).toFixed(2);
    return {
      subtotalNative: +subtotalNative.toFixed(2),
      subtotalUsd,
    };
  }, [draft, order, draftRateToUsd]);

  // Breakdown for the order-summary card: Subtotal / Adjustment / Total.
  // A pending (unsaved) target wins — subtotal tracks the live
  // draft while the buyer's number stays fixed, so the delta recomputes as
  // lines are edited. A saved adjustment shows the stored baseline, but only
  // while the draft's priced set still matches what it describes (a line or
  // currency rewrite clears it on save). subtotal === null → no adjustment
  // row, just the Total.
  const summary = useMemo(() => {
    if (!order) return null;
    if (editsCommercial && pendingAdjust != null && editTotals) {
      return { subtotal: editTotals.subtotalNative, total: pendingAdjust, pending: true };
    }
    const liveTotal = editsCommercial && editTotals ? editTotals.subtotalNative : order.nativeTotal;
    const saved = order.priceAdjustment;
    if (saved && !(editsCommercial && (linesChanged || currencyChanged))) {
      return { subtotal: saved.preAdjustNativeTotal, total: liveTotal, pending: false };
    }
    return { subtotal: null, total: liveTotal, pending: false };
  }, [order, editsCommercial, editTotals, pendingAdjust, linesChanged, currencyChanged]);

  const adjustDelta = summary?.subtotal != null
    ? +(summary.total - summary.subtotal).toFixed(2)
    : null;
  // Sign-aware chip label: "−5%" for the usual talk-down, "+3%" for a markup.
  const adjustPctLabel = useMemo(() => {
    if (summary?.subtotal == null || summary.subtotal <= 0) return '';
    const pct = (summary.total / summary.subtotal - 1) * 100;
    const rounded = Math.abs(pct) < 0.1 ? pct.toFixed(2) : pct.toFixed(1);
    return `${pct >= 0 ? '+' : '−'}${Math.abs(Number(rounded))}%`;
  }, [summary]);

  // USD-equiv line under the Total. For a pending target the saved order.total
  // is stale, so it's re-derived from the live summary at the draft's rate.
  const summaryUsd = !order || !summary
    ? null
    : editsCommercial
      ? (draftRateToUsd != null ? +(summary.total * draftRateToUsd).toFixed(2) : null)
      : order.total;

  // The target joins the draft and is applied on Save with the rest of the
  // edits — nothing hits the server here.
  const applyAdjust = () => {
    const target = Number(adjustInput);
    if (!Number.isFinite(target) || target <= 0) return;
    setPendingAdjust(+target.toFixed(2));
    setAdjusting(false);
  };

  // A locked order's notes save on their own, with no draft or Save button: the
  // server locks only products and customer once an order is Done.
  const [notesDraft, setNotesDraft] = useState('');
  const [notesSaving, setNotesSaving] = useState(false);
  const savedNotes = order?.notes ?? '';
  useEffect(() => { setNotesDraft(savedNotes); }, [savedNotes]);
  // Back left the editor with its edits and no word — and a locked order with
  // a typed note.
  useUnsavedGuard(editable ? !!dirty : notesDraft !== savedNotes);
  const saveNotes = async () => {
    if (!order || notesDraft === savedNotes) return;
    setNotesSaving(true);
    try {
      await api.patch(`/api/sell-orders/${order.id}`, { notes: notesDraft });
      refreshOrder();
      setHistoryKey(k => k + 1);
    } catch (e) {
      handleFetchError(e);
    } finally {
      setNotesSaving(false);
    }
  };

  const { fees, reload: reloadFees } = useSellOrderFees(id);

  // One card per warehouse or per source PO. Edit groups keep each line's
  // flat index so qty / price / remove still address draft.lines.
  const viewGroups = useMemo(
    () => (order ? groupSellOrderLines(order.lines, lineGroup) : []),
    [order, lineGroup],
  );
  const editGroups = useMemo(
    () => (draft ? groupSellOrderLines(draft.lines, lineGroup) : []),
    [draft, lineGroup],
  );
  // Pack mode's filter on the order page: it narrows what is listed, never
  // what the summary counts or what Save sends.
  const [lineSearch, setLineSearch] = useState('');
  const lineSearchRef = useRef<HTMLInputElement>(null);
  const lineFilter = useScanFilterText(lineSearch);
  const listedViewGroups = useMemo(() => filterLineGroups(viewGroups, lineFilter), [viewGroups, lineFilter]);
  const listedEditGroups = useMemo(() => filterLineGroups(editGroups, lineFilter), [editGroups, lineFilter]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (document.querySelector('[aria-modal="true"]') || !lineSearchRef.current) return;
      e.preventDefault();
      lineSearchRef.current.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const setLine = (idx: number, patch: Partial<EditLine>) =>
    setDraft(d => d && { ...d, lines: d.lines.map((l, i) => (i === idx ? { ...l, ...patch } : l)) });
  // A unit-price edit applies to every line of that product at once — the
  // user shouldn't have to retype it per warehouse — unless they differ. Which
  // lines is settled when the edit starts and held until the box is left: a
  // price half typed can pass through another line's.
  const pricing = useRef<{ key: string; scope: ReadonlySet<string> } | null>(null);
  const setPrice = (edited: readonly EditLine[], unitPrice: number) => {
    if (!draft) return;
    const key = edited.map(l => l._cid).join();
    if (pricing.current?.key !== key) {
      pricing.current = { key, scope: priceScope(draft.lines, new Set(edited.map(l => l._cid)), productKey) };
    }
    const { scope } = pricing.current;
    setDraft(d => d && { ...d, lines: d.lines.map(l => (scope.has(l._cid) ? { ...l, unitPrice } : l)) });
  };
  const endPricing = () => { pricing.current = null; };
  // By client id, not index: the dialog can outlive a re-sort of the lines.
  const removeLine = (cid: string) =>
    setDraft(d => d && { ...d, lines: d.lines.filter(l => l._cid !== cid) });
  const confirmFound = async () => {
    if (!foundAsk || !order || !foundAsk.line.inventoryId) return;
    const { line, spare, note } = foundAsk;
    const qty = foundQty(foundAsk.qtyText);
    if (qty === null) return;
    setFoundAsk(a => a && { ...a, busy: true });
    try {
      const r = await api.post<{ foundLineId: string; foundFree?: number; foundLots?: FoundLot[] }>(`/api/inventory/${line.inventoryId}/found`, {
        qty, note: note.trim(), sellOrderId: order.id, knownFree: knownFoundFree(draft?.lines ?? [], line),
      });
      // The found lot is its own line of the same product, at the same price;
      // the editor's Save puts it on the order. A lot found into before may
      // hold more free units than this find (or fewer, if others claim it):
      // the server's count is the line's cap. An older backend sends none.
      setDraft(d => {
        if (!d) return d;
        const filled = fillFoundSpare(d.lines, line, spare, foundLine);
        const lines = r.foundLots ? withFoundLots(filled, line, r.foundLots) : filled;
        const cap = (have: number) => r.foundFree ?? have + qty;
        return {
          ...d,
          lines: lines.some(l => l.inventoryId === r.foundLineId)
            ? lines.map(l => (l.inventoryId === r.foundLineId
              ? { ...l, qty: Math.min(l.qty + qty, cap(l.maxQty)), maxQty: cap(l.maxQty) }
              : l))
            : [...lines, {
              ...foundLine(line, { inventoryId: r.foundLineId, free: cap(0), note: note.trim() }, Math.min(qty, cap(0))),
              foundLots: r.foundLots ?? line.foundLots,
            }],
        };
      });
      setJustAdded(new Set([r.foundLineId]));
      setFoundAsk(null);
    } catch (e) {
      // The units were added already: the answer was lost, or another tab did
      // it. Use them, and ask only for what they don't cover.
      const lots = foundChangedLots(e);
      if (lots && draft) {
        const lines = withFoundLots(draft.lines, line, lots);
        const now = foundSpare(lines, line);
        const left = spare + qty - now;
        if (left <= 0) {
          setDraft(d => d && { ...d, lines: fillFoundSpare(withFoundLots(d.lines, line, lots), line, spare + qty, foundLine) });
          setJustAdded(new Set(lots.map(l => l.inventoryId)));
          setFoundAsk(null);
        } else {
          setDraft(d => d && { ...d, lines: withFoundLots(d.lines, line, lots) });
          setFoundAsk(a => a && { ...a, busy: false, spare: now, free: a.free - spare + now, qtyText: String(left), already: now });
        }
        return;
      }
      setFoundAsk(a => a && { ...a, busy: false });
      handleFetchError(e);
    }
  };
  const askRemoveLine = (l: EditLine) => {
    if (l.id && packedIds.has(l.id)) setConfirmRemove(l);
    else removeLine(l._cid);
  };

  // A product's row menu. Held by client id: the dialog reads the lines live.
  const [taking, setTaking] = useState<{ mode: TakeMode; cids: ReadonlySet<string> } | null>(null);
  const askTake = (mode: TakeMode, lines: readonly EditLine[]) => {
    // Nothing to count on lines all held at 0, so they go as one ✕ would.
    if (lines.every(l => l.qty === 0) && draft && lines.length < draft.lines.length) {
      takeOff(new Map(lines.map(l => [l._cid, 0])));
    } else {
      setTaking({ mode, cids: new Set(lines.map(l => l._cid)) });
    }
  };
  // The server moves what is saved, so a move can't carry an edit along.
  const moveBlockedFor = (lines: readonly EditLine[]) => dirty ? t('sodMoveSaveFirst')
    : lines.every(l => l.qty === 0) ? t('sodMoveNothing') : null;
  // A line giving up all it has leaves the order, as the ✕ takes it.
  const takeOff = (take: ReadonlyMap<string, number>) =>
    setDraft(d => d && {
      ...d,
      lines: d.lines.flatMap(l => {
        const n = take.get(l._cid);
        return n === undefined ? [l] : n >= l.qty ? [] : [{ ...l, qty: l.qty - n }];
      }),
    });
  const takingLines = taking && draft ? draft.lines.filter(l => taking.cids.has(l._cid)) : [];

  // A filter left in the search box would hide the lines just added, and a
  // line lands in its warehouse's or PO's group, often below the fold — so
  // the first one is scrolled to and every one flashes.
  // Keyed by lot, not row: the rows are made inside the updater (fresh
  // `_cid`s), which runs on the latest draft rather than this render's.
  const [justAdded, setJustAdded] = useState<ReadonlySet<string>>(new Set());
  // Folded series start closed; one holding a lot just added opens, so the
  // add is seen.
  const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(new Set());
  const isFoldOpen = (groupKey: string, f: SeriesFold<{ inventoryId: string | null }>) =>
    openFolds.has(groupKey + '\u0000' + f.key)
    || f.members.some(m => m.line.inventoryId !== null && justAdded.has(m.line.inventoryId));
  const toggleFold = (groupKey: string, f: SeriesFold<{ inventoryId: string | null }>) => {
    const k = groupKey + '\u0000' + f.key;
    const open = isFoldOpen(groupKey, f);
    setOpenFolds(s => {
      const n = new Set(s);
      if (open) n.delete(k); else n.add(k);
      return n;
    });
    // A just-added lot holds its fold open, so closing it lets go of them.
    if (open) {
      setJustAdded(s => {
        const n = new Set(s);
        for (const m of f.members) if (m.line.inventoryId !== null) n.delete(m.line.inventoryId);
        return n;
      });
    }
  };
  const addLines = (picked: SellableItem[]) => {
    if (!draft) return;
    setLineSearch('');
    setJustAdded(new Set(picked.filter(it => it.availableQty > 0).map(it => it.inventoryId)));
    const usdToNative: UsdToNative = draft.currency === 'USD' ? v => v : fx ? v => v * fx.oneUsdInQuote : null;
    setDraft(d => d && { ...d, lines: mergeSellable(d.lines, picked, usdToNative).lines });
  };
  useEffect(() => {
    if (justAdded.size === 0) return;
    const first = document.querySelector('tr.so-line-added');
    first?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const timer = setTimeout(() => setJustAdded(new Set()), 2400);
    return () => clearTimeout(timer);
  }, [justAdded]);

  const [doneSyncing, setDoneSyncing] = useState(false);
  // Only the order's field: a reload would replace the draft under an open dialog.
  const onMarketSynced = (marketSyncedParts: string[]) =>
    setOrder(o => o && { ...o, marketSyncedParts });

  const save = async () => {
    if (!order || !draft) return;
    if (draft.lines.length === 0) return;
    // The server would refuse Done only after the PATCH had saved the rest.
    if (draft.status === 'Done' && order.status !== 'Done' && doneBlockedReason) {
      showErrorDialog(doneBlockedReason);
      return;
    }
    setSaving(true);
    try {
      // Structural / notes edits go through PATCH. Skip the call entirely if
      // only status changed — saves a round trip and avoids touching
      // updated_at when nothing else moved.
      const patchBody: Record<string, unknown> = {};
      if ((draft.notes ?? '') !== (order.notes ?? '')) patchBody.notes = draft.notes;
      if (customerChanged) patchBody.customerId = draft.customerId;
      // A currency change re-prices every line at the new rate, so the backend
      // requires the full line set alongside it — resend lines whenever either
      // the currency or the lines themselves changed.
      if (currencyChanged) patchBody.currency = draft.currency;
      if (amendReason !== null && (customerChanged || currencyChanged || linesChanged)) {
        patchBody.amendReason = amendReason;
      }
      if (linesChanged || currencyChanged) {
        patchBody.lines = draft.lines.map(l => ({
          id:          l.id,
          inventoryId: l.inventoryId,
          category:    l.category,
          label:       l.label,
          subLabel:    l.subLabel,
          partNumber:  l.partNumber,
          qty:         l.qty,
          unitPrice:   l.unitPrice,
          warehouseId: l.warehouseId,
          condition:   l.condition,
        }));
        if (linesBase.current) patchBody.linesVersion = linesBase.current;
      }
      if (Object.keys(patchBody).length > 0) {
        const saved = await api.patch<{ linesVersion?: string | null }>(`/api/sell-orders/${order.id}`, patchBody);
        if (saved.linesVersion) linesBase.current = saved.linesVersion;
        setHistoryKey(k => k + 1);
      }
      // A pending negotiated total applies AFTER the line rewrite (the server
      // prorates the just-saved set) and BEFORE any status move — a Done
      // transition consumes stock and records market datapoints from line
      // prices, which must already be the negotiated ones.
      if (pendingAdjust != null) {
        const adjusted = await api.post<{ linesVersion?: string }>(`/api/sell-orders/${order.id}/adjust-price`, {
          targetTotal: pendingAdjust,
          ...(amendReason !== null ? { amendReason } : {}),
        });
        if (adjusted.linesVersion) linesBase.current = adjusted.linesVersion;
        setHistoryKey(k => k + 1);
      }
      // Status transitions live on the dedicated endpoint — it takes a row
      // lock + an idempotency guard so a Done order can't be reverted, and so
      // a double-submit can't fire the consume-stock side-effects twice. PATCH
      // refuses to touch status outright.
      if (draft.status !== order.status) {
        await api.post(`/api/sell-orders/${order.id}/status`, {
          to: draft.status,
          // The status this editor was opened on: a move someone else made
          // since is refused rather than overridden.
          from: order.status,
          // Evidence (note + attachments) is uploaded live by
          // StatusChangeDialog into status-meta tables, so we just announce
          // the transition here. Re-send the note so the /status upsert
          // preserves the dialog's note instead of nulling it out — evidence
          // itself is optional, but a captured note shouldn't be lost.
          note: (statusMeta as Record<string, { note: string | null } | undefined> | null)
            ?.[draft.status]?.note ?? undefined,
        });
        setHistoryKey(k => k + 1);
      }
      afterSave();
    } catch (e) {
      // Keep the editor open with the user's edits intact — leaving here
      // would discard unsaved work.
      const code = e instanceof ApiError ? (e.body as { code?: unknown } | null)?.code : undefined;
      showErrorDialog(code === 'lines_changed' ? t('sodLinesChangedReload')
        : code === 'amend_required' ? t('soAmendRequired')
        : e instanceof Error ? e.message : t('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const shownLines: readonly { qty: number; no?: number | null; warehouse: string | null; packWarehouse?: string | null }[] = editsCommercial ? (draft?.lines ?? []) : (order?.lines ?? []);
  const shownGroups = editsCommercial ? editGroups : viewGroups;
  const shownUnits = shownLines.reduce((a, l) => a + l.qty, 0);
  const lineSummary = lineGroup === 'po'
    ? t('sodLineSummaryByPo', {
        units: shownUnits, lines: productCount(shownLines),
        pos: shownGroups.filter(g => g.poId !== null).length,
      })
    : t('sodLineSummary', {
        units: shownUnits, lines: productCount(shownLines),
        whs: lineGroup === 'none' ? new Set(shownLines.map(l => lotWarehouse(l))).size : shownGroups.length,
      });

  const closeReasonLabel = order?.closeReasonId
    ? t(closeReasonLabelKey(order.closeReasonId))
    : null;
  // statusMeta is typed as Record<MetaStatus,…> (Shipped/Awaiting/Done) but
  // the backend now also emits a 'Closed' entry (needs_meta=TRUE on the row);
  // read it through a widened lens so TS doesn't complain.
  const closedNote = order?.status === 'Closed'
    ? ((statusMeta as Record<string, StatusMetaEntry> | null)?.Closed?.note ?? null)
    : null;

  // A reload replaces the draft, so edits must wait for its response.
  return (
    <fieldset disabled={saving || refreshing} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <div className="page-head" style={{ alignItems: 'flex-start' }}>
        <div style={{ minWidth: 0 }}>
          <button
            type="button"
            onClick={leaving(toList)}
            disabled={saving || unarchiving}
            style={{
              background: 'none', border: 'none', padding: 0,
              color: 'var(--fg-subtle)', fontSize: 12.5,
              cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4,
              marginBottom: 6,
            }}
          >
            <Icon name="chevronLeft" size={12} /> {t('backToSellOrders')}
          </button>
          {order ? (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <h1 className="page-title">{order.customer.name}</h1>
                <span className="mono" style={{
                  fontSize: 13, fontWeight: 600, padding: '3px 9px',
                  borderRadius: 5, background: 'var(--bg-soft)',
                  border: '1px solid var(--border)', whiteSpace: 'nowrap',
                }}>{order.id}</span>
                <span className={'chip dot ' + toneFor(order.status)}>{sellStatusLabel(order.status, t, true)}</span>
                {order.currency !== 'USD' && (
                  <span
                    className="chip muted"
                    style={{ fontSize: 10 }}
                    title={t('soFxRateNote', { rate: (1 / order.fxRateToUsd).toFixed(4), currency: order.currency, source: order.fxSource })}
                  >
                    {order.currency}
                  </span>
                )}
              </div>
              <div className="page-sub">
                {t('soColCreated')} {fmtDate(order.createdAt, locale)} · {t('soColUpdated')} {fmtDate(order.updatedAt, locale)} · {order.customer.region}
              </div>
              <ViewOnlyNote access="sellorders.view" />
            </>
          ) : (
            <div style={{ minWidth: 280 }}>
              <span className="skeleton" style={{ width: 240, height: 24, borderRadius: 6, display: 'inline-block', marginBottom: 8 }} aria-hidden />
              <div>
                <span className="skeleton" style={{ width: 200, height: 11, borderRadius: 4, display: 'inline-block' }} aria-hidden />
              </div>
            </div>
          )}
        </div>
        {order && draft && (
          <div className="page-actions" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <DownloadMenu orderId={order.id} lines={order.lines} />
            {/* Only a settled order archives: Draft has nothing to hide yet,
                and Shipped / Awaiting payment still owe a close or a payment
                (the backend 409s those). Settled orders are locked, so these
                two sit outside the editor's `editable` gate — gating on it
                made both unreachable. */}
            {mayWork && !prefill && (order.status === 'Done' || order.status === 'Closed')
              && order.archivedAt === null && (
              <button
                className="btn"
                onClick={() => setConfirmArchive(true)}
                title={t('soArchiveTooltip')}
              >
                <Icon name="box" size={14} /> {t('archive')}
              </button>
            )}
            {mayWork && !prefill && order.archivedAt !== null && (
              <button
                className="btn"
                disabled={unarchiving}
                onClick={async () => {
                  setUnarchiving(true);
                  try {
                    await unarchiveSellOrder(order.id);
                    toList();
                  } catch (e) {
                    handleFetchError(e);
                    setUnarchiving(false);
                  }
                }}
              >
                <Icon name="box" size={14} /> {unarchiving ? t('soUnarchiving') : t('soUnarchive')}
              </button>
            )}
            {/* Reopening a Closed order is creator-only (backend 403s anyone
                else). Orders with no creator (MCP-created) stay reopenable by
                any manager. A Done one is any manager's to reopen, but an
                archived one is unarchived first (the backend 409s it). */}
            {mayWork && ((order.status === 'Closed'
                && (order.createdBy === null || order.createdBy === user?.id))
              || (order.status === 'Done' && order.archivedAt === null)) && (
              <button
                className="btn accent"
                onClick={() => setShowReopenDialog(true)}
                title={t('soReopenTooltip')}
              >
                <Icon name="edit" size={14} /> {t('sodReopen')}
              </button>
            )}
            {mayOpenCase && !prefill && asEligible && (
              <button className="btn" onClick={() => navigate(afterSalesNewPath(order.id))}>
                <Icon name="refresh" size={14} /> {t('soAfterSales')}
              </button>
            )}
            {mayWork && !prefill && (
              <button className="btn" onClick={() => navigate(sellOrderPackPath(order.id))} title={t('pkOpenTip')}>
                <Icon name="package" size={14} /> {t('pkOpen')}
              </button>
            )}
            {/* Close as off-ramp: everywhere except Done (terminal),
                Closed (locked — Reopen instead) and a reopened sale, which
                only goes back to Done (the backend 409s it). */}
            {!prefill && editable && !order.doneAt && (
              <button
                className="btn danger"
                onClick={() => setShowCloseDialog(true)}
                title={t('soDiscardTooltip')}
              >
                {t('sodDiscard')}
              </button>
            )}
          </div>
        )}
      </div>

      {!order ? (
        <FormSkeleton fields={6} withHeader={false} />
      ) : draft && (
        <>
          <div className="so-page-body">
            <div className="so-page-main">
              <div className="card so-page-card">
                {order.status === 'Closed' && (
                  <div style={{
                    marginBottom: 18, padding: '10px 14px', borderRadius: 8,
                    background: 'var(--bg-soft)', border: '1px solid var(--border)',
                    fontSize: 12.5, color: 'var(--fg-muted)',
                    display: 'flex', alignItems: 'flex-start', gap: 8,
                  }}>
                    <Icon name="x" size={13} style={{ marginTop: 2, color: 'var(--fg-subtle)' }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600, color: 'var(--fg)' }}>
                        Closed{closeReasonLabel ? ` — ${closeReasonLabel}` : ''}
                      </div>
                      {closedNote && (
                        <div style={{ marginTop: 2, color: 'var(--fg-subtle)' }}>{closedNote}</div>
                      )}
                    </div>
                  </div>
                )}
                {order.money?.doneUnpaid && (
                  <div className="so-unpaid-banner" role="status">
                    <Icon name="alert" size={14} style={{ flexShrink: 0, marginTop: 1 }} />
                    <div>
                      <div style={{ fontWeight: 600 }}>{t('soDoneUnpaid')}</div>
                      <div>{t('soDoneUnpaidHint')}</div>
                    </div>
                  </div>
                )}
                {/* A Done order keeps the stepper as a read-only record, as any
                    order does for someone who can only view; Closed is not a
                    step, and its banner above already says so. */}
                {order.status !== 'Closed' && (
                  <div style={{ marginBottom: 18 }}>
                    <div style={{
                      display: 'flex', alignItems: 'center', gap: 8,
                      fontSize: 11, fontWeight: 600, color: 'var(--fg-subtle)',
                      textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 10,
                    }}>
                      <Icon name="flag" size={12} /> {t('orderStatus')}
                      {editable && (
                        <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--fg-subtle)', fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>
                          {t('sodStatusHint')}
                        </span>
                      )}
                    </div>
                    <div className="so-stepper">
                      {stepperStatuses.map(({ id: s }, i) => {
                        const currentIdx = stepperStatuses.findIndex(o => o.id === draft.status);
                        const active = s === draft.status;
                        const reached = currentIdx >= 0 && i <= currentIdx;
                        const meta = needsDialog(s) ? statusMeta?.[s] : null;
                        const hasMeta = !!meta && (!!meta.note || meta.attachments.length > 0);
                        const dialog = needsDialog(s);
                        const blocked = editable && s === 'Done' && !active && doneBlockedReason !== null;
                        return (
                          <Fragment key={s}>
                            <Step
                              type={mayWork ? 'button' : undefined}
                              disabled={mayWork ? blocked || !editable : undefined}
                              className={'so-step' + (active ? ' active' : '') + (reached ? ' reached' : '')
                                + (blocked ? ' locked' : '')}
                              onClick={!mayWork ? undefined : () => {
                                // Re-open the dialog even on the current status so the
                                // user can come back and add more notes / attachments.
                                if (dialog) setPending(s);
                                else setDraft({ ...draft, status: s });
                              }}
                              title={!editable ? undefined : blocked ? doneBlockedReason! : dialog
                                ? (s === draft.status
                                    ? t('sodStepEditMeta', { s })
                                    : t('sodStepAdvance', { s }))
                                : t('sodStepSet', { s })}
                            >
                              <span className="so-step-dot">{i + 1}</span>
                              <span className="so-step-label">
                                {s}
                                {hasMeta && (
                                  <span
                                    title={t('soTrackingRecorded')}
                                    style={{
                                      marginLeft: 6, display: 'inline-flex',
                                      alignItems: 'center', color: 'var(--accent-strong)',
                                    }}
                                  >
                                    <Icon name="paperclip" size={11} />
                                  </span>
                                )}
                              </span>
                            </Step>
                            {i < stepperStatuses.length - 1 && (
                              <span className={'so-step-bar' + (i < currentIdx ? ' reached' : '')} />
                            )}
                          </Fragment>
                        );
                      })}
                    </div>
                    {editable && doneBlockedReason && draft.status !== 'Done' && (
                      <div className="so-signoff-step-note">
                        <Icon name="lock" size={12} /> {doneBlockedReason}
                      </div>
                    )}
                    {draft.status !== order.status && (
                      <div style={{
                        marginTop: 10, padding: '8px 12px', borderRadius: 8,
                        background: 'var(--accent-soft)', color: 'var(--accent-strong)',
                        fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 8,
                      }}>
                        <Icon name="info" size={13} />
                        <span>
                          {t('sodStatusChangePre')}<strong>{sellStatusLabel(order.status, t)}</strong>
                          {t('sodStatusChangeMid')}<strong>{draft.status}</strong>
                          {t('sodStatusChangePost')}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                <div style={{ marginBottom: 18 }}>
                  <div style={{
                    display: 'flex', alignItems: 'center', gap: 8,
                    fontSize: 11, fontWeight: 600, color: 'var(--fg-subtle)',
                    textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 10,
                  }}>
                    <Icon name="user" size={12} /> {t('fieldCustomer')}
                  </div>
                  {!editsCommercial ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap', fontSize: 13 }}>
                      <div style={{ flex: '0 1 340px', minWidth: 240 }}>
                        <span style={{ fontWeight: 500 }}>{order.customer.name}</span>
                        {order.customer.region && (
                          <span style={{ color: 'var(--fg-subtle)' }}> · {order.customer.region}</span>
                        )}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span style={{ fontSize: 12, color: 'var(--fg-subtle)' }}>{t('currency.label')}</span>
                        <span className="mono">{order.currency}</span>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}>
                        <div style={{ flex: '0 1 340px', minWidth: 240 }}>
                          <CustomerPicker
                            customers={customers.length ? customers : [{
                              id: order.customer.id, name: order.customer.name,
                              short_name: order.customer.short, region: order.customer.region,
                            }]}
                            value={draft.customerId}
                            onChange={id => setDraft({ ...draft, customerId: id })}
                            onCreated={c => { setCustomers(prev => [...prev, c]); setDraft({ ...draft, customerId: c.id }); }}
                          />
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span style={{ fontSize: 12, color: 'var(--fg-subtle)' }}>{t('currency.label')}</span>
                          <CurrencyPicker
                            value={draft.currency}
                            onChange={cur => setDraft({ ...draft, currency: cur })}
                            t={t}
                          />
                        </div>
                      </div>
                      {currencyChanged && (
                        <div style={{ marginTop: 8, fontSize: 11.5, color: 'var(--fg-subtle)' }}>
                          {t('soFxRateNote', { rate: fx ? fx.oneUsdInQuote.toFixed(4) : '…', currency: draft.currency, source: fx?.source ?? '…' })}
                        </div>
                      )}
                    </>
                  )}
                </div>

                {/* Line items — one card per warehouse or per source PO, by the
                    user's remembered switch. */}
                <div className="so-section">
                  <div className="so-section-head">
                    <Icon name="inventory" size={14} /> {t('sodLineItems')}
                    <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--fg-subtle)', fontWeight: 400 }}>
                      {lineSummary}
                    </span>
                    <LineGroupSwitch value={lineGroup} onChange={setLineGroup} />
                  </div>

                  {editable && stageLocked && (amendReason === null ? (
                    <div className="so-amend-bar">
                      <Icon name="lock" size={13} style={{ flexShrink: 0, marginTop: 2 }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 600, color: 'var(--fg)' }}>{t('soStageLockedTitle', { status: order.status })}</div>
                        <div>{t('soStageLockedBody')}</div>
                      </div>
                      <button type="button" className="btn sm" onClick={() => setAmendAsk('')}>
                        <Icon name="edit" size={12} /> {t('soAmend')}
                      </button>
                    </div>
                  ) : (
                    <div className="so-amend-bar amending">
                      <Icon name="edit" size={13} style={{ flexShrink: 0, marginTop: 2 }} />
                      <div style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{t('soAmending', { reason: amendReason })}</div>
                      <button
                        type="button"
                        className="btn sm ghost"
                        // Stopping drops the amendment's edits with it.
                        onClick={() => { if (editsUnsaved) refreshOrder(); else setAmendReason(null); }}
                      >
                        {t('soAmendCancel')}
                      </button>
                    </div>
                  ))}

                  {/* Search and Add share the toolbar over the lines, so adding
                      never means scrolling past a long order to its foot. */}
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 12 }}>
                    <div className="bc-scan-field" style={{ flex: 1, minWidth: 0 }}>
                      <label className="bc-scan" htmlFor="so-line-search">
                        <Icon name="search" size={14} />
                        <input
                          id="so-line-search"
                          ref={lineSearchRef}
                          className="input mono"
                          type="text"
                          autoComplete="off"
                          autoCorrect="off"
                          spellCheck={false}
                          value={lineSearch}
                          placeholder={t('sodLineSearchPh')}
                          onChange={e => setLineSearch(e.target.value)}
                          onKeyDown={e => {
                            if (e.nativeEvent.isComposing) return;
                            // Clears the box, then leaves it; never the page.
                            if (e.key === 'Escape') {
                              e.stopPropagation();
                              if (lineSearch) setLineSearch('');
                              else e.currentTarget.blur();
                            }
                          }}
                        />
                      </label>
                      {lineSearch && (
                        <button type="button" className="bc-scan-clear" title={t('scanClear')} aria-label={t('scanClear')} onClick={() => setLineSearch('')}>
                          <Icon name="x" size={13} />
                        </button>
                      )}
                    </div>
                    {editsCommercial && (
                      <button
                        type="button"
                        className="btn accent"
                        title={t('soAddInventoryTitle')}
                        onClick={() => setAdding(true)}
                        style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
                      >
                        <Icon name="plus" size={14} /> {t('soAddInventory')}
                      </button>
                    )}
                  </div>
                  {lineFilter && (editsCommercial ? listedEditGroups : listedViewGroups).length === 0 && (
                    <div className="help" style={{ marginBottom: 12 }}>
                      {t('sodLineSearchNone', { q: lineFilter })}
                    </div>
                  )}

                  {!editsCommercial && listedViewGroups.map(g => (
                    <div key={g.key} style={{ marginBottom: 14 }}>
                      {lineGroup !== 'none' && <LineGroupHead group={g} by={lineGroup} />}
                      <table className="so-line-table">
                        <thead>
                          <tr>
                            <th>{t('item')}</th>
                            {lineGroup !== 'warehouse' && <th style={{ width: 100 }}>{t('warehouse')}</th>}
                            <th className="num" style={{ width: 110 }}>{t('qty')}</th>
                            <th className="num" style={{ width: 140 }}>{t('fieldUnitPrice')}</th>
                            <th className="num" style={{ width: 140 }}>{t('sodLineTotal')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {foldEntries(g.items, f => isFoldOpen(g.key, f)).map(({ fold, line: l, member }) => fold ? (
                            <FoldRow
                              key={'fold:' + fold.key}
                              rows={fold.members.map(({ line: m }) => ({ line: m, warehouse: lotWarehouse(m), no: m.no, qty: m.qty, price: m.nativeUnitPrice, lot: null, maxQty: null }))}
                              open={isFoldOpen(g.key, fold)}
                              onToggle={() => toggleFold(g.key, fold)}
                              lineGroup={lineGroup}
                              currency={order.currency}
                              locale={locale}
                            />
                          ) : (
                            <tr key={l.id} className={member ? 'so-fold-member' : undefined}>
                              <LineItemCell line={l} lineNo={l.no} sub={l.sub} showPo={lineGroup !== 'po'} showLineNo={lineGroup === 'po'} />
                              {lineGroup !== 'warehouse' && <td style={{ fontSize: 12 }}>{lotWarehouse(l) ?? t('sodNoWarehouse')}</td>}
                              <td className="num mono">{l.qty}</td>
                              <td className="num mono">{fmtMoney(l.nativeUnitPrice, order.currency, locale)}</td>
                              <td className="num mono" style={{ fontWeight: 500 }}>
                                {fmtMoney(l.qty * l.nativeUnitPrice, order.currency, locale)}
                                {order.currency !== 'USD' && (
                                  <div style={{ fontSize: 10.5, color: 'var(--fg-subtle)', fontWeight: 400 }}>
                                    {t('soUsdEquiv', { usd: fmtUSD(l.lineTotal, locale) })}
                                  </div>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}

                  {editsCommercial && listedEditGroups.map(g => (
                    <div key={g.key} style={{ marginBottom: 14 }}>
                      {lineGroup !== 'none' && <LineGroupHead group={g} by={lineGroup} />}
                      <table className="so-line-table">
                        <thead>
                          <tr>
                            <th>{t('item')}</th>
                            {lineGroup !== 'warehouse' && <th style={{ width: 100 }}>{t('warehouse')}</th>}
                            <th className="num" style={{ width: 130 }}>{t('qty')}</th>
                            <th className="num" style={{ width: 130 }}>{t('fieldUnitPrice')}</th>
                            <th className="num" style={{ width: 120 }}>{t('sodLineTotal')}</th>
                            <th className="so-line-actions"></th>
                          </tr>
                        </thead>
                        <tbody>
                          {foldEntries(g.items, f => isFoldOpen(g.key, f)).map(({ fold, line: l, idx, member }) => {
                            if (fold) {
                              return (
                                <FoldRow
                                  key={'fold:' + fold.key}
                                  rows={fold.members.map(({ line: m }) => ({ line: m, warehouse: lotWarehouse(m), no: m.saved ? m.no : null, qty: m.qty, price: m.unitPrice, lot: m.inventoryId, maxQty: m.inventoryId === null ? null : m.maxQty }))}
                                  open={isFoldOpen(g.key, fold)}
                                  onToggle={() => toggleFold(g.key, fold)}
                                  lineGroup={lineGroup}
                                  currency={draft.currency}
                                  locale={locale}
                                  onPrice={p => setPrice(fold.members.map(m => m.line), p)}
                                  onPriceDone={endPricing}
                                  onTake={mode => askTake(mode, fold.members.map(m => m.line))}
                                  moveBlocked={moveBlockedFor(fold.members.map(m => m.line))}
                                />
                              );
                            }
                            // The lot left the sellable statuses, its PO was
                            // archived, or other committed orders hold it all:
                            // save refuses any qty above 0, so a saved line can
                            // only be held at 0 (keeping its #) or removed.
                            const unavailable = l.inventoryId !== null && l.maxQty <= 0;
                            const minQty = l.saved ? 0 : 1;
                            // A typed line has no lot to run out of.
                            const cap = l.inventoryId === null ? MAX_LINE_QTY : Math.min(MAX_LINE_QTY, lotRoom(draft.lines, l));
                            return (
                            <tr key={l._cid} className={[member && 'so-fold-member', l.inventoryId !== null && justAdded.has(l.inventoryId) && 'so-line-added'].filter(Boolean).join(' ') || undefined}>
                              <LineItemCell line={l} lineNo={l.saved ? l.no : null} sub={l.subLabel} showPo={lineGroup !== 'po'} showLineNo={lineGroup === 'po'} />
                              {lineGroup !== 'warehouse' && <td style={{ fontSize: 12 }}>{lotWarehouse(l) ?? t('sodNoWarehouse')}</td>}
                              <td className="num">
                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' }}>
                                  <input
                                    className="so-mini-input"
                                    type="number"
                                    min={minQty}
                                    // A manager may go past the lot's free units: that asks to
                                    // add found stock, so the spinner must not stop at the cap.
                                    max={mayWork && l.inventoryId !== null ? undefined : cap}
                                    value={l.qty}
                                    disabled={unavailable && !l.saved}
                                    onChange={e => {
                                      const want = Number(e.target.value) || 0;
                                      setLine(idx, { qty: Math.max(minQty, Math.min(cap, want)) });
                                      if (mayWork && l.inventoryId !== null && want > cap && want <= MAX_LINE_QTY) {
                                        // Units already found for this product, free on
                                        // its found lot here, are used before asking.
                                        const over = want - cap;
                                        const spare = foundSpare(draft.lines, l);
                                        if (over <= spare) {
                                          setDraft(d => d && { ...d, lines: fillFoundSpare(d.lines, l, over, foundLine) });
                                        } else {
                                          setFoundAsk({ line: l, free: cap + spare, spare, qtyText: String(over - spare), note: '', busy: false });
                                        }
                                      }
                                    }}
                                    style={{ width: 64 }}
                                  />
                                  {unavailable ? (
                                    <span style={{ fontSize: 10.5, color: 'var(--neg, #c0392b)', whiteSpace: 'nowrap' }}>
                                      {t('sodLineUnavailable')}
                                    </span>
                                  ) : l.inventoryId !== null && (
                                    <span style={{ fontSize: 10.5, color: 'var(--fg-subtle)', whiteSpace: 'nowrap' }}>
                                      / {lotRoom(draft.lines, l)}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="num">
                                <input
                                  className="so-mini-input"
                                  type="number"
                                  step="0.01"
                                  value={l.unitPrice}
                                  onChange={e => setPrice([l], Number(e.target.value) || 0)}
                                  onBlur={endPricing}
                                  style={{ width: 90 }}
                                />
                              </td>
                              <td className="num mono" style={{ fontWeight: 500 }}>{fmtMoney(l.qty * l.unitPrice, draft.currency, locale)}</td>
                              <td className="so-line-actions">
                                {member ? (
                                  <button
                                    className="btn icon sm"
                                    title={t('soRemoveLineTooltip')}
                                    disabled={draft.lines.length === 1}
                                    onClick={() => askRemoveLine(l)}
                                  >
                                    <Icon name="x" size={12} />
                                  </button>
                                ) : (
                                  <SellOrderRowMenu onTake={mode => askTake(mode, [l])} moveBlocked={moveBlockedFor([l])} />
                                )}
                              </td>
                            </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ))}

                  {editsCommercial && prefillAllPresent && (
                    <div className="help" style={{ marginTop: 10 }}>
                      {t('soPrefillAllPresent', { id: order.id })}
                    </div>
                  )}
                </div>

                {editsCommercial && (
                  <div className="help" style={{ marginTop: 8 }}>
                    {t('soEditReplacesHint')}
                  </div>
                )}

              </div>
            </div>
            <div className="so-page-side">
              {/* Above the summary: on a long order, under the lines was a scroll past every one. */}
              {editsCommercial && (
                <div className="card so-page-card">
                  <PriceImportSection
                    orderId={order.id}
                    currency={draft.currency}
                    savedCurrency={order.currency}
                    locale={locale}
                    savedLines={order.lines}
                    linesVersion={order.linesVersion}
                    dirty={!!dirty}
                    onApply={rows =>
                      setDraft(d => d && { ...d, lines: applyPriceRows(d.lines, rows) })}
                    onSynced={onMarketSynced}
                  />
                </div>
              )}
              {summary && (
              <div className="so-summary">
                <div
                  className="so-summary-head"
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}
                >
                  <span>{t('soOrderSummary')}</span>
                  {editsCommercial && !adjusting && (
                    <button
                      className="btn ghost sm"
                      style={{ padding: '2px 8px', fontSize: 11, color: 'var(--fg-muted)' }}
                      onClick={() => {
                        setAdjustInput(String(summary.total));
                        setAdjusting(true);
                      }}
                    >
                      <Icon name="edit" size={11} /> {t('soAdjustTotal')}
                    </button>
                  )}
                </div>

                {summary.subtotal != null && (
                  <div className="so-row muted">
                    <span>{t('soSubtotalRow')}</span>
                    <span className="mono">{fmtMoney(summary.subtotal, draftCurrency, locale)}</span>
                  </div>
                )}
                {adjustDelta != null && (
                  <div
                    className="so-row"
                    title={!summary.pending && order.priceAdjustment
                      ? t('soAdjustedTooltip', {
                          name: order.priceAdjustment.adjustedBy?.name ?? '—',
                          when: fmtDate(order.priceAdjustment.adjustedAt, locale),
                        })
                      : undefined}
                  >
                    <span>
                      {t('soAdjustmentRow')}
                      <span
                        className={'chip ' + (adjustDelta <= 0 ? 'neg' : 'pos')}
                        style={{ fontSize: 10, marginLeft: 6, padding: '1px 6px' }}
                      >
                        {adjustPctLabel}
                      </span>
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <span
                        className="mono"
                        style={{ color: adjustDelta <= 0 ? 'var(--neg)' : 'var(--accent-strong)' }}
                      >
                        {adjustDelta >= 0 ? '+' : '−'}
                        {fmtMoney(Math.abs(adjustDelta), draftCurrency, locale)}
                      </span>
                      {summary.pending && (
                        <button
                          className="btn icon sm"
                          title={t('soAdjustRemove')}
                          aria-label={t('soAdjustRemove')}
                          style={{ padding: 2 }}
                          onClick={() => setPendingAdjust(null)}
                        >
                          <Icon name="x" size={10} />
                        </button>
                      )}
                    </span>
                  </div>
                )}

                <div className="so-row total">
                  <span>{t('eoTotal')}</span>
                  {adjusting ? (
                    <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                      <span className="mono" style={{ fontSize: 13, color: 'var(--fg-subtle)' }}>
                        {CURRENCY_SYMBOL[draftCurrency] ?? draftCurrency}
                      </span>
                      <input
                        className="mono so-mini-input"
                        type="number"
                        min={0.01}
                        step={0.01}
                        autoFocus
                        value={adjustInput}
                        onChange={e => setAdjustInput(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') applyAdjust();
                          if (e.key === 'Escape') { e.stopPropagation(); setAdjusting(false); }
                        }}
                        style={{ width: 110, textAlign: 'right' }}
                      />
                      <button
                        className="btn icon sm"
                        title={t('soAdjustApply')}
                        onClick={applyAdjust}
                      >
                        <Icon name="check" size={12} />
                      </button>
                      <button
                        className="btn icon sm"
                        title={t('cancel')}
                        onClick={() => setAdjusting(false)}
                      >
                        <Icon name="x" size={12} />
                      </button>
                    </span>
                  ) : (
                    <span className="mono">{fmtMoney(summary.total, draftCurrency, locale)}</span>
                  )}
                </div>
                {draftCurrency !== 'USD' && (
                  <div className="so-row muted" style={{ fontSize: 11.5, paddingTop: 0 }}>
                    <span />
                    <span className="mono">{t('soUsdEquiv', { usd: fmtUSD(summaryUsd, locale) })}</span>
                  </div>
                )}
                {!!fees?.fees.length && (
                  <>
                    <div className="so-row muted" style={{ marginTop: 4 }}>
                      <span>{t('feesTitle')}</span>
                      <span className="mono">{fmtUSD(-fees.totalUsd, locale)}</span>
                    </div>
                    {summaryUsd != null && (
                      <div className="so-row" style={{ fontWeight: 600 }}>
                        <span>{t('feesNet')}</span>
                        <span className="mono">{fmtUSD(summaryUsd - fees.totalUsd, locale)}</span>
                      </div>
                    )}
                  </>
                )}
                {summary.pending && (
                  <div style={{ textAlign: 'right', fontSize: 11, color: 'var(--fg-subtle)', marginTop: 2 }}>
                    {t('soAdjustAppliesOnSave')}
                  </div>
                )}
                {order.money && (order.money.received != null || order.money.marginPct != null) && (
                  <MoneyRows money={order.money} currency={order.currency} status={order.status} locale={locale} />
                )}
              </div>
              )}

              {/* A Done order keeps its sign-offs as the record; one closed
                  before sign-off existed has none to show. */}
              {order.signoff && (!CLOSED_DONE_STATUSES.has(order.status)
                || order.signoff.managers.some(m => m.signedAt !== null)) && (
                <SellOrderSignoffCard
                  orderId={order.id}
                  signoff={order.signoff}
                  open={!CLOSED_DONE_STATUSES.has(order.status)}
                  editing={editable && !!dirty}
                  voidsOnSave={editable && voidsSignoff}
                  onChanged={() => { refreshOrder(); setHistoryKey(k => k + 1); }}
                />
              )}

              {/* Tracking & evidence — read-only view of the per-status notes and
                  attachments. The editor reaches these via the stepper dialog; a
                  locked order's stepper is read-only, so this is the only place
                  to open the files. */}
              {!editable && evidenceEntries(statusMeta).length > 0 && (
                <div className="card so-page-card">
                  <div className="so-section-head"><Icon name="paperclip" size={14} /> {t('soEvidenceSection')}</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    {evidenceEntries(statusMeta).map(([status, m]) => (
                      <div key={status}>
                        <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--fg-subtle)', marginBottom: 6 }}>{status}</div>
                        {(m.invoiceAmount != null || m.dueDate) && (
                          <div style={{ fontSize: 12.5, marginBottom: 6, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                            {m.invoiceAmount != null && <span>{t('fieldInvoiceAmount')}: <b className="mono">{fmtMoney(m.invoiceAmount, order.currency, locale)}</b></span>}
                            {m.dueDate && <span>{t('fieldDueDate')}: <b>{fmtDate(m.dueDate + 'T00:00:00', locale)}</b></span>}
                          </div>
                        )}
                        {m.note && (
                          <div style={{ fontSize: 13, lineHeight: 1.5, whiteSpace: 'pre-wrap', marginBottom: m.attachments.length ? 8 : 0 }}>
                            {m.note}
                          </div>
                        )}
                        {m.attachments.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            {m.attachments.map(a => (
                              <AttachmentChip key={a.id} a={a} />
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <SellOrderPaymentCard
                sellOrderId={order.id}
                takesBank={order.status !== 'Closed' && order.archivedAt === null}
                locale={locale}
                version={`${refreshKey}:${historyKey}`}
                onMoneyChanged={refreshMoney}
              />

              {fees && (
                <SellOrderFeesCard
                  sellOrderId={order.id}
                  party={order.customer.name}
                  archived={order.archivedAt !== null}
                  fees={fees}
                  onChanged={() => { reloadFees(); setHistoryKey(k => k + 1); }}
                />
              )}

              <ActionsPanel {...recActions.panel} className="so-page-card" />
              {recActions.overlay}

              {/* After-sales cases — a sold order can take a new one, an older
                  order shows what it already has. */}
              {showCases && (asEligible || asCases.length > 0) && (
                <div className="card so-page-card">
                  <div className="so-section-head"><Icon name="refresh" size={14} /> {t('soAfterSalesCases')}</div>
                  {asCases.length === 0 ? (
                    <div style={{ fontSize: 13, color: 'var(--fg-subtle)' }}>{t('soAfterSalesNone')}</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {asCases.map(c => (
                        <a
                          key={c.id}
                          href={hrefFor(afterSalesCasePath(c.id))}
                          onClick={onLinkClick(afterSalesCasePath(c.id))}
                          style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 13, textDecoration: 'none', color: 'inherit' }}
                        >
                          <span className="mono" style={{ fontWeight: 600 }}>{c.id}</span>
                          <span className={'chip ' + statusTone(c.status)} style={{ fontSize: 10.5 }}>
                            {t('asStatus_' + c.status.replace(/ /g, '_'))}
                          </span>
                          <span style={{ color: 'var(--fg-subtle)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                            {c.issue}
                          </span>
                          {c.amount != null && <span className="mono">{fmtMoney(c.amount, c.currency, locale)}</span>}
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Internal notes — the editor folds them into the form's Save;
                  a locked order saves them on their own. */}
              {mayWork ? (
                <div className="card so-page-card">
                  <div className="so-section-head"><Icon name="edit" size={14} /> {t('ieInternalNotes')}</div>
                  <textarea
                    className="input"
                    rows={3}
                    value={editable ? draft.notes : notesDraft}
                    disabled={!editable && notesSaving}
                    onChange={e => (editable ? setDraft({ ...draft, notes: e.target.value }) : setNotesDraft(e.target.value))}
                    placeholder={t('soTrackingPlaceholder')}
                    style={{ resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5 }}
                  />
                  {!editable && notesDraft !== savedNotes && (
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
                      <button className="btn sm" disabled={notesSaving} onClick={() => setNotesDraft(savedNotes)}>
                        {t('cancel')}
                      </button>
                      <button className="btn sm accent" disabled={notesSaving} onClick={saveNotes}>
                        <Icon name="check" size={12} /> {t('save')}
                      </button>
                    </div>
                  )}
                </div>
              ) : order.notes?.trim() && (
                <div className="card so-page-card">
                  <div className="so-section-head"><Icon name="note" size={14} /> {t('ieInternalNotes')}</div>
                  <div className="note-text">{order.notes.trim()}</div>
                </div>
              )}
              {/* The order's own files — the sale record, the invoice sent.
                  Live-saved, so a drop mid-edit survives Cancel. */}
              {order.attachments && (
                <SellOrderAttachments
                  key={order.id}
                  orderId={order.id}
                  initial={order.attachments}
                  readOnly={!mayWork}
                  onChanged={() => setHistoryKey(k => k + 1)}
                />
              )}
              <div className="card so-page-card" style={{ paddingTop: 8, paddingBottom: 8 }}>
                <details>
                  <summary style={{ cursor: 'pointer', fontWeight: 600, padding: '8px 0' }}>
                    {t('sodHistory')}
                  </summary>
                  <div style={{ marginTop: 8, marginBottom: 10 }}>
                    <SellOrderHistory sellOrderId={order.id} refreshKey={historyKey} />
                  </div>
                </details>
              </div>
            </div>
          </div>

          {editable && dirty && (
            <div className="so-footer so-page-foot">
              <span style={{ fontSize: 12, color: 'var(--fg-subtle)' }}>
                {t('sodUnsavedChanges')}
              </span>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                {/* Reloads the saved order over the draft. */}
                <button className="btn" onClick={leaving(refreshOrder)} disabled={saving || refreshing}>
                  {t('cancel')}
                </button>
                <button
                  className="btn accent"
                  onClick={save}
                  disabled={!dirty || saving || refreshing || (draftCurrency !== 'USD' && draftRateToUsd == null)}
                >
                  <Icon name="check2" size={14} /> {saving || refreshing ? t('sodSaving') : t('saveChanges')}
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {pending && order && draft && statusMeta && (
        <StatusChangeDialog
          orderId={order.id}
          to={pending}
          currentStatus={draft.status}
          initialNote={statusMeta[pending].note ?? ''}
          initialAttachments={statusMeta[pending].attachments}
          invoice={pending === 'Awaiting payment' ? {
            amount: statusMeta[pending].invoiceAmount ?? null,
            dueDate: statusMeta[pending].dueDate ?? null,
            currency: draft.currency,
            total: summary?.total ?? order.nativeTotal,
            locale,
          } : undefined}
          onCancel={() => setPending(null)}
          onConfirm={({ note, attachments, invoice }) => {
            setStatusMeta(prev => prev && {
              ...prev,
              [pending]: {
                note, attachments, when: new Date().toISOString(),
                ...(invoice ? { invoiceAmount: invoice.amount, dueDate: invoice.dueDate } : {}),
              },
            });
            setDraft({ ...draft, status: pending });
            setPending(null);
          }}
          onMutated={() => setHistoryKey(k => k + 1)}
          notice={pending === 'Done' && order.status !== 'Done' && order.marketSyncedParts ? (
            <MarketSyncCheck
              parts={marketSyncParts(order.lines)}
              syncedParts={order.marketSyncedParts}
              // A staged status doesn't change the saved prices a sync reads.
              blocked={editsUnsaved ? t('soMarketSyncSaveFirst') : null}
              onSync={() => setDoneSyncing(true)}
            />
          ) : undefined}
        />
      )}
      {amendAsk !== null && order && (
        <Modal onClose={() => setAmendAsk(null)} shellStyle={{ maxWidth: 480, width: 'calc(100vw - 80px)' }}>
          <div className="modal-head">
            <div>
              <div className="modal-title">{t('soAmendTitle', { id: order.id })}</div>
              <div className="modal-sub" style={{ lineHeight: 1.5 }}>{t('soAmendSub', { status: order.status })}</div>
            </div>
          </div>
          <div className="modal-body">
            <label className="label" htmlFor="so-amend-reason">{t('soAmendReasonLabel')}</label>
            <textarea
              id="so-amend-reason"
              className="input"
              rows={3}
              maxLength={500}
              autoFocus
              value={amendAsk}
              placeholder={t('soAmendReasonPh')}
              onChange={e => setAmendAsk(e.target.value)}
              style={{ resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5, width: '100%' }}
            />
          </div>
          <div className="modal-foot">
            <button className="btn" onClick={() => setAmendAsk(null)}>{t('cancel')}</button>
            <button
              className="btn accent"
              disabled={!amendAsk.trim()}
              onClick={() => { setAmendReason(amendAsk.trim()); setAmendAsk(null); }}
            >
              {t('soAmendStart')}
            </button>
          </div>
        </Modal>
      )}
      {doneSyncing && order && (
        <MarketSyncDialog
          orderId={order.id}
          // Only what the check named: ticking a part synced earlier would
          // re-record it at whatever percent this dialog holds now.
          parts={marketSyncParts(order.lines).filter(p => !order.marketSyncedParts?.includes(p.canonPart))}
          linesVersion={order.linesVersion}
          currency={order.currency}
          locale={locale}
          zIndex={120}
          onClose={() => setDoneSyncing(false)}
          onSynced={onMarketSynced}
        />
      )}
      {adding && draft && (
        <AddInventoryPicker
          excludeIds={new Set(draft.lines.map(l => l.inventoryId).filter((x): x is string => !!x))}
          locale={locale}
          onClose={() => setAdding(false)}
          onAdd={addLines}
        />
      )}
      {taking && takingLines.length > 0 && order && draft && (
        <SellOrderTakeDialog
          mode={taking.mode}
          name={[takingLines[0]!.label, ...new Set(takingLines.map(l => l.shortCode).filter(Boolean))].join(' ')}
          lines={takingLines}
          wholeOrder={takingLines.length === draft.lines.length
            || (taking.mode === 'move' && !draft.lines.some(l => l.qty > 0 && !taking.cids.has(l._cid)))}
          packedIds={packedIds}
          orderId={order.id}
          linesVersion={linesBase.current}
          amendReason={amendReason}
          currency={draft.currency}
          customerId={draft.customerId}
          customers={customers.length ? customers : [{
            id: order.customer.id, name: order.customer.name,
            short_name: order.customer.short, region: order.customer.region,
          }]}
          onCustomerCreated={c => setCustomers(prev => [...prev, c])}
          locale={locale}
          onClose={() => setTaking(null)}
          onRemove={take => { takeOff(take); setTaking(null); }}
          onMoved={(to, n) => {
            setTaking(null);
            showSuccessToast(t(n === 1 ? 'sodMovedToastOne' : 'sodMovedToast', { n, id: to }));
            refreshOrder();
            setHistoryKey(k => k + 1);
          }}
        />
      )}
      {foundAsk && (
        <Modal onClose={() => { if (!foundAsk.busy) setFoundAsk(null); }} shellStyle={{ maxWidth: 460, width: 'calc(100vw - 80px)' }}>
          <div className="modal-head">
            <div className="modal-title">{t('sodFoundAskTitle')}</div>
          </div>
          <div className="modal-body found-form">
            <p className="found-form-lead">
              {t('sodFoundAskBody', {
                lot: foundAsk.line.sourceOrderId
                  ? `${foundAsk.line.sourceOrderId}${foundAsk.line.sourceLineNo != null ? ` #${foundAsk.line.sourceLineNo}` : ''}`
                  : (foundAsk.line.partNumber || foundAsk.line.label),
                free: foundAsk.free, n: foundQty(foundAsk.qtyText) ?? 0,
              })}
            </p>
            {foundAsk.already !== undefined && (
              <p className="found-form-lead" role="status">{t('sodFoundAlready', { n: foundAsk.already })}</p>
            )}
            <label className="found-field">
              {t('sodFoundQty')}
              <input
                className="input found-qty"
                type="number"
                min={1}
                step={1}
                value={foundAsk.qtyText}
                onChange={e => setFoundAsk(a => a && { ...a, qtyText: e.target.value })}
              />
            </label>
            <label className="found-field">
              {t('sodFoundNote')}
              <textarea
                className="input"
                autoFocus
                rows={2}
                maxLength={200}
                placeholder={t('sodFoundNotePlaceholder')}
                value={foundAsk.note}
                onChange={e => setFoundAsk(a => a && { ...a, note: e.target.value })}
              />
            </label>
          </div>
          <div className="modal-foot">
            <button className="btn" disabled={foundAsk.busy} onClick={() => setFoundAsk(null)}>{t('cancel')}</button>
            <button
              className="btn primary"
              disabled={foundAsk.busy || foundQty(foundAsk.qtyText) === null || !foundAsk.note.trim()}
              onClick={() => { void confirmFound(); }}
            >
              {t('sodFoundConfirm', { n: foundQty(foundAsk.qtyText) ?? 0 })}
            </button>
          </div>
        </Modal>
      )}
      {confirmRemove && (
        <Modal onClose={() => setConfirmRemove(null)} shellStyle={{ maxWidth: 420, width: 'calc(100vw - 80px)' }}>
          <div className="modal-head">
            <div className="modal-title">{t('soRemovePackedTitle')}</div>
          </div>
          <div className="modal-body" style={{ padding: 20 }}>
            <p style={{ margin: 0, fontSize: 13.5 }}>
              {t('soRemovePackedBody', { pn: confirmRemove.partNumber || confirmRemove.label })}
            </p>
          </div>
          <div className="modal-foot">
            <button className="btn" autoFocus onClick={() => setConfirmRemove(null)}>{t('cancel')}</button>
            <button
              className="btn danger"
              onClick={() => { removeLine(confirmRemove._cid); setConfirmRemove(null); }}
            >
              {t('soRemovePackedConfirm')}
            </button>
          </div>
        </Modal>
      )}
      {confirmArchive && order && (
        <ArchiveSellOrderDialog
          orderId={order.id}
          onCancel={() => setConfirmArchive(false)}
          onConfirmed={() => { setConfirmArchive(false); toList(); }}
        />
      )}
      {showCloseDialog && order && (
        <CloseSellOrderDialog
          orderId={order.id}
          currentStatus={order.status}
          onCancel={() => setShowCloseDialog(false)}
          onClosed={() => {
            setShowCloseDialog(false);
            // Close is the off-ramp — same pattern as Archive: back to the
            // list, where the row now reads Closed and can be Reopened.
            toList();
          }}
        />
      )}
      {showReopenDialog && order && (
        <ReopenSellOrderDialog
          orderId={order.id}
          from={order.status === 'Done' ? 'Done' : 'Closed'}
          onCancel={() => setShowReopenDialog(false)}
          onReopened={() => {
            setShowReopenDialog(false);
            // Stay on the order so the user can continue editing it, now Draft
            // or Awaiting payment. refreshKey re-runs the GET so
            // status/locked/header-strip flip.
            refreshOrder();
            setHistoryKey(k => k + 1);
          }}
        />
      )}
    </fieldset>
  );
}

// Type-the-SO-id confirm dialog. Local to DesktopSellOrders — the only
// caller. Disabled "Archive" button until the typed text exactly matches
// the order id (case-sensitive). Errors render inline; dialog stays open
// so the user can retry.
function ArchiveSellOrderDialog({
  orderId, onCancel, onConfirmed,
}: {
  orderId: string;
  onCancel: () => void;
  onConfirmed: () => void;
}) {
  const { t } = useT();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const matches = typed.trim() === orderId;

  const submit = async () => {
    if (!matches || busy) return;
    setBusy(true);
    setError(null);
    try {
      await archiveSellOrder(orderId);
      onConfirmed();
    } catch (e) {
      // A refusal (an order that still owes a close or a payment) says why in
      // its body; anything without one gets the generic line, not "HTTP 500".
      const body = e instanceof ApiError ? e.body as { error?: unknown } | null : null;
      setError(typeof body?.error === 'string' ? body.error : t('soArchiveFailed'));
      setBusy(false);
    }
  };

  return (
    <Modal onClose={() => { if (!busy) onCancel(); }} shellStyle={{ maxWidth: 460, width: 'calc(100vw - 80px)' }}>
      <div className="modal-head">
        <div className="modal-title">{t('soArchiveTitle')}</div>
      </div>
      <div className="modal-body" style={{ padding: 20 }}>
        <p style={{ marginTop: 0, fontSize: 13.5 }}>{t('soArchiveBody')}</p>
        <label className="label" style={{ marginTop: 12 }}>
          {t('dangerTypeToConfirmPrefix')} <span className="mono" style={{ fontWeight: 600 }}>{orderId}</span> {t('dangerTypeToConfirmSuffix')}
        </label>
        <input
          className="input mono"
          autoFocus
          value={typed}
          onChange={e => setTyped(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && matches) submit(); }}
          placeholder={orderId}
        />
        {error && (
          <div role="alert" style={{ marginTop: 10, color: 'var(--neg, #c0392b)', fontSize: 13 }}>
            {error}
          </div>
        )}
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onCancel} disabled={busy}>{t('cancel')}</button>
        {/* Archiving only hides the order and Unarchive brings it back, so it
            is not styled as a destructive action. */}
        <button
          className="btn accent"
          onClick={submit}
          disabled={!matches || busy}
        >
          {busy ? t('soArchiving') : t('archive')}
        </button>
      </div>
    </Modal>
  );
}
