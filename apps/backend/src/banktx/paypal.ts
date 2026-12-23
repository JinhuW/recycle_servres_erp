// PayPal clients — Transaction Search (developer.paypal.com/docs/api/transaction-search/v1)
// for the money, Customer Disputes (…/customer-disputes/v1) for the cases we
// open against sellers. One OAuth client-credentials token covers both, cached
// and single-flighted. Transaction Search caps each request at a 31-day
// window, so a long range is fetched in chunks.
//
// Disputes sit behind a separate app permission ("Disputes" under App feature
// options): a token minted without it carries no scope for them and every call
// 403s, which is why the sync treats disputes as independently fallible.

import type { Env } from '../types';
import type {
  BankFetch, BankProvider, BankTxnCategory, DisputeTimelineEntry,
  NormalizedDispute, NormalizedTxn, SettleStatus,
} from './types';

const DEFAULT_BASE = 'https://api-m.paypal.com';
const TIMEOUT_MS = 20_000;
const PAGE_SIZE = 500;
const WINDOW_MS = 31 * 24 * 60 * 60 * 1000;
// Tokens report ~9h expiry; refresh with generous headroom.
const TOKEN_HEADROOM_MS = 5 * 60 * 1000;
// Disputes cap the page at 50 where Transaction Search allows 500, and PayPal
// only serves the last 180 days at all. The page cap guards against a `next`
// link that points back at itself; 1000 cases is not a number this business
// reaches.
const DISPUTE_PAGE_SIZE = 50;
const DISPUTE_MAX_PAGES = 20;

type WireTxn = {
  transaction_info?: {
    transaction_id?: string;
    transaction_event_code?: string;
    transaction_status?: string;
    transaction_initiation_date?: string;
    transaction_updated_date?: string;
    transaction_subject?: string | null;
    transaction_note?: string | null;
    transaction_amount?: { currency_code?: string; value?: string };
  };
  payer_info?: {
    email_address?: string | null;
    payer_name?: {
      alternate_full_name?: string | null;
      given_name?: string | null;
      surname?: string | null;
    };
  };
};

const tokenCache = new Map<string, { token: string; expires: number }>();
const mintInFlight = new Map<string, Promise<string>>();

function base(env: Env): string {
  return (env.PAYPAL_API_URL ?? DEFAULT_BASE).replace(/\/$/, '');
}

function mintToken(env: Env): Promise<string> {
  const key = env.PAYPAL_CLIENT_ID ?? '';
  const inFlight = mintInFlight.get(key);
  if (inFlight) return inFlight;
  const p = (async () => {
    const res = await fetch(`${base(env)}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${btoa(`${key}:${env.PAYPAL_CLIENT_SECRET ?? ''}`)}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ grant_type: 'client_credentials' }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => null)) as
      | { access_token?: string; expires_in?: number; error?: string }
      | null;
    if (!res.ok || !body?.access_token) {
      throw new Error(`paypal oauth2/token failed: HTTP ${res.status} ${body?.error ?? ''}`.trim());
    }
    const ttlMs = Math.max((body.expires_in ?? 0) * 1000 - TOKEN_HEADROOM_MS, 60_000);
    tokenCache.set(key, { token: body.access_token, expires: Date.now() + ttlMs });
    return body.access_token;
  })().finally(() => mintInFlight.delete(key));
  mintInFlight.set(key, p);
  return p;
}

async function getToken(env: Env): Promise<string> {
  const cached = tokenCache.get(env.PAYPAL_CLIENT_ID ?? '');
  if (cached && cached.expires > Date.now()) return cached.token;
  return mintToken(env);
}

async function getJson<T>(env: Env, url: string, path: string): Promise<T> {
  const token = await getToken(env);
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`paypal GET ${path} failed: HTTP ${res.status} ${await res.text().catch(() => '')}`.trim());
  }
  return (await res.json()) as T;
}

async function listWindow(env: Env, from: number, to: number, balanceOnly: boolean): Promise<WireTxn[]> {
  const rows: WireTxn[] = [];
  for (let page = 1; ; page++) {
    const query = new URLSearchParams({
      start_date: new Date(from).toISOString(),
      end_date: new Date(to).toISOString(),
      fields: 'transaction_info,payer_info',
      balance_affecting_records_only: balanceOnly ? 'Y' : 'N',
      page_size: String(PAGE_SIZE),
      page: String(page),
    });
    const body = await getJson<{ transaction_details?: WireTxn[]; total_pages?: number }>(
      env,
      `${base(env)}/v1/reporting/transactions?${query}`,
      '/v1/reporting/transactions',
    );
    rows.push(...(body.transaction_details ?? []));
    if (page >= (body.total_pages ?? 1)) return rows;
  }
}

// The full pass answers with one record per state a transaction went through
// — a bounced eCheck arrives as both its pending and its denied record — so
// each transaction is read at its latest.
function latestById(all: WireTxn[]): Map<string, WireTxn> {
  const latest = new Map<string, WireTxn>();
  for (const t of all) {
    const info = t.transaction_info;
    if (!info?.transaction_id) continue;
    const prev = latest.get(info.transaction_id)?.transaction_info;
    if (!prev || (info.transaction_updated_date ?? '') >= (prev.transaction_updated_date ?? '')) {
      latest.set(info.transaction_id, t);
    }
  }
  return latest;
}

// Transaction Search returns only balance-affecting records unless told
// otherwise, and a payment funded by eCheck affects nothing until it clears
// days later — so it, and its T0300 funding, were invisible for as long as a
// manager most needed to link them. The full pass adds the transactions the
// balance pass did not return. One whose latest record is settled is a hold or
// memo that moved no money, and would read as a payment.
//
// The balance pass matches a transaction by its balance record — when it
// began, or for a bank-funded payment when the money was drawn — the full pass
// a record by when it changed. A transaction begun before `startMs` could be
// missing from the balance pass without being outside the balance, and its
// late record would overwrite the status a wider window reads back.
function outsideBalance(balance: WireTxn[], latest: Map<string, WireTxn>, startMs: number): WireTxn[] {
  const seen = new Set(balance.map((t) => t.transaction_info?.transaction_id));
  return [...latest.values()].filter((t) => {
    const info = t.transaction_info;
    return !!info?.transaction_id && !seen.has(info.transaction_id)
      && !!info.transaction_initiation_date && Date.parse(info.transaction_initiation_date) >= startMs
      && info.transaction_status !== 'S';
  });
}

// The balance record of a bank-funded payment is the moment the money was
// drawn, stamped P; its settlement is a later record outside the balance, so
// read alone it stays pending forever. A V there counts as settled: it marks
// the reversal on the seller's side, and money that comes back to us arrives
// as a credit of its own (T1106, T1107) or on Mercury — after a chargeback
// decided against us, not at all. A record the balance pass has as settled
// keeps that for the same reason.
function currentStatus(t: WireTxn, latest: Map<string, WireTxn>): string | undefined {
  const info = t.transaction_info;
  if (info?.transaction_status !== 'P') return info?.transaction_status;
  const now = latest.get(info.transaction_id ?? '')?.transaction_info?.transaction_status;
  return now === 'S' || now === 'V' ? 'S' : now === 'D' ? 'D' : 'P';
}

// T03xx = bank deposit into PayPal, T04xx = withdrawal back to a bank,
// T07xx = card deposit into the balance (on our own account that card is
// always our own Mercury debit card funding a payment) — internal transfers,
// never seller money. Everything else is external.
export function paypalTxnCategory(eventCode: string | undefined): BankTxnCategory {
  return eventCode && /^T0[347]/.test(eventCode) ? 'transfer' : 'external';
}

// S = settled, P = pending, D = denied, V = reversed. A V later in a pending
// payment's history is read as settled by `currentStatus`; one arriving here is
// the record itself — in prod, only ever a voided authorization that the full
// pass alone returns.
//
// Anything else maps to 'pending': a state nobody has seen is better shown and
// treated as in flight than hidden, and 'failed' would hide it.
export function paypalSettleStatus(status: string | undefined): SettleStatus {
  return status === 'S' ? 'settled'
    : status === 'D' ? 'failed'
    : status === 'V' ? 'reversed'
    : 'pending';
}

function counterpartyOf(t: WireTxn): string | null {
  const name = t.payer_info?.payer_name;
  return (
    name?.alternate_full_name
    ?? [name?.given_name, name?.surname].filter(Boolean).join(' ')
    ?? null
  ) || (t.payer_info?.email_address ?? null);
}

// ─── Disputes ────────────────────────────────────────────────────────────────

type WireMoney = { currency_code?: string; value?: string };

// What the list call returns. `dispute_state` arrives *only* here — the detail
// document doesn't carry it — which is why both are kept and merged.
type WireDisputeSummary = {
  dispute_id?: string;
  create_time?: string;
  update_time?: string;
  reason?: string;
  status?: string;
  dispute_state?: string;
  dispute_amount?: WireMoney;
  dispute_life_cycle_stage?: string;
  dispute_channel?: string;
  buyer_response_due_date?: string;
  seller_response_due_date?: string;
};

// The detail document. `disputed_transactions` is the only place the
// transaction id appears, so the second call is not optional. Deliberately
// undeclared: messages, evidences, supporting_info, and the buyer/seller blocks
// inside disputed_transactions — correspondence and counterparty PII we have no
// reason to copy into our database.
type WireDisputeDetail = WireDisputeSummary & {
  disputed_transactions?: { buyer_transaction_id?: string; seller_transaction_id?: string }[];
  dispute_outcome?: { outcome_code?: string; outcome_reason?: string; amount_refunded?: WireMoney };
  adjudications?: {
    type?: string; adjudication_time?: string; reason?: string; dispute_life_cycle_stage?: string;
  }[];
  // `money_movements` is deprecated in favour of `fund_movements`, which renames
  // `affected_party` to `party`. Read whichever the account is still sending.
  fund_movements?: { party?: string; amount?: WireMoney; initiated_time?: string; type?: string; reason?: string }[];
  money_movements?: { affected_party?: string; amount?: WireMoney; initiated_time?: string; type?: string; reason?: string }[];
};

function money(m: WireMoney | undefined): number | null {
  const n = Number(m?.value);
  return Number.isFinite(n) ? n : null;
}

// The case's history as PayPal records it, flattened into one dated list. Pure,
// so the mapping is testable without a wire.
export function disputeTimeline(d: WireDisputeDetail): DisputeTimelineEntry[] {
  const out: DisputeTimelineEntry[] = [];
  if (d.create_time) {
    out.push({
      at: d.create_time, kind: 'opened', code: d.reason ?? null,
      stage: null, party: null, amount: money(d.dispute_amount),
    });
  }
  for (const a of d.adjudications ?? []) {
    if (!a.adjudication_time) continue;
    out.push({
      at: a.adjudication_time, kind: 'adjudication', code: a.type ?? null,
      stage: a.dispute_life_cycle_stage ?? null, party: null, amount: null,
    });
  }
  const moves = d.fund_movements?.length
    ? d.fund_movements
    : (d.money_movements ?? []).map(m => ({ ...m, party: m.affected_party }));
  for (const m of moves) {
    if (!m.initiated_time) continue;
    out.push({
      at: m.initiated_time, kind: 'money', code: m.type ?? null,
      stage: null, party: m.party ?? null, amount: money(m.amount),
    });
  }
  const outcome = d.dispute_outcome?.outcome_code;
  // The outcome carries no timestamp of its own, so the case's last update is
  // when it landed. `NONE` is what an open case reports — not an outcome.
  if (outcome && outcome !== 'NONE' && d.update_time) {
    out.push({
      at: d.update_time, kind: 'outcome', code: outcome, stage: null,
      party: null, amount: money(d.dispute_outcome?.amount_refunded),
    });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

export function normalizeDispute(
  summary: WireDisputeSummary,
  detail: WireDisputeDetail,
): NormalizedDispute {
  // PayPal issues the payer and the payee different ids for one payment and
  // doesn't say which of ours is which, so both are candidates for the join.
  const txnIds = [...new Set(
    (detail.disputed_transactions ?? [])
      .flatMap(t => [t.buyer_transaction_id, t.seller_transaction_id])
      .filter((x): x is string => !!x)
      .map(x => x.toUpperCase()),
  )];
  const amount = detail.dispute_amount ?? summary.dispute_amount;
  return {
    disputeId: summary.dispute_id ?? '',
    txnIds,
    reason: detail.reason ?? summary.reason ?? null,
    status: detail.status ?? summary.status ?? null,
    disputeState: summary.dispute_state ?? null,
    lifeCycleStage: detail.dispute_life_cycle_stage ?? summary.dispute_life_cycle_stage ?? null,
    channel: detail.dispute_channel ?? summary.dispute_channel ?? null,
    amount: money(amount),
    currency: amount?.currency_code ?? null,
    outcomeCode: detail.dispute_outcome?.outcome_code ?? null,
    refundedAmount: money(detail.dispute_outcome?.amount_refunded),
    openedAt: summary.create_time ?? detail.create_time ?? null,
    updatedAt: detail.update_time ?? summary.update_time ?? null,
    buyerResponseDueAt: detail.buyer_response_due_date ?? summary.buyer_response_due_date ?? null,
    sellerResponseDueAt: detail.seller_response_due_date ?? summary.seller_response_due_date ?? null,
    timeline: disputeTimeline(detail),
  };
}

// Compared as instants, not strings: the stored copy took its `updatedAt` from
// the detail document, and nothing promises the list spells the same moment
// the same way. A miss only costs the detail GET.
function sameInstant(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const ta = Date.parse(a), tb = Date.parse(b);
  return Number.isFinite(ta) && ta === tb;
}

async function fetchDisputes(
  env: Env,
  known?: ReadonlyMap<string, NormalizedDispute>,
): Promise<NormalizedDispute[]> {
  // No window parameters. `start_time` is deprecated and is a 400 alongside
  // `disputed_transaction_id`; `update_time_after` already defaults to the full
  // 180 days PayPal will serve. Taking the lot every run is also what keeps a
  // six-month-old case that changed state today from being missed — keying this
  // off the transaction sync cursor would do exactly that.
  let url = `${base(env)}/v1/customer/disputes?page_size=${DISPUTE_PAGE_SIZE}`;
  const summaries: WireDisputeSummary[] = [];
  for (let page = 0; page < DISPUTE_MAX_PAGES && url; page++) {
    const body = await getJson<{ items?: WireDisputeSummary[]; links?: { href?: string; rel?: string }[] }>(
      env, url, '/v1/customer/disputes',
    );
    summaries.push(...(body.items ?? []));
    // `rel` first, href as the fallback: PayPal documents no `rel` enum for this
    // response, but from page 2 the *self* link also carries a
    // `next_page_token=`, so matching the token alone can pick the page just
    // fetched. The equality break is what makes that survivable either way —
    // without it the loop re-reads one page for all DISPUTE_MAX_PAGES rounds,
    // and since every summary costs a detail GET below, a stall is 1,000 PayPal
    // round trips and a case list silently truncated at the first page.
    const links = body.links ?? [];
    const next = links.find(l => l.rel === 'next' && l.href)?.href
      ?? links.find(l => l.href?.includes('next_page_token='))?.href
      ?? '';
    if (next === url) break;
    url = next;
  }

  // Every case costs a detail GET, every run, for as long as PayPal serves it
  // — 180 days of closed cases re-read four times a day. A case PayPal hasn't
  // touched since the stored copy keeps that copy. `dispute_state` is the one
  // field only the list carries, so it is refreshed from the summary anyway.
  const out: NormalizedDispute[] = [];
  for (const s of summaries) {
    if (!s.dispute_id) continue;
    const stored = known?.get(s.dispute_id);
    if (stored && sameInstant(stored.updatedAt, s.update_time)) {
      out.push({ ...stored, disputeState: s.dispute_state ?? stored.disputeState });
      continue;
    }
    const detail = await getJson<WireDisputeDetail>(
      env,
      `${base(env)}/v1/customer/disputes/${encodeURIComponent(s.dispute_id)}`,
      '/v1/customer/disputes/{id}',
    );
    out.push(normalizeDispute(s, detail));
  }
  return out;
}

export function paypalProvider(env: Env): BankProvider {
  return {
    source: 'paypal',
    async fetchSince(sinceIso: string): Promise<BankFetch> {
      const start = new Date(sinceIso).getTime();
      const end = Date.now();
      const balance: WireTxn[] = [];
      const all: WireTxn[] = [];
      // Windows are cut back from now, so the short remainder falls at the old
      // end. Cut forward, a range just over a multiple of 31 days left a last
      // window starting seconds ago, past the hours PayPal's search trails
      // real time by, and PayPal refuses that start with a 404 that failed
      // the whole run.
      const windows: [number, number][] = [];
      for (let to = end; to > start; to -= WINDOW_MS) windows.unshift([Math.max(start, to - WINDOW_MS), to]);
      for (const [from, windowEnd] of windows) {
        balance.push(...await listWindow(env, from, windowEnd, true));
        all.push(...await listWindow(env, from, windowEnd, false));
      }
      const latest = latestById(all);
      const txns: NormalizedTxn[] = [];
      for (const t of [...balance, ...outsideBalance(balance, latest, start)]) {
        const info = t.transaction_info;
        if (!info?.transaction_id) continue;
        const amount = Number(info.transaction_amount?.value);
        if (!Number.isFinite(amount) || !info.transaction_initiation_date) continue;
        const externalId = info.transaction_id.toUpperCase();
        txns.push({
          source: 'paypal',
          externalId,
          accountExternalId: 'primary',
          postedAt: new Date(info.transaction_initiation_date),
          amount,
          currency: (info.transaction_amount?.currency_code ?? 'USD').toUpperCase(),
          counterparty: counterpartyOf(t),
          description: info.transaction_subject ?? info.transaction_note ?? null,
          paypalTxnId: externalId,
          category: paypalTxnCategory(info.transaction_event_code),
          settleStatus: paypalSettleStatus(currentStatus(t, latest)),
          raw: t,
        });
      }
      return { accounts: [{ externalId: 'primary', name: 'PayPal' }], txns };
    },
    fetchDisputes: (known) => fetchDisputes(env, known),
  };
}
