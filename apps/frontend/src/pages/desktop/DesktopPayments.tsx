import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../../components/Icon';
import { Modal } from '../../components/Modal';
import { ListSkeleton } from '../../components/Skeleton';
import { api } from '../../lib/api';
import { disputeLadder } from '../../lib/disputeLadder';
import { handleFetchError } from '../../lib/errorToast';
import { fmtDate, fmtDateShort, fmtMoney, fmtSigned, fmtUSD, relTime } from '../../lib/format';
import { useMayWork } from '../../lib/access';
import { useT } from '../../lib/i18n';
import type { Translate } from '../../lib/orderPresentation';
import { usePersisted } from '../../lib/listMemory';
import { nextSort, SortTh, type SortState } from '../../components/SortTh';
import { hrefFor, match, paymentPath, readHashQuery, transactionPath, useRoute } from '../../lib/route';
import { useDebouncedValue } from '../../lib/useDebouncedValue';
import { useSentinel } from '../../lib/useSentinel';
import { useMembers } from '../../lib/useManagers';
import { RouteLink } from '../../components/RouteLink';
import { feeLabel, feeLeft } from '../../lib/sellOrderFees';
import { RecordLink } from '../../components/RecordLink';
import { ViewOnlyNote } from '../../components/ViewOnlyNote';
import { shareOrCopy } from '../../lib/shareOrCopy';
import { formatPaymentNo, formatTxnNo, PAYMENT_NOTE_MAX } from '@recycle-erp/shared';
import { PaymentIgnoreRules } from './PaymentIgnoreRules';
import { ConfirmDialog } from './settings/dialogs';
import { dueOf, linkGap, needsLinkConfirm, rankByGap } from '../../lib/paymentLink';
import { useFixedPopover } from './popoverPlacement';
import '../../styles/accounting.css';

// Reconciliation of Mercury/PayPal transactions against POs.
// The list serves logical payments: a PayPal charge and its Mercury
// settlement arrive as one row (source 'paired') with both legs inside. The
// page's job is draining the unlinked queue, so that filter is the default.

type Leg = {
  id: string;
  // The transaction's own number (TX-<n>). Optional, like the rest below:
  // an API older than payments omits them.
  txnNo?: number;
  // Whether it counts toward its payment's total, and whether a manager
  // decided that (true / false) or the automatic rule did (null).
  passthrough?: boolean;
  passthroughManual?: boolean | null;
  // Half of a PayPal↔Mercury pair: the same money seen twice.
  paired?: boolean;
  source: string;
  externalId: string;
  postedAt: string;
  amount: number;
  counterparty: string | null;
  description: string | null;
  paypalTxnId: string | null;
  settleStatus?: SettleStatus;
};

// Did the money move? 'failed' never will, 'reversed' did and came back —
// both are records rather than tasks, and the backend keeps them out of the
// queue, the tiles and every action. 'pending' is a real payment that has not
// posted yet: it groups, links and counts like a settled one, badged.
type SettleStatus = 'settled' | 'pending' | 'failed' | 'reversed';

const SETTLE_CHIP: Record<Exclude<SettleStatus, 'settled'>, { tone: string; key: string }> = {
  pending: { tone: 'warn', key: 'paySettlePending' },
  failed: { tone: 'muted', key: 'paySettleFailed' },
  reversed: { tone: 'neg', key: 'paySettleReversed' },
};

// A row from a backend that predates v1.127.0 says nothing, and everything it
// could have sent had settled — that was the only kind that was ingested.
const settleOf = (r: { settleStatus?: SettleStatus }): SettleStatus => r.settleStatus ?? 'settled';
// No money moved, so there is nothing to link, group, own or file.
const settleDead = (r: { settleStatus?: SettleStatus }) =>
  settleOf(r) === 'failed' || settleOf(r) === 'reversed';
const settleChipOf = (r: { settleStatus?: SettleStatus }) => {
  const s = settleOf(r);
  return s === 'settled' ? null : SETTLE_CHIP[s];
};

type MatchConfidence = 'high' | 'medium' | 'low';

type MatchSummary = {
  // The whole pool. `shown` is what survived the server's cap — they differ
  // when a round-number payment matches more POs than the list can carry.
  count: number;
  shown: number;
  confidence: MatchConfidence;
  best: {
    id: string;
    totalCost: number | null;
    createdAt: string;
    dayGap: number | null;
    createdByName: string | null;
  };
};

// A leg this one can be grouped with into a single logical payment. The server
// sends it only when it is certain on both sides; anything less certain is left
// to the picker.
type PairCandidate = {
  id: string;
  source: string;
  postedAt: string;
  amount: number;
  counterparty: string | null;
  description: string | null;
  paypalTxnId: string | null;
  dayGap: number;
};

// One dated thing that happened to a case. `code` is PayPal's own enum value,
// translated here rather than on the wire.
type DisputeEvent = {
  at: string;
  kind: 'opened' | 'adjudication' | 'money' | 'outcome';
  code: string | null;
  stage: string | null;
  party: string | null;
  amount: number | null;
};

type Dispute = {
  disputeId: string;
  reason: string | null;
  status: string | null;
  disputeState: string | null;
  lifeCycleStage: string | null;
  channel: string | null;
  amount: number | null;
  currency: string | null;
  outcomeCode: string | null;
  refundedAmount: number | null;
  openedAt: string | null;
  updatedAt: string | null;
  buyerResponseDueAt: string | null;
  sellerResponseDueAt: string | null;
  timeline: DisputeEvent[];
};

// The missing app permission is one cause of a dispute-sync failure, and it is
// the only one an admin can act on — but a timeout or a 502 stored the same way
// would have sent them to developer.paypal.com to fix a setting that was already
// correct. Matched against the shape the provider stores
// ("… failed: HTTP 403 {json}"), because a bare /403/ hits any request id
// carrying those digits.
const DISPUTE_FORBIDDEN = /HTTP 403|NOT_AUTHORIZED/;

// A case still in play is red; once PayPal has decided, it is history and reads
// as history.
const disputeLive = (d: Dispute) => d.status !== 'RESOLVED';

// PayPal's enums, mapped to keys once. Covers the closed sets a purchaser's
// case actually moves through — stage, status, reason, adjudication type, fund
// movement, outcome. A code with no entry renders as itself rather than blank:
// the adjudication-reason list alone runs past a hundred values and is not
// worth a key each.
const DISPUTE_LABEL: Record<string, string> = {
  INQUIRY: 'payDisputeStageInquiry',
  CHARGEBACK: 'payDisputeStageChargeback',
  PRE_ARBITRATION: 'payDisputeStagePreArbitration',
  ARBITRATION: 'payDisputeStageArbitration',
  OPEN: 'payDisputeStatusOpen',
  WAITING_FOR_BUYER_RESPONSE: 'payDisputeStatusWaitingBuyer',
  WAITING_FOR_SELLER_RESPONSE: 'payDisputeStatusWaitingSeller',
  UNDER_REVIEW: 'payDisputeStatusUnderReview',
  RESOLVED: 'payDisputeStatusResolved',
  OTHER: 'payDisputeStatusOther',
  MERCHANDISE_OR_SERVICE_NOT_RECEIVED: 'payDisputeReasonNotReceived',
  MERCHANDISE_OR_SERVICE_NOT_AS_DESCRIBED: 'payDisputeReasonNotAsDescribed',
  UNAUTHORISED: 'payDisputeReasonUnauthorised',
  CREDIT_NOT_PROCESSED: 'payDisputeReasonCreditNotProcessed',
  DUPLICATE_TRANSACTION: 'payDisputeReasonDuplicate',
  INCORRECT_AMOUNT: 'payDisputeReasonIncorrectAmount',
  PAYMENT_BY_OTHER_MEANS: 'payDisputeReasonOtherMeans',
  CANCELED_RECURRING_BILLING: 'payDisputeReasonCanceledBilling',
  PROBLEM_WITH_REMITTANCE: 'payDisputeReasonRemittance',
  DENY_BUYER: 'payDisputeAdjDenyBuyer',
  PAYOUT_TO_BUYER: 'payDisputeAdjPayoutBuyer',
  PAYOUT_TO_SELLER: 'payDisputeAdjPayoutSeller',
  RECOVER_FROM_SELLER: 'payDisputeAdjRecoverSeller',
  DEBIT: 'payDisputeMoneyDebit',
  CREDIT: 'payDisputeMoneyCredit',
  RESOLVED_BUYER_FAVOUR: 'payDisputeOutcomeBuyer',
  RESOLVED_SELLER_FAVOUR: 'payDisputeOutcomeSeller',
  RESOLVED_WITH_PAYOUT: 'payDisputeOutcomePayout',
  CANCELED_BY_BUYER: 'payDisputeOutcomeCanceled',
};

const disputeLabel = (t: (k: string) => string, code: string | null): string =>
  !code ? '\u2014' : DISPUTE_LABEL[code] ? t(DISPUTE_LABEL[code]) : code;

type PaymentRow = Omit<Leg, 'source'> & {
  source: 'mercury' | 'paypal' | 'paired';
  // The payment's own number (PAY-<n>). `amount` is its total: the sum of
  // the transactions in `legs` that are not passthrough.
  paymentNo?: number;
  legs: Leg[];
  // Server-ranked PO candidates. Present only on rows still in the queue —
  // a linked, ignored or transfer row carries null.
  match: MatchSummary | null;
  // Added in v1.103.0 — optional for the same deploy-skew reason as
  // Stats.suggested below.
  pairCandidate?: PairCandidate | null;
  orderId: string | null;
  // The linked PO's cost — goods plus other fees, what the bank was asked to
  // pay. Added in v1.117.0, so optional for the same deploy-skew reason as
  // Stats.suggested below.
  orderCost?: number | null;
  // The linked sell order and its USD total. Added in v1.257.0, optional for
  // the same deploy-skew reason as Stats.suggested below.
  sellOrderId?: string | null;
  sellOrderTotal?: number | null;
  // The sell orders this is a fee of. `fees` is empty to a reader without the
  // sell orders; `feesUsd` is not. Optional for the same deploy-skew reason.
  fees?: { sellOrderId: string; type: string; name: string | null; amountUsd: number }[];
  feesUsd?: number;
  // `commission` is a PO link that settled the purchaser, not the supplier.
  linkKind: 'payment' | 'refund' | 'commission' | null;
  linkAuto: boolean;
  linkedAt: string | null;
  linkedByName: string | null;
  ignored: boolean;
  // The rule that ignored it (its label, or its pattern when unlabelled); null
  // when a human did. Added in v1.177.0, optional for the same deploy-skew
  // reason as Stats.suggested below.
  ignoreRuleLabel?: string | null;
  category: 'external' | 'transfer';
  // The PayPal case(s) opened on this payment, newest first. A list because one
  // payment can carry a claim and a card chargeback at once. Added in v1.124.0,
  // optional for the same deploy-skew reason as Stats.suggested below.
  disputes?: Dispute[] | null;
  // Whether the money actually moved. Added in v1.127.0, optional for the same
  // deploy-skew reason as Stats.suggested below — a row from an older backend
  // has no opinion, and an absent value reads as settled because until this
  // version nothing else was ever ingested.
  settleStatus?: SettleStatus;
  // Both added in v1.117.0 — optional for the same deploy-skew reason as
  // Stats.suggested below: the SPA and the API ship on independent pipelines.
  internalTxn?: { id: string; title: string | null } | null;
  // `initials` arrived with the Owner column and is optional for the same
  // deploy-skew reason.
  assignee?: { id: string; name: string; initials?: string } | null;
  // One human-written note per payment, with who wrote it and when. Added in
  // v1.136.0 — optional for the same deploy-skew reason.
  note?: { text: string; at: string; byName: string | null } | null;
  // ISO 4217. Added in v1.198.1, optional for the same deploy-skew reason; an
  // older backend only ever ingested USD.
  currency?: string;
};

type Feed = { rows: PaymentRow[]; nextCursor: string | null };

type Toast = (msg: string, kind?: 'success' | 'warn' | 'error') => void;
// A write that can be taken back from the toast it raised.
type Undoable = (msg: string, undo: () => Promise<unknown>) => void;

// Linked to anything — a PO's cost, a PO's commission or a sell order.
const isLinkedRow = (r: PaymentRow): boolean => !!r.orderId || !!r.sellOrderId;

// Shared out, in part or whole, as sell order fees.
const hasFees = (r: PaymentRow): boolean => (r.feesUsd ?? 0) > 0;
const feesLeft = (r: PaymentRow): number => feeLeft(Math.abs(r.amount), r.feesUsd ?? 0);

// The orders a bill is a fee of, and what nobody has claimed of it. Each
// share is edited on its order.
function FeeLinks({ row, locale }: { row: PaymentRow; locale: string }) {
  const { t } = useT();
  const left = feesLeft(row);
  return (
    <>
      {(row.fees ?? []).map((f, i) => (
        <RecordLink key={i} to={`/sell-orders/${f.sellOrderId}`} className="ship-po-pill"
                    title={`${feeLabel(f.type, f.name, t)} ${fmtUSD(f.amountUsd, locale)}`}>
          {f.sellOrderId}
        </RecordLink>
      ))}
      <span className="chip dot pos">{t('acctKind_fee')}</span>
      {left > 0 && <span className="muted" style={{ fontSize: 12 }}>{t('feeSplitLeft', { amount: fmtUSD(left, locale) })}</span>}
      {left > 0 && row.ignored && <span className="muted" style={{ fontSize: 12 }}>{t('payStatusIgnored')}</span>}
    </>
  );
}

// What /link is asked for. A PO defaults to its cost.
type LinkTarget = { orderId: string; kind?: 'cost' | 'commission' } | { sellOrderId: string };

type Stats = {
  unlinked: { count: number; amount: number };
  // Added in v1.99.0. The SPA and the API deploy on independent pipelines, so
  // a freshly deployed page runs for minutes against a backend that has never
  // heard of this key — optional here so every read has to survive it.
  suggested?: { count: number };
  linked: { count: number };
  refunds: { count: number; amount: number };
  ignored: { count: number };
  transfers: { count: number };
  // Added in v1.124.0 — optional for the same reason as suggested above.
  disputes?: { count: number; amount: number };
  // Sources with no keys. Optional for the same deploy-skew reason.
  notConfigured?: string[];
  // `disputeError` is set when PayPal refuses the disputes API while the
  // transaction sync is fine, which is its own state and not a sync failure.
  // `syncError` is that sync failure: an account whose last pull failed.
  sources: {
    source: string;
    lastSyncedAt: string | null;
    disputeError?: string | null;
    syncError?: string | null;
  }[];
};

type SyncResult = {
  perSource: Partial<Record<string, { inserted: number; error?: string }>>;
  notConfigured: string[];
};

type Suggestion = {
  id: string;
  totalCost: number | null;
  createdAt: string;
  lifecycle: string;
  createdByName: string | null;
  reason: 'txn' | 'exact' | 'near' | 'search';
  dayGap: number | null;
  amountDiff: number | null;
  confidence: MatchConfidence;
  linkedTotal: number;
  sellerName: string | null;
  affinity: boolean;
  covered: boolean;
};

// The picker's two search-only targets. `exact` is the one hint the server
// offers: the figure equals the row's amount.
type SoSuggestion = {
  id: string; status: string; customerName: string; currency: string; total: number;
  createdAt: string; reason: 'exact' | 'search' | 'recent';
};
type CommissionSuggestion = {
  id: string; lifecycle: string; createdByName: string | null; createdAt: string;
  commission: number | null; linkedTotal: number; reason: 'exact' | 'search' | 'recent';
};
type PickTarget = 'po' | 'commission' | 'so';

type Member = { id: string; name: string; active?: boolean };

type InternalRecord = { id: string; title: string | null; memberCount: number };

type StatusFilter = 'all' | 'unlinked' | 'linked' | 'ignored' | 'transfer';

type Direction = 'all' | 'out' | 'in';

// The queue is money the company paid out; incoming refunds are a side view.
const DEFAULT_DIRECTION: Direction = 'out';

// Union of the mutation responses; only mark/unmark-transfer read past `ok`.
type ActResult = {
  ok: boolean;
  ruleCounterparty?: string | null;
  alsoMarked?: number;
  ruleRemoved?: boolean;
  orderTxnFilled?: boolean;
  // /join and /leave: the payment the transaction ended up in.
  paymentNo?: number;
  // /link to a PO's cost: who the PO says paid.
  orderId?: string | null;
  orderPayment?: 'company' | 'self';
  orderPaidByName?: string | null;
};

// Vertical padding is zeroed because the 32px height is smaller than
// `.select`'s own 9px-padded box: left alone it clips descenders ("Money out"
// reads "Monev out").
const FILTER_SELECT: CSSProperties = {
  width: 'auto', minWidth: 132, height: 32, fontSize: 12.5,
  paddingTop: 0, paddingBottom: 0,
};

const PICKER_W = 400;
const PAIR_W = 380;
const GAP = 4;

const SOURCE_LABEL: Record<PaymentRow['source'], string> = {
  mercury: 'Mercury',
  paypal: 'PayPal',
  paired: 'PayPal + Mercury',
};

// How far the PO sits from the payment date — the tie-breaker a manager reads
// first, so it is spelled out rather than shown as a raw number.
function gapLabel(dayGap: number | null, t: Translate): string {
  if (dayGap === null) return '';
  return dayGap === 0 ? t('payMatchSameDay') : t('payMatchDayGap', { n: dayGap });
}

const CONFIDENCE_TONE: Record<MatchConfidence, string> = {
  high: 'pos', medium: 'warn', low: 'muted',
};

const REASON_TKEY: Record<Suggestion['reason'], string | null> = {
  txn: 'payReasonTxn', exact: 'payReasonExact', near: 'payReasonNear', search: null,
};

export function DesktopPayments({ onToast }: { onToast: Toast }) {
  const { t, locale } = useT();
  const mayWork = useMayWork('payments.view');

  const [status, setStatus] = usePersisted<StatusFilter>('desktop.payments.status', 'unlinked');
  const [source, setSource] = usePersisted('desktop.payments.source', 'all');
  const [direction, setDirection] = usePersisted<Direction>('desktop.payments.direction', DEFAULT_DIRECTION);
  const [q, setQ] = usePersisted('desktop.payments.q', '');
  // Only the typed text waits; the chips, the deep link and mutations reload
  // at once, and reqId still drops any response a later request overtook.
  const settledQ = useDebouncedValue(q);
  const [hasMatch, setHasMatch] = usePersisted('desktop.payments.hasMatch', false);
  const [disputed, setDisputed] = usePersisted('desktop.payments.disputed', false);
  const [settle, setSettle] = usePersisted('desktop.payments.settle', 'all');
  const [assignee, setAssignee] = usePersisted('desktop.payments.assignee', 'all');
  // Sorted by the server: the list is paged, so a sort over the loaded rows
  // would reorder one page and misstate the rest.
  const [sort, setSort] = usePersisted<SortState>('desktop.payments.sort', { col: '', dir: null });
  // The owner picker and the filter share one list.
  const members: Member[] = useMembers();
  const [feed, setFeed] = useState<Feed | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  // The payment in the side drawer. Held by its PAY number, not by the row:
  // a link or an ignore can take the row out of the filtered list, and the
  // drawer stays on the payment while the manager keeps working on it.
  const [drawer, setDrawer] = useState<{ paymentNo: number | null; seed: PaymentRow } | null>(null);
  // Bumped by every write, so the drawer re-reads its payment.
  const [drawerVersion, setDrawerVersion] = useState(0);
  const openRow = (row: PaymentRow) => setDrawer({ paymentNo: row.paymentNo ?? null, seed: row });
  const isOpen = (row: PaymentRow) => drawer != null && (drawer.paymentNo != null
    ? row.paymentNo === drawer.paymentNo : row.id === drawer.seed.id);
  const [loadingMore, setLoadingMore] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const reqId = useRef(0);
  // The page's own toast for a write that can be taken back. The app toast
  // carries no action, and a link or an ignore moves the row out of the list,
  // so there is nothing left on screen to reverse it from.
  const [undo, setUndo] = useState<{ msg: string; run: () => Promise<unknown> } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (undoTimer.current) clearTimeout(undoTimer.current); }, []);
  const undoable: Undoable = useCallback((msg, run) => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo({ msg, run });
    undoTimer.current = setTimeout(() => setUndo(null), 8000);
  }, []);
  const runUndo = async () => {
    if (!undo) return;
    if (undoTimer.current) clearTimeout(undoTimer.current);
    const { run } = undo;
    setUndo(null);
    if (await run()) onToast(t('payUndone'));
  };
  const sentinelRef = useRef<HTMLDivElement>(null);

  // `/payments/po/<id>` — arrived from a PO's row. The list shows that PO's
  // payments and nothing else; the persisted filters are left as the manager
  // set them, so clearing the focus hands the page back exactly as it was.
  const { path } = useRoute();
  const focusOrder = match('/payments/po/:id', path)?.id ?? null;
  // `/payments/so/<id>` — the same page pinned to a sell order instead.
  const focusSo = match('/payments/so/:id', path)?.id ?? null;
  const focusId = focusOrder ?? focusSo;
  // `/payments/pay/PAY-<n>` — one payment; `/payments/tx/TX-<n>` — the
  // payment holding that transaction.
  const focusPay = match('/payments/pay/:no', path)?.no ?? null;
  const focusTxn = match('/payments/tx/:no', path)?.no ?? null;
  const pinned = focusId ?? focusPay ?? focusTxn;
  // What the PO list's chip showed — the ledger's net with failed and
  // reversed legs left out — so the manager can reconcile it against the rows
  // below, which list every linked leg, dead ones badged. by-order reports
  // outgoing money negative; the chip and this banner show it as paid.
  const [focusNet, setFocusNet] = useState<number | null>(null);
  useEffect(() => {
    setFocusNet(null);
    if (!focusId) return;
    let alive = true;
    // A sell order's money comes in, so its net is shown as received, unsigned.
    const url = focusOrder
      ? `/api/bank-transactions/by-order/${encodeURIComponent(focusOrder)}`
      : `/api/bank-transactions/by-sell-order/${encodeURIComponent(focusId)}`;
    api.get<{ net: number }>(url)
      .then(r => { if (alive) setFocusNet(focusOrder ? -r.net : r.net); })
      .catch(handleFetchError);
    return () => { alive = false; };
  }, [focusOrder, focusId]);

  const params = useCallback((cursor?: string) => {
    const p = new URLSearchParams();
    if (focusPay) {
      p.set('paymentNo', focusPay);
    } else if (focusTxn) {
      p.set('txnNo', focusTxn);
    } else if (focusOrder) {
      p.set('orderId', focusOrder);
    } else if (focusSo) {
      p.set('sellOrderId', focusSo);
    } else {
      if (status !== 'all') p.set('status', status);
      if (source !== 'all') p.set('source', source);
      if (direction !== 'all') p.set('direction', direction);
      if (settledQ.trim()) p.set('q', settledQ.trim());
      if (hasMatch) p.set('hasMatch', '1');
      if (disputed) p.set('dispute', '1');
      if (settle !== 'all') p.set('settle', settle);
      if (assignee !== 'all') p.set('assignee', assignee);
    }
    if (sort.dir) p.set('sort', `${sort.col}:${sort.dir}`);
    if (cursor) p.set('cursor', cursor);
    return p.toString();
  }, [focusPay, focusTxn, focusOrder, focusSo, status, source, direction, settledQ, hasMatch, disputed, settle, assignee, sort]);

  // The unlinked and suggested tiles are scoped to the same direction as the
  // list, so the number on the tile and the rows under it can never disagree —
  // the page defaults to money out, and a direction-blind count claimed rows the
  // list was hiding.
  const refreshStats = useCallback(() => {
    const p = direction !== 'all' ? `?direction=${direction}` : '';
    api.get<Stats>(`/api/bank-transactions/stats${p}`).then(setStats).catch(handleFetchError);
  }, [direction]);

  const onSort = useCallback((col: string) => setSort(s => nextSort(s, col)), [setSort]);

  const reload = useCallback(() => {
    const id = ++reqId.current;
    const pin = pinned;
    api.get<Feed>(`/api/bank-transactions?${params()}`)
      .then(r => {
        if (id !== reqId.current) return;
        feedPin.current = pin;
        setFeed(r);
      })
      .catch(handleFetchError);
  }, [params, pinned]);

  useEffect(() => { setFeed(null); reload(); }, [reload]);
  useEffect(() => { refreshStats(); }, [refreshStats]);

  // Landing on a PO's payments opens its group without a click. The row the
  // link named (`?txn=`, from the PO's ledger) when it is here, else the first
  // — not "the only" one: a payment plus its refund is two rows. Once per
  // focus, so a row the manager then collapses stays collapsed across the
  // reload every mutation triggers.
  const expandedFor = useRef<string | null>(null);
  // The pin the current feed was fetched for.
  const feedPin = useRef<string | null>(null);
  // A new pin (Back included) is another page: its drawer was the old one's.
  // Declared before the opener below, which runs in the same commit.
  useEffect(() => { setDrawer(null); }, [pinned]);
  useEffect(() => {
    // Leaving focus re-arms it, so coming back to the same PO expands again.
    if (!pinned) { expandedFor.current = null; return; }
    // Moving from one pin to another keeps the page mounted, and this runs
    // before the new feed arrives: the old feed's rows are not the ones to open.
    if (!feed || feedPin.current !== pinned || expandedFor.current === pinned) return;
    expandedFor.current = pinned;
    const want = readHashQuery().get('txn');
    const row = (want ? feed.rows.find(r => r.id === want || r.legs.some(l => l.id === want)) : null) ?? feed.rows[0];
    if (row) openRow(row);
  }, [pinned, feed]);

  const loadMore = useCallback(() => {
    if (!feed?.nextCursor || loadingMore) return;
    const id = reqId.current;
    setLoadingMore(true);
    api.get<Feed>(`/api/bank-transactions?${params(feed.nextCursor)}`)
      // A filter change mid-flight bumps reqId and resets the feed; dropping
      // the response here stops an older page appending under new filters.
      .then(r => { if (id === reqId.current) setFeed(prev => prev && ({
        ...r, rows: [...prev.rows, ...r.rows],
      })); })
      .catch(handleFetchError)
      .finally(() => setLoadingMore(false));
  }, [feed?.nextCursor, loadingMore, params]);

  useSentinel(sentinelRef, loadMore, !!feed?.nextCursor, { rootMargin: '400px 0px' });

  // Mutations refetch both the feed and the tiles — the row's group may span
  // legs the current page doesn't show, so local patching would drift.
  // Read through refs: `act` awaits the write, and the render it closed over
  // may hold filters (and a pin) the manager has since changed, whose reload
  // would replace the current list with the old one.
  const reloadRef = useRef(reload);
  const refreshStatsRef = useRef(refreshStats);
  useEffect(() => { reloadRef.current = reload; refreshStatsRef.current = refreshStats; }, [reload, refreshStats]);
  const afterMutation = useCallback(() => {
    reloadRef.current(); refreshStatsRef.current(); setDrawerVersion(v => v + 1);
  }, []);

  const syncNow = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const r = await api.post<SyncResult>('/api/bank-transactions/sync', {});
      const inserted = Object.values(r.perSource).reduce((sum, s) => sum + (s?.inserted ?? 0), 0);
      const failed = Object.entries(r.perSource).filter(([, s]) => s?.error).map(([k]) => k);
      if (failed.length) onToast(t('paySyncFailed', { source: failed.join(', ') }), 'warn');
      else if (r.notConfigured.length === 2) onToast(t('payNotConfigured'), 'warn');
      else onToast(t('paySyncDone', { n: inserted }));
      afterMutation();
    } catch (e) {
      handleFetchError(e);
    } finally {
      setSyncing(false);
    }
  };

  // Company money linked as the cost of a PO saved as self-paid: the PO
  // names the wrong payer, so ask whether it should say Business Account.
  // Asked here, where every link passes, rather than in the row and the drawer.
  const [switchAsk, setSwitchAsk] = useState<{ orderId: string; payer: string | null } | null>(null);
  const [switching, setSwitching] = useState(false);
  const switchToBusiness = async () => {
    if (!switchAsk || switching) return;
    setSwitching(true);
    try {
      await api.patch(`/api/orders/${encodeURIComponent(switchAsk.orderId)}`, { payment: 'company' });
      onToast(t('paySwitchedToast', { id: switchAsk.orderId }));
      setSwitchAsk(null);
      afterMutation();
    } catch (e) {
      handleFetchError(e);
    } finally {
      setSwitching(false);
    }
  };

  const act = async (path: string, body?: unknown): Promise<ActResult | null> => {
    try {
      const r = await api.post<ActResult>(`/api/bank-transactions/${path}`, body ?? {});
      afterMutation();
      if (r.orderPayment === 'self' && r.orderId) setSwitchAsk({ orderId: r.orderId, payer: r.orderPaidByName ?? null });
      return r;
    } catch (e) {
      handleFetchError(e);
      return null;
    }
  };

  const lastSynced = useMemo(() => {
    const times = (stats?.sources ?? [])
      .map(s => s.lastSyncedAt).filter((x): x is string => !!x)
      .map(x => new Date(x).getTime());
    return times.length ? new Date(Math.max(...times)) : null;
  }, [stats]);

  const disputeError = (stats?.sources ?? []).find(s => s.disputeError)?.disputeError ?? null;
  const notConnected = stats?.notConfigured ?? [];
  // Neither bank: nothing can ever arrive, so an empty list is not a drained one.
  const noBank = notConnected.length >= 2;
  const syncErrors = (stats?.sources ?? []).filter(s => s.syncError);

  const [rulesOpen, setRulesOpen] = useState(false);

  type TileKey = StatusFilter | 'refunds' | 'suggested' | 'disputed';
  const tiles: { key: TileKey; label: string; count: number; sub: string; tone: string }[] = stats ? [
    { key: 'unlinked', label: t('payTileUnlinked'), count: stats.unlinked.count, sub: fmtUSD(stats.unlinked.amount, locale), tone: 'warn' },
    { key: 'suggested', label: t('payTileSuggested'), count: stats.suggested?.count ?? 0, sub: t('payTileSuggestedSub'), tone: 'accent' },
    { key: 'linked', label: t('payTileLinked'), count: stats.linked.count, sub: t('payTileLinkedSub'), tone: 'pos' },
    { key: 'refunds', label: t('payTileRefunds'), count: stats.refunds.count, sub: fmtUSD(stats.refunds.amount, locale), tone: 'cool' },
    { key: 'transfer', label: t('payTileTransfers'), count: stats.transfers.count, sub: t('payTileTransfersSub'), tone: 'info' },
    { key: 'ignored', label: t('payTileIgnored'), count: stats.ignored.count, sub: t('payTileIgnoredSub'), tone: 'muted' },
    { key: 'disputed', label: t('payTileDisputed'), count: stats.disputes?.count ?? 0, sub: fmtUSD(stats.disputes?.amount ?? 0, locale), tone: 'neg' },
  ] : [];

  // Every tile but Refunds sits at the page's default direction, so that — not
  // 'all' — is what counts as "no direction lens" here.
  const tileActive = (key: TileKey) =>
    key === 'refunds' ? status === 'linked' && direction === 'in'
    : key === 'suggested' ? status === 'unlinked' && hasMatch
    // Disputes cut across the queue rather than sitting inside it: a disputed
    // payment is usually already linked to its PO, so nesting this under
    // 'unlinked' the way Suggested is nested would show an empty list beside a
    // count that isn't zero.
    : key === 'disputed' ? status === 'all' && disputed && settle === 'all'
    // Unlinked and Suggested are nested, so only the narrower one lights up.
    : status === key && direction === DEFAULT_DIRECTION && !hasMatch && !disputed && settle === 'all';

  // Every tile clears the other lenses. Leaving one on would filter the list
  // past what the clicked tile counted, and the count and the rows beneath it
  // would disagree — the settlement select most sharply of all, since no tile
  // counts a failed row.
  const clearLenses = () => { setHasMatch(false); setDisputed(false); setSettle('all'); };
  const clickTile = (key: TileKey) => {
    if (tileActive(key)) { setStatus('all'); setDirection(DEFAULT_DIRECTION); clearLenses(); return; }
    if (key === 'refunds') { setStatus('linked'); setDirection('in'); clearLenses(); return; }
    if (key === 'suggested') { setStatus('unlinked'); setDirection(DEFAULT_DIRECTION); clearLenses(); setHasMatch(true); return; }
    if (key === 'disputed') { setStatus('all'); setDirection(DEFAULT_DIRECTION); clearLenses(); setDisputed(true); return; }
    setStatus(key);
    setDirection(DEFAULT_DIRECTION);
    clearLenses();
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-sub">{t('nav_accounting')} / {t('nav_payments')}</div>
          <h1 className="page-title">{t('payTitle')}</h1>
          {mayWork && <div className="page-sub">{t('paySub')}</div>}
          <ViewOnlyNote access="payments.view" />
        </div>
        <div className="page-actions" style={{ alignItems: 'center', gap: 10 }}>
          <RouteLink to="/payments/internal" className="btn ghost">
            <Icon name="book" size={13} />
            {t('payIntOpen')}
          </RouteLink>
          <button type="button" className="btn ghost" onClick={() => setRulesOpen(true)}>
            <Icon name="filter" size={13} />
            {t('payIgnoreRules')}
          </button>
          <span style={{ fontSize: 12, color: 'var(--fg-subtle)' }}>
            {lastSynced ? t('payLastSynced', { when: relTime(lastSynced, locale) }) : t('payNeverSynced')}
          </span>
          {/* Its own state, not a sync failure: the money keeps arriving while
              PayPal refuses the disputes API. Said out loud because the
              alternative — a dispute list that is permanently empty — reads as
              "no cases", which is how a feature quietly ships dark. */}
          {disputeError && (
            <span className="chip dot neg" style={{ fontSize: 11 }} title={disputeError}>
              {DISPUTE_FORBIDDEN.test(disputeError) ? t('payDisputeUnauthorised') : t('payDisputeSyncFailed')}
            </span>
          )}
          {notConnected.length > 0 && (
            <span className="chip dot warn" style={{ fontSize: 11 }} title={t('payNotConnectedHint')}>
              {t('payNotConnected', {
                source: notConnected.map(x => SOURCE_LABEL[x as PaymentRow['source']] ?? x).join(', '),
              })}
            </span>
          )}
          {/* A failing account otherwise only shows as rows that never
              arrive — the last-synced time can still read fresh off the
              other source. */}
          {syncErrors.map(s => (
            <span key={s.source} className="chip dot neg" style={{ fontSize: 11 }} title={s.syncError ?? undefined}>
              {t('paySourceSyncFailed', {
                source: SOURCE_LABEL[s.source as PaymentRow['source']] ?? s.source,
              })}
            </span>
          ))}
          {mayWork && (
            <button type="button" className="btn primary" onClick={syncNow} disabled={syncing}>
              <Icon name="rotate" size={13} />
              {syncing ? t('paySyncing') : t('paySyncNow')}
            </button>
          )}
        </div>
      </div>

      {pinned ? (
        // The tiles and filters describe the whole queue; while the page is
        // pinned to one PO they would count and offer things the list below
        // does not show, so the focus banner stands in for both.
        <div className="card" style={{ padding: '10px 16px', display: 'flex', alignItems: 'center', gap: 12 }}>
          <Icon name="cash" size={14} style={{ color: 'var(--fg-subtle)' }} />
          <span style={{ fontSize: 13, fontWeight: 600 }}>
            {focusId ? t('payFocusOrder', { id: focusId })
              : focusPay ? t('payFocusPayment', { id: focusPay })
              : t('payFocusTxn', { id: focusTxn ?? '' })}
          </span>
          {focusNet != null && (
            <span className="mono" style={{ fontSize: 13, color: 'var(--fg-subtle)' }}>
              {t(focusOrder ? 'payFocusNet' : 'payFocusNetReceived', { amt: fmtUSD(focusNet, locale) })}
            </span>
          )}
          <RouteLink to="/payments" className="btn sm ghost" style={{ marginLeft: 'auto' }}>
            {t('payFocusClear')}
          </RouteLink>
        </div>
      ) : (
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
        {tiles.map(tile => (
          <button
            key={tile.key}
            type="button"
            className={'so-stat' + (tileActive(tile.key) ? ' active' : '')}
            aria-pressed={tileActive(tile.key)}
            onClick={() => clickTile(tile.key)}
          >
            <div className="so-stat-head">
              <span className={'chip dot ' + tile.tone} style={{ fontSize: 10.5 }}>{tile.label}</span>
            </div>
            <div className="so-stat-num">{tile.count}</div>
            <div className="so-stat-sub">{tile.sub}</div>
          </button>
        ))}
      </div>
      )}

      <div className="card">
        {!pinned && (
        <div className="card-head" style={{ flexWrap: 'wrap', gap: 12 }}>
          <div className="seg" role="tablist">
            {(['all', 'unlinked', 'linked', 'transfer', 'ignored'] as const).map(s => (
              <button
                key={s}
                type="button"
                role="tab"
                aria-selected={status === s}
                className={status === s ? 'active' : ''}
                onClick={() => { setStatus(s); clearLenses(); }}
              >
                {t(`payFilter_${s}`)}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {/* .select is width:100% in tokens.css — left alone each dropdown
                claims a full row and the strip stacks under the tabs. */}
            <select className="select" value={source} onChange={e => setSource(e.target.value)} style={FILTER_SELECT}>
              <option value="all">{t('paySourceAll')}</option>
              <option value="mercury">Mercury</option>
              <option value="paypal">PayPal</option>
            </select>
            <select
              className="select"
              value={direction}
              onChange={e => setDirection(e.target.value as Direction)}
              style={FILTER_SELECT}
            >
              <option value="all">{t('payDirAll')}</option>
              <option value="out">{t('payDirOut')}</option>
              <option value="in">{t('payDirIn')}</option>
            </select>
            {/* The only way to reach a failed or reversed row: no tile counts
                one, and the queue deliberately does not carry them. */}
            <select
              className="select"
              value={settle}
              // Picking a state widens the tab to All, for the reason the
              // Disputed tile does: failed and reversed rows are deliberately
              // not in the queue, so asking for them from inside it would
              // always answer with an empty list.
              onChange={e => {
                setSettle(e.target.value);
                if (e.target.value !== 'all') setStatus('all');
              }}
              style={FILTER_SELECT}
            >
              <option value="all">{t('paySettleAll')}</option>
              <option value="settled">{t('paySettleSettled')}</option>
              <option value="pending">{t('paySettlePending')}</option>
              <option value="failed">{t('paySettleFailed')}</option>
              <option value="reversed">{t('paySettleReversed')}</option>
            </select>
            <select
              className="select"
              value={assignee}
              onChange={e => setAssignee(e.target.value)}
              style={FILTER_SELECT}
            >
              <option value="all">{t('payAssignFilter')}</option>
              <option value="unassigned">{t('payAssignUnassigned')}</option>
              {members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
            <button
              type="button"
              className="btn sm"
              aria-pressed={hasMatch}
              onClick={() => setHasMatch(v => !v)}
              style={{
                height: 32, fontSize: 12.5,
                ...(hasMatch
                  ? { background: 'var(--accent-soft)', borderColor: 'var(--accent)', color: 'var(--accent-strong)' }
                  : { color: 'var(--fg-muted)' }),
              }}
            >
              <Icon name="zap" size={12} />
              {t('payFilterHasMatch')}
            </button>
            <button
              type="button"
              className="btn sm"
              aria-pressed={disputed}
              onClick={() => setDisputed(v => !v)}
              style={{
                height: 32, fontSize: 12.5,
                ...(disputed
                  ? { background: 'var(--neg-soft)', borderColor: 'var(--neg)', color: 'var(--neg)' }
                  : { color: 'var(--fg-muted)' }),
              }}
            >
              <Icon name="alert" size={12} />
              {t('payFilterDisputed')}
            </button>
            <div style={{ position: 'relative' }}>
              <Icon name="search" size={13} style={{
                position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)',
                color: 'var(--fg-subtle)',
              }} />
              <input
                className="input"
                value={q}
                onChange={e => setQ(e.target.value)}
                placeholder={t('paySearch')}
                style={{ paddingLeft: 30, paddingTop: 0, paddingBottom: 0, height: 32, fontSize: 12.5, width: 230 }}
              />
            </div>
          </div>
        </div>
        )}

        {!feed ? (
          <ListSkeleton rows={6} />
        ) : feed.rows.length === 0 ? (
          <div style={{ padding: '36px 16px', textAlign: 'center', color: 'var(--fg-subtle)', fontSize: 13 }}>
            {/* An empty money-out queue IS the drained queue; only the
                money-in lens makes "nothing left to reconcile" a lie. */}
            {noBank && !pinned && !settledQ ? (
              <>
                <div style={{ fontWeight: 600, color: 'var(--fg)' }}>{t('payEmptyNoBank')}</div>
                <div style={{ marginTop: 4 }}>{t('payEmptyNoBankSub')}</div>
              </>
            ) : !pinned && status === 'unlinked' && direction !== 'in' ? t('payEmptyUnlinked') : t('payEmpty')}
          </div>
        ) : (
          <div className="table-scroll">
            <table className="table pay-table">
              <thead>
                <tr>
                  <th>{t('payColTxn')}</th>
                  <SortTh col="posted_at" sort={sort} onSort={onSort}>{t('payColDate')}</SortTh>
                  <SortTh col="source" sort={sort} onSort={onSort}>{t('payColSource')}</SortTh>
                  <SortTh col="counterparty" sort={sort} onSort={onSort}>{t('payColCounterparty')}</SortTh>
                  <SortTh col="amount" sort={sort} onSort={onSort} align="right">{t('payColAmount')}</SortTh>
                  <SortTh col="owner" sort={sort} onSort={onSort}>{t('payColOwner')}</SortTh>
                  <SortTh col="status" sort={sort} onSort={onSort}>{t('payColStatus')}</SortTh>
                  {/* The rail's contents name themselves; a visible heading
                      over two buttons is a label nobody reads. */}
                  {mayWork && <th className="pay-actions" aria-label={t('payColActions')} />}
                </tr>
              </thead>
              <tbody>
                {feed.rows.map(row => (
                  <PaymentTr
                    key={row.id}
                    row={row}
                    open={isOpen(row)}
                    onOpen={() => openRow(row)}
                    locale={locale}
                    mayWork={mayWork}
                    act={act}
                    onToast={onToast}
                    undoable={undoable}
                  />
                ))}
              </tbody>
            </table>
            {feed.nextCursor && (
              <div className="ac-more-row" aria-live="polite">
                {loadingMore ? t('payMoreLoading') : t('payMoreScroll')}
              </div>
            )}
            <div ref={sentinelRef} className="ac-sentinel" aria-hidden="true" />
          </div>
        )}
      </div>
      {drawer && (
        <PaymentDrawer
          key={drawer.paymentNo ?? drawer.seed.id}
          paymentNo={drawer.paymentNo}
          seed={drawer.seed}
          version={drawerVersion}
          locale={locale}
          mayWork={mayWork}
          act={act}
          onToast={onToast}
          undoable={undoable}
          members={members}
          refresh={afterMutation}
          onClose={() => setDrawer(null)}
        />
      )}
      {switchAsk && (
        <ConfirmDialog
          title={t('paySwitchTitle')}
          message={t(switchAsk.payer ? 'paySwitchMsg' : 'paySwitchMsgNoName', { id: switchAsk.orderId, name: switchAsk.payer ?? '' })}
          confirmLabel={t('paySwitchConfirm')}
          cancelLabel={t('paySwitchKeep')}
          busy={switching}
          onCancel={() => setSwitchAsk(null)}
          onConfirm={() => void switchToBusiness()}
        />
      )}
      {rulesOpen && (
        <PaymentIgnoreRules readOnly={!mayWork} onClose={() => setRulesOpen(false)} onChanged={afterMutation} onToast={onToast} />
      )}
      {undo && (
        <div className="toast-wrap">
          <div className="toast info bc-undo" role="status">
            <Icon name="check2" size={16} />
            <span>{undo.msg}</span>
            <button type="button" onClick={() => void runUndo()}>{t('bcUndo')}</button>
          </div>
        </div>
      )}
    </>
  );
}

// Links a payment and says what happened. Shared by the row's rail and the
// drawer, so both toast the same thing.
async function linkPayment(
  rowId: string, target: LinkTarget, act: Act, undoable: Undoable, t: Translate,
): Promise<boolean> {
  const r = await act(`${rowId}/link`, target);
  if (!r) return false;
  // The link filled the PO's empty transaction field, which is a second
  // thing that happened to a screen the manager isn't looking at.
  const id = 'orderId' in target ? target.orderId : target.sellOrderId;
  undoable(
    t('orderId' in target && target.kind === 'commission' ? 'payLinkedCommissionToast'
      : r.orderTxnFilled ? 'payLinkedFilledToast' : 'payLinkedToast', { id }),
    () => act(`${rowId}/unlink`, { undo: true, clearOrderTxn: !!r.orderTxnFilled }),
  );
  return true;
}

async function ignorePayment(rowId: string, act: Act, undoable: Undoable, t: Translate): Promise<void> {
  if (await act(`${rowId}/ignore`)) undoable(t('payIgnoredToast'), () => act(`${rowId}/unignore`));
}

// A link the amounts don't support waits for a yes. Picked in the popover,
// asked here: the popover closes on any click outside it, a dialog included.
type PendingLink = { target: LinkTarget; id: string; gap: number; due: number };

function LinkConfirm({ pending, amount, currency, locale, onCancel, onConfirm }: {
  pending: PendingLink; amount: number; currency: string; locale: string;
  onCancel: () => void; onConfirm: () => void;
}) {
  const { t } = useT();
  // Portalled: from the row it would render inside the rail's nowrap cell,
  // which runs the message off the dialog's edge.
  return createPortal(
    <ConfirmDialog
      zIndex={120}
      title={t('payLinkConfirmTitle', { id: pending.id })}
      message={t(pending.gap > 0 ? 'payLinkConfirmOver' : 'payLinkConfirmUnder', {
        paid: fmtMoney(Math.abs(amount), currency, locale),
        due: fmtUSD(pending.due, locale),
        diff: fmtUSD(Math.abs(pending.gap), locale),
        id: pending.id,
      })}
      confirmLabel={t('payLinkConfirmYes')}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />,
    document.body,
  );
}

type Act = (path: string, body?: unknown) => Promise<ActResult | null>;

function PaymentTr({ row, open, onOpen, locale, mayWork, act, onToast, undoable }: {
  row: PaymentRow;
  open: boolean;
  onOpen: () => void;
  locale: string;
  mayWork: boolean;
  act: Act;
  onToast: Toast;
  undoable: Undoable;
}) {
  const { t } = useT();
  const [picking, setPicking] = useState(false);
  const [pendingLink, setPendingLink] = useState<PendingLink | null>(null);
  const linkBtnRef = useRef<HTMLButtonElement>(null);
  const [pairDismissed, setPairDismissed] = useState(false);

  // Not `stop`: that name is also window.stop(), so a deleted declaration
  // would leave the rail cancelling every in-flight request instead of
  // failing to compile.
  const stopClick = (e: React.MouseEvent) => e.stopPropagation();

  const link = async (target: LinkTarget) => {
    if (await linkPayment(row.id, target, act, undoable, t)) setPicking(false);
  };
  const pick = (p: PickedLink) => {
    if (!p.confirm) { void link(p.target); return; }
    setPicking(false);
    setPendingLink(p.confirm);
  };

  // A sole, high-confidence candidate earns the row a named chip and a primary
  // button — never a one-click link. Linking is an audited write that also
  // fills the PO's transaction ID, so the manager chooses the PO in the
  // picker every time; the suggestion is just listed first there.
  const likely = row.match?.count === 1 && row.match.confidence === 'high'
    ? row.match : null;
  const ambiguous = !likely && (row.match?.count ?? 0) > 0 ? row.match : null;

  // Grouping outranks linking: while two rows may be one payment, linking
  // either of them to a PO is premature — and linking both is how one PO ends
  // up carrying the payment twice.
  const grouping = !pairDismissed ? row.pairCandidate ?? null : null;
  const group = async (otherId: string) => {
    if (await act(`${row.id}/pair`, { otherId })) onToast(t('payGroupedToast'));
  };

  // The row badges one case — the newest, which the server sorted to the front.
  // The rest are in the expansion; a second chip here would say the same thing
  // twice.
  const lead = row.disputes?.[0] ?? null;

  const settled = settleOf(row);
  const settleChip = settled === 'settled' ? null : SETTLE_CHIP[settled];
  // No money moved, so every verdict this rail offers is meaningless — and the
  // endpoints behind them refuse it anyway.
  const dead = settleDead(row);

  return (
    <>
      <tr
        className="row-hover" aria-selected={open}
        style={{ cursor: 'pointer', background: open ? 'var(--accent-soft)' : undefined }}
        onClick={onOpen}
      >
        {/* The payment's own address. A link rather than text so it can be
            opened in a new tab or copied with the browser's own menu. */}
        <td style={{ whiteSpace: 'nowrap' }}>
          {row.paymentNo != null ? (
            <span onClick={stopClick}>
              <RouteLink to={paymentPath(row.paymentNo)} className="mono rec-link">
                {formatPaymentNo(row.paymentNo)}
              </RouteLink>
            </span>
          ) : <span className="muted">—</span>}
        </td>
        <td style={{ whiteSpace: 'nowrap' }}>{fmtDateShort(row.postedAt, locale)}</td>
        <td style={{ whiteSpace: 'nowrap' }}>
          <span className={'chip ' + (row.source === 'paired' ? 'accent' : row.source === 'mercury' ? 'info' : '')} style={{ fontSize: 11 }}>
            {SOURCE_LABEL[row.source]}
          </span>
          {/* Before the case chip, because it qualifies the payment itself: a
              disputed payment that never settled is first of all one that
              never settled. Settled rows show nothing — that is every row. */}
          {settleChip && (
            <span className={'chip dot ' + settleChip.tone} style={{ fontSize: 10.5, marginLeft: 6 }}>
              {t(settleChip.key)}
            </span>
          )}
          {/* Every PO is in USD, so a row in another currency is never
              offered a match; this says why it sits there untouched. */}
          {row.currency && row.currency !== 'USD' && (
            <span className="chip warn" style={{ fontSize: 10.5, marginLeft: 6 }} title={t('payForeignHint')}>
              {t('payForeignChip', { cur: row.currency })}
            </span>
          )}
          {/* Here rather than in the Status cell: that cell states one verdict
              about what the money was, and a case is not a competing answer to
              it — it is a fact about the transaction, which is what this column
              already carries. */}
          {lead && (
            <span
              className={'chip dot ' + (disputeLive(lead) ? 'neg' : 'muted')}
              style={{ fontSize: 10.5, marginLeft: 6 }}
            >
              {t(disputeLive(lead) ? 'payDisputeOpen' : 'payDisputeClosed')}
            </span>
          )}
        </td>
        <td>
          <span style={{ fontWeight: 500 }}>{row.counterparty ?? '—'}</span>
          {row.description && (
            <span className="muted" style={{ marginLeft: 8, fontSize: 12 }}>{row.description}</span>
          )}
          {row.note?.text && (
            <span className="pay-note" title={row.note.text}>{row.note.text}</span>
          )}
        </td>
        <td className="num mono" style={{ color: row.amount > 0 ? 'var(--pos)' : undefined, whiteSpace: 'nowrap' }}>
          {fmtSigned(row.amount, locale, row.currency)}
        </td>
        {/* A linked payment can't carry an assignee (migration 0116), so the
            API fills this with the PO's owner instead. */}
        <td className="pay-owner">
          {row.assignee ? (
            <span className="pay-owner-in" title={row.assignee.name}>
              <span className="avatar sm">
                {row.assignee.initials ?? row.assignee.name.slice(0, 1).toUpperCase()}
              </span>
              {row.assignee.name.split(' ')[0]}
            </span>
          ) : (
            <span className="muted">—</span>
          )}
        </td>
        {/* What this money is attached to. One line, one register: a chip only
            where attention is earned — a candidate worth acting on — and muted
            prose everywhere else. */}
        <td className="pay-link">
          <span className="pay-link-in">
            {row.sellOrderId ? (
              <>
                <RecordLink to={`/sell-orders/${row.sellOrderId}`} className="ship-po-pill">
                  {row.sellOrderId}
                </RecordLink>
                {row.sellOrderTotal != null && (
                  <span className="mono muted" style={{ fontSize: 12 }}>
                    {fmtUSD(row.sellOrderTotal, locale)}
                  </span>
                )}
                <span className={'chip dot ' + (row.linkKind === 'refund' ? 'cool' : 'pos')}>
                  {t(row.linkKind === 'refund' ? 'payKindRefund' : 'payKindPayment')}
                </span>
              </>
            ) : row.orderId ? (
              <>
                <RecordLink to={`/purchase-orders/${row.orderId}`} className="ship-po-pill">
                  {row.orderId}
                </RecordLink>
                {/* What the PO cost, beside what was paid for it — the row is
                    otherwise unreadable against its own amount. A commission
                    is not that cost, so it shows the chip alone. */}
                {row.orderCost != null && row.linkKind !== 'commission' && (
                  <span className="mono muted" style={{ fontSize: 12 }}>
                    {fmtUSD(row.orderCost, locale)}
                  </span>
                )}
                <span className={'chip dot ' + (row.linkKind === 'refund' ? 'cool' : row.linkKind === 'commission' ? 'accent' : 'pos')}>
                  {t(row.linkKind === 'refund' ? 'payKindRefund'
                    : row.linkKind === 'commission' ? 'payKindCommission' : 'payKindPayment')}
                </span>
                {row.linkAuto && <span className="chip info" style={{ fontSize: 10.5 }}>{t('payAuto')}</span>}
              </>
            ) : hasFees(row) ? (
              <FeeLinks row={row} locale={locale} />
            ) : row.ignored ? (
              <span className="muted">
                {row.ignoreRuleLabel ? t('payStatusIgnoredBy', { label: row.ignoreRuleLabel }) : t('payStatusIgnored')}
              </span>
            ) : (
              <>
                {/* A transfer can still carry a candidate, so the classification
                    and the suggestion sit side by side rather than one hiding
                    the other. */}
                {row.category === 'transfer' && <span className="muted">{t('payStatusTransfer')}</span>}
                {grouping ? (
                  <span className="chip dot accent" style={{ fontSize: 10.5 }}>
                    {t('paySamePaymentAs', {
                      source: grouping.source === 'mercury' ? 'Mercury' : 'PayPal',
                      when: fmtDateShort(grouping.postedAt, locale),
                    })}
                  </span>
                ) : likely ? (
                  <>
                    <RouteLink to={`/purchase-orders/${likely.best.id}`} className="chip dot pos" style={{ fontSize: 10.5 }}>{likely.best.id}</RouteLink>
                    {likely.best.dayGap !== null && (
                      <span className="muted" style={{ fontSize: 12 }}>{gapLabel(likely.best.dayGap, t)}</span>
                    )}
                  </>
                ) : ambiguous ? (
                  // Plain text, not a button: the row itself opens on click, so
                  // a control here would only be a second way to do that and an
                  // extra tab stop.
                  <span className="muted">
                    {t('payMatchCount', { n: row.match!.count })}
                  </span>
                ) : row.category !== 'transfer' && (
                  <span className="muted">{t('payStatusUnlinked')}</span>
                )}
              </>
            )}
            {/* The record rides in this cell — unlike the owner, which now has
                a column, it says what the money *was*, which is what the rest of
                this cell answers. */}
            {row.internalTxn && (
              <span className="chip accent" style={{ fontSize: 10.5 }}>
                {t('payIntPartOf', { name: row.internalTxn.title || t('payIntUntitled') })}
              </span>
            )}
          </span>
        </td>
        {/* The rail. The primary action renders last so it lands flush right on
            every row shape — right-alignment pins only the right-most item, and
            rows carry two, three or no secondary buttons. */}
        {mayWork && (
          <td className="pay-actions">
            <span className="pay-rail" onClick={stopClick}>
              {isLinkedRow(row) || dead || (hasFees(row) && feesLeft(row) <= 0) ? null : row.ignored ? (
                <button type="button" className="btn sm ghost" onClick={() => void act(`${row.id}/unignore`)}>
                  {t('payUnignore')}
                </button>
              ) : grouping ? (
                <>
                  <span className="pay-sec">
                    <button type="button" className="btn sm ghost" onClick={() => setPairDismissed(true)}>
                      {t('payNotSame')}
                    </button>
                  </span>
                  <button type="button" className="btn sm primary" onClick={() => void group(grouping.id)}>
                    {t('payGroup')}
                  </button>
                </>
              ) : (
                <>
                  {/* Ignore lives in the payment's drawer, not here: one
                      stray click beside Link took a real payment out of the
                      queue. */}
                  {/* POST /:id/link refuses a transfer — the PayPal leg of the
                      same payment is what links — so the button could only
                      fail. Not a transfer, in the expansion, is the way back. */}
                  {row.category !== 'transfer' && !hasFees(row) && (
                    <button
                      ref={linkBtnRef}
                      type="button" className={likely ? 'btn sm primary' : 'btn sm'}
                      onClick={() => setPicking(p => !p)}
                    >
                      {t('payLink')}
                    </button>
                  )}
                </>
              )}
            </span>
            {picking && !isLinkedRow(row) && row.category !== 'transfer' && (
              <LinkPicker
                txnId={row.id}
                amount={row.amount}
                currency={row.currency ?? 'USD'}
                anchor={linkBtnRef}
                onPick={pick}
                onClose={() => setPicking(false)}
                locale={locale}
              />
            )}
            {pendingLink && (
              <LinkConfirm
                pending={pendingLink} amount={row.amount} currency={row.currency ?? 'USD'} locale={locale}
                onCancel={() => setPendingLink(null)}
                onConfirm={() => { const p = pendingLink; setPendingLink(null); void link(p.target); }}
              />
            )}
          </td>
        )}
      </tr>
    </>
  );
}

// One payment, docked to the right of the list like an RMB Flow entry: what
// it came to, what it is linked to, every transaction it holds, and what can
// still be done to it. It reads its own payment by PAY number rather than
// trusting the list's row, which a link or an ignore can filter away.
function PaymentDrawer({ paymentNo, seed, version, locale, mayWork, act, onToast, undoable, members, refresh, onClose }: {
  paymentNo: number | null;
  seed: PaymentRow;
  version: number;
  locale: string;
  mayWork: boolean;
  act: Act;
  onToast: Toast;
  undoable: Undoable;
  members: Member[];
  refresh: () => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const [row, setRow] = useState<PaymentRow>(seed);
  const [pickingLink, setPickingLink] = useState(false);
  const [pendingLink, setPendingLink] = useState<PendingLink | null>(null);
  const linkBtnRef = useRef<HTMLButtonElement>(null);
  const [pickingPair, setPickingPair] = useState(false);
  const pairBtnRef = useRef<HTMLButtonElement>(null);
  const [pickingRecord, setPickingRecord] = useState(false);
  const recordAnchorRef = useRef<HTMLSpanElement>(null);
  const [pickingTxn, setPickingTxn] = useState(false);
  const addTxnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (paymentNo == null) return;
    let live = true;
    api.get<Feed>(`/api/bank-transactions?paymentNo=${paymentNo}`)
      .then(r => { if (live && r.rows[0]) setRow(r.rows[0]); })
      .catch(handleFetchError);
    return () => { live = false; };
  }, [paymentNo, version]);

  const settled = settleOf(row);
  const dead = settleDead(row);
  const linked = isLinkedRow(row);
  // A payment that is one pair: its two legs are the same money and move
  // together, so neither can leave on its own.
  const pairOnly = row.legs.length === 2 && row.legs.every(l => l.paired);
  const canLink = !linked && !hasFees(row) && !dead && !row.ignored && row.category !== 'transfer';
  const payId = row.paymentNo != null ? formatPaymentNo(row.paymentNo) : null;

  const link = async (target: LinkTarget) => {
    if (await linkPayment(row.id, target, act, undoable, t)) setPickingLink(false);
  };
  const pick = (p: PickedLink) => {
    if (!p.confirm) { void link(p.target); return; }
    setPickingLink(false);
    setPendingLink(p.confirm);
  };
  const group = async (otherId: string) => {
    if (await act(`${row.id}/pair`, { otherId })) onToast(t('payGroupedToast'));
  };

  return (
    <Modal onClose={onClose} shellClassName="acct-drawer pay-drawer" ariaLabel={payId ?? t('payColTxn')}>
      <div className="modal-head">
        <div className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="mono">{payId ?? '—'}</span>
          <span className={'chip ' + (row.source === 'paired' ? 'accent' : row.source === 'mercury' ? 'info' : '')} style={{ fontSize: 10.5 }}>
            {SOURCE_LABEL[row.source]}
          </span>
        </div>
        <span style={{ display: 'inline-flex', gap: 6 }}>
          {payId && (
            <button
              type="button" className="btn sm"
              onClick={() => shareOrCopy({
                url: `${location.origin}${location.pathname}${hrefFor(paymentPath(row.paymentNo!))}`,
                title: payId,
                copiedMsg: t('payTxnLinkCopied', { id: payId }),
                failedMsg: t('payTxnLinkCopyFailed'),
                onToast,
              })}
            >
              <Icon name="copy" size={12} />
              {t('payCopyLink')}
            </button>
          )}
          <button type="button" className="btn icon" onClick={onClose} aria-label={t('close')}>
            <Icon name="x" size={14} />
          </button>
        </span>
      </div>
      <div className="modal-body pay-detail">
        <div className="acct-hero">
          <div className="acct-hero-dir">{row.counterparty ?? '—'}</div>
          <div className="acct-fig mono" style={{ color: row.amount > 0 ? 'var(--pos)' : undefined }}>
            {fmtSigned(row.amount, locale, row.currency)}
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
            {settled !== 'settled' && (
              <span className={'chip dot ' + SETTLE_CHIP[settled].tone} style={{ fontSize: 10.5 }}>
                {t(SETTLE_CHIP[settled].key)}
              </span>
            )}
            {row.currency && row.currency !== 'USD' && (
              <span className="chip warn" style={{ fontSize: 10.5 }} title={t('payForeignHint')}>
                {t('payForeignChip', { cur: row.currency })}
              </span>
            )}
            {row.ignored && (
              <span className="chip muted" style={{ fontSize: 10.5 }}>
                {row.ignoreRuleLabel ? t('payStatusIgnoredBy', { label: row.ignoreRuleLabel }) : t('payStatusIgnored')}
              </span>
            )}
            {row.category === 'transfer' && <span className="chip muted" style={{ fontSize: 10.5 }}>{t('payStatusTransfer')}</span>}
          </div>
          {settled !== 'settled' && (
            <div className="acct-sub muted" style={{ marginTop: 6 }}>
              {settled === 'pending'
                ? t('paySettlePendingSince', { when: fmtDate(row.postedAt, locale) })
                : t(settled === 'reversed' ? 'paySettleReversedHint' : 'paySettleFailedHint')}
            </div>
          )}
        </div>

        <dl className="acct-facts">
          <dt>{t('payColDate')}</dt>
          <dd>{fmtDate(row.postedAt, locale)}</dd>
          <dt>{t('payColOwner')}</dt>
          <dd>{row.assignee?.name ?? '—'}</dd>
          <dt>{t('payDrawerLinkedTo')}</dt>
          <dd style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            {row.sellOrderId ? (
              <>
                <RecordLink to={`/sell-orders/${row.sellOrderId}`} className="ship-po-pill">{row.sellOrderId}</RecordLink>
                {row.sellOrderTotal != null && <span className="mono muted">{fmtUSD(row.sellOrderTotal, locale)}</span>}
              </>
            ) : row.orderId ? (
              <>
                <RecordLink to={`/purchase-orders/${row.orderId}`} className="ship-po-pill">{row.orderId}</RecordLink>
                {row.orderCost != null && row.linkKind !== 'commission' && (
                  <span className="mono muted">{fmtUSD(row.orderCost, locale)}</span>
                )}
                {row.linkKind === 'commission' && <span className="chip dot accent">{t('payKindCommission')}</span>}
              </>
            ) : hasFees(row) ? (
              <FeeLinks row={row} locale={locale} />
            ) : row.match && !row.ignored ? (
              <span className="muted">{t('payMatchCount', { n: row.match.count })}</span>
            ) : <span className="muted">—</span>}
            {linked && (
              <span className="muted" style={{ flexBasis: '100%', fontSize: 12 }}>
                {row.linkAuto ? t('payLinkedAuto') : t('payLinkedBy', { name: row.linkedByName ?? '—' })}
                {row.linkedAt ? ` · ${fmtDate(row.linkedAt, locale)}` : ''}
              </span>
            )}
          </dd>
          {row.internalTxn && (
            <>
              <dt>{t('payDrawerRecord')}</dt>
              <dd>{row.internalTxn.title || t('payIntUntitled')}</dd>
            </>
          )}
        </dl>

        {mayWork && (
          <div className="pay-detail-group">
            {canLink && (
              <span style={{ display: 'inline-flex' }}>
                <button
                  ref={linkBtnRef} type="button" className="btn sm primary"
                  aria-expanded={pickingLink} onClick={() => setPickingLink(p => !p)}
                >
                  {t('payLink')}
                  <Icon name="chevronDown" size={12} className="caret" />
                </button>
                {pickingLink && (
                  <LinkPicker
                    txnId={row.id} amount={row.amount} currency={row.currency ?? 'USD'} anchor={linkBtnRef} align="left"
                    onPick={pick} onClose={() => setPickingLink(false)} locale={locale}
                  />
                )}
                {pendingLink && (
                  <LinkConfirm
                    pending={pendingLink} amount={row.amount} currency={row.currency ?? 'USD'} locale={locale}
                    onCancel={() => setPendingLink(null)}
                    onConfirm={() => { const p = pendingLink; setPendingLink(null); void link(p.target); }}
                  />
                )}
              </span>
            )}
            {linked && (
              <button
                type="button" className="btn sm"
                onClick={() => { void act(`${row.id}/unlink`).then(ok => { if (ok) onToast(t('payUnlinkedToast')); }); }}
              >
                {t('payUnlink')}
              </button>
            )}
            {row.legs.some(l => l.paired) ? (
              <button type="button" className="btn sm" onClick={() => void act(`${row.id}/unpair`)}>
                {t('payUnpair')}
              </button>
            ) : !row.ignored && row.category === 'external' && !dead && (
              <span style={{ display: 'inline-flex' }}>
                <button
                  ref={pairBtnRef} type="button" className="btn sm"
                  aria-expanded={pickingPair} onClick={() => setPickingPair(p => !p)}
                >
                  {t('payGroupWith')}
                  <Icon name="chevronDown" size={12} className="caret" />
                </button>
                {pickingPair && (
                  <PairPicker
                    txnId={row.id} anchor={pairBtnRef} locale={locale}
                    onPick={id => { void group(id); setPickingPair(false); }}
                    onClose={() => setPickingPair(false)}
                  />
                )}
              </span>
            )}
            {!linked && !hasFees(row) && !row.internalTxn && !dead && (
              row.category === 'transfer' ? (
                <button
                  type="button" className="btn sm"
                  onClick={() => void act(`${row.id}/unmark-transfer`).then(r => {
                    if (r?.ruleRemoved && row.counterparty) {
                      onToast(t('payTransferRuleRemovedToast', { name: row.counterparty }));
                    }
                  })}
                >
                  {t('payNotTransfer')}
                </button>
              ) : !row.ignored && (
                <button
                  type="button" className="btn sm"
                  onClick={() => void act(`${row.id}/mark-transfer`).then(r => {
                    if (r?.ruleCounterparty) {
                      onToast(t('payTransferRuleToast', { name: r.ruleCounterparty, n: r.alsoMarked ?? 0 }));
                    }
                  })}
                >
                  {t('payMarkTransfer')}
                </button>
              )
            )}
            {!linked && !dead && !(hasFees(row) && feesLeft(row) <= 0) && (
              <button
                type="button" className="btn sm ghost"
                onClick={() => void (row.ignored ? act(`${row.id}/unignore`) : ignorePayment(row.id, act, undoable, t))}
              >
                {t(row.ignored ? 'payUnignore' : 'payIgnore')}
              </button>
            )}
          </div>
        )}

        {mayWork ? (
          <div className="pay-detail-group">
            {row.internalTxn ? (
              <>
                <RouteLink to="/payments/internal" className="btn sm">{t('payIntOpen')}</RouteLink>
                <button
                  type="button" className="btn sm"
                  onClick={() => {
                    api.delete(`/api/internal-transactions/${row.internalTxn!.id}/members/${row.id}`)
                      .then(() => { onToast(t('payIntRemovedToast')); refresh(); })
                      .catch(handleFetchError);
                  }}
                >
                  {t('payIntRemove')}
                </button>
              </>
            ) : !linked && !hasFees(row) && !dead && (
              <span ref={recordAnchorRef} style={{ display: 'inline-flex' }}>
                <button
                  type="button" className="btn sm"
                  aria-expanded={pickingRecord} onClick={() => setPickingRecord(p => !p)}
                >
                  {t('payIntAdd')}
                  <Icon name="chevronDown" size={12} className="caret" />
                </button>
                {pickingRecord && (
                  <RecordPicker
                    txnId={row.id} anchor={recordAnchorRef}
                    onDone={(msg) => { setPickingRecord(false); onToast(msg); refresh(); }}
                    onClose={() => setPickingRecord(false)}
                  />
                )}
              </span>
            )}
            {!linked && !dead && (
              row.assignee ? (
                <button
                  type="button" className="btn sm"
                  onClick={() => void act(`${row.id}/unassign`).then(ok => { if (ok) onToast(t('payUnassignedToast')); })}
                >
                  {t('payUnassign')}
                </button>
              ) : (
                <select
                  className="select" value=""
                  onChange={e => {
                    const m = members.find(x => x.id === e.target.value);
                    if (!m) return;
                    void act(`${row.id}/assign`, { userId: m.id })
                      .then(ok => { if (ok) onToast(t('payAssignedToast', { name: m.name })); });
                  }}
                  style={{ ...FILTER_SELECT, minWidth: 150, height: 27, fontSize: 12 }}
                >
                  <option value="">{t('payAssignTo')}</option>
                  {members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
              )
            )}
          </div>
        ) : row.internalTxn && (
          <div className="pay-detail-group">
            <RouteLink to="/payments/internal" className="btn sm">{t('payIntOpen')}</RouteLink>
          </div>
        )}

        <section className="pay-drawer-section">
          <div className="pay-drawer-head">
            <span>{t('payDrawerTxns', { n: row.legs.length })}</span>
            {mayWork && row.paymentNo != null && !dead && (
              <span style={{ display: 'inline-flex', marginLeft: 'auto' }}>
                <button
                  ref={addTxnRef} type="button" className="btn sm"
                  aria-expanded={pickingTxn} onClick={() => setPickingTxn(p => !p)}
                >
                  <Icon name="plus" size={12} />
                  {t('payAddTxn')}
                </button>
                {pickingTxn && (
                  <AddTxnPicker
                    txnId={row.id} anchor={addTxnRef} locale={locale}
                    onPick={c => {
                      void act(`${c.id}/join`, { paymentNo: row.paymentNo }).then(r => {
                        if (r?.paymentNo) onToast(t('payJoinedToast', { id: formatPaymentNo(r.paymentNo) }));
                      });
                      setPickingTxn(false);
                    }}
                    onClose={() => setPickingTxn(false)}
                  />
                )}
              </span>
            )}
          </div>
          {row.legs.map(leg => (
            <div key={leg.id} className="pay-txn">
              <div className="pay-txn-line">
                <span className={'chip ' + (leg.source === 'mercury' ? 'info' : '')} style={{ fontSize: 10.5 }}>
                  {leg.source === 'mercury' ? 'Mercury' : 'PayPal'}
                </span>
                {leg.txnNo != null && (
                  <RouteLink to={transactionPath(leg.txnNo)} className="mono rec-link">{formatTxnNo(leg.txnNo)}</RouteLink>
                )}
                <span className="mono muted">{fmtDateShort(leg.postedAt, locale)}</span>
                {settleChipOf(leg) && (
                  <span className={'chip dot ' + settleChipOf(leg)!.tone} style={{ fontSize: 10.5 }}>
                    {t(settleChipOf(leg)!.key)}
                  </span>
                )}
                <span
                  className="mono"
                  style={{ marginLeft: 'auto', textDecoration: leg.passthrough ? 'line-through' : undefined, color: leg.passthrough ? 'var(--fg-subtle)' : undefined }}
                >
                  {fmtSigned(leg.amount, locale, row.currency)}
                </span>
              </div>
              <div className="muted pay-txn-sub">
                {leg.description && <span>{leg.description}</span>}
                <span>{t('payTxnId')}: <span className="mono">{leg.paypalTxnId ?? leg.externalId}</span></span>
              </div>
              {/* A lone transaction always counts as itself: the server
                  refuses a payment with nothing counting. */}
              {leg.passthrough != null && row.legs.length > 1 && (
                <div className="pay-txn-line">
                  <span
                    className={'chip ' + (leg.passthrough ? 'muted' : 'pos')} style={{ fontSize: 10.5 }}
                    title={t(leg.passthroughManual == null ? 'payPassthroughAutoHint' : 'payPassthroughManualHint')}
                  >
                    {t(leg.passthrough ? 'payPassthrough' : 'payCounts')}
                  </span>
                  {mayWork && (
                    <button
                      type="button" className="btn sm ghost"
                      onClick={() => void act(`${leg.id}/passthrough`, { passthrough: !leg.passthrough })}
                    >
                      {t(leg.passthrough ? 'payMarkCounts' : 'payMarkPassthrough')}
                    </button>
                  )}
                  {mayWork && leg.passthroughManual != null && (
                    <button
                      type="button" className="btn sm ghost"
                      onClick={() => void act(`${leg.id}/passthrough`, { passthrough: null })}
                    >
                      {t('payPassthroughReset')}
                    </button>
                  )}
                  {mayWork && row.legs.length > 1 && !pairOnly && (
                    <button
                      type="button" className="btn sm ghost" style={{ marginLeft: 'auto' }}
                      onClick={() => void act(`${leg.id}/leave`).then(r => {
                        if (r?.paymentNo) onToast(t('payLeftToast', { id: formatPaymentNo(r.paymentNo) }));
                      })}
                    >
                      <Icon name="x" size={12} />
                      {t('payLeave')}
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </section>

        {(row.disputes ?? []).map(d => (
          <DisputeDetail key={d.disputeId} dispute={d} locale={locale} />
        ))}

        {mayWork ? <NoteEditor row={row} locale={locale} act={act} onToast={onToast} /> : row.note?.text && (
          <div className="note-text">
            {row.note.text}
            <div className="muted">{t('payNoteBy', { name: row.note.byName ?? '—', when: fmtDate(row.note.at, locale) })}</div>
          </div>
        )}
      </div>
    </Modal>
  );
}

type JoinCandidate = Leg & { paymentNo: number };

// Other transactions this payment can take in. Opens on the ones near it in
// time (same amount first); the search takes a TX or PAY number, an amount,
// or words from the payee or description. Only what POST /join accepts is
// listed: the server judges each candidate by the same rule.
function AddTxnPicker({ txnId, anchor, locale, onPick, onClose }: {
  txnId: string;
  anchor: React.RefObject<HTMLElement | null>;
  locale: string;
  onPick: (c: JoinCandidate) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<JoinCandidate[] | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);
  const reqId = useRef(0);
  const pos = useFixedPopover(anchor, ref, { align: 'right', gap: GAP }, onClose);

  useEffect(() => {
    const id = ++reqId.current;
    setRows(null);
    const timer = setTimeout(() => {
      const q = query.trim();
      api.get<{ candidates: JoinCandidate[] }>(
        `/api/bank-transactions/${txnId}/join-candidates${q ? `?q=${encodeURIComponent(q)}` : ''}`)
        .then(r => { if (id === reqId.current) setRows(r.candidates); })
        .catch(handleFetchError);
    }, query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [txnId, query]);

  return (
    <div
      ref={ref}
      onClick={e => e.stopPropagation()}
      style={{
        position: 'fixed', top: pos?.top ?? 0, left: pos?.left ?? 0, width: PAIR_W, maxHeight: pos?.maxHeight,
        visibility: pos && !pos.hidden ? 'visible' : 'hidden',
        background: 'var(--bg-elev)', border: '1px solid var(--border)', borderRadius: 10,
        boxShadow: '0 12px 28px rgba(15,23,42,0.14)', zIndex: 90, overflow: 'hidden',
        cursor: 'default', textAlign: 'left',
      }}
    >
      <div style={{ padding: 8, borderBottom: '1px solid var(--border)', position: 'relative' }}>
        <Icon name="search" size={13} style={{
          position: 'absolute', left: 18, top: '50%', transform: 'translateY(-50%)', color: 'var(--fg-subtle)',
        }} />
        <input
          autoFocus className="input" value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder={t('payAddTxnSearch')}
          style={{ paddingLeft: 30, height: 32, fontSize: 13 }}
        />
      </div>
      <div style={{ maxHeight: 300, overflowY: 'auto' }}>
        {rows === null ? (
          <div style={{ padding: 12, color: 'var(--fg-subtle)', fontSize: 'var(--text-xs)' }}>{t('payMoreLoading')}</div>
        ) : rows.length === 0 ? (
          <div style={{ padding: 12, color: 'var(--fg-subtle)', fontSize: 'var(--text-xs)' }}>{t('payAddTxnNone')}</div>
        ) : rows.map(c => (
          <button
            key={c.id} type="button" onClick={() => onPick(c)}
            style={{
              width: '100%', textAlign: 'left', padding: '8px 12px', border: 'none', background: 'transparent',
              cursor: 'pointer', fontFamily: 'inherit', display: 'grid', gap: 2,
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className={'chip ' + (c.source === 'mercury' ? 'info' : '')} style={{ fontSize: 10.5 }}>
                {c.source === 'mercury' ? 'Mercury' : 'PayPal'}
              </span>
              {c.txnNo != null && <span className="mono" style={{ fontWeight: 600 }}>{formatTxnNo(c.txnNo)}</span>}
              <span className="mono muted" style={{ fontSize: 12 }}>{formatPaymentNo(c.paymentNo)}</span>
              <span className="mono" style={{ marginLeft: 'auto' }}>{fmtSigned(c.amount, locale)}</span>
            </span>
            <span className="muted" style={{ fontSize: 12, whiteSpace: 'normal' }}>
              {fmtDateShort(c.postedAt, locale)}
              {c.counterparty ? ` · ${c.counterparty}` : ''}
              {c.description ? ` · ${c.description}` : ''}
              {c.paired ? ` · ${t('payAddTxnWithPair')}` : ''}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

// Why this money is what it is, in the manager's words. Allowed on every row
// — linked, ignored, dead — because a note explains rather than classifies.
// The draft reseeds from the row after each save: `act` refetches the feed.
function NoteEditor({ row, locale, act, onToast }: {
  row: PaymentRow;
  locale: string;
  act: (path: string, body?: unknown) => Promise<ActResult | null>;
  onToast: (msg: string) => void;
}) {
  const { t } = useT();
  const saved = row.note?.text ?? '';
  const [draft, setDraft] = useState(saved);
  const [saving, setSaving] = useState(false);
  useEffect(() => { setDraft(saved); }, [saved]);
  const dirty = draft.trim() !== saved;

  const write = async (next: string | null) => {
    setSaving(true);
    try {
      const r = await act(`${row.id}/note`, { note: next });
      if (r) onToast(t(next ? 'payNoteSavedToast' : 'payNoteClearedToast'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: 'grid', gap: 6, maxWidth: 620 }}>
      <textarea
        className="input"
        value={draft}
        placeholder={t('payNotePh')}
        rows={2}
        maxLength={PAYMENT_NOTE_MAX}
        onChange={e => setDraft(e.target.value)}
        style={{ fontSize: 12.5, resize: 'vertical' }}
      />
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <button
          type="button" className="btn sm primary"
          disabled={!dirty || saving}
          onClick={() => void write(draft.trim() || null)}
        >
          {t('payNoteSave')}
        </button>
        {row.note && (
          <button type="button" className="btn sm ghost" disabled={saving} onClick={() => void write(null)}>
            {t('payNoteClear')}
          </button>
        )}
        {row.note && (
          <span className="muted">
            {t('payNoteBy', { name: row.note.byName ?? '—', when: fmtDate(row.note.at, locale) })}
          </span>
        )}
      </div>
    </div>
  );
}

// The case, as PayPal tells it: where it has got to, and what has happened.
// Rendered from the row — the whole case rides along with the feed, so
// expanding a transaction costs no round trip.
function DisputeDetail({ dispute: d, locale }: { dispute: Dispute; locale: string }) {
  const { t } = useT();
  // Ours is the buyer clock; the seller's shows when it is the one running,
  // because "waiting on them" is as much of an answer as "waiting on us".
  const due = d.buyerResponseDueAt ?? d.sellerResponseDueAt;
  const live = disputeLive(d);
  const ladder = disputeLadder(d.lifeCycleStage, !live);
  // Every amount in this card is the case's currency, not ours — a EUR claim
  // rendered with a '$' misstates money we are trying to recover. The timeline
  // borrows it: a fund movement carries its own currency_code on the wire, but
  // the normaliser keeps only the number, and a case settles in one currency.
  const cur = d.currency ?? 'USD';

  return (
    <div
      style={{
        display: 'grid', gap: 8, padding: '10px 12px', borderRadius: 10,
        background: 'var(--bg-elev)',
        border: '1px solid ' + (live ? 'color-mix(in oklch, var(--neg) 30%, var(--border))' : 'var(--border)'),
      }}
    >
      <div style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <span className={'chip dot ' + (live ? 'neg' : 'muted')} style={{ fontSize: 10.5 }}>
          {disputeLabel(t, d.status)}
        </span>
        <span className="mono muted">{d.disputeId}</span>
        {d.amount != null && <span className="mono">{fmtMoney(d.amount, cur, locale)}</span>}
        <span className="muted">{disputeLabel(t, d.reason)}</span>
        {live && due && (
          <span className="chip dot neg" style={{ fontSize: 10.5 }}>
            {t('payDisputeDue', { when: fmtDateShort(due, locale) })}
          </span>
        )}
      </div>

      {/* The stage ladder. Divs, not buttons: .so-step is written for a stepper
          you click through, and there is nothing here to click. */}
      {ladder && (
        <div className="so-stepper">
          {ladder.map(({ key, state }, i) => (
            <Fragment key={key}>
              {/* A bar wears the step it leads into. */}
              {i > 0 && (
                <span
                  className={'so-step-bar' + (state === 'skipped' ? ' skipped' : state === 'ahead' ? '' : ' reached')}
                />
              )}
              <div
                className={'so-step' + (state === 'ahead' ? '' : ' ' + state)}
                style={{ cursor: 'default' }}
              >
                <span className="so-step-dot">{key === 'CLOSED' ? '\u2713' : i + 1}</span>
                <span className="so-step-label">
                  {key === 'CLOSED' ? t('payDisputeStageClosed') : disputeLabel(t, key)}
                </span>
              </div>
            </Fragment>
          ))}
        </div>
      )}

      <div style={{ display: 'grid', gap: 3 }}>
        {d.timeline.map((e, i) => (
          <div key={i} style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap' }}>
            <span className="mono muted" style={{ minWidth: 96 }}>{fmtDate(e.at, locale)}</span>
            <span>
              {e.kind === 'opened' ? t('payDisputeEvtOpened', { reason: disputeLabel(t, e.code) })
                : e.kind === 'money' ? t('payDisputeEvtMoney', { what: disputeLabel(t, e.code) })
                : disputeLabel(t, e.code)}
            </span>
            {e.amount != null && <span className="mono">{fmtMoney(e.amount, cur, locale)}</span>}
          </div>
        ))}
      </div>

      {d.outcomeCode && d.outcomeCode !== 'NONE' && (
        <div className="muted">
          {t('payDisputeOutcome', { outcome: disputeLabel(t, d.outcomeCode) })}
          {d.refundedAmount != null && ` \u00b7 ${fmtMoney(d.refundedAmount, cur, locale)}`}
        </div>
      )}
    </div>
  );
}

// Searchable PO dropdown (CustomerPicker shape). Opens with the server's
// ranked suggestions — txn-id match first, then same-amount orders — and
// switches to free search as the manager types.
// Three targets behind one search box: the PO's cost (ranked suggestions,
// then search), the PO's commission, or a sell order. The last two are a
// search over recent candidates — neither carries a transaction id — with an
// exact amount badged. Money in opens on the sell-order tab, money out on the
// PO, because that is what each almost always is.
type PickedLink = { target: LinkTarget; confirm: PendingLink | null };

function LinkPicker({ txnId, amount, currency, anchor, align = 'right', onPick, onClose, locale }: {
  txnId: string;
  amount: number;
  currency: string;
  anchor: React.RefObject<HTMLElement | null>;
  // Right under the row's rail, left in the drawer, where the button opens the bar.
  align?: 'left' | 'right';
  onPick: (picked: PickedLink) => void;
  onClose: () => void;
  locale: string;
}) {
  const { t } = useT();
  const [target, setTarget] = useState<PickTarget>(amount > 0 ? 'so' : 'po');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<Suggestion[] | SoSuggestion[] | CommissionSuggestion[] | null>(null);
  const [total, setTotal] = useState(0);
  const ref = useRef<HTMLDivElement | null>(null);
  const reqId = useRef(0);

  // Fixed, not absolute: the row lives inside `.table-scroll`, whose
  // `overflow-y: hidden` sheared the dropdown off at the table's bottom edge.
  // `overflow-y: visible` can't fix it — next to `overflow-x: auto` it computes
  // back to `auto` — so the popover has to leave the scroll container instead.
  // Right-aligned: the anchor is the Link button at the row's right edge.
  const pos = useFixedPopover(
    anchor, ref, { align, gap: GAP }, onClose);

  useEffect(() => {
    const id = ++reqId.current;
    setRows(null);
    const timer = setTimeout(() => {
      const qs = new URLSearchParams();
      if (target !== 'po') qs.set('target', target);
      if (query.trim()) qs.set('q', query.trim());
      const q = qs.toString();
      api.get<{ suggestions: Suggestion[] | SoSuggestion[] | CommissionSuggestion[]; total?: number }>(
        `/api/bank-transactions/${txnId}/suggestions${q ? `?${q}` : ''}`)
        .then(r => {
          if (id !== reqId.current) return;
          setRows(r.suggestions);
          // Only the ranked PO path reports the uncapped pool; a search is its
          // own top ten and "showing 10 of 10" would say nothing.
          setTotal(query.trim() || target !== 'po' ? 0 : r.total ?? 0);
        })
        .catch(handleFetchError);
    }, query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [txnId, query, target]);

  // What each candidate still expects, and how far this payment is from it.
  // Every order is in USD, and a sell order's total is read in its own
  // currency, so only like against like gets a figure.
  const dueFor = (r: Suggestion | SoSuggestion | CommissionSuggestion): number | null => {
    if (currency !== 'USD') return null;
    if (target === 'po') { const s = r as Suggestion; return dueOf(s.totalCost, s.linkedTotal); }
    if (target === 'commission') { const s = r as CommissionSuggestion; return dueOf(s.commission, s.linkedTotal); }
    const s = r as SoSuggestion;
    return s.currency === 'USD' ? dueOf(s.total) : null;
  };
  const gapFor = (r: Suggestion | SoSuggestion | CommissionSuggestion) => linkGap(amount, dueFor(r));
  // Closest first; a transaction-id match is proof, so it keeps the top.
  const ranked = rows === null ? null
    : rankByGap<Suggestion | SoSuggestion | CommissionSuggestion>(
      rows, gapFor, r => target === 'po' && (r as Suggestion).reason === 'txn');
  const choose = (r: Suggestion | SoSuggestion | CommissionSuggestion, linkTarget: LinkTarget) => {
    const gap = gapFor(r);
    const due = dueFor(r);
    onPick({
      target: linkTarget,
      confirm: needsLinkConfirm(gap) && due != null ? { target: linkTarget, id: r.id, gap: gap!, due } : null,
    });
  };
  const gapChip = (r: Suggestion | SoSuggestion | CommissionSuggestion) => {
    const gap = gapFor(r);
    if (gap == null) return null;
    if (!needsLinkConfirm(gap)) {
      return <span className="chip pos" style={{ fontSize: 10.5 }}>{t(gap === 0 ? 'payGapExact' : 'payGapClose')}</span>;
    }
    return (
      <span className="chip warn" style={{ fontSize: 10.5 }}>
        {t(gap > 0 ? 'payGapOver' : 'payGapUnder', { amt: fmtUSD(Math.abs(gap), locale) })}
      </span>
    );
  };

  const searching = query.trim() !== '';
  const heading = searching ? 'payPickResults'
    : target === 'po' ? 'payMatchSuggested'
    : target === 'so' ? 'payPickRecentSo' : 'payPickRecentCommission';
  const empty = searching
    ? (target === 'so' ? 'payPickNoneSo' : 'payPickNone')
    : target === 'po' ? 'payPickNoSuggest'
    : target === 'so' ? 'payPickNoRecentSo' : 'payPickNoRecentCommission';
  const rowStyle: CSSProperties = {
    width: '100%', textAlign: 'left', padding: '8px 12px',
    border: 'none', background: 'transparent', cursor: 'pointer',
    fontFamily: 'inherit', display: 'grid', gap: 2,
  };
  // Two lines: the id and why it is here, then the figures. The popover is
  // narrow and the actions cell it renders in is `white-space: nowrap`, so one
  // flex line clipped the chip.
  const head = (id: string, chip: string | null) => (
    <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <span className="mono" style={{ fontWeight: 600 }}>{id}</span>
      {chip && <span className="chip info" style={{ marginLeft: 'auto', fontSize: 10.5 }}>{chip}</span>}
    </span>
  );

  return (
    <div
      ref={ref}
      onClick={e => e.stopPropagation()}
      style={{
        position: 'fixed', top: pos?.top ?? 0, left: pos?.left ?? 0, width: PICKER_W, maxHeight: pos?.maxHeight,
        visibility: pos && !pos.hidden ? 'visible' : 'hidden',
        background: 'var(--bg-elev)', border: '1px solid var(--border)', borderRadius: 10,
        boxShadow: '0 12px 28px rgba(15,23,42,0.14)', zIndex: 90, overflow: 'hidden',
        cursor: 'default', textAlign: 'left',
        // A column, so the list below takes what the viewport leaves under
        // the search field rather than its own 360px, which the cap above
        // would cut off out of reach on a short screen.
        display: 'flex', flexDirection: 'column',
      }}
    >
      <div className="seg" style={{ margin: '8px 8px 0', display: 'flex', flexShrink: 0 }}>
        {(['po', 'commission', 'so'] as const).map(k => (
          <button
            key={k} type="button"
            className={target === k ? 'active' : undefined}
            style={{ flex: 1 }}
            onClick={() => setTarget(k)}
          >
            {t(k === 'po' ? 'payPickTargetPo' : k === 'so' ? 'payPickTargetSo' : 'payPickTargetCommission')}
          </button>
        ))}
      </div>
      <div style={{ padding: 8, flexShrink: 0, borderBottom: '1px solid var(--border)', position: 'relative' }}>
        <Icon name="search" size={13} style={{
          position: 'absolute', left: 18, top: '50%', transform: 'translateY(-50%)',
          color: 'var(--fg-subtle)',
        }} />
        <input
          autoFocus
          className="input"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder={t(target === 'so' ? 'payPickSearchSo' : 'payPickSearch')}
          style={{ paddingLeft: 30, height: 32, fontSize: 13 }}
        />
      </div>
      <div style={{ maxHeight: 360, minHeight: 0, flex: '1 1 auto', overflowY: 'auto' }}>
        {/* The heading scrolls with the list, so the 260px cap holds for the
            whole panel below the search field. */}
        {rows !== null && rows.length > 0 && (
          <div className="muted" style={{ fontWeight: 600, fontSize: 11.5, padding: '8px 12px 2px' }}>
            {t(heading)}
            {total > rows.length && (
              <span style={{ fontWeight: 400, marginLeft: 6 }}>
                ({t('payMatchShowing', { shown: rows.length, total })})
              </span>
            )}
          </div>
        )}
        {ranked === null ? (
          <div style={{ padding: 12, color: 'var(--fg-subtle)', fontSize: 12.5 }}>{t('payMoreLoading')}</div>
        ) : ranked.length === 0 ? (
          <div style={{ padding: 12, color: 'var(--fg-subtle)', fontSize: 12.5 }}>{t(empty)}</div>
        ) : target === 'po' ? (ranked as Suggestion[]).map((s, i) => {
          const reasonKey = REASON_TKEY[s.reason];
          // The ranked list carries every hint the server gave: why the PO is
          // here, how far apart in time, how far off in amount, and whether
          // something already paid it.
          return (
            <button key={s.id} type="button" onClick={() => choose(s, { orderId: s.id })} style={rowStyle}>
              {head(s.id, reasonKey && t(reasonKey))}
              <span className="muted" style={{ fontSize: 12, whiteSpace: 'normal' }}>
                {fmtUSD(s.totalCost, locale)} · {fmtDateShort(s.createdAt, locale)}
                {s.createdByName ? ` · ${s.createdByName}` : ''}
              </span>
              <span style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {!searching && i === 0 && ranked.length > 1 && (
                  <span className="chip info" style={{ fontSize: 10.5 }}>{t('payMatchBest')}</span>
                )}
                {gapChip(s)}
                {s.dayGap !== null && (
                  <span className={'chip ' + CONFIDENCE_TONE[s.confidence]} style={{ fontSize: 10.5 }}>
                    {gapLabel(s.dayGap, t)}
                  </span>
                )}
                {s.sellerName && (
                  <span className="chip pos" style={{ fontSize: 10.5 }}>{t('payMatchSeller', { name: s.sellerName })}</span>
                )}
                {s.affinity && !s.sellerName && (
                  <span className="chip info" style={{ fontSize: 10.5 }}>{t('payMatchAffinity')}</span>
                )}
                {s.covered && (
                  <span className="chip warn" style={{ fontSize: 10.5 }}>
                    {t('payMatchAlreadyPaid', { amt: fmtUSD(Math.max(0, s.linkedTotal), locale) })}
                  </span>
                )}
              </span>
            </button>
          );
        }) : target === 'so' ? (ranked as SoSuggestion[]).map(s => (
          <button key={s.id} type="button" onClick={() => choose(s, { sellOrderId: s.id })} style={rowStyle}>
            {head(s.id, s.reason === 'exact' ? t('payReasonExact') : null)}
            <span className="muted" style={{ fontSize: 12, whiteSpace: 'normal' }}>
              {fmtMoney(s.total, s.currency, locale)} · {s.status} · {fmtDateShort(s.createdAt, locale)} · {s.customerName}
            </span>
            {gapChip(s) && <span style={{ display: 'flex', gap: 4 }}>{gapChip(s)}</span>}
          </button>
        )) : (ranked as CommissionSuggestion[]).map(s => (
          <button key={s.id} type="button" onClick={() => choose(s, { orderId: s.id, kind: 'commission' })} style={rowStyle}>
            {head(s.id, s.reason === 'exact' ? t('payReasonExact') : null)}
            <span className="muted" style={{ fontSize: 12, whiteSpace: 'normal' }}>
              {s.commission != null ? t('payCommissionOf', { amt: fmtUSD(s.commission, locale) }) : '—'}
              {s.linkedTotal > 0 ? ` · ${t('payCommissionPaid', { amt: fmtUSD(s.linkedTotal, locale) })}` : ''}
              {' · '}{fmtDateShort(s.createdAt, locale)}
              {s.createdByName ? ` · ${s.createdByName}` : ''}
            </span>
            {gapChip(s) && <span style={{ display: 'flex', gap: 4 }}>{gapChip(s)}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

// The internal transactions this payment can be filed under, plus the option to
// start a new one. Fixed-position like LinkPicker rather than absolute like
// PairPicker: the list grows with the number of records, and `.table-scroll`'s
// `overflow-y: hidden` shears a tall absolute popover off at the table's edge.
function RecordPicker({ txnId, anchor, onDone, onClose }: {
  txnId: string;
  anchor: React.RefObject<HTMLElement | null>;
  onDone: (toast: string) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const [rows, setRows] = useState<InternalRecord[] | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);

  // Fixed for the same reason LinkPicker is — see the comment there.
  // Left-aligned: the anchor is a small chip on the left of the expanded row.
  const pos = useFixedPopover(
    anchor, ref, { align: 'left', gap: GAP }, onClose);

  useEffect(() => {
    api.get<{ rows: InternalRecord[] }>('/api/internal-transactions?limit=20')
      .then(r => setRows(r.rows))
      .catch(handleFetchError);
  }, []);

  const file = (record: InternalRecord) => {
    api.post(`/api/internal-transactions/${record.id}/members`, { txnIds: [txnId] })
      .then(() => onDone(t('payIntAddedToast', { name: record.title || t('payIntUntitled') })))
      .catch(handleFetchError);
  };

  const createWith = () => {
    api.post('/api/internal-transactions', { txnIds: [txnId] })
      .then(() => onDone(t('payIntCreatedToast')))
      .catch(handleFetchError);
  };

  return (
    <div
      ref={ref}
      onClick={e => e.stopPropagation()}
      style={{
        position: 'fixed', top: pos?.top ?? 0, left: pos?.left ?? 0, width: PICKER_W, maxHeight: pos?.maxHeight,
        visibility: pos && !pos.hidden ? 'visible' : 'hidden',
        background: 'var(--bg-elev)', border: '1px solid var(--border)', borderRadius: 10,
        boxShadow: '0 12px 28px rgba(15,23,42,0.14)', zIndex: 90, overflow: 'hidden',
        cursor: 'default', textAlign: 'left',
      }}
    >
      <button
        type="button"
        onClick={createWith}
        style={{
          width: '100%', textAlign: 'left', padding: '9px 12px', fontFamily: 'inherit',
          border: 'none', borderBottom: '1px solid var(--border)', background: 'transparent',
          cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600,
        }}
      >
        <Icon name="plus" size={12} />
        {t('payIntNew')}
      </button>
      <div style={{ maxHeight: 240, overflowY: 'auto' }}>
        {rows === null ? (
          <div style={{ padding: 12, color: 'var(--fg-subtle)', fontSize: 12.5 }}>{t('payMoreLoading')}</div>
        ) : rows.length === 0 ? (
          <div style={{ padding: 12, color: 'var(--fg-subtle)', fontSize: 12.5 }}>{t('payIntPickNone')}</div>
        ) : rows.map(r => (
          <button
            key={r.id}
            type="button"
            onClick={() => file(r)}
            style={{
              width: '100%', textAlign: 'left', padding: '9px 12px', fontFamily: 'inherit',
              border: 'none', background: 'transparent', cursor: 'pointer',
              display: 'flex', alignItems: 'center', gap: 8,
            }}
          >
            <span style={{ fontWeight: 500 }}>{r.title || t('payIntUntitled')}</span>
            <span className="muted" style={{ marginLeft: 'auto', fontSize: 12 }}>
              {t('payIntMembers', { n: r.memberCount })}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

// The counterparts this transaction may be grouped with. Same popover shape as
// LinkPicker, without the search box: the server's rules — opposite source, the
// same amount to the cent, neither leg already grouped — leave a set small
// enough to read, and nothing about it is searchable anyway.
function PairPicker({ txnId, anchor, locale, onPick, onClose }: {
  txnId: string;
  anchor: React.RefObject<HTMLElement | null>;
  locale: string;
  onPick: (otherId: string) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const [rows, setRows] = useState<PairCandidate[] | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);

  // Fixed for the same reason LinkPicker is — see the comment there. This one
  // sits deeper still, in the expanded row's `<td colSpan>`, so it was clipped
  // for every row below the fold. Left-aligned: the anchor is a small button on
  // the left of the expanded row, and right-aligning a 380px panel to it would
  // throw the panel off the button.
  const pos = useFixedPopover(
    anchor, ref, { align: 'left', gap: GAP }, onClose);

  useEffect(() => {
    let live = true;
    api.get<{ candidates: PairCandidate[] }>(`/api/bank-transactions/${txnId}/pair-candidates`)
      .then(r => { if (live) setRows(r.candidates); })
      .catch(e => { if (live) setRows([]); handleFetchError(e); });
    return () => { live = false; };
  }, [txnId]);

  return (
    <div
      ref={ref}
      onClick={e => e.stopPropagation()}
      style={{
        position: 'fixed', top: pos?.top ?? 0, left: pos?.left ?? 0, width: PAIR_W, maxHeight: pos?.maxHeight,
        visibility: pos && !pos.hidden ? 'visible' : 'hidden',
        background: 'var(--bg-elev)', border: '1px solid var(--border)', borderRadius: 10,
        boxShadow: '0 12px 28px rgba(15,23,42,0.14)', zIndex: 90, overflow: 'hidden',
        cursor: 'default', textAlign: 'left',
      }}
    >
      <div style={{ maxHeight: 260, overflowY: 'auto' }}>
        {rows === null ? (
          <div style={{ padding: 12, color: 'var(--fg-subtle)', fontSize: 12.5 }}>{t('payMoreLoading')}</div>
        ) : rows.length === 0 ? (
          <div style={{ padding: 12, color: 'var(--fg-subtle)', fontSize: 12.5 }}>{t('payPairPickNone')}</div>
        ) : rows.map(cand => (
          <button
            key={cand.id}
            type="button"
            onClick={() => onPick(cand.id)}
            style={{
              width: '100%', textAlign: 'left', padding: '9px 12px',
              border: 'none', background: 'transparent', cursor: 'pointer',
              fontFamily: 'inherit', display: 'flex', alignItems: 'center', gap: 8,
            }}
          >
            <span className={'chip ' + (cand.source === 'mercury' ? 'info' : '')} style={{ fontSize: 10.5 }}>
              {cand.source === 'mercury' ? 'Mercury' : 'PayPal'}
            </span>
            <span className="mono" style={{ whiteSpace: 'nowrap' }}>{fmtSigned(cand.amount, locale)}</span>
            {/* The counterparty is the only elastic part, so it is the only
                thing allowed to run out of room. */}
            <span
              className="muted"
              style={{
                fontSize: 12, flex: 1, minWidth: 0, whiteSpace: 'nowrap',
                overflow: 'hidden', textOverflow: 'ellipsis',
              }}
            >
              {fmtDateShort(cand.postedAt, locale)}
              {cand.counterparty ? ` · ${cand.counterparty}` : ''}
            </span>
            <span className="chip" style={{ fontSize: 10.5, whiteSpace: 'nowrap' }}>
              {gapLabel(cand.dayGap, t)}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
