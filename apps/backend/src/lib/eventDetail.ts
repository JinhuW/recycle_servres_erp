import type postgres from 'postgres';
import type { AccessKey } from '@recycle-erp/shared';
import type { SqlLike } from '../db';
import type { User } from '../types';
import { canRead } from './access';

// What an audit event says of another area's record, and the key that area
// takes. `listing` is the eBay listing a lot went onto, `lot` a lot by its PO
// and #. A PO's own events name its lines as `lineId`, so that one stays: it
// is a bare id.
const FOREIGN_KEYS: readonly [AccessKey, readonly string[]][] = [
  ['sellorders.view', ['sellOrder', 'sellOrderId', 'closedSellOrderId', 'removedSellOrderLines']],
  ['transfers.view', ['transfer_order_id']],
  ['ebay.view', ['listing']],
  ['orders.view', ['orderId']],
  ['inventory.view', ['lot', 'inventoryId', 'sourceLineId']],
];

/** `e.detail` of an audit ledger row, without what it says of areas `u` can't view. */
export function visibleDetailSql(sql: SqlLike, u: User): postgres.PendingQuery<postgres.Row[]> {
  const hidden = FOREIGN_KEYS.flatMap(([key, fields]) => (canRead(u, key) ? [] : fields));
  return hidden.length === 0 ? sql`e.detail` : sql`(e.detail - ${hidden}::text[])`;
}

/**
 * The stock ledger's rows (`e`) for someone who reads every lot: without its
 * prices and costs, the rows that only say one of them changed are left out.
 */
export function stockEventsFrag(sql: SqlLike, u: User): postgres.PendingQuery<postgres.Row[]> {
  return canRead(u, 'inventory_costs.view') ? sql`TRUE`
    : sql`(e.kind <> 'priced' AND COALESCE(e.detail->>'field', '') NOT IN ('unitCost', 'sellPrice'))`;
}

/** A price reading's source, without the sell order a sale or bid came from for someone who can't view those. */
export function visiblePriceSourceSql(sql: SqlLike, u: User): postgres.PendingQuery<postgres.Row[]> {
  return canRead(u, 'sellorders.view') ? sql`e.source` : sql`regexp_replace(e.source, '^(sale|bid):.*$', '\\1')`;
}
