import { Hono } from 'hono';
import { getDb, type SqlLike } from '../db';
import { UUID_RE, clampLimit, decodeCursor, encodeCursor, escapeLike, type Cursor } from '../lib/pagination';
import { can, canRead, requireAccess } from '../lib/access';
import { notify } from '../lib/notify';
import { getWorkspaceSetting } from '../lib/settings';
import { nextHumanId } from '../lib/id-seq';
import { canonPartCol, canonPartArg } from '../lib/part-number';
import { invLabel } from '../lib/inventoryLabel';
import {
  committedClaimsByLine, committedQtySql, committedSellQtySql, isSellableLineStatus, openSellStatuses, proposalSellStatuses,
  sellableLineStatuses,
} from '../lib/sellCommitment';
import { allLimited } from '../lib/concurrency';
import { log } from '../lib/log';
import { lockOrdersForLinesTx } from '../services/orderLocks';
import { foundFree, foundLotsByLine, type FoundLot } from '../services/foundLots';
import { mergedSpec, specVal, validateLineInput } from '../lib/orderInput';
import { buildXlsxWorkbook, xlsxResponse, datedFilename, type XlsxColumn } from '../lib/xlsx';
import {
  CATEGORY_ORDER, SPEC_COLS_BY_CATEGORY, exportCategory, lineSpecFields, categoryTabSheets,
  sortSheetRows, type ExportCategory,
} from '../lib/categoryColumns';
import { NO_WAREHOUSE, UNTYPED_ITEM, chipMarkingCanon, isInventorySortCol, normSellPrice, ramShortCode, ramShortCodes, sortProductGroups, SPEC_FIELD_TO_DB_COL, specConflicts } from '@recycle-erp/shared';
import { businessDay } from '../lib/reporting-window';
import { groupPartLabel, groupPartNumbers, productGroupKey, type GroupKeyRow } from '../lib/productGroup';
import { goodsTotalIsMirror, syncOrderGoodsTotal } from '../services/orderGoodsTotal';
import { diff, writeOrderEvent } from '../services/orderAudit';
import { writeSellOrderEvent } from '../services/sellOrderAudit';
import { poLineNo } from '../lib/poLineNo';
import { stockEventsFrag, visibleDetailSql } from '../lib/eventDetail';
import { ebayFilterFrag, ebayLinksByLine, lotListings } from '../services/ebayListings';
import type { Env, User } from '../types';
import { isClosedBook, heldLines, revertOrderToDraftTx, LINE_STATUS_FOR_LIFECYCLE, ARCHIVED_LINE_STATUS, REVIEWED_LIFECYCLES } from '../services/orderAdvance';

const GOODS_FIELDS = ['qty', 'unit_cost'] as const;

const LINE_STATUSES = new Set([...Object.values(LINE_STATUS_FOR_LIFECYCLE), 'Sold']);

// Spec fields PATCH /:id accepts. Category stays fixed on the inventory editor,
// so unlike the PO route this never has to clear the columns a switched-away
// category owned — every line here keeps the category it was filed under.
const SPEC_PATCH_FIELDS = [
  'brand', 'capacity', 'generation', 'type', 'classification',
  'rank', 'speed', 'interface', 'formFactor', 'description',
] as const;

// Who reads the stock list whole. Anyone else reads their own lots, with their
// sell price but without cost.
const seesStock = (u: User) => canRead(u, 'inventory.view');
// The whole list has its money, sell price included, only with this.
const seesCosts = (u: User) => seesStock(u) && canRead(u, 'inventory_costs.view');

// The ledger rows a reader gets, beside the scope of whose lots they are on.
const eventsFrag = (sql: SqlLike, u: User) => seesStock(u) ? stockEventsFrag(sql, u) : sql`TRUE`;

// An event's detail as the caller may read it. On someone's own lots, sell and
// transfer orders stay out by id, and an edit to unit_cost keeps its row but
// not its values: cost stays out of every inventory read a purchaser gets.
function eventDetailCol(sql: SqlLike, u: User) {
  if (seesStock(u)) return visibleDetailSql(sql, u);
  return sql`(CASE WHEN e.detail->>'field' = 'unitCost' THEN e.detail - 'from' - 'to'
                   ELSE e.detail END) - 'sellOrder' - 'transfer_order_id'`;
}

// Fields PATCH /:id audits, and the order_lines column each one is read from.
const PATCH_AUDIT_FIELDS = [
  'status', 'sellPrice', 'unitCost', 'qty', 'condition', 'partNumber', 'health', 'rpm',
  ...SPEC_PATCH_FIELDS,
] as const;
const PATCH_AUDIT_COL: Record<string, string> = {
  status: 'status', sellPrice: 'sell_price', unitCost: 'unit_cost',
  qty: 'qty', condition: 'condition', partNumber: 'part_number',
  health: 'health', rpm: 'rpm',
  ...SPEC_FIELD_TO_DB_COL,
};

const shortCodeOf = (r: Record<string, unknown>) => r.category === 'RAM'
  ? ramShortCode({ brand: r.brand, partNumber: r.part_number, chipNumber: r.chip_number }) : null;

const shortCodesOf = (rows: Record<string, unknown>[]) => ramShortCodes(rows.map(r => ({
  brand: r.brand, partNumber: r.part_number, chipNumber: r.chip_number,
})));

const inventory = new Hono<{ Bindings: Env; Variables: { user: User } }>();

// The shape /transfer-orders renders its cursor timestamp in.
const TRANSFER_CURSOR_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

// Category-specific attribute filter parsing. Comma-separated multi-select per
// facet — within a facet values OR, across facets they AND. `rpm` is a smallint
// column so values get coerced to int; `speed` is stored as text (OCR-derived,
// e.g. "2400") so values stay as strings. Non-numeric tokens for either are
// dropped silently so a stale chip from a deleted catalog row can't poison the
// query.
type AttrFilters = {
  brand: string[]; capacity: string[]; generation: string[]; type: string[];
  classification: string[]; rank: string[]; speed: string[];
  interface: string[]; form_factor: string[]; rpm: number[];
  // `Other` lines have no spec columns to facet on — the label is their one.
  item_type: string[];
};
function parseAttrFilters(q: (k: string) => string | undefined): AttrFilters {
  const list = (k: string) => (q(k) ?? '').split(',').map(s => s.trim()).filter(Boolean);
  const ints = (k: string) => list(k).map(Number).filter(n => Number.isFinite(n));
  const numericStrings = (k: string) => list(k).filter(s => Number.isFinite(Number(s)));
  return {
    brand: list('brand'), capacity: list('capacity'), generation: list('generation'),
    type: list('type'), classification: list('classification'), rank: list('rank'),
    speed: numericStrings('speed'), interface: list('interface'), form_factor: list('form'),
    rpm: ints('rpm'), item_type: list('itemType'),
  };
}
// `Untyped` is a real chip in the item-type facet, but it means IS NULL rather
// than a value — every line that predates item types, plus anything nobody has
// classified yet. Split it out so it can OR alongside the named types.
function itemTypeFrag(sql: ReturnType<typeof getDb>, selected: string[]) {
  const named = selected.filter(v => v !== UNTYPED_ITEM);
  const untyped = selected.length !== named.length;
  if (!named.length) return sql`l.item_type IS NULL`;
  if (!untyped) return sql`l.item_type = ANY(${named}::text[])`;
  return sql`(l.item_type = ANY(${named}::text[]) OR l.item_type IS NULL)`;
}

function attrFragments(sql: ReturnType<typeof getDb>, a: AttrFilters) {
  return sql`
    ${a.brand.length          ? sql`l.brand = ANY(${a.brand}::text[])`                   : sql`TRUE`} AND
    ${a.capacity.length       ? sql`l.capacity = ANY(${a.capacity}::text[])`             : sql`TRUE`} AND
    ${a.generation.length     ? sql`l.generation = ANY(${a.generation}::text[])`         : sql`TRUE`} AND
    ${a.type.length           ? sql`l.type = ANY(${a.type}::text[])`                     : sql`TRUE`} AND
    ${a.classification.length ? sql`l.classification = ANY(${a.classification}::text[])` : sql`TRUE`} AND
    ${a.rank.length           ? sql`l.rank = ANY(${a.rank}::text[])`                     : sql`TRUE`} AND
    ${a.speed.length          ? sql`l.speed = ANY(${a.speed}::text[])`                   : sql`TRUE`} AND
    ${a.interface.length      ? sql`l.interface = ANY(${a.interface}::text[])`           : sql`TRUE`} AND
    ${a.form_factor.length    ? sql`l.form_factor = ANY(${a.form_factor}::text[])`       : sql`TRUE`} AND
    ${a.rpm.length            ? sql`l.rpm = ANY(${a.rpm}::int[])`                        : sql`TRUE`} AND
    ${a.item_type.length      ? itemTypeFrag(sql, a.item_type)                          : sql`TRUE`}
  `;
}

// "Hide items already spoken for" — pending sell orders (Draft/Shipped/Awaiting
// payment) claim the quantity they name, so a line is spoken for only once
// those claims cover the whole lot. A 100-piece lot with 20 on a pending order
// still has 80 to offer and stays listed. Done/Closed are excluded: Done flips
// the line to 'Sold' (filtered elsewhere) and Closed releases the commitment.
// Used to keep a new sell order from re-picking stock another in-flight order
// already claims.
const PENDING_SO_STATUSES = openSellStatuses();
function pendingSellOrderFrag(sql: ReturnType<typeof getDb>, hide: boolean) {
  return hide
    ? sql`l.qty > ${committedQtySql(sql, sql`l.id`, { statuses: PENDING_SO_STATUSES })}`
    : sql`TRUE`;
}

// Combined WHERE fragment for the inventory list — shared by the JSON list and
// the xlsx export so the two always filter identically. `whole` is the whole
// workspace; without it, the caller's own lines.
function inventoryWhereFrag(
  c: { req: { query: (k: string) => string | undefined } },
  sql: ReturnType<typeof getDb>,
  u: User,
  whole: boolean,
) {
  const category = c.req.query('category');
  const status = c.req.query('status');
  const includeSold = c.req.query('includeSold') === '1';
  const search = c.req.query('q')?.toLowerCase().trim();
  const warehouse = c.req.query('warehouse');
  const attrs = parseAttrFilters((k) => c.req.query(k));
  // Without the sell orders' key this would say which lots one holds.
  const hidePending = whole && canRead(u, 'sellorders.view') && c.req.query('hidePending') === '1';

  const scopeFrag    = whole ? sql`TRUE` : sql`o.user_id = ${u.id}`;
  const categoryFrag = category ? sql`l.category = ${category}` : sql`TRUE`;
  const statusFrag   = status ? sql`l.status = ${status}` : sql`TRUE`;
  // Sold is a terminal state — hidden from the default list so day-to-day work
  // isn't cluttered by already-sold lots. The "Show sold" toggle lifts the
  // exclusion; picking Sold explicitly in the status filter overrides it too.
  // Archived lines (their PO was archived) are out of stock the same way, and
  // are reached the same way: an explicit status filter.
  const soldFrag     = status ? sql`TRUE`
    : includeSold ? sql`l.status <> ${ARCHIVED_LINE_STATUS}`
    : sql`l.status NOT IN ('Sold', ${ARCHIVED_LINE_STATUS})`;
  // Effective warehouse = override on the line if present, else the parent
  // order's warehouse. Lets a manager transfer a line to a different warehouse
  // without rewriting the order. A line in transit already carries its
  // destination but is in neither warehouse until it is received.
  const whFrag       = warehouse === NO_WAREHOUSE ? sql`COALESCE(l.warehouse_id, o.warehouse_id) IS NULL`
    : warehouse ? sql`(COALESCE(l.warehouse_id, o.warehouse_id) = ${warehouse} AND l.status <> 'In Transit')` : sql`TRUE`;
  const searchFrag   = lineSearchFrag(sql, search);
  const attrFrag     = attrFragments(sql, attrs);
  const pendingFrag  = pendingSellOrderFrag(sql, hidePending);
  const archivedFrag = archivedOrderFrag(sql);
  const unitsFrag    = hasUnitsFrag(sql);
  // eBay listings go by their own key, like sell orders.
  const ebayFrag     = whole && canRead(u, 'ebay.view') ? ebayFilterFrag(sql, c.req.query('ebay')) : sql`TRUE`;

  return sql`${scopeFrag} AND ${categoryFrag} AND ${statusFrag} AND ${soldFrag} AND ${archivedFrag} AND ${unitsFrag} AND ${whFrag} AND ${searchFrag} AND ${attrFrag} AND ${pendingFrag} AND ${ebayFrag}`;
}

// The search box's one query matched against every identifying field on the
// line, plus the PO id the line came in on — all substring, all
// case-insensitive (`search` arrives lowercased). Shared by the flat list,
// the export and the grouped view so the three can never disagree.
//
// `#30` is a product's # on its PO, matched exactly — every PO has a #3, so a
// substring would bury #30 under #300. `PO-1343 #2`, the label the lots table
// prints, narrows that to the POs the first half names.
function lineSearchFrag(sql: ReturnType<typeof getDb>, search: string | undefined) {
  if (!search) return sql`TRUE`;
  const productNo = /^(.*?)\s*#\s*(\d{1,9})$/.exec(search);
  if (productNo) {
    const po = productNo[1].trim();
    const poFrag = po ? sql`LOWER(o.id) LIKE ${`%${escapeLike(po)}%`}` : sql`TRUE`;
    return sql`(${poLineNo(sql, 'l')} = ${Number(productNo[2])} AND ${poFrag})`;
  }
  const like = `%${escapeLike(search)}%`;
  return sql`(LOWER(COALESCE(l.brand,'')) LIKE ${like} OR LOWER(COALESCE(l.part_number,'')) LIKE ${like} OR LOWER(COALESCE(l.serial_number,'')) LIKE ${like} OR LOWER(COALESCE(l.description,'')) LIKE ${like} OR LOWER(COALESCE(l.item_type,'')) LIKE ${like} OR LOWER(o.id) LIKE ${like})`;
}

// An archived PO's goods are not in stock whatever its lines' status says:
// an explicit ?status= filter neutralises soldFrag, and a line can sit at a
// stock status on an archived PO legitimately (a pending transfer, 0122) or
// by drift. Sold lines are the sales record and Archived ones are reached by
// filter, so those two stay visible under their own rules.
function archivedOrderFrag(sql: ReturnType<typeof getDb>) {
  return sql`(o.archived_at IS NULL OR l.status IN ('Sold', ${ARCHIVED_LINE_STATUS}))`;
}

// A PO line counted down to 0 records goods that never arrived. It stays on
// its PO, keeping the PO's line numbers, but it was never stock.
function hasUnitsFrag(sql: ReturnType<typeof getDb>) {
  return sql`l.qty > 0`;
}

// A desktop selection travels as ids — select-all reaches lots past the
// 200-group cap — so the routes that take one share this ceiling. It sits well
// above today's whole sellable stock and well inside the 1 MiB JSON body cap.
const SELECTION_MAX = 5000;

// Rows in the flat list's shape, newest first, then put in the workbook's
// order — category, then brand, capacity, speed — so a screen and an export
// of the same stock read alike. A capped read stays recency-based on purpose:
// reordering the N newest rows keeps *which* rows appear as it was, where
// sorting in SQL would hand back the alphabetically-first N instead and hide
// everything recent.
async function selectInventoryRows(
  sql: ReturnType<typeof getDb>,
  whereFrag: ReturnType<typeof inventoryWhereFrag>,
  limit: number | null,
) {
  return (await selectInventoryPage(sql, whereFrag, limit, null)).items;
}

// One page of the flat list, keyset on (created_at, id) like the transfer
// list. The cursor is taken from the rows in SQL order, before the sheet
// sort rearranges them for display.
async function selectInventoryPage(
  sql: ReturnType<typeof getDb>,
  whereFrag: ReturnType<typeof inventoryWhereFrag>,
  limit: number | null,
  cursor: Cursor | null,
) {
  const cursorFrag = cursor
    ? sql`AND (l.created_at, l.id) < ((${cursor.ts}::text)::timestamptz, ${cursor.id}::uuid)`
    : sql``;
  const rows = await sql`
    SELECT l.id, l.category, l.brand, l.capacity, l.generation, l.type, l.classification, l.rank, l.speed,
           l.interface, l.form_factor, l.description, l.item_type, l.part_number, l.chip_number, l.serial_number, l.condition,
           l.qty, l.unit_cost::float AS unit_cost, l.sell_price::float AS sell_price,
           l.status, l.created_at, l.position,
           l.health::float AS health, l.rpm,
           o.id AS order_id, ${poLineNo(sql, 'l')} AS po_line_no, o.user_id,
           COALESCE(l.warehouse_id, o.warehouse_id) AS warehouse_id,
           u.name AS user_name, u.initials AS user_initials,
           w.short AS warehouse_short, w.region AS warehouse_region,
           -- What the transfer modal may move: units no committed sell order holds.
           ${committedQtySql(sql, sql`l.id`)} AS committed_qty,
           to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
    FROM order_lines l
    JOIN orders o ON o.id = l.order_id
    JOIN users  u ON u.id = o.user_id
    LEFT JOIN warehouses w ON w.id = COALESCE(l.warehouse_id, o.warehouse_id)
    WHERE ${whereFrag} ${cursorFrag}
    ORDER BY l.created_at DESC, l.id DESC
    ${limit === null ? sql`` : sql`LIMIT ${limit + 1}`}
  ` as unknown as Array<Record<string, unknown> & { id: string; cursor_ts: string }>;
  const hasMore = limit !== null && rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];
  const nextCursor = hasMore ? encodeCursor({ ts: last.cursor_ts, id: last.id }) : null;
  const items = sortSheetRows(
    page.map(({ cursor_ts: _ts, ...r }) => ({ ...r, short_code: shortCodeOf(r) })) as Record<string, unknown>[],
    (r) => ({ category: String(r.category ?? ''), specs: r, label: invLabel(r) }),
  );
  return { items, nextCursor };
}

// A selection's ids: the uuid-shaped ones, once each. Anything else in the
// array is dropped — l.id is uuid-typed, so a mangled id would make Postgres
// throw and 500 the request.
function selectionIds(raw: readonly unknown[]): string[] {
  return [...new Set(raw.filter((id): id is string => typeof id === 'string' && UUID_RE.test(id)))];
}

// A selection's ids, or the refusal for one the selection routes can't take.
function parseSelection(
  raw: readonly unknown[],
): { ids: string[] } | { error: string; status: 400 | 413 } {
  const ids = selectionIds(raw);
  if (raw.length > 0 && ids.length === 0) return { error: 'Invalid ids', status: 400 };
  if (ids.length > SELECTION_MAX) {
    return { error: `at most ${SELECTION_MAX} lots per selection`, status: 413 };
  }
  return { ids };
}

// The whole list's rows as the caller may read them: what committed sell orders
// hold of each lot is those orders' to show, and its money takes its own key.
function stockRows(u: User, items: Record<string, unknown>[]): Record<string, unknown>[] {
  const hidden = [
    ...(canRead(u, 'sellorders.view') ? [] : ['committed_qty']),
    ...(seesCosts(u) ? [] : ['unit_cost', 'sell_price']),
  ];
  return hidden.length === 0 ? items
    : items.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !hidden.includes(k))));
}

// List inventory with the same filters as the desktop screen. Paged: a book
// of more than 200 lots used to end at the 200 newest with no sign that it
// had, so the phone's totals and the older lots were simply gone.
inventory.get('/', async (c) => {
  const u = c.var.user;
  const sql = getDb(c.env);
  const whole = seesStock(u);
  const limit = clampLimit(c.req.query('limit'), 200, 200);
  // Only a cursor this route minted (see the transfer list).
  const raw = decodeCursor(c.req.query('cursor'));
  const cursor = raw && typeof raw.ts === 'string' && TRANSFER_CURSOR_TS_RE.test(raw.ts)
    && UUID_RE.test(raw.id) ? raw : null;
  const { items, nextCursor } = await selectInventoryPage(sql, inventoryWhereFrag(c, sql, u, whole), limit, cursor);

  // Purchasers MUST NOT see cost or profit fields (PRD §6.8). Strip them before
  // returning. Sell price stays visible — it is not sensitive.
  if (!whole) {
    const filtered = items.map(r => {
      const { unit_cost: _uc, profit: _p, margin: _m, committed_qty: _cq, ...rest } = r;
      return rest;
    });
    return c.json({ items: filtered, nextCursor });
  }
  const stock = stockRows(u, items);
  if (!canRead(u, 'ebay.view')) return c.json({ items: stock, nextCursor });
  const ebayLinks = await ebayLinksByLine(sql, items.map(r => String(r.id)));
  return c.json({
    items: stock.map(r => ({ ...r, ebay: ebayLinks.get(String(r.id).toLowerCase()) })),
    nextCursor,
  });
});

// The rows behind a desktop selection, by id. Select-all reaches lots in
// product groups past the grouped view's cap, which the page never loaded, and
// the bulk actions need each lot's row. POST because a few hundred uuids
// overflow a query string. It is a read all the same, so it goes by what the
// caller may view. Ids bypass the list filters, never the scope: the route
// takes the whole stock list's key. Only lots that are still sellable come
// back — one sold, archived or emptied since the list loaded has no row, and
// select-all leaves it out.
inventory.post('/rows', async (c) => {
  const u = c.var.user;
  if (!canRead(u, 'inventory.view')) return c.json({ error: 'Forbidden' }, 403);
  const body = (await c.req.json().catch(() => null)) as { ids?: unknown } | null;
  if (!Array.isArray(body?.ids)) return c.json({ error: 'ids must be an array' }, 400);
  const sel = parseSelection(body.ids);
  if ('error' in sel) return c.json({ error: sel.error }, sel.status);
  if (sel.ids.length === 0) return c.json({ items: [] });
  const sql = getDb(c.env);
  const items = await selectInventoryRows(sql, sql`
    l.id = ANY(${sel.ids}::uuid[]) AND l.status = ANY(${sellableLineStatuses()})
      AND ${hasUnitsFrag(sql)} AND o.archived_at IS NULL
  `, null);
  return c.json({ items: stockRows(u, items) });
});

// Excel export of the inventory list. Takes inventory.view, and leaves the
// money columns out without inventory_costs.view. Reuses the exact list
// filters but drops the 200-row UI cap so the file is the full filtered set.
// One worksheet per category (RAM / SSD / HDD / Other), each with that
// category's granular spec columns — same format as the sell-order download
// (user-confirmed 2026-07-23; never re-merge specs into one composed field).
// Registered before '/:id' so the literal path wins over the param route.
const INV_EXPORT_HEAD: XlsxColumn[] = [
  { header: 'ID',           key: 'id',        width: 12 },
  { header: 'Date',         key: 'date',      width: 12 },
];
// `Item` (invLabel) keeps a human-scannable label next to the granular
// columns. `Other` drops it: its Description column carries the same string.
const INV_ITEM_COL: XlsxColumn = { header: 'Item', key: 'item', width: 30 };
const INV_EXPORT_TAIL: XlsxColumn[] = [
  { header: 'Warehouse',    key: 'warehouse', width: 12 },
  { header: 'Qty',          key: 'qty',       width: 8,  numFmt: '#,##0' },
  { header: 'Unit cost',    key: 'unitCost',  width: 12, numFmt: '#,##0.00' },
  { header: 'Sell price',   key: 'sellPrice', width: 12, numFmt: '#,##0.00' },
  { header: 'Profit',       key: 'profit',    width: 12, numFmt: '#,##0.00' },
  { header: 'Margin %',     key: 'margin',    width: 10, numFmt: '#,##0.0' },
  { header: 'Submitted by', key: 'submitter', width: 18 },
  { header: 'Status',       key: 'status',    width: 14 },
  { header: 'Image URL',    key: 'imageUrl',  width: 52 },
];

const INV_EXPORT_MONEY = new Set(['unitCost', 'sellPrice', 'profit', 'margin']);

const invExportCols = (cat: ExportCategory, money: boolean): XlsxColumn[] => [
  ...INV_EXPORT_HEAD,
  ...(cat === 'Other' ? [] : [INV_ITEM_COL]),
  ...SPEC_COLS_BY_CATEGORY[cat],
  ...INV_EXPORT_TAIL.filter((col) => money || !INV_EXPORT_MONEY.has(col.key)),
];

// Grouped export (?view=grouped): one row per product — lines sharing a
// canonical part number collapse together, mirroring the desktop grouped view.
// Aggregates qty by status and counts POs/lots. Carries no money and no
// submitter (user-confirmed 2026-08-05): the grouped sheet is the one that
// gets shared outward, so cost/price stay in the flat export.
//
// One worksheet per category, each leading with that category's granular
// attribute columns (one per submit-form field). The aggregate tail is
// identical on every tab.
const GROUPED_TAIL_COLS: XlsxColumn[] = [
  { header: 'Warehouses',   key: 'warehouses', width: 18 },
  { header: 'Qty',          key: 'qty',        width: 8,  numFmt: '#,##0' },
  { header: 'In stock',     key: 'inStock',    width: 10, numFmt: '#,##0' },
  { header: 'In transit',   key: 'inTransit',  width: 11, numFmt: '#,##0' },
  { header: 'Reviewing',    key: 'reviewing',  width: 10, numFmt: '#,##0' },
  { header: 'POs',          key: 'poCount',    width: 7,  numFmt: '#,##0' },
  { header: 'Lots',         key: 'lotCount',   width: 7,  numFmt: '#,##0' },
];

// One plain worksheet per category present, fixed order, unknown categories
// folded into Other (same recipe as the sell-order download). The split itself
// lives in lib/categoryColumns so the PO workbook — which now also spans
// categories — uses the same one.
//
// Rows go out in the vendor bid sheet's order (brand, capacity, speed), not the
// query's recency order, so the export and a price template for the same parts
// read alike. Sorting before the split is enough — categoryTabSheets buckets in
// input order. The PO spreadsheet deliberately keeps its own line sequence, so
// this sort lives here rather than in categoryTabSheets.
async function buildCategoryTabs(
  rows: Record<string, unknown>[],
  colsFor: (cat: ExportCategory) => XlsxColumn[],
): Promise<Buffer> {
  const sorted = sortSheetRows(rows, (r) => ({ specs: r, label: String(r.item ?? '') }));
  return buildXlsxWorkbook(categoryTabSheets(sorted, colsFor, { emptySheetName: 'Inventory' }));
}

// POST carries a row selection in its body: select-all reaches past a thousand
// lots, whose ids overflow a query string. GET still takes `?ids=` for a tab
// running an older bundle. Filters, view and category ride the query either way.
inventory.on(['GET', 'POST'], '/export', async (c) => {
  const u = c.var.user;
  if (!canRead(u, 'inventory.view')) return c.json({ error: 'Forbidden' }, 403);
  const sql = getDb(c.env);
  // An explicit row selection (checkboxes on the desktop list) exports exactly
  // those lines and ignores the list filters — the selection may deliberately
  // span warehouses or statuses the current filters would exclude. The route
  // reads the whole stock anyway, so bypassing the filters loses no role scoping.
  // A selection that yields NO valid id is a 400 — silently exporting the full
  // set on a corrupted link would be worse than failing.
  let rawIds: unknown[];
  if (c.req.method === 'POST') {
    const body = (await c.req.json().catch(() => null)) as { ids?: unknown } | null;
    if (!Array.isArray(body?.ids)) return c.json({ error: 'ids must be an array' }, 400);
    rawIds = body.ids;
  } else {
    rawIds = (c.req.query('ids') ?? '').split(',').filter(Boolean);
  }
  const sel = parseSelection(rawIds);
  if ('error' in sel) return c.json({ error: sel.error }, sel.status);
  const { ids } = sel;
  const whereFrag = ids.length ? sql`l.id IN ${sql(ids)}` : inventoryWhereFrag(c, sql, u, true);

  // Grouped mode collapses lines by canonical part number (RAM: module family)
  // into one row each, matching the desktop grouped view. Same filters/cap-drop as the flat path.
  if (c.req.query('view') === 'grouped') {
    // Object.hasOwn: the category comes from the query string, so a value
    // like 'constructor' must miss rather than hit a prototype key. Only the
    // filename cares — the tab split derives from the rows themselves.
    const category = c.req.query('category');
    const knownCategory = !!category && Object.hasOwn(SPEC_COLS_BY_CATEGORY, category);
    const canonCol = canonPartCol(sql, sql`l.part_number`);
    const rows = (await sql`
      SELECT l.id, l.order_id, l.category, l.brand, l.capacity, l.generation, l.type,
             l.classification, l.rank, l.speed, l.interface, l.form_factor, l.description,
             l.item_type, l.part_number, l.chip_number, ${canonCol} AS canon, l.rpm, l.condition, l.qty,
             l.status, l.health::float AS health, l.created_at,
             w.short AS warehouse_short
      FROM order_lines l
      JOIN orders o ON o.id = l.order_id
      LEFT JOIN warehouses w ON w.id = COALESCE(l.warehouse_id, o.warehouse_id)
      WHERE ${whereFrag}
      ORDER BY l.created_at DESC
    `) as unknown as Record<string, unknown>[];

    // Lines with no part number can't be merged — each is its own singleton.
    const groups = new Map<string, Record<string, unknown>[]>();
    const order: string[] = [];
    for (const r of rows) {
      const key = productGroupKey(r as GroupKeyRow);
      const b = groups.get(key);
      if (b) b.push(r); else { groups.set(key, [r]); order.push(key); }
    }

    const grouped = order.map((key) => {
      const lots = groups.get(key)!;
      const head = lots[0];
      let qty = 0, inTransit = 0, inStock = 0, reviewing = 0;
      const whs = new Set<string>();
      const pos = new Set<string>();
      // Lots of the same part can arrive in different conditions (New vs
      // Used), so condition aggregates to a distinct join like Warehouses.
      const conds = new Set<string>();
      let repPn: string | null = null;
      let repChip: string | null = null;
      for (const l of lots) {
        const lqty = Number(l.qty ?? 0);
        qty += lqty;
        if (l.status === 'In Transit') inTransit += lqty;
        else if (l.status === 'Done') inStock += lqty;
        else if (l.status === 'Reviewing') reviewing += lqty;
        if (l.warehouse_short) whs.add(String(l.warehouse_short));
        if (l.condition) conds.add(String(l.condition));
        pos.add(String(l.order_id));
        if (repPn === null && l.part_number) repPn = String(l.part_number);
        if (repChip === null && l.chip_number) repChip = String(l.chip_number);
      }
      // A sheet has no hover, so a spec group lists its part numbers in the cell.
      const part = repPn
        ? (groupPartLabel(key, repPn, lots as GroupKeyRow[]) ?? groupPartNumbers(lots as GroupKeyRow[]).join(', '))
        : '';
      // Lines in a group share their attributes by construction (same canonical
      // part number or RAM module family), so the head row is representative — except for part/chip,
      // where the head may be the row that left them blank, and condition,
      // which legitimately varies across lots in one group.
      return {
        ...lineSpecFields(head),
        part,
        chip: repChip ?? '',
        shortCode: head.category === 'RAM' ? shortCodesOf(lots).map(c => c ?? '—').join(', ') : '',
        condition: [...conds].join(', '),
        category: head.category ?? '',
        item: invLabel(head),
        warehouses: [...whs].join(', '),
        qty,
        inStock,
        inTransit,
        reviewing,
        poCount: pos.size,
        lotCount: lots.length,
      };
    });

    const buf = await buildCategoryTabs(grouped, (cat) => [
      ...SPEC_COLS_BY_CATEGORY[cat],
      ...GROUPED_TAIL_COLS,
    ]);
    return xlsxResponse(
      buf,
      datedFilename(knownCategory ? `inventory-${category!.toLowerCase()}` : 'inventory-grouped'),
    );
  }

  const rows = await sql`
    SELECT l.id, l.category, l.brand, l.capacity, l.generation, l.type, l.classification, l.rank, l.speed,
           l.interface, l.form_factor, l.description, l.item_type, l.part_number, l.chip_number, l.condition,
           l.qty, l.unit_cost::float AS unit_cost, l.sell_price::float AS sell_price,
           l.status, l.created_at, l.health::float AS health, l.rpm,
           u.name AS user_name, w.short AS warehouse_short,
           img.delivery_url AS image_url
    FROM order_lines l
    JOIN orders o ON o.id = l.order_id
    JOIN users  u ON u.id = o.user_id
    LEFT JOIN warehouses w ON w.id = COALESCE(l.warehouse_id, o.warehouse_id)
    -- One representative scan per line (LATERAL + LIMIT 1 keeps the join from
    -- multiplying inventory rows). delivery_url is null for stub-provider scans.
    LEFT JOIN LATERAL (
      SELECT ls.delivery_url
      FROM label_scans ls
      WHERE ls.cf_image_id = l.scan_image_id
      ORDER BY ls.created_at ASC
      LIMIT 1
    ) img ON TRUE
    WHERE ${whereFrag}
    ORDER BY l.created_at DESC
  `;

  const data = (rows as Record<string, unknown>[]).map((r) => {
    const unitCost = Number(r.unit_cost ?? 0);
    const sellPrice = r.sell_price == null ? null : Number(r.sell_price);
    const qty = Number(r.qty ?? 0);
    const profit = sellPrice == null ? null : (sellPrice - unitCost) * qty;
    const margin = sellPrice != null && sellPrice > 0 ? ((sellPrice - unitCost) / sellPrice) * 100 : null;
    return {
      ...lineSpecFields(r),
      id: String(r.id).slice(0, 8),
      date: r.created_at ? new Date(r.created_at as string).toISOString().slice(0, 10) : '',
      category: r.category ?? '',
      item: invLabel(r),
      warehouse: r.warehouse_short ?? '',
      qty,
      unitCost,
      sellPrice,
      profit,
      margin,
      submitter: r.user_name ?? '',
      status: r.status ?? '',
      imageUrl: r.image_url ?? '',
    };
  });

  const buf = await buildCategoryTabs(data, (cat) => invExportCols(cat, seesCosts(u)));
  return xlsxResponse(buf, datedFilename('inventory'));
});

// Workspace-wide audit log. Drives the "Activity log" drawer on the desktop
// Inventory page. Joins to order_lines + orders + users so the timeline can
// show item identity (part number, label) without a second round trip.
inventory.get('/events/all', async (c) => {
  const u = c.var.user;
  const sql = getDb(c.env);
  const whole = seesStock(u);
  const kind = c.req.query('kind'); // created | status | priced | edited
  const search = c.req.query('q')?.toLowerCase().trim();

  const scopeFrag  = whole ? sql`TRUE` : sql`o.user_id = ${u.id}`;
  const kindFrag   = kind ? sql`e.kind = ${kind}` : sql`TRUE`;
  const like = search ? `%${escapeLike(search)}%` : '';
  const searchFrag = search
    ? sql`(
        LOWER(COALESCE(l.part_number, ''))   LIKE ${like} OR
        LOWER(COALESCE(l.brand, ''))         LIKE ${like} OR
        LOWER(COALESCE(l.serial_number, '')) LIKE ${like} OR
        LOWER(COALESCE(l.description, ''))   LIKE ${like} OR
        LOWER(COALESCE(act.name, ''))        LIKE ${like}
      )`
    : sql`TRUE`;

  const rows = await sql`
    SELECT
      e.id, e.kind, ${eventDetailCol(sql, u)} AS detail, e.created_at,
      l.id AS line_id, l.category, l.brand, l.capacity, l.generation, l.type,
      l.interface, l.description, l.part_number, l.rpm,
      act.name AS actor_name, act.initials AS actor_initials
    FROM inventory_events e
    JOIN order_lines l ON l.id = e.order_line_id
    JOIN orders o      ON o.id = l.order_id
    LEFT JOIN users act ON act.id = e.actor_id
    WHERE ${scopeFrag} AND ${eventsFrag(sql, u)} AND ${kindFrag} AND ${searchFrag}
    ORDER BY e.created_at DESC
    LIMIT 200
  `;
  return c.json({ events: rows });
});

// Inventory ▸ Data: what the stock on hand cost, as one figure and along the
// cuts a manager reviews it by: where it is in the pipeline, how long it has
// sat, one chosen axis, and the lots holding the most money. It takes the
// list's own filters through inventoryWhereFrag. Cost is the lines' own
// (units on hand × unit cost); a negotiated lot price lives on the PO and is
// not spread over its lines.
//
// "On hand" is narrower than the list's qty. A sell order that is Shipped or
// Awaiting payment has sold its units, but order_lines.qty only drops when the
// order reaches Done, so until then the list still counts goods that have
// left. Here they come off every figure and are reported once, as `sold_*`.
// An eBay listing is an offer, not a sale: its units stay on hand.
const DATA_GROUPS = ['category', 'warehouse', 'status', 'brand', 'condition', 'purchaser', 'po'] as const;
type DataGroup = typeof DATA_GROUPS[number];
// A PO breakdown of the whole book runs to hundreds of rows; the totals are
// read separately, so capping the rows never changes them.
const DATA_GROUP_MAX = 200;
const DATA_TOP_LOTS = 8;
// Days since the PO was placed, oldest bucket open-ended.
const DATA_AGES = [
  { key: '0-30', min: 0, max: 30 },
  { key: '31-60', min: 31, max: 60 },
  { key: '61-90', min: 61, max: 90 },
  { key: '91-180', min: 91, max: 180 },
  { key: '181+', min: 181, max: null },
] as const;
// Bought and not yet received: paid for, but not on a shelf to sell from.
const INBOUND_LINE_STATUSES = ['Draft', 'In Transit'];

inventory.get('/data', requireAccess('inventory_data.view'), async (c) => {
  const u = c.var.user;
  const sql = getDb(c.env);

  const rawGroup = c.req.query('groupBy');
  const groupBy: DataGroup = (DATA_GROUPS as readonly string[]).includes(rawGroup ?? '')
    ? rawGroup as DataGroup : 'category';
  const purchaser = c.req.query('purchaser');
  // o.user_id is uuid-typed, so anything else would make Postgres throw.
  const purchaserFrag = purchaser && UUID_RE.test(purchaser) ? sql`o.user_id = ${purchaser}` : sql`TRUE`;
  // This page is stock only: the list's ways of reaching sold and archived
  // lots (Show sold, or naming the status) are not passed through.
  const stockOnly = {
    req: {
      query: (k: string) => {
        const v = c.req.query(k);
        if (k === 'includeSold') return undefined;
        if (k === 'status' && (v === 'Sold' || v === ARCHIVED_LINE_STATUS)) return undefined;
        return v;
      },
    },
  };
  // Aged from the PO's date: a line added to an old PO later is still that
  // purchase, and it is the purchase the money has been out since.
  const ageDays = sql`(${businessDay(sql, sql`NOW()`)} - ${businessDay(sql, sql`o.created_at`)})`;
  const age = DATA_AGES.find(a => a.key === c.req.query('age'));
  const ageFrag = !age ? sql`TRUE`
    : age.max === null ? sql`${ageDays} >= ${age.min}`
    : sql`${ageDays} BETWEEN ${age.min} AND ${age.max}`;
  const baseFrag = sql`${inventoryWhereFrag(stockOnly, sql, u, true)} AND ${purchaserFrag}`;
  // `h.n` is the line's units on hand: qty less what committed sell orders
  // took. A unit listed on eBay is still on the shelf, so listings don't count.
  const fromFrag = (where: ReturnType<typeof inventoryWhereFrag>) => sql`
    FROM order_lines l
    JOIN orders o ON o.id = l.order_id
    JOIN users  u ON u.id = o.user_id
    LEFT JOIN warehouses w ON w.id = COALESCE(l.warehouse_id, o.warehouse_id)
    CROSS JOIN LATERAL (
      SELECT GREATEST(l.qty - ${committedSellQtySql(sql, sql`l.id`)}, 0)::int AS n
    ) h
    WHERE ${where}`;
  const from = fromFrag(sql`${baseFrag} AND ${ageFrag}`);
  const cost = sql`(h.n * l.unit_cost)`;

  // A blank key is "not recorded"; the page words it.
  const keyFrag = {
    category:  sql`l.category`,
    warehouse: sql`COALESCE(COALESCE(l.warehouse_id, o.warehouse_id)::text, '')`,
    status:    sql`l.status`,
    brand:     sql`COALESCE(NULLIF(BTRIM(l.brand), ''), '')`,
    condition: sql`COALESCE(NULLIF(BTRIM(l.condition), ''), '')`,
    purchaser: sql`o.user_id::text`,
    po:        sql`o.id`,
  }[groupBy];
  const labelFrag = groupBy === 'warehouse' ? sql`COALESCE(MAX(w.short), '')`
    : groupBy === 'purchaser' ? sql`MAX(u.name)`
    : sql`MAX(${keyFrag})`;
  // Days sat, weighted by the money sitting: one old expensive lot outweighs
  // a hundred fresh cheap ones, which is what a reviewer is asking about.
  const avgAge = sql`COALESCE(SUM(${cost} * ${ageDays}) / NULLIF(SUM(${cost}), 0), 0)::float`;

  const [totals, ages, groups, topLots, purchasers] = await allLimited([
    () => sql<{
      lots: number; units: number; pos: number; cost: number; sell: number;
      priced_cost: number; unpriced_units: number; uncosted_units: number; age_days: number;
      inbound_units: number; inbound_cost: number;
      sold_units: number; sold_cost: number;
    }[]>`
      SELECT COUNT(*) FILTER (WHERE h.n > 0)::int AS lots,
             COALESCE(SUM(h.n), 0)::int AS units,
             COUNT(DISTINCT o.id) FILTER (WHERE h.n > 0)::int AS pos,
             COALESCE(SUM(${cost}), 0)::float AS cost,
             COALESCE(SUM(h.n * l.sell_price), 0)::float AS sell,
             COALESCE(SUM(${cost}) FILTER (WHERE l.sell_price IS NOT NULL), 0)::float AS priced_cost,
             COALESCE(SUM(h.n) FILTER (WHERE l.sell_price IS NULL), 0)::int AS unpriced_units,
             COALESCE(SUM(h.n) FILTER (WHERE l.unit_cost = 0), 0)::int AS uncosted_units,
             ${avgAge} AS age_days,
             COALESCE(SUM(h.n) FILTER (WHERE l.status = ANY(${INBOUND_LINE_STATUSES}::text[])), 0)::int AS inbound_units,
             COALESCE(SUM(${cost}) FILTER (WHERE l.status = ANY(${INBOUND_LINE_STATUSES}::text[])), 0)::float AS inbound_cost,
             COALESCE(SUM(l.qty - h.n), 0)::int AS sold_units,
             COALESCE(SUM((l.qty - h.n) * l.unit_cost), 0)::float AS sold_cost
      ${from}`,
    // Every bucket whatever the age filter, so the chart keeps its shape and
    // the chosen bar can be read against the others.
    () => sql<{ min: number; lots: number; units: number; cost: number }[]>`
      SELECT CASE WHEN ${ageDays} <= 30 THEN 0 WHEN ${ageDays} <= 60 THEN 31
                  WHEN ${ageDays} <= 90 THEN 61 WHEN ${ageDays} <= 180 THEN 91 ELSE 181 END AS min,
             COUNT(*) FILTER (WHERE h.n > 0)::int AS lots,
             COALESCE(SUM(h.n), 0)::int AS units,
             COALESCE(SUM(${cost}), 0)::float AS cost
      ${fromFrag(baseFrag)}
      GROUP BY 1`,
    () => sql<{
      key: string; label: string; lots: number; units: number; cost: number; sell: number;
      priced_cost: number; unpriced_units: number; age_days: number; group_count: number;
    }[]>`
      SELECT ${keyFrag} AS key, ${labelFrag} AS label,
             COUNT(*) FILTER (WHERE h.n > 0)::int AS lots,
             COALESCE(SUM(h.n), 0)::int AS units,
             COALESCE(SUM(${cost}), 0)::float AS cost,
             COALESCE(SUM(h.n * l.sell_price), 0)::float AS sell,
             COALESCE(SUM(${cost}) FILTER (WHERE l.sell_price IS NOT NULL), 0)::float AS priced_cost,
             COALESCE(SUM(h.n) FILTER (WHERE l.sell_price IS NULL), 0)::int AS unpriced_units,
             ${avgAge} AS age_days,
             (COUNT(*) OVER ())::int AS group_count
      ${from}
      GROUP BY 1
      HAVING SUM(h.n) > 0
      ORDER BY cost DESC, units DESC, key
      LIMIT ${DATA_GROUP_MAX}`,
    () => sql<Record<string, unknown>[]>`
      SELECT l.id, l.category, l.brand, l.capacity, l.generation, l.description, l.part_number,
             l.status, o.id AS order_id, ${poLineNo(sql, 'l')} AS po_line_no,
             COALESCE(w.short, '') AS warehouse,
             h.n AS units, l.unit_cost::float AS unit_cost, ${cost}::float AS cost,
             l.sell_price::float AS sell_price, ${ageDays}::int AS age_days
      ${from} AND h.n > 0
      ORDER BY ${cost} DESC, o.created_at, l.id
      LIMIT ${DATA_TOP_LOTS}`,
    // Control list: everyone with a PO, whatever the filters, so the picker
    // keeps its options.
    () => sql<{ id: string; name: string }[]>`
      SELECT u.id, u.name FROM users u
      WHERE EXISTS (SELECT 1 FROM orders o WHERE o.user_id = u.id)
      ORDER BY u.name`,
  ]);

  return c.json({
    groupBy,
    totals: totals[0]!,
    ages: DATA_AGES.map(a => {
      const row = ages.find(r => r.min === a.min);
      return { key: a.key, lots: row?.lots ?? 0, units: row?.units ?? 0, cost: row?.cost ?? 0 };
    }),
    groups: groups.map(({ group_count: _n, ...g }) => g),
    groupCount: groups[0]?.group_count ?? 0,
    topLots: topLots.map(({ brand: _b, capacity: _c, generation: _g, description: _d, ...r }, i) => ({
      ...r, label: invLabel(topLots[i]!),
    })),
    purchasers,
  });
});

// Product-level change log: the UNION of inventory_events across every line
// that shares a part number. PO lines are never merged into a real product
// row, so "the product's history" is the merged history of its peer lines.
//
// Part numbers are matched on a CANONICAL form (strip a leading PN/P/N/S/N/
// PART prefix, drop all whitespace, upper-case) so the same item entered
// sloppily on two POs — "ABC-123", " abc-123 ", "PN: ABC-123" — counts as one
// product. Kept in lockstep with frontend canonicalPartNumber() in
// frontend/src/lib/format.ts and the scan-time rule in src/ai/normalize.ts.
//
// Scoped exactly like the inventory list: inventory.view sees the whole
// workspace, anyone else only their own lines (also prevents a purchaser reading another
// buyer's unit_cost out of an 'edited' event detail).
inventory.get('/events/by-part', async (c) => {
  const u = c.var.user;
  const pnRaw = c.req.query('partNumber');
  if (!pnRaw || !pnRaw.trim()) return c.json({ error: 'partNumber is required' }, 400);
  const sql = getDb(c.env);
  const scopeFrag = seesStock(u) ? sql`TRUE` : sql`o.user_id = ${u.id}`;

  const canonCol = canonPartCol(sql, sql`l.part_number`);
  const canonArg = canonPartArg(sql, pnRaw);

  const rows = await sql`
    SELECT
      e.id, e.kind, ${eventDetailCol(sql, u)} AS detail, e.created_at,
      l.id AS line_id, l.category, l.brand, l.capacity, l.generation, l.type,
      l.interface, l.description, l.part_number, l.rpm,
      act.name AS actor_name, act.initials AS actor_initials
    FROM inventory_events e
    JOIN order_lines l ON l.id = e.order_line_id
    JOIN orders o      ON o.id = l.order_id
    LEFT JOIN users act ON act.id = e.actor_id
    WHERE ${scopeFrag} AND ${eventsFrag(sql, u)}
      AND l.part_number IS NOT NULL
      AND ${canonCol} = ${canonArg}
    ORDER BY e.created_at DESC
    LIMIT 200
  `;
  return c.json({ events: rows });
});

// Transfer orders. ?status=pending|received|all (default
// pending). Each order carries every line currently linked to it (no line-
// status filter; lines are In Transit under a Pending order and the status it
// had before the transfer under a Received one, as a natural consequence of
// receive/reopen), enriched with each line's prior 'from' warehouse from its
// latest 'transferred' event.
//
// Keyset-paginated on (created_at DESC, id DESC): ?limit= (default 50, max
// 200) and ?cursor= from the previous page's nextCursor, null on the last.
inventory.get('/transfer-orders', requireAccess('transfers.view'), async (c) => {
  const sql = getDb(c.env);

  const sp = (c.req.query('status') ?? 'pending').toLowerCase();
  const statusFrag =
    sp === 'received' ? sql`t.status = 'Received'`
    : sp === 'all'    ? sql`TRUE`
    :                   sql`t.status = 'Pending'`;

  const limit = clampLimit(c.req.query('limit'), 50, 200);
  // Only a cursor this route minted: a numeric or free-form ts would 500 in
  // the ::timestamptz cast, so anything else restarts from the first page.
  const raw = decodeCursor(c.req.query('cursor'));
  const cursor = raw && typeof raw.ts === 'string' && TRANSFER_CURSOR_TS_RE.test(raw.ts) ? raw : null;
  // ::text first: given a bare ::timestamptz param, postgres.js serializes the
  // string through a JS Date and drops the microseconds this cursor exists for.
  const cursorFrag = cursor
    ? sql`AND (t.created_at, t.id) < ((${cursor.ts}::text)::timestamptz, ${cursor.id}::text)`
    : sql`AND TRUE`;

  const rows = (await sql`
    SELECT t.id, t.from_warehouse_id, t.to_warehouse_id, t.note, t.status,
           t.created_at, t.received_at,
           fw.short AS from_short, tw.short AS to_short,
           cu.name  AS created_by_name,
           (SELECT COUNT(*)::int FROM order_lines ol WHERE ol.transfer_order_id = t.id)             AS item_count,
           (SELECT COALESCE(SUM(ol.qty),0)::int FROM order_lines ol WHERE ol.transfer_order_id = t.id) AS unit_count,
           -- Microseconds, rendered by Postgres: a JS Date keeps only
           -- milliseconds, and a truncated cursor skips every row created
           -- later within the same millisecond as the page's last one.
           to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
    FROM transfer_orders t
    LEFT JOIN warehouses fw ON fw.id = t.from_warehouse_id
    LEFT JOIN warehouses tw ON tw.id = t.to_warehouse_id
    LEFT JOIN users cu      ON cu.id = t.created_by
    WHERE ${statusFrag} ${cursorFrag}
    ORDER BY t.created_at DESC, t.id DESC
    LIMIT ${limit + 1}
  `) as unknown as Array<Record<string, unknown> & { id: string; cursor_ts: string }>;
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];
  const nextCursor = hasMore ? encodeCursor({ ts: last.cursor_ts, id: last.id }) : null;
  const orders = page.map(({ cursor_ts: _ts, ...o }) => o);

  const orderIds = orders.map((o) => o.id);
  type LineRow = Record<string, unknown> & { transfer_order_id: string };
  const lines = orderIds.length === 0 ? [] : (await sql`
    SELECT l.id, l.transfer_order_id, l.category, l.brand, l.capacity, l.generation,
           l.type, l.description, l.part_number, l.serial_number, l.qty, l.position, l.status,
           l.order_id, l.product_no,
           te.detail->>'from' AS from_wh,
           fw.short AS from_short,
           te.created_at AS transferred_at
    FROM order_lines l
    -- INNER lateral: safe because /transfer always writes a 'transferred'
    -- event in the same tx that sets transfer_order_id (invariant).
    JOIN LATERAL (
      SELECT e.detail, e.created_at
      FROM inventory_events e
      WHERE e.order_line_id = l.id AND e.kind = 'transferred'
      ORDER BY e.created_at DESC
      LIMIT 1
    ) te ON TRUE
    LEFT JOIN warehouses fw ON fw.id = te.detail->>'from'
    WHERE l.transfer_order_id = ANY(${orderIds}::text[])
    ORDER BY l.order_id, l.product_no, l.created_at
  `) as unknown as LineRow[];

  const byOrder = new Map<string, LineRow[]>();
  for (const ln of lines) {
    const b = byOrder.get(ln.transfer_order_id);
    if (b) b.push(ln);
    else byOrder.set(ln.transfer_order_id, [ln]);
  }
  return c.json({
    orders: orders.map((o) => ({ ...o, lines: byOrder.get(o.id) ?? [] })),
    nextCursor,
  });
});

// Product-grouped inventory (PRD §5.10 follow-up). Same scoping/filters/cost-
// stripping as the flat list, but collapses lines that share a canonical part
// number — or, for RAM, a module family — into one product row, with each
// PO/lot embedded. Lines with no part number are NOT grouped — each is its
// own singleton (key `line:<id>`).
//
// Grouping is done in JS over the scoped line set (ordered newest-first).
// RAW_CAP bounds memory; GROUP_CAP bounds the response — matches the flat
// list's 200-row intent applied to groups instead of lines.
inventory.get('/products', async (c) => {
  const u = c.var.user;
  const sql = getDb(c.env);
  const whole = seesStock(u);
  const category = c.req.query('category');
  const status = c.req.query('status');
  const includeSold = c.req.query('includeSold') === '1';
  const search = c.req.query('q')?.toLowerCase().trim();
  const warehouse = c.req.query('warehouse');
  const attrs = parseAttrFilters((k) => c.req.query(k));
  // Without the sell orders' key this would say which lots one holds.
  const hidePending = whole && canRead(u, 'sellorders.view') && c.req.query('hidePending') === '1';
  const sortAsked = c.req.query('sort');
  const sortDir = c.req.query('dir') ?? 'desc';
  if (sortAsked !== undefined && !isInventorySortCol(sortAsked)) return c.json({ error: 'invalid sort' }, 400);
  const costs = seesCosts(u);
  // Ranking by a figure the caller can't read would give it away.
  const sortCol = whole && !costs && (sortAsked === 'cost' || sortAsked === 'sell') ? undefined : sortAsked;
  if (sortDir !== 'asc' && sortDir !== 'desc') return c.json({ error: 'invalid dir' }, 400);

  // The cap is all the working set select-all sees, so it has to stay above
  // the matching stock — Show sold already passes 2000 lines — and no higher
  // than a selection /rows and /export accept.
  const RAW_CAP = SELECTION_MAX;
  const GROUP_CAP = 200;

  const scopeFrag    = whole ? sql`TRUE` : sql`o.user_id = ${u.id}`;
  const categoryFrag = category ? sql`l.category = ${category}` : sql`TRUE`;
  const statusFrag   = status ? sql`l.status = ${status}` : sql`TRUE`;
  // Mirror the list: sold and archived lots drop out of the default grouped
  // view (and its facet/warehouse counts) unless the toggle or an explicit
  // status filter is set.
  const soldFrag     = status ? sql`TRUE`
    : includeSold ? sql`l.status <> ${ARCHIVED_LINE_STATUS}`
    : sql`l.status NOT IN ('Sold', ${ARCHIVED_LINE_STATUS})`;
  const archivedFrag = archivedOrderFrag(sql);
  // Warehouse is intentionally NOT pushed into SQL here — keeping every
  // warehouse's rows in the working set lets the warehouse pill counts use the
  // same drop-self facet semantics as the attribute chips.
  const searchFrag   = lineSearchFrag(sql, search);
  const pendingFrag  = pendingSellOrderFrag(sql, hidePending);
  const seesEbay     = whole && canRead(u, 'ebay.view');
  const ebayFrag     = seesEbay ? ebayFilterFrag(sql, c.req.query('ebay')) : sql`TRUE`;

  const canonCol = canonPartCol(sql, sql`l.part_number`);

  type Row = {
    id: string; order_id: string; po_line_no: number; user_id: string;
    category: string; brand: string | null; capacity: string | null;
    generation: string | null; type: string | null; classification: string | null;
    rank: string | null; speed: string | null; interface: string | null;
    form_factor: string | null; description: string | null; item_type: string | null;
    part_number: string | null; chip_number: string | null; serial_number: string | null; canon: string; rpm: number | null;
    condition: string; qty: number; unit_cost: number; sell_price: number | null;
    status: string; health: number | null; created_at: string; collected_at: string;
    warehouse_id: string | null; warehouse_short: string | null;
    user_name: string; user_initials: string; image_url: string | null;
    committed_qty: number;
  };
  // Units committed sell orders and live listings hold, so the row's free
  // stock is the figure the take dialog will offer.
  const seesHeld = canRead(u, 'sellorders.view');

  const rows = (await sql`
    SELECT l.id, l.order_id, ${poLineNo(sql, 'l')} AS po_line_no, o.user_id,
           l.category, l.brand, l.capacity, l.generation, l.type, l.classification,
           l.rank, l.speed, l.interface, l.form_factor, l.description, l.item_type,
           l.part_number, l.chip_number, l.serial_number, ${canonCol} AS canon, l.rpm,
           l.condition, l.qty, l.unit_cost::float AS unit_cost,
           l.sell_price::float AS sell_price, l.status, l.health::float AS health,
           l.created_at,
           COALESCE(ho.created_at, o.created_at) AS collected_at,
           COALESCE(l.warehouse_id, o.warehouse_id) AS warehouse_id,
           w.short AS warehouse_short,
           u.name AS user_name, u.initials AS user_initials,
           img.delivery_url AS image_url,
           ${seesHeld ? committedQtySql(sql, sql`l.id`) : sql`0`}::int AS committed_qty
    FROM order_lines l
    JOIN orders o ON o.id = l.order_id
    JOIN users  u ON u.id = o.user_id
    LEFT JOIN warehouses w ON w.id = COALESCE(l.warehouse_id, o.warehouse_id)
    -- When the goods were collected: the PO's latest hand-off. Not the line's
    -- created_at, which a partial transfer's clone resets. POs from before the
    -- hand-off checkpoint have no event and fall back to the PO's date.
    LEFT JOIN LATERAL (
      SELECT e.created_at
      FROM order_events e
      WHERE e.order_id = o.id AND e.kind = 'handoff'
      ORDER BY e.created_at DESC
      LIMIT 1
    ) ho ON TRUE
    -- One representative scan per line (LATERAL + LIMIT 1 keeps the join from
    -- multiplying inventory rows). delivery_url is null for stub-provider scans.
    LEFT JOIN LATERAL (
      SELECT ls.delivery_url
      FROM label_scans ls
      WHERE ls.cf_image_id = l.scan_image_id
      ORDER BY ls.created_at ASC
      LIMIT 1
    ) img ON TRUE
    WHERE ${scopeFrag} AND ${categoryFrag} AND ${statusFrag} AND ${soldFrag} AND ${archivedFrag} AND ${hasUnitsFrag(sql)} AND ${searchFrag} AND ${pendingFrag} AND ${ebayFrag}
    ORDER BY l.created_at DESC
    LIMIT ${RAW_CAP}
  `) as unknown as Row[];
  if (rows.length === RAW_CAP) log.warn('inventory products hit RAW_CAP', { cap: RAW_CAP });

  const groups = new Map<string, Row[]>();
  const order: string[] = [];
  for (const r of rows) {
    const key = productGroupKey(r);
    const bucket = groups.get(key);
    if (bucket) bucket.push(r);
    else { groups.set(key, [r]); order.push(key); }
  }

  // Facet model: across-facet AND, within-facet OR, held per lot: a product
  // lists when one of its lots matches the warehouse pill and every chip, and
  // shows only such lots. Each facet's chip counts are computed with that
  // facet's OWN filter dropped (drop-self) so picking DDR4 doesn't make DDR5
  // vanish from the bar — same applies to warehouses.
  type FacetKey = keyof AttrFilters;
  const FACET_KEYS: FacetKey[] = ['brand','capacity','generation','type','classification','rank','speed','interface','form_factor','rpm','item_type'];
  // An In Transit lot already carries its destination warehouse, but the
  // goods are not there until the transfer is received: it lists under All
  // warehouses only, and the destination's pill counts it as inbound.
  const lotMatchesWarehouse = (l: Row): boolean =>
    !warehouse || (l.warehouse_id === warehouse && l.status !== 'In Transit');
  const lotMatchesAttr = (l: Row, skip: FacetKey | null): boolean => {
    for (const fk of FACET_KEYS) {
      if (fk === skip) continue;
      const sel = attrs[fk] as Array<string | number>;
      if (!sel.length) continue;
      const v = (l as unknown as Record<string, unknown>)[fk];
      // A missing value matches only the Untyped chip, never a named one.
      if (v == null || v === '') {
        if (fk === 'item_type' && sel.includes(UNTYPED_ITEM)) continue;
        return false;
      }
      if (!sel.some((s) => String(s) === String(v))) return false;
    }
    return true;
  };
  const lotMatches = (l: Row): boolean => lotMatchesWarehouse(l) && lotMatchesAttr(l, null);
  const facets: Record<FacetKey, Record<string, number>> = {
    brand: {}, capacity: {}, generation: {}, type: {}, classification: {},
    rank: {}, speed: {}, interface: {}, form_factor: {}, rpm: {}, item_type: {},
  };
  for (const key of order) {
    const lots = groups.get(key)!.filter(lotMatchesWarehouse);
    for (const fk of FACET_KEYS) {
      // A chip counts the products that would list with it added: those with
      // a lot carrying its value and matching every other chip.
      const seen = new Set<string>();
      for (const l of lots) {
        if (!lotMatchesAttr(l, fk)) continue;
        const v = (l as unknown as Record<string, unknown>)[fk];
        // Absent values are noise on a spec facet, but on item type they are
        // the backlog worth surfacing — count them under the Untyped chip.
        if (v == null || v === '') {
          if (fk !== 'item_type') continue;
        }
        const sv = v == null || v === '' ? UNTYPED_ITEM : String(v);
        if (seen.has(sv)) continue;
        seen.add(sv);
        facets[fk][sv] = (facets[fk][sv] ?? 0) + 1;
      }
    }
  }

  // Each product narrowed to the lots the warehouse pill and the attribute
  // chips match; a product none of whose lots match drops out.
  const matched = new Map<string, Row[]>();
  for (const key of order) {
    const lots = groups.get(key)!.filter(lotMatches);
    if (lots.length) matched.set(key, lots);
  }
  const filteredOrder = order.filter((k) => matched.has(k));

  // What the desktop's select-all picks: every sellable lot the filters match,
  // including groups past GROUP_CAP that the page never lists.
  const sellableIds: string[] = [];
  if (whole) {
    for (const key of filteredOrder) {
      for (const l of matched.get(key)!) {
        if (isSellableLineStatus(l.status)) sellableIds.push(l.id);
      }
    }
  }

  const SPEC_KEYS = ['category','brand','capacity','generation','type','classification','rank','speed','interface','form_factor','description','item_type','rpm'] as const;

  // A column sort ranks every matching product before the cap, so its top is
  // the top of the stock rather than of the newest GROUP_CAP.
  const built = (sortCol ? filteredOrder : filteredOrder.slice(0, GROUP_CAP)).map((key) => {
    // The warehouse pill and the attribute chips scope what the page shows,
    // not just which products it lists: a product kept for its DEN server lot
    // opens to that lot alone, and its row sums, labels and counts it alone,
    // so the row can't read Laptop under a Server chip.
    const lots = matched.get(key)!;
    const head = lots[0];
    const isSingleton = key.startsWith('line:');

    let qty = 0, inTransit = 0, inStock = 0, reviewing = 0, held = 0;
    let costMin = Infinity, costMax = -Infinity, costWeighted = 0;
    const whs = new Set<string>();
    const transitTo = new Set<string>();
    const submitters = new Set<string>();
    let mixed = false;
    let repPn: string | null = null;
    let collectedAt = head.collected_at;

    for (const l of lots) {
      qty += l.qty;
      const lotHeld = isSellableLineStatus(l.status) ? Math.min(l.qty, l.committed_qty) : 0;
      held += lotHeld;
      if (l.status === 'In Transit') inTransit += l.qty;
      else if (l.status === 'Done') inStock += l.qty - lotHeld;
      else if (l.status === 'Reviewing') reviewing += l.qty - lotHeld;
      costMin = Math.min(costMin, l.unit_cost);
      costMax = Math.max(costMax, l.unit_cost);
      costWeighted += l.unit_cost * l.qty;
      if (l.warehouse_short) (l.status === 'In Transit' ? transitTo : whs).add(l.warehouse_short);
      if (l.user_name) submitters.add(l.user_name);
      if (repPn === null && l.part_number) repPn = l.part_number;
      if (new Date(l.collected_at) > new Date(collectedAt)) collectedAt = l.collected_at;
      for (const k of SPEC_KEYS) {
        if (String((l as Record<string, unknown>)[k] ?? '') !== String((head as Record<string, unknown>)[k] ?? '')) mixed = true;
      }
    }

    const base = {
      key,
      part_number: repPn ? groupPartLabel(key, repPn, lots) : repPn,
      part_numbers: groupPartNumbers(lots),
      short_codes: head.category === 'RAM' ? shortCodesOf(lots) : [],
      category: head.category, brand: head.brand, capacity: head.capacity,
      generation: head.generation, type: head.type, classification: head.classification,
      rank: head.rank, speed: head.speed, interface: head.interface,
      form_factor: head.form_factor, description: head.description,
      item_type: head.item_type, rpm: head.rpm,
      mixed_spec: isSingleton ? false : mixed,
      qty,
      qty_in_transit: inTransit, qty_in_stock: inStock, qty_reviewing: reviewing, qty_held: held,
      lot_count: lots.length,
      po_count: new Set(lots.map((l) => l.order_id)).size,
      sell_price: head.sell_price,
      warehouses: [...whs],
      transit_to: [...transitTo],
      created_at: head.created_at,
      collected_at: collectedAt,
      submitters: [...submitters],
      lines: lots.map((l) => ({
        id: l.id, order_id: l.order_id, po_line_no: l.po_line_no, created_at: l.created_at,
        collected_at: l.collected_at,
        user_name: l.user_name, user_initials: l.user_initials,
        sell_price: l.sell_price, condition: l.condition, health: l.health,
        serial_number: l.serial_number, part_number: l.part_number, short_code: shortCodeOf(l),
        warehouse_id: l.warehouse_id, warehouse_short: l.warehouse_short,
        qty: l.qty, status: l.status, image_url: l.image_url,
        ...(seesHeld ? { committed_qty: l.committed_qty } : {}),
        // The lot's own spec, not the head's: a part number such as "Mixed"
        // groups unrelated modules, and a lot picked from the group goes onto
        // a sell order or transfer under the label built from these.
        brand: l.brand, capacity: l.capacity, generation: l.generation, type: l.type,
        classification: l.classification, rank: l.rank, speed: l.speed,
        interface: l.interface, form_factor: l.form_factor, description: l.description,
        item_type: l.item_type, rpm: l.rpm,
        ...(costs ? { unit_cost: l.unit_cost } : {}),
      })),
    };

    if (!costs) return base;
    return {
      ...base,
      unit_cost_min: costMin === Infinity ? 0 : costMin,
      unit_cost_max: costMax === -Infinity ? 0 : costMax,
      unit_cost_avg: qty > 0 ? costWeighted / qty : 0,
    };
  });

  // Same order as the workbook — category, then brand, capacity, speed — so the
  // grouped table and an export of the same stock read alike. Unsorted, it is
  // applied after the cap, which stays recency-based (see the flat list above
  // for why); under a column sort it is what ties fall back to.
  const sheetOrdered = sortSheetRows(built, (p) => ({
    category: p.category,
    specs: p as unknown as Record<string, unknown>,
    label: invLabel(p as unknown as Record<string, unknown>),
  }));
  const products = sortCol
    ? sortProductGroups(sheetOrdered, sortCol, sortDir).slice(0, GROUP_CAP)
    : sheetOrdered;

  // Warehouse pill counts: drop-self warehouse facet — every warehouse shows
  // its count assuming the warehouse filter is cleared, with all attribute
  // filters still applied. `total` is the "All warehouses" pill count under
  // the same attribute filters.
  const warehouseProducts: Record<string, number> = {};
  const warehouseInbound: Record<string, number> = {};
  let totalProducts = 0;
  for (const key of order) {
    const lots = groups.get(key)!.filter((l) => lotMatchesAttr(l, null));
    if (!lots.length) continue;
    totalProducts += 1;
    const whs = new Set<string>();
    const inbound = new Set<string>();
    for (const l of lots) {
      if (!l.warehouse_id) continue;
      (l.status === 'In Transit' ? inbound : whs).add(l.warehouse_id);
    }
    for (const w of whs) warehouseProducts[w] = (warehouseProducts[w] ?? 0) + 1;
    for (const w of inbound) warehouseInbound[w] = (warehouseInbound[w] ?? 0) + 1;
  }

  // Each lot's eBay links, for the lots on this page only, in one query.
  const ebayLinks = seesEbay
    ? await ebayLinksByLine(sql, products.flatMap(p => p.lines.map(l => l.id)))
    : null;
  const listed = ebayLinks
    ? products.map(p => ({ ...p, lines: p.lines.map(l => ({ ...l, ebay: ebayLinks.get(l.id.toLowerCase()) })) }))
    : products;
  return c.json({
    products: whole && !costs
      ? listed.map(({ sell_price: _sp, ...p }) => ({ ...p, lines: p.lines.map(({ sell_price: _lsp, ...l }) => l) }))
      : listed,
    facets,
    warehouse_counts: warehouseProducts,
    warehouse_in_transit: warehouseInbound,
    total: totalProducts,
    ...(whole ? { sellable_ids: sellableIds } : {}),
  });
});

// Single inventory line + its audit log.
inventory.get('/:id', async (c) => {
  const u = c.var.user;
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) return c.json({ error: 'Not found' }, 404);
  const sql = getDb(c.env);

  const row = (await sql`
    SELECT l.*, l.unit_cost::float AS unit_cost, l.sell_price::float AS sell_price,
           o.id AS order_id, o.user_id,
           -- The editor locks qty/unit cost on this, which PATCH refuses past
           -- review.
           o.lifecycle = ANY(${REVIEWED_LIFECYCLES}::text[]) AS order_closed_book,
           COALESCE(l.warehouse_id, o.warehouse_id) AS warehouse_id,
           u.name AS user_name, u.initials AS user_initials,
           w.short AS warehouse_short, w.region AS warehouse_region
    FROM order_lines l
    JOIN orders o ON o.id = l.order_id
    JOIN users  u ON u.id = o.user_id
    LEFT JOIN warehouses w ON w.id = COALESCE(l.warehouse_id, o.warehouse_id)
    WHERE l.id = ${id} LIMIT 1
  `)[0];
  if (!row) return c.json({ error: 'Not found' }, 404);
  const whole = seesStock(u);
  if (!whole && row.user_id !== u.id) return c.json({ error: 'Forbidden' }, 403);
  row.short_code = shortCodeOf(row);
  // A lot held for a shipped sale keeps its qty and cost as well (PATCH
  // refuses them). Its own flag: the PO sits at Reviewing, so the closed
  // book's "move it back to Reviewing" would be no advice.
  const holders = (await heldLines(sql, [id])).get(id.toLowerCase());
  row.line_held = holders !== undefined;

  const events = await sql`
    SELECT e.id, e.kind, ${eventDetailCol(sql, u)} AS detail, e.created_at,
           u.name AS actor_name, u.initials AS actor_initials
    FROM inventory_events e
    LEFT JOIN users u ON u.id = e.actor_id
    WHERE e.order_line_id = ${id} AND ${eventsFrag(sql, u)}
    ORDER BY e.created_at DESC
  `;

  // Purchasers MUST NOT see cost or profit fields (PRD §6.8).
  if (!whole) {
    const r = row as Record<string, unknown>;
    delete r.unit_cost;
    delete r.profit;
    delete r.margin;
    return c.json({ item: r, events });
  }
  if (!seesCosts(u)) {
    delete row.unit_cost;
    delete row.sell_price;
  }
  if (!canRead(u, 'transfers.view')) delete row.transfer_order_id;
  // That a sell order or an eBay listing holds the lot is that area's to say,
  // and "not held" takes both keys.
  const seesSales = canRead(u, 'sellorders.view');
  const seesEbay = canRead(u, 'ebay.view');
  const heldInView = (seesSales && !!holders?.sellOrderIds.length) || (seesEbay && !!holders?.ebayListingIds.length);
  if (!heldInView && !(seesSales && seesEbay)) delete row.line_held;
  return c.json({ item: row, events });
});

// Sell orders that reference this inventory line as a source.
// Used by the "Linked sell orders" card on the inventory-edit page. It shows
// sell orders, so it takes their key too, the line's owner included.
inventory.get('/:id/sell-orders', requireAccess('inventory.view'), requireAccess('sellorders.view'), async (c) => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) return c.json({ error: 'Not found' }, 404);
  const sql = getDb(c.env);

  const line = (await sql`SELECT 1 FROM order_lines WHERE id = ${id} LIMIT 1`)[0];
  if (!line) return c.json({ error: 'Not found' }, 404);

  const rows = await sql`
    SELECT so.id, so.status, so.created_at,
           c.name AS customer_name,
           sol.qty, sol.unit_price::float AS unit_price
    FROM sell_order_lines sol
    JOIN sell_orders so ON so.id = sol.sell_order_id
    LEFT JOIN customers c ON c.id = so.customer_id
    WHERE sol.inventory_id = ${id}
    ORDER BY so.created_at DESC
  `;
  return c.json({ items: rows });
});

// eBay listings made from this lot, for the same page's "On eBay" card.
inventory.get('/:id/ebay-listings', requireAccess('inventory.view'), requireAccess('ebay.view'), async (c) => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) return c.json({ error: 'Not found' }, 404);
  const sql = getDb(c.env);
  const line = (await sql`SELECT 1 FROM order_lines WHERE id = ${id} LIMIT 1`)[0];
  if (!line) return c.json({ error: 'Not found' }, 404);
  return c.json({ items: await lotListings(sql, id) });
});

// Edit a line + write an audit event for every change.
inventory.patch('/:id', async (c) => {
  const u = c.var.user;
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) return c.json({ error: 'Not found' }, 404);
  const sql = getDb(c.env);
  const body = (await c.req.json().catch(() => null)) as
    | {
        status?: string;
        sellPrice?: number;
        unitCost?: number;
        qty?: number;
        condition?: string;
        partNumber?: string;
        chipNumber?: string | null;
        health?: number | null;
        rpm?: number | null;
        brand?: string | null;
        capacity?: string | null;
        generation?: string | null;
        type?: string | null;
        classification?: string | null;
        rank?: string | null;
        speed?: string | null;
        interface?: string | null;
        formFactor?: string | null;
        description?: string | null;
      }
    | null;
  if (!body) return c.json({ error: 'invalid body' }, 400);
  // Was the key present at all? `undefined` means "leave alone"; an explicit
  // null or '' means "clear it".
  const has = (f: string) => ((body as Record<string, unknown>)[f] !== undefined ? 1 : 0);
  // The same field rules as the PO editor (lib/orderInput.ts), as 400s
  // before the database, where qty=0 or a negative price is a CHECK failure.
  const inputErr = validateLineInput(body as Record<string, unknown>, 'patch');
  if (inputErr) return c.json({ error: inputErr }, 400);
  // Line status is the inventory vocabulary, not the PO stage list: a stage
  // label written here would drop the line out of every stock bucket.
  if (body.status !== undefined && !LINE_STATUSES.has(body.status)) {
    return c.json({ error: 'status must be one of ' + [...LINE_STATUSES].join(', ') }, 400);
  }

  // Permission probe, for the cheap answer; the owner is read again under
  // the order lock below, because a hand-off (changeOrderOwnerTx) does move a
  // PO between purchasers while an edit is in flight.
  const probe = (await sql<{ user_id: string }[]>`
    SELECT o.user_id FROM order_lines ol
    JOIN orders o ON o.id = ol.order_id
    WHERE ol.id = ${id} LIMIT 1
  `)[0];
  if (!probe) return c.json({ error: 'Not found' }, 404);
  if (u.role !== 'manager' && probe.user_id !== u.id) {
    return c.json({ error: 'Forbidden' }, 403);
  }
  // unit_cost feeds commission/profit math ((unit_price - unit_cost) * qty) —
  // letting an owner rewrite it on their own lines, including already-sold
  // ones, would let them inflate their own commission retroactively.
  if (u.role !== 'manager' &&
      (body.status !== undefined || body.sellPrice !== undefined || body.unitCost !== undefined)) {
    return c.json({ error: 'Only managers can change status, sell price or unit cost' }, 403);
  }

  // The snapshot read, the open-sell-order check and the UPDATE all run in
  // one transaction with the order_lines row locked FOR UPDATE. Previously
  // the snapshot + the sell-order check happened on the pool, then the
  // UPDATE on a separate connection — a concurrent sell-order POST could
  // attach an open order to the line between the check and the UPDATE and
  // we'd silently change qty/status out from under the deal.
  type Outcome =
    | { kind: 'notFound' }
    | { kind: 'forbidden' }
    | { kind: 'committed'; committed: number }
    | { kind: 'doneLocked' }
    | { kind: 'heldLocked' }
    | { kind: 'soldQty' }
    | { kind: 'archived' }
    | { kind: 'specConflict'; error: string }
    | { kind: 'revertCommitted'; lineIds: string[] }
    | { kind: 'revertTransfer'; lineIds: string[] }
    | { kind: 'ok'; before: Record<string, unknown> };
  // Thrown, not returned, once the UPDATE has run: returning would commit it.
  class Refused extends Error {
    constructor(readonly outcome: Outcome) { super(outcome.kind); }
  }
  const outcome: Outcome = await sql.begin(async (tx): Promise<Outcome> => {
    // Order before line (services/orderLocks.ts): a goods edit below rewrites
    // orders.total_cost, and taking that row after the line deadlocks
    // against PO PATCH, which holds the order and waits on the line.
    await lockOrdersForLinesTx(tx, [id]);
    const owner = (await tx<{ user_id: string }[]>`
      SELECT o.user_id FROM order_lines ol JOIN orders o ON o.id = ol.order_id
      WHERE ol.id = ${id} LIMIT 1
    `)[0];
    if (!owner) return { kind: 'notFound' };
    if (u.role !== 'manager' && owner.user_id !== u.id) return { kind: 'forbidden' };
    // A purchaser's goods edit may send the PO back to Draft below, which locks
    // every line; take them all now, in id order, rather than this one first.
    if (u.role !== 'manager' && (body.qty !== undefined || body.unitCost !== undefined)) {
      await tx`
        SELECT id FROM order_lines
        WHERE order_id = (SELECT order_id FROM order_lines WHERE id = ${id})
        ORDER BY id FOR UPDATE`;
    }
    const before = (await tx<Record<string, unknown>[]>`
      SELECT * FROM order_lines WHERE id = ${id} LIMIT 1 FOR UPDATE
    `)[0];
    if (!before) return { kind: 'notFound' };
    const orderId = before.order_id as string;
    const [parent] = await tx<{ lifecycle: string; archived_at: Date | null }[]>`
      SELECT lifecycle, archived_at FROM orders WHERE id = ${orderId} LIMIT 1
    `;
    // The PO is archived: its stock lines sit at 'Archived' and their status
    // is the archive's to restore, and a Sold line on it must not be walked
    // back into stock behind the archive either. Keyed on the order, not the
    // line status, for exactly that second case. Unarchive the PO to edit it.
    if (parent?.archived_at) return { kind: 'archived' };

    // Units a committed sell order names are spoken for. A status change
    // would pull the whole line out from under that deal, so it waits until
    // nothing is committed. A qty change only has to leave the committed
    // units in place: 30 of 100 on an order still lets the count go to 40,
    // not to 20. A line on a mere Draft stays editable — the draft is a
    // proposal, re-validated when it is promoted. Run under the row lock so a
    // concurrent promotion can't slip a claim in between.
    if (body.qty !== undefined || body.status !== undefined) {
      const committed = (await committedClaimsByLine(tx, [id])).get(id.toLowerCase())?.qty ?? 0;
      const statusMoves = body.status !== undefined && body.status !== before.status;
      if (committed > 0 && (statusMoves || (body.qty !== undefined && body.qty < committed))) {
        return { kind: 'committed', committed };
      }
    }

    // A Sold lot's qty is the size of its last sale, not stock: a new one
    // would rewrite what the PO bought, its goods total and the commission.
    if (body.qty !== undefined && before.status === 'Sold' && Number(body.qty) !== Number(before.qty)) {
      return { kind: 'soldQty' };
    }

    // Found units were never bought: a cost on them would enter the PO's
    // goods total without anyone having paid it.
    if (before.found_of && body.unitCost !== undefined && Number(body.unitCost) !== 0) {
      return { kind: 'specConflict', error: 'found units cost $0; their unit cost cannot change' };
    }
    const touchesGoods = body.qty !== undefined || body.unitCost !== undefined;

    // A Done PO's costs are closed-book, and PATCH /api/orders refuses exactly
    // this edit with 409 — reaching the same line through the inventory editor
    // rewrote the header total anyway. Status, sell price and the spec fields
    // stay editable: that is the ordinary post-Done inventory workflow, and
    // none of them feed the goods total.
    if (touchesGoods && parent && isClosedBook(parent.lifecycle)) return { kind: 'doneLocked' };
    // A lot a move back to Reviewing left at Done for a shipped sale keeps
    // the closed book it had: the PO page shows it view-only, and this is the
    // same lot one click away.
    if (touchesGoods && (await heldLines(tx, [id])).size > 0) return { kind: 'heldLocked' };
    // Judged against the locked row: the stored specs are only read here.
    const spec = mergedSpec(before, body as Record<string, unknown>);
    const specErr = specConflicts(before.category as string, spec.merged, spec.changed);
    if (specErr) return { kind: 'specConflict', error: specErr };

    // The mirror verdict has to be taken before qty/unit_cost move — afterwards
    // a stale mirror and a real negotiated price are indistinguishable and the
    // column pins itself against the lines forever.
    const goodsFollowsLines = touchesGoods ? await goodsTotalIsMirror(tx, orderId) : false;

    // The brand decides the chip's cut, and this editor sends only what
    // moved: a lot turned Micron re-cuts the marking it already holds.
    const chipBefore = before.chip_number == null ? null : String(before.chip_number);
    const brandMoved = has('brand') === 1 && specVal(body.brand) !== (before.brand ?? null);
    const brandAfter = has('brand') ? specVal(body.brand) : specVal(before.brand as string | null);
    const chipAfter = has('chipNumber')
      ? chipMarkingCanon(body.chipNumber ?? '', brandAfter) || null
      : brandMoved && chipBefore !== null
        ? chipMarkingCanon(chipBefore, brandAfter) || null
        : undefined;

    await tx`
      UPDATE order_lines SET
        status      = COALESCE(${body.status ?? null}, status),
        -- Sentinel rather than COALESCE: 0 means "unprice this line" (the same
        -- rule the PO drawer writes by), and a bare COALESCE would read it as
        -- "no change" and silently keep the old price. See shared/sellPrice.
        sell_price  = CASE WHEN ${body.sellPrice !== undefined ? 1 : 0}::int = 1
                           THEN ${normSellPrice(body.sellPrice)} ELSE sell_price END,
        unit_cost   = COALESCE(${body.unitCost ?? null}, unit_cost),
        qty         = COALESCE(${body.qty ?? null}, qty),
        -- A partly sold line keeps what was bought in qty_purchased; a recount
        -- moves both by the same amount, so the units already sold stay sold.
        -- Nothing of it sold: the two agree, and qty_purchased goes back to NULL.
        qty_purchased = CASE WHEN qty_purchased IS NULL OR ${body.qty ?? null}::int IS NULL
                             THEN qty_purchased
                             WHEN qty_purchased <= qty THEN NULL
                             ELSE qty_purchased + (${body.qty ?? null}::int - qty) END,
        condition   = COALESCE(${body.condition ?? null}, condition),
        part_number = COALESCE(${body.partNumber ?? null}, part_number),
        -- Sentinel, not COALESCE: both became editable dropdowns whose blank
        -- option sends null meaning "clear this", and COALESCE reads null as
        -- "no change" — so the save reported success and the value snapped
        -- back, while the audit loop below logged a change that never landed.
        health      = CASE WHEN ${has('health')}::int = 1 THEN ${body.health ?? null} ELSE health END,
        rpm         = CASE WHEN ${has('rpm')}::int = 1    THEN ${body.rpm ?? null}    ELSE rpm END,
        -- Spec columns take the sell_price sentinel, not COALESCE: a blanked
        -- dropdown has to be able to clear the column, and COALESCE would read
        -- that as "no change". specVal folds '' into NULL — an empty string is
        -- not the same as NULL to the brand facet or the top-brands rollup,
        -- which would gain a ghost value.
        brand          = CASE WHEN ${has('brand')}::int = 1          THEN ${specVal(body.brand)}          ELSE brand END,
        capacity       = CASE WHEN ${has('capacity')}::int = 1       THEN ${specVal(body.capacity)}       ELSE capacity END,
        generation     = CASE WHEN ${has('generation')}::int = 1     THEN ${specVal(body.generation)}     ELSE generation END,
        type           = CASE WHEN ${has('type')}::int = 1           THEN ${specVal(body.type)}           ELSE type END,
        classification = CASE WHEN ${has('classification')}::int = 1 THEN ${specVal(body.classification)} ELSE classification END,
        rank           = CASE WHEN ${has('rank')}::int = 1           THEN ${specVal(body.rank)}           ELSE rank END,
        speed          = CASE WHEN ${has('speed')}::int = 1          THEN ${specVal(body.speed)}          ELSE speed END,
        interface      = CASE WHEN ${has('interface')}::int = 1      THEN ${specVal(body.interface)}      ELSE interface END,
        form_factor    = CASE WHEN ${has('formFactor')}::int = 1     THEN ${specVal(body.formFactor)}     ELSE form_factor END,
        description    = CASE WHEN ${has('description')}::int = 1    THEN ${specVal(body.description)}    ELSE description END,
        chip_number    = CASE WHEN ${chipAfter !== undefined ? 1 : 0}::int = 1 THEN ${chipAfter ?? null} ELSE chip_number END
      WHERE id = ${id}
    `;
    // Several columns above COALESCE a null to "no change", so the body is not
    // what landed; the audit below and the purchaser revert both diff this row.
    const [after] = await tx<Record<string, unknown>[]>`SELECT * FROM order_lines WHERE id = ${id}`;
    // A purchaser's qty or cost edit sends a submitted order back to Draft, as
    // the PO PATCH does: those are what the review checked. Spec, status and
    // sell price stay the inventory page's ordinary edits, and past review the
    // goods are closed-book for everyone (doneLocked above). Judged on what
    // landed, so an echoed value is no edit.
    if (u.role !== 'manager' && touchesGoods && parent && parent.lifecycle !== 'draft') {
      const changes = diff(before, after!, GOODS_FIELDS);
      if (changes.length) {
        const reverted = await revertOrderToDraftTx(tx, orderId, u, parent.lifecycle);
        if (reverted.kind === 'committedLines') {
          throw new Refused({ kind: 'revertCommitted', lineIds: reverted.offendingLineIds });
        }
        if (reverted.kind === 'transferClaimed') {
          throw new Refused({ kind: 'revertTransfer', lineIds: reverted.offendingLineIds });
        }
        await writeOrderEvent(tx, orderId, u.id, 'reverted', {
          from: reverted.from,
          to: 'draft',
          fields: [],
          lines: {
            added: [],
            removed: [],
            edited: [{ lineId: id, no: after!.product_no, partNumber: after!.part_number ?? null, changes }],
          },
        });
      }
    }
    // One event per changed field — keeps the timeline easy to skim.
    for (const f of PATCH_AUDIT_FIELDS) {
      if ((body as Record<string, unknown>)[f] === undefined) continue;
      // Compare and record what actually landed in the column, not what the
      // client sent: a null the UPDATE COALESCEd away, a sell price of 0 that
      // stored NULL, or '12.5' against a stored '12.50' is no edit.
      const newVal = after![PATCH_AUDIT_COL[f]];
      const oldVal = before[PATCH_AUDIT_COL[f]];
      if (String(oldVal) === String(newVal)) continue;
      const kind = f === 'status' ? 'status' : f === 'sellPrice' ? 'priced' : 'edited';
      const fromStr = oldVal == null ? null : String(oldVal);
      const toStr   = newVal == null ? null : String(newVal);
      await tx`
        INSERT INTO inventory_events (order_line_id, actor_id, kind, detail)
        VALUES (${id}, ${u.id}, ${kind}, ${tx.json({ field: f, from: fromStr, to: toStr })})
      `;
    }
    if (chipAfter !== undefined && chipAfter !== chipBefore) {
      await tx`
        INSERT INTO inventory_events (order_line_id, actor_id, kind, detail)
        VALUES (${id}, ${u.id}, 'edited', ${tx.json({ field: 'chipNumber', from: chipBefore, to: chipAfter })})
      `;
    }
    if (touchesGoods) await syncOrderGoodsTotal(tx, orderId, goodsFollowsLines);
    return { kind: 'ok', before };
  }).catch((e: unknown) => {
    if (e instanceof Refused) return e.outcome;
    throw e;
  });

  if (outcome.kind === 'notFound') return c.json({ error: 'Not found' }, 404);
  if (outcome.kind === 'forbidden') return c.json({ error: 'Forbidden' }, 403);
  if (outcome.kind === 'revertCommitted') {
    return c.json({
      error: 'Products in this order are on open sell orders — a manager has to make this change.',
      offendingLineIds: outcome.lineIds,
    }, 409);
  }
  if (outcome.kind === 'revertTransfer') {
    return c.json({
      error: 'Products in this order are out on an open transfer order. Receive or discard that transfer before editing it.',
      offendingLineIds: outcome.lineIds,
    }, 409);
  }
  if (outcome.kind === 'committed') {
    return c.json({
      error: `${outcome.committed} units of this lot are committed to an open sell order: `
        + 'its status cannot change, and its qty cannot drop below that, until the order is closed or the line unlinked',
      committedQty: outcome.committed,
    }, 409);
  }
  if (outcome.kind === 'doneLocked') {
    return c.json({ error: 'the purchase order is past review; move it back to Reviewing before changing qty or unit cost' }, 409);
  }
  if (outcome.kind === 'heldLocked') {
    return c.json({ error: 'this lot is on a shipped sell order; its qty and unit cost stay as reviewed until that order is Done or Closed' }, 409);
  }
  if (outcome.kind === 'soldQty') {
    return c.json({ error: 'this lot is sold out; its qty is the size of its last sale and cannot change' }, 409);
  }
  if (outcome.kind === 'archived') {
    return c.json({ error: 'the purchase order is archived; unarchive it before editing its products' }, 409);
  }
  if (outcome.kind === 'specConflict') return c.json({ error: outcome.error }, 400);
  const before = outcome.before;

  // Margin guard rails (PRD §10): warn the manager — and drop a notification —
  // when a sell price puts the line below cost or below the 15% margin floor.
  // Computed against either the newly submitted unitCost or the row-as-loaded
  // value, so a price-only edit still uses the correct cost basis.
  // Nothing to warn about when the edit CLEARS the price: an unpriced line is
  // not a line sold below cost.
  const warnings: string[] = [];
  const pricedTo = normSellPrice(body.sellPrice);
  if (pricedTo !== null) {
    const cost = Number(body.unitCost ?? before.unit_cost);
    const sp = pricedTo;
    if (sp < cost) warnings.push('sub_cost_sell');
    const margin = sp > 0 ? ((sp - cost) / sp) : 0;
    const floor = await getWorkspaceSetting(sql, 'low_margin_floor', 0.15);
    if (margin < floor) {
      warnings.push('low_margin');
      await sql.begin(async (tx) => {
        await notify(tx, {
          userId: u.id,
          kind: 'low_margin',
          tone: 'warn',
          icon: 'alert',
          title: `Low margin on ${before.part_number ?? 'a product'}`,
          body: `Sell ${sp} vs cost ${cost} → ${(margin * 100).toFixed(1)}% margin`,
        });
      });
    }
  }
  return c.json({ ok: true, warnings });
});

// Found stock: units on the shelf the lot didn't account for, usually a box
// undercounted at review. They go into a $0 sibling lot of the same product,
// never into the lot itself: one lot has one unit cost, and raising its qty
// would book units nobody paid for into the PO's goods total and the
// purchaser's commission. That is also why this skips the closed-book check
// the PATCH above enforces — nothing the PO paid moves.
inventory.post('/:id/found', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) return c.json({ error: 'Not found' }, 404);
  const body = (await c.req.json().catch(() => null)) as {
    qty?: unknown; note?: unknown; sellOrderId?: unknown; knownFree?: unknown;
  } | null;
  if (!body) return c.json({ error: 'invalid body' }, 400);
  const qty = body.qty;
  if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > 100000) {
    return c.json({ error: 'qty must be a whole number of at least 1' }, 400);
  }
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (!note) return c.json({ error: 'note is required: say why these units were found' }, 400);
  if (note.length > 200) return c.json({ error: 'note must be ≤200 characters' }, 400);
  const sellOrderId = typeof body.sellOrderId === 'string' && body.sellOrderId.trim()
    ? body.sellOrderId.trim() : null;
  // The free found units the page already shows. A different number here means
  // it is asking again for units it has not heard were added: the answer was
  // lost, the page was reloaded before its order was saved, or another tab did
  // it. Left out by the lot editor and by older pages, which aren't checked.
  const knownFree = body.knownFree;
  if (knownFree !== undefined && (typeof knownFree !== 'number' || !Number.isInteger(knownFree) || knownFree < 0)) {
    return c.json({ error: 'knownFree must be a whole number' }, 400);
  }

  const sql = getDb(c.env);
  type Outcome =
    | { kind: 'notFound' }
    | { kind: 'archived' }
    | { kind: 'notStock'; status: string }
    | { kind: 'soNotFound' }
    | { kind: 'soClosed'; status: string }
    | { kind: 'changed'; foundLots: FoundLot[] }
    | { kind: 'ok'; foundId: string; sourceId: string; ref: string; foundLots: FoundLot[] };
  // Lock order is orderLocks.ts's: the PO, then the sell order, then the
  // source lot and its found lots sorted by id. Taking the sell order after a
  // line deadlocked against its save, which locks the header first.
  const outcome: Outcome = await sql.begin(async (tx): Promise<Outcome> => {
    await lockOrdersForLinesTx(tx, [id]);
    const picked = (await tx<{ id: string; found_of: string | null }[]>`
      SELECT id, found_of FROM order_lines WHERE id = ${id}
    `)[0];
    if (!picked) return { kind: 'notFound' };
    // Found again on a found lot: it is still the original lot's product.
    const sourceId = picked.found_of ?? picked.id;

    let so: { status: string } | undefined;
    if (sellOrderId) {
      [so] = await tx<{ status: string; archived_at: Date | null }[]>`
        SELECT status, archived_at FROM sell_orders WHERE id = ${sellOrderId} FOR NO KEY UPDATE
      `;
      if (!so) return { kind: 'soNotFound' };
      if (!openSellStatuses().includes(so.status)) return { kind: 'soClosed', status: so.status };
    }

    await tx`
      SELECT id FROM order_lines WHERE id = ${sourceId} OR found_of = ${sourceId}
      ORDER BY id FOR UPDATE
    `;
    const src = (await tx<Record<string, unknown>[]>`
      SELECT * FROM order_lines WHERE id = ${sourceId}
    `)[0];
    if (!src) return { kind: 'notFound' };
    const [po] = await tx<{ lifecycle: string; archived_at: Date | null }[]>`
      SELECT lifecycle, archived_at FROM orders WHERE id = ${src.order_id as string}
    `;
    if (!po || po.archived_at) return { kind: 'archived' };
    // A sold-out lot can still turn out to have had more; the found units
    // take the stage's stock status, not Sold.
    const status = LINE_STATUS_FOR_LIFECYCLE[po.lifecycle] ?? (src.status as string);
    if (!isSellableLineStatus(status)) return { kind: 'notStock', status };
    const lotsNow = async () => (await foundLotsByLine(tx, [sourceId], sellOrderId)).get(sourceId) ?? [];
    if (knownFree !== undefined) {
      const lots = await lotsNow();
      if (foundFree(lots) !== knownFree) return { kind: 'changed', foundLots: lots };
    }

    // One found lot per source lot where it stands; a lot already moved off
    // on a transfer is somewhere else and gets its own. Only one already at
    // the stage's status takes more: a Sold lot's qty is its last sale, so
    // adding to it would revive those units, and a Done lot on a Reviewing PO
    // is held by a sell order and must not drop back to Reviewing.
    const existing = (await tx<{ id: string }[]>`
      SELECT id FROM order_lines
      WHERE found_of = ${sourceId} AND transfer_order_id IS NULL
        AND warehouse_id IS NOT DISTINCT FROM ${(src.warehouse_id as string | null) ?? null}
        AND status = ${status}
      ORDER BY created_at LIMIT 1
    `)[0];
    let foundId: string;
    if (existing) {
      foundId = existing.id;
      // A sale has parted qty from qty_purchased; the find adds to both, or a
      // later partial transfer would take qty_purchased to 0 or below.
      await tx`
        UPDATE order_lines
           SET qty = qty + ${qty},
               qty_purchased = CASE WHEN qty_purchased IS NULL THEN NULL ELSE qty_purchased + ${qty} END,
               found_note = ${note}
        WHERE id = ${foundId}
      `;
    } else {
      // Names the source's # (as a partial transfer's clone does): the same
      // product, and 0169's numbering trigger stays out of this transaction.
      const [ins] = await tx<{ id: string }[]>`
        INSERT INTO order_lines (
          order_id, category, brand, capacity, generation, type, classification, rank, speed,
          interface, form_factor, description, item_type, part_number, chip_number, condition,
          qty, unit_cost, sell_price, status,
          scan_image_id, scan_confidence, position, product_no,
          health, rpm, warehouse_id, found_of, found_note
        )
        VALUES (
          ${src.order_id as string}, ${src.category as string}, ${src.brand as string | null},
          ${src.capacity as string | null}, ${src.generation as string | null}, ${src.type as string | null},
          ${src.classification as string | null}, ${src.rank as string | null}, ${src.speed as string | null},
          ${src.interface as string | null}, ${src.form_factor as string | null}, ${src.description as string | null},
          ${src.item_type as string | null}, ${src.part_number as string | null}, ${src.chip_number as string | null},
          ${src.condition as string | null},
          ${qty}, 0, ${src.sell_price as string | null}, ${status},
          ${src.scan_image_id as string | null}, ${src.scan_confidence as number | null},
          ${src.position as number}, ${src.product_no as number},
          ${src.health as number | null}, ${src.rpm as number | null}, ${src.warehouse_id as string | null},
          ${sourceId}, ${note}
        )
        RETURNING id
      `;
      foundId = ins.id;
    }
    const ref = `${src.order_id as string} #${src.product_no as number}`;
    const detail = { qty, note, sourceLine: sourceId, foundLine: foundId, ...(sellOrderId ? { sellOrder: sellOrderId } : {}) };
    await tx`
      INSERT INTO inventory_events (order_line_id, actor_id, kind, detail)
      VALUES (${foundId}, ${u.id}, 'found', ${tx.json(detail)})
    `;
    if (foundId !== sourceId) {
      await tx`
        INSERT INTO inventory_events (order_line_id, actor_id, kind, detail)
        VALUES (${sourceId}, ${u.id}, 'found', ${tx.json(detail)})
      `;
    }
    await writeOrderEvent(tx, src.order_id as string, u.id, 'line_found', {
      lineId: sourceId, foundLineId: foundId, no: src.product_no,
      partNumber: src.part_number ?? null, qty, note,
      ...(sellOrderId ? { sellOrder: sellOrderId } : {}),
    });
    if (sellOrderId) {
      await writeSellOrderEvent(tx, sellOrderId, u.id, 'stock_found', {
        lot: ref, lineId: foundId, sourceLineId: sourceId,
        partNumber: src.part_number ?? null, qty, note,
      });
    }
    return { kind: 'ok', foundId, sourceId, ref, foundLots: await lotsNow() };
  });

  if (outcome.kind === 'notFound') return c.json({ error: 'Not found' }, 404);
  if (outcome.kind === 'archived') {
    return c.json({ error: 'the purchase order is archived; unarchive it before adding found units' }, 409);
  }
  if (outcome.kind === 'notStock') {
    return c.json({ error: `the purchase order's lots are ${outcome.status}, not stock yet` }, 409);
  }
  if (outcome.kind === 'soNotFound') return c.json({ error: 'sell order not found' }, 404);
  if (outcome.kind === 'soClosed') {
    return c.json({ error: `the sell order is ${outcome.status}; found units can only go on an open order` }, 409);
  }
  if (outcome.kind === 'changed') {
    return c.json({
      error: 'found units were already added for this product',
      code: 'found_changed', foundLots: outcome.foundLots,
    }, 409);
  }
  return c.json({
    ok: true, foundLineId: outcome.foundId, sourceLineId: outcome.sourceId, ref: outcome.ref,
    // What the sell order may grow its found line to: a reused lot can already
    // be partly claimed.
    foundFree: outcome.foundLots.find(l => l.inventoryId === outcome.foundId)?.free ?? 0,
    foundLots: outcome.foundLots,
  });
});

// Bulk warehouse-to-warehouse transfer.
//
// Body: { toWarehouseId, note?, lines: [{ id, qty }, ...] }
//
// Per line, atomically:
//   - Full move  (qty === line.qty): flip the source line's warehouse override
//                  and set status to 'In Transit'. One audit event.
//   - Partial    (qty <  line.qty): decrement source qty; insert a clone under
//                  the same order with qty=N, warehouse override, 'In Transit'.
//                  Two audit events (one per line, cross-referenced).
//
// All lines succeed together — a single validation error rolls everything back.
// Takes Stock as well as Transfers: the lots are picked from the whole list.
inventory.post('/transfer', requireAccess('transfers.view'), requireAccess('inventory.view'), async (c) => {
  const u = c.var.user;

  const body = (await c.req.json().catch(() => null)) as {
    toWarehouseId?: unknown;
    note?: unknown;
    lines?: unknown;
    confirmDrafts?: unknown;
  } | null;
  if (!body) return c.json({ error: 'invalid body' }, 400);
  const confirmDrafts = body.confirmDrafts === true;

  const toWarehouseId = typeof body.toWarehouseId === 'string' ? body.toWarehouseId.trim() : '';
  if (!toWarehouseId) return c.json({ error: 'toWarehouseId is required' }, 400);

  const noteRaw = typeof body.note === 'string' ? body.note.trim() : '';
  if (noteRaw.length > 200) return c.json({ error: 'note must be ≤200 characters' }, 400);
  const note = noteRaw || null;

  if (!Array.isArray(body.lines) || body.lines.length === 0) {
    return c.json({ error: 'lines must be a non-empty array' }, 400);
  }
  type ReqLine = { id: string; qty: number };
  const reqLines: ReqLine[] = [];
  const seen = new Set<string>();
  for (const raw of body.lines) {
    if (!raw || typeof raw !== 'object') {
      return c.json({ error: 'each line must be an object' }, 400);
    }
    const r = raw as { id?: unknown; qty?: unknown };
    if (typeof r.id !== 'string' || !r.id) {
      return c.json({ error: 'each line needs a string id' }, 400);
    }
    if (!UUID_RE.test(r.id)) return c.json({ error: `line ${r.id} is not a valid line id` }, 400);
    if (typeof r.qty !== 'number' || !Number.isInteger(r.qty) || r.qty < 1) {
      return c.json({ error: 'each line qty must be a positive integer' }, 400);
    }
    // The locked source set holds each row once, so a repeated id would come
    // back as "one or more lines not found" — the wrong problem to point at.
    const key = r.id.toLowerCase();
    if (seen.has(key)) return c.json({ error: `line ${r.id} appears more than once` }, 400);
    seen.add(key);
    reqLines.push({ id: key, qty: r.qty });
  }

  const sql = getDb(c.env);

  const dest = (await sql`SELECT id FROM warehouses WHERE id = ${toWarehouseId} LIMIT 1`)[0];
  if (!dest) return c.json({ error: `warehouse "${toWarehouseId}" not found` }, 404);

  type SourceRow = {
    id: string;
    order_id: string;
    category: string;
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
    chip_number: string | null;
    condition: string;
    qty: number;
    unit_cost: string | number;
    sell_price: string | number | null;
    status: string;
    position: number;
    product_no: number;
    health: number | null;
    rpm: number | null;
    scan_image_id: string | null;
    scan_confidence: number | null;
    found_of: string | null;
    found_note: string | null;
    effective_wh: string | null;
    archived_at: Date | null;
  };

  const ids = reqLines.map((r) => r.id);

  type ResultLine = { sourceId: string; destId: string; qty: number };
  type Outcome =
    | { kind: 'missing' }
    | { kind: 'lineNotFound'; id: string }
    | { kind: 'notSellable'; ref: string; status: string }
    | { kind: 'archived'; ref: string }
    | { kind: 'overQty'; ref: string; have: number }
    | { kind: 'committed'; ref: string; free: number }
    | { kind: 'alreadyThere'; ref: string }
    | { kind: 'needsConfirm'; drafts: string[] }
    | { kind: 'ok'; transferOrderId: string; result: ResultLine[] };

  // Source read, validation and writes all run in one tx with the source
  // order_lines rows locked FOR UPDATE. Validating a pre-tx snapshot let a
  // concurrent transfer / qty edit / sell-order consumption change the rows
  // before the writes — double-moves or a CHECK(qty>0) 500.
  const outcome: Outcome = await sql.begin(async (tx): Promise<Outcome> => {
    const sources = (await tx`
      SELECT l.id, l.order_id, l.category, l.brand, l.capacity, l.generation, l.type, l.classification,
             l.rank, l.speed, l.interface, l.form_factor, l.description, l.item_type, l.part_number,
             l.chip_number, l.condition, l.qty, l.unit_cost, l.sell_price, l.status, l.position, l.product_no,
             l.health, l.rpm, l.scan_image_id, l.scan_confidence, l.found_of, l.found_note,
             COALESCE(l.warehouse_id, o.warehouse_id) AS effective_wh,
             o.archived_at
      FROM order_lines l
      JOIN orders o ON o.id = l.order_id
      WHERE l.id = ANY(${ids}::uuid[])
      ORDER BY l.id
      FOR UPDATE OF l
    `) as unknown as SourceRow[];

    if (sources.length !== reqLines.length) return { kind: 'missing' };
    const byId = new Map(sources.map((s) => [s.id, s]));

    // Units a committed sell order names are spoken for: moving them would
    // leave the order consuming a line that no longer holds them while the
    // clone carries them back into stock. Read under the row locks above —
    // promotion locks the same rows, so no claim can land in between.
    const committed = await committedClaimsByLine(tx, ids);

    // Validate every line before touching anything. One bad line aborts the
    // whole submission — partial transfers across the batch are confusing.
    for (const r of reqLines) {
      const s = byId.get(r.id);
      if (!s) return { kind: 'lineNotFound', id: r.id };
      // The transfer dialog shows these as they are: name the product the way
      // the PO page does, not by its uuid.
      const ref = `${s.order_id} #${s.product_no}`;
      if (s.status !== 'Reviewing' && s.status !== 'Done') {
        return { kind: 'notSellable', ref, status: s.status };
      }
      if (s.archived_at !== null) return { kind: 'archived', ref };
      if (r.qty > s.qty) return { kind: 'overQty', ref, have: s.qty };
      const free = s.qty - (committed.get(r.id.toLowerCase())?.qty ?? 0);
      if (r.qty > free) return { kind: 'committed', ref, free };
      if (s.effective_wh === toWarehouseId) return { kind: 'alreadyThere', ref };
    }

    // A full move sends the line itself out In Transit, so a Draft (or Packing
    // order) that names it can no longer be promoted until the transfer is
    // received. Nothing is wrong with that, but the manager drafting that sale
    // should not find out at promotion: the drafts are named first, and the
    // move goes ahead once the caller confirms. A partial move leaves the named
    // line where it is.
    if (!confirmDrafts) {
      const fullMoves = reqLines.filter((r) => r.qty === byId.get(r.id)!.qty).map((r) => r.id);
      const drafts = fullMoves.length === 0 ? [] : await tx<{ id: string }[]>`
        SELECT DISTINCT so.id
        FROM sell_order_lines sol
        JOIN sell_orders so ON so.id = sol.sell_order_id
        WHERE sol.inventory_id = ANY(${fullMoves}::uuid[])
          AND so.status = ANY(${proposalSellStatuses()}::text[]) AND so.archived_at IS NULL
          -- Promotion skips a line held at 0, so it is not held up by the move.
          AND sol.qty > 0
        ORDER BY so.id
      `;
      if (drafts.length > 0) return { kind: 'needsConfirm', drafts: drafts.map((d) => d.id) };
    }

    const result: ResultLine[] = [];

    // Single common source if every line shares one effective warehouse,
    // else NULL (mixed-source transfer order). effective_wh may be null.
    const sourceSet = new Set(reqLines.map((r) => byId.get(r.id)!.effective_wh ?? null));
    const fromWarehouse = sourceSet.size === 1 ? ([...sourceSet][0] ?? null) : null;

    // Human-friendly id like TO-1001, allocated atomically (see id-seq.ts).
    const transferOrderId = await nextHumanId(tx, 'TO', 'TO');
    await tx`
      INSERT INTO transfer_orders (id, from_warehouse_id, to_warehouse_id, note, created_by, status)
      VALUES (${transferOrderId}, ${fromWarehouse}, ${toWarehouseId}, ${note}, ${u.id}, 'Pending')
    `;

    for (const r of reqLines) {
      const s = byId.get(r.id)!;
      const fromWh = s.effective_wh ?? '';

      if (r.qty === s.qty) {
        // Full move — flip the override on the existing line.
        await tx`
          UPDATE order_lines
             SET warehouse_id = ${toWarehouseId}, status = 'In Transit',
                 transfer_order_id = ${transferOrderId}
           WHERE id = ${r.id}
        `;
        await tx`
          INSERT INTO inventory_events (order_line_id, actor_id, kind, detail)
          VALUES (${r.id}, ${u.id}, 'transferred',
                  ${tx.json({ from: fromWh, to: toWarehouseId, qty: r.qty, transfer_order_id: transferOrderId, prior_status: s.status, ...(note ? { note } : {}) })})
        `;
        result.push({ sourceId: r.id, destId: r.id, qty: r.qty });
      } else {
        // Partial — decrement source, clone the rest at destination.
        // Source line stays put (not moved) — intentionally NOT stamped with
        // transfer_order_id; only the moved clone belongs to this order.
        // The clone carries away units nothing has sold, so its own qty speaks
        // for what it cost and it needs no qty_purchased of its own — but the
        // source must hand over that share, or the two halves together would
        // claim more than the order ever bought. The clone is the same product
        // in another warehouse, so it carries the source's # — naming it also
        // keeps 0169's numbering trigger, which would lock the order after
        // these lines, out of this lines-first transaction.
        await tx`
          UPDATE order_lines
             SET qty = qty - ${r.qty},
                 qty_purchased = CASE WHEN qty_purchased IS NULL THEN NULL
                                      ELSE qty_purchased - ${r.qty} END
           WHERE id = ${r.id}
        `;
        const inserted = (await tx`
          INSERT INTO order_lines (
            order_id, category, brand, capacity, generation, type, classification, rank, speed,
            interface, form_factor, description, item_type, part_number, chip_number, condition,
            qty, unit_cost, sell_price, status,
            scan_image_id, scan_confidence, position, product_no,
            health, rpm, warehouse_id, transfer_order_id, found_of, found_note
          )
          VALUES (
            ${s.order_id}, ${s.category}, ${s.brand}, ${s.capacity}, ${s.generation}, ${s.type},
            ${s.classification}, ${s.rank}, ${s.speed}, ${s.interface},
            ${s.form_factor}, ${s.description}, ${s.item_type}, ${s.part_number}, ${s.chip_number}, ${s.condition},
            ${r.qty}, ${s.unit_cost}, ${s.sell_price}, 'In Transit',
            ${s.scan_image_id}, ${s.scan_confidence}, ${s.position}, ${s.product_no},
            ${s.health}, ${s.rpm}, ${toWarehouseId}, ${transferOrderId}, ${s.found_of}, ${s.found_note}
          )
          RETURNING id
        `) as unknown as Array<{ id: string }>;
        const destId = inserted[0].id;
        const detail = { from: fromWh, to: toWarehouseId, qty: r.qty, transfer_order_id: transferOrderId, prior_status: s.status, ...(note ? { note } : {}) };
        await tx`
          INSERT INTO inventory_events (order_line_id, actor_id, kind, detail)
          VALUES (${r.id}, ${u.id}, 'transferred', ${tx.json({ ...detail, peer_line_id: destId })})
        `;
        await tx`
          INSERT INTO inventory_events (order_line_id, actor_id, kind, detail)
          VALUES (${destId}, ${u.id}, 'transferred', ${tx.json({ ...detail, peer_line_id: r.id })})
        `;
        result.push({ sourceId: r.id, destId, qty: r.qty });
      }
    }
    return { kind: 'ok', transferOrderId, result };
  });

  if (outcome.kind === 'missing') return c.json({ error: 'one or more lines not found' }, 404);
  if (outcome.kind === 'lineNotFound') return c.json({ error: `line ${outcome.id} not found` }, 404);
  if (outcome.kind === 'notSellable') {
    return c.json({ error: `${outcome.ref} is ${outcome.status}; only Reviewing/Done can be transferred` }, 400);
  }
  if (outcome.kind === 'archived') return c.json({ error: `${outcome.ref} belongs to an archived order` }, 400);
  if (outcome.kind === 'overQty') return c.json({ error: `${outcome.ref} only has ${outcome.have} units` }, 400);
  if (outcome.kind === 'committed') {
    return c.json({
      error: can(u, 'sellorders.view')
        ? `${outcome.ref} has only ${outcome.free} units not committed to a sell order`
        : `${outcome.ref} has only ${outcome.free} units free to move`,
    }, 409);
  }
  if (outcome.kind === 'alreadyThere') return c.json({ error: `${outcome.ref} is already in ${toWarehouseId}` }, 400);
  // Which sell orders those are takes their tab.
  if (outcome.kind === 'needsConfirm' && !can(u, 'sellorders.view')) {
    return c.json({
      error: 'Some of these lots are on draft sell orders. Moving them whole takes them off until the transfer is received. Confirm to move them anyway.',
      needsConfirm: true,
      drafts: [],
    }, 409);
  }
  if (outcome.kind === 'needsConfirm') {
    return c.json({
      error: `Moving these lots whole takes them off draft sell order${outcome.drafts.length === 1 ? '' : 's'} `
        + `${outcome.drafts.join(', ')} until the transfer is received. Confirm to move them anyway.`,
      needsConfirm: true,
      drafts: outcome.drafts,
    }, 409);
  }
  return c.json({ ok: true, transferOrderId: outcome.transferOrderId, lines: outcome.result });
});

// The status each line held before this transfer order took it — what
// receive restores and discard reverts to. The newest of the order's own
// 'transferred' row and any 'reopened' row wins: the PO may have moved the
// line on (Reviewing → Done) while it sat received, and a reopen records that.
// Lines whose events predate prior_status are absent; callers default them.
async function transferPriorStatuses(
  tx: SqlLike, lineIds: string[], transferOrderId: string,
): Promise<Map<string, string>> {
  if (lineIds.length === 0) return new Map();
  const rows = (await tx`
    SELECT DISTINCT ON (order_line_id) order_line_id, detail->>'prior_status' AS prior_status
    FROM inventory_events
    WHERE order_line_id = ANY(${lineIds}::uuid[])
      AND kind IN ('transferred', 'reopened')
      AND detail->>'transfer_order_id' = ${transferOrderId}
      AND detail->>'prior_status' IS NOT NULL
    ORDER BY order_line_id, created_at DESC
  `) as unknown as Array<{ order_line_id: string; prior_status: string }>;
  return new Map(rows.map((r) => [r.order_line_id, r.prior_status]));
}

// Transfer only ever takes a Reviewing or Done line. One with no recorded
// prior status comes back Reviewing — the conservative direction: a human
// re-confirms it rather than it being promoted to fully stocked by mistake.
const LEGACY_PRIOR_STATUS = 'Reviewing';

// Receive a transfer order, whole or in part. Validates the order is Pending
// (row-locked inside the tx). With no body every still-In-Transit line goes
// back to the status it had before the transfer, with a 'received' event.
// A body { lines: [{ id, qty }] } names what arrived: a line counted in full
// is received as above; a line counted short is split like a partial
// transfer, so the counted units land and the rest stays In Transit under the
// same order; 0 or an unnamed line stays in transit. The order is Received
// once nothing under it is in transit, and stays Pending until then.
inventory.post('/transfer-orders/:id/receive', requireAccess('transfers.view'), async (c) => {
  const u = c.var.user;
  const id = c.req.param('id');
  const sql = getDb(c.env);

  const body = (await c.req.json().catch(() => null)) as { lines?: unknown } | null;
  let counted: Map<string, number> | null = null;
  if (body && body.lines !== undefined) {
    if (!Array.isArray(body.lines) || body.lines.length === 0) {
      return c.json({ error: 'lines must be a non-empty array' }, 400);
    }
    counted = new Map();
    for (const raw of body.lines) {
      const r = (raw ?? {}) as { id?: unknown; qty?: unknown };
      if (typeof r.id !== 'string' || !UUID_RE.test(r.id)) return c.json({ error: 'each line needs a valid line id' }, 400);
      if (typeof r.qty !== 'number' || !Number.isInteger(r.qty) || r.qty < 0) {
        return c.json({ error: 'each received qty must be a whole number of 0 or more' }, 400);
      }
      const key = r.id.toLowerCase();
      if (counted.has(key)) return c.json({ error: `line ${r.id} appears more than once` }, 400);
      counted.set(key, r.qty);
    }
  }

  // Lock the order row inside the tx and re-check status there — prevents two
  // concurrent receives from both passing the guard and double-writing events.
  type Outcome = { code: 404 | 400; msg: string } | { code: 200; status: string };
  let outcome: Outcome = { code: 200, status: 'Received' };

  await sql.begin(async (tx) => {
    const ord = (await tx`
      SELECT id, status, to_warehouse_id FROM transfer_orders
      WHERE id = ${id} FOR UPDATE
    `)[0] as { id: string; status: string; to_warehouse_id: string } | undefined;
    if (!ord) { outcome = { code: 404, msg: `transfer order ${id} not found` }; return; }
    if (ord.status !== 'Pending') {
      outcome = { code: 400, msg: `transfer order ${id} is ${ord.status}; only Pending can be received` };
      return;
    }
    const lines = (await tx`
      SELECT l.id, l.qty, l.order_id, l.product_no, (o.archived_at IS NOT NULL) AS archived
      FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE l.transfer_order_id = ${id} AND l.status = 'In Transit'
      ORDER BY l.id
      FOR UPDATE OF l
    `) as unknown as Array<{ id: string; qty: number; order_id: string; product_no: number; archived: boolean }>;
    if (counted) {
      const inTransit = new Map(lines.map((l) => [l.id, l]));
      for (const [lid, q] of counted) {
        const l = inTransit.get(lid);
        if (!l) { outcome = { code: 400, msg: `line ${lid} is not in transit on ${id}` }; return; }
        if (q > l.qty) {
          outcome = { code: 400, msg: `${l.order_id} #${l.product_no} has only ${l.qty} units in transit` };
          return;
        }
      }
      if ([...counted.values()].every((q) => q === 0)) {
        outcome = { code: 400, msg: 'nothing to receive: every received qty is 0' };
        return;
      }
    }
    const take = (l: { id: string; qty: number }) => (counted ? (counted.get(l.id) ?? 0) : l.qty);
    const whole = lines.filter((l) => take(l) === l.qty);
    const part = lines.filter((l) => take(l) > 0 && take(l) < l.qty);

    const prior = await transferPriorStatuses(tx, [...whole, ...part].map((l) => l.id), id);
    const priorOf = (lid: string) => prior.get(lid) ?? LEGACY_PRIOR_STATUS;

    // A short count leaves the line in transit with what is still missing and
    // lands a clone with what arrived. The clone copies the line's
    // 'transferred' row too: the transfer list, reopen and discard read a
    // line's origin, prior status and peer from it, so a discard after a
    // reopen merges both halves back into the lot they were split from.
    const landedLines: Array<{ id: string; archived: boolean }> = whole.map((l) => ({ id: l.id, archived: l.archived }));
    for (const l of part) {
      const q = take(l);
      await tx`
        UPDATE order_lines
           SET qty = qty - ${q},
               qty_purchased = CASE WHEN qty_purchased IS NULL THEN NULL ELSE qty_purchased - ${q} END
         WHERE id = ${l.id}
      `;
      const clone = (await tx`
        INSERT INTO order_lines (
          order_id, category, brand, capacity, generation, type, classification, rank, speed,
          interface, form_factor, description, item_type, part_number, chip_number, condition,
          qty, unit_cost, sell_price, status,
          scan_image_id, scan_confidence, position, product_no,
          health, rpm, warehouse_id, transfer_order_id, found_of, found_note
        )
        SELECT order_id, category, brand, capacity, generation, type, classification, rank, speed,
               interface, form_factor, description, item_type, part_number, chip_number, condition,
               ${q}, unit_cost, sell_price, 'In Transit',
               scan_image_id, scan_confidence, position, product_no,
               health, rpm, warehouse_id, transfer_order_id, found_of, found_note
          FROM order_lines WHERE id = ${l.id}
        RETURNING id
      `) as unknown as Array<{ id: string }>;
      const cloneId = clone[0].id;
      await tx`
        INSERT INTO inventory_events (order_line_id, actor_id, kind, detail, created_at)
        SELECT ${cloneId}::uuid, actor_id, 'transferred',
               detail || jsonb_build_object('qty', ${q}::int, 'split_from', ${l.id}::text),
               created_at
          FROM inventory_events
         WHERE order_line_id = ${l.id} AND kind = 'transferred'
           AND detail->>'transfer_order_id' = ${id}
         ORDER BY created_at DESC
         LIMIT 1
      `;
      prior.set(cloneId, priorOf(l.id));
      landedLines.push({ id: cloneId, archived: l.archived });
    }

    if (landedLines.length > 0) {
      // Bulk statements over unnest'd arrays, not a per-line UPDATE+INSERT
      // pair: a 200-line transfer order used to fire 400 sequential round-trips
      // inside the tx, holding the order_lines locks the whole time.
      const lineIds = landedLines.map((l) => l.id);
      const restored = lineIds.map(priorOf);
      // A line received into an archived PO lands at Archived instead: the
      // PO's goods are out of stock, and a stock-status line behind the archive
      // flag is hidden from every list yet unknown to unarchive. Only a line
      // 0122 put back at In Transit gets here — the archive button refuses a PO
      // with a pending transfer. The status row is what unarchive restores
      // from, so it names the restored status; reopen 409s on such a transfer
      // until then.
      const landed = landedLines.map((l, i) => (l.archived ? ARCHIVED_LINE_STATUS : restored[i]));
      await tx`
        UPDATE order_lines l
           SET status = v.status
          FROM unnest(${lineIds}::uuid[], ${landed}::text[]) AS v(id, status)
         WHERE l.id = v.id
      `;
      await tx`
        INSERT INTO inventory_events (order_line_id, actor_id, kind, detail)
        SELECT v.id, ${u.id}::uuid, 'received',
               jsonb_build_object('at', ${ord.to_warehouse_id}::text, 'transfer_order_id', ${id}::text,
                                  'field', 'status', 'from', 'In Transit', 'to', v.status)
        FROM unnest(${lineIds}::uuid[], ${restored}::text[]) AS v(id, status)
      `;
      const archivedIds = lineIds.filter((_, i) => landedLines[i].archived);
      const archivedFrom = restored.filter((_, i) => landedLines[i].archived);
      if (archivedIds.length > 0) {
        await tx`
          INSERT INTO inventory_events (order_line_id, actor_id, kind, detail)
          SELECT v.id, ${u.id}::uuid, 'status',
                 jsonb_build_object('field', 'status', 'from', v.status, 'to', ${ARCHIVED_LINE_STATUS}::text)
          FROM unnest(${archivedIds}::uuid[], ${archivedFrom}::text[]) AS v(id, status)
        `;
      }
    }
    const stillMoving = whole.length + part.length < lines.length || part.length > 0;
    if (stillMoving) {
      outcome = { code: 200, status: 'Pending' };
      return;
    }
    await tx`
      UPDATE transfer_orders
         SET status = 'Received', received_at = NOW(), received_by = ${u.id}
       WHERE id = ${id}
    `;
  });

  if (outcome.code !== 200) {
    const err = outcome as { code: 404 | 400; msg: string };
    return c.json({ error: err.msg }, err.code);
  }
  return c.json({ ok: true, id, status: (outcome as { status: string }).status });
});

// Re-open a received transfer order. Manager-only. Reverts the lines that
// CURRENTLY point to the order (a line re-transferred elsewhere had its
// transfer_order_id overwritten and is intentionally not chased). Guard:
// every such line must still be at a stock status (Reviewing or Done — the one
// receive restored, or where the PO has since moved it) and not committed to
// a sell order.
inventory.post('/transfer-orders/:id/reopen', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const id = c.req.param('id');
  const sql = getDb(c.env);

  type Outcome = { code: 404 | 400 | 409; msg: string } | { code: 200 };
  let outcome: Outcome = { code: 200 };

  await sql.begin(async (tx) => {
    const ord = (await tx`
      SELECT id, status FROM transfer_orders WHERE id = ${id} FOR UPDATE
    `)[0] as { id: string; status: string } | undefined;
    if (!ord) { outcome = { code: 404, msg: `transfer order ${id} not found` }; return; }
    if (ord.status !== 'Received') {
      outcome = { code: 400, msg: `transfer order ${id} is ${ord.status}; only Received can be re-opened` };
      return;
    }

    const lines = (await tx`
      SELECT l.id, l.order_id, l.product_no, l.status
      FROM order_lines l
      WHERE l.transfer_order_id = ${id}
      FOR UPDATE OF l
    `) as unknown as Array<{ id: string; order_id: string; product_no: number; status: string }>;

    if (lines.length === 0) {
      outcome = { code: 409, msg: `transfer order ${id} has no lines to re-open` };
      return;
    }
    // Read after the locks, as a separate statement: folded into the locking
    // SELECT, the claim count came from that statement's snapshot — taken
    // before it waited on the row — and missed a sale that committed while it
    // waited (the same rule validateSellLines follows).
    const claims = await committedClaimsByLine(tx, lines.map((l) => l.id));
    const sold = (l: { id: string }) => claims.get(l.id.toLowerCase())?.qty ?? 0;
    const bad = lines.filter((l) => (l.status !== 'Reviewing' && l.status !== 'Done') || sold(l) > 0);
    if (bad.length > 0) {
      outcome = { code: 409, msg: `cannot re-open: ${bad.map((l) => `${l.order_id} #${l.product_no}`).join(', ')} have moved on since receipt` };
      return;
    }

    const ids = lines.map((l) => l.id);
    await tx`UPDATE order_lines SET status = 'In Transit' WHERE id = ANY(${ids}::uuid[])`;
    // prior_status here is what the next receive (or a discard) restores.
    await tx`
      INSERT INTO inventory_events (order_line_id, actor_id, kind, detail)
      SELECT v.id, ${u.id}::uuid, 'reopened',
             jsonb_build_object('transfer_order_id', ${id}::text, 'prior_status', v.status)
      FROM unnest(${ids}::uuid[], ${lines.map((l) => l.status)}::text[]) AS v(id, status)
    `;
    await tx`
      UPDATE transfer_orders
         SET status = 'Pending', received_at = NULL, received_by = NULL
       WHERE id = ${id}
    `;
  });

  if (outcome.code !== 200) {
    const err = outcome as { code: 404 | 400 | 409; msg: string };
    return c.json({ error: err.msg }, err.code);
  }
  return c.json({ ok: true, id });
});

// Discard a Pending transfer order: undo the move and delete the TO. Full-move
// lines flip back to their origin warehouse at their pre-transfer status;
// partial-clone lines (their transferred event carries a peer_line_id) merge
// their qty back into the source remainder and are deleted, unless a sell
// order names either side, in which case they revert like a full move and
// stay a lot of their own. Manager-only.
// Mirrors the PO "draft-only delete" rule — a Received order must be reopened
// first. Guard: every line must still be In Transit and uncommitted to a sell
// order, else 409 with no writes (matches reopen).
inventory.delete('/transfer-orders/:id', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const id = c.req.param('id');
  const sql = getDb(c.env);

  type Outcome = { code: 404 | 400 | 409; msg: string } | { code: 200 };
  let outcome: Outcome = { code: 200 };

  await sql.begin(async (tx) => {
    const ord = (await tx`
      SELECT id, status, from_warehouse_id FROM transfer_orders WHERE id = ${id} FOR UPDATE
    `)[0] as { id: string; status: string; from_warehouse_id: string | null } | undefined;
    if (!ord) { outcome = { code: 404, msg: `transfer order ${id} not found` }; return; }
    if (ord.status !== 'Pending') {
      outcome = { code: 400, msg: `transfer order ${id} is ${ord.status}; reopen it before discarding` };
      return;
    }

    const lines = (await tx`
      SELECT l.id, l.order_id, l.product_no, l.status, l.qty, (o.archived_at IS NOT NULL) AS archived
      FROM order_lines l
      JOIN orders o ON o.id = l.order_id
      WHERE l.transfer_order_id = ${id}
      FOR UPDATE OF l
    `) as unknown as Array<{
      id: string; order_id: string; product_no: number; status: string; qty: number; archived: boolean;
    }>;

    // After the locks, as a separate statement (see reopen).
    const claims = await committedClaimsByLine(tx, lines.map((l) => l.id));
    const sold = (l: { id: string }) => claims.get(l.id.toLowerCase())?.qty ?? 0;
    const bad = lines.filter((l) => l.status !== 'In Transit' || sold(l) > 0);
    if (bad.length > 0) {
      outcome = { code: 409, msg: `cannot discard: ${bad.map((l) => `${l.order_id} #${l.product_no}`).join(', ')} have moved on` };
      return;
    }
    // Unlike reopen (which 409s on an empty order), an empty Pending TO — every
    // line re-transferred away — has nothing to reverse and is just deleted.

    const lineIds = lines.map((l) => l.id);
    const evs = lineIds.length === 0 ? [] : (await tx`
      SELECT order_line_id, detail FROM inventory_events
      WHERE order_line_id = ANY(${lineIds}::uuid[])
        AND kind = 'transferred'
        AND detail->>'transfer_order_id' = ${id}
    `) as unknown as Array<{ order_line_id: string; detail: Record<string, unknown> }>;
    const evByLine = new Map(evs.map((e) => [e.order_line_id, e.detail]));
    const priorByLine = await transferPriorStatuses(tx, lineIds, id);

    for (const l of lines) {
      const detail = evByLine.get(l.id) ?? {};
      const fromDetail = typeof detail.from === 'string' && detail.from ? detail.from : null;
      // Mixed-source lines whose origin was inherited (no explicit override) resolve to a null
      // origin; setting warehouse_id = NULL is intentional, so the line re-inherits its order's
      // warehouse and the pre-transfer state is restored.
      const origin = ord.from_warehouse_id ?? fromDetail;
      const priorStatus = priorByLine.get(l.id) ?? LEGACY_PRIOR_STATUS;
      const peerLineId = typeof detail.peer_line_id === 'string' ? detail.peer_line_id : null;

      let merged = false;
      // A clone a sell order names — a Draft or Packing claim the guard above
      // lets through, or a Done sale that already took units — is never merged:
      // deleting it would null that line's stock link (the FK is SET NULL), and
      // a Done sale would make its qty less than the split handed over. It takes
      // the standalone revert below and stays its own lot. The row lock above
      // blocks a new line's FK check, so none can appear before the delete.
      if (peerLineId) {
        const peer = (await tx`
          SELECT id FROM order_lines
          WHERE id = ${peerLineId} AND transfer_order_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM sell_order_lines sl WHERE sl.inventory_id = order_lines.id)
            AND NOT EXISTS (SELECT 1 FROM sell_order_lines sl WHERE sl.inventory_id = ${l.id})
          FOR UPDATE
        `)[0] as { id: string } | undefined;
        if (peer) {
          // Give back the share the split handed over. No sell order names the
          // clone (checked above), so its qty is all it cost.
          await tx`
            UPDATE order_lines
               SET qty = qty + ${l.qty},
                   qty_purchased = CASE WHEN qty_purchased IS NULL THEN NULL
                                        ELSE qty_purchased + ${l.qty} END
             WHERE id = ${peer.id}
          `;
          // Hand the clone's photos to the line absorbing it. The FK cascades
          // on the DELETE below, and once the rows are gone nothing in the
          // database can name their R2 objects — they would be unreclaimable.
          // Positions continue after the peer's so the merged strip keeps a
          // stable order.
          await tx`
            UPDATE order_line_photos p
               SET order_line_id = ${peer.id},
                   position = p.position + 1 + COALESCE(
                     (SELECT MAX(position) FROM order_line_photos WHERE order_line_id = ${peer.id}), -1)
             WHERE p.order_line_id = ${l.id}
          `;
          await tx`
            INSERT INTO inventory_events (order_line_id, actor_id, kind, detail)
            VALUES (${peer.id}, ${u.id}, 'transfer_discarded',
                    ${tx.json({ transfer_order_id: id, returned_to: origin, qty: l.qty })})
          `;
          // Units found against the clone were found against the lot it
          // rejoins; found_of cascades, so the delete would take them too.
          await tx`UPDATE order_lines SET found_of = ${peer.id} WHERE found_of = ${l.id}`;
          await tx`DELETE FROM order_lines WHERE id = ${l.id}`;
          merged = true;
        }
      }
      if (!merged) {
        // Same rule as receive: back onto an archived PO means Archived, with
        // the status row unarchive reads to restore the pre-transfer status.
        await tx`
          UPDATE order_lines
             SET warehouse_id = ${origin}, status = ${l.archived ? ARCHIVED_LINE_STATUS : priorStatus},
                 transfer_order_id = NULL
           WHERE id = ${l.id}
        `;
        await tx`
          INSERT INTO inventory_events (order_line_id, actor_id, kind, detail)
          VALUES (${l.id}, ${u.id}, 'transfer_discarded',
                  ${tx.json({ transfer_order_id: id, returned_to: origin, qty: l.qty })})
        `;
        if (l.archived) {
          await tx`
            INSERT INTO inventory_events (order_line_id, actor_id, kind, detail)
            VALUES (${l.id}, ${u.id}, 'status',
                    ${tx.json({ field: 'status', from: priorStatus, to: ARCHIVED_LINE_STATUS })})
          `;
        }
      }
    }

    await tx`DELETE FROM transfer_orders WHERE id = ${id}`;
  });

  if (outcome.code !== 200) {
    const err = outcome as { code: 404 | 400 | 409; msg: string };
    return c.json({ error: err.msg }, err.code);
  }
  return c.json({ ok: true, id });
});

export default inventory;
