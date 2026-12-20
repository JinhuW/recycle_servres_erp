import { Hono } from 'hono';
import {
  ACTIVITY_ACTIONS, ACTIVITY_AREAS, ACTIVITY_KIND_MAP, kindsForAction,
  type AccessKey, type ActivityAction, type ActivityArea,
} from '@recycle-erp/shared';
import { getDb } from '../db';
import { canRead, requireAccess } from '../lib/access';
import { stockEventsFrag, visibleDetailSql, visiblePriceSourceSql } from '../lib/eventDetail';
import { isIsoInstant } from '../lib/isoInstant';
import { dayStart } from '../lib/reporting-window';
import { restageSoldEvent, soldSettleEventSql } from '../services/orderSold';
import { clampLimit, cursorTs, cursorTsParam, cursorTsSelect, decodeCursor, encodeCursor } from '../lib/pagination';
import type { Env, User } from '../types';

// Workspace-wide activity feed — the union of all six audit ledgers
// (order_events, sell_order_events, inventory_events, ref_price_events,
// accounting_entry_events, ebay_listing_events) as one reverse-chronological record. Drives the
// desktop Activity page.
//
// Read-only. Every source table is append-only by trigger; nothing here writes.

const activity = new Hono<{ Bindings: Env; Variables: { user: User } }>();

// A ledger shows only to someone who can view the area it records.
const AREA_KEY: Record<ActivityArea, AccessKey> = {
  po: 'orders.view', so: 'sellorders.view', inv: 'inventory.view',
  price: 'market.view', acct: 'rmb.view', ebay: 'ebay.view',
};

type FeedRow = {
  area: ActivityArea;
  id: string;
  created_at: string | Date;
  cursor_ts: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_initials: string | null;
  target: string;
  target_ref: string | null;
  kind: string;
  detail: Record<string, unknown>;
};

activity.get('/', requireAccess('activity.view'), async (c) => {
  const u = c.var.user;
  const sql = getDb(c.env);

  const areaRaw = c.req.query('area');
  const area = ACTIVITY_AREAS.includes(areaRaw as ActivityArea)
    ? (areaRaw as ActivityArea) : null;
  if (areaRaw && !area) return c.json({ error: 'unknown area' }, 400);
  if (area && !canRead(u, AREA_KEY[area])) return c.json({ error: 'Forbidden' }, 403);
  // The areas the caller can draw, rows and counts both. A page sends the
  // list it was built with, so an area a later release adds never reaches a
  // tab still open on an older bundle; a name this server doesn't have yet
  // is skipped. Absent, every area; an area asked for by name is one.
  const areasRaw = c.req.query('areas');
  const known = ACTIVITY_AREAS.filter(a => canRead(u, AREA_KEY[a])
    && (areasRaw === undefined || a === area || areasRaw.split(',').includes(a)));

  const actionRaw = c.req.query('action');
  const action = ACTIVITY_ACTIONS.includes(actionRaw as ActivityAction)
    ? (actionRaw as ActivityAction) : null;
  if (actionRaw && !action) return c.json({ error: 'unknown action' }, 400);

  const actor = c.req.query('actor') || null;
  const since = c.req.query('since') || null;   // ISO timestamp, inclusive
  if (since && !isIsoInstant(since)) return c.json({ error: 'since must be an ISO date or timestamp' }, 400);
  const search = c.req.query('q')?.toLowerCase().trim() || null;
  const limit = clampLimit(c.req.query('limit'), 50, 200);
  const cursor = decodeCursor(c.req.query('cursor'));

  // ── Filter fragments, shared by the feed and the pill counts ──────────────
  // Keyset on (created_at, id) — the tiebreaker shape lib/pagination.ts
  // documents. Both columns stay uncast so each branch can use its *_feed_idx
  // from migration 0079 (0197 for accounting); all six ledgers key on uuid,
  // so the id compare is type-clean.
  const afterTs = cursorTs(cursor);
  const cursorFrag = afterTs && cursor
    ? sql`(e.created_at, e.id) < (${cursorTsParam(sql, afterTs)}, ${cursor.id}::uuid)`
    : sql`TRUE`;
  // A bare date is the business day, not UTC midnight: the session zone is UTC.
  const sinceFrag = !since ? sql`TRUE`
    : since.length === 10 ? sql`e.created_at >= ${dayStart(sql, since)}`
    : sql`e.created_at >= ${since}::timestamptz`;

  // An action that can't occur in a ledger must match nothing there. Returning
  // TRUE would silently widen the filter to that entire ledger.
  const kindFrag = (a: Exclude<ActivityArea, 'price'>) => {
    if (!action) return sql`TRUE`;
    const kinds = kindsForAction(a, action);
    return kinds.length ? sql`e.kind = ANY(${kinds})` : sql`FALSE`;
  };
  const actorFrag = (col: 'actor_id' | 'actor_user_id') =>
    actor ? sql`e.${sql(col)} = ${actor}::uuid` : sql`TRUE`;
  const like = (col: string) =>
    sql`LOWER(COALESCE(${sql.unsafe(col)}, '')) LIKE '%' || ${search} || '%'`;
  const searchFrag = (cols: string[]) => {
    if (!search) return sql`TRUE`;
    return cols.slice(1).reduce((acc, col) => sql`${acc} OR ${like(col)}`, like(cols[0]));
  };

  // orders.view is a member's own POs, and their history as the PO page gives
  // it: no AI review runs. Everyone's is still a Manager's alone.
  const poScope = canRead(u, 'settings.manage') ? sql`TRUE`
    : sql`e.kind <> 'ai_review_done'
          AND EXISTS (SELECT 1 FROM orders own WHERE own.id = e.order_id AND own.user_id = ${u.id})`;
  const detail = visibleDetailSql(sql, u);

  const WHERE = {
    po: sql`${poScope} AND ${sinceFrag} AND ${kindFrag('po')} AND ${actorFrag('actor_id')}
            AND NOT ${soldSettleEventSql(sql, sql`e`)}
            AND (${searchFrag(['e.order_id', 'act.name'])})`,
    so: sql`${sinceFrag} AND ${kindFrag('so')} AND ${actorFrag('actor_id')}
            AND (${searchFrag(['e.sell_order_id', 'act.name'])})`,
    inv: sql`${stockEventsFrag(sql, u)} AND ${sinceFrag} AND ${kindFrag('inv')} AND ${actorFrag('actor_id')}
            AND (${searchFrag(['l.part_number', 'l.brand', 'l.description', 'act.name'])})`,
    // Every ref_price_events row is a `priced` action, so any other action
    // filter excludes the branch outright.
    price: sql`${!action || action === 'priced' ? sql`TRUE` : sql`FALSE`}
            AND ${sinceFrag} AND ${actorFrag('actor_user_id')}
            AND (${searchFrag(['rp.part_number', 'rp.label', 'act.name'])})`,
    acct: sql`${sinceFrag} AND ${kindFrag('acct')} AND ${actorFrag('actor_id')}
            AND (${searchFrag(['e.entry_id', 'ae.order_id', 'ae.sell_order_id', 'ae.after_sales_id',
                               'ae.counterparty', "e.detail->>'text'", 'act.name'])})`,
    ebay: sql`${sinceFrag} AND ${kindFrag('ebay')} AND ${actorFrag('actor_id')}
            AND (${searchFrag(['e.listing_id', 'el.title', 'el.spec', 'act.name'])})`,
  };

  const FROM = {
    po: sql`FROM order_events e LEFT JOIN users act ON act.id = e.actor_id`,
    so: sql`FROM sell_order_events e LEFT JOIN users act ON act.id = e.actor_id`,
    // inventory_events keys on the line, so join through for item identity —
    // the same joins as GET /api/inventory/events/all.
    inv: sql`FROM inventory_events e
             JOIN order_lines l ON l.id = e.order_line_id
             LEFT JOIN users act ON act.id = e.actor_id`,
    price: sql`FROM ref_price_events e
               JOIN ref_prices rp ON rp.id = e.ref_price_id
               LEFT JOIN users act ON act.id = e.actor_user_id`,
    acct: sql`FROM accounting_entry_events e
              JOIN accounting_entries ae ON ae.id = e.entry_id
              LEFT JOIN users act ON act.id = e.actor_id`,
    ebay: sql`FROM ebay_listing_events e
              JOIN ebay_listings el ON el.id = e.listing_id
              LEFT JOIN users act ON act.id = e.actor_id`,
  };

  // ── Feed ──────────────────────────────────────────────────────────────────
  // Each branch pre-sorts and pre-limits, so the union merges six short lists
  // rather than materialising six whole ledgers.
  const tail = (a: ActivityArea) =>
    sql`${FROM[a]} WHERE ${cursorFrag} AND ${WHERE[a]}
        ORDER BY e.created_at DESC, e.id DESC LIMIT ${limit + 1}`;

  const BRANCH: Record<ActivityArea, ReturnType<typeof sql>> = {
    po: sql`SELECT 'po' AS area, e.id AS id, e.created_at, ${cursorTsSelect(sql, sql`e.created_at`)} AS cursor_ts,
              e.actor_id AS actor_id, act.name AS actor_name, act.initials AS actor_initials,
              e.order_id AS target, e.order_id AS target_ref, e.kind, ${detail} AS detail
            ${tail('po')}`,
    so: sql`SELECT 'so' AS area, e.id AS id, e.created_at, ${cursorTsSelect(sql, sql`e.created_at`)} AS cursor_ts,
              e.actor_id AS actor_id, act.name AS actor_name, act.initials AS actor_initials,
              e.sell_order_id AS target, e.sell_order_id AS target_ref, e.kind, ${detail} AS detail
            ${tail('so')}`,
    inv: sql`SELECT 'inv' AS area, e.id AS id, e.created_at, ${cursorTsSelect(sql, sql`e.created_at`)} AS cursor_ts,
              e.actor_id AS actor_id, act.name AS actor_name, act.initials AS actor_initials,
              COALESCE(NULLIF(l.part_number, ''), NULLIF(l.description, ''),
                       LEFT(l.id::text, 8)) AS target,
              l.id::text AS target_ref, e.kind, ${detail} AS detail
            ${tail('inv')}`,
    // ref_price_events is the odd one out: its actor column is actor_user_id
    // (ON DELETE SET NULL, so unattributed rows are normal), and it has no kind
    // and no detail — only price, source and note. Synthesise both so the row
    // shape matches its siblings.
    price: sql`SELECT 'price' AS area, e.id AS id, e.created_at, ${cursorTsSelect(sql, sql`e.created_at`)} AS cursor_ts,
              e.actor_user_id AS actor_id, act.name AS actor_name, act.initials AS actor_initials,
              COALESCE(NULLIF(rp.part_number, ''), rp.label) AS target,
              e.ref_price_id AS target_ref, 'priced' AS kind,
              jsonb_build_object('price', e.price, 'source', ${visiblePriceSourceSql(sql, u)}, 'note', e.note) AS detail
            ${tail('price')}`,
    // An entry's own event says what happened; the entry says what it is, so
    // a sign-off line can name the money it signed and the record it is for.
    acct: sql`SELECT 'acct' AS area, e.id AS id, e.created_at, ${cursorTsSelect(sql, sql`e.created_at`)} AS cursor_ts,
              e.actor_id AS actor_id, act.name AS actor_name, act.initials AS actor_initials,
              e.entry_id AS target, e.entry_id AS target_ref, e.kind,
              e.detail || jsonb_build_object(
                'entry', jsonb_build_object(
                  'direction', ae.direction, 'kind', ae.kind, 'amountCny', ae.amount_cny,
                  'record', COALESCE(ae.order_id, ae.sell_order_id, ae.after_sales_id))) AS detail
            ${tail('acct')}`,
    ebay: sql`SELECT 'ebay' AS area, e.id AS id, e.created_at, ${cursorTsSelect(sql, sql`e.created_at`)} AS cursor_ts,
              e.actor_id AS actor_id, act.name AS actor_name, act.initials AS actor_initials,
              e.listing_id AS target, e.listing_id AS target_ref, e.kind, ${detail} AS detail
            ${tail('ebay')}`,
  };

  // Each branch must be parenthesised: an unwrapped ORDER BY / LIMIT binds to
  // the whole union, not to the branch it was written on.
  const wanted = area ? [area] : known;
  if (wanted.length === 0) return c.json({ events: [], counts: { all: 0 }, nextCursor: null });
  const union = wanted
    .map(a => sql`(${BRANCH[a]})`)
    .reduce((acc, b) => sql`${acc} UNION ALL ${b}`);

  const rows = await sql<FeedRow[]>`
    WITH feed AS (${union})
    SELECT * FROM feed ORDER BY created_at DESC, id DESC LIMIT ${limit + 1}
  `;

  const hasMore = rows.length > limit;
  const slice = hasMore ? rows.slice(0, limit) : rows;
  const last = slice[slice.length - 1];
  const nextCursor = hasMore && last
    ? encodeCursor({ ts: last.cursor_ts as string, id: last.id })
    : null;

  // ── Pill counts ───────────────────────────────────────────────────────────
  // These ignore the area filter — that's the axis they let you switch — but
  // respect every other one, so the number tells you whether the click is
  // worth making. No cursor and no limit: it counts the whole filtered set.
  //
  // Which is exactly why it only runs on the first page. The count deliberately
  // ignores the cursor, so every infinite-scroll page used to re-run the same
  // full six-ledger COUNT and get the same answer. Omitted on cursored pages;
  // the client keeps the numbers it already has.
  let counts: Record<string, number> | undefined;
  if (!cursor) {
    const countUnion = known
      .map(a => sql`SELECT ${a}::text AS area ${FROM[a]} WHERE ${WHERE[a]}`)
      .reduce((acc, b) => sql`${acc} UNION ALL ${b}`);
    const countRows = await sql<{ area: ActivityArea; n: number }[]>`
      SELECT area, COUNT(*)::int AS n FROM (${countUnion}) t GROUP BY area
    `;

    counts = { all: 0, ...Object.fromEntries(known.map(a => [a, 0])) };
    for (const r of countRows) {
      counts[r.area] = r.n;
      counts.all += r.n;
    }
  }

  return c.json({
    events: slice.map(r => (r.area === 'po' ? restageSoldEvent(r) ?? r : r)).map(r => ({
      id: r.id,
      area: r.area,
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
      kind: r.kind,
      action: r.area === 'price' ? 'priced' : ACTIVITY_KIND_MAP[r.area][r.kind] ?? 'edited',
      target: r.target,
      targetRef: r.target_ref,
      detail: r.detail,
      actor: r.actor_id
        ? { id: r.actor_id, name: r.actor_name, initials: r.actor_initials }
        : null,
    })),
    counts,
    nextCursor,
  });
});

export default activity;
