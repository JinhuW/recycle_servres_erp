// What a PO must carry before it can leave Draft. One implementation, two
// readers: the advance guard enforces it, and GET /api/orders/:id reports the
// full list as `blockers` (and the older `txnRequired` / `chatShotRequired` /
// `cashShotRequired` flags) so both shells can refuse before the round-trip.
// Split out because a second copy of a predicate is how the client ends up
// blocking an order the server would have let through.
//
// Two kinds of blocker live here. The *facts* — where the goods came from,
// how they travel, who collected them or which box carries them, how the
// company paid — are the hand-off's to collect, so only the hand-off refuses
// on them (`leaveDraftBlockers` + `ENFORCED_EVERYWHERE`). The *proof* rules
// below are held against every door, a manager stage-jump included.
//
// Three rules, by who paid and how:
//   company card — the PayPal transaction id, or a PayPal / Mercury payment
//                  a manager linked to the PO. Not for a PO saved as cash
//                  before cash was retired. NULL method is a row that was
//                  never asked: read as PayPal, still required. And the id must
//                  be one the PayPal sync has seen in our account — once any
//                  PayPal account has synced into this environment. Until
//                  then (a dev box, the test suite) the synced table says
//                  nothing about the world and the rule stays off, in the
//                  same fail-open spirit as an absent cutoff key.
//   company cash — legacy POs only: a screenshot of the amount handed over,
//                  as a Payment attachment. Its own bucket, not Submission: a receipt or a
//                  lot manifest left there is not proof of what was paid.
//   self-paid    — the chat with the seller, as a Submission attachment. No
//                  transaction id: a self-paid order is reimbursed from
//                  commission, not matched against the bank.

import { countsFrag } from '../banktx/payments';
import { getWorkspaceSetting } from '../lib/settings';
import { wasEverSubmitted } from './orderAudit';
import type { SqlLike } from './orderAudit';

// Stamped as NOW() by migrations 0115 / 0126 / 0128, so every environment
// grandfathers the orders it already had when each rule reached it. An absent
// key means the rule is off — a workspace that somehow lost the row fails
// open, never closed.
const TXN_CUTOFF_KEY = 'po_company_txn_required_from';
const CHAT_CUTOFF_KEY = 'po_self_pay_chat_required_from';
const CASH_CUTOFF_KEY = 'po_cash_shot_required_from';

export type TxnRuleOrder = {
  payment: string;
  payment_method: string | null;
  created_at: Date;
};

/** The three cutoffs, read in one round-trip. Null means the rule is off,
 *  exactly as `getWorkspaceSetting` treats an absent key or a JSON null. */
export type Cutoffs = Readonly<Record<CutoffKey, string | null>>;
type CutoffKey = typeof TXN_CUTOFF_KEY | typeof CHAT_CUTOFF_KEY | typeof CASH_CUTOFF_KEY;

export async function readCutoffs(sql: SqlLike): Promise<Cutoffs> {
  const rows = await sql<{ key: string; value: unknown }[]>`
    SELECT key, value FROM workspace_settings
    WHERE key = ANY(${[TXN_CUTOFF_KEY, CHAT_CUTOFF_KEY, CASH_CUTOFF_KEY]})
  `;
  const byKey = new Map(rows.map((r) => [r.key, r.value]));
  const pick = (k: CutoffKey): string | null => (byKey.get(k) ?? null) as string | null;
  return {
    [TXN_CUTOFF_KEY]: pick(TXN_CUTOFF_KEY),
    [CHAT_CUTOFF_KEY]: pick(CHAT_CUTOFF_KEY),
    [CASH_CUTOFF_KEY]: pick(CASH_CUTOFF_KEY),
  };
}

async function afterCutoff(
  tx: SqlLike, key: CutoffKey, createdAt: Date, cutoffs?: Cutoffs,
): Promise<boolean> {
  const cutoff = cutoffs
    ? cutoffs[key]
    : await getWorkspaceSetting<string | null>(tx, key, null);
  return cutoff !== null && createdAt >= new Date(cutoff);
}

/** Whether the transaction-id rule still asks this order for an id. A
 *  linked payment answers it, so the field stops being required. */
export async function txnRequiredFor(
  tx: SqlLike, order: TxnRuleOrder & { id: string }, cutoffs?: Cutoffs,
): Promise<boolean> {
  if (order.payment !== 'company' || order.payment_method === 'cash') return false;
  if (!await afterCutoff(tx, TXN_CUTOFF_KEY, order.created_at, cutoffs)) return false;
  return !await hasLiveCostPayment(tx, order.id);
}

/** Whether a bank payment that still stands is linked to this PO's cost. A
 *  manager's link names the payment as surely as a typed id does, and a
 *  Mercury payment has no id to type. One that failed or was reversed names a
 *  payment that did not happen; one still pending counts, as the money is on
 *  its way. A pair is read by its PayPal leg, as the PO's ledger reads it:
 *  PayPal reverses in place, and the Mercury leg that funded the payment stays
 *  settled beside it. */
export async function hasLiveCostPayment(tx: SqlLike, orderId: string): Promise<boolean> {
  const rows = await tx`
    SELECT 1 FROM bank_transactions bt
    WHERE bt.order_id = ${orderId} AND bt.link_kind = 'payment'
      AND ${countsFrag(tx, 'bt')}
      AND bt.settle_status <> 'failed' AND bt.settle_status <> 'reversed' LIMIT 1`;
  return rows.length > 0;
}

/** Whether this order is governed by the rule AND still fails it. */
async function companyPayTxnMissing(
  tx: SqlLike,
  order: TxnRuleOrder & { id: string; paypal_txn_id: string | null },
  cutoffs?: Cutoffs,
): Promise<boolean> {
  // Cheapest test first: the cutoff lookup only runs for an order that would
  // actually be blocked by it, so the common advance costs no extra query.
  if (order.payment !== 'company' || order.payment_method === 'cash') return false;
  if ((order.paypal_txn_id ?? '').trim() !== '') return false;
  if (!await afterCutoff(tx, TXN_CUTOFF_KEY, order.created_at, cutoffs)) return false;
  return !await hasLiveCostPayment(tx, order.id);
}

/** Whether this order is governed by the rule, names an id, and that id is
 *  not among the PayPal transactions synced from our account. Any PayPal row
 *  counts — linked elsewhere, ignored, pending or reversed — because the
 *  question is whether the payment exists, not whether it is free; Mercury
 *  legs carrying a parsed id do not, because they are not our PayPal account.
 *  Off until a PayPal account has synced: an empty table proves nothing. */
export async function companyPayTxnUnknown(
  tx: SqlLike,
  order: TxnRuleOrder & { paypal_txn_id: string | null },
  cutoffs?: Cutoffs,
): Promise<boolean> {
  if (order.payment !== 'company' || order.payment_method === 'cash') return false;
  const id = (order.paypal_txn_id ?? '').trim();
  if (id === '') return false;
  if (!await afterCutoff(tx, TXN_CUTOFF_KEY, order.created_at, cutoffs)) return false;
  const synced = await tx`SELECT 1 FROM bank_accounts WHERE source = 'paypal' LIMIT 1`;
  if (synced.length === 0) return false;
  const hit = await tx`
    SELECT 1 FROM bank_transactions
    WHERE source = 'paypal' AND UPPER(paypal_txn_id) = UPPER(${id}) LIMIT 1`;
  return hit.length === 0;
}

export type ChatRuleOrder = { payment: string; created_at: Date };

/** Whether the chat-history rule governs this order at all. */
export async function chatShotRequiredFor(
  tx: SqlLike, order: ChatRuleOrder, cutoffs?: Cutoffs,
): Promise<boolean> {
  if (order.payment !== 'self') return false;
  return afterCutoff(tx, CHAT_CUTOFF_KEY, order.created_at, cutoffs);
}

/** Whether this order is governed by the chat rule AND still fails it. Any
 *  Submission attachment satisfies it: that status has no finer purpose, and
 *  a receipt left there is still the purchaser's evidence for the deal. */
async function selfPayChatMissing(
  tx: SqlLike,
  order: ChatRuleOrder & { id: string },
  cutoffs?: Cutoffs,
): Promise<boolean> {
  if (order.payment !== 'self') return false;
  if (!await afterCutoff(tx, CHAT_CUTOFF_KEY, order.created_at, cutoffs)) return false;
  const rows = await tx`
    SELECT 1 FROM order_status_attachments
    WHERE order_id = ${order.id} AND status = 'Submission' LIMIT 1
  `;
  return rows.length === 0;
}

export type CashRuleOrder = { payment: string; payment_method: string | null; created_at: Date };

/** Whether the cash-screenshot rule governs this order at all. */
export async function cashShotRequiredFor(
  tx: SqlLike, order: CashRuleOrder, cutoffs?: Cutoffs,
): Promise<boolean> {
  if (order.payment !== 'company' || order.payment_method !== 'cash') return false;
  return afterCutoff(tx, CASH_CUTOFF_KEY, order.created_at, cutoffs);
}

/** Whether this order is governed by the cash rule AND still fails it. */
async function companyCashShotMissing(
  tx: SqlLike,
  order: CashRuleOrder & { id: string },
  cutoffs?: Cutoffs,
): Promise<boolean> {
  if (order.payment !== 'company' || order.payment_method !== 'cash') return false;
  if (!await afterCutoff(tx, CASH_CUTOFF_KEY, order.created_at, cutoffs)) return false;
  const rows = await tx`
    SELECT 1 FROM order_status_attachments
    WHERE order_id = ${order.id} AND status = 'Payment' LIMIT 1
  `;
  return rows.length === 0;
}

export type LeaveDraftBlocker =
  | { kind: 'noCost' }
  | { kind: 'zeroCost' }
  | { kind: 'missingWarehouse' }
  | { kind: 'missingSource' }
  | { kind: 'missingDelivery' }
  | { kind: 'missingTracking' }
  | { kind: 'missingTxnId' }
  | { kind: 'unknownTxnId'; paypalTxnId: string }
  | { kind: 'missingChatShot' }
  | { kind: 'missingCashShot' };

export type LeaveDraftOrder = TxnRuleOrder & {
  id: string;
  paypal_txn_id: string | null;
  total_cost: number | null;
  warehouse_id: string | null;
  source: string | null;
  handoff_method: string | null;
  handoff_by: string | null;
  has_package: boolean;
};

/** The blockers every door refuses on. The facts are the hand-off's to
 *  collect: `/advance` and a manager stage-jump ignore them, so a Draft from
 *  before the hand-off existed (NULL source, NULL method) is never stuck. The
 *  warehouse is not a hand-off question but where the stock lands, and nothing
 *  past Draft asks for it again — so it is held against every door. */
export const ENFORCED_EVERYWHERE: ReadonlySet<LeaveDraftBlocker['kind']> =
  new Set(['noCost', 'zeroCost', 'missingWarehouse', 'missingTxnId', 'unknownTxnId', 'missingChatShot', 'missingCashShot']);

/** Every reason this Draft cannot leave, in the order the page lists them.
 *  Local reads only — never calls PayPal; the routes pull once before the
 *  advance when the id is unknown, so GET can report this list freely.
 *
 *  `noCost` is per order, not per line — a $0 line inside a priced lot is
 *  legitimate — and fees don't count: freight on free goods is still a PO
 *  without a cost. No cutoff, unlike the proof rules: a cost can always be
 *  added to an old Draft. First submission only: a PO back in Draft after a
 *  purchaser's edit re-submits as it was accepted, and the manager's
 *  change-review is where that edit is judged. The history read only runs
 *  for a $0 Draft, so the common advance pays nothing for it.
 *
 *  `zeroCost` is a $0 Draft whose products were entered at $0, which a free lot
 *  legitimately is: only the hand-off's `confirmZeroCost` passes it. `noCost` is
 *  the rest, nothing to price or a header pinned at $0 over priced lines.
 *
 *  `pre` hands in reads a caller already made (GET needs both for its own
 *  response); left out, each is read here, from `tx`. */
export async function leaveDraftBlockers(
  tx: SqlLike,
  o: LeaveDraftOrder,
  pre: { cutoffs?: Cutoffs; everSubmitted?: boolean } = {},
): Promise<LeaveDraftBlocker[]> {
  const { cutoffs } = pre;
  const out: LeaveDraftBlocker[] = [];
  if (!(Number(o.total_cost) > 0) && !(pre.everSubmitted ?? await wasEverSubmitted(tx, o.id))) {
    const [lines] = await tx`
      SELECT COALESCE(SUM(qty), 0)::int AS units, COALESCE(SUM(qty * unit_cost), 0)::float AS goods
      FROM order_lines WHERE order_id = ${o.id}` as unknown as { units: number; goods: number }[];
    out.push({ kind: lines.units > 0 && !(lines.goods > 0) ? 'zeroCost' : 'noCost' });
  }
  if (o.warehouse_id === null) out.push({ kind: 'missingWarehouse' });
  if (o.source === null) out.push({ kind: 'missingSource' });
  if (o.handoff_method === null || (o.handoff_method === 'pickup' && o.handoff_by === null)) {
    out.push({ kind: 'missingDelivery' });
  }
  if (o.handoff_method === 'label' && !o.has_package) out.push({ kind: 'missingTracking' });
  if (await companyPayTxnMissing(tx, o, cutoffs)) out.push({ kind: 'missingTxnId' });
  if (await companyPayTxnUnknown(tx, o, cutoffs)) {
    out.push({ kind: 'unknownTxnId', paypalTxnId: o.paypal_txn_id!.trim() });
  }
  if (await selfPayChatMissing(tx, o, cutoffs)) out.push({ kind: 'missingChatShot' });
  if (await companyCashShotMissing(tx, o, cutoffs)) out.push({ kind: 'missingCashShot' });
  return out;
}
