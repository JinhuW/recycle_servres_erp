import type { SqlLike } from '../db';
import { committedQtySql, sellableLineStatuses } from '../lib/sellCommitment';

/** A found lot of a lot's product, and what it can still give the sell order. */
export type FoundLot = { inventoryId: string; free: number; note: string | null };

/**
 * The found lots of each lot's product, where its source lot stands, keyed by
 * the lot asked about. `free` leaves out what other orders and listings hold,
 * but not `sellOrderId`'s own claim. Found units are stock from the moment
 * they are found, before the sell order is saved with them, so this is how its
 * editor, and POST /api/inventory/:id/found, know of units already added.
 */
export async function foundLotsByLine(
  sql: SqlLike, lineIds: readonly string[], sellOrderId: string | null,
): Promise<Map<string, FoundLot[]>> {
  const out = new Map<string, FoundLot[]>();
  if (lineIds.length === 0) return out;
  const rows = await sql<{ line_id: string; id: string; free: number; found_note: string | null }[]>`
    SELECT l.id AS line_id, f.id, f.found_note,
           GREATEST(0, f.qty - ${committedQtySql(sql, sql`f.id`, { excludeOrderId: sellOrderId })})::int AS free
    FROM order_lines l
    JOIN order_lines src ON src.id = COALESCE(l.found_of, l.id)
    JOIN orders o ON o.id = src.order_id AND o.archived_at IS NULL
    JOIN order_lines f ON f.found_of = src.id
     AND f.transfer_order_id IS NULL
     AND f.warehouse_id IS NOT DISTINCT FROM src.warehouse_id
     AND f.status = ANY(${sellableLineStatuses()}::text[])
    WHERE l.id = ANY(${[...lineIds]}::uuid[])
    ORDER BY f.created_at, f.id
  `;
  for (const r of rows) {
    const lots = out.get(r.line_id) ?? [];
    lots.push({ inventoryId: r.id, free: r.free, note: r.found_note });
    out.set(r.line_id, lots);
  }
  return out;
}

export const foundFree = (lots: readonly FoundLot[]): number => lots.reduce((a, l) => a + l.free, 0);
