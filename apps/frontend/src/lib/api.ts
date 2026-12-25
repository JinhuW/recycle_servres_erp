// Tiny fetch wrapper with cookie-based auth. The backend sets httpOnly
// `at`/`rt` cookies on login/refresh/logout; we never see tokens in JS.
// Every state-changing request carries the `X-Requested-By` CSRF header and
// `credentials: 'include'`. The Vite dev proxy forwards /api/* to the backend
// on :8787 (see vite.config.ts); in prod Caddy proxies /api/* to the backend.
// Either way paths stay relative (same-origin), so cookies ride along.

import type { OrderSummary } from './types';
import type { AfterSalesStatus, AfterSalesResolution } from '@recycle-erp/shared';

const CSRF_HEADER = 'X-Requested-By';
const CSRF_VALUE = 'recycle-erp';

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

// Counted here because this is where the requests are. lib/timing.ts reads them
// at report time; the dependency runs that way only, so the two modules do not
// form a cycle. `refreshes` is the number the 60-minute access token was meant
// to drive toward zero — it is the 401 -> refresh -> retry an expired cookie
// forces before the app can paint.
let apiCalls = 0;
let refreshes = 0;

export function loadCallCounts(): { apiCalls: number; refreshes: number } {
  return { apiCalls, refreshes };
}

// `status` alone can't say what broke. The dialog these end up in only ever had
// a message, so a failure read as "Something went wrong" with nothing to grep.
// `requestId` is the backend's own X-Request-Id for the failed call — it joins
// straight to that request's line in the server log.
export interface ApiErrorMeta {
  path?: string;
  method?: string;
  requestId?: string;
}

export class ApiError extends Error {
  path?: string;
  method?: string;
  requestId?: string;
  // The decoded response body, for the few endpoints whose 4xx carries more
  // than a message — a `code` and the records the caller has to decide about.
  body?: unknown;
  // This call was refused because the member's access was edited, and the edit
  // closed the page they were on: the app has moved them off it.
  pageLost = false;

  constructor(public status: number, message: string, meta?: ApiErrorMeta, body?: unknown) {
    super(message);
    this.path = meta?.path;
    this.method = meta?.method;
    this.requestId = meta?.requestId;
    this.body = body;
  }
}

// Set on every response and CORS-exposed by the backend for exactly this.
const reqId = (res: Response): string | undefined =>
  res.headers.get('X-Request-Id') ?? undefined;

// Single-flight refresh: while a refresh is in flight, concurrent 401s await
// the same promise instead of stampeding the refresh endpoint.
let refreshing: Promise<boolean> | null = null;

// The refresh token rotates, and presenting a rotated-out one revokes the whole
// family. Two tabs whose access cookie expired together each refreshed, so the
// second presented the token the first had just replaced and signed the user
// out of every tab. Refreshes are therefore serialised across tabs with a Web
// Lock, and a tab that gets the lock after another tab refreshed (later than
// its own request went out) just retries: the cookie it shares is fresh.
const REFRESHED_AT_KEY = 'erp.auth.refreshedAt';
function readRefreshedAt(): number {
  try { return Number(localStorage.getItem(REFRESHED_AT_KEY)) || 0; } catch { return 0; }
}
function markRefreshed(): void {
  try { localStorage.setItem(REFRESHED_AT_KEY, String(Date.now())); } catch { /* private mode */ }
}

// The mirror of the `auth:unauthorized` below. A silent mid-session refresh
// never reaches AuthProvider's setUser, so without this a telemetry report that
// 401ed against the expired cookie would wait for a session signal that only a
// fresh login could ever send.
function announceSession(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('auth:established'));
}

async function refreshNow(requestedAt: number): Promise<boolean> {
  if (readRefreshedAt() > requestedAt) {
    announceSession();
    return true;
  }
  try {
    refreshes++;
    const res = await fetch('/api/auth/refresh', {
      method: 'POST',
      credentials: 'include',
      headers: { [CSRF_HEADER]: CSRF_VALUE },
    });
    if (res.ok) {
      markRefreshed();
      announceSession();
    }
    return res.ok;
  } catch {
    return false;
  }
}

async function tryRefresh(requestedAt: number): Promise<boolean> {
  if (!refreshing) {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    const run = () => refreshNow(requestedAt);
    // locks.request resolves with the callback's own result, so the inner
    // promise is already flattened; the lib typing says otherwise.
    refreshing = (locks ? locks.request('erp-auth-refresh', run) as unknown as Promise<boolean> : run())
      .finally(() => {
        refreshing = null;
      });
  }
  return refreshing;
}

// A refusal is how an open tab learns its member's role was edited, so one
// asks what they hold now; so does coming back to the window, which is how an
// access given to them shows. The answer is AuthProvider's to apply: it owns
// the user, and imports this module. Every call of a lost page refuses at
// once, and some refusals are ordinary, hence the spacing.
const REREAD_GAP_MS = 10_000;

export type AccessAnswer = {
  /** Whether it takes away something they hold. */
  takesAway: boolean;
  /** Takes it up, and says whether that closes the page they are on. */
  apply: () => boolean;
};
let askAccess: (() => Promise<AccessAnswer>) | null = null;
let askedAt = -Infinity;
let asking: Promise<void> | null = null;
let answer: AccessAnswer | null = null;
let pageLostAt = -Infinity;

/** `ask` re-reads /api/me and answers with what it would change. */
export function onAccessCheck(ask: () => Promise<AccessAnswer>): () => void {
  askAccess = ask;
  return () => { if (askAccess === ask) { askAccess = null; answer = null; } };
}

async function readAccess(): Promise<void> {
  if (!asking && askAccess && Date.now() - askedAt >= REREAD_GAP_MS) {
    askedAt = Date.now();
    asking = askAccess()
      // One that can't be read changes nothing; the next call tells them why.
      .then(a => { answer = a; }, () => {})
      .finally(() => { asking = null; });
  }
  await asking;
}

function applyAnswer(): void {
  if (answer?.apply()) pageLostAt = Date.now();
  answer = null;
}

/**
 * Takes up an access given meanwhile. One taken away waits for a refused call:
 * nothing has gone wrong yet, and moving them off a page unasked would drop
 * whatever they had typed there.
 */
export async function checkAccess(): Promise<void> {
  await readAccess();
  if (answer && !answer.takesAway) applyAnswer();
}

// The thrown error for a refused call, once it is known whether the access
// behind it has changed. Only the bare refusal counts: one that gives its own
// reason is about the record, and has to be read.
async function refusal(err: ApiError, requestedAt: number): Promise<ApiError> {
  const code = (err.body as { error?: unknown } | null | undefined)?.error;
  if (err.status !== 403 || code !== 'Forbidden' || err.path === '/api/me') return err;
  await readAccess();
  applyAnswer();
  // A call already under way when the change was noticed was refused by it too.
  err.pageLost = requestedAt <= pageLostAt;
  return err;
}

// A 401 from login means "wrong password" and from refresh means "no session"
// — neither is an expired access cookie. Running the refresh-and-retry path on
// them fires a pointless refresh POST and an `auth:unauthorized` that wipes the
// lookup/workspace caches on every mistyped password.
function isSessionEndpoint(path: string): boolean {
  return path.includes('/api/auth/refresh') || path.includes('/api/auth/login');
}

// `rawType` sends a Blob as the body itself, for endpoints that take one file
// with its own Content-Type rather than a form.
// `quiet` leaves a 401 to the caller: a check nobody asked for must not be what
// signs them out.
type BodyOpts = { isForm?: boolean; rawType?: string; quiet?: boolean };

async function doFetch(method: string, path: string, opts: BodyOpts, body?: unknown): Promise<Response> {
  apiCalls++;
  const headers: Record<string, string> = { [CSRF_HEADER]: CSRF_VALUE };

  let payload: BodyInit | undefined;
  if (body !== undefined) {
    if (opts.isForm) {
      payload = body as FormData;
    } else if (opts.rawType !== undefined) {
      headers['Content-Type'] = opts.rawType;
      payload = body as Blob;
    } else {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
  }

  return fetch(path, { method, headers, body: payload, credentials: 'include' });
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  opts: BodyOpts = {},
): Promise<T> {
  const requestedAt = Date.now();
  let res = await doFetch(method, path, opts, body);

  // A 401 on any call other than the session-establishing endpoints means the
  // access cookie expired. Silently refresh once, then retry the original
  // request a single time. The refresh call never recurses into this logic.
  if (res.status === 401 && !isSessionEndpoint(path)) {
    const refreshed = await tryRefresh(requestedAt);
    if (refreshed) {
      res = await doFetch(method, path, opts, body);
    }
    if (res.status === 401 && !opts.quiet && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('auth:unauthorized'));
    }
  }

  const text = await res.text();
  const json = text ? safeJson(text) : null;

  if (!res.ok) {
    throw await refusal(
      new ApiError(res.status, responseReason(json), { path, method, requestId: reqId(res) }, json), requestedAt);
  }
  return json as T;
}

// What the user reads when a call fails. `error` is often a machine code, with
// the sentence in `detail`, and a status code means nothing to the person who
// has to act on it. `status` stays on ApiError for code and the operator's log.
//
// A known `error` (lib/apiErrors.ts) is read in the viewer's language; in
// English the backend's own `detail` sentence, being more specific, still wins.
export function responseReason(json: unknown): string {
  if (json && typeof json === 'object') {
    const { detail, error } = json as { detail?: unknown; error?: unknown };
    const hasDetail = typeof detail === 'string' && !!detail;
    if (typeof error === 'string' && error && typeof window !== 'undefined') {
      const localized = window.__localizeApiError?.(error, hasDetail);
      if (localized) return localized;
    }
    if (hasDetail) return detail as string;
    if (typeof error === 'string' && error) return error;
  }
  return (typeof window !== 'undefined' && window.__genericErrorMessage)
    || 'Something went wrong. Please try again.';
}

export function safeJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

// Prefer the RFC 5987 `filename*=UTF-8''…` parameter (percent-encoded UTF-8) so
// non-ASCII names — Chinese customers — come through intact; the plain
// `filename="…"` is only an ASCII fallback (their CJK chars are '_' there).
export function filenameFromContentDisposition(cd: string | null): string | null {
  if (!cd) return null;
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  if (star) {
    try { return decodeURIComponent(star[1].trim()); } catch { /* malformed — fall back */ }
  }
  const plain = /filename="?([^";]+)"?/.exec(cd);
  return plain ? plain[1].trim() : null;
}

// Binary download (xlsx export, etc.). GET is CSRF-exempt so no header needed;
// we still ride the cookie + the single-flight 401→refresh→retry path. Pulls
// the filename from Content-Disposition, falling back to `fallbackName`.
// A `body` makes it a POST, for inputs too large for a query string.
async function download(path: string, fallbackName: string, body?: unknown): Promise<void> {
  const requestedAt = Date.now();
  const method = body === undefined ? 'GET' : 'POST';
  const send = () => (body === undefined
    ? fetch(path, { method, credentials: 'include' })
    : doFetch(method, path, {}, body));
  let res = await send();
  if (res.status === 401) {
    const refreshed = await tryRefresh(requestedAt);
    if (refreshed) res = await send();
    if (res.status === 401) {
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('auth:unauthorized'));
      throw new ApiError(401, responseReason(null), { path, method, requestId: reqId(res) });
    }
  }
  if (!res.ok) {
    const text = await res.text();
    const json = text ? safeJson(text) : null;
    throw await refusal(
      new ApiError(res.status, responseReason(json), { path, method, requestId: reqId(res) }, json), requestedAt);
  }
  const blob = await res.blob();
  const name = filenameFromContentDisposition(res.headers.get('Content-Disposition'));
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name ?? fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const api = {
  get:    <T,>(path: string)              => request<T>('GET', path),
  getQuiet: <T,>(path: string)            => request<T>('GET', path, undefined, { quiet: true }),
  post:   <T,>(path: string, body: unknown) => request<T>('POST', path, body),
  put:    <T,>(path: string, body: unknown) => request<T>('PUT', path, body),
  patch:  <T,>(path: string, body: unknown) => request<T>('PATCH', path, body),
  delete: <T,>(path: string)              => request<T>('DELETE', path),
  upload: <T,>(path: string, form: FormData) => request<T>('POST', path, form, { isForm: true }),
  uploadRaw: <T,>(path: string, file: Blob) => request<T>('POST', path, file, { rawType: file.type }),
  download,
};

// Raw fetch helper for the OAuth consent screen. The consent endpoint lives
// on `/oauth/*` (not `/api/*`) and is cookie-authed. It returns either a 302
// (browser navigation) or — when the SPA opts in with `Accept: application/json`
// — a JSON `{redirectUri}` body the SPA navigates to itself. `redirect: 'manual'`
// keeps fetch from throwing on the 302 path; cross-origin redirect targets
// can't be followed by fetch anyway (no CORS on the OAuth client).
export async function rawFetch(
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
  // For a report sent as the page goes away: `keepalive` lets the request
  // outlive the document. sendBeacon cannot carry the CSRF header, so it would
  // be dropped by csrfGuard.
  extraInit?: Pick<RequestInit, 'keepalive'>,
): Promise<Response> {
  const headers: Record<string, string> = { [CSRF_HEADER]: CSRF_VALUE, ...(extraHeaders ?? {}) };
  let payload: BodyInit | undefined;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  return fetch(path, {
    method, headers, body: payload,
    credentials: 'include',
    redirect: 'manual',
    ...extraInit,
  });
}

// No category: an empty draft has no lines to derive one from, and each line
// carries its own once they arrive.
export const createDraftOrder = (
  meta?: {
    warehouseId?: string; payment?: OrderSummary['payment']; notes?: string;
    // Manager-only: file the draft for a purchaser (they become the owner).
    onBehalfOfUserId?: string;
  },
) => api.post<{ id: string }>('/api/orders/draft', { ...meta });

// Manager-only: drop a pinned lot price so the PO's total follows its lines
// again. The backend audits it as a total_cost change.
export const followLineTotal = (orderId: string) =>
  api.post<{ ok: true; totalCost: number | null }>(
    `/api/orders/${encodeURIComponent(orderId)}/total-cost/follow-lines`, {});

// Create a PO already carrying its first line(s). The desktop submit form uses
// this so a draft is never written empty — the order is born with content.
//
// No `category` and no `totalCost`: the backend derives both from the lines on
// every write that moves them. A total sent from here would be read as a
// negotiated lot price and pin the column against the lines from then on.
export const createOrder = (body: {
  warehouseId?: string;
  payment?: OrderSummary['payment'];
  paymentMethod?: 'paypal' | 'cash' | null;
  notes?: string | null;
  // Manager-only: the purchaser who owns the order. PATCH accepts the same
  // key to reassign ownership later, up until the order is Done.
  onBehalfOfUserId?: string;
  lines: unknown[];
  // lineIds comes back aligned 1:1 with `lines`, so the caller can attach
  // per-line photos that were buffered while the lines had no id yet, and
  // lineNos with each product's # (absent from an older backend).
}) => api.post<{ id: string; lineIds: string[]; lineNos?: number[] }>('/api/orders', body);

export const deleteOrder = (orderId: string) =>
  api.delete<{ ok: true }>(`/api/orders/${orderId}`);

export const discardTransferOrder = (id: string) =>
  api.delete<{ ok: true; id: string }>(`/api/inventory/transfer-orders/${id}`);

// `lines` names what arrived per line; a line counted short stays in transit
// with the rest, and the order stays Pending until nothing is left moving.
export const receiveTransferOrder = (id: string, lines: Array<{ id: string; qty: number }>) =>
  api.post<{ ok: true; id: string; status: 'Pending' | 'Received' }>(
    `/api/inventory/transfer-orders/${id}/receive`, { lines },
  );

// ── After-sales cases (manager-only) ──
export type { AfterSalesStatus, AfterSalesResolution } from '@recycle-erp/shared';
// A case's amount is in its own currency, which defaults to the sell order's.
export type AfterSalesCurrency = 'USD' | 'CNY';
export type AfterSalesRow = {
  id: string; status: AfterSalesStatus; resolution: AfterSalesResolution | null; issue: string;
  amount: number | null; currency: AfterSalesCurrency; createdAt: string; updatedAt: string; closedAt: string | null;
  sellOrder: { id: string; status: string; currency: string };
  customer: { id: string; name: string; short: string | null };
  assignee: { id: string; name: string } | null;
  lineCount: number; qty: number;
};
export type AfterSalesCase = Omit<AfterSalesRow, 'lineCount' | 'qty'> & {
  createdBy: { id: string; name: string } | null;
  lines: { id: string; sellOrderLineId: string | null; label: string; partNumber: string | null; qty: number; unitPrice: number }[];
  events: {
    id: string; kind: 'created' | 'status' | 'edited' | 'note'; from: string | null; to: string | null;
    note: string | null; detail: { changes?: Record<string, { from: unknown; to: unknown }> }; at: string;
    actor: { id: string; name: string } | null;
  }[];
  allowedTo: AfterSalesStatus[];
};
export type AfterSalesOrderCase = {
  id: string; status: AfterSalesStatus; resolution: AfterSalesResolution | null; amount: number | null;
  currency: AfterSalesCurrency; issue: string; createdAt: string; closedAt: string | null;
};
// A backend from before the currency column sends none; every case then was USD.
const caseCurrency = <T extends { currency: AfterSalesCurrency }>(r: T): T => ({ ...r, currency: r.currency ?? 'USD' });
export const listAfterSalesCases = (query: string) =>
  api.get<{ rows: AfterSalesRow[]; nextCursor: string | null }>('/api/after-sales' + (query ? '?' + query : ''))
    .then(b => ({ ...b, rows: b.rows.map(caseCurrency) }));
export const afterSalesSummary = () =>
  api.get<{ byStatus: Record<string, { count: number; amount: number }> }>('/api/after-sales/summary');
export const getAfterSalesCase = (id: string) =>
  api.get<{ case: AfterSalesCase }>(`/api/after-sales/${encodeURIComponent(id)}`)
    .then(b => ({ case: caseCurrency(b.case) }));
export const createAfterSalesCase = (body: {
  sellOrderId: string; issue: string; lines: { sellOrderLineId: string; qty: number }[];
  resolution?: AfterSalesResolution | null; amount?: number | null; currency?: AfterSalesCurrency;
  assigneeId?: string | null;
}) => api.post<{ id: string }>('/api/after-sales', body);
export const patchAfterSalesCase = (id: string, body: {
  issue?: string; resolution?: AfterSalesResolution | null; amount?: number | null; currency?: AfterSalesCurrency;
  assigneeId?: string | null;
}) => api.patch<{ ok: true }>(`/api/after-sales/${encodeURIComponent(id)}`, body);
export const setAfterSalesStatus = (id: string, to: AfterSalesStatus, note?: string) =>
  api.post<{ ok: true; status: AfterSalesStatus }>(`/api/after-sales/${encodeURIComponent(id)}/status`, { to, note });
export const addAfterSalesNote = (id: string, note: string) =>
  api.post<{ ok: true }>(`/api/after-sales/${encodeURIComponent(id)}/notes`, { note });
export const afterSalesForOrder = (sellOrderId: string) =>
  api.get<{ cases: AfterSalesOrderCase[] }>(`/api/after-sales/by-order/${encodeURIComponent(sellOrderId)}`)
    .then(b => ({ cases: b.cases.map(caseCurrency) }));

// ── eBay desk ──────────────────────────────────────────────────────────────
// Listings carry product identity only: no cost, supplier or purchaser.

export type EbayListingStatus = 'Queued' | 'Listed' | 'Sold' | 'Ended';
export type EbayEndReason = 'no_buyer' | 'damaged' | 'sold_elsewhere' | 'other' | 'cancelled';
export type EbayCounts = Record<EbayListingStatus | 'ToConfirm', number>;
export type EbayPerson = { id: string; name: string | null };
export type EbaySibling = {
  id: string; listingNo: string; spec: string | null; status: EbayListingStatus; qty: number; remaining: number;
};
export type EbayLotStock = { onHand: number; heldForEbay: number; heldForSellOrders: number; sellable: number };
export type EbayListing = {
  id: string; listingNo: string; status: EbayListingStatus;
  qty: number; soldQty: number; remaining: number; listPrice: number;
  title: string | null; spec: string | null; condition: string | null; notes: string | null;
  ebay: { sku: string; offerId: string | null; itemId: string | null; url: string | null };
  endReason: EbayEndReason | null; endNote: string | null; detectedSales: number;
  createdAt: string; updatedAt: string; listedAt: string | null; endedAt: string | null; soldOutAt: string | null;
  daysListed: number | null; daysWaiting: number | null;
  createdBy: EbayPerson | null;
  product: {
    category: string; label: string | null; subLabel: string | null; partNumber: string | null;
    brand: string | null; capacity: string | null; condition: string | null;
  } | null;
  warehouse: { id: string; short: string | null } | null;
  photos: { id: string; url: string }[];
  lot: { inventoryId: string; orderId: string; productNo: number; otherListings: EbaySibling[] } | null;
};
export type EbaySale = {
  id: string; listingId: string; qty: number; unitPrice: number; fees: number | null;
  ebayOrderId: string | null; ebayLineItemId: string | null; buyer: string | null; soldAt: string;
  status: 'Detected' | 'Confirmed' | 'Dismissed'; sellOrderId: string | null; confirmedAt: string | null;
  confirmedBy: EbayPerson | null; createdAt: string;
  /** When the eBay sync saw the buyer's order cancelled; such a sale can't be restored. */
  ebayCancelledAt: string | null;
};
export type EbayEvent = {
  id: string;
  kind: 'created' | 'edited' | 'listed' | 'sale_detected' | 'sale_confirmed' | 'sale_dismissed' | 'sold' | 'ended';
  from: string | null; to: string | null; note: string | null; detail: Record<string, unknown>;
  at: string; actor: EbayPerson | null;
};
export type EbayListingDetail = Omit<EbayListing, 'lot'> & {
  lot: (NonNullable<EbayListing['lot']> & { stock: EbayLotStock | null }) | null;
  sales: EbaySale[];
  events: EbayEvent[];
  allowedTo: EbayListingStatus[];
};
export type EbaySaleWithListing = EbaySale & {
  listing: { id: string; status: EbayListingStatus; title: string | null; spec: string | null; remaining: number };
  /** A sale recorded by hand that this reported one looks like a copy of. */
  possibleDuplicateOf: { saleId: string; sellOrderId: string | null } | null;
  /** On a dismissed sale: why. `via: 'sync'` is eBay's cancellation, which can't be restored. */
  dismissedReason: { note: string | null; via: string | null } | null;
};
export type EbaySaleOutcome = {
  ok: true; saleId: string; sellOrderId: string; listingStatus: EbayListingStatus; remaining: number;
};
/** One listing part: what the Send to eBay and Split dialogs post per row. */
export type EbayPartInput = { qty: number; listPrice: number; spec: string | null };
/** A lot's listing on the Inventory pages: its chip, or a row of the lot's "On eBay" card. */
export type EbayLink = {
  listingId: string; listingNo: string; spec: string | null; status: EbayListingStatus; remaining: number;
  ebayItemId: string | null; ebayUrl: string | null;
};
export type LotEbayListing = {
  id: string; listingNo: string; status: EbayListingStatus; qty: number; remaining: number; listPrice: number;
  spec: string | null; title: string | null; ebayItemId: string | null; ebayUrl: string | null;
  createdAt: string; active: boolean;
};

const ebayPath = (id: string) => `/api/ebay/listings/${encodeURIComponent(id)}`;
export const listEbayListings = (query: string) =>
  api.get<{ rows: EbayListing[]; counts: EbayCounts; nextCursor: string | null }>(
    '/api/ebay/listings' + (query ? '?' + query : ''));
export const getEbayListing = (id: string) => api.get<{ listing: EbayListingDetail }>(ebayPath(id));
export const listEbaySales = (status: EbaySale['status'], limit = 200) =>
  api.get<{ sales: EbaySaleWithListing[] }>(`/api/ebay/sales?status=${status}&limit=${limit}`);
export const createEbayListings = (body: { inventoryId: string; note?: string | null; listings: EbayPartInput[] }) =>
  api.post<{ ids: string[] }>('/api/ebay/listings', body);
export const splitEbayListing = (id: string, parts: EbayPartInput[]) =>
  api.post<{ id: string; newIds: string[] }>(ebayPath(id) + '/split', { parts });
export const patchEbayListing = (id: string, body: {
  title?: string | null; spec?: string | null; condition?: string | null; notes?: string | null;
  listPrice?: number; ebayItemId?: string; ebayUrl?: string;
}) => api.patch<{ ok: true; status: EbayListingStatus }>(ebayPath(id), body);
/** Whether Publish can reach eBay, and the fee rate recent sales paid; any eBay desk user may read it. */
export type EbayDesk = {
  publish: { ready: boolean; reason: 'not_configured' | 'no_key' | 'not_connected' | 'token_unreadable' | null };
  fees: { rate: number; sales: number } | null;
};
export const loadEbayDesk = () => api.get<EbayDesk>('/api/ebay/desk');
export const publishEbayListing = (id: string) =>
  api.post<{ ok: true; status: 'Listed'; offerId: string; itemId: string; url: string; reusedOffer: boolean }>(
    ebayPath(id) + '/publish', {});
export const endEbayListing = (id: string, reason: EbayEndReason, note?: string, forceLocal = false) =>
  api.post<{ ok: true; status: 'Ended'; returnedQty: number }>(ebayPath(id) + '/end', { reason, note, forceLocal });
export const recordEbaySale = (id: string, body: { qty: number; unitPrice: number; ebayOrderId: string }) =>
  api.post<EbaySaleOutcome>(ebayPath(id) + '/sales', body);
export const confirmEbaySale = (saleId: string, notDuplicate = false) =>
  api.post<EbaySaleOutcome>(`/api/ebay/sales/${encodeURIComponent(saleId)}/confirm`, { notDuplicate });
export const dismissEbaySale = (saleId: string, opts: { note?: string; sameAs?: string } = {}) =>
  api.post<{ ok: true }>(`/api/ebay/sales/${encodeURIComponent(saleId)}/dismiss`, opts);
export const restoreEbaySale = (saleId: string) =>
  api.post<{ ok: true }>(`/api/ebay/sales/${encodeURIComponent(saleId)}/restore`, {});
export const lotEbayListings = (inventoryId: string) =>
  api.get<{ items: LotEbayListing[] }>(`/api/inventory/${encodeURIComponent(inventoryId)}/ebay-listings`);

// `removeFromSellOrders` is the user's answer to the 409 the first call
// returns when the goods sit on open sell orders (see lib/archiveConflict.ts).
export const archiveOrder = (orderId: string, opts: { removeFromSellOrders?: boolean } = {}) =>
  api.post<{ ok: true }>(`/api/orders/${orderId}/archive`, opts);

export const unarchiveOrder = (orderId: string) =>
  api.post<{ ok: true }>(`/api/orders/${orderId}/unarchive`, {});

export const archiveSellOrder = (id: string) =>
  api.post<{ ok: true }>(`/api/sell-orders/${id}/archive`, {});

export const unarchiveSellOrder = (id: string) =>
  api.post<{ ok: true }>(`/api/sell-orders/${id}/unarchive`, {});
