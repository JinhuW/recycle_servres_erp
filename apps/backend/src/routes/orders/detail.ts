// GET /api/orders/:id and its audit timeline — what the PO page loads.
import { Hono } from 'hono';
import { commissionLinkedFrag, linkedPaidFrag } from '../../banktx/match';
import { getDb } from '../../db';
import { wasEverSubmitted } from '../../services/orderAudit';
import { effectiveRole } from '../../lib/role';
import { heldLines, LIFECYCLE_LABEL, type LineHolders } from '../../services/orderAdvance';
import { restageSoldEvent, soldFlagSql } from '../../services/orderSold';
import { txnRequiredFor, chatShotRequiredFor, cashShotRequiredFor, readCutoffs, leaveDraftBlockers } from '../../services/orderTxnRule';
import { allLimited } from '../../lib/concurrency';
import { sortCategories } from '../../services/orderCategory';
import { goodsTotalIsMirror } from '../../services/orderGoodsTotal';
import { poRealizedLateral } from '../../lib/po-cost';
import { realizedFromRow } from '../../services/poRealized';
import { linePhotos, type LinePhoto } from '../../lib/linePhotos';
import { poLineOrder } from '../../lib/poLineNo';
import { type OrdersEnv, commissionPaidByOf, newestPackageJson, orderCostBooked, packageFromJson, unackedRevertFrag } from './shared';

const detailRoutes = new Hono<OrdersEnv>();

// ── Get a single order with all its lines.
detailRoutes.get('/:id', async (c) => {
  const u = c.var.user;
  const id = c.req.param('id');
  const sql = getDb(c.env);
  const role = effectiveRole(u);
  const isManager = role === 'manager';

  const order = (await sql`
    SELECT o.id, o.user_id, o.category, o.payment, o.notes, o.lifecycle, o.created_at,
           o.archived_at,
           o.total_cost::float AS total_cost,
           o.other_fees::float AS other_fees,
           o.other_fees_note,
           o.paypal_txn_id,
           ${isManager ? linkedPaidFrag(sql) : sql`NULL`}::float AS linked_paid,
           o.source, o.handoff_method, o.handoff_by, o.payment_method,
           hb.name AS handoff_by_name,
           mg.id AS manager_id, mg.name AS manager_name,
           o.commission_paid_by, cpb.name AS commission_paid_by_name,
           o.commission_paid_by_company,
           ${commissionLinkedFrag(sql)} AS commission_linked,
           o.paid_by, pb.name AS paid_by_name,
           o.supplier_id, sup.name AS supplier_name,
           o.commission_rate::float AS commission_rate,
           u.name AS user_name, u.initials AS user_initials,
           w.id AS warehouse_id, w.short AS warehouse_short, w.region AS warehouse_region,
           ${newestPackageJson(sql)} AS pkg,
           rz.sold_qty, rz.bought_qty, rz.revenue AS rz_revenue, rz.cost AS rz_cost,
           rz.projected_profit,
           ${isManager ? soldFlagSql(sql, sql`o`) : sql`FALSE`} AS sold
    FROM orders o
    JOIN users u ON u.id = o.user_id
    LEFT JOIN users hb ON hb.id = o.handoff_by
    LEFT JOIN users pb ON pb.id = o.paid_by
    -- Only while still an active manager: the advance reads it the same way,
    -- so the client asks about exactly the manager the server would keep.
    LEFT JOIN users mg ON mg.id = o.manager_id AND mg.role = 'manager' AND mg.active
    -- Unfiltered, unlike mg: a record of who paid, kept after they leave.
    LEFT JOIN users cpb ON cpb.id = o.commission_paid_by
    LEFT JOIN warehouses w ON w.id = o.warehouse_id
    LEFT JOIN suppliers sup ON sup.id = o.supplier_id
                          AND (${isManager} OR sup.owner_id IS NULL
                               OR sup.owner_id = ${u.id})
    ${poRealizedLateral(sql, isManager)}
    WHERE o.id = ${id}
    LIMIT 1
  `)[0];

  if (!order) return c.json({ error: 'Not found' }, 404);
  if (!isManager && order.user_id !== u.id) return c.json({ error: 'Forbidden' }, 403);

  const lifecycle = order.lifecycle as string;
  const status = LIFECYCLE_LABEL[lifecycle] ?? lifecycle;

  // Both feed several reads below, so each is read once up front.
  const [cutoffs, everSubmitted] = await allLimited([
    () => readCutoffs(sql),
    () => wasEverSubmitted(sql, id),
  ] as const);

  const [lines, sellOrders, metaRows, attRows, photoRows,
    txnRequired, chatShotRequired, cashShotRequired, blockers, pendingRevert,
    goodsFollowsLines] = await allLimited([
    // `fs` is what the units actually sold for — the qty-weighted unit price
    // over Done sell orders naming the line — as opposed to `sell_price`, the
    // projection that feeds commission. `qty` is what was bought: a sale
    // lowers the stock column and keeps the original in qty_purchased, and
    // the PO doesn't change because some of it sold. `stock_qty` is the
    // stock column itself, what review mode counts against — 0 on a Sold
    // line, whose qty keeps its last sale's size, not units in the box.
    () => sql`
      SELECT ol.id, ol.category, ol.brand, ol.capacity, ol.generation, ol.type, ol.classification,
             ol.rank, ol.speed, ol.interface, ol.form_factor, ol.description, ol.item_type,
             ol.part_number, ol.serial_number, ol.chip_number, ol.condition,
             COALESCE(ol.qty_purchased, ol.qty) AS qty,
             CASE WHEN ol.status = 'Sold' THEN 0 ELSE ol.qty END AS stock_qty,
             ol.unit_cost::float AS unit_cost, ol.sell_price::float AS sell_price,
             ol.status, ol.scan_image_id, ol.scan_confidence, ol.position, ol.product_no,
             ol.health::float AS health, ol.rpm,
             ls.delivery_url AS scan_image_url,
             fs.final_sell_price, fs.sold_qty
      FROM order_lines ol
      LEFT JOIN label_scans ls ON ls.cf_image_id = ol.scan_image_id
      LEFT JOIN LATERAL (
        SELECT SUM(sol.qty)::int AS sold_qty,
               (SUM(sol.qty * sol.unit_price) / SUM(sol.qty))::float AS final_sell_price
        FROM sell_order_lines sol
        JOIN sell_orders so ON so.id = sol.sell_order_id
        -- A sell line held at 0 sold nothing; alone it would divide by zero.
        WHERE sol.inventory_id = ol.id AND so.status = 'Done' AND sol.qty > 0
      ) fs ON TRUE
      -- Found lots were never bought; they ride beside the lines as found.
      WHERE ol.order_id = ${id} AND ol.found_of IS NULL
      ORDER BY ${poLineOrder(sql, 'ol')}
    `,
    // The sell orders that sold this PO's units — Done only, the same set the
    // final sell price reads. An archived Done order still sold them, so it stays.
    async () => isManager ? await sql<{ id: string; customer: string; qty: number }[]>`
      SELECT so.id, COALESCE(c.short_name, c.name) AS customer, SUM(sol.qty)::int AS qty
      FROM sell_order_lines sol
      JOIN order_lines ol ON ol.id = sol.inventory_id
      JOIN sell_orders so ON so.id = sol.sell_order_id
      JOIN customers c ON c.id = so.customer_id
      WHERE ol.order_id = ${id} AND so.status = 'Done' AND sol.qty > 0
      GROUP BY so.id, c.short_name, c.name
      ORDER BY so.id
    ` : null,
    // Per-status evidence (note + attachments) — currently captured only for
    // Done. Same response shape as sell orders' statusMeta.
    () => sql`
      SELECT status, note, set_at FROM order_status_meta WHERE order_id = ${id}
    `,
    () => sql`
      SELECT id, status, filename, size_bytes, mime_type, delivery_url, uploaded_at
      FROM order_status_attachments WHERE order_id = ${id} ORDER BY uploaded_at
    `,
    // One flat select stitched in JS rather than a lateral per line — same shape
    // as the status-meta rows above.
    () => sql`
      SELECT id, order_line_id, filename, size_bytes, mime_type, delivery_url, uploaded_at
      FROM order_line_photos WHERE order_id = ${id}
      ORDER BY order_line_id, position, uploaded_at
    `,
    // Whether the company-pay transaction-id rule governs this order. The cutoff
    // it depends on lives in the DB, so a shell that decided for itself would
    // block exactly the pre-cutoff drafts the rule exempts.
    () => txnRequiredFor(
      sql, order as { id: string; payment: string; payment_method: string | null; created_at: Date }, cutoffs),
    () => chatShotRequiredFor(
      sql, order as { payment: string; created_at: Date }, cutoffs),
    () => cashShotRequiredFor(
      sql, order as { payment: string; payment_method: string | null; created_at: Date }, cutoffs),
    // Everything still between this Draft and In Transit, in display order —
    // the same list the hand-off refuses on, read locally (no PayPal pull). A
    // non-Draft has nothing between it and anywhere.
    async () => order.lifecycle === 'draft' && !order.archived_at
      ? (await leaveDraftBlockers(sql, {
        id: order.id as string, payment: order.payment as string,
        payment_method: order.payment_method as string | null,
        paypal_txn_id: order.paypal_txn_id as string | null,
        created_at: order.created_at as Date, total_cost: order.total_cost as number | null,
        warehouse_id: order.warehouse_id as string | null,
        source: order.source as string | null, handoff_method: order.handoff_method as string | null,
        handoff_by: order.handoff_by as string | null, has_package: order.pkg != null,
      }, { cutoffs, everSubmitted })).map((b) => b.kind)
      : [],
    // Changes a purchaser made after submitting, that no manager has looked at
    // yet — the edit page opens a review dialog on them. Managers only: the
    // purchaser is the one who made the changes, and the key is left out rather
    // than nulled so the response doesn't name the review at all.
    async () => isManager
      ? (await sql`
          SELECT e.id, e.detail, e.created_at,
                 act.id AS actor_id, act.name AS actor_name, act.initials AS actor_initials
          FROM order_events e
          LEFT JOIN users act ON act.id = e.actor_id
          WHERE e.order_id = ${id} AND e.kind = 'reverted'
            AND ${unackedRevertFrag(sql, id)}
          ORDER BY e.created_at DESC, e.id DESC
        `).map(r => ({
          id: r.id,
          createdAt: r.created_at,
          detail: r.detail,
          actor: r.actor_id
            ? { id: r.actor_id, name: r.actor_name ?? '', initials: r.actor_initials ?? '' }
            : null,
        }))
      : undefined,
    () => goodsTotalIsMirror(sql, id),
  ] as const);

  // Lines held for a shipped sale: the PO page shows them view-only and names
  // the sell order, which is a manager's to see. Only a Reviewing PO holds any.
  const held = isManager && order.lifecycle === 'reviewing'
    ? await heldLines(sql, lines.map(l => l.id as string))
    : new Map<string, LineHolders>();

  const photosByLine = new Map<string, LinePhoto[]>();
  for (const p of photoRows) {
    const key = p.order_line_id as string;
    if (!photosByLine.has(key)) photosByLine.set(key, []);
    photosByLine.get(key)!.push({
      id: p.id as string,
      url: p.delivery_url as string,
      source: 'upload',
      filename: p.filename as string,
      mime: p.mime_type as string,
      uploadedAt: String(p.uploaded_at),
    });
  }

  const statusMeta: Record<string, {
    note: string | null; when: string;
    attachments: { id: string; filename: string; size: number; mime: string; url: string; uploadedAt: string }[];
  }> = {};
  for (const m of metaRows) {
    statusMeta[m.status as string] = { note: m.note, when: m.set_at, attachments: [] };
  }
  for (const a of attRows) {
    const s = a.status as string;
    statusMeta[s] ??= { note: null, when: a.uploaded_at, attachments: [] };
    statusMeta[s].attachments.push({
      id: a.id, filename: a.filename, size: a.size_bytes,
      mime: a.mime_type, url: a.delivery_url, uploadedAt: a.uploaded_at,
    });
  }

  // The PATCH and hand-off gate, so the pickers lock before a save is
  // refused. The raw role, as the gate reads it: a manager previewing as a
  // purchaser may still change the payer.
  const payerLocked = u.role !== 'manager' && await orderCostBooked(sql, id);

  // Units found on the shelf beyond what a lot held: $0 sibling lots, shown
  // under the product they were found against and never edited from the PO.
  const found = await sql<{ id: string; found_of: string; product_no: number; qty: number; status: string; found_note: string | null }[]>`
    SELECT id, found_of, product_no, qty, status, found_note
    FROM order_lines WHERE order_id = ${id} AND found_of IS NOT NULL
    ORDER BY product_no, created_at
  `;
  return c.json({
    order: {
      id: order.id,
      userId: order.user_id,
      userName: order.user_name,
      userInitials: order.user_initials,
      category: order.category,
      categories: sortCategories([...new Set(lines.map(l => l.category as string).filter(Boolean))]),
      payment: order.payment,
      notes: order.notes,
      lifecycle,
      archivedAt: order.archived_at,
      status,
      // Every line sold, at whatever stage. Managers only, left out otherwise.
      ...(isManager ? { sold: order.sold } : {}),
      statusMeta,
      ...(pendingRevert ? { pendingRevert } : {}),
      everSubmitted,
      createdAt: order.created_at,
      totalCost: order.total_cost,
      otherFees: order.other_fees,
      otherFeesNote: order.other_fees_note,
      paypalTxnId: order.paypal_txn_id,
      txnRequired,
      chatShotRequired,
      cashShotRequired,
      blockers,
      source: order.source,
      paymentMethod: order.payment_method,
      handoffMethod: order.handoff_method,
      handoffBy: order.handoff_by
        ? { id: order.handoff_by, name: order.handoff_by_name ?? '' }
        : null,
      // Every role: who is reviewing the order is a name, not money.
      manager: order.manager_id
        ? { id: order.manager_id, name: order.manager_name ?? '' }
        : null,
      supplier: order.supplier_name
        ? { id: order.supplier_id, name: order.supplier_name }
        : null,
      commissionRate: order.commission_rate,
      // Every role: who paid the supplier is a name on the Cost Payment tab.
      // Null for the Business Account.
      paidBy: order.paid_by ? { id: order.paid_by, name: order.paid_by_name ?? '' } : null,
      payerLocked,
      // Every role, as `manager` is: the purchaser may see who paid them.
      commissionPaidBy: commissionPaidByOf({
        commission_paid_by: order.commission_paid_by, commission_paid_by_name: order.commission_paid_by_name,
        commission_paid_by_company: order.commission_paid_by_company, commission_linked: order.commission_linked,
      }),
      // Whether total_cost tracks the lines or is a pinned lot price. The
      // client can't judge it: the lines it gets carry what is left, and the
      // verdict is on what was bought (orderGoodsTotal.ts), so a partly sold
      // PO would read as negotiated.
      goodsFollowsLines,
      // Manager-only keys are left out, not nulled, for everyone else — the
      // key alone would name the feature. Same rule as the list above.
      ...(isManager ? {
        linkedPaid: order.linked_paid,
        realized: realizedFromRow({
          sold_qty: order.sold_qty, bought_qty: order.bought_qty,
          revenue: order.rz_revenue, cost: order.rz_cost,
          projected_profit: order.projected_profit,
        }, { commission_rate: order.commission_rate }),
        sellOrders,
      } : {}),
      warehouse: order.warehouse_id
        ? { id: order.warehouse_id, short: order.warehouse_short, region: order.warehouse_region }
        : null,
      // Count only — the mobile detail page renders a nav badge and shouldn't
      // have to download the labels themselves (those live on /shipping).
      // Optional and additive: a stale SPA that never reads it is unaffected.
      package: packageFromJson(order.pkg),
      found: found.map(f => ({
        id: f.id, sourceLineId: f.found_of, no: f.product_no, qty: f.qty, status: f.status, note: f.found_note,
      })),
      lines: lines.map(l => ({
        id: l.id,
        category: l.category,
        photos: linePhotos(l, photosByLine.get(l.id as string)),
        brand: l.brand,
        capacity: l.capacity,
        generation: l.generation,
        type: l.type,
        classification: l.classification,
        rank: l.rank,
        speed: l.speed,
        interface: l.interface,
        formFactor: l.form_factor,
        description: l.description,
        itemType: l.item_type,
        partNumber: l.part_number,
        serialNumber: l.serial_number,
        chipNumber: l.chip_number,
        condition: l.condition,
        qty: l.qty,
        stockQty: l.stock_qty,
        unitCost: l.unit_cost,
        sellPrice: l.sell_price,
        ...(isManager ? { finalSellPrice: l.final_sell_price, finalSoldQty: l.sold_qty } : {}),
        // What holds the line, sell orders and eBay listings both: the page
        // locks it while this is non-empty.
        ...(held.has(String(l.id).toLowerCase()) ? {
          shippedOn: [
            ...held.get(String(l.id).toLowerCase())!.sellOrderIds,
            ...held.get(String(l.id).toLowerCase())!.ebayListingIds,
          ],
        } : {}),
        status: l.status,
        scanImageId: l.scan_image_id,
        scanConfidence: l.scan_confidence,
        scanImageUrl: l.scan_image_url ?? null,
        position: l.position,
        no: l.product_no,
        health: l.health,
        rpm: l.rpm,
      })),
    },
  });
});

// ── Audit timeline for a single order. Same access rules as GET /:id:
// owner + manager. Used by the PO edit page's Activity panel.
detailRoutes.get('/:id/events', async (c) => {
  const u = c.var.user;
  const id = c.req.param('id');
  const sql = getDb(c.env);

  const owner = (await sql`SELECT user_id FROM orders WHERE id = ${id} LIMIT 1`)[0] as
    | { user_id: string } | undefined;
  if (!owner) return c.json({ error: 'Not found' }, 404);
  const role = effectiveRole(u);
  if (role !== 'manager' && owner.user_id !== u.id) return c.json({ error: 'Forbidden' }, 403);

  const rows = await sql`
    SELECT e.id, e.kind, e.detail, e.created_at,
           act.id AS actor_id, act.name AS actor_name, act.initials AS actor_initials
    FROM order_events e
    LEFT JOIN users act ON act.id = e.actor_id
    WHERE e.order_id = ${id}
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

  const restaged = rows.flatMap((r) => restageSoldEvent(r) ?? []);
  // Sell orders are a manager's: the archive refusal names none to a
  // purchaser, so the archive event mustn't count them either. The AI review
  // is a manager's tool too; its runs are not the purchaser's history. A find
  // made while packing names its sell order, which goes the same way.
  const visible = role === 'manager' ? restaged : restaged.flatMap((r) => {
    if (r.kind === 'ai_review_done') return [];
    if (r.kind === 'line_found') {
      const { sellOrder: _so, ...rest } = r.detail;
      return [{ ...r, detail: rest }];
    }
    if (r.kind !== 'archived') return [r];
    const { removedSellOrderLines: _dropped, ...rest } = r.detail;
    return [{ ...r, detail: rest }];
  });

  return c.json({
    events: visible.map(r => ({
      id: r.id,
      kind: r.kind,
      detail: r.detail,
      createdAt: r.created_at,
      actor: r.actor_id
        ? { id: r.actor_id, name: r.actor_name ?? '', initials: r.actor_initials ?? '' }
        : null,
    })),
  });
});

export default detailRoutes;
