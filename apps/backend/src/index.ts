// Recycle Servers ERP — Hono backend entrypoint (served by src/server.ts on Node).
// Routes are mounted under /api/*. CORS is open in dev so the Vite SPA on
// :5173 can call us; set CORS_ALLOWED_ORIGINS in prod to lock it down.

import { Hono } from 'hono';
import { r2Configured } from './r2';
import { cors } from 'hono/cors';
import { bodyLimit } from 'hono/body-limit';
import { FB_CHAT_MEDIA_MAX_UPLOAD_BYTES } from '@recycle-erp/shared';

import { UPLOAD_HARD_CAP_BYTES } from './lib/settings';
import { appendErrorRecord, redactSensitivePath, redactSensitiveQuery } from './lib/error-log';
import { log, releaseCommit, releaseVersion, runWithLogContext } from './lib/log';
import { BcryptBusyError } from './lib/bcryptGate';
import { secretMatches } from './lib/secret';
import { allowedAppOrigin } from './lib/origins';

import { describeOcr } from './ai';
import { authMiddleware } from './auth';
import { csrfGuard } from './csrf';
import { describeShipping } from './shipping';
import { describeMail } from './mail';
import { getDb } from './db';
import { readBuildTime } from './lib/version';
import { metricsMiddleware, metricsHandler } from './metrics';
import authRoutes from './routes/auth';
import meRoutes from './routes/me';
import dashboardRoutes from './routes/dashboard';
import homeRoutes from './routes/home';
import ordersRoutes from './routes/orders';
import packagesRoutes from './routes/packages';
import shippoWebhookRoutes from './routes/shippoWebhook';
import marketRoutes from './routes/market';
import scanRoutes from './routes/scan';
import notificationsRoutes from './routes/notifications';
import trackerRoutes from './routes/tracker';
import aiModelsRoutes from './routes/aiModels';
import coordinatorRoutes from './routes/coordinator';
import facebookPoolRoutes from './routes/facebookPool';
import redditLeadsRoutes from './routes/redditLeads';
import fleetRoutes from './routes/fleet';
import wechatMarketRoutes from './routes/wechatMarket';
import fbChatRoutes from './routes/fbChat';
import { fbChatTelegramHealth } from './services/fbChatTelegram';
import bankTxRoutes from './routes/bankTx';
import internalTxRoutes from './routes/internalTx';
import suppliersRoutes from './routes/suppliers';
import warehousesRoutes from './routes/warehouses';
import customersRoutes from './routes/customers';
import sellOrdersRoutes from './routes/sellOrders';
import sellOrderPackRoutes from './routes/sellOrderPack';
import afterSalesRoutes from './routes/afterSales';
import ebayRoutes from './routes/ebay';
import ebayConnectionRoutes from './routes/ebayConnection';
import actionsRoutes from './routes/actions';
import accountingRoutes from './routes/accounting';
import inventoryRoutes from './routes/inventory';
import membersRoutes from './routes/members';
import rolesRoutes from './routes/roles';
import lookupsRoutes from './routes/lookups';
import categoriesRoutes from './routes/categories';
import itemTypesRoutes from './routes/itemTypes';
import workspaceRoutes from './routes/workspace';
import { fxRates as fxRatesRoutes } from './routes/fxRates';
import publicFormsRoutes from './routes/publicForms';
import webSubmissionsRoutes from './routes/webSubmissions';
import publicCatalogRoutes from './routes/publicCatalog';
import catalogLinkRoutes from './routes/catalogLink';
import activityRoutes from './routes/activity';
import clientErrorRoutes from './routes/clientErrors';
import clientTimingRoutes from './routes/clientTimings';
import wellKnown, { oauth as oauthRoutes, oauthAdmin } from './oauth/server';
import { handleMcp } from './mcp/server';
import { setBridgeApp } from './mcp/bridge';
import { bearerGuard } from './oauth/guard';
import type { Env, User } from './types';

const app = new Hono<{ Bindings: Env; Variables: { user: User; requestId: string } }>();

// ── Request ID ───────────────────────────────────────────────────────────────
// Attach a per-request UUID so every log line and error can be correlated.
// Returned in X-Request-Id so clients can surface it in bug reports.
//
// Everything downstream runs inside the log context, so any log.* call in a
// route — or in a .catch() that route registers and never awaits — carries this
// id without being handed anything. Must stay the OUTERMOST middleware: the
// request-log middleware below has to run inside the store.
app.use('*', (c, next) => {
  const id = crypto.randomUUID();
  c.set('requestId', id);
  c.header('X-Request-Id', id);
  return runWithLogContext({ requestId: id }, () => next());
});

// One structured line per completed request. requestId (and userId, once auth
// runs) arrive from the log context opened above. The path is redacted the same
// way the error sink redacts it — public tokens and secrets travel in the URL
// and must not land in stdout.
//
// This deliberately overlaps metricsMiddleware on status and duration: the
// histogram labels by c.req.routePath to bound cardinality, while this carries
// the real path plus a requestId — neither of which can ever be a Prometheus
// label. Aggregate view vs. forensic view; don't merge them.
//
// try/finally because a throw from bodyLimit, the CORS origin callback, or
// app.onError itself escapes past this middleware, and a request that blew up
// is exactly the one you want a line for.

// A 4xx line used to be byte-identical to a 200 except for the status integer,
// which made a refusal undiagnosable after the fact: PATCH /api/orders/:id
// alone has six distinct 409 branches and the line matched all of them equally.
// 4xx only — a 5xx already gets its own log.error with a stack from
// app.onError, and its body is the generic message anyway.
//
// Two different bounds, and they are not interchangeable. ERROR_BODY_MAX guards
// the read; it has to stay well clear of a real body, because the slice happens
// before JSON.parse and a truncated body throws — costing the line the very
// reason it exists for. A committed-lines 409 carrying offendingLineIds runs
// past 256 bytes on three lines alone. REASON_MAX then bounds what is logged,
// which is where a caller-influenced string has to be cut short.
const ERROR_BODY_MAX = 2048;
const REASON_MAX = 256;

async function refusalReason(res: Response): Promise<string | undefined> {
  if (!res.headers.get('Content-Type')?.includes('application/json')) return undefined;
  try {
    // clone(), not the response itself: the body is a live stream the server
    // has yet to consume, and reading it here would leave the client nothing.
    const text = (await res.clone().text()).slice(0, ERROR_BODY_MAX);
    const parsed = JSON.parse(text) as { error?: unknown };
    return typeof parsed.error === 'string' ? parsed.error.slice(0, REASON_MAX) : undefined;
  } catch {
    // A body that isn't the shape we log is not itself worth a line.
    return undefined;
  }
}

app.use('*', async (c, next) => {
  const startedAt = performance.now();
  let failed = false;
  try {
    await next();
  } catch (e) {
    failed = true;
    throw e;
  } finally {
    const status = c.res.status;
    const reason = status >= 400 && status < 500 ? await refusalReason(c.res) : undefined;
    log.info('request', {
      method: c.req.method,
      path: redactSensitivePath(c.req.path),
      // On the thrown path this can still read 200 — the error response hasn't
      // been installed yet, which is what `failed` disambiguates.
      status,
      ms: Math.round(performance.now() - startedAt),
      ...(reason !== undefined && { error: reason }),
      ...(failed && { failed: true }),
    });
  }
});

// ── Origin lockdown ──────────────────────────────────────────────────────────
// When PROXY_SECRET is set, only requests carrying it in X-Proxy-Secret are
// honored. The Cloudflare Worker (the sole intended caller) injects the header,
// so direct hits to the public Railway origin — including /metrics — are
// refused with 403. /api/health is exempt because Railway's healthcheck probes
// the container directly, bypassing the Worker. Unset (Docker stack / local
// dev) disables the gate, so this stays backward-compatible.
app.use('*', async (c, next) => {
  const secret = (c.env as Env).PROXY_SECRET;
  if (secret && c.req.path !== '/api/health') {
    if (!secretMatches(c.req.header('X-Proxy-Secret'), secret)) {
      return c.json({ error: 'forbidden' }, 403);
    }
  }
  await next();
});

// The website forms post from the marketing sites and must read their reply
// (`ref`, and `Retry-After` on a 429), but they never carry a session. They get
// their own credential-less policy so those sites stay OUT of the credentialed
// list below — recycleservers.com is same-site with the app, so its Lax cookies
// would ride along, and a script injected there would act as any staff member
// who had the app open. Exact paths: the Shippo webhook under /api/public is
// server-to-server and wants no CORS at all.
const PUBLIC_FORM_PATHS = new Set(['/api/public/intake', '/api/public/quote']);
const DEFAULT_PUBLIC_FORM_ORIGINS = [
  'https://ram4cash.com', 'https://www.ram4cash.com',
  'https://recycleservers.com', 'https://www.recycleservers.com',
];
const publicFormOrigin = (origin: string, c: { env: unknown }) => {
  const configured = ((c.env as Env).PUBLIC_FORM_ORIGINS ?? '')
    .split(',').map((s: string) => s.trim()).filter(Boolean);
  return (configured.length > 0 ? configured : DEFAULT_PUBLIC_FORM_ORIGINS).includes(origin)
    ? origin : null;
};
const publicFormCors = cors({
  origin: publicFormOrigin,
  allowMethods: ['POST', 'OPTIONS'],
  allowHeaders: ['Content-Type'],
  exposeHeaders: ['Retry-After'],
  credentials: false,
});

const appCors = cors({
  // With credentials:true, reflecting an arbitrary origin lets any site
  // make credentialed calls. In production set CORS_ALLOWED_ORIGINS to the
  // real frontend origin(s); only those are then echoed back. When unset we
  // FAIL CLOSED — only loopback origins (the Vite SPA on a shifting
  // localhost port) are permitted, never an arbitrary remote site.
  origin: (origin, c) => allowedAppOrigin(origin, (c.env as Env).CORS_ALLOWED_ORIGINS),
  allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowHeaders: [
    'Content-Type', 'Authorization', 'X-Requested-By',
    // Streamable HTTP transport headers, for browser-hosted MCP clients and
    // the MCP Inspector. claude.ai and chatgpt.com call server-to-server and
    // never preflight, so these matter only for the in-browser case.
    'MCP-Protocol-Version', 'Mcp-Session-Id', 'Last-Event-ID',
  ],
  // Without this an in-browser client can't read the WWW-Authenticate
  // challenge and so can't discover where to start the OAuth flow.
  exposeHeaders: ['WWW-Authenticate', 'X-Request-Id', 'Retry-After'],
  credentials: true,
});

// The buyer catalog is read and posted to from the ERP's own /shop page, and
// in time from a section of the website's home page: same sites, same
// credential-less policy as the forms, plus the GET that lists the stock.
const isPublicCatalogPath = (path: string) => path.startsWith('/api/public/catalog/');
const publicCatalogCors = cors({
  origin: publicFormOrigin,
  allowMethods: ['GET', 'POST', 'OPTIONS'],
  allowHeaders: ['Content-Type'],
  exposeHeaders: ['Retry-After'],
  credentials: false,
});

app.use('*', (c, next) =>
  PUBLIC_FORM_PATHS.has(c.req.path) ? publicFormCors(c, next)
    : isPublicCatalogPath(c.req.path) ? publicCatalogCors(c, next)
    : appCors(c, next));
app.use('*', metricsMiddleware);
app.get('/metrics', metricsHandler);
app.use('*', csrfGuard);

app.get('/', (c) =>
  c.json({
    service: 'recycle-erp-backend',
    docs: '/api/* — see README.md',
  }),
);

// Liveness/readiness probe for the edge proxy (Traefik) and Docker. Returns
// 200 only when the API can actually reach Postgres — unlike the SPA's
// catch-all, which 200s every path even when the backend is dead and so
// hides outages from the load balancer. Unauthenticated by design.
app.get('/api/health', async (c) => {
  // Build provenance — resolved through the same helpers every log line uses,
  // so the health payload and the logs can never disagree about which build is
  // running. They carry the APP_VERSION/GIT_SHA handling: those are
  // optional Docker build args for a tagged self-host build, Railway never passes
  // them and the Dockerfile bakes them as EMPTY env strings, hence || not ??.
  const version = releaseVersion();
  const commit = releaseCommit();
  // ISO-8601 UTC or null; the frontend shows this instead of the sha, which
  // means nothing to the people reading the footer.
  const builtAt = process.env.BUILD_TIME || readBuildTime();
  // Which providers this deployment actually has credentials for. Most of these
  // fall back silently (OCR refuses to boot prod without its key), so a release
  // that shipped without a secret looks identical to a healthy one until
  // someone notices packages never move. Modes only — no key values, no more
  // than set/unset.
  const ship = describeShipping(c.env as Env);
  const providers = {
    ...ship, ocr: await describeOcr(c.env as Env), ...describeMail(c.env as Env),
    attachments: r2Configured(c.env as Env) ? 'r2' : 'none',
    // Never fails the probe: a dead Telegram session is not a reason to
    // restart the backend. The uptime cron reads it and alerts.
    ...fbChatTelegramHealth(),
  };
  try {
    await getDb(c.env)`SELECT 1`;
    return c.json({ status: 'ok', version, commit, builtAt, providers });
  } catch (e) {
    log.error('health check failed', e);
    return c.json({ status: 'error', error: 'database unreachable', version, commit, builtAt, providers }, 503);
  }
});

// ── Body caps ────────────────────────────────────────────────────────────────
// The multipart upload endpoints are allowed up to UPLOAD_HARD_CAP_BYTES
// (50 MiB). All other API routes get a tight 1 MiB JSON cap so a malformed or
// malicious request is rejected before auth, without buffering.
const JSON_BODY_LIMIT = 1_048_576; // 1 MiB
const uploadBodyLimit = bodyLimit({ maxSize: UPLOAD_HARD_CAP_BYTES });
// The anonymous intake form buffers its whole multipart body before a single
// check runs, so it gets half the staff upload cap — still room for its 20
// photos once a phone has compressed them.
const INTAKE_BODY_LIMIT = 25 * 1024 * 1024;
const intakeBodyLimit = bodyLimit({
  maxSize: INTAKE_BODY_LIMIT,
  onError: (c) => c.json({ error: 'Payload too large' }, 413),
});
// Only the actual multipart endpoints get the generous cap. A prefix-wide
// exemption (e.g. all of /api/sell-orders/*) would let every JSON endpoint
// under it buffer 50 MiB bodies.
const isUploadPath = (path: string): boolean =>
  path === '/api/scan/label' ||
  path === '/api/scan/payment' ||
  path === '/api/scan/serial' ||
  /^\/api\/(orders|sell-orders)\/[^/]+\/status-meta\/[^/]+\/attachments$/.test(path) ||
  // Order-level files on a sell order, and the receipt photo or PDF behind an
  // accounting entry, are the same multipart uploads checked against the
  // workspace upload limits in the handler.
  /^\/api\/sell-orders\/[^/]+\/attachments$/.test(path) ||
  /^\/api\/accounting\/entries\/[^/]+\/attachments$/.test(path) ||
  path === '/api/accounting/scan-receipt' ||
  // A line photo comes straight off a phone camera at several MB, uncompressed.
  // Left under the JSON cap it 413s before the handler that would have checked
  // it against the upload limits ever runs.
  /^\/api\/orders\/[^/]+\/lines\/[^/]+\/photos$/.test(path) ||
  // A price list dropped on the Market page is often our own bid sheet, which
  // embeds item photos and routinely exceeds the JSON cap. The route enforces
  // its own 8 MB limit.
  path === '/api/market/price-import/preview' ||
  // So is a vendor's filled bid sheet dropped on a sell order.
  /^\/api\/sell-orders\/[^/]+\/price-import\/preview$/.test(path) ||
  // The sell order sheet dropped on Review mode is the same kind of file.
  /^\/api\/orders\/[^/]+\/price-sheet\/preview$/.test(path);

// A Reddit leads harvest is ~2k sellers plus the buyer network's trades,
// about 1.3 MB of JSON; manager-only, and the route caps its own row count.
const LEADS_IMPORT_LIMIT = 8 * 1024 * 1024;
const leadsImportBodyLimit = bodyLimit({
  maxSize: LEADS_IMPORT_LIMIT,
  onError: (c) => c.json({ error: 'Payload too large' }, 413),
});

// A worker's session save is the browser's whole storage_state, Facebook's
// IndexedDB included, which outgrows 1 MiB as a session ages. Refused, the
// account's next boot restores an older session, and that risks a login.
const FLEET_SESSION_LIMIT = 16 * 1024 * 1024;
const fleetSessionBodyLimit = bodyLimit({
  maxSize: FLEET_SESSION_LIMIT,
  onError: (c) => c.json({ error: 'Payload too large' }, 413),
});

// A chat photo, from the Facebook extension or the chats page, arrives as the
// raw body.
const fbChatMediaBodyLimit = bodyLimit({
  maxSize: FB_CHAT_MEDIA_MAX_UPLOAD_BYTES,
  onError: (c) => c.json({ error: 'payload_too_large', detail: `max ${FB_CHAT_MEDIA_MAX_UPLOAD_BYTES} bytes` }, 413),
});

// All other routes: apply the 1 MiB JSON cap.
const jsonBodyLimit = bodyLimit({
  maxSize: JSON_BODY_LIMIT,
  onError: (c) => c.json({ error: 'Payload too large' }, 413),
});
app.use('*', (c, next) => {
  // The ram4cash sell form sends label photos with its payload.
  if (c.req.path === '/api/public/intake') return intakeBodyLimit(c, next);
  if (isUploadPath(c.req.path)) return uploadBodyLimit(c, next);
  if (c.req.path === '/api/leads/reddit/import') return leadsImportBodyLimit(c, next);
  if (c.req.path === '/api/fleet/worker/session') return fleetSessionBodyLimit(c, next);
  if (c.req.path === '/api/fb-chat/push/media' || c.req.path === '/api/fb-chat/media') return fbChatMediaBodyLimit(c, next);
  return jsonBodyLimit(c, next);
});

// ── Cache headers on reference-data endpoints ────────────────────────────────
// Read-only reference endpoints get a short private cache so browsers/CDN don't
// hammer the DB on every navigation. User-specific endpoints (/api/me,
// /api/dashboard) are excluded — and so is /api/warehouses: it is the one
// reference list that gets edited and re-read inside a single user action, and
// the browser serving its 60s-old copy back to Settings made a saved shipping
// address look like it had never persisted.
// Safe methods only: these prefixes also carry POST/PATCH endpoints, whose
// responses have no business advertising a cache lifetime. Successes only: a
// cached 502 would keep answering the user's retry for the next minute.
// Not /api/ai/models: the list changes the moment a key is pasted, and the
// backend already holds it for an hour.
const CACHEABLE_PREFIXES = ['/api/lookups', '/api/categories', '/api/workspace'];
// Same trap as /api/warehouses, under a cached prefix: the FX panel re-reads
// the rates straight after a manual save or a refresh.
const UNCACHED_PATHS = new Set(['/api/workspace/fx-rates']);
app.use('*', async (c, next) => {
  await next();
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return;
  if (!c.res.ok) return;
  const path = c.req.path;
  if (UNCACHED_PATHS.has(path)) return;
  if (CACHEABLE_PREFIXES.some((p) => path === p || path.startsWith(p + '/'))) {
    c.header('Cache-Control', 'private, max-age=60');
  }
});

// ── Public ──────────────────────────────────────────────────────────────────
app.route('/api/auth', authRoutes);
// Website forms (ram4cash.com sell lot, recycleservers.com quote).
app.route('/api/public/catalog', publicCatalogRoutes);
app.route('/api/public', publicFormsRoutes);
app.route('/api/public/shippo', shippoWebhookRoutes);
app.route('/.well-known', wellKnown);
app.route('/oauth', oauthRoutes);

// MCP JSON-RPC endpoint — Bearer-authenticated (no cookies, no CSRF). Sits
// outside the cookie-auth /api/* tree so authMiddleware doesn't run.
app.use('/api/mcp', bearerGuard({ scopes: [] }));
app.post('/api/mcp', (c) => handleMcp(c));
app.get('/api/mcp', (c) => {
  c.header('Allow', 'POST');
  return c.json({ error: 'use POST for JSON-RPC' }, 405);
});

app.use('/api/me/*', authMiddleware);
app.use('/api/dashboard/*', authMiddleware);
app.use('/api/home', authMiddleware);
app.use('/api/home/*', authMiddleware);
app.use('/api/orders/*', authMiddleware);
// /api/market/values is Bearer-only (scraper push surface); all other
// /api/market/* paths use the SPA cookie-auth flow.
app.use('/api/market/*', async (c, next) => {
  if (c.req.path === '/api/market/values') return next();
  // authMiddleware's generic is the cookie-auth subset of this app's context;
  // the cast is safe because authMiddleware only reads/sets `user`.
  return (authMiddleware as unknown as (c: unknown, next: unknown) => Promise<void>)(c, next);
});
app.use('/api/scan/*', authMiddleware);
app.use('/api/notifications/*', authMiddleware);
app.use('/api/warehouses/*', authMiddleware);
app.use('/api/customers/*', authMiddleware);
app.use('/api/sell-orders/*', authMiddleware);
// Bare path too: the list lives at the prefix root.
app.use('/api/after-sales', authMiddleware);
app.use('/api/after-sales/*', authMiddleware);
// Bare path too: the board lives at the prefix root.
app.use('/api/actions', authMiddleware);
app.use('/api/actions/*', authMiddleware);
app.use('/api/inventory/*', authMiddleware);
// The eBay consent callback is a browser landing from eBay; it checks the
// session itself so an expired one goes back to Settings (routes/ebayConnection.ts).
app.use('/api/ebay/*', async (c, next) => {
  if (c.req.path === '/api/ebay/oauth/callback') return next();
  // Same cast as /api/market/* above: authMiddleware only reads/sets `user`.
  return (authMiddleware as unknown as (c: unknown, next: unknown) => Promise<void>)(c, next);
});
app.use('/api/members/*', authMiddleware);
// Bare path too: the list lives at the prefix root.
app.use('/api/roles', authMiddleware);
app.use('/api/roles/*', authMiddleware);
app.use('/api/lookups/*', authMiddleware);
app.use('/api/categories/*', authMiddleware);
app.use('/api/item-types', authMiddleware);
app.use('/api/item-types/*', authMiddleware);
app.use('/api/workspace/*', authMiddleware);
// The feed lives at the bare /api/activity, which `/*` alone doesn't cover.
app.use('/api/activity', authMiddleware);
app.use('/api/activity/*', authMiddleware);
// Same bare-path shape — the report POSTs to the prefix root, so a `/*`-only
// registration would leave it unauthenticated.
app.use('/api/client-errors', authMiddleware);
app.use('/api/client-errors/*', authMiddleware);
// Same bare-path-plus-wildcard pair, and for the same reason: the report POSTs
// to the prefix root, which `/*` alone does not match.
app.use('/api/client-timings', authMiddleware);
app.use('/api/client-timings/*', authMiddleware);
// Bare path matters here too: the packages list lives at the prefix root.
app.use('/api/packages', authMiddleware);
app.use('/api/packages/*', authMiddleware);
// Both spellings: GET /api/suppliers has no trailing segment to match the
// wildcard, so registering only `/*` would leave the list route unauthenticated.
app.use('/api/suppliers', authMiddleware);
app.use('/api/suppliers/*', authMiddleware);

app.route('/api/me', meRoutes);
app.route('/api/dashboard', dashboardRoutes);
app.route('/api/home', homeRoutes);
app.route('/api/orders', ordersRoutes);
app.route('/api/packages', packagesRoutes);
app.route('/api/market', marketRoutes);
app.route('/api/scan', scanRoutes);
app.route('/api/notifications', notificationsRoutes);
app.route('/api/warehouses', warehousesRoutes);
app.route('/api/customers', customersRoutes);
app.route('/api/sell-orders', sellOrdersRoutes);
app.route('/api/sell-orders', sellOrderPackRoutes);
app.route('/api/after-sales', afterSalesRoutes);
app.route('/api/actions', actionsRoutes);
app.route('/api/inventory', inventoryRoutes);
// Settings ▸ eBay (manager) first: ebayRoutes' router-wide role gate covers
// every /api/ebay path registered after it, the OAuth callback included.
app.route('/api/ebay', ebayConnectionRoutes);
// Manager and the eBay operator; the router gates the roles itself.
app.route('/api/ebay', ebayRoutes);
app.route('/api/members', membersRoutes);
app.route('/api/roles', rolesRoutes);
app.route('/api/lookups', lookupsRoutes);
app.route('/api/categories', categoriesRoutes);
app.route('/api/item-types', itemTypesRoutes);
app.route('/api/workspace', workspaceRoutes);
app.route('/api/workspace', fxRatesRoutes);
app.route('/api/activity', activityRoutes);
app.route('/api/client-errors', clientErrorRoutes);
app.route('/api/client-timings', clientTimingRoutes);
// /api/oauth/clients: cookie-authed, manager-only. The sub-app self-applies
// authMiddleware + a role check, so we don't add it to the broad /api/* auth
// list above. csrfGuard still runs from the global stack.
app.route('/api/oauth/clients', oauthAdmin);
// Self-applies authMiddleware + manager gate (oauthAdmin pattern).
app.route('/api/tracker', trackerRoutes);
// Same shape: self-applied authMiddleware + manager gate.
app.route('/api/ai', aiModelsRoutes);
app.route('/api/web-submissions', webSubmissionsRoutes);
app.route('/api/catalog-link', catalogLinkRoutes);
// Same shape: self-applied authMiddleware + manager gate.
app.route('/api/coordinator', coordinatorRoutes);
// Self-applies its auth: Bearer (pool:write) on /push/*; otherwise cookie, with
// the take/return/report routes for every role and the rest manager-gated
// inside the module.
app.route('/api/facebook-pool', facebookPoolRoutes);
// Self-applies authMiddleware; claim and the lead work are for every role,
// /import is manager-gated inside the module.
app.route('/api/leads/reddit', redditLeadsRoutes);
// Self-applies its scopes per route: cookie + manager gate on the pages' reads
// and writes, a bearer on the host-agent and worker routes (src/fleet/auth.ts).
app.route('/api/fleet', fleetRoutes);
// Self-applies its auth: Bearer (wechat:write) on /push/*, where memtrade
// sends each day's report; cookie + manager gate on the page's reads.
app.route('/api/wechat-market', wechatMarketRoutes);
// Same shape: Bearer (fbchat:write) on /push/*, where the owner's Chrome
// extensions send Marketplace chats and claim Telegram replies; cookie +
// manager gate on the reads.
app.route('/api/fb-chat', fbChatRoutes);
// Same shape: self-applied authMiddleware + manager gate.
app.route('/api/bank-transactions', bankTxRoutes);
app.route('/api/internal-transactions', internalTxRoutes);
// Same shape: self-applied authMiddleware + manager gate.
app.route('/api/accounting', accountingRoutes);
// Clients (buy-side counterparties). Deliberately NOT in CACHEABLE_PREFIXES:
// like /api/warehouses this list is edited and re-read inside one user action,
// and a 60s browser copy is what made a saved warehouse address look unsaved.
app.route('/api/suppliers', suppliersRoutes);

app.onError((err, c) => {
  // Load shedding, not a fault: the caller is told to retry and nothing is
  // logged — a login flood would otherwise also flood the error sink.
  if (err instanceof BcryptBusyError) {
    c.header('Retry-After', '5');
    return c.json({ error: err.message }, 503);
  }
  // Log the full error server-side with the request ID for correlation, but
  // never return err.message to the client — postgres.js errors embed
  // table/column/constraint names and SQL fragments that aid schema
  // reconnaissance.
  const requestId = c.var.requestId ?? 'unknown';
  const message = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack : undefined;
  log.error('Unhandled error', { error: message, stack });

  // Also persist to the dedicated error-log file (separate from Docker's
  // stdout stream). Mounted via ERROR_LOG_DIR so an operator can grep
  // weeks of 500s without paging through container logs.
  const dir = process.env.ERROR_LOG_DIR;
  if (dir) {
    const user = c.var.user;
    const url = new URL(c.req.url);
    void appendErrorRecord(dir, {
      ts: new Date().toISOString(),
      requestId,
      method: c.req.method,
      path: redactSensitivePath(url.pathname),
      query: redactSensitiveQuery(url.search),
      userId: user?.id,
      userEmail: user?.email,
      message,
      stack,
    });
  }

  return c.json({ error: 'Internal error' }, 500);
});

app.notFound((c) => c.json({ error: 'Not found' }, 404));

setBridgeApp(app);

export default app;
