import { Hono } from 'hono';
import type { Context } from 'hono';
import { isRealPhotoUrl, ramShortCode } from '@recycle-erp/shared';
import { feesUsdFrag, sellOrderFees } from '../services/sellOrderFees';
import { costUsdFrag, hasReceiptFrag, moneyState, receivedNativeFrag } from '../services/sellOrderMoney';
import { countsFrag } from '../banktx/payments';
import { getDb, type SqlLike } from '../db';
import { uploadAttachment, deleteAttachment, StorageUnavailableError } from '../r2';
import { notify } from '../lib/notify';
import { canRead, readsOpenTo, requireAccess } from '../lib/access';
import { getUploadLimits } from '../lib/settings';
import { allLimited } from '../lib/concurrency';
import { log } from '../lib/log';
import { clampLimit, cursorTs, cursorTsParam, cursorTsSelect, decodeCursor, encodeCursor, UUID_RE } from '../lib/pagination';
import {
  writeSellOrderEvent, diff, META_FIELDS_SO, type AuditChange,
} from '../services/sellOrderAudit';
import { diffSellOrderLines, type SOLineSnap } from '../services/sellOrderLineMatch';
import { prorateLines, validateTarget } from '../services/sellOrderPriceAdjust';
import { foundLotsByLine } from '../services/foundLots';
import {
  validateSellLines, createSellOrderDraft, insertSellOrderLine, type DraftLineInput,
} from '../services/sellOrderCreate';
import {
  matchPriceRows, groupOrderProducts, type SellOrderLineRow,
} from '../services/sellOrderPriceImport';
import { readPriceSheetUpload } from '../services/priceSheet';
import {
  buildPriceTemplateWorkbook, buildPackingListWorkbook, buildPackingListByPoWorkbook,
} from '../lib/sellOrderPriceTemplate';
import {
  assignSellProductNos, foldSheetLines, healSellProductNos, numberSheetLines, sheetRows, type SheetLineRow,
} from '../services/sellOrderNumbers';
import { searchSellableInventory } from '../services/sellableInventory';
import {
  committedQtySql, committedSellStatuses, openSellStatuses, proposalSellStatuses,
} from '../lib/sellCommitment';
import {
  buildXlsxBuffer, xlsxResponse, datedFilename, type XlsxColumn,
} from '../lib/xlsx';
import {
  convertToUsd, getLatestRateToUsd, isSupportedCurrency,
  type SupportedCurrency, type FxLookup,
} from '../lib/fx';
import { syncMarketPrices, syncedBidParts, retractUnpricedBids } from '../lib/sellOrderMarket';
import { maybeRenameReceipt } from '../ai/receipt';
import { shrinkImageToFit } from '../lib/image-shrink';
import { poLineNo, sellLineOrder } from '../lib/poLineNo';
import {
  missingSigners, orderFingerprint, signoffState, type SignoffState,
} from '../services/sellOrderSignoff';
import {
  linesVersion, moveSellOrderLinesTx, MoveRefusal, STRUCTURE_LOCKED_STATUSES, type VersionedLine,
  AMEND_STATUSES, amendRequiredMsg, parseAmendReason,
} from '../services/sellOrderMove';
import { prunePackRows } from './sellOrderPack';
import { CLOSE_REASONS, KNOWN_STATUSES, moveSellOrderStatusTx } from '../services/sellOrderStatus';
import type { Env, User } from '../types';

const sellOrders = new Hono<{ Bindings: Env; Variables: { user: User } }>();

// Statuses that capture per-status evidence (text note + attachments). The set
// lives in sell_order_statuses.needs_meta — fetched on demand so adding a new
// status with evidence requirements is a DB-only change.
type SqlClient = ReturnType<typeof getDb>;
async function loadMetaStatuses(sql: SqlClient): Promise<Set<string>> {
  const rows = await sql`SELECT id FROM sell_order_statuses WHERE needs_meta = TRUE`;
  return new Set(rows.map(r => r.id as string));
}

// Both reads at once; the caller still checks the status before the order,
// so an unknown status answers 400 even for a missing order.
async function metaStatusAndOrder(
  sql: SqlClient, id: string,
): Promise<[Set<string>, boolean]> {
  const [metaStatusSet, rows] = await allLimited([
    () => loadMetaStatuses(sql),
    () => sql`SELECT 1 FROM sell_orders WHERE id = ${id} LIMIT 1`,
  ] as const);
  return [metaStatusSet, rows.length > 0];
}

// Who took the customer's money: the managers on the order's live Sale receipts
// in the RMB Flow, first receipt first. NULL until one is recorded, and for
// anyone who can't view the RMB Flow.
const paymentReceiverSql = (sql: SqlClient, u: User) => !canRead(u, 'rmb.view') ? sql`NULL::text` : sql`(
  SELECT string_agg(r.name, ', ' ORDER BY r.first_on, r.first_at, r.name)
  FROM (
    SELECT u.name, MIN(e.occurred_on) AS first_on, MIN(e.created_at) AS first_at
    FROM accounting_entries e
    JOIN users u ON u.id = e.manager_id
    WHERE e.sell_order_id = so.id AND e.kind = 'sale' AND e.direction = 'in' AND e.voided_at IS NULL
    GROUP BY u.id, u.name
  ) r
)`;

// Whether the customer paid the Business Account: a linked payment that still
// stands, as a PO's live payment does. Payments' data, so only its readers.
const paidToBusinessSql = (sql: SqlClient, u: User) => !canRead(u, 'payments.view') ? sql`FALSE` : sql`EXISTS (
  SELECT 1 FROM bank_transactions bt
  WHERE bt.sell_order_id = so.id AND bt.link_kind = 'payment' AND ${countsFrag(sql, 'bt')}
    AND bt.settle_status NOT IN ('failed', 'reversed')
)`;

sellOrders.get('/', requireAccess('sellorders.view'), async (c) => {
  const sql = getDb(c.env);
  const status = c.req.query('status');                 // Draft|Shipped|Awaiting payment|Done
  const statusFrag = status ? sql`so.status = ${status}` : sql`TRUE`;

  // Archived rows are soft-hidden by default — the inbox is for live work.
  // ?includeArchived=true unhides them so the manager can find a stale order
  // (and unarchive it if needed) without DB access.
  const includeArchived = c.req.query('includeArchived') === 'true';
  const archivedFrag = includeArchived ? sql`TRUE` : sql`so.archived_at IS NULL`;

  // Keyset pagination on (created_at DESC, id DESC) — same shape as
  // /api/orders. Without a LIMIT the workspace inbox returned every sell
  // order forever; eventually that's an OOM risk and a slow first paint.
  const limit = clampLimit(c.req.query('limit'), 50, 200);
  const cursor = decodeCursor(c.req.query('cursor'));
  const afterTs = cursorTs(cursor);
  const cursorFrag = afterTs && cursor
    ? sql`AND (so.created_at, so.id) < (${cursorTsParam(sql, afterTs)}, ${cursor.id})`
    : sql`AND TRUE`;
  const listCost = costUsdFrag(sql, c.var.user, 'so');

  const rows = await sql`
    SELECT
      so.id, so.status, so.notes, so.created_at, so.updated_at, so.archived_at, so.currency_code,
      ${cursorTsSelect(sql, sql`so.created_at`)} AS cursor_ts,
      (so.adjusted_at IS NOT NULL) AS adjusted,
      c.id AS customer_id, c.name AS customer_name, c.short_name AS customer_short, c.region AS customer_region,
      ${paymentReceiverSql(sql, c.var.user)} AS payment_receiver_name,
           ${paidToBusinessSql(sql, c.var.user)} AS paid_to_business,
      ${feesUsdFrag(sql, sql`so.id`)} AS fees_usd,
      ${receivedNativeFrag(sql, c.var.user, 'so')} AS received,
      ${hasReceiptFrag(sql, c.var.user, 'so')} AS has_receipt,
      ${listCost.cost} AS cost_usd, ${listCost.known} AS cost_known,
      (SELECT to_char(m.due_date, 'YYYY-MM-DD') FROM sell_order_status_meta m
       WHERE m.sell_order_id = so.id AND m.status = 'Awaiting payment') AS due_date,
      -- Products, by #; a line not numbered yet counts on its own.
      COUNT(DISTINCT COALESCE(sol.product_no::text, sol.id::text))::int AS line_count,
      COALESCE(SUM(sol.qty), 0)::int                    AS qty,
      COALESCE(SUM(sol.qty * sol.unit_price), 0)::float AS subtotal,
      COALESCE(SUM(sol.qty * COALESCE(sol.source_unit_price, sol.unit_price)), 0)::float AS native_total
    FROM sell_orders so
    JOIN customers c ON c.id = so.customer_id
    LEFT JOIN sell_order_lines sol ON sol.sell_order_id = so.id
    WHERE ${statusFrag} AND ${archivedFrag} ${cursorFrag}
    GROUP BY so.id, c.id
    ORDER BY so.created_at DESC, so.id DESC
    LIMIT ${limit + 1}
  `;
  const hasMore = rows.length > limit;
  const slice = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore
    ? encodeCursor({
        ts: (slice[slice.length - 1] as { cursor_ts: string }).cursor_ts,
        id: (slice[slice.length - 1] as { id: string }).id,
      })
    : null;
  const shaped = slice.map(r => ({
    id: r.id, status: r.status,
    notes: r.notes, createdAt: r.created_at, updatedAt: r.updated_at,
    archivedAt: r.archived_at,
    currency: r.currency_code,
    customer: { id: r.customer_id, name: r.customer_name, short: r.customer_short, region: r.customer_region ?? '' },
    paymentReceiverName: (r.payment_receiver_name as string | null) ?? null,
    paidToBusiness: r.paid_to_business as boolean,
    lineCount: r.line_count, qty: r.qty,
    // subtotal/total are USD — sol.unit_price is always the USD value, so the
    // inbox sorts apples-to-apples regardless of each order's source currency.
    subtotal: r.subtotal,
    total: r.subtotal,
    feesUsd: r.fees_usd as number,
    // What the row displays: the amount in the currency the order was sold in.
    nativeTotal: +(r.native_total as number).toFixed(2),
    adjusted: r.adjusted as boolean,
    money: moneyState({
      status: r.status as string, nativeTotal: r.native_total as number, totalUsd: r.subtotal as number,
      received: r.received as number | null, hasReceipt: r.has_receipt as boolean | null,
      costUsd: r.cost_usd as number | null, costKnown: r.cost_known as boolean | null,
    }),
    dueDate: (r.due_date as string | null) ?? null,
  }));
  return c.json({
    rows: shaped,
    nextCursor,
    // Back-compat alias for older callers — keep `items` populated so the
    // current sell-orders inbox UI doesn't go blank while it migrates.
    items: shaped,
  });
});

// The inbox's status tiles. They were summed in the browser from the first
// page of the list, so past 50 orders every tile undercounted. Same archive
// rule as the list; USD, like the list's totals.
sellOrders.get('/stats', requireAccess('sellorders.view'), async (c) => {
  const sql = getDb(c.env);
  const includeArchived = c.req.query('includeArchived') === 'true';
  const rows = await sql<{ status: string; count: number; revenue: number }[]>`
    SELECT so.status, COUNT(DISTINCT so.id)::int AS count,
           COALESCE(SUM(sol.qty * sol.unit_price), 0)::float AS revenue
    FROM sell_orders so
    LEFT JOIN sell_order_lines sol ON sol.sell_order_id = so.id
    WHERE ${includeArchived ? sql`TRUE` : sql`so.archived_at IS NULL`}
    GROUP BY so.status
  `;
  return c.json({ byStatus: Object.fromEntries(rows.map((r) => [r.status, { count: r.count, revenue: r.revenue }])) });
});

// Excel export of the sell-order list.
// Reuses the same status / includeArchived filters as the JSON list but drops
// the keyset page cap so the file is the full filtered set. Registered before
// '/:id' so the literal path wins over the param route.
const SO_EXPORT_COLS: XlsxColumn[] = [
  { header: 'Order ID', key: 'id',       width: 16 },
  { header: 'Customer', key: 'customer', width: 28 },
  { header: 'Region',   key: 'region',   width: 14 },
  { header: 'Created',  key: 'created',  width: 12 },
  { header: 'Products', key: 'lines',    width: 9,  numFmt: '#,##0' },
  { header: 'Units',    key: 'qty',      width: 8,  numFmt: '#,##0' },
  { header: 'Total',    key: 'total',    width: 14, numFmt: '#,##0.00' },
  { header: 'Fees',     key: 'fees',     width: 12, numFmt: '#,##0.00' },
  { header: 'Status',   key: 'status',   width: 16 },
  { header: 'Notes',    key: 'notes',    width: 40 },
];

sellOrders.get('/export', requireAccess('sellorders.view'), async (c) => {
  const sql = getDb(c.env);
  const status = c.req.query('status');
  const includeArchived = c.req.query('includeArchived') === 'true';
  const statusFrag = status ? sql`so.status = ${status}` : sql`TRUE`;
  const archivedFrag = includeArchived ? sql`TRUE` : sql`so.archived_at IS NULL`;
  const rows = await sql`
    SELECT
      so.id, so.status, so.notes, so.created_at,
      c.name AS customer_name, c.region AS customer_region,
      ${feesUsdFrag(sql, sql`so.id`)} AS fees_usd,
      -- Products, by #; a line not numbered yet counts on its own.
      COUNT(DISTINCT COALESCE(sol.product_no::text, sol.id::text))::int AS line_count,
      COALESCE(SUM(sol.qty), 0)::int                    AS qty,
      COALESCE(SUM(sol.qty * sol.unit_price), 0)::float AS total
    FROM sell_orders so
    JOIN customers c ON c.id = so.customer_id
    LEFT JOIN sell_order_lines sol ON sol.sell_order_id = so.id
    WHERE ${statusFrag} AND ${archivedFrag}
    GROUP BY so.id, c.id
    ORDER BY so.created_at DESC
  `;
  const data = (rows as Record<string, unknown>[]).map((r) => ({
    id: r.id ?? '',
    customer: r.customer_name ?? '',
    region: r.customer_region ?? '',
    created: r.created_at ? new Date(r.created_at as string).toISOString().slice(0, 10) : '',
    lines: Number(r.line_count ?? 0),
    qty: Number(r.qty ?? 0),
    total: Number(r.total ?? 0),
    fees: Number(r.fees_usd ?? 0),
    status: r.status ?? '',
    notes: r.notes ?? '',
  }));
  const buf = await buildXlsxBuffer('Sell orders', SO_EXPORT_COLS, data);
  return xlsxResponse(buf, datedFilename('sell-orders'));
});

// Sellable inventory for the desktop "add inventory to an order" picker. Returns
// the same set as the search_sellable_inventory MCP tool (status Reviewing/Done,
// not on an open sell order) — registered before /:id so it isn't captured as an
// order id. It lists the stock, so it takes that tab's key as well.
sellOrders.get('/sellable', requireAccess('sellorders.view'), requireAccess('inventory.view'), async (c) => {
  const sql = getDb(c.env);
  // One past the page so the picker can say the list is cut off rather than
  // silently ending at 200 — it has no cursor to fetch the rest with.
  const SELLABLE_PAGE = 200;
  const rows = await searchSellableInventory(sql, {
    query: c.req.query('q') ?? null,
    warehouseId: c.req.query('warehouseId') ?? null,
    limit: SELLABLE_PAGE + 1,
  });
  return c.json({
    items: rows.slice(0, SELLABLE_PAGE),
    hasMore: rows.length > SELLABLE_PAGE,
  });
});

// What the sale cost us beyond the goods (services/sellOrderFees.ts).
sellOrders.get('/:id/fees', requireAccess('sellorders.view'), async (c) => {
  const out = await sellOrderFees(getDb(c.env), c.req.param('id'), {
    rmb: canRead(c.var.user, 'rmb.view'), bank: canRead(c.var.user, 'payments.view'),
  });
  return out ? c.json(out) : c.json({ error: 'Not found' }, 404);
});

sellOrders.get('/:id', requireAccess('sellorders.view'), async (c) => {
  const id = c.req.param('id');
  const sql = getDb(c.env);
  const detailCost = costUsdFrag(sql, c.var.user, 'so');

  const head = (await sql<{
    id: string; status: string; notes: string | null; created_at: string;
    updated_at: string; archived_at: string | null; close_reason_id: string | null;
    done_at: string | null; currency_code: string; fx_rate_to_usd: number; fx_source: string;
    customer_id: string; customer_name: string; customer_short: string;
    customer_region: string;
    created_by: string | null;
    payment_receiver_name: string | null; paid_to_business: boolean;
    pre_adjust_native_total: number | null; adjusted_at: string | null;
    adjusted_by: string | null; adjusted_by_name: string | null;
    next_product_no: number;
    received: number | null; has_receipt: boolean | null; cost_usd: number | null; cost_known: boolean | null;
  }[]>`
    SELECT so.id, so.status, so.notes, so.created_at, so.updated_at, so.archived_at, so.close_reason_id,
           so.done_at, so.next_product_no,
           ${receivedNativeFrag(sql, c.var.user, 'so')} AS received,
           ${hasReceiptFrag(sql, c.var.user, 'so')} AS has_receipt,
           ${detailCost.cost} AS cost_usd, ${detailCost.known} AS cost_known,
           so.currency_code, so.fx_rate_to_usd::float AS fx_rate_to_usd, so.fx_source,
           so.created_by, ${paymentReceiverSql(sql, c.var.user)} AS payment_receiver_name,
           ${paidToBusinessSql(sql, c.var.user)} AS paid_to_business,
           so.pre_adjust_native_total::float AS pre_adjust_native_total,
           so.adjusted_at, so.adjusted_by, au.name AS adjusted_by_name,
           c.id AS customer_id, c.name AS customer_name, c.short_name AS customer_short, c.region AS customer_region
    FROM sell_orders so
    JOIN customers c ON c.id = so.customer_id
    LEFT JOIN users au ON au.id = so.adjusted_by
    WHERE so.id = ${id} LIMIT 1
  `)[0];
  if (!head) return c.json({ error: 'Not found' }, 404);

  const linesQuery = () => sql<{
    id: string; category: string; label: string; sub_label: string | null;
    part_number: string | null; qty: number; unit_price: number;
    source_unit_price: number | null;
    condition: string | null; position: number; warehouse_short: string | null;
    pack_warehouse_short: string | null;
    inventory_id: string | null; warehouse_id: string | null;
    source_order_id: string | null;
    source_line_no: number | null;
    found_note: string | null; is_found: boolean;
    inventory_qty: number | null;
    type: string | null; classification: string | null; rank: string | null;
    speed: string | null; interface: string | null; form_factor: string | null;
    health: number | null; image_url: string | null;
    lot_category: string | null; brand: string | null; capacity: string | null;
    generation: string | null; description: string | null; lot_part_number: string | null;
    chip_number: string | null; lot_condition: string | null; rpm: number | null;
    product_no: number | null; append_batch: number | null;
  }[]>`
    SELECT sol.id, sol.category, sol.label, sol.sub_label, sol.part_number,
           sol.qty, sol.unit_price::float AS unit_price,
           sol.source_unit_price::float AS source_unit_price,
           sol.condition, sol.position, sol.product_no, sol.append_batch,
           sol.inventory_id, sol.warehouse_id, ol.order_id AS source_order_id,
           ${poLineNo(sql, 'ol')} AS source_line_no,
           (ol.found_of IS NOT NULL) AS is_found, ol.found_note,
           w.short AS warehouse_short, pw.short AS pack_warehouse_short,
           -- The lot's spec, read live: sell_order_lines keeps only a text
           -- snapshot. Null for a hand-typed line or a deleted lot.
           ol.type, ol.classification, ol.rank, ol.speed, ol.interface,
           ol.form_factor, ol.health::float AS health,
           -- The rest of what the packing list numbers a product by.
           ol.category AS lot_category, ol.brand, ol.capacity, ol.generation,
           ol.description, ol.part_number AS lot_part_number, ol.chip_number,
           ol.condition AS lot_condition, ol.rpm,
           img.delivery_url AS image_url,
           -- What this order may still grow its line to: the lot less the units
           -- other committed orders hold. Its own claim is excluded, so editing
           -- a line down and back up is not blocked by itself. A lot that left
           -- the sellable statuses or whose PO was archived offers nothing:
           -- validateSellLines would refuse any qty for it on save.
           CASE WHEN ol.id IS NULL THEN NULL
                WHEN ol.status IN ('Reviewing', 'Done') AND src.archived_at IS NULL
                THEN ol.qty - ${committedQtySql(sql, sql`sol.inventory_id`, { excludeOrderId: id })}
                ELSE 0 END AS inventory_qty
    FROM sell_order_lines sol
    LEFT JOIN warehouses w ON w.id = sol.warehouse_id
    LEFT JOIN order_lines ol ON ol.id = sol.inventory_id
    LEFT JOIN orders src ON src.id = ol.order_id
    LEFT JOIN warehouses pw ON pw.id = COALESCE(ol.warehouse_id, src.warehouse_id, sol.warehouse_id)
    LEFT JOIN LATERAL (
      SELECT ls.delivery_url
      FROM label_scans ls
      WHERE ls.cf_image_id = ol.scan_image_id
      ORDER BY ls.created_at ASC
      LIMIT 1
    ) img ON TRUE
    WHERE sol.sell_order_id = ${id}
    ORDER BY ${sellLineOrder(sql, 'sol')}
  `;
  const [listed, metaRows, attRows, metaStatusSet, signoff, orderAttRows, marketSyncedParts] = await allLimited([
    linesQuery,
    // Per-status evidence (notes + attachments). The frontend expects a map
    // keyed by status with both fields flattened together.
    () => sql`
      SELECT status, note, set_at, invoice_amount::float AS invoice_amount,
             to_char(due_date, 'YYYY-MM-DD') AS due_date
      FROM sell_order_status_meta
      WHERE sell_order_id = ${id}
    `,
    () => sql`
      SELECT id, status, filename, size_bytes, mime_type, delivery_url, uploaded_at
      FROM sell_order_status_attachments
      WHERE sell_order_id = ${id}
      ORDER BY uploaded_at
    `,
    () => loadMetaStatuses(sql),
    () => signoffState(sql, id),
    // Order-level files (the sale record, the invoice sent), apart from the
    // per-status evidence above.
    () => sql<OrderAttachmentRow[]>`
      SELECT a.id, a.filename, a.size_bytes, a.mime_type, a.delivery_url, a.uploaded_at,
             u.name AS uploaded_by_name
      FROM sell_order_attachments a
      LEFT JOIN users u ON u.id = a.uploaded_by
      WHERE a.sell_order_id = ${id}
      ORDER BY a.uploaded_at, a.id
    `,
    () => syncedBidParts(sql, id),
  ] as const);
  // The lines in # order, each with its product's # — folded from this one
  // read, so a save landing mid-request can't split a product.
  const { lineOrder, noByLine } = numberSheetLines(listed.map((l): SheetLineRow => ({
    sol_id: l.id, sell_qty: l.qty,
    sol_label: l.label, sol_sub: l.sub_label, sol_part: l.part_number,
    sol_category: l.category, sol_condition: l.condition,
    product_no: l.product_no, append_batch: l.append_batch,
    pack_warehouse: l.pack_warehouse_short,
    inv_id: l.inventory_id, source_order_id: l.source_order_id, po_line_no: l.source_line_no,
    category: l.lot_category, brand: l.brand, capacity: l.capacity, generation: l.generation,
    type: l.type, classification: l.classification, rank: l.rank, speed: l.speed,
    interface: l.interface, form_factor: l.form_factor, description: l.description,
    part_number: l.lot_part_number, chip_number: l.chip_number, condition: l.lot_condition,
    health: l.health, rpm: l.rpm, image_url: l.image_url,
  })), head.next_product_no);
  const foundLots = await foundLotsByLine(
    sql, listed.flatMap(l => (l.inventory_id ? [l.inventory_id] : [])), id);
  const rank = new Map(lineOrder.map((lineId, i) => [lineId, i]));
  const lines = [...listed].sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);

  // unit_price is always USD; source_unit_price holds the native price for
  // foreign-currency orders (null on USD orders, where native == USD).
  const subtotal = lines.reduce((a, l) => a + l.qty * l.unit_price, 0);
  const nativeSubtotal = lines.reduce(
    (a, l) => a + l.qty * (l.source_unit_price ?? l.unit_price), 0,
  );

  const statusMeta: Record<string, {
    note: string | null; when: string | null; attachments: unknown[];
    invoiceAmount?: number | null; dueDate?: string | null;
  }> = {};
  for (const s of metaStatusSet) statusMeta[s] = { note: null, when: null, attachments: [] };
  // Seed on demand as well as from needs_meta: a status can carry a meta row or
  // an attachment without being flagged needs_meta (the writer keys off the
  // hardcoded META_STATUSES), and spreading an absent entry would yield a row
  // with no `attachments` array for the push below to reach.
  for (const r of metaRows) {
    statusMeta[r.status] ??= { note: null, when: null, attachments: [] };
    statusMeta[r.status] = {
      ...statusMeta[r.status], note: r.note, when: r.set_at,
      ...(r.status === 'Awaiting payment' ? { invoiceAmount: r.invoice_amount, dueDate: r.due_date } : {}),
    };
  }
  for (const a of attRows) {
    statusMeta[a.status] ??= { note: null, when: null, attachments: [] };
    statusMeta[a.status].attachments.push({
      id: a.id, filename: a.filename, size: a.size_bytes, mime: a.mime_type,
      url: a.delivery_url, uploadedAt: a.uploaded_at,
    });
  }

  return c.json({
    order: {
      id: head.id, status: head.status, notes: head.notes, createdAt: head.created_at,
      updatedAt: head.updated_at,
      linesVersion: linesVersion(listed),
      archivedAt: head.archived_at,
      closeReasonId: head.close_reason_id ?? null,
      // Set on a reopened sale as well as a Done one: it keeps its date.
      doneAt: head.done_at,
      createdBy: head.created_by,
      paymentReceiverName: head.payment_receiver_name,
      paidToBusiness: head.paid_to_business,
      currency: head.currency_code,
      fxRateToUsd: head.fx_rate_to_usd,
      fxSource: head.fx_source,
      priceAdjustment: head.pre_adjust_native_total != null
        ? {
            preAdjustNativeTotal: head.pre_adjust_native_total,
            adjustedAt: head.adjusted_at,
            adjustedBy: head.adjusted_by
              ? { id: head.adjusted_by, name: head.adjusted_by_name }
              : null,
          }
        : null,
      customer: { id: head.customer_id, name: head.customer_name, short: head.customer_short, region: head.customer_region },
      signoff,
      lines: lines.map(l => ({
        id: l.id,
        // The product's # on this order — what the packer labels its items
        // with, and what both packing lists show. Lines of one product share
        // it.
        no: noByLine.get(l.id)!,
        category: l.category, label: l.label, sub: l.sub_label, partNumber: l.part_number,
        shortCode: l.lot_category === 'RAM' ? ramShortCode({ brand: l.brand, partNumber: l.lot_part_number, chipNumber: l.chip_number }) : null,
        qty: l.qty, unitPrice: l.unit_price,
        // Native (order-currency) unit price; equals unitPrice for USD orders.
        nativeUnitPrice: l.source_unit_price ?? l.unit_price,
        condition: l.condition, position: l.position,
        warehouse: l.warehouse_short,
        // Where the lot is now: a transfer moves the lot, not the warehouse
        // this line was saved with. The packing lists go by this one.
        packWarehouse: l.pack_warehouse_short,
        inventoryId: l.inventory_id, warehouseId: l.warehouse_id,
        sourceOrderId: l.source_order_id,
        // The line's # on that PO's page.
        sourceLineNo: l.source_line_no,
        // Units found on the shelf beyond the lot, added at $0; the note says why.
        ...(l.is_found ? { found: { note: l.found_note } } : {}),
        // Every found lot of the product here, on this order or not: units
        // found for an order that was never saved are only listed by this.
        foundLots: (l.inventory_id && foundLots.get(l.inventory_id)) || [],
        type: l.type, classification: l.classification, rank: l.rank,
        speed: l.speed, interface: l.interface, formFactor: l.form_factor,
        health: l.health,
        // The lot's label scan, which Pack mode shows on the line. A stub
        // scan's placeholder data: URL would render as a broken image.
        imageUrl: isRealPhotoUrl(l.image_url) ? l.image_url : null,
        maxQty: l.inventory_qty ?? l.qty,
        lineTotal: +(l.qty * l.unit_price).toFixed(2),
      })),
      subtotal: +subtotal.toFixed(2),
      total:    +subtotal.toFixed(2),
      nativeSubtotal: +nativeSubtotal.toFixed(2),
      nativeTotal:    +nativeSubtotal.toFixed(2),
      statusMeta,
      money: moneyState({
        status: head.status, nativeTotal: nativeSubtotal, totalUsd: subtotal,
        received: head.received, hasReceipt: head.has_receipt,
        costUsd: head.cost_usd, costKnown: head.cost_known,
      }),
      marketSyncedParts,
      attachments: orderAttRows.map(orderAttachmentJson),
    },
  });
});

// Prefix download filenames with the customer so a downloads folder full of
// exports is scannable by who, not just by order id. Strip filesystem/header-
// hostile characters and collapse whitespace to a single dash. \p{L}\p{N}
// (not \w) keeps CJK names — most customers here are Chinese.
function customerSlug(name: string | null): string {
  return (name ?? '')
    .replace(/[^\p{L}\p{N}.\- ]+/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

// What both sell-order spreadsheets are built from: the bid sheet's product
// grouping (part|label, qty summed across warehouses and conditions), and the
// packing list's (part|label|condition) scoped per warehouse. One query feeds the bid sheet
// and the packing list so the two files can never disagree about what is on
// the order.
async function loadSellOrderSheetData(sql: SqlClient, id: string) {
  const head = (await sql<{ id: string; currency_code: string; customer_name: string | null; next_product_no: number }[]>`
    SELECT so.id, so.currency_code, c.name AS customer_name, so.next_product_no
    FROM sell_orders so
    JOIN customers c ON c.id = so.customer_id
    WHERE so.id = ${id} LIMIT 1
  `)[0];
  if (!head) return null;

  const rows = await sheetRows(sql, id);

  const sheet = foldSheetLines(rows, head.next_product_no);

  const slug = customerSlug(head.customer_name);
  return {
    head: {
      id: head.id,
      customerName: head.customer_name ?? '',
      currencyCode: head.currency_code,
    },
    products: sheet.products,
    warehouses: sheet.warehouses,
    poWarehouses: sheet.poWarehouses,
    filenameStem: slug ? `${head.id}-${slug}` : head.id,
  };
}

// Vendor bid sheet: one row per product on its category's worksheet
// (RAM/SSD/HDD/Other tabs), with a clickable item-photo URL and a blank Unit
// Price column. The vendor fills it and the manager round-trips it through
// POST /:id/price-import/preview — the parser reads every tab.
sellOrders.get('/:id/price-template', requireAccess('sellorders.view'), async (c) => {
  const data = await loadSellOrderSheetData(getDb(c.env), c.req.param('id'));
  if (!data) return c.json({ error: 'Not found' }, 404);

  const buf = await buildPriceTemplateWorkbook(data.head, data.products);
  return xlsxResponse(buf, datedFilename(`${data.filenameStem}-price-template`));
});

// The picking side of the same order: per-warehouse checklist tabs, price-free
// and never sent to a vendor — which is why it is its own download and not a
// tab on the bid sheet (user-requested 2026-09-07).
//
// ?groupBy=po cuts the same checklist one tab per PO per warehouse;
// ?warehouse=<short> (or 'Unassigned') narrows either shape to one warehouse.
sellOrders.get('/:id/packing-list', requireAccess('sellorders.view'), async (c) => {
  const data = await loadSellOrderSheetData(getDb(c.env), c.req.param('id'));
  if (!data) return c.json({ error: 'Not found' }, 404);

  // Lines held at 0 have no row on either list, and a workbook without a
  // sheet is a file Excel calls corrupt.
  if (data.warehouses.length === 0) {
    return c.json({ error: 'there is nothing to pack — no product on this order is above 0' }, 400);
  }
  const byPo = c.req.query('groupBy') === 'po';
  const only = c.req.query('warehouse');
  const keep = (w: { warehouse: string }) => !only || w.warehouse === only;
  const warehouses = data.warehouses.filter(keep);
  if (only && warehouses.length === 0) {
    return c.json({ error: `No products in warehouse ${only} on this order` }, 400);
  }

  const buf = byPo
    ? await buildPackingListByPoWorkbook(data.head, data.poWarehouses.filter(keep))
    : await buildPackingListWorkbook(data.head, warehouses);
  const suffix = `${byPo ? '-by-po' : ''}${only ? `-${customerSlug(only)}` : ''}`;
  return xlsxResponse(buf, datedFilename(`${data.filenameStem}-packing-list${suffix}`));
});

// Vendor price import, step 1 of 2: parse an uploaded bid sheet and report how
// its rows match this order's products — by canonical part number, never by
// cell position. Writes nothing; the manager applies the matched prices
// through the edit form, whose save (PATCH /:id) owns FX, guards, and audit.

sellOrders.post('/:id/price-import/preview', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const id = c.req.param('id');
  const sql = getDb(c.env);

  const head = (await sql<{ id: string; status: string; currency_code: string }[]>`
    SELECT id, status, currency_code FROM sell_orders WHERE id = ${id} LIMIT 1
  `)[0];
  if (!head) return c.json({ error: 'Not found' }, 404);
  // Same lock the edit form honors: a Done/Closed order's prices are final.
  if (head.status === 'Done' || head.status === 'Closed') {
    return c.json({ error: `prices are locked on a ${head.status} order` }, 409);
  }

  // Our own bid sheet is priced in the order's currency; the upload's list
  // currency is the Market import's concern, not this one's.
  const upload = await readPriceSheetUpload(
    await c.req.formData().catch(() => null), { condition: true },
  );
  if (!upload.ok) return c.json(upload.body, upload.status);

  const lines = (await sql`
    SELECT label, part_number, qty,
           unit_price::float AS unit_price,
           source_unit_price::float AS source_unit_price
    FROM sell_order_lines
    -- A line held at 0 is left off the bid sheet, so it can't be missing from it.
    WHERE sell_order_id = ${id} AND qty > 0
    ORDER BY position
  `) as SellOrderLineRow[];
  const products = groupOrderProducts(lines, head.currency_code === 'CNY');

  return c.json({ currency: head.currency_code, ...matchPriceRows(upload.rows, products) });
});

// Sync to Market: records the chosen parts' saved prices, at the manager's
// percent, as this order's `bid:<order>` readings. The order itself is not
// touched, and closing it withdraws them.
sellOrders.post('/:id/market-sync', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const id = c.req.param('id');

  const body = (await c.req.json().catch(() => null)) as
    { percent?: unknown; parts?: unknown; linesVersion?: unknown } | null;
  const percent = body?.percent;
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent <= 0 || percent > 100) {
    return c.json({ error: 'percent must be above 0 and at most 100' }, 400);
  }
  const parts = body?.parts;
  if (
    !Array.isArray(parts) || parts.length === 0 || parts.length > 1000
    || parts.some(p => typeof p !== 'string' || p.trim() === '' || p.length > 200)
  ) {
    return c.json({ error: 'parts must be a non-empty array of part numbers' }, 400);
  }
  const seenVersion = body?.linesVersion;
  if (seenVersion !== undefined && typeof seenVersion !== 'string') {
    return c.json({ error: 'linesVersion must be a string' }, 400);
  }

  const outcome = await getDb(c.env).begin(async (tx) => {
    const head = (await tx<{ status: string }[]>`
      SELECT status FROM sell_orders WHERE id = ${id} LIMIT 1 FOR UPDATE
    `)[0];
    if (!head) return { kind: 'notFound' as const };
    if (head.status === 'Done' || head.status === 'Closed') {
      return { kind: 'locked' as const, status: head.status };
    }
    // The manager confirmed the prices the dialog showed, not whatever the
    // lines hold by now.
    if (seenVersion !== undefined) {
      const now = await tx<VersionedLine[]>`
        SELECT id, qty, unit_price::float AS unit_price, warehouse_id
        FROM sell_order_lines WHERE sell_order_id = ${id}`;
      if (linesVersion(now) !== seenVersion) return { kind: 'linesChanged' as const };
    }
    const { recorded } = await syncMarketPrices(tx, id, u.id, parts as string[], percent);
    return { kind: 'ok' as const, recorded, marketSyncedParts: await syncedBidParts(tx, id) };
  });
  if (outcome.kind === 'notFound') return c.json({ error: 'Not found' }, 404);
  if (outcome.kind === 'locked') {
    return c.json({ error: `prices are locked on a ${outcome.status} order` }, 409);
  }
  if (outcome.kind === 'linesChanged') {
    return c.json({ error: 'the products on this order changed since you opened it — reload it and sync again', code: 'lines_changed' }, 409);
  }
  return c.json({ recorded: outcome.recorded, marketSyncedParts: outcome.marketSyncedParts });
});

// Field gates — fail fast with a clean 400 rather than letting a malformed
// line reach the uuid cast, the NOT NULL columns or the sell_order_lines CHECK
// (qty>=0, unit_price>=0) and surface as a 500. A saved order may hold a line
// at 0 rather than remove it, which would renumber the lines after it; a new
// order still needs at least 1 of everything. Which lot lines of a save are
// new is checked under the lock in PATCH; a typed line has no identity apart
// from its fields, qty included, so a typed 0 is the editor's to refuse.
// The list and export sum an order's qty as an int; one typed line near the
// int ceiling overflows that sum and breaks both pages for everyone.
const MAX_LINE_QTY = 100_000;

function lineInputError(lines: readonly unknown[], opts: { allowZeroQty?: boolean } = {}): string | null {
  for (const l of lines) {
    if (typeof l !== 'object' || l === null) return 'each line must be an object';
    const { inventoryId, category, label, qty, unitPrice } = l as Record<string, unknown>;
    if (inventoryId != null && (typeof inventoryId !== 'string' || !UUID_RE.test(inventoryId))) {
      return 'inventoryId must be a uuid';
    }
    if (typeof category !== 'string' || category.trim() === '') return 'category is required on every line';
    if (typeof label !== 'string') return 'label is required on every line';
    const minQty = opts.allowZeroQty ? 0 : 1;
    if (!Number.isInteger(qty) || (qty as number) < minQty) {
      return opts.allowZeroQty ? 'qty must be a whole number, 0 or more' : 'qty must be a positive integer';
    }
    if ((qty as number) > MAX_LINE_QTY) return `qty must be at most ${MAX_LINE_QTY}`;
    if (!Number.isFinite(unitPrice) || (unitPrice as number) < 0) return 'unitPrice must be ≥ 0';
  }
  return null;
}

// Create a new sell order from a set of inventory lines. The manager picks
// items off the Inventory page (or the Sell Orders page's "New from inventory"
// CTA) and the draft modal POSTs the result here. We snapshot each line's
// label / part_number / category so the sell order keeps its historical shape
// even if the upstream inventory row changes later.
sellOrders.post('/', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const sql = getDb(c.env);

  const body = (await c.req.json().catch(() => null)) as
    | { customerId: string; lines: DraftLineInput[]; notes?: string; currency?: string }
    | null;
  if (!body || !body.customerId || !Array.isArray(body.lines) || body.lines.length === 0) {
    return c.json({ error: 'customerId and at least one product required' }, 400);
  }
  if (typeof body.customerId !== 'string' || !UUID_RE.test(body.customerId)) {
    return c.json({ error: 'customerId must be a uuid' }, 400);
  }
  // Currency is per-order; every line is quoted in it. Default USD keeps the
  // common path unchanged. unitPrice on each line is the NATIVE price.
  const currency: SupportedCurrency = body.currency === undefined ? 'USD' : body.currency as SupportedCurrency;
  if (!isSupportedCurrency(currency)) {
    return c.json({ error: 'unsupported currency' }, 400);
  }
  const lineErr = lineInputError(body.lines);
  if (lineErr) return c.json({ error: lineErr }, 400);

  const result = await createSellOrderDraft(sql, {
    customerId: body.customerId,
    currency,
    notes: body.notes ?? null,
    lines: body.lines,
    actorUserId: u.id,
    source: 'manager',
  });
  if (!result.ok) {
    return c.json({
      error: result.error,
      ...(result.conflict ? { code: 'committed_elsewhere', conflict: result.conflict } : {}),
    }, 400);
  }
  return c.json({ ok: true, id: result.id }, 201);
});

// A line as the editor saves it: the row it was, when it was on the order —
// the rewrite below replaces every row, and the id is how a line keeps its
// place in the numbering through it.
type SaveLineInput = DraftLineInput & { id?: string | null };

// The # each saved line is written with. A line that was on the order keeps
// its own — found by the row the editor says it was, else by its lot, else (a
// hand-typed line saved without its row) by its text — so neither an edit nor
// the rewrite moves it. Anything else is new and is numbered after the save
// (assignSellProductNos).
async function carriedProductNos(
  tx: SqlLike, orderId: string,
): Promise<(l: SaveLineInput) => number | null> {
  const rows = await tx<{
    id: string; inventory_id: string | null; product_no: number | null;
    category: string; label: string; sub_label: string | null; part_number: string | null;
    condition: string | null; warehouse_id: string | null;
  }[]>`
    SELECT id, inventory_id, product_no, category, label, sub_label, part_number, condition, warehouse_id
    FROM sell_order_lines WHERE sell_order_id = ${orderId}`;
  const byRow = new Map(rows.map((r) => [r.id, r.product_no]));
  const lowest = (m: Map<string, number>, k: string, no: number | null) => {
    if (no == null) return;
    const had = m.get(k);
    if (had == null || no < had) m.set(k, no);
  };
  const typedKey = (l: {
    category: string; label: string; subLabel?: string | null; partNumber?: string | null;
    condition?: string | null; warehouseId?: string | null;
  }) => JSON.stringify([
    l.category, l.label, l.subLabel ?? null, l.partNumber ?? null, l.condition ?? null, l.warehouseId ?? null,
  ]);
  const byLot = new Map<string, number>();
  const byText = new Map<string, number>();
  for (const r of rows) {
    if (r.inventory_id) lowest(byLot, r.inventory_id.toLowerCase(), r.product_no);
    else {
      lowest(byText, typedKey({
        ...r, subLabel: r.sub_label, partNumber: r.part_number, warehouseId: r.warehouse_id,
      }), r.product_no);
    }
  }
  return (l) => {
    if (typeof l.id === 'string' && byRow.has(l.id)) return byRow.get(l.id)!;
    const lot = l.inventoryId?.toLowerCase();
    if (lot) return byLot.get(lot) ?? null;
    return byText.get(typedKey(l)) ?? null;
  };
}

// What the release before 0170 numbered a line by (sell_order_lines.append_batch),
// still written so a rollback to it moves no #: a line keeps its own — by row,
// else by lot — and a line new to an order past Draft gets the next batch. Drop
// it with legacyNumbers.
async function appendBatches(
  tx: SqlLike, orderId: string, status: string,
): Promise<(l: SaveLineInput) => number | null> {
  const rows = await tx<{ id: string; inventory_id: string | null; append_batch: number | null }[]>`
    SELECT id, inventory_id, append_batch FROM sell_order_lines WHERE sell_order_id = ${orderId}`;
  const byRow = new Map(rows.map((r) => [r.id, r.append_batch]));
  const byLot = new Map<string, number | null>();
  for (const r of rows) {
    if (!r.inventory_id) continue;
    const lot = r.inventory_id.toLowerCase();
    const had = byLot.get(lot);
    if (!byLot.has(lot) || r.append_batch === null || (had != null && r.append_batch < had)) {
      byLot.set(lot, r.append_batch);
    }
  }
  const next = status === 'Draft'
    ? null
    : rows.reduce((max, r) => Math.max(max, r.append_batch ?? 0), 0) + 1;
  return (l) => {
    if (typeof l.id === 'string' && byRow.has(l.id)) return byRow.get(l.id)!;
    const lot = l.inventoryId?.toLowerCase();
    if (lot && byLot.has(lot)) return byLot.get(lot)!;
    return next;
  };
}

// Edit an existing sell order. Status / discount / notes are simple COALESCE
// updates. Optionally the manager can also re-pick the customer and rewrite the
// whole line set (same builder UI as a new order) — those edits replace
// sell_order_lines wholesale and are blocked once the order is Done or Closed.
sellOrders.patch('/:id', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const id = c.req.param('id');
  const body = (await c.req.json().catch(() => null)) as
    | { status?: string; notes?: string;
        customerId?: string; lines?: SaveLineInput[]; currency?: string;
        linesVersion?: unknown; amendReason?: unknown }
    | null;
  if (!body) return c.json({ error: 'invalid body' }, 400);
  const amendReason = parseAmendReason(body.amendReason);
  if (amendReason === undefined) return c.json({ error: 'amendReason must be text of at most 500 characters' }, 400);
  if (body.linesVersion !== undefined && typeof body.linesVersion !== 'string') {
    return c.json({ error: 'linesVersion must be a string' }, 400);
  }
  // Status transitions are owned exclusively by POST /:id/status — that route
  // takes a FOR UPDATE row lock + an idempotency guard, so a Done order can't
  // be reverted (or be transitioned twice from a double-submit). The PATCH
  // handler used to COALESCE `status` straight onto the row, which bypassed
  // both protections. Reject explicitly so the caller has to go through the
  // dedicated endpoint.
  if (body.status !== undefined) {
    return c.json({ error: 'Use POST /:id/status to change status' }, 400);
  }
  // Currency can only change as part of a full line rewrite — line USD values
  // are re-snapshotted at the new rate, so the new native prices must come with
  // it. (The edit UI always resends the line set when the currency toggles.)
  if (body.currency !== undefined) {
    if (!isSupportedCurrency(body.currency)) {
      return c.json({ error: 'unsupported currency' }, 400);
    }
    if (body.lines === undefined) {
      return c.json({ error: 'lines required when changing currency' }, 400);
    }
  }
  if (body.customerId !== undefined
      && (typeof body.customerId !== 'string' || !UUID_RE.test(body.customerId))) {
    return c.json({ error: 'customerId must be a uuid' }, 400);
  }
  const sql = getDb(c.env);

  const editsStructure = body.customerId !== undefined || body.lines !== undefined
    || body.currency !== undefined;

  // Unlocked read: it answers 404 and picks the currency to fetch FX for. The
  // status is re-read under the row lock below, which is the check that holds.
  const current = (await sql<{ status: string; currency_code: string }[]>`
    SELECT status, currency_code FROM sell_orders WHERE id = ${id} LIMIT 1
  `)[0];
  if (!current) return c.json({ error: 'Not found' }, 404);
  if (editsStructure && STRUCTURE_LOCKED_STATUSES.has(current.status)) {
    return c.json({ error: `cannot edit products or customer of a ${current.status} order` }, 409);
  }
  if (editsStructure && AMEND_STATUSES.has(current.status) && !amendReason) {
    return c.json({ error: amendRequiredMsg(current.status), code: 'amend_required' }, 409);
  }

  // Resolve FX outside the transaction (a cold-cache frankfurter fetch must not
  // run while the sell_orders row lock is held). Only a line rewrite needs a
  // fresh rate; currency is the caller's new one, else the order's stored one.
  const fxCurrency = (body.currency ?? current.currency_code) as SupportedCurrency;
  const preFx: FxLookup | null = body.lines !== undefined
    ? await getLatestRateToUsd(sql, fxCurrency)
    : null;

  if (body.lines !== undefined && (!Array.isArray(body.lines) || body.lines.length === 0)) {
    return c.json({ error: 'at least one product required' }, 400);
  }
  if (Array.isArray(body.lines)) {
    const lineErr = lineInputError(body.lines, { allowZeroQty: true });
    if (lineErr) return c.json({ error: lineErr }, 400);
  }

  type Outcome =
    | { code: 400 | 404 | 409; msg: string; errCode?: string }
    | { code: 200; linesVersion: string | null };
  const outcome: Outcome = await sql.begin(async (tx): Promise<Outcome> => {
    // Snapshot BEFORE state for diffing. Lock the header row so a concurrent
    // edit can't slip an event we'd then miss; lines are read consistently
    // inside the same tx so no extra lock is needed.
    const beforeHead = (await tx<{
      status: string; notes: string | null; customer_id: string;
      currency_code: string;
    }[]>`
      SELECT status, notes, customer_id, currency_code
      FROM sell_orders WHERE id = ${id} LIMIT 1 FOR UPDATE
    `)[0];
    if (!beforeHead) return { code: 404, msg: 'Not found' };
    // Under the lock: a status move to Done committed between the read above
    // and here would otherwise let this rewrite the record of what was sold.
    if (editsStructure && STRUCTURE_LOCKED_STATUSES.has(beforeHead.status)) {
      return { code: 409, msg: `cannot edit products or customer of a ${beforeHead.status} order` };
    }
    if (editsStructure && AMEND_STATUSES.has(beforeHead.status) && !amendReason) {
      return { code: 409, msg: amendRequiredMsg(beforeHead.status), errCode: 'amend_required' };
    }
    // A line rewrite re-snapshots every line's USD value at the current rate.
    // Currency is the explicit new one (validated above) or the order's
    // existing one when only qty/price changed. `preFx` is null without a
    // line rewrite.
    const effectiveCurrency = (body.currency ?? beforeHead.currency_code) as SupportedCurrency;
    const fx = preFx;
    // preFx was fetched for the currency read before the lock; a concurrent
    // currency change would have the lines priced at the wrong rate.
    if (fx && effectiveCurrency !== fxCurrency) {
      return { code: 409, msg: 'sell order currency changed while saving — reload and retry' };
    }
    const beforeLines = body.lines !== undefined
      ? await tx<SOLineSnap[]>`
          SELECT inventory_id, qty, unit_price::float AS unit_price, condition,
                 category, label, sub_label, part_number, warehouse_id
          FROM sell_order_lines WHERE sell_order_id = ${id} ORDER BY position
        `
      : [];
    if (body.lines !== undefined && typeof body.linesVersion === 'string') {
      const now = await tx<VersionedLine[]>`
        SELECT id, qty, unit_price::float AS unit_price, warehouse_id
        FROM sell_order_lines WHERE sell_order_id = ${id}`;
      if (linesVersion(now) !== body.linesVersion) {
        return {
          code: 409, errCode: 'lines_changed',
          msg: 'the products on this order changed since you opened it — reload it and make your edit again',
        };
      }
    }
    if (body.lines !== undefined) {
      // A 0 is how a line already on the order keeps its # once its lot has
      // gone, so validateSellLines passes it unchecked. A lot new to the order
      // has to come with at least 1, or a stale or made-up id reaches the FK.
      const onOrder = new Set(beforeLines.flatMap(l => (l.inventory_id ? [l.inventory_id.toLowerCase()] : [])));
      if (body.lines.some(l => l.qty === 0 && l.inventoryId && !onOrder.has(l.inventoryId.toLowerCase()))) {
        return { code: 400, msg: 'a new product needs a qty of at least 1 — only a lot already on the order can be held at 0' };
      }
      // Same sellability check as POST, run inside the tx with FOR UPDATE.
      // This order is excluded so keeping its own already-committed lines
      // doesn't trip the one-open-sell-order-per-line rule.
      const err = await validateSellLines(tx, body.lines, id);
      if (err) return { code: 400, msg: err };
    }
    await tx`
      UPDATE sell_orders SET
        notes          = COALESCE(${body.notes ?? null}, notes),
        customer_id    = COALESCE(${body.customerId ?? null}, customer_id),
        currency_code  = COALESCE(${fx ? effectiveCurrency : null}, currency_code),
        fx_rate_to_usd = COALESCE(${fx ? fx.rate : null}, fx_rate_to_usd),
        fx_source      = COALESCE(${fx ? fx.source : null}, fx_source),
        -- A line rewrite replaces the priced set wholesale, so the negotiated
        -- baseline no longer describes this order — clear the adjustment badge.
        -- The price_adjusted events stay in the immutable timeline.
        pre_adjust_native_total = CASE WHEN ${body.lines !== undefined}
                                       THEN NULL ELSE pre_adjust_native_total END,
        adjusted_at    = CASE WHEN ${body.lines !== undefined}
                              THEN NULL ELSE adjusted_at END,
        adjusted_by    = CASE WHEN ${body.lines !== undefined}
                              THEN NULL ELSE adjusted_by END,
        updated_at     = NOW()
      WHERE id = ${id}
    `;
    if (body.lines !== undefined && fx) {
      const isNonUsd = effectiveCurrency !== 'USD';
      // Lines an older instance rewrote mid-deploy carry no #: store the ones
      // they show before carrying them across this rewrite.
      await healSellProductNos(tx, id);
      const carriedNo = await carriedProductNos(tx, id);
      const batchFor = await appendBatches(tx, id, beforeHead.status);
      await tx`DELETE FROM sell_order_lines WHERE sell_order_id = ${id}`;
      for (let i = 0; i < body.lines.length; i++) {
        const l = body.lines[i];
        const unitPriceUsd = isNonUsd ? convertToUsd(l.unitPrice, fx.rate) : l.unitPrice;
        await insertSellOrderLine(tx, id, {
          inventoryId: l.inventoryId ?? null,
          category: l.category,
          label: l.label,
          subLabel: l.subLabel ?? null,
          partNumber: l.partNumber ?? null,
          qty: l.qty,
          unitPriceUsd,
          warehouseId: l.warehouseId ?? null,
          condition: l.condition ?? null,
          position: i,
          sourceCurrency: isNonUsd ? effectiveCurrency : null,
          sourceUnitPrice: isNonUsd ? l.unitPrice : null,
          sourceFxRate: isNonUsd ? fx.rate : null,
          productNo: carriedNo(l),
          appendBatch: batchFor(l),
        });
      }
      await assignSellProductNos(tx, id);
      // A tick belongs to a line on the order: one left behind by a removed
      // line would read as packed when its lot is added back.
      await prunePackRows(tx, id);
      await retractUnpricedBids(tx, id);
    }

    // Diff events — emitted only when something actually changed.
    const afterHead = (await tx<{ notes: string | null; customer_id: string; currency_code: string }[]>`
      SELECT notes, customer_id, currency_code
      FROM sell_orders WHERE id = ${id} LIMIT 1
    `)[0];
    const metaChanges: AuditChange[] = diff(
      beforeHead as unknown as Record<string, unknown>,
      afterHead as unknown as Record<string, unknown>,
      META_FIELDS_SO,
    );
    if (editsStructure && AMEND_STATUSES.has(beforeHead.status)) {
      await writeSellOrderEvent(tx, id, u.id, 'amended', { reason: amendReason });
    }
    if (metaChanges.length > 0) {
      await writeSellOrderEvent(tx, id, u.id, 'meta_changed', { changes: metaChanges });
    }

    if (body.lines !== undefined) {
      const afterLines = await tx<SOLineSnap[]>`
        SELECT inventory_id, qty, unit_price::float AS unit_price, condition,
               category, label, sub_label, part_number, warehouse_id
        FROM sell_order_lines WHERE sell_order_id = ${id} ORDER BY position
      `;
      const lineDiff = diffSellOrderLines(beforeLines as unknown as SOLineSnap[],
                                          afterLines as unknown as SOLineSnap[]);
      for (const snap of lineDiff.added) {
        await writeSellOrderEvent(tx, id, u.id, 'line_added', { snapshot: snap });
      }
      for (const snap of lineDiff.removed) {
        await writeSellOrderEvent(tx, id, u.id, 'line_removed', { snapshot: snap });
      }
      for (const e of lineDiff.edited) {
        await writeSellOrderEvent(tx, id, u.id, 'line_edited', {
          inventoryId: e.inventoryId, changes: e.changes, snapshot: e.snapshot,
        });
      }
    }
    // The editor's next save in this session is checked against what this one
    // wrote, not what it loaded.
    const after = body.lines !== undefined
      ? linesVersion(await tx<VersionedLine[]>`
          SELECT id, qty, unit_price::float AS unit_price, warehouse_id
          FROM sell_order_lines WHERE sell_order_id = ${id}`)
      : null;
    return { code: 200, linesVersion: after };
  });
  if (outcome.code !== 200) {
    return c.json({ error: outcome.msg, ...(outcome.errCode ? { code: outcome.errCode } : {}) }, outcome.code);
  }
  return c.json({ ok: true, linesVersion: outcome.linesVersion });
});

// Part or all of some lines, moved to another open sell order or a new Draft.
// Which lots go is the caller's choice: the page shows them before it asks.
sellOrders.post('/:id/move-lines', readsOpenTo('sellorders.view'), async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    lines?: { id?: unknown; qty?: unknown }[]; linesVersion?: unknown; unitPrice?: unknown;
    to?: { orderId?: unknown; customerId?: unknown }; amendReason?: unknown;
  } | null;
  if (!body || !Array.isArray(body.lines) || body.lines.length === 0) {
    return c.json({ error: 'at least one product required' }, 400);
  }
  const lines: { id: string; qty: number }[] = [];
  for (const l of body.lines) {
    if (typeof l?.id !== 'string' || !UUID_RE.test(l.id)) return c.json({ error: 'line id must be a uuid' }, 400);
    if (!Number.isInteger(l.qty) || (l.qty as number) < 0) return c.json({ error: 'qty must be a whole number' }, 400);
    lines.push({ id: l.id.toLowerCase(), qty: l.qty as number });
  }
  if (new Set(lines.map(l => l.id)).size !== lines.length) return c.json({ error: 'a line is named twice' }, 400);
  if (typeof body.linesVersion !== 'string') return c.json({ error: 'linesVersion required' }, 400);
  const { orderId, customerId } = body.to ?? {};
  if ((orderId === undefined) === (customerId === undefined)) {
    return c.json({ error: 'name one sell order or one customer to move to' }, 400);
  }
  if (orderId !== undefined && typeof orderId !== 'string') return c.json({ error: 'orderId must be a string' }, 400);
  if (customerId !== undefined && (typeof customerId !== 'string' || !UUID_RE.test(customerId))) {
    return c.json({ error: 'customerId must be a uuid' }, 400);
  }
  const amendReason = parseAmendReason(body.amendReason);
  if (amendReason === undefined) return c.json({ error: 'amendReason must be text of at most 500 characters' }, 400);
  const price = body.unitPrice ?? null;
  if (price !== null && (typeof price !== 'number' || !Number.isFinite(price) || price < 0)) {
    return c.json({ error: 'unitPrice must be ≥ 0' }, 400);
  }

  const id = c.req.param('id');
  const sql = getDb(c.env);
  // Outside the transaction, as PATCH does: a cold cache fetches over the network.
  let fx: FxLookup | null = null;
  if (customerId !== undefined) {
    const [[src], [customer]] = await allLimited([
      () => sql<{ currency_code: SupportedCurrency }[]>`SELECT currency_code FROM sell_orders WHERE id = ${id}`,
      () => sql`SELECT 1 FROM customers WHERE id = ${customerId as string}`,
    ] as const);
    if (!src) return c.json({ error: 'Not found' }, 404);
    if (!customer) return c.json({ error: 'customer not found' }, 400);
    fx = await getLatestRateToUsd(sql, src.currency_code);
  }
  try {
    const moved = await sql.begin(tx => moveSellOrderLinesTx(tx, {
      sourceId: id, lines, linesVersion: body.linesVersion as string,
      to: orderId !== undefined ? { orderId: orderId as string } : { customerId: customerId as string },
      unitPrice: price === null ? null : +(price as number).toFixed(2),
      actorUserId: c.var.user.id,
      amendReason,
    }, fx));
    return c.json({ ok: true, ...moved });
  } catch (e) {
    if (e instanceof MoveRefusal) {
      return c.json({ error: e.message, ...(e.code ? { code: e.code } : {}) }, e.status);
    }
    throw e;
  }
});

// ─── Per-status evidence (note + attachments) ──────────────────────────────
// Three endpoints; all keyed by (sell_order_id, status) where status is one of
// Shipped / Awaiting payment / Done. The frontend's StatusChangeDialog hits
// these live (not on Save), so files persist even if the user cancels the
// surrounding status change.

// Upsert the text note for a single (order, status).
sellOrders.put('/:id/status-meta/:status', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const id = c.req.param('id');
  const status = c.req.param('status');
  const body = (await c.req.json().catch(() => null)) as
    | { note?: string | null; invoiceAmount?: unknown; dueDate?: unknown }
    | null;
  if (!body) return c.json({ error: 'invalid body' }, 400);
  // The invoice's terms belong to the step that sends the invoice; absent
  // keeps what is stored, null clears it.
  const terms = body.invoiceAmount !== undefined || body.dueDate !== undefined;
  if (terms && status !== 'Awaiting payment') {
    return c.json({ error: 'invoice amount and due date belong to Awaiting payment' }, 400);
  }
  const invoiceAmount = body.invoiceAmount;
  if (invoiceAmount !== undefined && invoiceAmount !== null
      && (typeof invoiceAmount !== 'number' || !Number.isFinite(invoiceAmount) || invoiceAmount < 0 || invoiceAmount >= 1e12)) {
    return c.json({ error: 'invoiceAmount must be a number ≥ 0' }, 400);
  }
  const dueDate = body.dueDate;
  if (dueDate !== undefined && dueDate !== null && !isIsoDay(dueDate)) {
    return c.json({ error: 'dueDate must be YYYY-MM-DD' }, 400);
  }
  const sql = getDb(c.env);
  // Ensure the order exists; otherwise the FK upsert silently inserts.
  const [metaStatusSet, exists] = await metaStatusAndOrder(sql, id);
  if (!metaStatusSet.has(status)) return c.json({ error: 'invalid status' }, 400);
  if (!exists) return c.json({ error: 'Not found' }, 404);

  const note = (body.note ?? '').trim() || null;
  await sql.begin(async (tx) => {
    const before = (await tx<{ note: string | null; invoice_amount: number | null; due_date: string | null }[]>`
      SELECT note, invoice_amount::float AS invoice_amount, to_char(due_date, 'YYYY-MM-DD') AS due_date
      FROM sell_order_status_meta
      WHERE sell_order_id = ${id} AND status = ${status} LIMIT 1
    `)[0];
    const amount = invoiceAmount === undefined ? before?.invoice_amount ?? null
      : invoiceAmount === null ? null : +(invoiceAmount as number).toFixed(2);
    const due = dueDate === undefined ? before?.due_date ?? null : dueDate as string | null;
    await tx`
      INSERT INTO sell_order_status_meta (sell_order_id, status, note, invoice_amount, due_date, set_by)
      VALUES (${id}, ${status}, ${note}, ${amount}, ${due}, ${u.id})
      ON CONFLICT (sell_order_id, status)
      DO UPDATE SET note = EXCLUDED.note, invoice_amount = EXCLUDED.invoice_amount,
                    due_date = EXCLUDED.due_date, set_at = NOW(), set_by = EXCLUDED.set_by
    `;
    const changes: [string, unknown, unknown][] = [
      ['note', before?.note ?? null, note],
      ['invoiceAmount', before?.invoice_amount ?? null, amount],
      ['dueDate', before?.due_date ?? null, due],
    ];
    for (const [field, from, to] of changes) {
      if (from !== to) {
        await writeSellOrderEvent(tx, id, u.id, 'status_meta_changed', { status, field, from, to });
      }
    }
  });
  return c.json({ ok: true });
});

function isIsoDay(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

// Statuses whose attachments are payment receipts — eligible for AI rename.
// 'Shipped' evidence is packing/label photos; those keep their name.
const RECEIPT_RENAME_STATUSES = new Set(['Awaiting payment', 'Done']);

// The file out of a multipart upload, fitted to the workspace limits, or the
// response that refuses it. Shared by the evidence and order-level uploads.
async function readUploadedFile(c: Context, sql: SqlClient): Promise<File | Response> {
  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: 'multipart/form-data required' }, 400);
  const file = form.get('file') as File | null;
  if (!(file instanceof File)) return c.json({ error: 'file is required' }, 400);
  // Size cap is workspace-configurable (workspace_settings.upload_max_bytes).
  const { maxBytes, allowedMime } = await getUploadLimits(sql);
  // These files land in the PUBLIC R2 bucket and are served with their
  // declared Content-Type — an unchecked HTML/SVG is a stored-XSS vector.
  // A missing type is rejected (not allowed through as octet-stream).
  if (!file.type || !allowedMime.has(file.type)) {
    return c.json({ error: `unsupported file type: ${file.type || 'unknown'}` }, 415);
  }
  // Oversized images are downscaled to fit the cap rather than rejected —
  // receipts arrive as multi-MB phone screenshots. Non-images (PDF) can't be
  // recompressed and fall through to the 413.
  const fitted = await shrinkImageToFit(file, maxBytes);
  if (fitted.size > maxBytes) {
    return c.json({ error: `file too large (max ${maxBytes} bytes)` }, 413);
  }
  return fitted;
}

// Upload one attachment for (order, status). Multipart with field `file`.
sellOrders.post('/:id/status-meta/:status/attachments', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const id = c.req.param('id');
  const status = c.req.param('status');

  const sql = getDb(c.env);
  const [metaStatusSet, exists] = await metaStatusAndOrder(sql, id);
  if (!metaStatusSet.has(status)) return c.json({ error: 'invalid status' }, 400);
  if (!exists) return c.json({ error: 'Not found' }, 404);

  const fitted = await readUploadedFile(c, sql);
  if (fitted instanceof Response) return fitted;

  const stored = RECEIPT_RENAME_STATUSES.has(status)
    ? await maybeRenameReceipt(c.env, fitted)
    : fitted;

  // R2 upload happens outside the transaction — it's the slow part. A tx open
  // across it would hold a row lock for the whole upload. If the DB INSERT
  // below fails the object is taken back down (nothing else would ever find
  // it), as the PO evidence route does.
  const uploaded = await uploadAttachment(c.env, stored, `sell-orders/${id}/${status}`)
    .catch(e => { log.error('attachment upload', e); return e instanceof StorageUnavailableError ? 'unavailable' as const : null; });
  if (uploaded === 'unavailable') return c.json({ error: 'attachment storage is not configured on this server' }, 503);
  if (!uploaded) return c.json({ error: 'upload failed' }, 502);

  type AttachmentRow = {
    id: string; filename: string; size_bytes: number; mime_type: string;
    delivery_url: string; uploaded_at: Date;
  };
  let row: AttachmentRow;
  try {
    row = await sql.begin(async (tx) => {
    const r = (await tx<AttachmentRow[]>`
      INSERT INTO sell_order_status_attachments
        (sell_order_id, status, filename, size_bytes, mime_type, storage_key, delivery_url, uploaded_by)
      VALUES
        (${id}, ${status}, ${stored.name}, ${stored.size},
         ${stored.type || 'application/octet-stream'},
         ${uploaded.storageKey}, ${uploaded.deliveryUrl}, ${u.id})
      RETURNING id, filename, size_bytes, mime_type, delivery_url, uploaded_at
    `)[0];
    await writeSellOrderEvent(tx, id, u.id, 'status_meta_changed', {
      status, field: 'attachment_added',
      attachmentId: r.id, filename: r.filename, size: r.size_bytes, mime: r.mime_type,
    });
    return r;
    });
  } catch (e) {
    await deleteAttachment(c.env, uploaded.storageKey)
      .catch((err) => log.warn('receipt cleanup after a failed insert', { storageKey: uploaded.storageKey, err }));
    throw e;
  }

  return c.json({
    attachment: {
      id: row.id,
      filename: row.filename,
      size: row.size_bytes,
      mime: row.mime_type,
      url: row.delivery_url,
      uploadedAt: row.uploaded_at,
    },
  });
});

// Remove a single attachment.
sellOrders.delete('/:id/status-meta/:status/attachments/:attachmentId', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const id = c.req.param('id');
  const status = c.req.param('status');
  const attachmentId = c.req.param('attachmentId');

  const sql = getDb(c.env);
  const metaStatusSet = await loadMetaStatuses(sql);
  if (!metaStatusSet.has(status)) return c.json({ error: 'invalid status' }, 400);

  const removed = await sql.begin(async (tx) => {
    const row = (await tx`
      SELECT storage_key, filename FROM sell_order_status_attachments
      WHERE id = ${attachmentId} AND sell_order_id = ${id} AND status = ${status}
      LIMIT 1
    `)[0] as { storage_key: string; filename: string } | undefined;
    if (!row) return null;
    await tx`DELETE FROM sell_order_status_attachments WHERE id = ${attachmentId}`;
    await writeSellOrderEvent(tx, id, u.id, 'status_meta_changed', {
      status, field: 'attachment_removed',
      attachmentId, filename: row.filename,
    });
    return row;
  });

  if (!removed) return c.json({ error: 'Not found' }, 404);
  // R2 delete happens outside the tx — same rationale as upload: slow side
  // effect, kept out of the lock window. Best-effort.
  await deleteAttachment(c.env, removed.storage_key).catch(e => log.error('r2 delete', e));
  return c.json({ ok: true });
});

// ─── Order-level attachments ───────────────────────────────────────────────
// Files that belong to the order rather than to a status transition: the
// marketplace sale record, the invoice sent, a packing list. The page saves
// them live from its Attachments card, so they survive a cancelled edit.
type OrderAttachmentRow = {
  id: string; filename: string; size_bytes: number; mime_type: string;
  delivery_url: string; uploaded_at: Date; uploaded_by_name: string | null;
};
const orderAttachmentJson = (r: OrderAttachmentRow) => ({
  id: r.id,
  filename: r.filename,
  size: r.size_bytes,
  mime: r.mime_type,
  url: r.delivery_url,
  uploadedAt: r.uploaded_at,
  uploadedBy: r.uploaded_by_name,
});

// Upload one attachment. Multipart with field `file`.
sellOrders.post('/:id/attachments', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const id = c.req.param('id');
  const sql = getDb(c.env);
  const exists = (await sql`SELECT 1 FROM sell_orders WHERE id = ${id} LIMIT 1`).length > 0;
  if (!exists) return c.json({ error: 'Not found' }, 404);

  const fitted = await readUploadedFile(c, sql);
  if (fitted instanceof Response) return fitted;

  // R2 first, outside any transaction, as the evidence upload does; the
  // object is taken back down if the INSERT fails.
  const uploaded = await uploadAttachment(c.env, fitted, `sell-orders/${id}/attachments`)
    .catch(e => { log.error('attachment upload', e); return e instanceof StorageUnavailableError ? 'unavailable' as const : null; });
  if (uploaded === 'unavailable') return c.json({ error: 'attachment storage is not configured on this server' }, 503);
  if (!uploaded) return c.json({ error: 'upload failed' }, 502);

  let row: OrderAttachmentRow;
  try {
    row = await sql.begin(async (tx) => {
      const r = (await tx<OrderAttachmentRow[]>`
        INSERT INTO sell_order_attachments
          (sell_order_id, filename, size_bytes, mime_type, storage_key, delivery_url, uploaded_by)
        VALUES
          (${id}, ${fitted.name}, ${fitted.size},
           ${fitted.type || 'application/octet-stream'},
           ${uploaded.storageKey}, ${uploaded.deliveryUrl}, ${u.id})
        RETURNING id, filename, size_bytes, mime_type, delivery_url, uploaded_at,
                  ${u.name}::text AS uploaded_by_name
      `)[0];
      await writeSellOrderEvent(tx, id, u.id, 'attachment_added', {
        attachmentId: r.id, filename: r.filename, size: r.size_bytes, mime: r.mime_type,
      });
      return r;
    });
  } catch (e) {
    await deleteAttachment(c.env, uploaded.storageKey)
      .catch((err) => log.warn('attachment cleanup after a failed insert', { storageKey: uploaded.storageKey, err }));
    throw e;
  }

  return c.json({ attachment: orderAttachmentJson(row) });
});

sellOrders.delete('/:id/attachments/:attachmentId', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const id = c.req.param('id');
  const attachmentId = c.req.param('attachmentId');
  if (!UUID_RE.test(attachmentId)) return c.json({ error: 'Not found' }, 404);
  const sql = getDb(c.env);

  const removed = await sql.begin(async (tx) => {
    const row = (await tx`
      SELECT storage_key, filename FROM sell_order_attachments
      WHERE id = ${attachmentId} AND sell_order_id = ${id}
      LIMIT 1
    `)[0] as { storage_key: string; filename: string } | undefined;
    if (!row) return null;
    await tx`DELETE FROM sell_order_attachments WHERE id = ${attachmentId}`;
    await writeSellOrderEvent(tx, id, u.id, 'attachment_removed', {
      attachmentId, filename: row.filename,
    });
    return row;
  });

  if (!removed) return c.json({ error: 'Not found' }, 404);
  await deleteAttachment(c.env, removed.storage_key).catch(e => log.error('r2 delete', e));
  return c.json({ ok: true });
});

// Statuses in which the negotiated final total may still change. Done is the
// sold historical record and Closed is frozen until reopened — same reasoning
// as the PATCH structural-edit lock; ALLOWED_TRANSITIONS lives in
// services/sellOrderStatus.ts per the status-guard convention (apps/backend/AGENTS.md).
const ADJUSTABLE_STATUSES = new Set(['Draft', 'Packing', 'Shipped', 'Awaiting payment']);

// Negotiated final-price adjustment: the buyer names one final total and we
// prorate the delta across line unit prices server-side (client rounding
// could break the total===Σlines invariant). Works on the read-only view
// modal, so it deliberately does NOT require the caller to resend lines —
// that's why this isn't part of PATCH /:id.
sellOrders.post('/:id/adjust-price', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const id = c.req.param('id');
  const body = (await c.req.json().catch(() => null)) as
    | { targetTotal?: number; amendReason?: unknown }
    | null;
  if (!body || typeof body.targetTotal !== 'number') {
    return c.json({ error: 'targetTotal is required' }, 400);
  }
  const amendReason = parseAmendReason(body.amendReason);
  if (amendReason === undefined) return c.json({ error: 'amendReason must be text of at most 500 characters' }, 400);
  const targetTotal = body.targetTotal;
  const sql = getDb(c.env);

  type Outcome =
    | { kind: 'notFound' }
    | { kind: 'locked'; status: string }
    | { kind: 'amendRequired'; status: string }
    | { kind: 'invalid'; msg: string }
    | { kind: 'done'; fromTotal: number; achievedTotal: number; linesVersion: string };

  const outcome: Outcome = await sql.begin(async (tx): Promise<Outcome> => {
    const cur = (await tx<{
      status: string; currency_code: string; fx_rate_to_usd: number;
    }[]>`
      SELECT status, currency_code, fx_rate_to_usd::float AS fx_rate_to_usd
      FROM sell_orders WHERE id = ${id} LIMIT 1 FOR UPDATE
    `)[0];
    if (!cur) return { kind: 'notFound' };
    if (!ADJUSTABLE_STATUSES.has(cur.status)) {
      return { kind: 'locked', status: cur.status };
    }
    if (AMEND_STATUSES.has(cur.status) && !amendReason) {
      return { kind: 'amendRequired', status: cur.status };
    }

    const lines = await tx<{
      id: string; qty: number; unit_price: number; source_unit_price: number | null;
    }[]>`
      SELECT id, qty, unit_price::float AS unit_price,
             source_unit_price::float AS source_unit_price
      FROM sell_order_lines WHERE sell_order_id = ${id} ORDER BY position
    `;
    const native = lines.map(l => ({
      qty: l.qty,
      price: l.source_unit_price ?? l.unit_price,
    }));
    const invalid = validateTarget(native, targetTotal);
    if (invalid) return { kind: 'invalid', msg: invalid };

    const fromTotal = +native.reduce((a, l) => a + l.qty * l.price, 0).toFixed(2);
    const { prices, achievedTotal } = prorateLines(native, targetTotal);

    // In-place updates keep line ids, positions, and serial/chip snapshots.
    // Non-USD lines re-derive the USD value at the header's frozen rate; the
    // source_* columns keep carrying the native negotiation truth.
    const isNonUsd = cur.currency_code !== 'USD';
    const usdPrices = prices.map((p) => isNonUsd ? convertToUsd(p, cur.fx_rate_to_usd) : p);
    const nativePrices = prices.map((p) => isNonUsd ? p : null);
    // The array casts are load-bearing: on a USD order the native array is all
    // nulls, which carries no type of its own.
    await tx`
      UPDATE sell_order_lines sol
      SET unit_price = v.usd, source_unit_price = v.native
      FROM unnest(${lines.map((l) => l.id)}::uuid[], ${usdPrices}::numeric[],
                  ${nativePrices}::numeric[]) AS v(id, usd, native)
      WHERE sol.id = v.id
    `;

    // Baseline is the first pre-negotiation total; later adjustments only move
    // adjusted_at/by so the badge always compares first-quoted vs current.
    await tx`
      UPDATE sell_orders SET
        pre_adjust_native_total = COALESCE(pre_adjust_native_total, ${fromTotal}),
        adjusted_at = NOW(),
        adjusted_by = ${u.id},
        updated_at  = NOW()
      WHERE id = ${id}
    `;

    const pct = +((achievedTotal / fromTotal - 1) * 100).toFixed(2);
    if (AMEND_STATUSES.has(cur.status)) {
      await writeSellOrderEvent(tx, id, u.id, 'amended', { reason: amendReason, via: 'adjust' });
    }
    await writeSellOrderEvent(tx, id, u.id, 'price_adjusted', {
      fromTotal, toTotal: achievedTotal, requestedTotal: targetTotal,
      currency: cur.currency_code, pct,
    });
    // The prices just moved, so an editor saving again after this needs the
    // version they now carry, or its own adjust reads as someone else's edit.
    const version = linesVersion(await tx<VersionedLine[]>`
      SELECT id, qty, unit_price::float AS unit_price, warehouse_id
      FROM sell_order_lines WHERE sell_order_id = ${id}`);
    return { kind: 'done', fromTotal, achievedTotal, linesVersion: version };
  });

  switch (outcome.kind) {
    case 'notFound': return c.json({ error: 'Not found' }, 404);
    case 'locked':
      return c.json({ error: `cannot adjust price of a ${outcome.status} order` }, 409);
    case 'amendRequired':
      return c.json({ error: amendRequiredMsg(outcome.status), code: 'amend_required' }, 409);
    case 'invalid': return c.json({ error: outcome.msg }, 400);
    case 'done':
      return c.json({ ok: true, achievedTotal: outcome.achievedTotal, linesVersion: outcome.linesVersion });
  }
});
sellOrders.post('/:id/status', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const id = c.req.param('id');
  const body = (await c.req.json().catch(() => null)) as
    | { to: string; from?: string; note?: string; closeReasonId?: string }
    | null;
  if (!body?.to) return c.json({ error: 'to is required' }, 400);
  if (!KNOWN_STATUSES.has(body.to)) {
    return c.json({ error: `unknown status: ${body.to}` }, 400);
  }
  if (body.from !== undefined && !KNOWN_STATUSES.has(body.from)) {
    return c.json({ error: `unknown status: ${body.from}` }, 400);
  }

  // Close requires a structured reason; the note remains optional.
  if (body.to === 'Closed' && !body.closeReasonId) {
    return c.json({ error: 'closeReasonId is required to close' }, 400);
  }

  if (body.to === 'Closed' && !CLOSE_REASONS.has(body.closeReasonId!)) {
    return c.json({ error: 'invalid closeReasonId' }, 400);
  }

  const sql = getDb(c.env);

  // Current-status read, lock check, transition guard, and conditional
  // reopen-note gate MUST all run inside one transaction under FOR UPDATE.
  // Reading status outside the tx let two concurrent Done submits (double
  // click / network retry) both pass and both consume stock.
  const outcome = await sql.begin((tx) => moveSellOrderStatusTx(tx, id, u.id, body));

  if (outcome.kind === 'notFound') return c.json({ error: 'Not found' }, 404);
  if (outcome.kind === 'illegal') {
    return c.json({ error: `illegal transition: ${outcome.from} → ${outcome.to}` }, 409);
  }
  if (outcome.kind === 'idempotent') return c.json({ ok: true, status: outcome.status });
  if (outcome.kind === 'moved') {
    return c.json({ error: `this order is ${outcome.status} now — reload it and try again` }, 409);
  }
  if (outcome.kind === 'notCreator') {
    return c.json({ error: 'only the creator can reopen this order' }, 403);
  }
  if (outcome.kind === 'reopenNeedsNote') {
    return c.json({ error: 'note required to reopen' }, 400);
  }
  if (outcome.kind === 'conflict') return c.json({ error: outcome.msg }, 409);
  if (outcome.kind === 'archived') {
    return c.json({ error: `unarchive this sell order before moving it to ${outcome.to}` }, 409);
  }
  if (outcome.kind === 'needsSignoff') {
    return c.json({
      error: `needs sign-off from ${outcome.missing.join(', ')}`,
      missingSignoff: outcome.missing,
    }, 409);
  }
  return c.json({ ok: true, status: body.to });
});

// ── Archive / unarchive a Sell Order.
//
// Archive is a reversible "hide from default list" flag (sell_orders.archived_at).
// Manager-only (sell-orders is a manager-only surface throughout). The handler
// runs inside sql.begin with a row-level lock so concurrent archive +
// unarchive can't race, and so the audit event is only committed if the flag
// flip succeeds.
type SOCtx = Context<{ Bindings: Env; Variables: { user: User } }>;

async function setSellOrderArchived(c: SOCtx, archive: boolean) {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const id = c.req.param('id') as string;
  const sql = getDb(c.env);

  type Outcome =
    | { kind: 'notFound' }
    | { kind: 'isDraft' }
    | { kind: 'isCommitted' }
    | { kind: 'noChange' }
    | { kind: 'ok' };

  const outcome: Outcome = await sql.begin(async (tx): Promise<Outcome> => {
    const existing = (await tx`
      SELECT status, archived_at FROM sell_orders WHERE id = ${id} LIMIT 1 FOR UPDATE
    `)[0] as { status: string; archived_at: string | null } | undefined;
    if (!existing) return { kind: 'notFound' };
    const wasArchived = existing.archived_at !== null;
    if (wasArchived === archive) return { kind: 'noChange' };
    // Archive-only: a Draft reached by reopening an archived Closed order must
    // still be unarchivable, or it could never return to the inbox.
    if (archive && proposalSellStatuses().includes(existing.status)) return { kind: 'isDraft' };
    // A committed order still reserves its units, and archived ones drop out
    // of the inbox — the stock would stay held by an order nobody sees.
    if (archive && committedSellStatuses().includes(existing.status)) {
      return { kind: 'isCommitted' };
    }

    if (archive) {
      await tx`UPDATE sell_orders SET archived_at = NOW() WHERE id = ${id}`;
    } else {
      await tx`UPDATE sell_orders SET archived_at = NULL WHERE id = ${id}`;
    }
    await writeSellOrderEvent(
      tx, id, u.id,
      archive ? 'archived' : 'unarchived',
      {},
    );
    return { kind: 'ok' };
  });

  if (outcome.kind === 'notFound') return c.json({ error: 'Not found' }, 404);
  if (outcome.kind === 'isDraft') {
    return c.json({ error: 'Draft or Packing sell orders cannot be archived — delete instead' }, 403);
  }
  if (outcome.kind === 'isCommitted') {
    return c.json({ error: 'close or complete this sell order before archiving it' }, 409);
  }
  if (outcome.kind === 'noChange') {
    return c.json({ error: archive ? 'Sell order is already archived' : 'Sell order is not archived' }, 409);
  }
  return c.json({ ok: true });
}

sellOrders.post('/:id/archive',   c => setSellOrderArchived(c, true));
sellOrders.post('/:id/unarchive', c => setSellOrderArchived(c, false));

// ── Manager sign-off. Signing approves the order as it stands and only
// unlocks Done (the gate is in POST /:id/status); a manager signs for
// themselves alone. Open orders only: a Done order's sign-offs are its
// record, and a Closed one is reopened before it is signed again.
//
// A signature names the version it approves — the fingerprint the page read —
// so an edit landing between the manager's review and the click can't be
// signed for them unseen.
async function setSignoff(c: SOCtx, signing: boolean) {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const id = c.req.param('id') as string;
  let reviewed: string | null = null;
  if (signing) {
    const body = (await c.req.json().catch(() => null)) as { fingerprint?: unknown } | null;
    if (typeof body?.fingerprint !== 'string') {
      return c.json({ error: 'fingerprint is required — sign from the order as you read it' }, 400);
    }
    reviewed = body.fingerprint;
  }
  const sql = getDb(c.env);

  type Outcome =
    | { kind: 'notFound' }
    | { kind: 'locked'; status: string }
    | { kind: 'changed' }
    | { kind: 'done'; signoff: SignoffState };

  const outcome: Outcome = await sql.begin(async (tx): Promise<Outcome> => {
    // The row lock orders this against a PATCH or a Done on the same order.
    const cur = (await tx<{ status: string }[]>`
      SELECT status FROM sell_orders WHERE id = ${id} LIMIT 1 FOR UPDATE
    `)[0];
    if (!cur) return { kind: 'notFound' };
    if (!openSellStatuses().includes(cur.status)) return { kind: 'locked', status: cur.status };

    // A second click before the page re-reads signs what is already signed:
    // no new event, and no second round of notifications.
    let signed = false;
    if (signing) {
      const current = (await orderFingerprint(tx, id))!;
      if (current !== reviewed) return { kind: 'changed' };
      signed = (await tx`
        INSERT INTO sell_order_signoffs (sell_order_id, user_id, fingerprint)
        VALUES (${id}, ${u.id}, ${current})
        ON CONFLICT (sell_order_id, user_id) DO UPDATE SET
          fingerprint = EXCLUDED.fingerprint,
          signed_at   = NOW()
        WHERE sell_order_signoffs.fingerprint IS DISTINCT FROM EXCLUDED.fingerprint
        RETURNING 1
      `).length > 0;
      if (signed) await writeSellOrderEvent(tx, id, u.id, 'signed_off', {});
    } else {
      const gone = await tx`
        DELETE FROM sell_order_signoffs WHERE sell_order_id = ${id} AND user_id = ${u.id}
        RETURNING 1
      `;
      if (gone.length > 0) await writeSellOrderEvent(tx, id, u.id, 'signoff_withdrawn', {});
    }

    const signoff = await signoffState(tx, id);
    if (signed) {
      const signer = signoff.managers.find(m => m.id === u.id)?.name ?? u.name;
      for (const m of missingSigners(signoff.managers)) {
        if (m.id === u.id) continue;
        await notify(tx, {
          userId: m.id,
          kind: 'sell_order_signoff',
          icon: 'check',
          title: `${signer} signed off sell order ${id}`,
          body: 'Your sign-off is needed before it can be marked Done.',
        });
      }
    }
    return { kind: 'done', signoff };
  });

  switch (outcome.kind) {
    case 'notFound': return c.json({ error: 'Not found' }, 404);
    case 'locked':
      return c.json({ error: `cannot change sign-off on a ${outcome.status} order` }, 409);
    case 'changed':
      return c.json({ error: 'this sell order changed since you opened it — reload it and review it again' }, 409);
    case 'done': return c.json({ signoff: outcome.signoff });
  }
}

sellOrders.post('/:id/signoff', (c) => setSignoff(c, true));
sellOrders.delete('/:id/signoff', (c) => setSignoff(c, false));

// ── Audit timeline for a single sell order.
sellOrders.get('/:id/events', requireAccess('sellorders.view'), async (c) => {
  const id = c.req.param('id');
  const sql = getDb(c.env);

  const exists = (await sql`SELECT 1 FROM sell_orders WHERE id = ${id} LIMIT 1`)[0];
  if (!exists) return c.json({ error: 'Not found' }, 404);

  const rows = await sql`
    SELECT e.id, e.kind, e.detail, e.created_at,
           act.id AS actor_id, act.name AS actor_name, act.initials AS actor_initials
    FROM sell_order_events e
    LEFT JOIN users act ON act.id = e.actor_id
    WHERE e.sell_order_id = ${id}
    ORDER BY e.created_at ASC, e.id ASC
  ` as Array<{
    id: string;
    kind: string;
    detail: Record<string, unknown>;
    created_at: string;
    actor_id: string | null;
    actor_name: string | null;
    actor_initials: string | null;
  }>;

  // The audit detail stores the raw `customer_id` UUID in meta_changed diffs.
  // Resolve those to customer names so the timeline reads "Acme Corp", not a
  // UUID. Batch the lookup across the whole timeline to keep it one query.
  const customerIds = new Set<string>();
  for (const r of rows) {
    if (r.kind !== 'meta_changed') continue;
    const changes = (r.detail?.changes as Array<{ field: string; from: unknown; to: unknown }>) ?? [];
    for (const ch of changes) {
      if (ch.field !== 'customer_id') continue;
      if (typeof ch.from === 'string') customerIds.add(ch.from);
      if (typeof ch.to === 'string') customerIds.add(ch.to);
    }
  }
  const customerNames = new Map<string, string>();
  if (customerIds.size > 0) {
    const names = await sql`
      SELECT id, name FROM customers WHERE id = ANY(${[...customerIds]}::uuid[])
    ` as Array<{ id: string; name: string }>;
    for (const n of names) customerNames.set(n.id, n.name);
  }
  const resolveCustomer = (v: unknown): unknown =>
    typeof v === 'string' && customerNames.has(v) ? customerNames.get(v) : v;

  return c.json({
    events: rows.map(r => {
      let detail = r.detail;
      if (r.kind === 'meta_changed' && customerNames.size > 0) {
        const changes = (detail?.changes as Array<{ field: string; from: unknown; to: unknown }>) ?? [];
        detail = {
          ...detail,
          changes: changes.map(ch =>
            ch.field === 'customer_id'
              ? { ...ch, from: resolveCustomer(ch.from), to: resolveCustomer(ch.to) }
              : ch),
        };
      }
      return {
        id: r.id,
        kind: r.kind,
        detail,
        createdAt: r.created_at,
        actor: r.actor_id
          ? { id: r.actor_id, name: r.actor_name ?? '', initials: r.actor_initials ?? '' }
          : null,
      };
    }),
  });
});

export default sellOrders;
