import { Hono } from 'hono';
import type { ContentfulStatusCode, StatusCode } from 'hono/utils/http-status';
import { authMiddleware } from '../auth';
import { AnswerCache, type Answer } from '../lib/coordinatorCache';
import { log } from '../lib/log';
import { allowedAppOrigin } from '../lib/origins';
import { requireManager } from '../lib/role';
import type { Env, User } from '../types';

// ─── Facebook worker control-plane proxy ──────────────────────────────────────
// Manager-only pass-through to the coordinator API, so its bearer token never
// reaches the browser. Explicit allowlist rather than a catch-all: the
// coordinator also exposes worker lifecycle and account endpoints this UI has
// no business calling. Self-applies authMiddleware (tracker pattern), so
// index.ts mounts it with a single app.route().

const TIMEOUT_MS = 10_000;
// A checkpoint screenshot is a full browser-window PNG the coordinator may be
// capturing on demand, so it gets a longer budget than the JSON calls.
const SCREENSHOT_TIMEOUT_MS = 20_000;

const NOT_CONFIGURED =
  'The worker control plane is not configured — set COORDINATOR_API_URL and COORDINATOR_API_TOKEN';
export const UNREACHABLE = 'The worker control plane is unreachable';

const coordinator = new Hono<{ Bindings: Env; Variables: { user: User } }>()
  .use('*', authMiddleware)
  .use('*', requireManager);

export function upstream(env: Env): { base: string; headers: Record<string, string> } | null {
  const base = env.COORDINATOR_API_URL?.trim().replace(/\/+$/, '');
  // Trimmed because a pasted secret often ends in a newline: fetch strips it
  // from a header value, but the VNC bridge's socket refuses the whole header.
  const token = env.COORDINATOR_API_TOKEN?.trim();
  if (!base || !token) return null;
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  // The facade's tunnel hostname sits behind Cloudflare Access; the service
  // token gets this request past the edge, the bearer token past the facade.
  const accessId = env.COORDINATOR_ACCESS_CLIENT_ID?.trim();
  const accessSecret = env.COORDINATOR_ACCESS_CLIENT_SECRET?.trim();
  if (accessId && accessSecret) {
    headers['CF-Access-Client-Id'] = accessId;
    headers['CF-Access-Client-Secret'] = accessSecret;
  }
  return { base, headers };
}

// The facade refusing *our* credentials (a stale COORDINATOR_API_TOKEN, an
// Access service token that was rotated) must never reach the browser as a
// 401/403: the SPA reads a 401 from any /api route as "your session expired",
// refreshes, retries, and on a second 401 signs the manager out. It is a
// misconfiguration on this side, so it goes out as a 502 that names the fix.
const UPSTREAM_AUTH_REFUSED =
  'The fleet console refused the ERP’s credentials — check COORDINATOR_API_TOKEN (and the Access service token)';
const REFUSAL_DETAIL_MAX = 200;
// What the facade's own bearer check says. Any other 401 it answers with is
// the coordinator behind it refusing the *facade's* token, relayed verbatim —
// pointing the operator at COORDINATOR_API_TOKEN then would send them to
// reset a token that is fine.
const FACADE_AUTH_DETAILS = new Set(['Missing bearer token', 'Invalid bearer token']);

function upstreamWhy(body: { detail?: unknown; error?: unknown } | null): string | null {
  return typeof body?.detail === 'string' ? body.detail
    : typeof body?.error === 'string' ? body.error
    : null;
}

/**
 * What to tell the manager when the facade answers 401/403; null for any
 * other status, whose body is left unread for the caller. A 401 or 403 that
 * comes bare, as Cloudflare Access's HTML page, or as the facade's own bearer
 * check is our credentials. A 403 the facade explains in JSON means it
 * declined this request, and a 401 it explains otherwise is relayed from the
 * coordinator; either way their own words are the useful part.
 */
export async function refusalMessage(res: Response): Promise<string | null> {
  if (res.status !== 401 && res.status !== 403) return null;
  // Parsed whatever the Content-Type says; an HTML page simply fails to parse.
  let why: string | null;
  try {
    why = upstreamWhy(JSON.parse(await res.text()) as { detail?: unknown; error?: unknown } | null);
  } catch {
    return UPSTREAM_AUTH_REFUSED;
  }
  if (!why || FACADE_AUTH_DETAILS.has(why)) return UPSTREAM_AUTH_REFUSED;
  if (res.status === 401) {
    return `The fleet console’s coordinator refused its token — check RS_COORDINATOR_ADMIN_TOKEN on the console: ${why.slice(0, REFUSAL_DETAIL_MAX)}`;
  }
  return `The fleet console refused this request: ${why.slice(0, REFUSAL_DETAIL_MAX)}`;
}

// The facade and coordinator are FastAPI, whose errors read {detail}; the
// SPA shows only `error`, so without this a 404/409 reads as 'HTTP 409'.
function withError(payload: unknown): unknown {
  if (payload && typeof payload === 'object' && !('error' in payload)) {
    const why = upstreamWhy(payload as { detail?: unknown });
    if (why) return { ...payload, error: why };
  }
  return payload;
}

function upstreamRefused(
  c: { json: (body: unknown, status?: number) => Response }, status: number, path: string, message: string,
): Response {
  log.warn('coordinator upstream refused the request', { module: 'coordinator', upstreamStatus: status, upstreamPath: path });
  return c.json({ error: message }, 502);
}

// Statuses a Response may not carry a body on; building one with a body throws.
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

type ProxyContext = {
  env: Env;
  json: (body: unknown, status?: number) => Response;
  body: (data: null, status: StatusCode) => Response;
  header: (name: string, value: string) => void;
};

/** One facade call, reduced to what the browser is answered with. */
async function relay(env: Env, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<Answer> {
  const up = upstream(env);
  if (!up) return { status: 501, payload: { error: NOT_CONFIGURED } };

  const headers: Record<string, string> = { ...up.headers };
  const init: RequestInit = { method, headers, signal: AbortSignal.timeout(TIMEOUT_MS) };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let res: Response;
  try {
    res = await fetch(up.base + path, init);
  } catch {
    return { status: 502, payload: { error: UNREACHABLE } };
  }

  const refused = await refusalMessage(res);
  if (refused) {
    log.warn('coordinator upstream refused the request', { module: 'coordinator', upstreamStatus: res.status, upstreamPath: path });
    return { status: 502, payload: { error: refused } };
  }
  if (NULL_BODY_STATUSES.has(res.status)) return { status: res.status, payload: undefined };
  // Pass the upstream body and status through verbatim: the coordinator's 4xx
  // bodies carry actionable messages the UI shows as-is.
  const payload = await res.json().catch(() => ({ error: `coordinator returned ${res.status}` }));
  return { status: res.status, payload: withError(payload) };
}

function answer(c: ProxyContext, a: Answer): Response {
  if (a.payload === undefined) return c.body(null, a.status as StatusCode);
  return c.json(a.payload, a.status as ContentfulStatusCode);
}

const FRESH_MS = 15_000;
const STALE_MS = 5 * 60_000;

// Every manager with the Fleet page open polls these, and the console
// rebuilds each answer from scratch, so they are shared across viewers.
export const coordinatorCache = new AnswerCache({
  freshMs: FRESH_MS,
  staleMs: STALE_MS,
  onRefreshFailed: (key, status) =>
    log.warn('coordinator cache refresh failed; serving the last good answer', { module: 'coordinator', key, upstreamStatus: status }),
});

async function cachedGet(c: ProxyContext, path: string): Promise<Response> {
  const up = upstream(c.env);
  if (!up) return answer(c, await relay(c.env, 'GET', path));
  const got = await coordinatorCache.get(up.base + path, () => relay(c.env, 'GET', path));
  c.header('X-Cache', got.cache);
  c.header('Age', String(got.ageS));
  return answer(c, got);
}

async function forward(
  c: ProxyContext,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: unknown,
): Promise<Response> {
  const a = await relay(c.env, method, path, body);
  // A write can change anything the cached views show (a worker's state, its
  // cities, the queue), so none of them survives it.
  if (method !== 'GET' && a.status >= 200 && a.status < 300) coordinatorCache.clear();
  return answer(c, a);
}

/**
 * One facade call for a route that acts on the answer instead of relaying it:
 * `error` is set, already worded for the manager, unless the facade said 2xx.
 * `status` is what to answer with in that case. A GET's answer is `payload`.
 */
export async function callFacade(
  env: Env, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, timeoutMs = TIMEOUT_MS,
): Promise<{ error: string | null; status: ContentfulStatusCode; payload?: unknown }> {
  const up = upstream(env);
  if (!up) return { error: NOT_CONFIGURED, status: 501 };
  const headers: Record<string, string> = { ...up.headers };
  const init: RequestInit = { method, headers, signal: AbortSignal.timeout(timeoutMs) };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(up.base + path, init);
  } catch {
    return { error: UNREACHABLE, status: 502 };
  }
  const refused = await refusalMessage(res);
  if (refused) {
    log.warn('coordinator upstream refused the request', { module: 'coordinator', upstreamStatus: res.status, upstreamPath: path });
    return { error: refused, status: 502 };
  }
  if (res.ok) {
    if (method !== 'GET') coordinatorCache.clear();
    return { error: null, status: 200, payload: method === 'GET' ? await res.json().catch(() => null) : undefined };
  }
  const payload = await res.json().catch(() => null) as { detail?: unknown; error?: unknown } | null;
  const status = res.status >= 400 && res.status < 600 ? res.status : 502;
  return { error: upstreamWhy(payload) ?? `coordinator returned ${res.status}`, status: status as ContentfulStatusCode };
}

coordinator.get('/workers', (c) => cachedGet(c, '/v1/workers'));

coordinator.get('/stats/reviews', (c) => {
  // Pass the days window through untouched; the facade validates it.
  const query = new URL(c.req.url).search;
  return cachedGet(c, `/v1/stats/reviews${query}`);
});

coordinator.get('/stats/alert-hits', (c) => {
  const query = new URL(c.req.url).search;
  return cachedGet(c, `/v1/stats/alert-hits${query}`);
});

coordinator.get('/filter-prompt', (c) => cachedGet(c, '/v1/config/filter-prompt'));

// The composed fleet view: fleet.toml + master.toml + the live monitor config
// joined to worker health, assembled by the facade so the browser never sees
// a config file. Proxies arrive as env-var names only.
coordinator.get('/fleet', (c) => cachedGet(c, '/v1/fleet'));

// Queue a Facebook re-login for one worker: the coordinator rides a one-shot
// directive back on the worker's next heartbeat, and the worker re-enters its
// username, password and 2FA code from the vault. Moves no credential and
// names no account, which is why the facade lets it through.
coordinator.post('/workers/:id/relogin', (c) =>
  forward(c, 'POST', `/v1/workers/${encodeURIComponent(c.req.param('id'))}/relogin`));

// ── Vault account credentials ───────────────────────────────────────────────
// The "Edit credentials" form: what a worker signs in with when Re-login runs.
// This is the one route here that carries a credential, and it carries it one
// way — the body goes up reduced to the fields below, the answer is the vault's
// presence-flag view (which secrets are stored, never a value), and nothing on
// this side logs the body. A field left out keeps its stored value; an empty
// secret keeps what is stored and a null clears it, as the coordinator reads
// them. The facade's own token can therefore set a login but never read one.
export const ACCOUNT_ID = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/;
const ACCOUNT_FIELDS = ['worker_id', 'fb_username', 'region', 'allow_password_login'] as const;
const ACCOUNT_SECRET_FIELDS = [
  'password', 'totp_secret', 'email', 'email_password', 'imap_host', 'imap_port',
] as const;

coordinator.put('/accounts/:id', async (c) => {
  const id = c.req.param('id');
  if (!ACCOUNT_ID.test(id)) return c.json({ error: 'Not a valid account id' }, 400);
  const raw: unknown = await c.req.json().catch(() => null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return c.json({ error: 'Expected a JSON object' }, 400);
  }
  const given = raw as Record<string, unknown>;
  const body: Record<string, unknown> = {};
  for (const key of ACCOUNT_FIELDS) if (key in given) body[key] = given[key];
  const secrets = given.secrets;
  if (secrets && typeof secrets === 'object' && !Array.isArray(secrets)) {
    const kept: Record<string, string | null> = {};
    for (const key of ACCOUNT_SECRET_FIELDS) {
      const value = (secrets as Record<string, unknown>)[key];
      if (value === null || typeof value === 'string') kept[key] = value;
    }
    body.secrets = kept;
  }
  // Field names only — the audit value is who changed what, never to what.
  log.info('vault account written', {
    module: 'coordinator', accountId: id, fields: Object.keys(body).filter(k => k !== 'secrets'),
    secrets: Object.keys((body.secrets as Record<string, unknown> | undefined) ?? {}),
    by: c.var.user.email,
  });
  return forward(c, 'PUT', `/v1/accounts/${encodeURIComponent(id)}`, body);
});

// ── Search settings ──────────────────────────────────────────────────────────
// The flow card's Edit forms. The facade validates every value and writes
// them into the worker configs; this side only narrows the body to the keys
// that form edits, so a key the facade learns later is a decision made here.
// `updated_by` is the session's, never the client's.
export const SEARCH_SETTING_FIELDS = [
  'start_at', 'date_listed', 'delivery_method', 'max_results', 'search_interval',
  'max_search_interval', 'title_prefilter', 'min_seller_rating', 'exclude_unrated_sellers',
  'rating', 'min_unit_count', 'prompt', 'rating_prompt',
] as const;
const ITEM_SETTING_FIELDS = ['search_phrases', 'keywords', 'antikeywords'] as const;

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

coordinator.put('/settings', async (c) => {
  const raw: unknown = await c.req.json().catch(() => null);
  if (!isObject(raw)) return c.json({ error: 'Expected a JSON object' }, 400);
  const body: Record<string, unknown> = {};
  if (isObject(raw.search)) {
    const search: Record<string, unknown> = {};
    for (const key of SEARCH_SETTING_FIELDS) if (key in raw.search) search[key] = raw.search[key];
    body.search = search;
  }
  if ('ai_model' in raw) body.ai_model = raw.ai_model;
  if (isObject(raw.items)) {
    const items: Record<string, Record<string, unknown>> = {};
    for (const [name, fields] of Object.entries(raw.items)) {
      if (!isObject(fields)) continue;
      items[name] = {};
      for (const key of ITEM_SETTING_FIELDS) if (key in fields) items[name][key] = fields[key];
    }
    body.items = items;
  }
  body.updated_by = c.var.user.name || c.var.user.email;
  log.info('fleet search settings saved', {
    module: 'coordinator', by: c.var.user.email,
    search: Object.keys((body.search as Record<string, unknown> | undefined) ?? {}),
    aiModel: 'ai_model' in body,
    items: Object.keys((body.items as Record<string, unknown> | undefined) ?? {}),
  });
  return forward(c, 'PUT', '/v1/config/settings', body);
});

// ── One worker's cities ──────────────────────────────────────────────────────
// The worker page's Edit cities form. The facade validates the slugs and
// writes them into that worker's config only; each city is narrowed to the
// three fields a config holds.
export const WORKER_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

// One worker's login ledger for the History column on its page: every
// attempt, whichever account it was for. The console leaves the device
// fingerprints out; one older than the route answers 404.
coordinator.get('/workers/:id/logins', (c) => {
  const id = c.req.param('id');
  if (!WORKER_ID.test(id)) return c.json({ error: 'Not a valid worker id' }, 400);
  return forward(c, 'GET', `/v1/logins?worker_id=${encodeURIComponent(id)}&limit=500`);
});
const CITY_FIELDS = ['slug', 'name', 'radius'] as const;

coordinator.put('/workers/:id/cities', async (c) => {
  const id = c.req.param('id');
  if (!WORKER_ID.test(id)) return c.json({ error: 'Not a valid worker id' }, 400);
  const raw: unknown = await c.req.json().catch(() => null);
  if (!isObject(raw) || !Array.isArray(raw.cities)) {
    return c.json({ error: 'Expected an object with a cities list' }, 400);
  }
  const cities = raw.cities.map((city) => {
    if (!isObject(city)) return city;
    const kept: Record<string, unknown> = {};
    for (const key of CITY_FIELDS) if (key in city) kept[key] = city[key];
    return kept;
  });
  log.info('fleet worker cities saved', {
    module: 'coordinator', workerId: id, cities: cities.length, by: c.var.user.email,
  });
  return forward(c, 'PUT', `/v1/workers/${encodeURIComponent(id)}/cities`, {
    cities, updated_by: c.var.user.name || c.var.user.email,
  });
});

// ── The city queue ───────────────────────────────────────────────────────────
// Whether a worker takes its cities from the coordinator's queue or searches
// its own list. The coordinator refuses (409) a worker whose monitor never
// asks the queue, and that message is what the manager reads.
coordinator.put('/workers/:id/queue', async (c) => {
  const id = c.req.param('id');
  if (!WORKER_ID.test(id)) return c.json({ error: 'Not a valid worker id' }, 400);
  const raw: unknown = await c.req.json().catch(() => null);
  if (!isObject(raw) || typeof raw.enrolled !== 'boolean') {
    return c.json({ error: 'Expected {enrolled: true|false}' }, 400);
  }
  log.info('fleet worker queue set', {
    module: 'coordinator', workerId: id, enrolled: raw.enrolled, by: c.var.user.email,
  });
  return forward(c, 'PUT', `/v1/workers/${encodeURIComponent(id)}/queue`, {
    enrolled: raw.enrolled, updated_by: c.var.user.name || c.var.user.email,
  });
});

// Start the city round now instead of at the workers' start times. The GET is
// the confirmation's preview (who starts, who waits, how many cities are due);
// the POST starts it, signed by the session.
coordinator.get('/queue/start', (c) => forward(c, 'GET', '/v1/queue/start'));

coordinator.post('/queue/start', (c) => {
  log.info('fleet city round started by hand', { module: 'coordinator', by: c.var.user.email });
  return forward(c, 'POST', '/v1/queue/start', { updated_by: c.var.user.name || c.var.user.email });
});

// The city log: each city a worker searched, from its handout or start to its
// end, for the worker page (by worker) and the round card (by city). An older
// console answers 404, and the page then shows no log.
const CITY_SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

coordinator.get('/city-log', (c) => {
  const worker = c.req.query('worker');
  const city = c.req.query('city');
  const hours = Number(c.req.query('hours') ?? 24);
  if (worker !== undefined && !WORKER_ID.test(worker)) return c.json({ error: 'Not a valid worker id' }, 400);
  if (city !== undefined && !CITY_SLUG.test(city)) return c.json({ error: 'Not a valid city' }, 400);
  if (!Number.isInteger(hours) || hours < 1 || hours > 72) return c.json({ error: 'hours is 1 to 72' }, 400);
  const params = new URLSearchParams();
  if (worker !== undefined) params.set('worker_id', worker);
  if (city !== undefined) params.set('city', city);
  params.set('hours', String(hours));
  return forward(c, 'GET', `/v1/city-log?${params}`);
});

coordinator.put('/queue/everyone', async (c) => {
  const raw: unknown = await c.req.json().catch(() => null);
  if (!isObject(raw) || typeof raw.enrolled !== 'boolean') {
    return c.json({ error: 'Expected {enrolled: true|false}' }, 400);
  }
  log.info('fleet queue set for every worker', {
    module: 'coordinator', enrolled: raw.enrolled, by: c.var.user.email,
  });
  return forward(c, 'PUT', '/v1/queue/everyone', {
    enrolled: raw.enrolled, updated_by: c.var.user.name || c.var.user.email,
  });
});

// ── How often cities are searched ────────────────────────────────────────────
// The tier settings and pins behind each city's searches a day. The
// coordinator validates the values; this side only narrows the body to the
// keys the Edit cities form sets. No config is rewritten: workers ask for
// their plan before each sweep.
const TIER_SETTING_FIELDS = ['top_pct', 'mid_pct', 'per_day', 'window_days'] as const;

coordinator.get('/city-tiers', (c) => forward(c, 'GET', '/v1/city-tiers'));

coordinator.put('/city-tiers', async (c) => {
  const raw: unknown = await c.req.json().catch(() => null);
  if (!isObject(raw)) return c.json({ error: 'Expected a JSON object' }, 400);
  const body: Record<string, unknown> = {};
  if (isObject(raw.settings)) {
    const settings: Record<string, unknown> = {};
    for (const key of TIER_SETTING_FIELDS) if (key in raw.settings) settings[key] = raw.settings[key];
    body.settings = settings;
  }
  if (isObject(raw.pins)) body.pins = raw.pins;
  if (!('settings' in body) && !('pins' in body)) return c.json({ error: 'Send settings, pins, or both' }, 400);
  body.updated_by = c.var.user.name || c.var.user.email;
  log.info('fleet city tiers saved', {
    module: 'coordinator', by: c.var.user.email,
    settings: Object.keys((body.settings as Record<string, unknown> | undefined) ?? {}),
    pins: body.pins ? Object.keys(body.pins).length : null,
  });
  return forward(c, 'PUT', '/v1/city-tiers', body);
});

// ── Watching a worker's browser ──────────────────────────────────────────────
// The bytes themselves are relayed by vncBridge.ts, which owns the HTTP
// upgrade. Before it accepts a socket it replays the handshake through the
// app to this route, so the proxy-secret gate, the session cookie and the
// manager check all apply exactly as they do to any other request. A 204 is
// the only answer that opens a socket.

// What a worker id may look like: what fleet.toml and RS_WORKER_ID use.
// Anything else never reaches the facade's URL space.
export const VNC_WORKER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

coordinator.get('/vnc/:workerId/ws', (c) => {
  // A plain GET is not a socket; browsers cannot forge an Upgrade header.
  if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') {
    return c.json({ error: 'Expected a WebSocket upgrade' }, 426);
  }
  // CORS never runs for a handshake and the cookie rides on one from any
  // site, so a foreign page must be refused here or it could drive a
  // manager's session into a worker's browser.
  if (!allowedAppOrigin(c.req.header('origin'), c.env.CORS_ALLOWED_ORIGINS)) {
    return c.json({ error: 'Origin not allowed' }, 403);
  }
  if (!VNC_WORKER_ID.test(c.req.param('workerId'))) {
    return c.json({ error: 'Unknown worker' }, 404);
  }
  if (!upstream(c.env)) return c.json({ error: NOT_CONFIGURED }, 501);
  return c.body(null, 204);
});

coordinator.get('/challenges', (c) => {
  // Pass the status filter through untouched; the coordinator validates it.
  const query = new URL(c.req.url).search;
  return cachedGet(c, `/v1/challenges${query}`);
});

coordinator.post('/challenges/:id/resolve', (c) =>
  // `resolved_by` is taken from the session, never from the request body — the
  // audit trail on the control plane has to name the human who actually
  // cleared the checkpoint.
  forward(c, 'POST', `/v1/challenges/${encodeURIComponent(c.req.param('id'))}/resolve`, {
    resolved_by: c.var.user.name || c.var.user.email,
  }));

// The bytes are served from our own origin, so the upstream's type is not
// trusted as-is: an HTML or SVG body relayed under its own type would run as
// script on the ERP's origin. Anything but a raster image downloads instead.
const SCREENSHOT_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

function screenshotType(upstreamType: string | null): string {
  const type = (upstreamType ?? '').split(';')[0].trim().toLowerCase();
  return SCREENSHOT_TYPES.has(type) ? type : 'application/octet-stream';
}

// Image, not JSON: the browser can't send the bearer token, so the <img> src
// points here and the bytes are relayed with the upstream content type.
coordinator.get('/challenges/:id/screenshot', async (c) => {
  const up = upstream(c.env);
  if (!up) return c.json({ error: NOT_CONFIGURED }, 501);

  const path = `/v1/challenges/${encodeURIComponent(c.req.param('id'))}/screenshot`;
  let res: Response;
  try {
    res = await fetch(up.base + path, {
      headers: up.headers,
      signal: AbortSignal.timeout(SCREENSHOT_TIMEOUT_MS),
    });
  } catch {
    return c.json({ error: UNREACHABLE }, 502);
  }

  // Only a 200 carries image bytes; errors come back as JSON.
  const refused = await refusalMessage(res);
  if (refused) return upstreamRefused(c, res.status, path, refused);
  if (!res.ok) {
    const payload = await res.json().catch(() => ({ error: `coordinator returned ${res.status}` }));
    return c.json(withError(payload), res.status as ContentfulStatusCode);
  }

  const bytes = await res.arrayBuffer();
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': screenshotType(res.headers.get('Content-Type')),
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': String(bytes.byteLength),
      // A capture never changes, but the challenge it belongs to disappears
      // once resolved — cache it briefly, and never in a shared cache.
      'Cache-Control': 'private, max-age=60',
    },
  });
});

export default coordinator;
