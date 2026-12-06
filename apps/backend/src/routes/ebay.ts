import { Hono } from 'hono';
import { ebayItemUrl, normalizeEbayOrderId, parseEbayListingRef } from '@recycle-erp/shared';
import type postgres from 'postgres';
import { getDb, type SqlLike } from '../db';
import { allLimited } from '../lib/concurrency';
import { nextHumanId } from '../lib/id-seq';
import { getLatestRateToUsd } from '../lib/fx';
import { inventoryLabel, inventorySpec } from '../lib/inventoryLabel';
import { linePhotos, type LinePhoto } from '../lib/linePhotos';
import { requireEbayDesk } from '../lib/role';
import { ebayRemainingSql } from '../lib/sellCommitment';
import {
  clampLimit, cursorTs, cursorTsParam, cursorTsSelect, decodeCursor, encodeCursor, escapeLike, UUID_RE,
} from '../lib/pagination';
import {
  allowSlowEbayTx, ebayFailure, isUnavailable, openEbay, pickAccountDefaults, missingDefaults, requireEbay,
  saveAccountDefaults,
} from '../ebay/connection';
import type { EbayOffer } from '../ebay/client';
import { PublishRefusal, prepareOfferTx, publishPreparedTx, revisePriceTx, withdrawTx } from '../ebay/publish';
import {
  BATCH_STATUSES, BatchRefusal, cancelBatchTx, createBatchTx, decideBatchTx, type BatchStatus,
} from '../services/ebayBatches';
import { checkLotsFreeTx, endListingTx, LotRefusal, lotStock, markListedTx } from '../services/ebayListings';
import { createSellOrderDraftTx } from '../services/sellOrderCreate';
import { moveSellOrderStatusTx } from '../services/sellOrderStatus';
import type { Env, User } from '../types';

// The eBay desk. A manager sends part of an inventory lot to eBay as one or
// more listings; the eBay operator posts them, records what sold and ends what
// didn't. A confirmed sale becomes a sell order to the customer "eBay" at
// Awaiting payment, so stock, revenue and commission run through the sell-order
// path as for any other sale. Listing JSON never carries cost, supplier or
// purchaser: the operator's role exists to keep those out of reach.
const ebay = new Hono<{ Bindings: Env; Variables: { user: User } }>()
  .use('*', requireEbayDesk);

type ListingStatus = 'Offered' | 'Queued' | 'Listed' | 'Sold' | 'Ended';
const LISTING_STATUSES: readonly ListingStatus[] = ['Queued', 'Listed', 'Sold', 'Ended'];

// Sold and Ended are final for the desk: a listing's sales live on as sell
// orders, and an ended item goes back on eBay as a new listing. The one way
// back is a sale undone by closing its sell order, which puts a Sold listing
// Listed again (releaseEbaySalesTx).
// An Offered listing is a batch line its worker hasn't answered: only the
// batch moves it (services/ebayBatches.ts).
const ALLOWED_TRANSITIONS: Record<ListingStatus, Set<ListingStatus>> = {
  Offered: new Set(),
  Queued: new Set(['Listed', 'Ended']),
  Listed: new Set(['Sold', 'Ended']),
  Sold:   new Set(),
  Ended:  new Set(),
};

// 'cancelled' is a manager taking back a listing nobody posted yet.
const END_REASONS = new Set(['no_buyer', 'damaged', 'sold_elsewhere', 'other', 'cancelled']);

const MAX_TEXT = 4000;
const MAX_SHORT = 200;
const MAX_QTY = 100_000;
const MAX_AMOUNT = 1_000_000_000;
const MAX_PARTS = 50;
// How far apart a hand-recorded sale and the one eBay reports may be and
// still look like the same sale: a hand record is dated when it was typed.
const DUPLICATE_WINDOW_DAYS = 7;
const DAY_MS = 86_400_000;

type EventKind =
  | 'created' | 'edited' | 'listed' | 'sale_detected' | 'sale_confirmed' | 'sale_dismissed' | 'sold' | 'ended';

async function writeEvent(
  tx: SqlLike, listingId: string, actorId: string, kind: EventKind,
  f: { from?: string | null; to?: string | null; note?: string | null; detail?: Record<string, unknown> } = {},
): Promise<void> {
  await tx`
    INSERT INTO ebay_listing_events (listing_id, kind, from_status, to_status, note, detail, actor_id)
    VALUES (${listingId}, ${kind}, ${f.from ?? null}, ${f.to ?? null}, ${f.note ?? null},
            ${tx.json((f.detail ?? {}) as never)}, ${actorId})
  `;
}

async function writeInventoryEvent(
  tx: SqlLike, lineId: string, actorId: string, kind: 'ebay_listed', detail: Record<string, unknown>,
): Promise<void> {
  await tx`
    INSERT INTO inventory_events (order_line_id, actor_id, kind, detail)
    VALUES (${lineId}, ${actorId}, ${kind}, ${tx.json(detail as never)})
  `;
}

// A refusal inside a transaction that has already written: thrown, so the
// transaction rolls back, and turned into a 409 by the handler.
class EbayRefusal extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 422 | 502 | 503, message: string,
    // eBay's own errors, when it was eBay that refused.
    readonly ebay?: unknown[],
    // Anything else the page needs to offer a way on.
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'EbayRefusal';
  }
}

// A desk action that also changes the item on eBay (ebay/publish.ts) throws
// eBay's refusal from inside its transaction, rolling the ERP's side back;
// it is answered like any other refusal, with eBay's errors verbatim.
async function refusing<T>(run: () => Promise<T>): Promise<T | EbayRefusal> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof EbayRefusal) return e;
    if (e instanceof PublishRefusal) return new EbayRefusal(e.status, e.message);
    if (e instanceof LotRefusal) return new EbayRefusal(e.status, e.message, undefined, { inventoryId: e.inventoryId });
    if (e instanceof BatchRefusal) return new EbayRefusal(e.status, e.message);
    const f = ebayFailure(e);
    if (f) return new EbayRefusal(f.status, f.body.error, f.body.ebay);
    // Two people linking the same eBay item # at once: the index decides.
    const pg = e as { code?: string; constraint_name?: string };
    if (pg?.code === '23505' && pg.constraint_name === 'ebay_listings_item_id_key') {
      return new EbayRefusal(409, 'that eBay item # is already linked to another listing');
    }
    throw e;
  }
}

const refusalBody = (r: EbayRefusal) => ({ error: r.message, ...(r.ebay ? { ebay: r.ebay } : {}), ...(r.extra ?? {}) });

// ── Input parsing ───────────────────────────────────────────────────────────

const textOrNull = (v: unknown, max: number): string | null | undefined => {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' || v.length > max) return undefined;
  return v.trim() === '' ? null : v.trim();
};

// null = absent; undefined = invalid.
function parseAmount(v: unknown): number | null | undefined {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n < 0 || n > MAX_AMOUNT) return undefined;
  return Math.round(n * 100) / 100;
}

const isQty = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_QTY;

type PartInput = { qty: number; listPrice: number; spec: string | null; title: string | null };

function parseParts(raw: unknown, min: number): PartInput[] | string {
  if (!Array.isArray(raw) || raw.length < min || raw.length > MAX_PARTS) {
    return min > 1 ? `name between ${min} and ${MAX_PARTS} parts` : `name between 1 and ${MAX_PARTS} listings`;
  }
  const out: PartInput[] = [];
  for (const r of raw as unknown[]) {
    const p = (r ?? {}) as Record<string, unknown>;
    if (!isQty(p.qty)) return `each qty must be a whole number from 1 to ${MAX_QTY}`;
    const listPrice = parseAmount(p.listPrice);
    if (listPrice === undefined || listPrice === null) return 'each listing needs a listPrice of 0 or more';
    const spec = textOrNull(p.spec, MAX_SHORT);
    const title = textOrNull(p.title, MAX_SHORT);
    if (spec === undefined || title === undefined) return `spec and title are text of at most ${MAX_SHORT} characters`;
    out.push({ qty: p.qty, listPrice, spec, title });
  }
  return out;
}

// eBay item numbers are all digits. However the listing was given (the
// number, or a link from the site or the app), one canonical URL is stored.
const ITEM_ID_RE = /^\d{6,20}$/;
const LINK_ERRORS = {
  empty: 'ebayUrl is empty: paste the eBay listing link',
  not_ebay: 'ebayUrl must be an eBay listing link, like https://www.ebay.com/itm/256712340987',
  no_item: 'that eBay link has no item number in it: copy the link of the listing itself (ebay.com/itm/…)',
} as const;

// ── Reading listings ────────────────────────────────────────────────────────

type ListingRow = {
  id: string; status: ListingStatus; qty: number; remaining: number; list_price: number;
  title: string | null; spec: string | null; condition: string | null; notes: string | null;
  ebay_sku: string; ebay_offer_id: string | null; ebay_item_id: string | null; ebay_url: string | null;
  end_reason: string | null; end_note: string | null;
  listed_at: Date | null; ended_at: Date | null; sold_out_at: Date | null; created_at: Date; updated_at: Date;
  detected_sales: number; cursor_ts: string;
  created_by_id: string | null; created_by_name: string | null;
  batch_id: string | null; assignee_id: string | null; assignee_name: string | null;
  line_id: string | null; order_id: string | null; product_no: number | null;
  category: string | null; brand: string | null; capacity: string | null; generation: string | null;
  type: string | null; classification: string | null; rank: string | null; speed: string | null;
  interface: string | null; form_factor: string | null; description: string | null;
  line_condition: string | null; health: number | null; rpm: number | null; part_number: string | null;
  scan_image_id: string | null; scan_image_url: string | null;
  warehouse_id: string | null; warehouse_short: string | null;
};

// Product identity only: no cost, supplier, PO owner or money from the PO.
function listingFrom(sql: SqlLike): postgres.PendingQuery<postgres.Row[]> {
  return sql`
    SELECT el.id, el.status, el.qty, ${ebayRemainingSql(sql, sql`el`)} AS remaining,
           el.list_price::float AS list_price, el.title, el.spec, el.condition, el.notes,
           el.ebay_sku, el.ebay_offer_id, el.ebay_item_id, el.ebay_url, el.end_reason, el.end_note,
           el.listed_at, el.ended_at, el.sold_out_at, el.created_at, el.updated_at,
           ${cursorTsSelect(sql, sql`el.created_at`)} AS cursor_ts,
           (SELECT COUNT(*)::int FROM ebay_sales d WHERE d.listing_id = el.id AND d.status = 'Detected')
             AS detected_sales,
           cb.id AS created_by_id, cb.name AS created_by_name,
           el.batch_id, el.assignee_id, asg.name AS assignee_name,
           l.id AS line_id, l.order_id, l.product_no, l.category, l.brand, l.capacity, l.generation,
           l.type, l.classification, l.rank, l.speed, l.interface, l.form_factor, l.description,
           l.condition AS line_condition, l.health::float AS health, l.rpm, l.part_number,
           l.scan_image_id, ls.delivery_url AS scan_image_url,
           w.id AS warehouse_id, w.short AS warehouse_short
    FROM ebay_listings el
    LEFT JOIN users cb ON cb.id = el.created_by
    LEFT JOIN users asg ON asg.id = el.assignee_id
    LEFT JOIN order_lines l ON l.id = el.inventory_id
    LEFT JOIN orders o ON o.id = l.order_id
    LEFT JOIN warehouses w ON w.id = COALESCE(l.warehouse_id, o.warehouse_id)
    LEFT JOIN LATERAL (
      SELECT delivery_url FROM label_scans WHERE cf_image_id = l.scan_image_id ORDER BY created_at LIMIT 1
    ) ls ON TRUE
  `;
}

type SiblingRow = {
  id: string; inventory_id: string; spec: string | null; status: string; qty: number; remaining: number;
};

// Photos and the lot's other listings, for a page of rows at once.
async function listingExtras(sql: SqlLike, rows: ListingRow[]) {
  const lineIds = [...new Set(rows.map(r => r.line_id).filter((x): x is string => x !== null))];
  if (lineIds.length === 0) return { photos: new Map<string, LinePhoto[]>(), siblings: new Map<string, SiblingRow[]>() };
  const [photoRows, siblingRows] = await Promise.all([
    sql<{
      id: string; order_line_id: string; filename: string; mime_type: string; delivery_url: string; uploaded_at: Date;
    }[]>`
      SELECT id, order_line_id, filename, mime_type, delivery_url, uploaded_at
      FROM order_line_photos WHERE order_line_id = ANY(${lineIds}::uuid[])
      ORDER BY order_line_id, position, uploaded_at
    `,
    sql<SiblingRow[]>`
      SELECT el.id, el.inventory_id, el.spec, el.status, el.qty, ${ebayRemainingSql(sql, sql`el`)} AS remaining
      FROM ebay_listings el WHERE el.inventory_id = ANY(${lineIds}::uuid[])
      ORDER BY el.created_at, el.id
    `,
  ]);
  const photos = new Map<string, LinePhoto[]>();
  for (const p of photoRows) {
    const list = photos.get(p.order_line_id) ?? [];
    list.push({
      id: p.id, url: p.delivery_url, source: 'upload', filename: p.filename, mime: p.mime_type,
      uploadedAt: String(p.uploaded_at),
    });
    photos.set(p.order_line_id, list);
  }
  const siblings = new Map<string, SiblingRow[]>();
  for (const s of siblingRows) siblings.set(s.inventory_id, [...(siblings.get(s.inventory_id) ?? []), s]);
  return { photos, siblings };
}

const daysBetween = (from: Date, to: Date) => Math.max(0, Math.floor((to.getTime() - from.getTime()) / DAY_MS));

function listingJson(
  r: ListingRow, extras: Awaited<ReturnType<typeof listingExtras>>, now: Date,
) {
  const attrs = r.line_id ? {
    category: r.category!, brand: r.brand, capacity: r.capacity, generation: r.generation, type: r.type,
    classification: r.classification, rank: r.rank, speed: r.speed, interface: r.interface,
    form_factor: r.form_factor, description: r.description, condition: r.line_condition,
    health: r.health, rpm: r.rpm,
  } : null;
  const shelfEnd = r.ended_at ?? r.sold_out_at ?? now;
  return {
    id: r.id,
    listingNo: r.id,
    status: r.status,
    qty: r.qty,
    soldQty: r.qty - r.remaining,
    // Below zero on a Sold listing eBay sold past its qty, which offers nothing.
    remaining: Math.max(0, r.remaining),
    listPrice: r.list_price,
    title: r.title,
    spec: r.spec,
    condition: r.condition,
    notes: r.notes,
    ebay: { sku: r.ebay_sku, offerId: r.ebay_offer_id, itemId: r.ebay_item_id, url: r.ebay_url },
    endReason: r.end_reason,
    endNote: r.end_note,
    detectedSales: r.detected_sales,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    listedAt: r.listed_at,
    endedAt: r.ended_at,
    soldOutAt: r.sold_out_at,
    daysListed: r.listed_at ? daysBetween(r.listed_at, shelfEnd) : null,
    daysWaiting: r.status === 'Queued' ? daysBetween(r.created_at, now) : null,
    createdBy: r.created_by_id ? { id: r.created_by_id, name: r.created_by_name } : null,
    batchId: r.batch_id,
    assignee: r.assignee_id ? { id: r.assignee_id, name: r.assignee_name } : null,
    product: attrs ? {
      category: attrs.category,
      label: inventoryLabel(attrs) || null,
      subLabel: inventorySpec(attrs),
      partNumber: r.part_number,
      brand: r.brand,
      capacity: r.capacity,
      condition: r.line_condition,
    } : null,
    warehouse: r.warehouse_id ? { id: r.warehouse_id, short: r.warehouse_short } : null,
    photos: r.line_id ? linePhotos(r, extras.photos.get(r.line_id)) : [],
    lot: r.line_id ? {
      inventoryId: r.line_id,
      orderId: r.order_id,
      productNo: r.product_no,
      otherListings: (extras.siblings.get(r.line_id) ?? []).filter(s => s.id !== r.id).map(s => ({
        id: s.id, listingNo: s.id, spec: s.spec, status: s.status, qty: s.qty, remaining: Math.max(0, s.remaining),
      })),
    } : null,
  };
}

// The tab bar's numbers: every listing, not the page loaded. "To confirm"
// counts sales, which is the operator's unit of work there.
async function listingCounts(sql: SqlLike, scope: postgres.PendingQuery<postgres.Row[]>) {
  const [byStatus, [{ detected }], [{ batches }]] = await Promise.all([
    sql<{ status: ListingStatus; n: number }[]>`
      SELECT el.status, COUNT(*)::int AS n FROM ebay_listings el
      WHERE ${scope} AND el.status <> 'Offered' GROUP BY el.status`,
    sql<{ detected: number }[]>`
      SELECT COUNT(*)::int AS detected FROM ebay_sales s JOIN ebay_listings el ON el.id = s.listing_id
      WHERE s.status = 'Detected' AND ${scope}`,
    sql<{ batches: number }[]>`
      SELECT COUNT(DISTINCT el.batch_id)::int AS batches FROM ebay_listings el
      WHERE el.status = 'Offered' AND ${scope}`,
  ]);
  const counts: Record<Exclude<ListingStatus, 'Offered'> | 'ToConfirm' | 'Batches', number> = {
    Queued: 0, Listed: 0, ToConfirm: detected, Sold: 0, Ended: 0, Batches: batches,
  };
  for (const r of byStatus) counts[r.status as Exclude<ListingStatus, 'Offered'>] = r.n;
  return counts;
}

// Whose listings a desk user works: a manager every one, anyone else the
// shared desk (no assignee) and what was handed to them. `?assignee=` narrows
// it: me, none (the shared desk) or a member's id.
function deskScope(
  sql: SqlLike, u: User, assignee: string | undefined,
): postgres.PendingQuery<postgres.Row[]> | null {
  const own = u.role === 'manager' ? sql`TRUE` : sql`(el.assignee_id IS NULL OR el.assignee_id = ${u.id})`;
  if (!assignee) return own;
  if (assignee === 'me') return sql`${own} AND el.assignee_id = ${u.id}`;
  if (assignee === 'none') return sql`${own} AND el.assignee_id IS NULL`;
  if (!UUID_RE.test(assignee)) return null;
  return sql`${own} AND el.assignee_id = ${assignee}`;
}

// A listing handed to one worker is theirs alone to work; a manager may act
// on any. The assignee is set when the listing is made and never changes, so
// reading it outside the action's transaction is safe.
async function listingIsOthers(sql: SqlLike, u: User, listingId: string): Promise<string | null> {
  if (u.role === 'manager') return null;
  const [row] = await sql<{ assignee_id: string | null; name: string | null }[]>`
    SELECT el.assignee_id, u.name FROM ebay_listings el LEFT JOIN users u ON u.id = el.assignee_id
    WHERE el.id = ${listingId}
  `;
  return row?.assignee_id && row.assignee_id !== u.id ? (row.name ?? 'someone else') : null;
}

ebay.use('/listings/:id/*', async (c, next) => {
  const owner = await listingIsOthers(getDb(c.env), c.var.user, c.req.param('id'));
  if (owner) return c.json({ error: `this listing is on ${owner}'s desk` }, 403);
  return next();
});

// ?status=Queued|Listed|Sold|Ended|ToConfirm (ToConfirm: listings with a
// detected sale waiting), ?q= searches the EB-#, eBay item #, title, spec and
// part number. Keyset paging on (created_at, id), newest first.
ebay.get('/listings', async (c) => {
  const sql = getDb(c.env);
  const status = c.req.query('status');
  if (status && status !== 'ToConfirm' && !LISTING_STATUSES.includes(status as ListingStatus)) {
    return c.json({ error: `unknown status: ${status}` }, 400);
  }
  const scope = deskScope(sql, c.var.user, c.req.query('assignee'));
  if (!scope) return c.json({ error: 'assignee must be me, none or a member id' }, 400);
  const statusFrag = !status ? sql`el.status <> 'Offered'`
    : status === 'ToConfirm'
      ? sql`EXISTS (SELECT 1 FROM ebay_sales d WHERE d.listing_id = el.id AND d.status = 'Detected')`
      : sql`el.status = ${status}`;
  const q = (c.req.query('q') ?? '').trim().slice(0, 200);
  const like = `%${escapeLike(q)}%`;
  const qFrag = q
    ? sql`(el.id ILIKE ${like} OR el.ebay_item_id ILIKE ${like} OR el.title ILIKE ${like}
           OR el.spec ILIKE ${like} OR l.part_number ILIKE ${like})`
    : sql`TRUE`;
  const limit = clampLimit(c.req.query('limit'), 50, 200);
  const cursor = decodeCursor(c.req.query('cursor'));
  const afterTs = cursorTs(cursor);
  const cursorFrag = afterTs && cursor
    ? sql`(el.created_at, el.id) < (${cursorTsParam(sql, afterTs)}, ${cursor.id})`
    : sql`TRUE`;

  const [rows, counts] = await Promise.all([
    sql<ListingRow[]>`
      ${listingFrom(sql)}
      WHERE ${scope} AND ${statusFrag} AND ${qFrag} AND ${cursorFrag}
      ORDER BY el.created_at DESC, el.id DESC
      LIMIT ${limit + 1}
    `,
    listingCounts(sql, scope),
  ]);
  const hasMore = rows.length > limit;
  const slice = hasMore ? rows.slice(0, limit) : rows;
  const extras = await listingExtras(sql, slice);
  const now = new Date();
  const last = slice[slice.length - 1];
  return c.json({
    rows: slice.map(r => listingJson(r, extras, now)),
    counts,
    nextCursor: hasMore && last ? encodeCursor({ ts: last.cursor_ts, id: last.id }) : null,
  });
});

type SaleRow = {
  id: string; listing_id: string; qty: number; unit_price: number; fees: number | null;
  ebay_order_id: string | null; ebay_line_item_id: string | null; buyer: string | null; sold_at: Date;
  status: string; sell_order_id: string | null; confirmed_at: Date | null;
  confirmed_by_id: string | null; confirmed_by_name: string | null; created_at: Date;
};

function saleFrom(sql: SqlLike) {
  return sql`
    SELECT s.id, s.listing_id, s.qty, s.unit_price::float AS unit_price, s.fees::float AS fees,
           s.ebay_order_id, s.ebay_line_item_id, s.buyer, s.sold_at,
           s.status, s.sell_order_id, s.confirmed_at, s.created_at,
           u.id AS confirmed_by_id, u.name AS confirmed_by_name
    FROM ebay_sales s LEFT JOIN users u ON u.id = s.confirmed_by
  `;
}

const saleJson = (s: SaleRow) => ({
  id: s.id, listingId: s.listing_id, qty: s.qty, unitPrice: s.unit_price, fees: s.fees,
  ebayOrderId: s.ebay_order_id, ebayLineItemId: s.ebay_line_item_id, buyer: s.buyer, soldAt: s.sold_at,
  status: s.status, sellOrderId: s.sell_order_id, confirmedAt: s.confirmed_at,
  confirmedBy: s.confirmed_by_id ? { id: s.confirmed_by_id, name: s.confirmed_by_name } : null,
  createdAt: s.created_at,
});

ebay.get('/listings/:id', async (c) => {
  const sql = getDb(c.env);
  const id = c.req.param('id');
  const row = (await sql<ListingRow[]>`${listingFrom(sql)} WHERE el.id = ${id} LIMIT 1`)[0];
  if (!row) return c.json({ error: 'Not found' }, 404);
  const extras = await listingExtras(sql, [row]);
  const [stock, sales, events] = await allLimited([
    () => (row.line_id ? lotStock(sql, row.line_id) : Promise.resolve(null)),
    () => sql<SaleRow[]>`${saleFrom(sql)} WHERE s.listing_id = ${id} ORDER BY s.sold_at DESC, s.id`,
    () => sql<{
      id: string; kind: EventKind; from_status: string | null; to_status: string | null; note: string | null;
      detail: Record<string, unknown>; created_at: Date; actor_id: string | null; actor_name: string | null;
    }[]>`
      SELECT e.id, e.kind, e.from_status, e.to_status, e.note, e.detail, e.created_at,
             u.id AS actor_id, u.name AS actor_name
      FROM ebay_listing_events e LEFT JOIN users u ON u.id = e.actor_id
      WHERE e.listing_id = ${id} ORDER BY e.created_at, e.id
    `,
  ]);
  const json = listingJson(row, extras, new Date());
  return c.json({
    listing: {
      ...json,
      // The lot's units as the reservation counts them, so the desk can flag a
      // lot whose numbers don't add up.
      lot: json.lot && { ...json.lot, stock },
      sales: sales.map(saleJson),
      events: events.map(e => ({
        id: e.id, kind: e.kind, from: e.from_status, to: e.to_status, note: e.note, detail: e.detail,
        at: e.created_at, actor: e.actor_id ? { id: e.actor_id, name: e.actor_name } : null,
      })),
      allowedTo: [...ALLOWED_TRANSITIONS[row.status]],
    },
  });
});

// The "Sales to confirm" queue: each detected sale beside the listing it would
// draw from. ?status= picks another queue (Confirmed, Dismissed).
ebay.get('/sales', async (c) => {
  const sql = getDb(c.env);
  const status = c.req.query('status') ?? 'Detected';
  if (!['Detected', 'Confirmed', 'Dismissed'].includes(status)) return c.json({ error: `unknown status: ${status}` }, 400);
  const limit = clampLimit(c.req.query('limit'), 50, 200);
  const scope = deskScope(sql, c.var.user, c.req.query('assignee'));
  if (!scope) return c.json({ error: 'assignee must be me, none or a member id' }, 400);
  const sales = await sql<(SaleRow & {
    listing_status: string; listing_title: string | null; listing_spec: string | null; listing_remaining: number;
    twin_id: string | null; twin_sell_order_id: string | null;
    dismissed_note: string | null; dismissed_via: string | null; dismissed_seen: boolean;
  })[]>`
    SELECT x.*, el.status AS listing_status, el.title AS listing_title, el.spec AS listing_spec,
           GREATEST(${ebayRemainingSql(sql, sql`el`)}, 0) AS listing_remaining,
           tw.id AS twin_id, tw.sell_order_id AS twin_sell_order_id,
           dm.note AS dismissed_note, dm.via AS dismissed_via, dm.seen IS NOT NULL AS dismissed_seen
    FROM (${saleFrom(sql)} WHERE s.status = ${status}) x
    JOIN ebay_listings el ON el.id = x.listing_id
    -- The same test as manualTwin, which confirm enforces.
    LEFT JOIN LATERAL (
      SELECT m.id, m.sell_order_id FROM ebay_sales m
      WHERE x.status = 'Detected' AND m.listing_id = x.listing_id AND m.id <> x.id AND m.status = 'Confirmed'
        AND m.ebay_line_item_id IS NULL AND m.qty = x.qty
        AND m.sold_at BETWEEN x.sold_at - make_interval(days => ${DUPLICATE_WINDOW_DAYS})
                          AND x.sold_at + make_interval(days => ${DUPLICATE_WINDOW_DAYS})
      ORDER BY m.created_at LIMIT 1
    ) tw ON TRUE
    -- Why it was set aside: restore refuses eBay's own cancellations.
    LEFT JOIN LATERAL (
      SELECT e.note, e.detail->>'via' AS via, TRUE AS seen FROM ebay_listing_events e
      WHERE x.status = 'Dismissed' AND e.listing_id = x.listing_id AND e.kind = 'sale_dismissed'
        AND e.detail->>'saleId' = x.id::text
      ORDER BY e.created_at DESC, e.id DESC LIMIT 1
    ) dm ON TRUE
    WHERE ${scope}
    ORDER BY x.sold_at DESC, x.id
    LIMIT ${limit}
  `;
  return c.json({
    sales: sales.map(s => ({
      ...saleJson(s),
      listing: {
        id: s.listing_id, status: s.listing_status, title: s.listing_title, spec: s.listing_spec,
        remaining: s.listing_remaining,
      },
      possibleDuplicateOf: s.twin_id ? { saleId: s.twin_id, sellOrderId: s.twin_sell_order_id } : null,
      dismissedReason: s.dismissed_seen ? { note: s.dismissed_note, via: s.dismissed_via } : null,
    })),
  });
});

// ── Creating listings ───────────────────────────────────────────────────────

// Several listings from one lot at once: a lot of mixed specs is sold as one
// eBay item per spec. Together with the lot's active listings and its
// committed sell orders they must fit what the lot holds.
ebay.post('/listings', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const body = (await c.req.json().catch(() => null)) as
    | { inventoryId?: unknown; note?: unknown; condition?: unknown; listings?: unknown }
    | null;
  if (!body) return c.json({ error: 'invalid JSON body' }, 400);
  const inventoryId = typeof body.inventoryId === 'string' && UUID_RE.test(body.inventoryId)
    ? body.inventoryId.toLowerCase() : null;
  if (!inventoryId) return c.json({ error: 'inventoryId must be a uuid' }, 400);
  const note = textOrNull(body.note, MAX_TEXT);
  const condition = textOrNull(body.condition, MAX_SHORT);
  if (note === undefined || condition === undefined) return c.json({ error: 'note and condition must be text' }, 400);
  const parts = parseParts(body.listings, 1);
  if (typeof parts === 'string') return c.json({ error: parts }, 400);
  const wanted = parts.reduce((n, p) => n + p.qty, 0);

  const sql = getDb(c.env);
  const outcome = await refusing(() => sql.begin(async (tx) => {
    await checkLotsFreeTx(tx, new Map([[inventoryId, wanted]]));
    const ids: string[] = [];
    for (const p of parts) {
      const id = await nextHumanId(tx, 'EB', 'EB');
      await tx`
        INSERT INTO ebay_listings (id, inventory_id, qty, list_price, title, spec, condition, notes, created_by)
        VALUES (${id}, ${inventoryId}, ${p.qty}, ${p.listPrice}, ${p.title}, ${p.spec}, ${condition}, ${note}, ${u.id})
      `;
      await writeEvent(tx, id, u.id, 'created', {
        to: 'Queued', note, detail: { inventoryId, qty: p.qty, listPrice: p.listPrice, spec: p.spec },
      });
      await writeInventoryEvent(tx, inventoryId, u.id, 'ebay_listed', { listing: id, qty: p.qty });
      ids.push(id);
    }
    return ids;
  }));
  if (outcome instanceof EbayRefusal) return c.json({ error: outcome.message }, outcome.status);
  return c.json({ ids: outcome }, 201);
});

// Break a Queued listing into the eBay items it really is. The listing keeps
// the first part; the rest become new listings from the same lot. Their qty
// adds up to the original's, so the lot's reservation doesn't move.
ebay.post('/listings/:id/split', async (c) => {
  const u = c.var.user;
  const id = c.req.param('id');
  const body = (await c.req.json().catch(() => null)) as { parts?: unknown } | null;
  const parts = parseParts(body?.parts, 2);
  if (typeof parts === 'string') return c.json({ error: parts }, 400);

  const sql = getDb(c.env);
  const outcome = await refusing(() => sql.begin(async (tx) => {
    const cur = (await tx<{
      status: ListingStatus; qty: number; inventory_id: string | null; list_price: number;
      title: string | null; spec: string | null; condition: string | null; notes: string | null;
      created_by: string | null; ebay_sku: string; ebay_offer_id: string | null;
      batch_id: string | null; assignee_id: string | null;
    }[]>`
      SELECT status, qty, inventory_id, list_price::float AS list_price, title, spec, condition, notes, created_by,
             ebay_sku, ebay_offer_id, batch_id, assignee_id
      FROM ebay_listings WHERE id = ${id} FOR UPDATE
    `)[0];
    if (!cur) throw new EbayRefusal(404, 'Not found');
    if (cur.status !== 'Queued') throw new EbayRefusal(409, `only a listing still to post can be split — this one is ${cur.status}`);
    // An offer id on a listing still to post means a publish got as far as
    // eBay: it may be live there for the whole qty, so eBay is asked first.
    if (cur.ebay_offer_id !== null) {
      const { client } = await requireEbay(c.env, tx);
      await allowSlowEbayTx(tx);
      const offer = (await client.getOffers(cur.ebay_sku)).find((o) => o.offerId === cur.ebay_offer_id);
      if (offer?.status === 'PUBLISHED') {
        throw new EbayRefusal(409, 'this listing is already live on eBay — press Publish to record it; a live listing can’t be split');
      }
    }
    const total = parts.reduce((n, p) => n + p.qty, 0);
    if (total !== cur.qty) throw new EbayRefusal(400, `the parts add up to ${total}, the listing holds ${cur.qty}`);
    const [first, ...rest] = parts;
    const ids: string[] = [];
    for (const p of rest) {
      const newId = await nextHumanId(tx, 'EB', 'EB');
      await tx`
        INSERT INTO ebay_listings
          (id, inventory_id, qty, list_price, title, spec, condition, notes, created_by, batch_id, assignee_id)
        VALUES (${newId}, ${cur.inventory_id}, ${p.qty}, ${p.listPrice}, ${p.title ?? cur.title}, ${p.spec},
                ${cur.condition}, ${cur.notes}, ${cur.created_by}, ${cur.batch_id}, ${cur.assignee_id})
      `;
      await writeEvent(tx, newId, u.id, 'created', {
        to: 'Queued', detail: { splitFrom: id, qty: p.qty, listPrice: p.listPrice, spec: p.spec },
      });
      ids.push(newId);
    }
    await tx`
      UPDATE ebay_listings
         SET qty = ${first.qty}, list_price = ${first.listPrice}, spec = ${first.spec},
             title = ${first.title ?? cur.title}, updated_at = NOW()
       WHERE id = ${id}
    `;
    await writeEvent(tx, id, u.id, 'edited', {
      detail: {
        split: ids,
        changes: { qty: { from: cur.qty, to: first.qty }, listPrice: { from: cur.list_price, to: first.listPrice },
                   spec: { from: cur.spec, to: first.spec } },
      },
    });
    return ids;
  }));
  if (outcome instanceof EbayRefusal) return c.json(refusalBody(outcome), outcome.status);
  return c.json({ id, newIds: outcome }, 201);
});

// ── Editing, linking, ending ────────────────────────────────────────────────

// Title, spec, condition, notes and price, and the eBay item # once it is
// posted: linking a Queued listing to its item puts it Listed.
ebay.patch('/listings/:id', async (c) => {
  const u = c.var.user;
  const id = c.req.param('id');
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return c.json({ error: 'invalid JSON body' }, 400);

  const patch: {
    title?: string | null; spec?: string | null; condition?: string | null; notes?: string | null;
    list_price?: number; ebay_item_id?: string; ebay_url?: string;
  } = {};
  for (const [key, col, max] of [
    ['title', 'title', MAX_SHORT], ['spec', 'spec', MAX_SHORT], ['condition', 'condition', MAX_SHORT],
    ['notes', 'notes', MAX_TEXT],
  ] as const) {
    if (body[key] === undefined) continue;
    const v = textOrNull(body[key], max);
    if (v === undefined) return c.json({ error: `${key} must be text of at most ${max} characters` }, 400);
    patch[col] = v;
  }
  if (body.listPrice !== undefined) {
    const p = parseAmount(body.listPrice);
    if (p === undefined || p === null) return c.json({ error: 'listPrice must be a number, 0 or more' }, 400);
    patch.list_price = p;
  }
  if (body.ebayItemId !== undefined) {
    if (typeof body.ebayItemId !== 'string' || !ITEM_ID_RE.test(body.ebayItemId.trim())) {
      return c.json({ error: 'ebayItemId must be the eBay item number (digits)' }, 400);
    }
    patch.ebay_item_id = body.ebayItemId.trim();
  }
  if (body.ebayUrl !== undefined) {
    const ref = typeof body.ebayUrl === 'string' && body.ebayUrl.length <= 2000
      ? parseEbayListingRef(body.ebayUrl) : { error: 'not_ebay' as const };
    if ('error' in ref) return c.json({ error: LINK_ERRORS[ref.error] }, 400);
    if (patch.ebay_item_id !== undefined && patch.ebay_item_id !== ref.itemId) {
      return c.json({ error: `ebayItemId ${patch.ebay_item_id} and the link's item ${ref.itemId} differ` }, 400);
    }
    patch.ebay_item_id = ref.itemId;
    patch.ebay_url = ref.url;
  }
  if (patch.ebay_item_id && patch.ebay_url === undefined) patch.ebay_url = ebayItemUrl(patch.ebay_item_id);
  if (Object.keys(patch).length === 0) return c.json({ error: 'nothing to change' }, 400);

  const sql = getDb(c.env);
  const outcome = await refusing(() => sql.begin(async (tx) => {
    const cur = (await tx<(Record<string, unknown> & {
      status: ListingStatus; ebay_sku: string; ebay_offer_id: string | null;
    })[]>`
      SELECT status, title, spec, condition, notes, list_price::float AS list_price, ebay_item_id, ebay_url,
             ebay_sku, ebay_offer_id
      FROM ebay_listings WHERE id = ${id} FOR UPDATE
    `)[0];
    if (!cur) throw new EbayRefusal(404, 'Not found');
    if (!ALLOWED_TRANSITIONS[cur.status].size) throw new EbayRefusal(409, `a ${cur.status} listing is read-only`);
    if (patch.ebay_item_id) {
      const [taken] = await tx<{ id: string }[]>`
        SELECT id FROM ebay_listings WHERE ebay_item_id = ${patch.ebay_item_id} AND id <> ${id} LIMIT 1
      `;
      if (taken) throw new EbayRefusal(409, `eBay item ${patch.ebay_item_id} is already linked to ${taken.id}`);
    }
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const k of Object.keys(patch) as (keyof typeof patch)[]) {
      if (patch[k] !== cur[k]) changes[k] = { from: cur[k], to: patch[k] };
    }
    if (Object.keys(changes).length === 0) return cur.status;
    const listing = cur.status === 'Queued' && patch.ebay_item_id !== undefined;
    const relink = cur.status === 'Listed' && changes.ebay_item_id !== undefined;
    // A publish that failed part-way left its offer id behind, and a live
    // listing linked to another item has moved off its offer. The item is that
    // offer only if eBay says so; otherwise the id would aim price edits, End
    // and the release recheck at an offer that isn't the live item, so it goes.
    let droppedOfferId: string | null = null;
    if ((listing || relink) && cur.ebay_offer_id !== null) {
      const ctx = await openEbay(c.env, tx);
      let offer: EbayOffer | undefined;
      if (!isUnavailable(ctx)) {
        await allowSlowEbayTx(tx);
        offer = (await ctx.client.getOffers(cur.ebay_sku)).find((o) => o.offerId === cur.ebay_offer_id);
      }
      if (listing && offer?.status === 'PUBLISHED' && offer.listing?.listingId !== patch.ebay_item_id) {
        throw new EbayRefusal(409, `this listing's publish already went live on eBay${offer.listing?.listingId
          ? ` as item ${offer.listing.listingId}` : ''} — press Publish to record it`);
      }
      const isThatItem = offer?.status === 'PUBLISHED' && offer.listing?.listingId === patch.ebay_item_id;
      if (!isThatItem) droppedOfferId = cur.ebay_offer_id;
    }
    // A live item published through the API is repriced on eBay first; if eBay
    // refuses, so does this edit. An offer just dropped is no longer the item.
    const reprice = changes.list_price !== undefined && cur.status === 'Listed'
      && cur.ebay_offer_id !== null && droppedOfferId === null;
    if (reprice) {
      await revisePriceTx(tx, await requireEbay(c.env, tx), {
        ebay_sku: cur.ebay_sku, ebay_offer_id: cur.ebay_offer_id!,
      }, patch.list_price!);
    }
    await tx`
      UPDATE ebay_listings SET ${tx(patch)}, updated_at = NOW()
        ${droppedOfferId ? tx`, ebay_offer_id = NULL, ebay_recheck = FALSE` : tx``}
       WHERE id = ${id}`;
    await writeEvent(tx, id, u.id, 'edited', {
      detail: { changes, ...(reprice ? { ebayRepriced: true } : {}), ...(droppedOfferId ? { droppedOfferId } : {}) },
    });
    if (listing) {
      await markListedTx(tx, id, u.id, { itemId: patch.ebay_item_id!, url: patch.ebay_url! });
      return 'Listed' as const;
    }
    return cur.status;
  }));
  if (outcome instanceof EbayRefusal) return c.json(refusalBody(outcome), outcome.status);
  return c.json({ ok: true, status: outcome });
});

// Not sold: the listing ends and whatever it still offered goes back to stock.
ebay.post('/listings/:id/end', async (c) => {
  const u = c.var.user;
  const id = c.req.param('id');
  const body = (await c.req.json().catch(() => null)) as { reason?: unknown; note?: unknown; forceLocal?: unknown } | null;
  const reason = typeof body?.reason === 'string' ? body.reason : '';
  if (!END_REASONS.has(reason)) return c.json({ error: `reason must be one of: ${[...END_REASONS].join(', ')}` }, 400);
  if (reason === 'cancelled' && u.role !== 'manager') return c.json({ error: 'only a manager can cancel a listing' }, 403);
  const note = textOrNull(body?.note, MAX_TEXT);
  if (note === undefined) return c.json({ error: 'note must be text' }, 400);
  // Ending in the ERP alone, for a listing eBay can't be asked about.
  const forceLocal = body?.forceLocal === true;
  if (forceLocal && u.role !== 'manager') return c.json({ error: 'only a manager can end a listing without eBay' }, 403);
  if (forceLocal && !note) return c.json({ error: 'say in the note how the listing came down on eBay' }, 400);

  const sql = getDb(c.env);
  const outcome = await refusing(() => sql.begin(async (tx) => {
    const cur = (await tx<{
      status: ListingStatus; inventory_id: string | null; remaining: number; detected: number;
      ebay_sku: string; ebay_offer_id: string | null;
    }[]>`
      SELECT el.status, el.inventory_id, ${ebayRemainingSql(tx, tx`el`)} AS remaining, el.ebay_sku, el.ebay_offer_id,
             (SELECT COUNT(*)::int FROM ebay_sales d WHERE d.listing_id = el.id AND d.status = 'Detected') AS detected
      FROM ebay_listings el WHERE el.id = ${id} FOR UPDATE
    `)[0];
    if (!cur) throw new EbayRefusal(404, 'Not found');
    if (!ALLOWED_TRANSITIONS[cur.status].has('Ended')) throw new EbayRefusal(409, `a ${cur.status} listing can't be ended`);
    if (reason === 'cancelled' && cur.status !== 'Queued') {
      throw new EbayRefusal(409, 'only a listing still to post can be cancelled — end it on eBay instead');
    }
    if (cur.detected > 0) throw new EbayRefusal(409, 'confirm or dismiss the sales waiting on this listing first');
    // Anything with an offer comes down on eBay first, a listing still to
    // post included: its publish may have reached eBay without being saved.
    // If eBay won't take it down, the ERP doesn't end it either. When eBay
    // can't be asked (not set up, not connected, sign-in unreadable) or doesn't know the
    // offer (another account's), a manager may end it here alone, having
    // taken it down by hand; while eBay can be asked, it always is.
    let withdrawn: { alreadyEnded: boolean; offerMissing?: true } | null = null;
    let localOnly = false;
    if (cur.ebay_offer_id !== null) {
      const ctx = await openEbay(c.env, tx);
      if (isUnavailable(ctx)) {
        if (!forceLocal) {
          throw new EbayRefusal(ctx.status, `${ctx.error} — or a manager can end it in the ERP only, after ending it on eBay by hand`);
        }
        localOnly = true;
      } else {
        withdrawn = await withdrawTx(tx, ctx, { ebay_sku: cur.ebay_sku, ebay_offer_id: cur.ebay_offer_id });
        if (withdrawn.offerMissing && !forceLocal) {
          throw new EbayRefusal(409, 'the connected eBay account has no offer for this listing (was it published from another account?)'
            + ' — end it on eBay by hand; a manager can then end it in the ERP only');
        }
        localOnly = Boolean(withdrawn.offerMissing);
      }
    }
    await endListingTx(tx, id, u.id, {
      from: cur.status, inventoryId: cur.inventory_id, remaining: cur.remaining, reason, note,
      detail: localOnly ? { ebayWithdrawn: false, forcedLocal: true } : withdrawn ? { ebayWithdrawn: true, ...withdrawn } : {},
    });
    return { returnedQty: cur.remaining, alreadyEnded: withdrawn?.alreadyEnded ?? false };
  }));
  if (outcome instanceof EbayRefusal) return c.json(refusalBody(outcome), outcome.status);
  return c.json({ ok: true, status: 'Ended', ...outcome });
});

// Publish a Queued listing to eBay through the API: inventory item, offer,
// publish, then Listed with the offer, item # and URL. A retry after a partial
// failure reuses what eBay already has (prepareOfferTx).
ebay.post('/listings/:id/publish', async (c) => {
  const u = c.var.user;
  const id = c.req.param('id');
  const sql = getDb(c.env);
  const outcome = await refusing(async () => {
    let ctx = await requireEbay(c.env, sql);
    // Defaults the account lacked when it connected may exist by now.
    if (missingDefaults(ctx.conn).length) {
      await saveAccountDefaults(sql, await pickAccountDefaults(ctx.client));
      ctx = await requireEbay(c.env, sql);
    }
    // Two transactions on purpose: the offer id is committed before the
    // offer is published (prepareOfferTx).
    const prepared = await sql.begin((tx) => prepareOfferTx(tx, ctx, id));
    return sql.begin((tx) => publishPreparedTx(tx, ctx, id, u.id, prepared));
  });
  if (outcome instanceof EbayRefusal) return c.json(refusalBody(outcome), outcome.status);
  return c.json({ ok: true, status: 'Listed', ...outcome });
});

// ── Sales ───────────────────────────────────────────────────────────────────

type SaleInput = {
  qty: number; unitPrice: number; fees: number | null;
  ebayOrderId: string | null; buyer: string | null; soldAt: Date | null;
};

const money = (n: number) => `$${n.toFixed(2)}`;

// What the manager sees on the sell order: where it came from and what eBay
// kept, since the order itself carries only the sale price.
function sellOrderNote(listingId: string, s: SaleInput): string {
  return [
    `eBay sale from ${listingId}`,
    s.ebayOrderId && `eBay order ${s.ebayOrderId}`,
    s.fees !== null && `fees ${money(s.fees)}`,
    s.buyer && `buyer ${s.buyer}`,
  ].filter(Boolean).join(' · ');
}

type ConfirmSale =
  | { existingId: string; notDuplicate?: boolean }
  | { input: SaleInput };

type Twin = { id: string; status: string; sell_order_id: string | null };

// A sale typed in by hand that looks like the one eBay now reports: same
// listing, same qty, within a week, and not yet linked by the sync. Its order
// # is not compared: the sync links an exact match itself, so a hand record
// still unlinked here may carry a mistyped one.
function manualTwin(tx: SqlLike, listingId: string, qty: number, soldAt: Date, exceptId: string) {
  return tx<Twin[]>`
    SELECT id, status, sell_order_id FROM ebay_sales
    WHERE listing_id = ${listingId} AND id <> ${exceptId} AND status = 'Confirmed'
      AND ebay_line_item_id IS NULL AND qty = ${qty}
      AND sold_at BETWEEN ${soldAt}::timestamptz - make_interval(days => ${DUPLICATE_WINDOW_DAYS})
                      AND ${soldAt}::timestamptz + make_interval(days => ${DUPLICATE_WINDOW_DAYS})
    ORDER BY created_at LIMIT 1
  `;
}

// One sale becomes one sell order to customer eBay, at Awaiting payment. Runs
// in the caller's transaction, under the listing's lock: the sale is recorded
// as Confirmed first, which moves its units off the listing's reservation,
// and the order then claims them through the same create and status code as
// any sell order (validateSellLines, ALLOWED_TRANSITIONS). Any refusal throws,
// so nothing of a half-made order survives.
async function confirmSaleTx(
  tx: postgres.TransactionSql, listingId: string, actorId: string, sale: ConfirmSale,
): Promise<{ saleId: string; sellOrderId: string; listingStatus: ListingStatus; remaining: number }> {
  const listing = (await tx<{
    status: ListingStatus; inventory_id: string | null; spec: string | null; remaining: number;
  }[]>`
    -- A Sold listing that took a sale past its qty stays below zero.
    SELECT el.status, el.inventory_id, el.spec, GREATEST(${ebayRemainingSql(tx, tx`el`)}, 0) AS remaining
    FROM ebay_listings el WHERE el.id = ${listingId} FOR UPDATE
  `)[0];
  if (!listing) throw new EbayRefusal(404, 'Not found');
  // A sale eBay itself reported is a fact, whatever the listing has become
  // since: it sold just before the listing came down, or eBay sold more than
  // the ERP thought was left. A number typed in by hand needs a live listing.
  const fromSync = 'existingId' in sale;
  if (listing.status === 'Queued' || listing.status === 'Offered' || (!fromSync && listing.status !== 'Listed')) {
    throw new EbayRefusal(409, `a ${listing.status} listing takes no sales — it has to be on eBay`);
  }
  if (!listing.inventory_id) throw new EbayRefusal(409, 'the inventory lot behind this listing is gone');

  let saleId: string;
  let input: SaleInput;
  if ('existingId' in sale) {
    const row = (await tx<{
      status: string; qty: number; unit_price: number; fees: number | null;
      ebay_order_id: string | null; buyer: string | null; sold_at: Date;
    }[]>`
      SELECT status, qty, unit_price::float AS unit_price, fees::float AS fees,
             ebay_order_id, buyer, sold_at
      FROM ebay_sales WHERE id = ${sale.existingId} AND listing_id = ${listingId} FOR UPDATE
    `)[0];
    if (!row) throw new EbayRefusal(404, 'Not found');
    if (row.status !== 'Detected') throw new EbayRefusal(409, `this sale is already ${row.status}`);
    if (!sale.notDuplicate) {
      const [twin] = await manualTwin(tx, listingId, row.qty, row.sold_at, sale.existingId);
      if (twin) {
        throw new EbayRefusal(409,
          `this looks like the sale already recorded by hand${twin.sell_order_id ? ` as ${twin.sell_order_id}` : ''}`
          + ' — mark it as the same sale, or confirm that it is another one',
          undefined, { possibleDuplicateOf: { saleId: twin.id, sellOrderId: twin.sell_order_id } });
      }
    }
    saleId = sale.existingId;
    input = {
      qty: row.qty, unitPrice: row.unit_price, fees: row.fees,
      ebayOrderId: row.ebay_order_id, buyer: row.buyer, soldAt: row.sold_at,
    };
  } else {
    input = sale.input;
    saleId = '';
    // The sync links a hand-recorded sale by its order #, so one order # is
    // one sale per listing: a second copy would become a second sell order.
    const [same] = await tx<Twin[]>`
      SELECT id, status, sell_order_id FROM ebay_sales
      WHERE listing_id = ${listingId} AND ebay_order_id = ${input.ebayOrderId}
        AND status <> 'Dismissed'
      ORDER BY created_at LIMIT 1
    `;
    if (same) {
      throw new EbayRefusal(409, same.status === 'Detected'
        ? `eBay already reported order ${input.ebayOrderId} on this listing — confirm it under Sales to confirm`
        : `order ${input.ebayOrderId} is already recorded on this listing${same.sell_order_id ? ` as ${same.sell_order_id}` : ''}`);
    }
  }

  // Units this sale needs beyond what the listing still holds for eBay. They
  // come out of the lot's free stock (validateSellLines, below, refuses when
  // there is none). A live listing's qty grows by them, so that qty less the
  // confirmed sales never goes below zero while it holds units. A Sold or
  // Ended one holds nothing and its eBay item is gone: its qty stays what was
  // listed, and undoing a sale only puts it back on sale when it then has
  // something left to offer (releaseEbaySalesTx).
  const short = Math.max(0, input.qty - listing.remaining);
  if (short > 0 && !fromSync) {
    throw new EbayRefusal(409, `${input.qty} sold but the listing has only ${listing.remaining} left`);
  }
  const grown = listing.status === 'Listed' ? short : 0;
  if (grown > 0) {
    await tx`UPDATE ebay_listings SET qty = qty + ${grown}, updated_at = NOW() WHERE id = ${listingId}`;
  }

  if (saleId) {
    await tx`
      UPDATE ebay_sales SET status = 'Confirmed', confirmed_by = ${actorId}, confirmed_at = NOW()
       WHERE id = ${saleId}
    `;
  } else {
    [{ id: saleId }] = await tx<{ id: string }[]>`
      INSERT INTO ebay_sales (listing_id, qty, unit_price, fees, ebay_order_id, buyer, sold_at,
                              status, confirmed_by, confirmed_at)
      VALUES (${listingId}, ${input.qty}, ${input.unitPrice}, ${input.fees},
              ${input.ebayOrderId}, ${input.buyer}, ${input.soldAt ?? tx`NOW()`}, 'Confirmed', ${actorId}, NOW())
      RETURNING id
    `;
  }

  const [customer] = await tx<{ id: string }[]>`
    SELECT id FROM customers WHERE lower(name) = 'ebay' ORDER BY created_at, id LIMIT 1
  `;
  if (!customer) throw new EbayRefusal(409, 'there is no customer named eBay to sell to — a manager has to add it');
  const [lot] = await tx<{
    category: string; brand: string | null; capacity: string | null; generation: string | null;
    type: string | null; classification: string | null; rank: string | null; speed: string | null;
    interface: string | null; form_factor: string | null; description: string | null; condition: string | null;
    health: number | null; rpm: number | null; part_number: string | null; warehouse_id: string | null;
  }[]>`
    SELECT l.category, l.brand, l.capacity, l.generation, l.type, l.classification, l.rank, l.speed,
           l.interface, l.form_factor, l.description, l.condition, l.health::float AS health, l.rpm,
           l.part_number, COALESCE(l.warehouse_id, o.warehouse_id) AS warehouse_id
    FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE l.id = ${listing.inventory_id}
  `;
  const created = await createSellOrderDraftTx(tx, {
    customerId: customer.id,
    currency: 'USD',
    notes: sellOrderNote(listingId, input),
    lines: [{
      inventoryId: listing.inventory_id,
      category: lot.category,
      label: inventoryLabel(lot) || lot.category,
      // A mixed lot's listing says which of its specs this was.
      subLabel: listing.spec ?? inventorySpec(lot),
      partNumber: lot.part_number,
      qty: input.qty,
      unitPrice: input.unitPrice,
      warehouseId: lot.warehouse_id,
      condition: lot.condition,
    }],
    actorUserId: actorId,
    source: 'ebay',
  }, await getLatestRateToUsd(tx, 'USD'));
  if (!created.ok) {
    throw new EbayRefusal(409, short > 0 || listing.status !== 'Listed'
      ? `${listingId} no longer holds ${short > 0 && listing.status === 'Listed' ? `${short} of ` : ''}these units and the lot can't supply them: ${created.error}. `
        + 'Free the units, or cancel the order on eBay (the next sync then drops this sale)'
      : created.error);
  }
  const moved = await moveSellOrderStatusTx(tx, created.id, actorId, { to: 'Awaiting payment', from: 'Draft' });
  if (moved.kind !== 'done') {
    throw new EbayRefusal(409, moved.kind === 'conflict' ? moved.msg : `the sell order could not be raised (${moved.kind})`);
  }
  await tx`UPDATE ebay_sales SET sell_order_id = ${created.id} WHERE id = ${saleId}`;

  const remaining = Math.max(0, listing.remaining + grown - input.qty);
  const late = listing.status !== 'Listed';
  await writeEvent(tx, listingId, actorId, 'sale_confirmed', {
    detail: {
      saleId, qty: input.qty, unitPrice: input.unitPrice, sellOrderId: created.id, remaining,
      ...(late ? { afterEnd: true, listingStatus: listing.status } : {}),
      ...(short > 0 ? { fromLotStock: short } : {}),
    },
  });
  // A listing that already ended or sold out stays as it is: it holds nothing.
  let listingStatus: ListingStatus = listing.status;
  if (listing.status === 'Listed' && remaining === 0) {
    listingStatus = 'Sold';
    await tx`
      UPDATE ebay_listings SET status = 'Sold', sold_out_at = NOW(), updated_at = NOW(), ebay_recheck = FALSE
       WHERE id = ${listingId}
    `;
    await writeEvent(tx, listingId, actorId, 'sold', { from: 'Listed', to: 'Sold' });
  } else {
    await tx`UPDATE ebay_listings SET updated_at = NOW() WHERE id = ${listingId}`;
  }
  return { saleId, sellOrderId: created.id, listingStatus, remaining };
}

// "Mark sold": a sale the operator saw on eBay, confirmed as it is recorded.
// The eBay order # is required: it is what lets the order sync recognise this
// sale as the one eBay reports, rather than raise a second copy of it.
ebay.post('/listings/:id/sales', async (c) => {
  const u = c.var.user;
  const id = c.req.param('id');
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return c.json({ error: 'invalid JSON body' }, 400);
  if (!isQty(body.qty)) return c.json({ error: `qty must be a whole number from 1 to ${MAX_QTY}` }, 400);
  const unitPrice = parseAmount(body.unitPrice);
  if (unitPrice === undefined || unitPrice === null) return c.json({ error: 'unitPrice must be a number, 0 or more' }, 400);
  const fees = parseAmount(body.fees);
  if (fees === undefined) return c.json({ error: 'fees must be a number, 0 or more' }, 400);
  const ebayOrderId = typeof body.ebayOrderId === 'string' ? normalizeEbayOrderId(body.ebayOrderId) : null;
  if (!ebayOrderId) {
    return c.json({ error: 'ebayOrderId is required: the eBay order number (like 12-04129-88231), so the order sync can match this sale' }, 400);
  }
  const buyer = textOrNull(body.buyer, MAX_SHORT);
  if (buyer === undefined) return c.json({ error: 'buyer must be text' }, 400);
  let soldAt: Date | null = null;
  if (body.soldAt != null) {
    soldAt = typeof body.soldAt === 'string' ? new Date(body.soldAt) : new Date(NaN);
    if (Number.isNaN(soldAt.getTime())) return c.json({ error: 'soldAt must be an ISO timestamp' }, 400);
  }

  const sql = getDb(c.env);
  const outcome = await refusing(() => sql.begin((tx) => confirmSaleTx(tx, id, u.id, {
    input: { qty: body.qty as number, unitPrice, fees, ebayOrderId, buyer, soldAt },
  })));
  if (outcome instanceof EbayRefusal) return c.json(refusalBody(outcome), outcome.status);
  return c.json({ ok: true, ...outcome }, 201);
});

async function saleListingId(sql: SqlLike, saleId: string): Promise<string | null> {
  if (!UUID_RE.test(saleId)) return null;
  const [row] = await sql<{ listing_id: string }[]>`SELECT listing_id FROM ebay_sales WHERE id = ${saleId}`;
  return row?.listing_id ?? null;
}

ebay.use('/sales/:id/*', async (c, next) => {
  const sql = getDb(c.env);
  const listingId = await saleListingId(sql, c.req.param('id'));
  const owner = listingId && await listingIsOthers(sql, c.var.user, listingId);
  if (owner) return c.json({ error: `this sale's listing is on ${owner}'s desk` }, 403);
  return next();
});

ebay.post('/sales/:id/confirm', async (c) => {
  const u = c.var.user;
  const saleId = c.req.param('id');
  const body = (await c.req.json().catch(() => ({}))) as { notDuplicate?: unknown } | null;
  const sql = getDb(c.env);
  const listingId = await saleListingId(sql, saleId);
  if (!listingId) return c.json({ error: 'Not found' }, 404);
  const outcome = await refusing(() => sql.begin((tx) => confirmSaleTx(tx, listingId, u.id, {
    existingId: saleId, notDuplicate: body?.notDuplicate === true,
  })));
  if (outcome instanceof EbayRefusal) return c.json(refusalBody(outcome), outcome.status);
  return c.json({ ok: true, ...outcome });
});

// "Not this listing": the detected sale is set aside and reserves nothing.
// With `sameAs`, it is instead the sale a hand record already covers, and the
// two become one.
ebay.post('/sales/:id/dismiss', async (c) => {
  const u = c.var.user;
  const saleId = c.req.param('id');
  const body = (await c.req.json().catch(() => ({}))) as { note?: unknown; sameAs?: unknown } | null;
  const note = textOrNull(body?.note, MAX_TEXT);
  if (note === undefined) return c.json({ error: 'note must be text' }, 400);
  const sameAs = body?.sameAs === undefined || body?.sameAs === null ? null
    : typeof body.sameAs === 'string' && UUID_RE.test(body.sameAs) ? body.sameAs : undefined;
  if (sameAs === undefined) return c.json({ error: 'sameAs must be a sale id' }, 400);
  const sql = getDb(c.env);
  const listingId = await saleListingId(sql, saleId);
  if (!listingId) return c.json({ error: 'Not found' }, 404);
  const outcome = await refusing(() => sql.begin(async (tx) => {
    // Listing before sale, the order confirmSaleTx locks them in.
    await tx`SELECT 1 FROM ebay_listings WHERE id = ${listingId} FOR UPDATE`;
    const [row] = await tx<{
      status: string; qty: number; fees: number | null; buyer: string | null;
      ebay_order_id: string | null; ebay_line_item_id: string | null;
    }[]>`
      SELECT status, qty, fees::float AS fees, buyer, ebay_order_id, ebay_line_item_id
      FROM ebay_sales WHERE id = ${saleId} FOR UPDATE
    `;
    // Gone between the lookup and the lock: merged into a hand record.
    if (!row) throw new EbayRefusal(404, 'Not found');
    if (row.status !== 'Detected') throw new EbayRefusal(409, `this sale is already ${row.status}`);
    if (sameAs === null) {
      await tx`UPDATE ebay_sales SET status = 'Dismissed' WHERE id = ${saleId}`;
      await writeEvent(tx, listingId, u.id, 'sale_dismissed', { note, detail: { saleId, qty: row.qty } });
      return;
    }
    // The sale was already recorded by hand: that row is the sale, so it
    // takes eBay's order and line item, as the sync gives them to a hand
    // record that carried the order #. The reported copy goes, which frees
    // the (order, line item) pair for it.
    const [manual] = await tx<{ status: string; qty: number; ebay_order_id: string | null }[]>`
      SELECT status, qty, ebay_order_id FROM ebay_sales
      WHERE id = ${sameAs} AND listing_id = ${listingId} AND ebay_line_item_id IS NULL FOR UPDATE
    `;
    if (!manual || manual.status !== 'Confirmed') {
      throw new EbayRefusal(409, 'that sale is no longer a hand-recorded, confirmed sale on this listing');
    }
    if (manual.qty !== row.qty) {
      throw new EbayRefusal(409, `the quantities differ (${manual.qty} recorded, ${row.qty} on eBay) — correct the sell order instead`);
    }
    await tx`DELETE FROM ebay_sales WHERE id = ${saleId}`;
    await tx`
      UPDATE ebay_sales
         SET ebay_order_id = ${row.ebay_order_id}, ebay_line_item_id = ${row.ebay_line_item_id},
             fees = COALESCE(fees, ${row.fees}), buyer = COALESCE(buyer, ${row.buyer})
       WHERE id = ${sameAs}
    `;
    await writeEvent(tx, listingId, u.id, 'sale_dismissed', {
      note: note ?? 'same sale as one already recorded',
      detail: {
        saleId, qty: row.qty, mergedInto: sameAs, ebayOrderId: row.ebay_order_id,
        // The number typed by hand, which eBay's replaces.
        ...(manual.ebay_order_id !== null && manual.ebay_order_id !== row.ebay_order_id
          ? { replacedOrderId: manual.ebay_order_id } : {}),
      },
    });
  }));
  if (outcome instanceof EbayRefusal) return c.json({ error: outcome.message }, outcome.status);
  return c.json({ ok: true });
});

// Back to "Sales to confirm": a dismissal that turned out wrong, or a sale
// whose sell order was closed and is to be raised again. A Detected sale
// reserves nothing, so this moves no stock; confirming it does, with every
// check confirm makes.
ebay.post('/sales/:id/restore', async (c) => {
  const u = c.var.user;
  const saleId = c.req.param('id');
  const sql = getDb(c.env);
  const listingId = await saleListingId(sql, saleId);
  if (!listingId) return c.json({ error: 'Not found' }, 404);
  const outcome = await refusing(() => sql.begin(async (tx) => {
    await tx`SELECT 1 FROM ebay_listings WHERE id = ${listingId} FOR UPDATE`;
    const [row] = await tx<{ status: string; qty: number; sell_order_id: string | null; ebay_order_id: string | null }[]>`
      SELECT status, qty, sell_order_id, ebay_order_id FROM ebay_sales WHERE id = ${saleId} FOR UPDATE
    `;
    if (!row) throw new EbayRefusal(404, 'Not found');
    if (row.status !== 'Dismissed') throw new EbayRefusal(409, `only a dismissed sale can be restored — this one is ${row.status}`);
    // Mark sold's rule: one order # is one sale per listing, or confirming
    // this one would raise a second sell order for it.
    if (row.ebay_order_id !== null) {
      const [same] = await tx<{ status: string; sell_order_id: string | null }[]>`
        SELECT status, sell_order_id FROM ebay_sales
        WHERE listing_id = ${listingId} AND ebay_order_id = ${row.ebay_order_id} AND id <> ${saleId}
          AND status <> 'Dismissed'
        ORDER BY created_at LIMIT 1
      `;
      if (same) {
        throw new EbayRefusal(409, same.status === 'Detected'
          ? `eBay order ${row.ebay_order_id} is already waiting on this listing — confirm it under Sales to confirm`
          : `order ${row.ebay_order_id} is already recorded on this listing${same.sell_order_id ? ` as ${same.sell_order_id}` : ''}`);
      }
    }
    // A buyer's cancellation is eBay's word, and the sync would only see it again.
    const [dismissal] = await tx<{ via: string | null }[]>`
      SELECT detail->>'via' AS via FROM ebay_listing_events
      WHERE listing_id = ${listingId} AND kind = 'sale_dismissed' AND detail->>'saleId' = lower(${saleId}::text)
      ORDER BY created_at DESC, id DESC LIMIT 1
    `;
    if (dismissal?.via === 'sync') throw new EbayRefusal(409, 'eBay cancelled this order — it can’t be restored');
    await tx`
      UPDATE ebay_sales SET status = 'Detected', sell_order_id = NULL, confirmed_by = NULL, confirmed_at = NULL
       WHERE id = ${saleId}
    `;
    await writeEvent(tx, listingId, u.id, 'sale_detected', {
      detail: { saleId, qty: row.qty, restored: true, ...(row.sell_order_id ? { closedSellOrderId: row.sell_order_id } : {}) },
    });
  }));
  if (outcome instanceof EbayRefusal) return c.json({ error: outcome.message }, outcome.status);
  return c.json({ ok: true });
});

// ── Batches ─────────────────────────────────────────────────────────────────

// Who a manager can hand a batch to: the eBay operators and the purchasers
// who work the desk.
ebay.get('/batches/assignees', async (c) => {
  if (c.var.user.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const sql = getDb(c.env);
  const rows = await sql<{ id: string; name: string; role: string }[]>`
    SELECT id, name, role FROM users
    WHERE COALESCE(active, TRUE) AND (role = 'ebay' OR (role = 'purchaser' AND ebay_access))
    ORDER BY name, id
  `;
  return c.json({ assignees: rows });
});

// The nav badge: batches waiting on me, or for a manager every one waiting.
ebay.get('/batches/count', async (c) => {
  const u = c.var.user;
  const sql = getDb(c.env);
  const [{ n }] = await sql<{ n: number }[]>`
    SELECT COUNT(*)::int AS n FROM ebay_batches
    WHERE status = 'Pending' AND (${u.role === 'manager'} OR assignee_id = ${u.id})
  `;
  return c.json({ pending: n });
});

type BatchRow = {
  id: string; status: BatchStatus; note: string | null; reject_note: string | null;
  created_at: Date; decided_at: Date | null;
  assignee_id: string; assignee_name: string;
  created_by_id: string | null; created_by_name: string | null;
  decided_by_id: string | null; decided_by_name: string | null;
};

async function batchesJson(sql: SqlLike, batches: BatchRow[]) {
  const ids = batches.map(b => b.id);
  const lines = ids.length
    ? await sql<ListingRow[]>`${listingFrom(sql)} WHERE el.batch_id = ANY(${ids}::text[]) ORDER BY el.id`
    : [];
  const extras = await listingExtras(sql, lines);
  const now = new Date();
  const byBatch = new Map<string, ReturnType<typeof listingJson>[]>();
  for (const l of lines) byBatch.set(l.batch_id!, [...(byBatch.get(l.batch_id!) ?? []), listingJson(l, extras, now)]);
  return batches.map(b => {
    const ls = byBatch.get(b.id) ?? [];
    return {
      id: b.id, status: b.status, note: b.note, rejectNote: b.reject_note,
      createdAt: b.created_at, decidedAt: b.decided_at,
      assignee: { id: b.assignee_id, name: b.assignee_name },
      createdBy: b.created_by_id ? { id: b.created_by_id, name: b.created_by_name } : null,
      decidedBy: b.decided_by_id ? { id: b.decided_by_id, name: b.decided_by_name } : null,
      units: ls.reduce((n, l) => n + l.qty, 0),
      lines: ls,
    };
  });
}

function batchFrom(sql: SqlLike) {
  return sql`
    SELECT b.id, b.status, b.note, b.reject_note, b.created_at, b.decided_at,
           a.id AS assignee_id, a.name AS assignee_name,
           cb.id AS created_by_id, cb.name AS created_by_name,
           db.id AS decided_by_id, db.name AS decided_by_name
    FROM ebay_batches b
    JOIN users a ON a.id = b.assignee_id
    LEFT JOIN users cb ON cb.id = b.created_by
    LEFT JOIN users db ON db.id = b.decided_by
  `;
}

// ?status= one batch status (default Pending), ?assignee= a member (managers;
// everyone else sees only their own). Newest first.
ebay.get('/batches', async (c) => {
  const u = c.var.user;
  const sql = getDb(c.env);
  const status = c.req.query('status') ?? 'Pending';
  if (!BATCH_STATUSES.includes(status as BatchStatus)) return c.json({ error: `unknown status: ${status}` }, 400);
  const assignee = c.req.query('assignee');
  if (assignee && !UUID_RE.test(assignee)) return c.json({ error: 'assignee must be a member id' }, 400);
  const who = u.role !== 'manager' ? sql`b.assignee_id = ${u.id}`
    : assignee ? sql`b.assignee_id = ${assignee}` : sql`TRUE`;
  const limit = clampLimit(c.req.query('limit'), 50, 200);
  const rows = await sql<BatchRow[]>`
    ${batchFrom(sql)} WHERE b.status = ${status} AND ${who}
    ORDER BY b.created_at DESC, b.id DESC LIMIT ${limit}
  `;
  return c.json({ batches: await batchesJson(sql, rows) });
});

ebay.get('/batches/:id', async (c) => {
  const u = c.var.user;
  const sql = getDb(c.env);
  const [row] = await sql<BatchRow[]>`${batchFrom(sql)} WHERE b.id = ${c.req.param('id')}`;
  if (!row || (u.role !== 'manager' && row.assignee_id !== u.id)) return c.json({ error: 'Not found' }, 404);
  const [batch] = await batchesJson(sql, [row]);
  return c.json({ batch });
});

// A manager hands lots to one worker: every line holds its units from now, and
// all of them are made or none.
ebay.post('/batches', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const body = (await c.req.json().catch(() => null)) as
    | { assigneeId?: unknown; note?: unknown; condition?: unknown; lines?: unknown }
    | null;
  if (!body) return c.json({ error: 'invalid JSON body' }, 400);
  if (typeof body.assigneeId !== 'string' || !UUID_RE.test(body.assigneeId)) {
    return c.json({ error: 'assigneeId must be a member id' }, 400);
  }
  const note = textOrNull(body.note, MAX_TEXT);
  const condition = textOrNull(body.condition, MAX_SHORT);
  if (note === undefined || condition === undefined) return c.json({ error: 'note and condition must be text' }, 400);
  if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > MAX_PARTS) {
    return c.json({ error: `name between 1 and ${MAX_PARTS} lines` }, 400);
  }
  const ids = (body.lines as unknown[]).map(r => (r as Record<string, unknown> | null)?.inventoryId);
  if (!ids.every(id => typeof id === 'string' && UUID_RE.test(id))) {
    return c.json({ error: 'each line needs an inventoryId (uuid)' }, 400);
  }
  const parts = parseParts(body.lines, 1);
  if (typeof parts === 'string') return c.json({ error: parts }, 400);
  const lines = parts.map((p, i) => ({ ...p, inventoryId: (ids[i] as string).toLowerCase() }));

  const sql = getDb(c.env);
  const outcome = await refusing(() => sql.begin(tx => createBatchTx(tx, {
    actor: u, assigneeId: body.assigneeId as string, note, condition, lines,
  })));
  if (outcome instanceof EbayRefusal) return c.json(refusalBody(outcome), outcome.status);
  return c.json(outcome, 201);
});

// The worker's answer: { accept: [EB-…], reject: [EB-…], rejectNote }.
ebay.post('/batches/:id/decide', async (c) => {
  const body = (await c.req.json().catch(() => null)) as
    | { accept?: unknown; reject?: unknown; rejectNote?: unknown }
    | null;
  const strings = (v: unknown) => Array.isArray(v) && v.every(x => typeof x === 'string') ? v as string[] : null;
  const accept = strings(body?.accept ?? []);
  const reject = strings(body?.reject ?? []);
  const rejectNote = textOrNull(body?.rejectNote, MAX_TEXT);
  if (!accept || !reject) return c.json({ error: 'accept and reject are lists of listing ids' }, 400);
  if (rejectNote === undefined) return c.json({ error: 'rejectNote must be text' }, 400);
  const sql = getDb(c.env);
  const outcome = await refusing(() => sql.begin(tx => decideBatchTx(tx, {
    actor: c.var.user, batchId: c.req.param('id'), acceptIds: accept, rejectIds: reject, rejectNote,
  })));
  if (outcome instanceof EbayRefusal) return c.json(refusalBody(outcome), outcome.status);
  return c.json({ ok: true, ...outcome });
});

ebay.post('/batches/:id/cancel', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { note?: unknown } | null;
  const note = textOrNull(body?.note, MAX_TEXT);
  if (note === undefined) return c.json({ error: 'note must be text' }, 400);
  const sql = getDb(c.env);
  const outcome = await refusing(() => sql.begin(tx => cancelBatchTx(tx, {
    actor: c.var.user, batchId: c.req.param('id'), note,
  })));
  if (outcome instanceof EbayRefusal) return c.json(refusalBody(outcome), outcome.status);
  return c.json({ ok: true, status: 'Cancelled' });
});

export default ebay;
