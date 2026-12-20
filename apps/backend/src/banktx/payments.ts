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
    SELECT dl.id FROM bank_transactions dl
    WHERE dl.payment_id = ${a}.payment_id
    ORDER BY dl.passthrough, (dl.source = 'paypal') DESC, dl.posted_at, dl.id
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

// What of a payment is filed as sell order fees (bank_payment_fees), in
// dollars. A carrier's bill is shared between the orders it covers.
export function feeSumFrag(sql: Frag, legAlias: string) {
  const a = sql(legAlias);
  return sql`(SELECT COALESCE(SUM(pf.amount_usd), 0) FROM bank_payment_fees pf
              WHERE pf.payment_id = ${a}.payment_id)`;
}

export function hasFeesFrag(sql: Frag, legAlias: string) {
  const a = sql(legAlias);
  return sql`EXISTS (SELECT 1 FROM bank_payment_fees pf WHERE pf.payment_id = ${a}.payment_id)`;
}

// Nothing of the payment is left to file.
export function feesCoverFrag(sql: Frag, legAlias: string) {
  return sql`(${hasFeesFrag(sql, legAlias)}
    AND ${feeSumFrag(sql, legAlias)} >= ABS(${paymentTotalFrag(sql, legAlias)}))`;
}

// Whether transaction `legAlias` counts toward what its payment paid: it is
// not passthrough, or nothing in its payment is and it is the one the payment
// is shown by. The same fallback paymentTotalFrag reads, so a PO's paid figure
// and the payment's total cannot disagree about a payment that is passthrough
// through and through.
export function countsFrag(sql: Frag, legAlias: string) {
  const a = sql(legAlias);
  return sql`(NOT ${a}.passthrough OR (
    NOT EXISTS (SELECT 1 FROM bank_transactions cl
                WHERE cl.payment_id = ${a}.payment_id AND NOT cl.passthrough)
    AND ${displayLegFrag(sql, legAlias)}))`;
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

// Locks every transaction of the payments `legIds` belong to, in id order,
// and reports whether it got them all. The sync passes `skipLocked`: a
// payment a manager is working on right now is theirs, and waiting on it from
// inside a pass that already holds other rows is how the two deadlock.
export async function lockPaymentMembersTx(
  tx: Tx, legIds: readonly string[], opts: { skipLocked: boolean },
): Promise<boolean> {
  const ids = [...legIds];
  const members = await tx<{ id: string }[]>`
    SELECT id FROM bank_transactions
    WHERE payment_id IN (SELECT payment_id FROM bank_transactions WHERE id = ANY(${ids}::uuid[]))`;
  const locked = await tx<{ id: string }[]>`
    SELECT id FROM bank_transactions
    WHERE id = ANY(${members.map((m) => m.id)}::uuid[])
    ORDER BY id
    FOR NO KEY UPDATE ${opts.skipLocked ? tx`SKIP LOCKED` : tx``}`;
  return locked.length === members.length;
}

// Folds the payments of transactions `legA` and `legB` into one, keeping the
// number of `keepLeg`'s payment, or else the older. The payments are read
// here, not passed in: a pass that merged earlier may have moved either leg
// since the caller looked. The caller has locked both payments and judged
// that their state can be combined (at most one link target, owner, internal
// transaction and note between them). Since every transaction of a payment
// already agrees on that state, a value found on any transaction spreads to
// the ones without it. Returns the kept payment.
export async function mergePaymentsTx(
  tx: Tx, legA: string, legB: string, actorId: string | null, keepLeg?: string,
): Promise<string> {
  const rows = await tx<{ id: string; payment_id: string }[]>`
    SELECT id, payment_id FROM bank_transactions WHERE id IN (${legA}, ${legB})`;
  const pa = rows.find((r) => r.id === legA)!.payment_id;
  const pb = rows.find((r) => r.id === legB)!.payment_id;
  if (pa === pb) {
    await spreadPaymentStateTx(tx, pa, actorId);
    return pa;
  }
  const keepId = keepLeg === legA ? pa : keepLeg === legB ? pb : null;
  const [keep, drop] = await tx<{ id: string }[]>`
    SELECT id FROM bank_payments WHERE id IN (${pa}, ${pb})
    ORDER BY (id = ${keepId}::uuid) DESC NULLS LAST, payment_no`;
  await tx`UPDATE bank_transactions SET payment_id = ${keep.id} WHERE payment_id = ${drop.id}`;
  await tx`UPDATE bank_payment_fees SET payment_id = ${keep.id} WHERE payment_id = ${drop.id}`;
  await tx`UPDATE bank_payments SET merged_into = ${keep.id} WHERE id = ${drop.id}`;
  await spreadPaymentStateTx(tx, keep.id, actorId);
  return keep.id;
}

// A pair is one payment. Code from before payments (an old instance still
// draining during a deploy) can pair two legs without merging their
// payments; each sync puts them back together before it reads anything.
export async function healSplitPairsTx(tx: Tx): Promise<number> {
  const split = await tx<{ a: string; b: string }[]>`
    SELECT MIN(id::text)::uuid AS a, MAX(id::text)::uuid AS b
    FROM bank_transactions
    WHERE pair_id IS NOT NULL
    GROUP BY pair_id
    HAVING COUNT(DISTINCT payment_id) > 1`;
  let healed = 0;
  for (const { a, b } of split) {
    if (!await lockPaymentMembersTx(tx, [a, b], { skipLocked: true })) continue;
    await mergePaymentsTx(tx, a, b, null);
    healed++;
  }
  return healed;
}

// A transfer counts once it is linked, because on its own it can only be a
// pair's PayPal half the bank classed as a transfer. One a manager put into a
// payment beside a charge is not that: it is the pull that funded the charge,
// or some other money passing through, and linked with the charge it would
// be counted on top of it. It is pinned passthrough, as a manager's verdict, while
// something else in the payment counts; a payment of nothing but transfers is
// left to the automatic rule. A transaction that moves to another payment
// leaves the pin behind with every other passthrough verdict, and this runs
// again for the payment it lands in.
export async function pinJoinedTransfersTx(tx: Tx, paymentId: string): Promise<void> {
  await tx`
    UPDATE bank_transactions t SET passthrough_manual = TRUE
    WHERE t.payment_id = ${paymentId}
      AND t.category = 'transfer' AND t.pair_id IS NULL AND t.passthrough_manual IS NULL
      AND EXISTS (
        SELECT 1 FROM bank_transactions m
        WHERE m.payment_id = t.payment_id
          AND NOT (m.category = 'transfer' AND m.pair_id IS NULL AND m.passthrough_manual IS NULL)
          AND NOT COALESCE(m.passthrough_manual, m.pair_id IS NOT NULL AND m.source = 'mercury'))`;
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
  // Last: the internal transaction above can turn members into transfers.
  await pinJoinedTransfersTx(tx, paymentId);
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
