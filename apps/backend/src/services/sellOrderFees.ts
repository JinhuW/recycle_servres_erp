// What a sale cost us beyond the goods: shipping, processing, customs. A fee
// is a payment, so it lives where the money does — an RMB Flow entry of kind
// `fee`, or a share of a bank payment (bank_payment_fees). This file is the
// order's view of both. It is shown on the sell order only: no profit figure
// or commission reads it, and nothing here reaches the customer's total.

import type postgres from 'postgres';
import { SELL_ORDER_FEE_NAME_MAX, SELL_ORDER_FEE_TYPES, isSellOrderFeeType, type SellOrderFeeType } from '@recycle-erp/shared';
import { displayLegFrag } from '../banktx/payments';
import type { SqlLike } from '../db';
import { cnyPerUsdOnFrag } from '../lib/fx';

type Frag = postgres.PendingQuery<postgres.Row[]>;

/** A fee's type, and the name an `other` one has to carry. */
export function parseFeeType(
  type: unknown, name: unknown,
): { type: SellOrderFeeType; name: string | null } | { error: string } {
  if (!isSellOrderFeeType(type)) return { error: `feeType must be one of ${SELL_ORDER_FEE_TYPES.join(', ')}` };
  if (type !== 'other') return { type, name: null };
  const text = typeof name === 'string' ? name.trim() : '';
  if (!text || text.length > SELL_ORDER_FEE_NAME_MAX) {
    return { error: `an other fee needs a name of up to ${SELL_ORDER_FEE_NAME_MAX} characters` };
  }
  return { type, name: text };
}

// Entry `e` in dollars, at the ledger's rate on its day; money back is
// negative. A dollar entry is the dollars it says.
const entryUsd = (sql: SqlLike) => sql`ROUND((
  CASE WHEN e.currency = 'USD' THEN e.amount
       ELSE e.amount / NULLIF(${cnyPerUsdOnFrag(sql, sql`e.occurred_on`)}, 0)::numeric END
  * CASE WHEN e.direction = 'out' THEN 1 ELSE -1 END)::numeric, 2)`;

// A payment that failed or came back cost nothing.
const liveShare = (sql: SqlLike) => sql`EXISTS (
  SELECT 1 FROM bank_transactions bt
  WHERE bt.payment_id = f.payment_id AND ${displayLegFrag(sql, 'bt')}
    AND bt.settle_status NOT IN ('failed', 'reversed'))`;

/** The order's fees in dollars, as a column. */
export function feesUsdFrag(sql: SqlLike, idCol: Frag) {
  return sql`(
    COALESCE((SELECT SUM(f.amount_usd) FROM bank_payment_fees f
              WHERE f.sell_order_id = ${idCol} AND ${liveShare(sql)}), 0)
    + COALESCE((SELECT SUM(${entryUsd(sql)}) FROM accounting_entries e
                WHERE e.sell_order_id = ${idCol} AND e.kind = 'fee' AND e.voided_at IS NULL), 0)
  )::float`;
}

/** Every fee on the order, oldest payment first. Where the money is kept is
 *  said only to someone who can open that book. */
export async function sellOrderFees(sql: SqlLike, id: string, sees: { rmb: boolean; bank: boolean }) {
  const [head] = await sql<{ total: number }[]>`
    SELECT ${feesUsdFrag(sql, sql`so.id`)} AS total FROM sell_orders so WHERE so.id = ${id}`;
  if (!head) return null;
  const rows = await sql<{
    id: string; source: 'rmb' | 'bank'; type: SellOrderFeeType; name: string | null; note: string | null;
    amount_usd: number | null; counts: boolean;
    direction: 'in' | 'out' | null; amount: number | null; currency: string | null; method: string | null;
    person: string | null; txn_id: string | null; payment_no: string | null; party: string | null;
    settle_status: string | null; payment_usd: number | null; others_usd: number | null;
  }[]>`
    SELECT * FROM (
      SELECT e.id, 'rmb' AS source, e.fee_type AS type, e.fee_name AS name, e.note,
             ${entryUsd(sql)}::float AS amount_usd, TRUE AS counts,
             e.direction, e.amount::float AS amount, e.currency::text AS currency, e.method, m.name AS person,
             NULL::text AS txn_id, NULL::bigint AS payment_no, e.counterparty AS party,
             NULL::text AS settle_status, NULL::float AS payment_usd, NULL::float AS others_usd,
             e.occurred_on AS on_day, e.created_at
      FROM accounting_entries e JOIN users m ON m.id = e.manager_id
      WHERE e.sell_order_id = ${id} AND e.kind = 'fee' AND e.voided_at IS NULL
      UNION ALL
      SELECT f.id::text, 'bank', f.fee_type, f.fee_name, f.note,
             f.amount_usd::float, bt.settle_status NOT IN ('failed', 'reversed'),
             NULL, NULL, NULL, NULL, NULL,
             bt.id::text, p.payment_no, bt.counterparty,
             bt.settle_status,
             ABS(COALESCE((SELECT SUM(l.amount) FROM bank_transactions l
                           WHERE l.payment_id = f.payment_id AND NOT l.passthrough), bt.amount))::float,
             (SELECT COALESCE(SUM(o.amount_usd), 0) FROM bank_payment_fees o
              WHERE o.payment_id = f.payment_id AND o.id <> f.id)::float,
             (bt.posted_at AT TIME ZONE 'UTC')::date, f.created_at
      FROM bank_payment_fees f
      JOIN bank_payments p ON p.id = f.payment_id
      JOIN bank_transactions bt ON bt.payment_id = f.payment_id AND ${displayLegFrag(sql, 'bt')}
      WHERE f.sell_order_id = ${id}
    ) x ORDER BY on_day, created_at, id`;
  return {
    totalUsd: head.total,
    fees: rows.map((r) => ({
      id: r.id, source: r.source, type: r.type, name: r.name, note: r.note,
      amountUsd: r.amount_usd, counts: r.counts,
      entry: r.source === 'rmb' && sees.rmb
        ? { direction: r.direction, amount: r.amount, currency: r.currency, method: r.method, paidBy: r.person }
        : null,
      payment: r.source === 'bank' && sees.bank
        ? {
            txnId: r.txn_id, paymentNo: Number(r.payment_no), counterparty: r.party, settleStatus: r.settle_status,
            amountUsd: r.payment_usd, othersUsd: r.others_usd,
          }
        : null,
    })),
  };
}
