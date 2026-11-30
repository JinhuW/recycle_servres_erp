// The redditapis.com monitor management API: the client, and the pure helpers
// that turn a subreddit list into the monitor's filter. The api's vendor sync
// (loops/vendorSync.ts) and the ops script (scripts/redditapis-monitor.ts)
// both use it.
//
// Vendor reference: https://docs.redditapis.com/docs/monitoring/endpoints and
// the request schemas in https://docs.redditapis.com/openapi.json.

const API_BASE = 'https://api.redditapis.com/api/reddit/monitor';
/** The management API answers in a second or two; a hung call must not hold the sync's lease. */
const REQUEST_TIMEOUT_MS = 15_000;

/** The vendor caps one monitor at 50 subreddits (filter_spec.subreddit). */
export const MAX_SUBREDDITS_PER_MONITOR = 50;

/**
 * Normalises subreddit names the way the vendor does (drops a leading `r/` or
 * `/r/`, trims) and removes case-insensitive duplicates, keeping the first
 * spelling. Empty entries are dropped.
 */
export function normalizeSubreddits(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.trim().replace(/^\/?r\//i, '').replace(/\/+$/, '');
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/** The vendor's monitor filter: every new post in the given subreddits. */
export interface FilterSpec {
  subreddit: string[];
  kind: 'post';
  [key: string]: unknown;
}

/**
 * Builds the filter_spec for "every new post in these subreddits": anchored by
 * `subreddit`, `kind: "post"`, and no keyword fields, so nothing is filtered
 * out on the vendor side (the tracker's own LLM does the judging).
 */
export function buildFilterSpec(subreddits: readonly string[]): FilterSpec {
  const names = normalizeSubreddits(subreddits);
  if (names.length === 0) {
    throw new UsageError('No subreddits to monitor: the list is empty.');
  }
  if (names.length > MAX_SUBREDDITS_PER_MONITOR) {
    throw new UsageError(
      `${names.length} subreddits, but one monitor holds at most ` +
        `${MAX_SUBREDDITS_PER_MONITOR}. Disable some, or split them across monitors by hand.`,
    );
  }
  return {subreddit: names, kind: 'post'};
}

/**
 * Applies a new subreddit list to an existing filter_spec, keeping every other
 * field the monitor already has. `stream_since` is vendor-owned ("anything you
 * send is replaced"), so it is left out of the update.
 */
export function withSubreddits(
  existing: Record<string, unknown> | undefined,
  subreddits: readonly string[],
): Record<string, unknown> {
  const base = buildFilterSpec(subreddits);
  const rest: Record<string, unknown> = {...(existing ?? {})};
  delete rest['stream_since'];
  return {...rest, subreddit: base.subreddit};
}

/** Case-insensitive difference between the current and the wanted lists. */
export function diffSubreddits(
  current: readonly string[],
  wanted: readonly string[],
): {added: string[]; removed: string[]} {
  const cur = new Set(current.map((s) => s.toLowerCase()));
  const want = new Set(wanted.map((s) => s.toLowerCase()));
  return {
    added: wanted.filter((s) => !cur.has(s.toLowerCase())),
    removed: current.filter((s) => !want.has(s.toLowerCase())),
  };
}

/** Reads `subreddit` from a monitor's filter_spec as a string list. */
export function monitorSubreddits(monitor: Record<string, unknown>): string[] {
  const spec = asRecord(monitor['filter_spec']);
  const subs = spec['subreddit'];
  return Array.isArray(subs) ? subs.filter((s): s is string => typeof s === 'string') : [];
}

/** Treats anything that is not a plain object as an empty record. */
export function asRecord(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

/** Returns `body[key]` as an array of records (missing or wrong type → []). */
export function recordList(body: unknown, key: string): Array<Record<string, unknown>> {
  const v = asRecord(body)[key];
  return Array.isArray(v) ? v.map(asRecord) : [];
}

/** A bad command line; printed without a stack trace. */
export class UsageError extends Error {}

/** A non-2xx answer from the vendor, carrying its JSON (or text) body. */
export class VendorError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`${method} ${path} → HTTP ${status}`);
  }
}

/**
 * For a 503 `capacity_temporarily_unavailable` whose `detail.limit` is
 * `new_subreddits` (the vendor's service-wide cap on subreddits nobody watches
 * yet), returns the vendor's `detail.message`; otherwise undefined.
 */
export function newSubredditCapacityMessage(
  status: number,
  body: unknown,
): {message: string} | undefined {
  if (status !== 503) return undefined;
  const top = asRecord(body);
  const nested = asRecord(top['error']);
  // The live vendor sends the code as a top-level `error` string, e.g.
  // {"error":"capacity_temporarily_unavailable","detail":{"limit":"new_subreddits",...}}
  // (seen 2026-11-18); `code` and a nested object are kept for other shapes.
  const code = top['code']
    ?? (typeof top['error'] === 'string' ? top['error'] : nested['code']);
  const detail = asRecord(top['detail'] ?? nested['detail']);
  if (code !== 'capacity_temporarily_unavailable' || detail['limit'] !== 'new_subreddits') {
    return undefined;
  }
  return {message: typeof detail['message'] === 'string' ? detail['message'] : ''};
}

/** True for the vendor's 503 new-subreddit capacity refusal. */
export function isNewSubredditCapacityError(e: unknown): e is VendorError {
  return e instanceof VendorError && newSubredditCapacityMessage(e.status, e.body) !== undefined;
}

export class RedditApisClient {
  constructor(private readonly key: string) {}

  get(path: string, query: Record<string, string> = {}): Promise<unknown> {
    const qs = new URLSearchParams(query).toString();
    return this.request('GET', qs ? `${path}?${qs}` : path);
  }

  post(path: string, body: Record<string, unknown>): Promise<unknown> {
    return this.request('POST', path, body);
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await fetch(`${API_BASE}/${path}`, {
      method,
      headers: {
        'Authorization': `Bearer ${this.key}`,
        ...(body === undefined ? {} : {'Content-Type': 'application/json'}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // Non-JSON body (proxy error page); keep the text.
    }
    if (!res.ok) throw new VendorError(method, `/api/reddit/monitor/${path}`, res.status, parsed);
    return parsed;
  }
}
