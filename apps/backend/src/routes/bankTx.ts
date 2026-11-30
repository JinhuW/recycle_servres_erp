// Bank-transaction reconciliation API (manager Payments page). Fully
// manager-only, so the sub-app self-applies auth + the role gate (coordinator
// pattern) and index.ts mounts it with a single app.route().
//
// The list serves LOGICAL payments: the PayPal charge and its Mercury
// settlement of one payment share pair_id, and the PayPal leg is the display
// row (it carries the counterparty detail). Every mutation writes all legs of
// the group atomically so the legs never disagree about link state.

import { Hono } from 'hono';
import type { TransactionSql } from 'postgres';
import { authMiddleware } from '../auth';
import { requireManager } from '../lib/role';
import {
  counterpartyRuleTargetFrag, fetchCandidates, groupSettleFrag, hasMatchFrag, isLinked,
  matchSummaries, openRowFrag, pairCandidatesBatch, unlinkedFrag, PAIR_AUTO_WINDOW_DAYS, PAIR_PICK_WINDOW_DAYS,
  type MatchLeg, type PairCandidate, type PairLeg,
} from '../banktx/match';
import { applyIgnoreRules, ignoreRuleMatchFrag, revertIgnoreRule } from '../banktx/ignoreRules';
import { syncBankTransactions } from '../banktx/sync';
import { SETTLE_DEAD, isDead } from '../banktx/types';
import { actAsTx, getDb, type SqlLike } from '../db';
import { poRealizedLateral } from '../lib/po-cost';
import { lockBankGroupTx } from '../services/bankTxLocks';
import { writeOrderEvent } from '../services/orderAudit';
import { hasLiveCostPayment } from '../services/orderTxnRule';
import { clampLimit, cursorTs, cursorTsParam, cursorTsSelect, decodeCursor, encodeCursor, escapeLike, parseSort, UUID_RE } from '../lib/pagination';
import type { Env, User } from '../types';
import { PAYMENT_NOTE_MAX } from '@recycle-erp/shared';

const bankTx = new Hono<{ Bindings: Env; Variables: { user: User } }>()
  .use('*', authMiddleware)
  .use('*', requireManager);

type SqlClient = ReturnType<typeof getDb>;

// A refusal raised inside a write's transaction, once the legs are locked:
// the read that justified it can no longer go stale. Thrown so the rollback
// comes for free, answered as the 4xx it names.
class BankRefusal extends Error {
  constructor(readonly status: 400 | 404 | 409, message: string) {
    super(message);
    this.name = 'BankRefusal';
  }
}

const SETTLE_FILTERS = ['all', 'settled', 'pending', 'failed', 'reversed'];

type LegRow = {
  id: string;
  source: string;
  external_id: string;
  posted_at: Date;
  amount: number;
  currency: string;
  counterparty: string | null;
  description: string | null;
  paypal_txn_id: string | null;
  pair_id: string | null;
  order_id: string | null;
  sell_order_id: string | null;
  link_kind: string | null;
  link_auto: boolean;
  linked_by: string | null;
  linked_at: Date | null;
  ignored: boolean;
  category: string;
  settle_status: string;
  internal_txn_id: string | null;
  assignee_id: string | null;
  note: string | null;
  note_by: string | null;
  note_at: Date | null;
};

function shapeLeg(l: LegRow) {
  return {
    id: l.id,
    source: l.source,
    externalId: l.external_id,
    postedAt: l.posted_at,
    amount: Number(l.amount),
    counterparty: l.counterparty,
    description: l.description,
    paypalTxnId: l.paypal_txn_id,
    settleStatus: l.settle_status,
  };
}

// The one-click grouping suggestion, or nothing. Certainty has to hold on both
// sides — exactly one counterpart for this leg, and this leg the only one for
// that counterpart. Eligibility is symmetric, so a reverse count of 1 can only
// be this leg. Anything less certain belongs in the picker, not on a button.
function soleCandidate(list: PairCandidate[] | undefined) {
  if (!list || list.length !== 1 || list[0].reverseCount !== 1) return null;
  const { reverseCount: _ignored, orderId: _unused, externalId: _unread, ...shown } = list[0];
  return shown;
}

// All legs of the logical payment `id` belongs to (1 row when unpaired). A
// write reads it through its transaction after lockBankGroupTx.
async function groupOf(sql: SqlLike, id: string): Promise<LegRow[]> {
  return sql<LegRow[]>`
    SELECT id, source, external_id, posted_at, amount::float AS amount, currency, counterparty,
           description, paypal_txn_id, pair_id, order_id, sell_order_id, link_kind, link_auto,
           linked_by, linked_at, ignored, category, settle_status, internal_txn_id, assignee_id,
           note, note_by, note_at
    FROM bank_transactions
    WHERE id = ${id}
       OR pair_id = (SELECT pair_id FROM bank_transactions WHERE id = ${id} AND pair_id IS NOT NULL)
    ORDER BY source DESC, id`;
}

// ─── List ─────────────────────────────────────────────────────────────────────

bankTx.get('/', async (c) => {
  const sql = getDb(c.env);
  const status = c.req.query('status') ?? 'all';
  const source = c.req.query('source') ?? 'all';
  const direction = c.req.query('direction') ?? 'all';
  const q = c.req.query('q')?.trim() ?? '';
  // Exact, unlike `q`: the PO list's deep link asks for one order's payments,
  // and a substring would also fetch PO-10001 for PO-1000 or any note that
  // mentions the id.
  const orderId = c.req.query('orderId')?.trim() ?? '';
  const sellOrderId = c.req.query('sellOrderId')?.trim() ?? '';
  const assignee = c.req.query('assignee')?.trim() ?? '';
  if (assignee && assignee !== 'unassigned' && !UUID_RE.test(assignee)) {
    return c.json({ error: 'assignee must be a user id or "unassigned"' }, 400);
  }
  const hasMatch = c.req.query('hasMatch') === '1';
  const dispute = c.req.query('dispute') === '1';
  const settle = c.req.query('settle') ?? 'all';
  if (!SETTLE_FILTERS.includes(settle)) {
    return c.json({ error: `settle must be one of ${SETTLE_FILTERS.join(', ')}` }, 400);
  }
  const limit = clampLimit(c.req.query('limit'), 50, 200);
  const sortRaw = c.req.query('sort');
  if (sortRaw && !parseSort('bank-tx', sortRaw)) {
    return c.json({ error: 'sort column not allowed' }, 400);
  }
  const sort = parseSort('bank-tx', sortRaw) ?? { col: 'posted_at', dir: 'desc' as const };
  const cursor = decodeCursor(c.req.query('cursor'));

  const statusFrag =
    status === 'unlinked' ? openRowFrag(sql, 'bt')
    : status === 'linked' ? sql`bt.linked_at IS NOT NULL`
    : status === 'ignored' ? sql`bt.ignored`
    : status === 'transfer' ? sql`bt.category = 'transfer'`
    : sql`TRUE`;
  // A paired payment involves both sources, so it matches either filter; the
  // display leg of a pair is always the PayPal one.
  const sourceFrag =
    source === 'mercury' ? sql`(bt.source = 'mercury' OR bt.pair_id IS NOT NULL)`
    : source === 'paypal' ? sql`bt.source = 'paypal'`
    : sql`TRUE`;
  const directionFrag =
    direction === 'out' ? sql`bt.amount < 0`
    : direction === 'in' ? sql`bt.amount > 0`
    : sql`TRUE`;
  const like = `%${escapeLike(q)}%`;
  const qFrag = q
    ? sql`(bt.order_id ILIKE ${like} OR bt.sell_order_id ILIKE ${like} OR EXISTS (
        SELECT 1 FROM bank_transactions ql
        WHERE (ql.id = bt.id OR (bt.pair_id IS NOT NULL AND ql.pair_id = bt.pair_id))
          AND (ql.counterparty ILIKE ${like} OR ql.description ILIKE ${like}
               OR ql.paypal_txn_id ILIKE ${like} OR ql.external_id ILIKE ${like}
               OR ql.note ILIKE ${like})))`
    : sql`TRUE`;
  // A linked payment's owner is its PO's: linking clears the assignee (0116),
  // and the PO already names whose money it is. The assignee lives on every
  // leg and the link is spread onto every leg, so the display leg alone
  // answers this.
  const ownerExpr = sql`COALESCE(bt.assignee_id, po.user_id)`;
  const assigneeFrag =
    assignee === '' ? sql`TRUE`
    : assignee === 'unassigned' ? sql`${ownerExpr} IS NULL`
    : sql`${ownerExpr} = ${assignee}::uuid`;
  // Keyset on the active sort column, id as the tiebreaker. Every expression
  // is NULL-free, or the tuple compare would drop rows at a page boundary.
  // The text keys carry the posting time after the visible value, so rows that
  // read the same (a payee, an owner, a status) stay newest-first among
  // themselves; COLLATE "C" keeps the chr(1) separator below every letter, where
  // a locale collation would ignore it.
  const postedKey = cursorTsSelect(sql, sql`bt.posted_at`);
  const textKey = (head: typeof postedKey) =>
    sql`((${head}) || chr(1) || ${postedKey}) COLLATE "C"`;
  // The rank follows the Status cell's own precedence: a sell order, then a
  // PO, then ignored, then transfer, then still open.
  const statusRank = sql`CASE WHEN bt.sell_order_id IS NOT NULL THEN '1'
    WHEN bt.order_id IS NOT NULL THEN '2' WHEN bt.ignored THEN '3'
    WHEN bt.category = 'transfer' THEN '4' ELSE '5' END`;
  const sortExpr = {
    posted_at: sql`bt.posted_at`,
    // The display source: a pair reads "Paired", not its PayPal leg.
    source: textKey(sql`CASE WHEN bt.pair_id IS NOT NULL THEN 'paired' ELSE bt.source END`),
    counterparty: textKey(sql`lower(COALESCE(bt.counterparty, ''))`),
    // By size: the page defaults to money out, where every amount is negative
    // and a signed descending sort would list the smallest payment first.
    amount: sql`abs(bt.amount)`,
    owner: textKey(sql`lower(COALESCE(au.name, pou.name, ''))`),
    status: textKey(statusRank),
  }[sort.col]!;
  const sortVal = sort.col === 'posted_at' ? postedKey
    : sort.col === 'amount' ? sql`abs(bt.amount)::text`
    : sortExpr;
  const afterTs = sort.col === 'posted_at' ? cursorTs(cursor)
    : sort.col === 'amount'
      ? (cursor && typeof cursor.ts === 'string' && /^\d+(\.\d+)?$/.test(cursor.ts) ? cursor.ts : null)
      : (cursor && typeof cursor.ts === 'string' ? cursor.ts : null);
  // A cursor that doesn't fit the column's type would 500 on the cast; it
  // falls back to page one instead. The cast and direction come from fixed
  // lists, never from the request, so sql.unsafe cannot inject here.
  const sortParam = !afterTs ? null
    : sort.col === 'posted_at' ? cursorTsParam(sql, afterTs)
    : sort.col === 'amount' ? sql`(${afterTs}::text)::numeric`
    : sql`(${afterTs}::text) COLLATE "C"`;
  const dirSql = sql.unsafe(sort.dir === 'asc' ? 'ASC' : 'DESC'); // nosec
  const cursorFrag = sortParam && cursor
    ? (sort.dir === 'desc'
        ? sql`AND (${sortExpr}, bt.id) < (${sortParam}, ${cursor.id}::uuid)`
        : sql`AND (${sortExpr}, bt.id) > (${sortParam}, ${cursor.id}::uuid)`)
    : sql`AND TRUE`;
  // In the WHERE rather than applied to the page, so keyset pagination over
  // the filtered set doesn't return short pages.
  const matchFrag = hasMatch
    ? sql`${openRowFrag(sql, 'bt')} AND ${hasMatchFrag(sql, 'bt')}`
    : sql`TRUE`;
  // Money out, because that is what "the case we submitted" means: we paid a
  // seller and want it back. PayPal has no field saying who filed a case, but a
  // transaction's sign is its direction here, and a case filed *against* us
  // would sit on an incoming payment. Consequence worth knowing: if the app
  // ever gains seller scope, those cases are stored and stay invisible.
  const disputeFrag = dispute ? sql`bt.dispute IS NOT NULL AND bt.amount < 0` : sql`TRUE`;
  // In the WHERE for the same reason as `hasMatch` above — a lens applied to
  // the page would return short pages under keyset paging.
  const settleFrag = settle === 'all' ? sql`TRUE` : sql`${groupSettleFrag(sql, 'bt')} = ${settle}`;

  // `order_cost` is what the bank was asked to pay for the linked PO, so a row
  // can be read against its own amount: goods (a line mirror or a negotiated lot
  // price) plus the fees charged on top. Goods alone reads short of the payment
  // on any PO carrying a fee, which is most of them — `amountDateFrag` in
  // banktx/match.ts matches on both for that reason. NULL when there is no
  // stored goods total, since a fees-only figure would read as the PO's cost.
  //
  // The join is aliased `po`, not `o`: `hasMatchFrag` lands in this WHERE
  // carrying its own `EXISTS (SELECT 1 FROM orders o …)`.
  const rows = await sql`
    SELECT bt.id, bt.source, bt.external_id, bt.posted_at, ${sortVal} AS cursor_ts,
           bt.amount::float AS amount, bt.currency,
           bt.counterparty, bt.description, bt.paypal_txn_id, bt.pair_id,
           bt.order_id, bt.sell_order_id, bt.link_kind, bt.link_auto, bt.linked_at, bt.ignored,
           bt.category,
           ${groupSettleFrag(sql, 'bt')} AS settle_status,
           u.name AS linked_by_name,
           (po.total_cost + po.other_fees)::float AS order_cost,
           so.currency_code AS sell_order_currency,
           (SELECT COALESCE(SUM(sol.qty * sol.unit_price), 0)::float FROM sell_order_lines sol
            WHERE sol.sell_order_id = so.id) AS sell_order_total,
           -- Money-out only, matching the tile and the ?dispute=1 filter below.
           -- fetchDisputes takes every case on the account, so a chargeback
           -- filed *against* us lands on an incoming payment: ungated, that row
           -- badged red in the default list while the Disputed tile read 0 and
           -- clicking it returned nothing. A transaction's sign is the only
           -- filer PayPal gives us.
           CASE WHEN bt.amount < 0 THEN bt.dispute END AS dispute,
           bt.internal_txn_id, it.title AS internal_txn_title,
           bt.assignee_id, COALESCE(bt.assignee_id, po.user_id) AS owner_id,
           COALESCE(au.name, pou.name) AS owner_name,
           COALESCE(au.initials, pou.initials) AS owner_initials,
           bt.note, bt.note_at, nu.name AS note_by_name,
           COALESCE(NULLIF(ir.label, ''), ir.pattern) AS ignore_rule_label,
           (SELECT json_agg(json_build_object(
              'id', l.id, 'source', l.source, 'externalId', l.external_id,
              'postedAt', l.posted_at, 'amount', l.amount::float,
              'counterparty', l.counterparty, 'description', l.description,
              'paypalTxnId', l.paypal_txn_id,
              'settleStatus', l.settle_status) ORDER BY l.source DESC)
            FROM bank_transactions l
            WHERE bt.pair_id IS NOT NULL AND l.pair_id = bt.pair_id) AS pair_legs
    FROM bank_transactions bt
    LEFT JOIN users u ON u.id = bt.linked_by
    LEFT JOIN orders po ON po.id = bt.order_id
    LEFT JOIN sell_orders so ON so.id = bt.sell_order_id
    LEFT JOIN users au ON au.id = bt.assignee_id
    LEFT JOIN users pou ON pou.id = po.user_id
    LEFT JOIN internal_transactions it ON it.id = bt.internal_txn_id
    LEFT JOIN users nu ON nu.id = bt.note_by
    LEFT JOIN bank_ignore_rules ir ON ir.id = bt.ignore_rule_id
    WHERE (bt.pair_id IS NULL OR bt.source = 'paypal')
      AND ${statusFrag} AND ${sourceFrag} AND ${directionFrag} AND ${qFrag}
      AND ${orderId ? sql`bt.order_id = ${orderId}` : sql`TRUE`}
      AND ${sellOrderId ? sql`bt.sell_order_id = ${sellOrderId}` : sql`TRUE`}
      AND ${assigneeFrag} AND ${matchFrag} AND ${disputeFrag} AND ${settleFrag} ${cursorFrag}
    ORDER BY ${sortExpr} ${dirSql}, bt.id ${dirSql}
    LIMIT ${limit + 1}
  `;
  const hasMore = rows.length > limit;
  const slice = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore
    ? encodeCursor({
        ts: slice[slice.length - 1].cursor_ts as string,
        id: slice[slice.length - 1].id as string,
      })
    : null;

  // Only the rows the manager can still act on need candidates; a linked,
  // ignored or transfer row is already off the queue.
  const openLegs: MatchLeg[] = slice
    .filter((r) => !r.order_id && !r.sell_order_id && !r.ignored && r.category === 'external'
      && !isDead(r) && r.currency === 'USD')
    .map((r) => ({
      id: r.id as string,
      amount: Number(r.amount),
      posted_at: r.posted_at as Date,
      counterparty: (r.counterparty as string | null) ?? null,
      paypal_txn_id: (r.paypal_txn_id as string | null) ?? null,
      assignee_id: (r.assignee_id as string | null) ?? null,
    }));
  const matches = await matchSummaries(sql, openLegs);

  // Grouping candidates for the rows that can still be grouped — unpaired, and
  // open, because only an open row renders the suggestion. limit 2 is all the
  // decision needs: one is a suggestion, two is ambiguity the picker handles.
  const pairLegs: PairLeg[] = slice
    // Same rule autoPair and pairEligibleFrag follow: pending is a real leg,
    // failed and reversed are records.
    .filter((r) => !r.pair_id && !r.order_id && !r.sell_order_id && !r.ignored
      && r.category === 'external' && !isDead(r) && r.currency === 'USD')
    .map((r) => ({
      id: r.id as string,
      source: r.source as string,
      amount: Number(r.amount),
      posted_at: r.posted_at as Date,
      order_id: null,
      sell_order_id: null,
    }));
  const pairs = await pairCandidatesBatch(sql, pairLegs, {
    windowDays: PAIR_AUTO_WINDOW_DAYS,
    limit: 2,
    skipTombstoned: true,
  });

  return c.json({
    rows: slice.map((r) => ({
      id: r.id,
      match: matches.get(r.id as string) ?? null,
      pairCandidate: soleCandidate(pairs.get(r.id as string)),
      source: r.pair_id ? 'paired' : r.source,
      postedAt: r.posted_at,
      amount: Number(r.amount),
      currency: r.currency,
      counterparty: r.counterparty,
      description: r.description,
      paypalTxnId: r.paypal_txn_id,
      legs: (r.pair_legs as ReturnType<typeof shapeLeg>[] | null) ?? [shapeLeg(r as unknown as LegRow)],
      orderId: r.order_id,
      orderCost: r.order_cost,
      sellOrderId: r.sell_order_id,
      sellOrderTotal: r.sell_order_id ? r.sell_order_total : null,
      sellOrderCurrency: r.sell_order_currency ?? null,
      linkKind: r.link_kind,
      linkAuto: r.link_auto,
      linkedAt: r.linked_at,
      linkedByName: r.linked_by_name ?? null,
      ignored: r.ignored,
      ignoreRuleLabel: r.ignore_rule_label ?? null,
      category: r.category,
      settleStatus: r.settle_status,
      // The whole case, timeline included: it is a few entries on a handful of
      // rows, so a second round trip when someone expands the row would be
      // machinery for nothing.
      disputes: r.dispute ?? null,
      internalTxn: r.internal_txn_id
        ? { id: r.internal_txn_id, title: r.internal_txn_title ?? null }
        : null,
      assignee: r.owner_id
        ? { id: r.owner_id, name: r.owner_name, initials: r.owner_initials }
        : null,
      note: r.note
        ? { text: r.note, at: r.note_at, byName: r.note_by_name ?? null }
        : null,
    })),
    nextCursor,
  });
});

// ─── Stats (page tiles + sync freshness) ─────────────────────────────────────

bankTx.get('/stats', async (c) => {
  const sql = getDb(c.env);
  // The two tiles the queue actually filters on take the same direction lens the
  // list does. The page defaults to money OUT, so a direction-blind unlinked
  // count reported rows the list below it was hiding — and once the money-out
  // queue was drained the page said "nothing left to reconcile" while unlinked
  // incoming payments sat there unseen. Linked / refunds / ignored / transfers
  // stay direction-blind: those are not what the queue filters on.
  const direction = c.req.query('direction') ?? 'all';
  const dirFragBt =
    direction === 'out' ? sql`AND bt.amount < 0`
    : direction === 'in' ? sql`AND bt.amount > 0`
    : sql``;
  // `openRowFrag` rather than an inline copy of it: the Unlinked tile and the
  // ?status=unlinked list have to answer the same question, and when this held
  // its own copy the two drifted the moment either grew a condition.
  const open = openRowFrag(sql, 'bt');
  const [agg] = await sql`
    SELECT
      COUNT(*) FILTER (WHERE ${open} ${dirFragBt})::int AS unlinked_count,
      COALESCE(SUM(ABS(bt.amount)) FILTER (WHERE ${open} ${dirFragBt}), 0)::float AS unlinked_amount,
      COUNT(*) FILTER (WHERE bt.category = 'transfer')::int                            AS transfer_count,
      COUNT(*) FILTER (WHERE bt.linked_at IS NOT NULL)::int                            AS linked_count,
      -- PO refunds only: a sell-order refund is money OUT, and netting it in made
      -- the tile disagree with the list it opens (linked, money in).
      COUNT(*) FILTER (WHERE bt.order_id IS NOT NULL AND bt.link_kind = 'refund')::int  AS refund_count,
      COALESCE(SUM(bt.amount) FILTER (WHERE bt.order_id IS NOT NULL AND bt.link_kind = 'refund'), 0)::float AS refund_amount,
      COUNT(*) FILTER (WHERE bt.ignored)::int                                          AS ignored_count,
      -- Money-out is baked into the predicate, not left to the direction lens:
      -- an incoming disputed payment is a case against us, not one we filed,
      -- and the tile has to agree with the list.
      COUNT(*) FILTER (WHERE bt.dispute IS NOT NULL AND bt.amount < 0)::int             AS dispute_count,
      COALESCE(SUM(ABS(bt.amount)) FILTER (WHERE bt.dispute IS NOT NULL AND bt.amount < 0), 0)::float AS dispute_amount
    FROM bank_transactions bt
    WHERE bt.pair_id IS NULL OR bt.source = 'paypal'`;
  const [suggested] = await sql`
    SELECT COUNT(*)::int AS count
    FROM bank_transactions bt
    WHERE (bt.pair_id IS NULL OR bt.source = 'paypal')
      AND ${openRowFrag(sql, 'bt')}
      AND ${hasMatchFrag(sql, 'bt')}
      ${dirFragBt}`;
  // The stalest account, not the freshest: a card whose fetch keeps failing
  // holds its old sync time, and MAX would let checking's clean run hide it.
  // Its error comes with it, the stalest account's first.
  const sources = await sql`
    SELECT source, MIN(last_synced_at) AS last_synced_at,
           MAX(dispute_error) AS dispute_error,
           (ARRAY_AGG(sync_error ORDER BY last_synced_at NULLS FIRST, external_id)
              FILTER (WHERE sync_error IS NOT NULL))[1] AS sync_error
    FROM bank_accounts GROUP BY source`;
  return c.json({
    unlinked: { count: agg.unlinked_count, amount: agg.unlinked_amount },
    suggested: { count: suggested.count },
    linked: { count: agg.linked_count },
    refunds: { count: agg.refund_count, amount: agg.refund_amount },
    ignored: { count: agg.ignored_count },
    transfers: { count: agg.transfer_count },
    disputes: { count: agg.dispute_count, amount: agg.dispute_amount },
    sources: sources.map((s) => ({
      source: s.source,
      lastSyncedAt: s.last_synced_at,
      // Disputes are a separate PayPal permission, so this can be set while the
      // transaction sync is perfectly healthy. The page says so rather than
      // showing an empty dispute list that reads as "no cases".
      disputeError: s.dispute_error ?? null,
      // Part of the source failed while the rest synced — Mercury's card list
      // or one card's transactions. The money feed shown is incomplete.
      syncError: s.sync_error ?? null,
    })),
  });
});

// ─── Sync now ────────────────────────────────────────────────────────────────

bankTx.post('/sync', async (c) => {
  const result = await syncBankTransactions(c.env);
  return c.json(result);
});

// ─── PO-side ledger ──────────────────────────────────────────────────────────
// Lives here (not routes/orders/) so the manager-only boundary stays in one
// place; the PO detail renders the section only for managers.

// The PO's two payments are two ledgers: `kind=commission` is what the
// purchaser was paid, the default is what the supplier was.
bankTx.get('/by-order/:orderId', async (c) => {
  const sql = getDb(c.env);
  const orderId = c.req.param('orderId');
  const kindFrag = c.req.query('kind') === 'commission'
    ? sql`link_kind = 'commission'`
    : sql`link_kind <> 'commission'`;
  return c.json(await ledgerOf(sql, sql`order_id = ${orderId} AND ${kindFrag}`));
});

bankTx.get('/by-sell-order/:sellOrderId', async (c) => {
  const sql = getDb(c.env);
  const sellOrderId = c.req.param('sellOrderId');
  return c.json(await ledgerOf(sql, sql`sell_order_id = ${sellOrderId}`));
});

async function ledgerOf(sql: SqlClient, targetFrag: ReturnType<SqlClient>) {
  const rows = await sql<LegRow[]>`
    SELECT id, source, external_id, posted_at, amount::float AS amount, currency, counterparty,
           description, paypal_txn_id, pair_id, order_id, sell_order_id, link_kind, link_auto,
           linked_by, linked_at, ignored, settle_status, internal_txn_id, assignee_id
    FROM bank_transactions
    WHERE ${targetFrag} AND (pair_id IS NULL OR source = 'paypal')
    ORDER BY posted_at DESC, id DESC`;
  const payments = rows.map((r) => ({
    ...shapeLeg(r),
    source: r.pair_id ? 'paired' : r.source,
    linkKind: r.link_kind,
    linkAuto: r.link_auto,
  }));
  // A payment can be reversed after it was linked — PayPal reuses the
  // transaction id — so the row stays on the PO, listed and badged, but the
  // money it represents is no longer part of what the PO has been paid.
  const net = payments.reduce(
    (sum, p) => (SETTLE_DEAD.includes(p.settleStatus) ? sum : sum + p.amount), 0);
  return { payments, net: Math.round(net * 100) / 100 };
}

// ─── Link / unlink ───────────────────────────────────────────────────────────

// One of three targets: a PO's cost (the default), a PO's commission — what
// the purchaser was paid, kept apart from what the supplier was so the PO's
// paid figure never counts it — or a sell order, money the buyer sent us.
bankTx.post('/:id/link', async (c) => {
  const sql = getDb(c.env);
  type Body = { orderId?: string; sellOrderId?: string; kind?: string; onlyUnlinked?: boolean; sole?: boolean };
  const body = await c.req.json<Body>().catch(() => ({} as Body));
  const orderId = body.orderId?.trim();
  const sellOrderId = body.sellOrderId?.trim();
  if (!orderId === !sellOrderId) return c.json({ error: 'orderId or sellOrderId is required' }, 400);
  const commission = body.kind === 'commission';
  if (body.kind !== undefined && body.kind !== 'cost' && !commission) {
    return c.json({ error: 'kind must be cost or commission' }, 400);
  }
  if (commission && !orderId) return c.json({ error: 'A commission links to a purchase order' }, 400);

  // The legs are locked before they are judged: the verdicts above are on
  // the rows as this transaction holds them, not on a snapshot a rival
  // ignore, pair or link could have moved past.
  let done: { kind: string; orderTxnFilled: boolean };
  try {
    done = await sql.begin(async (tx) => {
      // A link can void or move the PO's RMB entries (0199), on this manager's behalf.
      await actAsTx(tx, c.var.user.id);
      await lockBankGroupTx(tx, [c.req.param('id')]);
      const group = await groupOf(tx, c.req.param('id'));
      if (group.length === 0) throw new BankRefusal(404, 'Not found');
      if (body.onlyUnlinked === true && group.some(isLinked)) {
        throw new BankRefusal(409, 'This transaction is already linked — refresh the search');
      }
      if (group.some((l) => l.ignored)) throw new BankRefusal(400, 'Unignore the transaction before linking it');
      // The money never left, or came back. Linking it would make the order read
      // as paid by a payment that did not happen.
      if (group.some(isDead)) throw new BankRefusal(400, 'This payment did not settle');
      // Every PO is in USD, and a sell order's total is read in USD.
      const foreign = group.find((l) => l.currency !== 'USD');
      if (foreign) throw new BankRefusal(400, `A ${foreign.currency} transaction cannot be linked to an order`);
      // A membership is part of a record someone wrote a note on, so it is refused
      // rather than cleared. The owner tag below has no such home and goes quietly.
      if (group.some((l) => l.internal_txn_id)) {
        throw new BankRefusal(400, 'Remove the transaction from its internal transaction before linking it');
      }
      // Money moved between our own accounts paid no one; the PayPal leg of the
      // same payment is what links. A pair is judged by its PayPal leg, as the
      // list and the tiles read it: a Mercury leg that PayPal pulled by ACH
      // ("PAYPAL; PURCHASE") to fund this very payment is a transfer on the
      // bank's side, and the payment it funded still has a PO.
      const shown = group.find((l) => l.source === 'paypal') ?? group[0];
      if (shown.category === 'transfer') {
        throw new BankRefusal(400, 'A transfer cannot be linked to an order');
      }

      if (orderId) {
        // `sole` is the PO page's rule, one payment per PO, which two pages
        // could each pass on their own snapshot: the PO's row lock makes them
        // take turns. The Payments page links a second on purpose and sends
        // no such flag.
        const sole = body.sole === true && !commission;
        const order = await tx<{ archived_at: Date | null }[]>`
          SELECT archived_at FROM orders WHERE id = ${orderId} ${sole ? tx`FOR NO KEY UPDATE` : tx``}`;
        if (order.length === 0) throw new BankRefusal(404, 'Order not found');
        // The picker never offers an archived PO; a typed or stale id is refused
        // the same way, since an archived PO is out of every money reader and a
        // payment linked to it would vanish from both sides.
        if (order[0].archived_at) throw new BankRefusal(409, 'Order is archived — unarchive it first');
        if (sole && await hasLiveCostPayment(tx, orderId)) {
          throw new BankRefusal(409, 'This order already has a linked payment');
        }
      } else {
        const so = await tx<{ archived_at: Date | null; status: string }[]>`
          SELECT archived_at, status FROM sell_orders WHERE id = ${sellOrderId!} LIMIT 1`;
        if (so.length === 0) throw new BankRefusal(404, 'Sell order not found');
        if (so[0].archived_at) throw new BankRefusal(409, 'Sell order is archived — unarchive it first');
        // A closed sell order is a deal that did not happen; money against it is
        // a question for a person, not a link.
        if (so[0].status === 'Closed') throw new BankRefusal(409, 'Sell order is closed');
      }

      // A sell order reads by sign too: money in is the buyer's payment, money
      // out is our refund to them.
      const out = group[0].amount < 0;
      const kind = commission ? 'commission' : (orderId ? out : !out) ? 'payment' : 'refund';
      const txnId = group.find((l) => l.paypal_txn_id)?.paypal_txn_id ?? null;
      await tx`
        UPDATE bank_transactions
        SET order_id = ${orderId ?? null}, sell_order_id = ${sellOrderId ?? null},
            link_kind = ${kind}, link_auto = FALSE,
            linked_by = ${c.var.user.id}, linked_at = NOW(),
            assignee_id = NULL, assigned_by = NULL, assigned_at = NULL
        WHERE id IN ${tx(group.map((l) => l.id))} AND NOT ignored`;
      // The PO's transaction id names the payment that funded its cost; a
      // commission or a sell order says nothing about that.
      if (!txnId || !orderId || commission) return { kind, orderTxnFilled: false };
      // Only into an empty field: a PO already naming a transaction was told so
      // by the purchaser who paid, and a manager linking here is not a
      // correction of that. The link stands either way.
      const filled = await tx`
        UPDATE orders SET paypal_txn_id = ${txnId}
        WHERE id = ${orderId} AND paypal_txn_id IS NULL
        RETURNING id`;
      if (filled.length === 0) return { kind, orderTxnFilled: false };
      await writeOrderEvent(tx, orderId, c.var.user.id, 'meta_changed', {
        changes: [{ field: 'paypal_txn_id', from: null, to: txnId }],
      });
      return { kind, orderTxnFilled: true };
    });
  } catch (e) {
    if (e instanceof BankRefusal) return c.json({ error: e.message }, e.status);
    throw e;
  }
  return c.json({
    ok: true, orderId: orderId ?? null, sellOrderId: sellOrderId ?? null,
    linkKind: done.kind, orderTxnFilled: done.orderTxnFilled,
  });
});

bankTx.post('/:id/unlink', async (c) => {
  const sql = getDb(c.env);
  try {
    await sql.begin(async (tx) => {
      await actAsTx(tx, c.var.user.id);
      await lockBankGroupTx(tx, [c.req.param('id')]);
      const group = await groupOf(tx, c.req.param('id'));
      if (group.length === 0) throw new BankRefusal(404, 'Not found');
      if (!group.some(isLinked)) throw new BankRefusal(400, 'Not linked');
      // The tombstone keeps auto-link from resurrecting the removed link on the
      // next sync; a manual re-link is unaffected.
      await tx`
        UPDATE bank_transactions
        SET order_id = NULL, sell_order_id = NULL, link_kind = NULL, link_auto = FALSE,
            linked_by = NULL, linked_at = NULL, no_auto_link = TRUE
        WHERE id IN ${tx(group.map((l) => l.id))}`;
    });
  } catch (e) {
    if (e instanceof BankRefusal) return c.json({ error: e.message }, e.status);
    throw e;
  }
  return c.json({ ok: true });
});

// ─── Pair / unpair ───────────────────────────────────────────────────────────

// ─── Pair-picker candidates ──────────────────────────────────────────────────
// The manual counterpart to autoPair: the legs this one may be grouped with,
// on the rules POST /:id/pair enforces. Two deliberate differences from the
// automatic matcher — a wider window, because a human is reading the list
// rather than a job acting unattended, and no tombstone filter, because
// no_auto_pair gates "auto" only (see migrations/0100) and a human regrouping
// on purpose should not be blocked by their own earlier Ungroup.

bankTx.get('/:id/pair-candidates', async (c) => {
  const sql = getDb(c.env);
  const [leg] = await groupOf(sql, c.req.param('id'));
  if (!leg) return c.json({ error: 'Not found' }, 404);
  if (leg.pair_id) return c.json({ candidates: [] });

  const found = await pairCandidatesBatch(
    sql,
    [{
      id: leg.id,
      source: leg.source,
      amount: Number(leg.amount),
      posted_at: leg.posted_at,
      order_id: leg.order_id,
      sell_order_id: leg.sell_order_id,
    }],
    { windowDays: PAIR_PICK_WINDOW_DAYS, limit: 20, skipTombstoned: false },
  );
  return c.json({ candidates: found.get(leg.id) ?? [] });
});

bankTx.post('/:id/pair', async (c) => {
  const sql = getDb(c.env);
  const body = await c.req.json<{ otherId?: string }>().catch(() => ({} as { otherId?: string }));
  if (!body.otherId) return c.json({ error: 'otherId is required' }, 400);
  const otherId = body.otherId;

  try {
    await sql.begin(async (tx) => {
      await actAsTx(tx, c.var.user.id);
      // Both legs and whatever either is already grouped with, before any of
      // the rules below read them: two pairs of one leg used to both pass
      // and leave the loser's partner alone under its own pair_id.
      await lockBankGroupTx(tx, [c.req.param('id'), otherId]);
      const [a] = await groupOf(tx, c.req.param('id'));
      const [b] = await groupOf(tx, otherId);
      if (!a || !b) throw new BankRefusal(404, 'Not found');
      if (a.pair_id || b.pair_id) throw new BankRefusal(400, 'Already paired');
      // Pairing spreads the other leg's link onto this one; /link refuses ignored
      // rows and /ignore refuses linked ones, so this is the one path to a row
      // that is both — which the PO's paid figure would then count.
      if (a.ignored || b.ignored) throw new BankRefusal(400, 'Unignore the transaction before grouping it');
      if (a.source === b.source) throw new BankRefusal(400, 'A pair needs one Mercury and one PayPal leg');
      if (a.currency !== 'USD' || b.currency !== 'USD') {
        throw new BankRefusal(400, 'Only USD transactions can be grouped');
      }
      // A pending leg is a real half of a payment; a failed or reversed one is a
      // record of money that never moved, or came back. Same rule autoPair and
      // pairEligibleFrag follow, so the picker never offers this either.
      if (isDead(a) || isDead(b)) {
        throw new BankRefusal(400, 'A failed or reversed payment cannot be grouped');
      }
      if (Number(a.amount) !== Number(b.amount)) throw new BankRefusal(400, 'Amounts differ');
      if (isLinked(a) && isLinked(b)
        && (a.order_id !== b.order_id || a.sell_order_id !== b.sell_order_id || a.link_kind !== b.link_kind)) {
        throw new BankRefusal(400, 'Legs are linked to different orders — unlink one first');
      }
      // Pairing merges two groups, so every piece of per-group state has to end up
      // agreeing: a lone value spreads, two different ones are a decision only the
      // manager can make. Without this the feed — which renders the PayPal leg
      // alone — would silently swallow whatever sat on the Mercury one.
      if (a.assignee_id && b.assignee_id && a.assignee_id !== b.assignee_id) {
        throw new BankRefusal(400, 'Legs are assigned to different members — unassign one first');
      }
      if (a.internal_txn_id && b.internal_txn_id && a.internal_txn_id !== b.internal_txn_id) {
        throw new BankRefusal(400, 'Legs belong to different internal transactions — remove one first');
      }
      if (a.note && b.note && a.note !== b.note) {
        throw new BankRefusal(400, 'Legs carry different notes — clear one first');
      }
      if ((a.internal_txn_id || b.internal_txn_id) && (isLinked(a) || isLinked(b))) {
        throw new BankRefusal(400, 'A leg in an internal transaction cannot be paired with one linked to an order');
      }

      const linked = isLinked(a) ? a : isLinked(b) ? b : null;
      const assigned = a.assignee_id ? a : b.assignee_id ? b : null;
      const filed = a.internal_txn_id ? a : b.internal_txn_id ? b : null;
      const noted = a.note ? a : b.note ? b : null;
      const pairId = crypto.randomUUID();
      const paired = await tx`
        UPDATE bank_transactions SET pair_id = ${pairId}
        WHERE id IN (${a.id}, ${b.id}) AND pair_id IS NULL`;
      if (paired.count !== 2) throw new BankRefusal(409, 'Already paired');
      if (noted) {
        await tx`
          UPDATE bank_transactions
          SET note = ${noted.note}, note_by = ${noted.note_by}, note_at = ${noted.note_at}
          WHERE pair_id = ${pairId} AND note IS NULL`;
      }
      if (filed) {
        await tx`
          UPDATE bank_transactions
          SET internal_txn_id = ${filed.internal_txn_id},
              category = 'transfer', category_manual = TRUE
          WHERE pair_id = ${pairId} AND internal_txn_id IS NULL`;
      }
      if (linked) {
        // Clears the owner in the same statement: the CHECK refuses a row that is
        // both linked and assigned, so propagating the link onto an assigned leg
        // would abort the transaction.
        await tx`
          UPDATE bank_transactions
          SET order_id = ${linked.order_id}, sell_order_id = ${linked.sell_order_id},
              link_kind = ${linked.link_kind},
              link_auto = ${linked.link_auto}, linked_by = ${linked.linked_by},
              linked_at = ${linked.linked_at},
              assignee_id = NULL, assigned_by = NULL, assigned_at = NULL
          WHERE pair_id = ${pairId} AND linked_at IS NULL`;
      } else if (assigned) {
        await tx`
          UPDATE bank_transactions
          SET assignee_id = ${assigned.assignee_id}, assigned_by = ${c.var.user.id},
              assigned_at = NOW()
          WHERE pair_id = ${pairId} AND assignee_id IS NULL`;
      }
    });
  } catch (e) {
    if (e instanceof BankRefusal) return c.json({ error: e.message }, e.status);
    throw e;
  }
  return c.json({ ok: true });
});

bankTx.post('/:id/unpair', async (c) => {
  const sql = getDb(c.env);
  try {
    await sql.begin(async (tx) => {
      await actAsTx(tx, c.var.user.id);
      await lockBankGroupTx(tx, [c.req.param('id')]);
      const group = await groupOf(tx, c.req.param('id'));
      if (group.length === 0) throw new BankRefusal(404, 'Not found');
      if (!group[0].pair_id) throw new BankRefusal(400, 'Not paired');
      // Pairing spread the link, the owner and the internal transaction onto every
      // leg (/pair, autoPair). Ungrouping has to take them back off all but one, or
      // two unpaired rows stay linked to one PO and its paid figure counts the
      // payment twice. They stay on the PayPal leg, the one the feed shows for a
      // pair and the one carrying the payee.
      //
      // A Mercury leg parses the same PayPal id out of its description, so freed
      // like that the next sync's autoLink would hand it straight back to the PO.
      // It gets the tombstone /unlink leaves; a leg carrying a different id was
      // never this payment and stays linkable.
      const keep = group.find((l) => l.source === 'paypal') ?? group[0];
      const others = group.filter((l) => l.id !== keep.id).map((l) => l.id);
      await tx`
        UPDATE bank_transactions
        SET pair_id = NULL, no_auto_pair = TRUE
        WHERE id IN ${tx(group.map((l) => l.id))} AND pair_id = ${group[0].pair_id}`;
      if (others.length) {
        await tx`
          UPDATE bank_transactions
          SET order_id = NULL, sell_order_id = NULL, link_kind = NULL, link_auto = FALSE,
              linked_by = NULL, linked_at = NULL,
              assignee_id = NULL, assigned_by = NULL, assigned_at = NULL,
              internal_txn_id = NULL,
              no_auto_link = no_auto_link
                OR COALESCE(UPPER(paypal_txn_id) = UPPER(${keep.paypal_txn_id}::text), FALSE)
          WHERE id IN ${tx(others)}`;
      }
    });
  } catch (e) {
    if (e instanceof BankRefusal) return c.json({ error: e.message }, e.status);
    throw e;
  }
  return c.json({ ok: true });
});

// ─── Ignore / unignore ───────────────────────────────────────────────────────

bankTx.post('/:id/ignore', async (c) => {
  const sql = getDb(c.env);
  try {
    await sql.begin(async (tx) => {
      await lockBankGroupTx(tx, [c.req.param('id')]);
      const group = await groupOf(tx, c.req.param('id'));
      if (group.length === 0) throw new BankRefusal(404, 'Not found');
      if (group.some(isLinked)) throw new BankRefusal(400, 'Unlink the transaction before ignoring it');
      await tx`
        UPDATE bank_transactions SET ignored = TRUE
        WHERE id IN ${tx(group.map((l) => l.id))} AND order_id IS NULL AND sell_order_id IS NULL`;
    });
  } catch (e) {
    if (e instanceof BankRefusal) return c.json({ error: e.message }, e.status);
    throw e;
  }
  return c.json({ ok: true });
});

bankTx.post('/:id/unignore', async (c) => {
  const sql = getDb(c.env);
  try {
    await sql.begin(async (tx) => {
      await lockBankGroupTx(tx, [c.req.param('id')]);
      const group = await groupOf(tx, c.req.param('id'));
      if (group.length === 0) throw new BankRefusal(404, 'Not found');
      // Giving back a rule-ignored row is a verdict on the row, not the rule: the
      // tombstone keeps every later sync from re-ignoring it while the rule stays.
      // A row a human ignored and restored carries no tombstone — it was never a
      // rule's, and stays eligible for one.
      await tx`
        UPDATE bank_transactions
        SET ignored = FALSE, no_auto_ignore = no_auto_ignore OR ignore_rule_id IS NOT NULL, ignore_rule_id = NULL
        WHERE id IN ${tx(group.map((l) => l.id))}`;
    });
  } catch (e) {
    if (e instanceof BankRefusal) return c.json({ error: e.message }, e.status);
    throw e;
  }
  return c.json({ ok: true });
});

// ─── Ignore rules ────────────────────────────────────────────────────────────
// The taught form of Ignore: a contains-match on counterparty or description,
// applied now and by every sync (banktx/ignoreRules.ts). Rows keep the rule's
// id so retracting it hands them back — unless another rule still wants them,
// which is why every write re-runs the whole set rather than the one rule.

const RULE_SOURCES = ['mercury', 'paypal'] as const;
const RULE_PATTERN_MAX = 120;
const RULE_LABEL_MAX = 60;

type RuleBody = { source?: unknown; pattern?: unknown; label?: unknown };

function parseRuleBody(body: RuleBody):
  | { ok: true; source: 'mercury' | 'paypal' | null; pattern: string; label: string }
  | { ok: false; error: string } {
  const pattern = typeof body.pattern === 'string' ? body.pattern.trim() : '';
  if (!pattern) return { ok: false, error: 'pattern is required' };
  if (pattern.length > RULE_PATTERN_MAX) return { ok: false, error: `pattern must be at most ${RULE_PATTERN_MAX} characters` };
  const label = typeof body.label === 'string' ? body.label.trim() : '';
  if (label.length > RULE_LABEL_MAX) return { ok: false, error: `label must be at most ${RULE_LABEL_MAX} characters` };
  const source = body.source == null || body.source === '' ? null : body.source;
  if (source !== null && !RULE_SOURCES.includes(source as never)) {
    return { ok: false, error: `source must be one of ${RULE_SOURCES.join(', ')}` };
  }
  return { ok: true, source: source as 'mercury' | 'paypal' | null, pattern, label };
}

type RuleRow = {
  id: string; source: string | null; pattern: string; label: string;
  created_at: Date; created_by_name: string | null; matched: number;
};

function shapeRule(r: RuleRow) {
  return {
    id: r.id, source: r.source, pattern: r.pattern, label: r.label,
    createdAt: r.created_at, createdByName: r.created_by_name, matched: r.matched,
  };
}

function rulesQuery(sql: SqlClient | TransactionSql, id?: string) {
  return sql<RuleRow[]>`
    SELECT r.id, r.source, r.pattern, r.label, r.created_at, u.name AS created_by_name,
           (SELECT COUNT(*) FROM bank_transactions bt WHERE bt.ignore_rule_id = r.id)::int AS matched
    FROM bank_ignore_rules r
    LEFT JOIN users u ON u.id = r.created_by
    WHERE ${id ? sql`r.id = ${id}` : sql`TRUE`}
    ORDER BY r.created_at DESC, r.id DESC`;
}

bankTx.get('/ignore-rules', async (c) => {
  const rules = await rulesQuery(getDb(c.env));
  return c.json({ rules: rules.map(shapeRule) });
});

// What a rule would take, before it exists. Same predicate as the apply pass
// minus the pair spread, so the count reads as logical payments.
bankTx.get('/ignore-rules/preview', async (c) => {
  const sql = getDb(c.env);
  const parsed = parseRuleBody({ source: c.req.query('source'), pattern: c.req.query('pattern') });
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const rule = { source: parsed.source, pattern: parsed.pattern };
  const [agg] = await sql<{ count: number }[]>`
    SELECT COUNT(*)::int AS count FROM bank_transactions bt
    WHERE ${ignoreRuleMatchFrag(sql, 'bt', rule)} AND ${openRowFrag(sql, 'bt')} AND NOT bt.no_auto_ignore
      AND (bt.pair_id IS NULL OR bt.source = 'paypal')`;
  const sample = await sql`
    SELECT bt.id, bt.source, bt.posted_at, bt.amount::float AS amount, bt.counterparty, bt.description
    FROM bank_transactions bt
    WHERE ${ignoreRuleMatchFrag(sql, 'bt', rule)} AND ${openRowFrag(sql, 'bt')} AND NOT bt.no_auto_ignore
      AND (bt.pair_id IS NULL OR bt.source = 'paypal')
    ORDER BY bt.posted_at DESC, bt.id DESC
    LIMIT 5`;
  return c.json({
    count: agg.count,
    sample: sample.map((r) => ({
      id: r.id, source: r.source, postedAt: r.posted_at, amount: r.amount,
      counterparty: r.counterparty, description: r.description,
    })),
  });
});

bankTx.post('/ignore-rules', async (c) => {
  const sql = getDb(c.env);
  const parsed = parseRuleBody(await c.req.json<RuleBody>().catch(() => ({})));
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const rule = await sql.begin(async (tx) => {
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO bank_ignore_rules (source, pattern, label, created_by)
      VALUES (${parsed.source}, ${parsed.pattern}, ${parsed.label}, ${c.var.user.id})
      RETURNING id`;
    await applyIgnoreRules(tx);
    const [r] = await rulesQuery(tx, row.id);
    return r;
  });
  return c.json({ rule: shapeRule(rule), ignored: rule.matched }, 201);
});

bankTx.patch('/ignore-rules/:id', async (c) => {
  const sql = getDb(c.env);
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) return c.json({ error: 'Not found' }, 404);
  const parsed = parseRuleBody(await c.req.json<RuleBody>().catch(() => ({})));
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const rule = await sql.begin(async (tx) => {
    const updated = await tx`
      UPDATE bank_ignore_rules
      SET source = ${parsed.source}, pattern = ${parsed.pattern}, label = ${parsed.label}
      WHERE id = ${id}`;
    if (updated.count === 0) return null;
    // Its old rows go back and the whole set runs again: what the new pattern
    // matches it takes, what only the old one matched another rule may claim.
    await revertIgnoreRule(tx, id);
    await applyIgnoreRules(tx);
    const [r] = await rulesQuery(tx, id);
    return r;
  });
  if (!rule) return c.json({ error: 'Not found' }, 404);
  return c.json({ rule: shapeRule(rule), ignored: rule.matched });
});

bankTx.delete('/ignore-rules/:id', async (c) => {
  const sql = getDb(c.env);
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) return c.json({ error: 'Not found' }, 404);
  const result = await sql.begin(async (tx) => {
    const reverted = await revertIgnoreRule(tx, id);
    const del = await tx`DELETE FROM bank_ignore_rules WHERE id = ${id}`;
    if (del.count === 0) return null;
    const reclaimed = await applyIgnoreRules(tx);
    return { restored: Math.max(0, reverted - reclaimed) };
  });
  if (!result) return c.json({ error: 'Not found' }, 404);
  return c.json({ ok: true, restored: result.restored });
});

// ─── Mark / unmark transfer ──────────────────────────────────────────────────
// A human category verdict; category_manual keeps every future sync (and
// transfer-pairing) from overturning it. The verdict also teaches: marking a
// row with a counterparty records a rule that classifies that counterparty's
// other rows now and on every future sync; unmarking retracts it.

function counterpartyRulesOf(group: { source: string; counterparty: string | null }[]) {
  const seen = new Set<string>();
  return group.flatMap((l) => {
    if (!l.counterparty || seen.has(`${l.source}\n${l.counterparty}`)) return [];
    seen.add(`${l.source}\n${l.counterparty}`);
    return [{ source: l.source, counterparty: l.counterparty }];
  });
}

// Mark, unmark and assign lock the group and judge it inside the transaction,
// like every other verdict: judged on a pool read, a /link that committed in
// between left a row both linked and a transfer, or tripped the assignee CHECK
// as a 500.
bankTx.post('/:id/mark-transfer', async (c) => {
  const sql = getDb(c.env);
  const id = c.req.param('id');
  let done: { ruleCounterparty: string | null; alsoMarked: number };
  try {
    done = await sql.begin(async (tx) => {
      await lockBankGroupTx(tx, [id]);
      const group = await groupOf(tx, id);
      if (group.length === 0) throw new BankRefusal(404, 'Not found');
      if (group.some(isLinked)) throw new BankRefusal(400, 'Unlink the transaction before marking it a transfer');

      const rules = counterpartyRulesOf(group);
      let alsoMarked = 0;
      await tx`
        UPDATE bank_transactions SET category = 'transfer', category_manual = TRUE
        WHERE id IN ${tx(group.map((l) => l.id))} AND ${unlinkedFrag(tx, 'bank_transactions')}`;
      for (const r of rules) {
        await tx`
          INSERT INTO bank_transfer_counterparties (source, counterparty, created_by)
          VALUES (${r.source}, ${r.counterparty}, ${c.var.user.id})
          ON CONFLICT (source, counterparty) DO NOTHING`;
        const updated = await tx`
          UPDATE bank_transactions SET category = 'transfer'
          WHERE source = ${r.source} AND counterparty = ${r.counterparty}
            AND ${counterpartyRuleTargetFrag(tx, 'bank_transactions')}`;
        alsoMarked += updated.count;
      }
      return { ruleCounterparty: rules[0]?.counterparty ?? null, alsoMarked };
    });
  } catch (e) {
    if (e instanceof BankRefusal) return c.json({ error: e.message }, e.status);
    throw e;
  }
  return c.json({ ok: true, ...done });
});

bankTx.post('/:id/unmark-transfer', async (c) => {
  const sql = getDb(c.env);
  const id = c.req.param('id');
  let ruleRemoved = false;
  try {
    await sql.begin(async (tx) => {
      await lockBankGroupTx(tx, [id]);
      const group = await groupOf(tx, id);
      if (group.length === 0) throw new BankRefusal(404, 'Not found');
      // Otherwise the row is filed under an internal transaction and back in the
      // unlinked queue at the same time.
      if (group.some((l) => l.internal_txn_id)) {
        throw new BankRefusal(400, 'Remove the transaction from its internal transaction first');
      }

      const rules = counterpartyRulesOf(group);
      await tx`
        UPDATE bank_transactions SET category = 'external', category_manual = TRUE
        WHERE id IN ${tx(group.map((l) => l.id))}`;
      for (const r of rules) {
        const del = await tx`
          DELETE FROM bank_transfer_counterparties
          WHERE source = ${r.source} AND counterparty = ${r.counterparty}`;
        if (del.count === 0) continue;
        ruleRemoved = true;
        // Rows the rule classified carry no manual flag — revert them with it.
        await tx`
          UPDATE bank_transactions SET category = 'external'
          WHERE source = ${r.source} AND counterparty = ${r.counterparty}
            AND category = 'transfer' AND NOT category_manual AND ${unlinkedFrag(tx, 'bank_transactions')}`;
      }
    });
  } catch (e) {
    if (e instanceof BankRefusal) return c.json({ error: e.message }, e.status);
    throw e;
  }
  return c.json({ ok: true, ruleRemoved });
});

// ─── Assign / unassign ───────────────────────────────────────────────────────
// Who an unexplained payment belongs to. Unlike every other verdict here this
// one does NOT take the row off the queue: the payment still needs an answer,
// it now just has someone to answer it. A PO link is the answer, which is why
// the two are mutually exclusive (enforced by a CHECK in migrations/0116).

bankTx.post('/:id/assign', async (c) => {
  const sql = getDb(c.env);
  const body = await c.req.json<{ userId?: string }>().catch(() => ({} as { userId?: string }));
  const userId = body.userId?.trim();
  if (!userId || !UUID_RE.test(userId)) return c.json({ error: 'userId is required' }, 400);
  const id = c.req.param('id');

  let name: string;
  try {
    name = await sql.begin(async (tx) => {
      await lockBankGroupTx(tx, [id]);
      const group = await groupOf(tx, id);
      if (group.length === 0) throw new BankRefusal(404, 'Not found');
      if (group.some(isLinked)) throw new BankRefusal(400, 'Unlink the transaction before assigning it');
      // Nothing to explain: no money moved, so there is no payment to own.
      if (group.some(isDead)) throw new BankRefusal(400, 'This payment did not settle');

      // Deactivated members are soft-deleted, so an id alone isn't enough.
      const [member] = await tx<{ name: string }[]>`
        SELECT name FROM users WHERE id = ${userId} AND active LIMIT 1`;
      if (!member) throw new BankRefusal(404, 'Member not found');

      await tx`
        UPDATE bank_transactions
        SET assignee_id = ${userId}, assigned_by = ${c.var.user.id}, assigned_at = NOW()
        WHERE id IN ${tx(group.map((l) => l.id))} AND ${unlinkedFrag(tx, 'bank_transactions')}`;
      return member.name;
    });
  } catch (e) {
    if (e instanceof BankRefusal) return c.json({ error: e.message }, e.status);
    throw e;
  }
  return c.json({ ok: true, assignee: { id: userId, name } });
});

bankTx.post('/:id/unassign', async (c) => {
  const sql = getDb(c.env);
  const group = await groupOf(sql, c.req.param('id'));
  if (group.length === 0) return c.json({ error: 'Not found' }, 404);
  await sql`
    UPDATE bank_transactions
    SET assignee_id = NULL, assigned_by = NULL, assigned_at = NULL
    WHERE id IN ${sql(group.map((l) => l.id))}`;
  return c.json({ ok: true });
});

// ─── Note ────────────────────────────────────────────────────────────────────
// One free-text note per payment, overwritten in place. It explains, it does
// not classify — so unlike every verdict above it is allowed on a linked,
// ignored, transfer or dead row. Empty clears.

bankTx.post('/:id/note', async (c) => {
  const sql = getDb(c.env);
  const body = await c.req.json<{ note?: unknown }>().catch(() => ({} as { note?: unknown }));
  if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') {
    return c.json({ error: 'note must be a string or null' }, 400);
  }
  const note = (body.note as string | null | undefined)?.trim() || null;
  if (note && note.length > PAYMENT_NOTE_MAX) {
    return c.json({ error: `note must be ${PAYMENT_NOTE_MAX} characters or fewer` }, 400);
  }

  const group = await groupOf(sql, c.req.param('id'));
  if (group.length === 0) return c.json({ error: 'Not found' }, 404);

  const [written] = await sql<{ note_at: Date | null }[]>`
    UPDATE bank_transactions
    SET note = ${note},
        note_by = ${note ? c.var.user.id : null},
        note_at = ${note ? sql`NOW()` : null}
    WHERE id IN ${sql(group.map((l) => l.id))}
    RETURNING note_at`;
  return c.json({
    ok: true,
    note: note ? { text: note, at: written.note_at, byName: c.var.user.name } : null,
  });
});

// ─── Link-picker suggestions ─────────────────────────────────────────────────
// Ranked candidates, computed at read time and never persisted (see
// banktx/match.ts). Amount + date proximity while the box is untouched; free
// text takes over the moment the manager types, because then they know
// something the ranking doesn't.

bankTx.get('/:id/suggestions', async (c) => {
  const sql = getDb(c.env);
  const [leg] = await groupOf(sql, c.req.param('id'));
  if (!leg) return c.json({ error: 'Not found' }, 404);
  const q = c.req.query('q')?.trim() ?? '';
  const target = c.req.query('target') ?? 'po';
  if (target === 'so') return c.json({ suggestions: await sellOrderCandidates(sql, leg, q) });
  if (target === 'commission') return c.json({ suggestions: await commissionCandidates(sql, leg, q) });
  if (target !== 'po') return c.json({ error: 'target must be po, commission or so' }, 400);

  if (!q) {
    const { ranked, total } = await fetchCandidates(sql, {
      id: leg.id,
      amount: Number(leg.amount),
      posted_at: leg.posted_at,
      counterparty: leg.counterparty,
      paypal_txn_id: leg.paypal_txn_id,
      assignee_id: leg.assignee_id,
    });
    // `total` is the uncapped pool: the list is truncated and saying so is the
    // difference between "these are all of them" and "keep looking".
    return c.json({ suggestions: ranked, total });
  }

  type OrderRow = {
    id: string; total_cost: number | null; created_at: Date; lifecycle: string;
    created_by_name: string | null; seller_name: string | null; txn_hit: boolean;
  };
  const like = `%${escapeLike(q)}%`;
  // The identifier lookup is not a text search — pasting the txn id shown on
  // the row has to find the PO carrying it even though nothing about it is
  // "like" anything, and it outranks every fuzzy hit. Archived POs stay out,
  // matching the no-q path; POST /:id/link would otherwise accept one.
  const txnHit = sql`(UPPER(o.paypal_txn_id) = UPPER(${q})
    OR EXISTS (SELECT 1 FROM packages pt
               WHERE pt.order_id = o.id AND UPPER(pt.paypal_txn_id) = UPPER(${q})))`;
  const rows = await sql<OrderRow[]>`
    SELECT o.id, o.total_cost::float AS total_cost, o.created_at, o.lifecycle,
           u.name AS created_by_name,
           ${txnHit} AS txn_hit,
           (SELECT p.seller_name FROM packages p
            WHERE p.order_id = o.id AND p.seller_name ILIKE ${like} LIMIT 1) AS seller_name
    FROM orders o JOIN users u ON u.id = o.user_id
    WHERE o.archived_at IS NULL
      AND (o.id ILIKE ${like} OR u.name ILIKE ${like}
           OR EXISTS (SELECT 1 FROM packages p2
                      WHERE p2.order_id = o.id AND p2.seller_name ILIKE ${like})
           OR ${txnHit})
    ORDER BY txn_hit DESC, o.created_at DESC LIMIT 10`;
  return c.json({
    suggestions: rows.map((r) => ({
      id: r.id,
      totalCost: r.total_cost === null ? null : Number(r.total_cost),
      createdAt: r.created_at,
      lifecycle: r.lifecycle,
      createdByName: r.created_by_name,
      reason: (r.txn_hit ? 'txn' : 'search') as 'txn' | 'search',
      dayGap: null,
      amountDiff: null,
      confidence: 'low' as const,
      linkedTotal: 0,
      sellerName: r.seller_name,
      affinity: false,
      covered: false,
    })),
    total: rows.length,
  });
});

// ─── Sell-order and commission candidates ────────────────────────────────────
// A search, not a matcher: neither target carries a transaction id, and the
// amount/date engine above is built around a PO's cost. Recent open candidates
// with nothing typed, a name or id search otherwise; the one hint offered is
// an exact amount, which sorts first and is badged.

async function sellOrderCandidates(sql: SqlClient, leg: LegRow, q: string) {
  const like = `%${escapeLike(q)}%`;
  const abs = Math.abs(Number(leg.amount));
  const scope = q
    ? sql`(so.id ILIKE ${like} OR cu.name ILIKE ${like})`
    // The statuses a payment arrives in: shipped and waiting, or already closed
    // out and being reconciled after the fact.
    : sql`so.status IN ('Shipped', 'Awaiting payment', 'Done')`;
  const rows = await sql<{
    id: string; status: string; customer_name: string; currency: string;
    total: number; created_at: Date; exact: boolean;
  }[]>`
    SELECT so.id, so.status, cu.name AS customer_name, so.currency_code AS currency,
           t.total, so.created_at, ROUND(t.total::numeric, 2) = ${abs} AS exact
    FROM sell_orders so
    JOIN customers cu ON cu.id = so.customer_id
    JOIN LATERAL (
      SELECT COALESCE(SUM(sol.qty * sol.unit_price), 0)::float AS total
      FROM sell_order_lines sol WHERE sol.sell_order_id = so.id
    ) t ON TRUE
    WHERE so.archived_at IS NULL AND so.status <> 'Closed' AND ${scope}
    ORDER BY exact DESC, so.created_at DESC
    LIMIT 10`;
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    customerName: r.customer_name,
    currency: r.currency,
    total: Number(r.total),
    createdAt: r.created_at,
    reason: (r.exact ? 'exact' : q ? 'search' : 'recent') as 'exact' | 'search' | 'recent',
  }));
}

async function commissionCandidates(sql: SqlClient, leg: LegRow, q: string) {
  const like = `%${escapeLike(q)}%`;
  const abs = Math.abs(Number(leg.amount));
  const scope = q
    ? sql`(o.id ILIKE ${like} OR u.name ILIKE ${like})`
    // Review finished: the commission is owed from Ready to Pay on.
    : sql`o.lifecycle IN ('ready_to_pay', 'done')`;
  // The projected commission — the same basis as the PO's realized figure
  // (services/poRealized.ts): the per-line margin as bought, clamped at zero,
  // times the rate. A hint for the picker, not a gate.
  const rows = await sql<{
    id: string; lifecycle: string; created_by_name: string; created_at: Date;
    commission: number | null; linked_total: number; exact: boolean;
  }[]>`
    SELECT o.id, o.lifecycle, u.name AS created_by_name, o.created_at,
           (GREATEST(rz.projected_profit, 0) * o.commission_rate)::float AS commission,
           COALESCE((SELECT -SUM(bt.amount) FROM bank_transactions bt
                     WHERE bt.order_id = o.id AND bt.link_kind = 'commission' AND NOT bt.ignored
                       AND (bt.pair_id IS NULL OR bt.source = 'paypal')
                       AND bt.settle_status <> 'failed' AND bt.settle_status <> 'reversed'), 0)::float
             AS linked_total,
           ROUND((GREATEST(rz.projected_profit, 0) * o.commission_rate)::numeric, 2) = ${abs} AS exact
    FROM orders o
    JOIN users u ON u.id = o.user_id
    ${poRealizedLateral(sql, true)}
    WHERE o.archived_at IS NULL AND ${scope}
    ORDER BY exact DESC NULLS LAST, o.created_at DESC
    LIMIT 10`;
  return rows.map((r) => ({
    id: r.id,
    lifecycle: r.lifecycle,
    createdByName: r.created_by_name,
    createdAt: r.created_at,
    commission: r.commission === null ? null : Number(r.commission),
    linkedTotal: Number(r.linked_total),
    reason: (r.exact ? 'exact' : q ? 'search' : 'recent') as 'exact' | 'search' | 'recent',
  }));
}

export default bankTx;
