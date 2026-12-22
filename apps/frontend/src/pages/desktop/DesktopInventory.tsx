import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Icon, type IconName } from '../../components/Icon';
import { useT } from '../../lib/i18n';
import { categoryName } from '../../lib/orderPresentation';
import { useCan, useMayWork, useStockMoney } from '../../lib/access';
import { usePreference } from '../../lib/preferences';
import { usePersisted, useScrollMemory, forgetPersisted } from '../../lib/listMemory';
import { api } from '../../lib/api';
import { forEachKeysetPage } from '../../lib/keysetPages';
import { UNTYPED_ITEM, isInventorySortCol, type InventorySortCol } from '@recycle-erp/shared';
import { nextSort, type SortState } from '../../components/SortTh';
import { handleFetchError } from '../../lib/errorToast';
import { useEscapeKey } from '../../lib/useEscapeKey';
import { fmtUSD, fmtUSD0, fmtDateShort, relTime, canonicalPartNumber } from '../../lib/format';
import { categoryFilterOptions } from '../../lib/lookups';
import type { Warehouse } from '../../lib/types';
import { DesktopSellOrderDraft, type DraftItem } from './DesktopSellOrderDraft';
import { DesktopInventoryTransfer, type TransferItem } from './DesktopInventoryTransfer';
import { DesktopActivityDrawer } from './DesktopActivityDrawer';
import { SellOrderPickerDialog } from '../../components/SellOrderPickerDialog';
import type { SellableItem } from '../../components/AddInventoryPicker';
import { stashSellOrderPrefill } from '../../lib/sellOrderPrefill';
import { navigate } from '../../lib/route';
import { TableSkeleton } from '../../components/Skeleton';
import { SerialNumbers } from '../../components/SerialNumbers';
import { RefinePanel } from '../../components/RefinePanel';
import { InventoryProductTable } from './InventoryProductTable';
import { BulkSendToEbayDialog, type BulkEbayLot } from './ebay/BulkSendToEbay';
import { lineSpecLabel } from '../../lib/lineGroups';
import type { ProductGroup, ProductLot } from './InventoryProductTable';
import { loadWarehouses } from '../../lib/warehouses';
import { rememberSelectedRows, resolveSelectedRows } from '../../lib/inventorySelection';
import { ShareCatalogButton } from '../../components/ShareCatalogButton';
import { ViewOnlyNote } from '../../components/ViewOnlyNote';

type InventoryRow = {
  id: string;
  category: 'RAM' | 'SSD' | 'HDD' | 'Other';
  brand: string | null;
  capacity: string | null;
  generation: string | null;
  type: string | null;
  classification: string | null;
  rank: string | null;
  speed: string | null;
  interface: string | null;
  form_factor: string | null;
  description: string | null;
  item_type: string | null;
  part_number: string | null;
  short_code?: string | null;
  serial_number: string | null;
  condition: string;
  qty: number;
  unit_cost: number;
  sell_price: number | null;
  status: string;
  health: number | null;
  rpm: number | null;
  warehouse_id: string | null;
  warehouse_short: string | null;
  warehouse_region: string | null;
  user_initials: string;
  user_name: string;
  created_at: string;
  order_id: string;
  // The lot's # on its PO's page. Absent from a backend older than this bundle.
  po_line_no?: number | null;
  // Manager-only; absent for purchasers and from an older backend.
  committed_qty?: number;
};

type Props = {
  onEditItem: (id: string) => void;
  showToast?: (msg: string, kind?: 'success' | 'error') => void;
};

type ColId =
  | 'id' | 'date' | 'category' | 'partNumber' | 'warehouse' | 'condition'
  | 'qty' | 'unitCost' | 'totalCost' | 'sellPrice' | 'profit' | 'margin' | 'submitter';

// Columns the grouped view can actually honor. The rest (id/date/profit/
// margin/submitter) are lot-level only and have no grouped column, so the
// Columns menu hides them while in grouped view instead of listing dead toggles.
const GROUPED_COL_IDS = new Set<ColId>([
  'category', 'partNumber', 'warehouse', 'condition', 'qty', 'unitCost', 'totalCost', 'sellPrice', 'margin',
]);

// Sub-filter facets per category. `key` doubles as the facets-response key the
// backend returns; `param` is what the query string sends (the backend uses
// `form` as the param shortcut for the `form_factor` column).
type AttrSpec = { key: string; param: string; tKey: string; format?: (v: string) => string };
const ATTR_SCHEMA: Record<'RAM' | 'SSD' | 'HDD', AttrSpec[]> = {
  RAM: [
    { key: 'generation',     param: 'generation',     tKey: 'generation' },
    { key: 'speed',          param: 'speed',          tKey: 'invAttrSpeed', format: v => `${v} MHz` },
    { key: 'brand',          param: 'brand',          tKey: 'brand' },
    { key: 'capacity',       param: 'capacity',       tKey: 'capacity' },
    { key: 'type',           param: 'type',           tKey: 'invAttrDevice' },
    { key: 'classification', param: 'classification', tKey: 'invAttrForm' },
    { key: 'rank',           param: 'rank',           tKey: 'rank' },
  ],
  SSD: [
    { key: 'brand',       param: 'brand',     tKey: 'brand' },
    { key: 'capacity',    param: 'capacity',  tKey: 'capacity' },
    { key: 'interface',   param: 'interface', tKey: 'invAttrInterface' },
    { key: 'form_factor', param: 'form',      tKey: 'formFactor' },
  ],
  HDD: [
    { key: 'brand',       param: 'brand',     tKey: 'brand' },
    { key: 'capacity',    param: 'capacity',  tKey: 'capacity' },
    { key: 'interface',   param: 'interface', tKey: 'invAttrInterface' },
    { key: 'form_factor', param: 'form',      tKey: 'formFactor' },
    { key: 'rpm',         param: 'rpm',       tKey: 'rpm', format: v => `${v} RPM` },
  ],
};
// Numeric attrs need natural sort (2400 before 16000); the rest collate as
// strings so e.g. 4GB/8GB/16GB still go in catalog-natural order on chips.
const NUMERIC_ATTRS = new Set(['speed', 'rpm']);
function sortAttrValues(key: string, values: string[]): string[] {
  if (NUMERIC_ATTRS.has(key)) {
    return [...values].sort((a, b) => Number(a) - Number(b));
  }
  return [...values].sort((a, b) => {
    // Untyped is a backlog bucket, not a type — it sits after the real ones
    // rather than wherever its sentinel happens to collate.
    if (a === UNTYPED_ITEM) return 1;
    if (b === UNTYPED_ITEM) return -1;
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  });
}

export function DesktopInventory({ onEditItem, showToast }: Props) {
  const { t, locale } = useT();
  const can = useCan();
  const mayWork = useMayWork('inventory.view');
  const mayTransfer = useMayWork('transfers.view') && can('inventory.view');
  const shows = useStockMoney();
  // Without it the list is only the reader's own lots, and has no costs.
  const seesStock = can('inventory.view');
  const seesSales = seesStock && can('sellorders.view');
  const seesEbay = seesStock && can('ebay.view');
  // Someone who sees only their own lots edits them, as far as the route lets them.
  const editsLots = mayWork || !seesStock;

  const [items, setItems] = useState<InventoryRow[]>([]);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [whs, setWhs] = useState<Warehouse[]>([]);
  // Persisted across the open-item → back round-trip (see lib/listMemory).
  const [filter, setFilter] = usePersisted<string>('desktop.inventory.filter', 'all');
  // Sold lots are a terminal state; hidden by default so the working list stays
  // lean. The backend drops them unless includeSold is set (or a status is
  // picked explicitly — see inventoryWhereFrag).
  const [showSold, setShowSold] = usePersisted<boolean>('desktop.inventory.showSold', false);
  // Hide lots already claimed by a pending sell order (Draft/Shipped/Awaiting
  // payment) so a fresh sell order doesn't re-pick committed stock.
  const [hidePending, setHidePending] = usePersisted<boolean>('desktop.inventory.hidePending', false);
  // Lots on eBay, or not: a manager's filter, like the listings themselves.
  const [ebayFilter, setEbayFilter] = usePersisted<'all' | 'listed' | 'none'>('desktop.inventory.ebay', 'all');
  const [warehouseFilter, setWarehouseFilter] = usePersisted<string>('desktop.inventory.warehouseFilter', 'all');
  const [search, setSearch] = usePersisted<string>('desktop.inventory.search', '');
  const [selected, setSelected] = usePersisted<Set<string>>('desktop.inventory.selected', new Set());
  const [selectedRows, setSelectedRows] =
    usePersisted<Map<string, InventoryRow>>('desktop.inventory.selectedRows', new Map());

  // Persisted column visibility
  const ALL_COLS: { id: ColId; tKey: string; managerOnly?: boolean; defaultOff?: boolean }[] = useMemo(() => ([
    { id: 'id',         tKey: 'invColId' },
    { id: 'date',       tKey: 'date' },
    { id: 'category',   tKey: 'category' },
    { id: 'partNumber', tKey: 'partNumber' },
    { id: 'warehouse',  tKey: 'warehouse' },
    { id: 'condition',  tKey: 'condition' },
    { id: 'qty',        tKey: 'qty' },
    { id: 'unitCost',   tKey: 'unitCost', managerOnly: true },
    // Off until asked for: the table already runs past 1280 px wide.
    { id: 'totalCost',  tKey: 'totalCost', managerOnly: true, defaultOff: true },
    { id: 'sellPrice',  tKey: 'sellPrice' },
    { id: 'profit',     tKey: 'profit',    managerOnly: true },
    { id: 'margin',     tKey: 'margin',    managerOnly: true },
    { id: 'submitter',  tKey: 'submittedBy' },
  ]), []);
  const TOGGLEABLE_COLS = useMemo(
    () => ALL_COLS.filter(c => c.id === 'sellPrice' ? shows.price : !c.managerOnly || shows.cost),
    [ALL_COLS, shows.cost, shows.price],
  );
  // Server-backed per-user column visibility. Manager vs purchaser have
  // separate keys because managers can toggle cost/profit/margin columns
  // that don't exist for purchasers.
  const colsKey = seesStock ? 'inventory.cols.manager' : 'inventory.cols.purchaser';
  const defaultCols = useMemo(
    () => ALL_COLS.filter(c => (!c.managerOnly || seesStock) && !c.defaultOff).map(c => c.id) as string[],
    [ALL_COLS, seesStock],
  );
  const [products, setProducts] = useState<ProductGroup[]>([]);
  const [productsLoaded, setProductsLoaded] = useState(false);
  // Every sellable lot the filters match, past the groups `products` lists.
  // Null from a backend older than this bundle.
  const [sellableIds, setSellableIds] = useState<string[] | null>(null);

  // Sub-filter state. Persisted PER CATEGORY so toggling RAM → SSD → RAM keeps
  // your RAM chips, but new category lookups start fresh. Fold-open is sticky
  // across all categories; we auto-open it on first selection (see below).
  type AttrMap = Record<string, string[]>;
  const [attrFiltersByCat, setAttrFiltersByCat] =
    usePersisted<Record<string, AttrMap>>('desktop.inventory.attrs', {});
  const attrFilters: AttrMap = attrFiltersByCat[filter] ?? {};
  const setAttrFilters = (next: AttrMap) =>
    setAttrFiltersByCat({ ...attrFiltersByCat, [filter]: next });
  const [attrPanelOpen, setAttrPanelOpen] =
    usePersisted<boolean>('desktop.inventory.attrPanelOpen', false);
  const [facets, setFacets] =
    useState<Record<string, Record<string, number>>>({});
  const [whProductCounts, setWhProductCounts] =
    useState<Record<string, number>>({});
  const [whProductTotal, setWhProductTotal] = useState<number>(0);
  // Products on their way to each warehouse: not counted there until received.
  const [whInbound, setWhInbound] = useState<Record<string, number>>({});

  // `Other` carries no spec columns, so its item type is the only facet — and
  // the only one whose chips are localized, hence built here rather than in
  // the module-level table.
  const attrSchema: AttrSpec[] = useMemo(() => {
    if (filter === 'Other') {
      return [{
        key: 'item_type',
        param: 'itemType',
        tKey: 'itPanelTitle',
        format: (v: string) => (v === UNTYPED_ITEM ? t('itUntyped') : v),
      }];
    }
    return filter === 'RAM' || filter === 'SSD' || filter === 'HDD'
      ? ATTR_SCHEMA[filter as 'RAM' | 'SSD' | 'HDD']
      : [];
  }, [filter, t]);
  const toggleAttrValue = (key: string, value: string) => {
    const cur = attrFilters[key] ?? [];
    const next = cur.includes(value)
      ? cur.filter(v => v !== value)
      : [...cur, value];
    const merged = { ...attrFilters };
    if (next.length === 0) delete merged[key]; else merged[key] = next;
    setAttrFilters(merged);
  };
  const clearAttrFilters = () => setAttrFilters({});
  const [colsList, setColsList] = usePreference(colsKey, defaultCols);
  const visibleCols = useMemo(() => new Set(colsList as ColId[]), [colsList]);
  const isVis = (id: ColId) => visibleCols.has(id);
  // Menu only lists toggles the grouped table honors — the lot-level-only
  // columns (id/date/profit/margin/submitter) have no grouped column.
  const menuCols = useMemo(
    () => TOGGLEABLE_COLS.filter(c => GROUPED_COL_IDS.has(c.id)),
    [TOGGLEABLE_COLS],
  );
  const menuOnCount = useMemo(
    () => menuCols.filter(c => visibleCols.has(c.id)).length,
    [menuCols, visibleCols],
  );
  const toggleCol = (id: ColId) => {
    const next = new Set(visibleCols);
    if (next.has(id)) next.delete(id); else next.add(id);
    setColsList([...next]);
  };
  // Click cycles desc → asc → the workbook order the server sends unsorted.
  const [sort, setSort] = usePersisted<SortState>('desktop.inventory.sort', { col: '', dir: null });
  const cycleSort = (col: string) => setSort(s => nextSort(s, col));
  // A sort on a column the table no longer draws would order the rows by
  // something nobody can see.
  const sortColShown: Record<InventorySortCol, boolean> = {
    product: true, partNumber: isVis('partNumber'), qty: isVis('qty'), lots: true,
    warehouses: isVis('warehouse'), cost: shows.cost && isVis('unitCost'), sell: shows.price && isVis('sellPrice'),
    collected: true,
  };
  const activeSort: SortState = sort.dir && isInventorySortCol(sort.col) && sortColShown[sort.col]
    ? sort : { col: '', dir: null };
  const [colsMenuOpen, setColsMenuOpen] = useState(false);
  const colsMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!colsMenuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (colsMenuRef.current && !colsMenuRef.current.contains(e.target as Node)) {
        setColsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [colsMenuOpen]);

  // Shared query string for the flat list and the grouped product fetch, so
  // the two views always filter identically (was duplicated in both effects).
  // Attribute chips are flattened into multi-value params (`?generation=DDR4,DDR5`)
  // and only sent when the active category has them in its schema — keeps
  // stale RAM chips out of an SSD query.
  const filterQuery = useMemo(() => {
    const params = new URLSearchParams();
    if (filter !== 'all') params.set('category', filter);
    if (showSold) params.set('includeSold', '1');
    if (seesSales && hidePending) params.set('hidePending', '1');
    if (seesEbay && ebayFilter !== 'all') params.set('ebay', ebayFilter);
    if (warehouseFilter !== 'all') params.set('warehouse', warehouseFilter);
    if (search.trim()) params.set('q', search.trim());
    for (const spec of attrSchema) {
      const vals = attrFilters[spec.key];
      if (vals && vals.length) params.set(spec.param, vals.join(','));
    }
    return params.toString();
  }, [filter, showSold, seesSales, hidePending, seesEbay, ebayFilter, warehouseFilter, search, attrSchema, attrFilters]);

  const [reloadKey, setReloadKey] = useState(0);

  // Data fetch (debounced on search/filters)
  useEffect(() => {
    let alive = true;
    const handle = setTimeout(() => {
      // Every page: the list used to end at the 200 newest lots with no sign
      // that it had.
      forEachKeysetPage<InventoryRow>(
        (cursor) => api.get<{ items: InventoryRow[]; nextCursor: string | null }>(
          `/api/inventory?${filterQuery}&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`),
        (page, meta) => {
          if (!alive) return false;
          setItems(prev => (meta.first ? page : [...prev, ...page]));
          setLoadedOnce(true);
        },
      )
        .catch(handleFetchError)
        .finally(() => { if (alive) setLoadedOnce(true); });
    }, 200);
    return () => { alive = false; clearTimeout(handle); };
  }, [filterQuery, reloadKey]);

  // The server sorts, not the table: it lists at most 200 products, and a
  // column sort has to rank every product the filters match.
  const productsQuery = activeSort.dir
    ? [filterQuery, `sort=${activeSort.col}&dir=${activeSort.dir}`].filter(Boolean).join('&')
    : filterQuery;

  useEffect(() => {
    // Products endpoint is also our source of facet + warehouse counts.
    let alive = true;
    const h = setTimeout(() => {
      api.get<{
        products: ProductGroup[];
        facets?: Record<string, Record<string, number>>;
        warehouse_counts?: Record<string, number>;
        warehouse_in_transit?: Record<string, number>;
        total?: number;
        sellable_ids?: string[];
      }>(`/api/inventory/products?${productsQuery}`)
        .then(r => {
          if (!alive) return;
          setProducts(r.products);
          setProductsLoaded(true);
          setFacets(r.facets ?? {});
          setWhProductCounts(r.warehouse_counts ?? {});
          setWhInbound(r.warehouse_in_transit ?? {});
          setWhProductTotal(r.total ?? r.products.length);
          setSellableIds(r.sellable_ids ?? null);
        })
        .catch(err => {
          if (alive) { setProducts([]); setProductsLoaded(true); setSellableIds(null); }
          handleFetchError(err);
        });
    }, 200);
    return () => { alive = false; clearTimeout(h); };
  }, [productsQuery, reloadKey]);

  useEffect(() => {
    let alive = true;
    loadWarehouses()
      .then(items => { if (alive) setWhs(items); })
      .catch(handleFetchError);
    return () => { alive = false; };
  }, []);

  // Restore the list scroll position when returning from an item's edit page.
  // "Ready" = the grouped rows have actually rendered.
  const tableScrollRef = useScrollMemory('desktop.inventory', productsLoaded);

  // Per-warehouse counts come from /api/inventory/products which counts
  // distinct products with drop-self warehouse semantics — so a warehouse pill
  // shows its true product count even after another warehouse is selected.
  // Falls back to a flat-list approximation while the products call is in
  // flight (first paint only).
  const warehouseCounts = useMemo(() => {
    if (Object.keys(whProductCounts).length) return whProductCounts;
    const m: Record<string, number> = {};
    items.forEach(r => { if (r.warehouse_id && r.status !== 'In Transit') m[r.warehouse_id] = (m[r.warehouse_id] ?? 0) + 1; });
    return m;
  }, [whProductCounts, items]);
  const allWarehousesCount = whProductTotal || items.length;

  // Selection helpers
  const clearSelection = () => setSelected(new Set());

  // Selected lot ids can originate in the grouped product view, whose lots
  // are NOT in the flat `items` list (different endpoint + caps). Synthesise
  // an InventoryRow-equivalent from each ProductLot and its ProductGroup
  // so bulk actions (sell order / transfer) and the selection totals see
  // grouped-view selections too — not just the flat 200-row slice.
  const groupedRowsById = useMemo(() => {
    const m = new Map<string, InventoryRow>();
    for (const g of products) {
      for (const lot of g.lines) {
        // The lot's spec, not the group head's: "Mixed" groups a Kingston DDR4
        // SODIMM with DDR3 RDIMMs, and the sell order stores the label built
        // from this row. The group's only stands in for an older backend.
        const own = <K extends keyof ProductLot & keyof ProductGroup>(k: K) =>
          (lot[k] !== undefined ? lot[k] : g[k]) as ProductGroup[K];
        m.set(lot.id, {
          id: lot.id,
          category: g.category as InventoryRow['category'],
          brand: own('brand'), capacity: own('capacity'), generation: own('generation'),
          type: own('type'), classification: own('classification'), rank: own('rank'),
          speed: own('speed'), interface: own('interface'), form_factor: own('form_factor'),
          description: own('description'), item_type: own('item_type'),
          // The group's part number can be a RAM family's `…-CTD*` label; a
          // sell order or a market lookup needs the lot's own.
          part_number: lot.part_number ?? g.part_number,
          short_code: lot.short_code,
          serial_number: lot.serial_number,
          condition: lot.condition, qty: lot.qty,
          unit_cost: lot.unit_cost ?? 0, sell_price: lot.sell_price,
          status: lot.status, health: lot.health, rpm: own('rpm'),
          warehouse_id: lot.warehouse_id, warehouse_short: lot.warehouse_short,
          warehouse_region: null,
          user_initials: lot.user_initials, user_name: lot.user_name,
          created_at: lot.created_at, order_id: lot.order_id, po_line_no: lot.po_line_no,
        });
      }
    }
    return m;
  }, [products]);

  // The flat row wins over the synthesised grouped one — it carries more.
  const freshRowsById = useMemo(() => {
    const m = new Map(groupedRowsById);
    for (const r of items) m.set(r.id, r);
    return m;
  }, [items, groupedRowsById]);
  // Both lists hold only what the current search returns, so a lot picked
  // under an earlier search resolves from the snapshot taken when it loaded.
  useEffect(() => {
    setSelectedRows(prev => rememberSelectedRows(selected, freshRowsById, prev));
  }, [selected, freshRowsById, setSelectedRows]);
  const selectedItems = useMemo(
    () => resolveSelectedRows(selected, freshRowsById, selectedRows),
    [selected, freshRowsById, selectedRows],
  );
  const selectedTotals = useMemo(() => {
    const lines = selectedItems.length;
    const qty   = selectedItems.reduce((a, r) => a + r.qty, 0);
    const value = selectedItems.reduce((a, r) => a + ((r.sell_price ?? 0) * r.qty), 0);
    return { lines, qty, value };
  }, [selectedItems]);

  // "Select all" targets every sellable lot the filters match — the server's
  // list, which reaches past the groups the page shows and holds each lot to
  // the warehouse and attribute chips on its own. Without it (an older
  // backend), the sellable lots of the listed groups, narrowed per lot to the
  // active warehouse only.
  const filterSellableIds = useMemo(() => {
    if (sellableIds) return sellableIds;
    const ids: string[] = [];
    for (const g of products) {
      for (const l of g.lines) {
        if (l.status !== 'Reviewing' && l.status !== 'Done') continue;
        if (warehouseFilter !== 'all' && l.warehouse_id !== warehouseFilter) continue;
        ids.push(l.id);
      }
    }
    return ids;
  }, [sellableIds, products, warehouseFilter]);
  const selectAllState: 'empty' | 'none' | 'some' | 'all' = useMemo(() => {
    if (!filterSellableIds.length) return 'empty';
    const n = filterSellableIds.reduce((a, id) => a + (selected.has(id) ? 1 : 0), 0);
    return n === 0 ? 'none' : n === filterSellableIds.length ? 'all' : 'some';
  }, [filterSellableIds, selected]);
  const selectingAll = useRef(false);
  // Only touches the current filter's ids — selections made under other
  // filters survive; "Clear" remains the full wipe. Lots in groups the page
  // doesn't list have no row here yet, and every bulk action needs one, so
  // those are fetched before they join the selection.
  const toggleSelectAll = () => {
    if (selectingAll.current) return;
    const ids = filterSellableIds;
    if (ids.length > 0 && ids.every(id => selected.has(id))) {
      setSelected(prev => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
      return;
    }
    const missing = new Set(ids.filter(id => !freshRowsById.has(id) && !selectedRows.has(id)));
    if (missing.size === 0) {
      setSelected(prev => new Set([...prev, ...ids]));
      return;
    }
    selectingAll.current = true;
    api.post<{ items: InventoryRow[] }>('/api/inventory/rows', { ids: [...missing] })
      .then(r => {
        const fetched = new Map(r.items.map(row => [row.id, row]));
        // A lot sold, archived or emptied since the list loaded comes back
        // without a row; it stays out, and leaves the select-all set too, or
        // the checkbox could never read "all" or clear.
        setSellableIds(prev => prev?.filter(id => !missing.has(id) || fetched.has(id)) ?? prev);
        // Selected before remembered: the remember-effect keeps only rows whose
        // ids are selected, and this merge lands on whatever it left.
        setSelected(prev => {
          const next = new Set(prev);
          for (const id of ids) if (!missing.has(id) || fetched.has(id)) next.add(id);
          return next;
        });
        setSelectedRows(prev => new Map([...prev, ...fetched]));
      })
      .catch(handleFetchError)
      .finally(() => { selectingAll.current = false; });
  };

  // ── Render helpers ──────────────────────────────────────────────────────────
  const itemLabel = (r: InventoryRow) =>
      r.category === 'RAM' ? `${r.brand ?? ''} ${r.capacity ?? ''} ${r.generation ?? ''}`.trim()
    : r.category === 'SSD' ? `${r.brand ?? ''} ${r.capacity ?? ''}`.trim()
    : r.category === 'HDD' ? `${r.brand ?? ''} ${r.capacity ?? ''}`.trim()
    : (r.description ?? '');
  const itemSpec = (r: InventoryRow) =>
      r.category === 'RAM' ? [r.classification, r.rank, r.speed && `${r.speed}MHz`].filter(Boolean).join(' · ')
    : r.category === 'SSD' ? [r.interface, r.form_factor, r.health != null && `${r.health}%`].filter(Boolean).join(' · ')
    : r.category === 'HDD' ? [r.interface, r.form_factor, r.rpm && `${r.rpm}rpm`, r.health != null && `${r.health}%`].filter(Boolean).join(' · ')
    : [r.item_type, r.condition].filter(Boolean).join(' · ');

  // Draft-modal state: holds the items we hand off to the modal. Snapshotted
  // when the user clicks "Create sell order" so further selection changes on
  // the table don't mutate what's in the modal.
  const [draftItems, setDraftItems] = useState<DraftItem[] | null>(null);
  const [transferItems, setTransferItems] = useState<TransferItem[] | null>(null);
  // "Add to sell order": the order picker, holding the selection snapshotted
  // at click time (like draftItems) for that order's edit page to append.
  const [addToOrder, setAddToOrder] = useState<SellableItem[] | null>(null);
  const [showActivity, setShowActivity] = useState(false);
  const [quickView, setQuickView] = useState<InventoryRow | null>(null);
  const [exporting, setExporting] = useState(false);

  // With rows selected, export exactly the selection (ids override the list
  // filters server-side), posted because a select-all's ids overflow a URL.
  // Otherwise the FULL filtered set — the backend drops the 200-row list cap
  // for the xlsx, and the live filterQuery keeps the file matching what's on
  // screen. The grouped view exports one row per product.
  const runExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const params = new URLSearchParams(filterQuery);
      params.set('view', 'grouped');
      const path = `/api/inventory/export?${params.toString()}`;
      if (selectedItems.length > 0) {
        await api.download(path, 'inventory.xlsx', { ids: selectedItems.map(r => r.id) });
      } else {
        await api.download(path, 'inventory.xlsx');
      }
    } catch (e) {
      handleFetchError(e);
    } finally {
      setExporting(false);
    }
  };

  const buildDraftItems = (rows: InventoryRow[]): DraftItem[] => rows.map(r => ({
    id: r.id,
    category: r.category,
    label: itemLabel(r) || r.id.slice(0, 8),
    subLabel: itemSpec(r) || null,
    partNumber: r.part_number,
    shortCode: r.short_code,
    qty: r.qty,
    committedQty: r.committed_qty,
    unitCost: r.unit_cost,
    sellPrice: r.sell_price,
    warehouseId: r.warehouse_id,
    warehouseShort: r.warehouse_short,
    condition: r.condition,
  }));

  const buildTransferItems = (rows: InventoryRow[]): TransferItem[] => rows.map(r => ({
    id: r.id,
    category: r.category,
    label: itemLabel(r) || r.id.slice(0, 8),
    subLabel: itemSpec(r) || null,
    partNumber: r.part_number,
    qty: r.qty,
    committedQty: r.committed_qty ?? 0,
    warehouseId: r.warehouse_id,
    warehouseShort: r.warehouse_short,
  }));

  // qty is the raw lot qty, not net of units other open orders hold — the
  // save is re-validated server-side, same as Create sell order.
  const buildSellableItems = (rows: InventoryRow[]): SellableItem[] => rows.map(r => ({
    inventoryId: r.id,
    category: r.category,
    label: itemLabel(r) || r.id.slice(0, 8),
    subLabel: itemSpec(r) || null,
    partNumber: r.part_number,
    shortCode: r.short_code,
    condition: r.condition,
    warehouseId: r.warehouse_id,
    warehouseName: r.warehouse_short,
    availableQty: r.qty,
    sellPrice: r.sell_price,
    draftCount: 0,
    sourceOrderId: r.order_id,
    sourceLineNo: r.po_line_no ?? null,
    type: r.type,
    classification: r.classification,
    rank: r.rank,
    speed: r.speed,
    interface: r.interface,
    formFactor: r.form_factor,
    health: r.health,
  }));

  const openAddToOrder = () => {
    if (!selectedItems.length) return;
    setAddToOrder(buildSellableItems(selectedItems));
  };

  const openSellOrderDraft = () => {
    if (!selectedItems.length) return;
    setDraftItems(buildDraftItems(selectedItems));
  };

  const [ebayLots, setEbayLots] = useState<BulkEbayLot[] | null>(null);
  const openSendToEbay = () => {
    if (!selectedItems.length) return;
    setEbayLots(selectedItems.map(r => ({
      id: r.id,
      lotRef: r.po_line_no != null ? `${r.order_id} #${r.po_line_no}` : r.order_id,
      spec: lineSpecLabel(r) ?? r.description ?? r.part_number ?? '',
      price: r.sell_price,
    })));
  };

  const openTransferModal = () => {
    if (!selectedItems.length) return;
    setTransferItems(buildTransferItems(selectedItems));
  };

  // Re-runs both fetch effects, so a reload keeps every active filter and the
  // facet counts move with the rows.
  const refetchInventory = () => setReloadKey(k => k + 1);

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">
            {t('inventoryTitle')}
            {!seesStock && (
              <span className="chip" style={{ fontSize: 11, marginLeft: 8, verticalAlign: 4 }}>
                <Icon name="lock" size={11} /> {t('limitedView')}
              </span>
            )}
          </h1>
          {(mayWork || !seesStock) && (
            <div className="page-sub">
              {mayWork
                ? t('invSubWork')
                : t('invSubOwn')}
            </div>
          )}
          {seesStock && <ViewOnlyNote access="inventory.view" text={mayTransfer ? t('invTransferOnlyNote') : undefined} />}
        </div>
        <div className="page-actions">
          {mayWork && <ShareCatalogButton showToast={showToast} />}
          {seesStock && (
            <button
              className="btn"
              onClick={runExport}
              disabled={exporting}
              title={selectedItems.length > 0 ? t('exportSelectedHint') : t('exportAllHint')}
            >
              <Icon name="download" size={14} /> {exporting ? `${t('export')}…` : t('export')}
              {selectedItems.length > 0 && (
                <span style={{
                  marginLeft: 4, padding: '1px 7px',
                  background: 'var(--bg-soft)', borderRadius: 999,
                  fontSize: 11, fontWeight: 600,
                }}>{selectedItems.length}</span>
              )}
            </button>
          )}
          <button className="btn" onClick={() => setShowActivity(true)}>
            <Icon name="history" size={14} /> {t('invActivityLog')}
          </button>
          {!seesStock && (
            <button className="btn" onClick={() => showToast?.(t('invNewEntryPhone'), 'success')}>
              <Icon name="plus" size={14} /> {t('invNewEntry')}
            </button>
          )}
          {mayTransfer && (
            <button
              className="btn"
              disabled={selectedItems.length === 0}
              onClick={openTransferModal}
            >
              <Icon name="truck" size={14} /> {t('transfer')}
              {selectedItems.length > 0 && (
                <span style={{
                  marginLeft: 4, padding: '1px 7px',
                  background: 'var(--bg-soft)', borderRadius: 999,
                  fontSize: 11, fontWeight: 600,
                }}>{selectedItems.length}</span>
              )}
            </button>
          )}
          {mayWork && (
            <button
              className="btn"
              disabled={selectedItems.length === 0}
              onClick={openAddToOrder}
            >
              <Icon name="plus" size={14} /> {t('invAddToSo')}
            </button>
          )}
          {mayWork && (
            <button
              className="btn accent"
              disabled={selectedItems.length === 0}
              onClick={openSellOrderDraft}
            >
              <Icon name="tag" size={14} /> {t('invCreateSo')}
              {selectedItems.length > 0 && (
                <span style={{
                  marginLeft: 4, padding: '1px 7px',
                  background: 'rgba(255,255,255,0.22)', borderRadius: 999,
                  fontSize: 11, fontWeight: 600,
                }}>{selectedItems.length}</span>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Warehouse filter pills (manager only) */}
      {seesStock && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            className={'wh-pill' + (warehouseFilter === 'all' ? ' active' : '')}
            onClick={() => setWarehouseFilter('all')}
          >
            <Icon name="globe" size={13} />
            <span>{t('invAllWarehouses')}</span>
            <span className="wh-count">{allWarehousesCount}</span>
          </button>
          {whs.map(w => (
            <button
              key={w.id}
              className={'wh-pill' + (warehouseFilter === w.id ? ' active' : '')}
              onClick={() => setWarehouseFilter(w.id)}
            >
              <Icon name="warehouse" size={13} />
              <span>{w.short ?? w.id}</span>
              <span className="wh-count">{warehouseCounts[w.id] ?? 0}</span>
              {(whInbound[w.id] ?? 0) > 0 && (
                <span className="wh-inbound" title={t('whInboundTitle', { n: whInbound[w.id]! })}>
                  {t('whInboundN', { n: whInbound[w.id]! })}
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      {/* Read-only banner for purchasers */}
      {!seesStock && (
        <div style={{
          display: 'flex', alignItems: 'flex-start', gap: 10,
          padding: '10px 14px',
          background: 'var(--info-soft)',
          border: '1px solid color-mix(in oklch, var(--info) 25%, transparent)',
          borderRadius: 10, fontSize: 13,
        }}>
          <Icon name="info" size={16} style={{ color: 'var(--info)', marginTop: 2 }} />
          <div>
            <strong>{t('invReadOnlyAccess')}</strong> {t('invReadOnlyBody')}
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-head" style={{ flexWrap: 'wrap', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div className="seg">
              {categoryFilterOptions().map(f => (
                <button key={f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>
                  {f === 'all' ? t('filterAllCats') : categoryName(f, t)}
                </button>
              ))}
            </div>
            <label className="inv-sold-toggle" title={t('invShowSoldTip')}>
              <span className="toggle">
                <input
                  type="checkbox"
                  checked={showSold}
                  onChange={e => setShowSold(e.target.checked)}
                />
                <span className="toggle-track"><span className="toggle-thumb" /></span>
              </span>
              <span>{t('invShowSold')}</span>
            </label>
            {seesSales && (
              <label className="inv-sold-toggle" title={t('invHidePendingTip')}>
                <span className="toggle">
                  <input
                    type="checkbox"
                    checked={hidePending}
                    onChange={e => setHidePending(e.target.checked)}
                  />
                  <span className="toggle-track"><span className="toggle-thumb" /></span>
                </span>
                <span>{t('invHidePending')}</span>
              </label>
            )}
            {seesEbay && (
              <div className="seg" role="group" aria-label={t('ebInvFilter')}>
                {([['all', 'ebInvAll'], ['listed', 'ebInvOn'], ['none', 'ebInvOff']] as const).map(([v, k]) => (
                  <button key={v} className={ebayFilter === v ? 'active' : ''} aria-pressed={ebayFilter === v} onClick={() => setEbayFilter(v)}>
                    {t(k)}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <div style={{ position: 'relative' }}>
              <Icon name="search" size={13} style={{
                position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)',
                color: 'var(--fg-subtle)',
              }} />
              <input
                className="input"
                placeholder={t('invSearchPlaceholder')}
                style={{ paddingLeft: 30, height: 32, fontSize: 12.5, width: 240 }}
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
            </div>
            <div ref={colsMenuRef} style={{ position: 'relative' }}>
              <button
                className="btn"
                onClick={() => setColsMenuOpen(o => !o)}
                style={{ height: 32, fontSize: 12.5, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                title={t('invChooseColumnsTooltip')}
              >
                <Icon name="settings" size={13} />
                {t('columns')}
                <span className="mono" style={{
                  fontSize: 10.5, fontWeight: 600, padding: '1px 6px', borderRadius: 999,
                  background: 'var(--bg-soft)', color: 'var(--fg-subtle)', border: '1px solid var(--border)',
                }}>{menuOnCount}/{menuCols.length}</span>
              </button>
              {colsMenuOpen && (
                <div style={{
                  position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 30,
                  width: 220, background: 'var(--bg-elev)',
                  border: '1px solid var(--border)', borderRadius: 10,
                  boxShadow: '0 12px 28px -8px rgba(0,0,0,0.18)', padding: 6,
                }}>
                  <div style={{
                    padding: '6px 10px 8px', borderBottom: '1px solid var(--border)', marginBottom: 4,
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  }}>
                    <span style={{
                      fontSize: 11, color: 'var(--fg-subtle)',
                      textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600,
                    }}>{t('columns')}</span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button className="btn sm ghost" style={{ fontSize: 11, padding: '2px 6px' }}
                        onClick={() => {
                          const next = new Set(visibleCols);
                          menuCols.forEach(c => next.add(c.id));
                          setColsList([...next]);
                        }}>{t('all')}</button>
                      <button className="btn sm ghost" style={{ fontSize: 11, padding: '2px 6px' }}
                        onClick={() => {
                          const next = new Set(visibleCols);
                          menuCols.forEach(c => next.delete(c.id));
                          setColsList([...next]);
                        }}>{t('none')}</button>
                    </div>
                  </div>
                  <div style={{ maxHeight: 320, overflowY: 'auto', padding: 4 }}>
                    {menuCols.map(c => {
                      const on = visibleCols.has(c.id);
                      return (
                        <button
                          key={c.id}
                          onClick={() => toggleCol(c.id)}
                          style={{
                            display: 'flex', alignItems: 'center', gap: 10, width: '100%',
                            padding: '7px 10px', borderRadius: 6, border: 'none',
                            background: 'transparent', cursor: 'pointer', fontSize: 12.5,
                            color: 'var(--fg)', textAlign: 'left', fontFamily: 'inherit',
                          }}
                          onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-soft)')}
                          onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                        >
                          <span style={{
                            width: 14, height: 14, borderRadius: 3, flexShrink: 0,
                            border: '1.5px solid ' + (on ? 'var(--accent)' : 'var(--border)'),
                            background: on ? 'var(--accent)' : 'transparent',
                            display: 'grid', placeItems: 'center', color: 'white',
                          }}>
                            {on && <Icon name="check" size={9} />}
                          </span>
                          {t(c.tKey)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {attrSchema.length > 0 && (
          <RefinePanel
            id="inv-subfilter-body"
            title={<>{t('invRefinePre')} <strong>{categoryName(filter, t)}</strong></>}
            open={attrPanelOpen}
            onOpen={setAttrPanelOpen}
            rows={attrSchema.map(spec => ({
              key: spec.key,
              label: t(spec.tKey),
              values: sortAttrValues(spec.key, Object.keys(facets[spec.key] ?? {})),
              counts: facets[spec.key] ?? {},
              format: spec.format,
            }))}
            selected={attrFilters}
            onToggle={toggleAttrValue}
            onClear={clearAttrFilters}
          />
        )}

        <div className="table-scroll" ref={tableScrollRef}>
          {!productsLoaded ? (
            <TableSkeleton rows={10} cols={8} withCheckbox={seesStock} />
          ) : (
            <InventoryProductTable
              groups={products}
              showCost={shows.cost && isVis('unitCost')}
              seesStock={seesStock}
              seesEbay={seesEbay}
              mayWork={editsLots}
              sort={activeSort}
              onSort={cycleSort}
              cols={{
                category:   isVis('category'),
                partNumber: isVis('partNumber'),
                qty:        isVis('qty'),
                warehouse:  isVis('warehouse'),
                sellPrice:  shows.price && isVis('sellPrice'),
                condition:  isVis('condition'),
                totalCost:  isVis('totalCost'),
                margin:     isVis('margin'),
              }}
              selected={selected}
              selectAllState={selectAllState}
              onToggleAll={toggleSelectAll}
              onToggleLot={(id) => {
                setSelected(prev => {
                  const next = new Set(prev);
                  if (next.has(id)) next.delete(id); else next.add(id);
                  return next;
                });
              }}
              onToggleGroup={(g) => {
                const sellable = g.lines.filter(l => l.status === 'Reviewing' || l.status === 'Done').map(l => l.id);
                setSelected(prev => {
                  const next = new Set(prev);
                  const allOn = sellable.length > 0 && sellable.every(id => next.has(id));
                  for (const id of sellable) { if (allOn) next.delete(id); else next.add(id); }
                  return next;
                });
              }}
              onQuickView={(lotId) => {
                const row = items.find(i => i.id === lotId) ?? groupedRowsById.get(lotId);
                if (row) setQuickView(row); else onEditItem(lotId);
              }}
              onEditLot={(lotId) => onEditItem(lotId)}
              onEbaySent={refetchInventory}
              onLabelPrinted={(name) => showToast?.(t('pkLabelPrinted', { id: name }))}
            />
          )}
          {productsLoaded && products.length === 0 && (
            <div style={{ textAlign: 'center', padding: 32, color: 'var(--fg-subtle)' }}>
              {t('invNoProductsMatch')}
            </div>
          )}
        </div>

        <div style={{
          padding: '12px 18px', borderTop: '1px solid var(--border)',
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          fontSize: 12, color: 'var(--fg-subtle)',
        }}>
          <div>{loadedOnce ? t('invShowingN', { n: items.length }) : t('invLoading')}</div>
        </div>
      </div>

      {/* Floating selection bar */}
      {seesStock && selectedItems.length > 0 && (
        <div className="sel-bar">
          <div className="sel-bar-info">
            <div className="sel-bar-pill">
              {t('invSelLines', { n: selectedTotals.lines })}
            </div>
            <span className="sel-bar-divider" />
            <div>
              <span className="sel-bar-num">{selectedTotals.qty}</span>{' '}
              <span className="sel-bar-label">{t('invSelUnits')}</span>
            </div>
            {shows.price && (
              <>
                <span className="sel-bar-divider" />
                <div>
                  <span className="sel-bar-num">{fmtUSD0(selectedTotals.value, locale)}</span>{' '}
                  <span className="sel-bar-label">{t('invSelRevenue')}</span>
                </div>
              </>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {selectAllState !== 'empty' && (
              <button className="btn ghost" onClick={toggleSelectAll} title={t('invSelectAllFilterTip')}>
                {selectAllState === 'all'
                  ? t('invUnselectAllFilter')
                  : t('invSelectAllFilter', { n: filterSellableIds.length })}
              </button>
            )}
            <button className="btn ghost" onClick={clearSelection}>{t('invClearSel')}</button>
            {mayWork && (
              <button className="btn" onClick={openSendToEbay}>
                <Icon name="package" size={14} /> {t('ebSendTitle')}
              </button>
            )}
            {mayTransfer && (
              <button className="btn" onClick={openTransferModal}>
                <Icon name="truck" size={14} /> {t('transfer')}
              </button>
            )}
            {mayWork && (
              <>
                <button className="btn" onClick={openAddToOrder}>
                  <Icon name="plus" size={14} /> {t('invAddToSo')}
                </button>
                <button className="btn accent" onClick={openSellOrderDraft}>
                  <Icon name="tag" size={14} /> {t('invCreateSo')}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {draftItems && (
        <DesktopSellOrderDraft
          items={draftItems}
          onClose={() => setDraftItems(null)}
          onSaved={(id) => {
            setDraftItems(null);
            clearSelection();
            showToast?.(`Sell order ${id} saved as draft`, 'success');
          }}
        />
      )}

      {addToOrder && (
        <SellOrderPickerDialog
          lineCount={addToOrder.length}
          locale={locale}
          onClose={() => setAddToOrder(null)}
          onPick={id => {
            // The order's page appends the lots. The selection stays put
            // until that save lands, so backing out of the page keeps it.
            stashSellOrderPrefill({
              orderId: id,
              items: addToOrder,
              onSaved: () => forgetPersisted('desktop.inventory.selected', 'desktop.inventory.selectedRows'),
            });
            setAddToOrder(null);
            navigate('/sell-orders/' + id);
          }}
        />
      )}

      {ebayLots && (
        <BulkSendToEbayDialog
          lots={ebayLots}
          onClose={() => setEbayLots(null)}
          onSent={(ids, sentLotIds, all) => {
            setSelected(prev => {
              const next = new Set(prev);
              for (const id of sentLotIds) next.delete(id);
              return next;
            });
            if (all) setEbayLots(null);
            refetchInventory();
            showToast?.(all ? t('ebToastSent', { ids: ids.join(', ') }) : t('ebBulkSentSome', { ids: ids.join(', ') }), 'success');
          }}
        />
      )}

      {transferItems && (
        <DesktopInventoryTransfer
          items={transferItems}
          warehouses={whs}
          onClose={() => setTransferItems(null)}
          onSaved={(n, destShort) => {
            setTransferItems(null);
            clearSelection();
            refetchInventory();
            showToast?.(n === 1 ? t('transferredToastOne', { warehouse: destShort }) : t('transferredToast', { n, warehouse: destShort }), 'success');
          }}
        />
      )}

      {showActivity && (
        <DesktopActivityDrawer onClose={() => setShowActivity(false)} />
      )}

      {quickView && (
        <InventoryQuickView
          item={quickView}
          peers={(() => {
            const key = canonicalPartNumber(quickView.part_number);
            return key ? items.filter(p => canonicalPartNumber(p.part_number) === key) : [quickView];
          })()}
          onClose={() => setQuickView(null)}
          mayWork={editsLots}
          showsPrice={shows.price}
          onOpen={() => { onEditItem(quickView.id); setQuickView(null); }}
        />
      )}
    </>
  );
}

// ─── Quick View modal ────────────────────────────────────────────────────────
// Read-only popover summarising one inventory item + its peer items sharing
// the same part_number. Mirrors design/inventory.jsx#QuickViewModal.
function InventoryQuickView({
  item, peers, mayWork, showsPrice, onClose, onOpen,
}: {
  item: InventoryRow;
  peers: InventoryRow[];
  mayWork: boolean;
  showsPrice: boolean;
  onClose: () => void;
  onOpen: () => void;
}) {
  const { t, locale } = useT();
  useEscapeKey(onClose);

  // Merged change log: union of inventory_events across every PO line sharing
  // this part number (backend canonicalises the match, same rule as peers).
  const [log, setLog] = useState<QvEvent[] | null>(null);
  useEffect(() => {
    let alive = true;
    const pn = item.part_number;
    if (!pn) { setLog([]); return; }
    api.get<{ events: QvEvent[] }>(`/api/inventory/events/by-part?partNumber=${encodeURIComponent(pn)}`)
      .then(r => { if (alive) setLog(r.events); })
      .catch(err => {
        if (alive) setLog([]);
        handleFetchError(err);
      });
    return () => { alive = false; };
  }, [item.part_number]);

  const title =
    item.category === 'RAM' ? `${item.brand ?? ''} ${item.capacity ?? ''} ${item.generation ?? ''}`.trim()
    : item.category === 'SSD' ? `${item.brand ?? ''} ${item.capacity ?? ''}`.trim()
    : item.category === 'HDD' ? `${item.brand ?? ''} ${item.capacity ?? ''}`.trim()
    : (item.description ?? item.part_number ?? '—');
  const sub =
    item.category === 'RAM' ? [item.classification, item.speed && `${item.speed}MHz`, item.rank].filter(Boolean).join(' · ')
    : item.category === 'SSD' ? [item.interface, item.form_factor, item.health != null && `${item.health}%`].filter(Boolean).join(' · ')
    : item.category === 'HDD' ? [item.interface, item.form_factor, item.rpm && `${item.rpm}rpm`, item.health != null && `${item.health}%`].filter(Boolean).join(' · ')
    : (item.part_number ?? '');

  const agg = peers.reduce((acc, p) => {
    if (p.status === 'In Transit') acc.inTransit += p.qty;
    else if (p.status === 'Reviewing' || p.status === 'Done') acc.inStock += p.qty;
    return acc;
  }, { inTransit: 0, inStock: 0 });
  const total = agg.inTransit + agg.inStock;
  const transitPct = total > 0 ? (agg.inTransit / total) * 100 : 0;
  const stockPct = total > 0 ? (agg.inStock / total) * 100 : 0;

  const catIcon = item.category === 'RAM' ? 'chip' : (item.category === 'SSD' || item.category === 'HDD') ? 'drive' : 'box';

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.42)',
        display: 'grid', placeItems: 'center', zIndex: 80, padding: 24,
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          background: 'var(--bg-elev)', border: '1px solid var(--border)',
          borderRadius: 14, width: 'min(520px, 100%)',
          boxShadow: '0 24px 60px rgba(15,23,42,0.18)',
          overflow: 'hidden',
        }}
      >
        <div style={{ padding: '18px 20px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'flex-start', gap: 14 }}>
          <div style={{
            width: 44, height: 44, borderRadius: 10,
            background: 'var(--accent-soft)', color: 'var(--accent-strong)',
            display: 'grid', placeItems: 'center', flexShrink: 0,
          }}>
            <Icon name={catIcon} size={20} />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 3 }}>
              <span className={'chip ' + (item.category === 'RAM' ? 'info' : item.category === 'SSD' ? 'pos' : item.category === 'HDD' ? 'cool' : 'warn')} style={{ fontSize: 10.5 }}>
                {categoryName(item.category, t)}
              </span>
              <span className="mono" style={{ fontSize: 11, color: 'var(--fg-subtle)' }}>
                {item.po_line_no != null ? `${item.order_id} #${item.po_line_no}` : item.order_id}
              </span>
            </div>
            <div style={{ fontSize: 16, fontWeight: 600 }}>{title}</div>
            <div style={{ fontSize: 12, color: 'var(--fg-subtle)', marginTop: 2 }}>{sub}</div>
          </div>
          <button className="btn icon sm" onClick={onClose} title={t('closeBtn')}><Icon name="x" size={12} /></button>
        </div>

        <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Qty breakdown */}
          <div>
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 8 }}>
              <div style={{ fontSize: 11, color: 'var(--fg-subtle)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>
                {t('invQvThisLine')}
              </div>
              <div className="mono" style={{ fontSize: 22, fontWeight: 600 }}>
                {item.qty}<span style={{ fontSize: 12, color: 'var(--fg-subtle)', marginLeft: 4 }}>{t('invSelUnits')}</span>
              </div>
            </div>
            {total > 0 && (
              <>
                <div style={{
                  display: 'flex', height: 7, borderRadius: 999, overflow: 'hidden',
                  background: 'var(--bg-soft)', border: '1px solid var(--border)',
                }}>
                  {agg.inTransit > 0 && (
                    <div style={{
                      width: transitPct + '%',
                      background: 'var(--info)',
                      backgroundImage: 'repeating-linear-gradient(45deg, transparent 0 4px, color-mix(in oklch, var(--info) 70%, white) 4px 8px)',
                    }} />
                  )}
                  {agg.inStock > 0 && (
                    <div style={{ width: stockPct + '%', background: 'var(--pos)' }} />
                  )}
                </div>
                <div style={{ display: 'flex', gap: 14, marginTop: 8, fontSize: 11.5, flexWrap: 'wrap' }}>
                  {agg.inTransit > 0 && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <Icon name="truck" size={11} style={{ color: 'var(--info)' }} />
                      <span className="mono" style={{ fontWeight: 600, color: 'var(--info)' }}>{agg.inTransit}</span>
                      <span style={{ color: 'var(--fg-subtle)' }}>{t('invQvInTransit')}</span>
                    </span>
                  )}
                  {agg.inStock > 0 && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <Icon name="warehouse" size={11} style={{ color: 'var(--pos)' }} />
                      <span className="mono" style={{ fontWeight: 600, color: 'var(--pos)' }}>{agg.inStock}</span>
                      <span style={{ color: 'var(--fg-subtle)' }}>{t('invQvInStock')}</span>
                    </span>
                  )}
                  <span style={{ marginLeft: 'auto', color: 'var(--fg-subtle)' }}>{t('invQvAcrossPn')}</span>
                </div>
              </>
            )}
          </div>

          {/* Key facts grid */}
          <div style={{
            display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 0,
            border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden',
          }}>
            <QVCell label={t('warehouse')} value={
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Icon name="warehouse" size={11} style={{ color: 'var(--fg-subtle)' }} />
                {item.warehouse_short ?? '—'}
              </span>
            } />
            <QVCell label={t('condition')} value={item.condition} borderLeft />
            <QVCell label={t('fieldPartNumber')} value={<>
              <span className="mono" style={{ fontSize: 12 }}>{item.part_number ?? '—'}</span>
              {item.category === 'RAM' && item.short_code && <div style={{ fontSize: 11, marginTop: 4 }}>{t('ramShortCode')}: {item.short_code}</div>}
            </>} borderTop />
            {showsPrice && (
              <QVCell label={t('sellPrice')} value={
                <span className="mono" style={{ fontWeight: 600 }}>
                  {item.sell_price != null ? fmtUSD(item.sell_price, locale) : '—'}
                </span>
              } borderLeft borderTop />
            )}
          </div>

          {item.serial_number && (
            <div style={{
              border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px',
              display: 'flex', flexDirection: 'column', gap: 6,
            }}>
              <div style={{ fontSize: 11, color: 'var(--fg-subtle)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>
                {t('serialNumbers')}
              </div>
              <SerialNumbers raw={item.serial_number} max={24} size={11.5} bare />
            </div>
          )}

          {/* Submitter */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12, color: 'var(--fg-subtle)' }}>
            <span className="avatar" style={{ width: 22, height: 22, fontSize: 10 }}>{item.user_initials}</span>
            {t('submittedBy')} <span style={{ color: 'var(--fg)', fontWeight: 500 }}>{item.user_name}</span> · {fmtDateShort(item.created_at, locale)}
          </div>

          {/* Change log — merged across every PO line with this part number */}
          <div>
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 8 }}>
              <div style={{ fontSize: 11, color: 'var(--fg-subtle)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>
                {t('invLogTitle')}
              </div>
              <span style={{ fontSize: 11, color: 'var(--fg-subtle)' }}>{t('invLogScope')}</span>
            </div>
            <div style={{
              border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden',
              maxHeight: 220, overflowY: 'auto',
            }}>
              {log == null && (
                <div style={{ padding: 14, fontSize: 12, color: 'var(--fg-subtle)' }}>{t('invLogLoading')}</div>
              )}
              {log != null && log.length === 0 && (
                <div style={{ padding: 14, fontSize: 12, color: 'var(--fg-subtle)' }}>{t('invLogEmpty')}</div>
              )}
              {log != null && log.map((e, i) => (
                <div key={e.id} style={{
                  display: 'flex', gap: 10, padding: '10px 14px',
                  borderBottom: i < log.length - 1 ? '1px solid var(--border)' : 'none',
                }}>
                  <div style={{ width: 24, height: 24, borderRadius: 7, background: 'var(--bg-soft)', color: 'var(--fg-muted)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                    <Icon name={QV_KIND_ICON[e.kind] ?? 'info'} size={12} />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 500 }}>{summarizeQvEvent(e, t, locale)}</div>
                    <div style={{ fontSize: 11, color: 'var(--fg-subtle)', marginTop: 2 }}>
                      {e.actor_name ?? t('invLogSystem')} · {relTime(e.created_at, locale)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div style={{
          padding: '12px 20px', borderTop: '1px solid var(--border)',
          background: 'var(--bg-soft)', display: 'flex', justifyContent: 'flex-end', gap: 8,
        }}>
          <button className="btn" onClick={onClose}>{t('close')}</button>
          <button className="btn accent" onClick={onOpen}>
            <Icon name={mayWork ? 'edit' : 'arrow'} size={13} /> {mayWork ? t('invEditDetails') : t('invOpenDetails')}
          </button>
        </div>
      </div>
    </div>
  );
}

// One row of the merged change log. Shape mirrors GET /api/inventory/events/by-part.
type QvEvent = {
  id: string;
  kind: string;
  detail: Record<string, unknown>;
  created_at: string;
  line_id: string;
  actor_name: string | null;
};

const QV_KIND_ICON: Record<string, IconName> = {
  created: 'plus',
  edited:  'edit',
  status:  'flag',
  priced:  'tag',
  transferred: 'truck',
  received: 'warehouse',
  reopened: 'history',
  sold: 'tag',
  unsold: 'history',
};

type TFn = (key: string, vars?: Record<string, string | number>) => string;

function summarizeQvEvent(e: QvEvent, t: TFn, locale = 'en-US'): string {
  const d = e.detail ?? {};
  switch (e.kind) {
    case 'created':     return t('invLogCreated');
    case 'status':      return t('invLogStatus', { to: String(d.to ?? '?') });
    case 'priced':      return t('invLogPriced', { price: fmtUSD0(Number(d.to ?? 0), locale) });
    case 'edited':      return `${String(d.field ?? '?')}: ${String(d.from ?? '?')} → ${String(d.to ?? '?')}`;
    case 'transferred': return t('invLogTransferred', { qty: String(d.qty ?? ''), to: String(d.to ?? '?') }).replace('  ', ' ');
    case 'received':    return t('invLogReceived', { at: String(d.at ?? '?') });
    case 'reopened':    return t('invLogTransferReopened');
    case 'sold':        return t('invLogSold', { n: String(d.soldQty ?? '?') });
    case 'unsold':      return t('invLogUnsold', { n: String(d.returnedQty ?? '?') });
    default:            return e.kind;
  }
}

function QVCell({ label, value, borderLeft, borderTop }: {
  label: string;
  value: ReactNode;
  borderLeft?: boolean;
  borderTop?: boolean;
}) {
  return (
    <div style={{
      padding: '10px 14px',
      borderLeft: borderLeft ? '1px solid var(--border)' : 'none',
      borderTop:  borderTop  ? '1px solid var(--border)' : 'none',
    }}>
      <div style={{
        fontSize: 10.5, color: 'var(--fg-subtle)',
        textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600,
      }}>{label}</div>
      <div style={{ fontSize: 13, marginTop: 3 }}>{value}</div>
    </div>
  );
}
