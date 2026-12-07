// Payments (bank_payments, PAY-<n>) and the transactions they hold
// (bank_transactions, TX-<n>). A payment is the unit the Payments page lists
// and links: every transaction of a payment carries the same link, note, owner
// and ignore state, and its total counts only the ones that are not
// passthrough. Pairing (pair_id) still means "the same money seen twice", and
// a pair always sits inside one payment.

import type { Sql, TransactionSql } from 'postgres';
import type { SqlLike } from '../db';

type Frag = SqlLike;

// The transaction a payment is shown by: one that counts toward the total,
// PayPal first because it names the payee, then the earliest. One fragment, so
// the feed, the tiles and the ledgers all pick the same row.
export function displayLegFrag(sql: Frag, legAlias: string) {
  const a = sql(legAlias);
  return sql`${a}.id = (
    SELECT l.id FROM bank_transactions l
    WHERE l.payment_id = ${a}.payment_id
    ORDER BY l.passthrough, (l.source = 'paypal') DESC, l.posted_at, l.id
    LIMIT 1)`;
}

// What the payment came to: the sum of its transactions that are not
// passthrough. A payment that is passthrough through and through, such as a
// transfer, reads as its display transaction rather than as zero.
export function paymentTotalFrag(sql: Frag, legAlias: string) {
  const a = sql(legAlias);
  return sql`COALESCE(
    (SELECT SUM(l.amount) FROM bank_transactions l
     WHERE l.payment_id = ${a}.payment_id AND NOT l.passthrough),
    ${a}.amount)`;
}

// The payment `legAlias` belongs to holds the transaction numbered `txnNo`:
// search and the deep links may name any transaction of a payment.
export function paymentHasTxnNoFrag(sql: Frag, legAlias: string, txnNo: number) {
  const a = sql(legAlias);
  return sql`EXISTS (SELECT 1 FROM bank_transactions tl
                     WHERE tl.txn_no = ${txnNo} AND tl.payment_id = ${a}.payment_id)`;
}

// A PAY number names the payment it was given to, or, once that was folded
// into another, the one it went to.
export function paymentIsNoFrag(sql: Frag, legAlias: string, paymentNo: number) {
  const a = sql(legAlias);
  return sql`${a}.payment_id = (
    WITH RECURSIVE chain AS (
      SELECT id, merged_into, 0 AS depth FROM bank_payments WHERE payment_no = ${paymentNo}
      UNION ALL
      SELECT p.id, p.merged_into, c.depth + 1 FROM bank_payments p
      JOIN chain c ON p.id = c.merged_into
      WHERE c.depth < 50
    )
    SELECT id FROM chain WHERE merged_into IS NULL LIMIT 1)`;
}

export async function resolvePaymentNo(sql: Frag, paymentNo: number): Promise<string | null> {
  const rows = await sql<{ id: string }[]>`
    WITH RECURSIVE chain AS (
      SELECT id, merged_into, 0 AS depth FROM bank_payments WHERE payment_no = ${paymentNo}
      UNION ALL
      SELECT p.id, p.merged_into, c.depth + 1 FROM bank_payments p
      JOIN chain c ON p.id = c.merged_into
      WHERE c.depth < 50
    )
    SELECT id FROM chain WHERE merged_into IS NULL LIMIT 1`;
  return rows[0]?.id ?? null;
}

type Tx = Sql | TransactionSql;

// Folds two payments into one, keeping `keepId`'s number, or else the older. The caller has
// locked both and judged that their state can be combined (at most one link
// target, owner, internal transaction and note between them). Since every
// transaction of a payment already agrees on that state, a value found on any
// transaction spreads to the ones without it. Returns the kept payment.
export async function mergePaymentsTx(
  tx: Tx, aId: string, bId: string, actorId: string | null, keepId?: string,
): Promise<string> {
  if (aId === bId) return aId;
  const [keep, drop] = await tx<{ id: string }[]>`
    SELECT id FROM bank_payments WHERE id IN (${aId}, ${bId})
    ORDER BY (id = ${keepId ?? null}::uuid) DESC NULLS LAST, payment_no`;
  await tx`UPDATE bank_transactions SET payment_id = ${keep.id} WHERE payment_id = ${drop.id}`;
  await tx`UPDATE bank_payments SET merged_into = ${keep.id} WHERE id = ${drop.id}`;
  await spreadPaymentStateTx(tx, keep.id, actorId);
  return keep.id;
}

export async function spreadPaymentStateTx(tx: Tx, paymentId: string, actorId: string | null): Promise<void> {
  await tx`
    UPDATE bank_transactions t
    SET note = s.note, note_by = s.note_by, note_at = s.note_at
    FROM (SELECT note, note_by, note_at FROM bank_transactions
          WHERE payment_id = ${paymentId} AND note IS NOT NULL
          ORDER BY note_at LIMIT 1) s
    WHERE t.payment_id = ${paymentId} AND t.note IS NULL`;
  await tx`
    UPDATE bank_transactions t
    SET internal_txn_id = s.internal_txn_id, category = 'transfer', category_manual = TRUE
    FROM (SELECT internal_txn_id FROM bank_transactions
          WHERE payment_id = ${paymentId} AND internal_txn_id IS NOT NULL LIMIT 1) s
    WHERE t.payment_id = ${paymentId} AND t.internal_txn_id IS NULL`;
  // A link replaces the owner tag in the same statement: the CHECK refuses a
  // row that is both linked and assigned.
  const linked = await tx`
    UPDATE bank_transactions t
    SET order_id = s.order_id, sell_order_id = s.sell_order_id, link_kind = s.link_kind,
        link_auto = s.link_auto, linked_by = s.linked_by, linked_at = s.linked_at,
        assignee_id = NULL, assigned_by = NULL, assigned_at = NULL
    FROM (SELECT order_id, sell_order_id, link_kind, link_auto, linked_by, linked_at
          FROM bank_transactions
          WHERE payment_id = ${paymentId} AND linked_at IS NOT NULL LIMIT 1) s
    WHERE t.payment_id = ${paymentId} AND t.linked_at IS NULL AND NOT t.ignored`;
  if (linked.count === 0) {
    await tx`
      UPDATE bank_transactions t
      SET assignee_id = s.assignee_id, assigned_by = COALESCE(${actorId}::uuid, s.assigned_by),
          assigned_at = NOW()
      FROM (SELECT assignee_id, assigned_by FROM bank_transactions
            WHERE payment_id = ${paymentId} AND assignee_id IS NOT NULL LIMIT 1) s
      WHERE t.payment_id = ${paymentId} AND t.assignee_id IS NULL
        AND t.order_id IS NULL AND t.sell_order_id IS NULL`;
  }
}

// Moves transactions out into a payment of their own. Whatever they carried as
// members of the old payment is the caller's to clear: what leaving means for
// a link differs between an ungroup and a sync letting go of a failed leg.
export async function splitIntoNewPaymentTx(tx: Tx, legIds: readonly string[]): Promise<string | null> {
  if (legIds.length === 0) return null;
  const [p] = await tx<{ id: string }[]>`INSERT INTO bank_payments DEFAULT VALUES RETURNING id`;
  await tx`UPDATE bank_transactions SET payment_id = ${p.id} WHERE id IN ${tx(legIds as string[])}`;
  return p.id;
}
