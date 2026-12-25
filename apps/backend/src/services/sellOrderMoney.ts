import type { SqlLike } from '../db';
import { canRead } from '../lib/access';
import type { User } from '../types';
import { countsFrag } from '../banktx/payments';

// What a customer has paid on a sell order, in the order's own currency, from
// the two places money is recorded: the managers' RMB Flow (sale entries) and
// the bank payments linked on the Payments page. Each source counts only for
// someone who may read it, so a total never leaks the other area's figures;
// null when the viewer reads neither.
//
// An entry in the order's currency counts as written. A dollar entry on a CNY
// order counts at the rate it was booked at (amount_cny); anything else goes
// through dollars, a CNY entry at the latest stored rate (it carries none of
// its own; read from the table, never fetched, so a list can't wait on it)
// and the order's own frozen rate for the last step.
export function receivedNativeFrag(sql: SqlLike, u: User, so: string) {
  const a = sql(so);
  const rmb = canRead(u, 'rmb.view');
  const bank = canRead(u, 'payments.view');
  if (!rmb && !bank) return sql`NULL::float`;
  const rmbPart = !rmb ? sql`0` : sql`(
    SELECT COALESCE(SUM(
      (CASE WHEN e.direction = 'in' THEN 1 ELSE -1 END) *
      CASE WHEN e.currency = ${a}.currency_code THEN e.amount
           WHEN ${a}.currency_code = 'CNY' THEN e.amount_cny
           ELSE (CASE WHEN e.currency = 'USD' THEN e.amount ELSE e.amount_cny / (
                  SELECT r.rate FROM fx_rates r WHERE r.base_currency = 'USD' AND r.quote_currency = 'CNY'
                  ORDER BY r.fetched_at DESC LIMIT 1) END)
                / ${a}.fx_rate_to_usd
      END), 0)
    FROM accounting_entries e
    WHERE e.sell_order_id = ${a}.id AND e.kind = 'sale' AND e.voided_at IS NULL)`;
  const bankPart = !bank ? sql`0` : sql`(
    SELECT COALESCE(SUM(bt.amount), 0) / ${a}.fx_rate_to_usd
    FROM bank_transactions bt
    WHERE bt.sell_order_id = ${a}.id AND ${countsFrag(sql, 'bt')}
      AND bt.settle_status NOT IN ('failed', 'reversed'))`;
  return sql`ROUND((${rmbPart} + ${bankPart})::numeric, 2)::float`;
}

// Whether anything was recorded as received at all, by the same reading rules:
// a Done order without one is the case the page flags. Null when unreadable.
export function hasReceiptFrag(sql: SqlLike, u: User, so: string) {
  const a = sql(so);
  const rmb = canRead(u, 'rmb.view');
  const bank = canRead(u, 'payments.view');
  if (!rmb && !bank) return sql`NULL::boolean`;
  return sql`(${rmb ? sql`EXISTS (
      SELECT 1 FROM accounting_entries e
      WHERE e.sell_order_id = ${a}.id AND e.kind = 'sale' AND e.direction = 'in' AND e.voided_at IS NULL)` : sql`FALSE`}
    OR ${bank ? sql`EXISTS (
      SELECT 1 FROM bank_transactions bt
      WHERE bt.sell_order_id = ${a}.id AND bt.link_kind = 'payment' AND ${countsFrag(sql, 'bt')}
        AND bt.settle_status NOT IN ('failed', 'reversed'))` : sql`FALSE`})`;
}

// The goods' cost in dollars, from the lots the lines came from. A typed line
// has no lot and so no cost; `cost_known` says whether every line had one, so
// a margin is not shown off half the order. Null without the costs access.
export function costUsdFrag(sql: SqlLike, u: User, so: string) {
  const a = sql(so);
  if (!canRead(u, 'inventory_costs.view')) return { cost: sql`NULL::float`, known: sql`NULL::boolean` };
  return {
    cost: sql`(SELECT ROUND(COALESCE(SUM(c_sol.qty * c_ol.unit_cost), 0)::numeric, 2)::float
               FROM sell_order_lines c_sol JOIN order_lines c_ol ON c_ol.id = c_sol.inventory_id
               WHERE c_sol.sell_order_id = ${a}.id)`,
    known: sql`NOT EXISTS (SELECT 1 FROM sell_order_lines k_sol
                           LEFT JOIN order_lines k_ol ON k_ol.id = k_sol.inventory_id
                           WHERE k_sol.sell_order_id = ${a}.id AND k_sol.qty > 0
                             AND (k_ol.id IS NULL OR k_ol.unit_cost IS NULL))`,
  };
}

// Where an order stands with its money, as the list and the order page show it.
// A Draft or Packing order has been invoiced nothing, so nothing is due yet; a
// Closed one owes nothing. Margin is on the goods, before fees.
export function moneyState(o: {
  status: string; nativeTotal: number; totalUsd: number;
  received: number | null; hasReceipt: boolean | null;
  costUsd: number | null; costKnown: boolean | null;
}) {
  const owes = o.status === 'Shipped' || o.status === 'Awaiting payment' || o.status === 'Done';
  const balanceDue = o.received === null || !owes ? null : +(o.nativeTotal - o.received).toFixed(2);
  const costKnown = o.costUsd !== null && o.costKnown === true;
  return {
    received: o.received,
    balanceDue,
    // The red flag: the sale is booked Done and nothing says it was paid.
    doneUnpaid: o.status === 'Done' && o.hasReceipt === false,
    costUsd: costKnown ? o.costUsd : null,
    marginPct: costKnown && o.totalUsd > 0
      ? +(((o.totalUsd - (o.costUsd as number)) / o.totalUsd) * 100).toFixed(1) : null,
    profitUsd: costKnown ? +(o.totalUsd - (o.costUsd as number)).toFixed(2) : null,
  };
}
