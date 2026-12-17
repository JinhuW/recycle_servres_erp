import type postgres from 'postgres';
import type { AccessKey } from '@recycle-erp/shared';
import type { SqlLike } from '../db';
import type { User } from '../types';
import { canRead } from './access';

// What an audit event says of another area's record, and the key that area
// takes. `listing` is the eBay listing a lot went onto.
const FOREIGN_KEYS: readonly [AccessKey, readonly string[]][] = [
  ['sellorders.view', ['sellOrder', 'sellOrderId', 'removedSellOrderLines']],
  ['transfers.view', ['transfer_order_id']],
  ['ebay.view', ['listing']],
];

/** `e.detail` of an audit ledger row, without what it says of areas `u` can't view. */
export function visibleDetailSql(sql: SqlLike, u: User): postgres.PendingQuery<postgres.Row[]> {
  const hidden = FOREIGN_KEYS.flatMap(([key, fields]) => (canRead(u, key) ? [] : fields));
  return hidden.length === 0 ? sql`e.detail` : sql`(e.detail - ${hidden}::text[])`;
}
