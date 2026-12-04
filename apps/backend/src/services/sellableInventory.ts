import { ramShortCode } from '@recycle-erp/shared';
import type postgres from 'postgres';
import { inventoryLabel, inventorySpec, type InventoryAttrs } from '../lib/inventoryLabel';
import { committedQtySql, proposalSellStatuses } from '../lib/sellCommitment';
import { escapeLike } from '../lib/pagination';
import { poLineNo } from '../lib/poLineNo';

// Inventory lines that can currently be placed on a sell order: status
// Reviewing or Done with units left over after every committed sell order
// (COMMITTED_SELL_STATUSES) takes the quantity it named. A commitment reserves
// units, not the lot: 20 sold out of 100 leaves 80 here, and `availableQty`
// reports the remainder rather than the purchased quantity.
// Lines merely sitting on a rival Draft or Packing order are
// still listed at full remaining qty — those are proposals, several may name
// the same line — with `draftCount` reporting the contention so the caller can
// flag it. Shared by
// the search_sellable_inventory MCP tool and the GET /sell-orders/sellable
// REST endpoint (the desktop "add inventory to an order" picker) so both run
// the exact same sellability rule — keep the predicate here, not duplicated.

export type SellableItem = {
  inventoryId: string;
  category: string;
  label: string;
  subLabel: string | null;
  partNumber: string | null;
  shortCode: string | null;
  condition: string | null;
  warehouseId: string | null;
  warehouseName: string | null;
  availableQty: number;
  sellPrice: number | null;
  draftCount: number;
  sourceOrderId: string;
  // The lot's # on that PO's page.
  sourceLineNo: number;
  // Structured spec, so a picker can show the same chips a saved line does.
  type: string | null;
  classification: string | null;
  rank: string | null;
  speed: string | null;
  interface: string | null;
  formFactor: string | null;
  health: number | null;
};

type SellableRow = InventoryAttrs & {
  id: string;
  order_id: string;
  line_no: number;
  part_number: string | null;
  chip_number: string | null;
  qty: number;
  sell_price: number | null;
  warehouse_id: string | null;
  warehouse_short: string | null;
  draft_count: number;
};

export async function searchSellableInventory(
  sql: postgres.Sql,
  opts: { query?: string | null; warehouseId?: string | null; limit?: number | null },
): Promise<SellableItem[]> {
  // 201, not 200: the REST picker asks for one past its 200-row page to learn
  // whether the list was cut off. null is every match (the MCP search, whose
  // callers were showing a slice as if it were the whole stock); Postgres
  // reads LIMIT NULL as no limit.
  const limit = opts.limit === null ? null : Math.min(Math.max(opts.limit ?? 20, 1), 201);
  const q = opts.query?.toLowerCase().trim() || null;
  const like = q ? `%${escapeLike(q)}%` : null;
  const wh = opts.warehouseId?.trim() || null;
  const committed = committedQtySql(sql, sql`l.id`);
  const rows = await sql<SellableRow[]>`
    SELECT l.id, l.order_id, ${poLineNo(sql, 'l')} AS line_no, l.category, l.brand, l.capacity, l.generation, l.type,
           l.classification, l.rank, l.speed, l.interface, l.form_factor,
           l.description, l.part_number, l.chip_number, l.condition,
           (l.qty - c.n) AS qty,
           l.sell_price::float AS sell_price,
           l.health::float AS health, l.rpm,
           COALESCE(l.warehouse_id, o.warehouse_id) AS warehouse_id,
           w.short AS warehouse_short,
           (SELECT COUNT(DISTINCT sol.sell_order_id)::int
              FROM sell_order_lines sol
              JOIN sell_orders so ON so.id = sol.sell_order_id
             WHERE sol.inventory_id = l.id
               AND so.status = ANY(${proposalSellStatuses()}::text[])
               -- A line held at 0 is no rival: it holds nothing.
               AND sol.qty > 0) AS draft_count
    FROM order_lines l
    JOIN orders o ON o.id = l.order_id
    LEFT JOIN warehouses w ON w.id = COALESCE(l.warehouse_id, o.warehouse_id)
    -- Once per line for both the SELECT and the WHERE. OFFSET 0 keeps the
    -- planner from pulling the subquery up and inlining it twice again.
    CROSS JOIN LATERAL (SELECT ${committed} AS n OFFSET 0) c
    WHERE l.status IN ('Reviewing', 'Done')
      AND o.archived_at IS NULL
      AND l.qty > c.n
      AND (${like}::text IS NULL
           OR LOWER(COALESCE(l.brand,'')) LIKE ${like ?? ''}
           OR LOWER(COALESCE(l.part_number,'')) LIKE ${like ?? ''}
           OR LOWER(COALESCE(l.description,'')) LIKE ${like ?? ''}
           OR LOWER(l.category) LIKE ${like ?? ''})
      AND (${wh}::text IS NULL OR COALESCE(l.warehouse_id, o.warehouse_id) = ${wh})
    ORDER BY l.created_at DESC
    LIMIT ${limit}
  `;
  return rows.map(r => ({
    inventoryId: r.id,
    category: r.category,
    label: inventoryLabel(r) || r.id.slice(0, 8),
    subLabel: inventorySpec(r),
    partNumber: r.part_number,
    shortCode: r.category === 'RAM' ? ramShortCode({ brand: r.brand, partNumber: r.part_number, chipNumber: r.chip_number }) : null,
    condition: r.condition,
    warehouseId: r.warehouse_id,
    warehouseName: r.warehouse_short,
    availableQty: r.qty,
    sellPrice: r.sell_price,
    draftCount: r.draft_count,
    sourceOrderId: r.order_id,
    sourceLineNo: r.line_no,
    type: r.type,
    classification: r.classification,
    rank: r.rank,
    speed: r.speed,
    interface: r.interface,
    formFactor: r.form_factor,
    health: r.health,
  }));
}
