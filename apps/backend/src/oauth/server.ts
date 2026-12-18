import { Hono } from 'hono';
import type { SqlLike } from '../db';
import { randomBytes } from 'node:crypto';
import { getCookie } from 'hono/cookie';
import type { Context } from 'hono';
import { OAUTH_SCOPES, type Env, type OAuthScope, type User } from '../types';
import { authorizationServerMetadata, protectedResourceMetadata, resolvePublicOrigin, dcrEnabled } from './metadata';
import { getDb } from '../db';
import { clientIp } from '../lib/clientIp';
import { createRateLimiter } from '../lib/rate-limit';
import { authMiddleware, holdSessionTx, sha256hex, verifyToken } from '../auth';
import { createOAuthClient, findOAuthClient, verifyClientSecret, listOAuthClients, revokeOAuthClient } from './clients';
import { liveAccess, requireAccess } from '../lib/access';
import { verifyChallenge } from './pkce';
import { signAccessToken, issueRefreshToken, rotateRefreshToken, revokeRefreshFamily, restrictScopes } from './tokens';
import { oauthGrantsTotal } from '../metrics';

const CODE_TTL_SEC = 600;

// wechat:write is memtrade's daily push, fleet:read the dev ERP's live view of
// prod's fleet, pool:write the fb-pool-add skill's way into the account pool
// and fbchat:write the owner's Chrome extensions pushing Marketplace chats,
// each held by a service client a manager mints. A self-registered connector
// has no use for any of them, so registration never hands them out, even to a
// client that names no scope.
const SERVICE_ONLY = new Set<string>(['wechat:write', 'fleet:read', 'pool:write', 'fbchat:write']);
const DCR_SCOPES = new Set<string>(OAUTH_SCOPES.filter(s => !SERVICE_ONLY.has(s)));
// Scopes a consent grants only when the person ticked them on the consent
// page, which says so in the POST's optIn list. Enforced here, not only by
// the page's initial ticks: a stale consent page (an old service-worker shell,
// or a frontend deploy behind the backend's) ticks every requested scope.
// erp:sql runs the app's own SQL over the database.
const OPT_IN_SCOPES = new Set<string>(['erp:sql']);
// Scopes a token with no user behind it may not hold. erp:sql is manager-only
// through the consent's role check, and a client_credentials token has no
// user, so no role to check.
const USER_ONLY_SCOPES = new Set<string>(['erp:sql']);
// Scopes every tool of which reads through the SPA's routes as the token's
// user (mcp/bridge.ts). A client_credentials token has none, so it would hold
// them and see no tool: a service client is not minted with them.
export const BRIDGED_SCOPES = new Set<string>([
  'finance:read', 'po:read', 'inventory:read', 'crm:read', 'leads:read', 'ops:read',
]);
// The interactive code flow is ceilinged by access: a manager's consent can
// grant any scope; anyone else's yields market:read only, and only with the
// Market access (restrictScopes, oauth/tokens.ts). Service clients still get any
// scope via the admin-minted client_credentials path. The same rule is
// re-applied on refresh rotation (see oauth/tokens.ts).

const wellKnown = new Hono<{ Bindings: Env; Variables: { user: User } }>();

type WellKnownCtx = Context<{ Bindings: Env; Variables: { user: User } }>;
const asMeta = (c: WellKnownCtx) =>
  c.json(authorizationServerMetadata(resolvePublicOrigin(c), { dcr: dcrEnabled(c.env) }));
const prsMeta = (c: WellKnownCtx) => c.json(protectedResourceMetadata(resolvePublicOrigin(c)));

wellKnown.get('/oauth-authorization-server', asMeta);
wellKnown.get('/oauth-protected-resource', prsMeta);

// RFC 9728 §3.1 inserts the resource's path into the well-known URL, so the
// metadata for `https://host/api/mcp` lives at
// `/.well-known/oauth-protected-resource/api/mcp`. MCP clients probe that form
// first and only some of them fall back to the bare path. Registered as a
// literal rather than a wildcard so we can never advertise a resource we don't
// actually host, and so the Prometheus `route` label stays bounded.
wellKnown.get('/oauth-protected-resource/api/mcp', prsMeta);
// RFC 8414 §3.1's equivalent path-insertion form. Our issuer has no path
// component, so the bare URL above is the canonical one and this exists only
// because clients walk the same suffixed chain for the AS document.
wellKnown.get('/oauth-authorization-server/api/mcp', asMeta);

export default wellKnown;

// ── /oauth/* ────────────────────────────────────────────────────────────────

export const oauth = new Hono<{ Bindings: Env; Variables: { user: User } }>();

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isValidRedirectUri(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.hash) return false;  // RFC 6749 §3.1.2 — redirect URIs carry no fragment.
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname)) return true;
    return false;
  } catch { return false; }
}

// RFC 8252 §7.3: a native app binds an ephemeral loopback port it can't know at
// registration time, so the AS must compare loopback redirect URIs ignoring the
// port. Claude Code is exactly this case — register `http://localhost/callback`
// once and every run's random port matches. Everything else stays an exact
// string comparison.
//
// This governs only the registration allowlist. The token endpoint separately
// re-checks redirect_uri against the concrete value recorded on the
// authorization code, which already carries the real port — RFC 6749 §4.1.3
// requires that one to stay exact, so don't route it through here.
export function redirectUriMatches(registered: string[], presented: string): boolean {
  if (registered.includes(presented)) return true;
  let p: URL;
  try { p = new URL(presented); } catch { return false; }
  if (p.protocol !== 'http:' || !LOOPBACK_HOSTS.has(p.hostname) || p.hash) return false;
  return registered.some((r) => {
    let u: URL;
    try { u = new URL(r); } catch { return false; }
    return u.protocol === 'http:'
      // localhost and 127.0.0.1 stay distinct — they're different hosts to a
      // cookie jar, so register whichever the client actually uses.
      && u.hostname === p.hostname
      && u.pathname === p.pathname
      && u.search === p.search;
  });
}

// Registration is unauthenticated by design (RFC 7591), so it needs its own
// brakes. Registering grants no access, but unchecked it would let anyone fill
// oauth_clients and bury the real connectors in the Settings list.
const DCR_PER_IP_HOUR = 10;
const DCR_GLOBAL_HOUR = 60;
const DCR_UNUSED_CAP = 200;

// Anonymous registrations over the limiter's windows: per address this hour,
// everyone this hour, and registered-but-never-used this day.
async function dcrOverQuota(sql: SqlLike, ipKey: string | null, ipKnown: boolean): Promise<boolean> {
  const [counts] = await sql<{ per_ip: number; global_n: number; unused: number }[]>`
    SELECT
      COUNT(*) FILTER (
        WHERE COALESCE(created_ip_key, created_ip) IS NOT DISTINCT FROM ${ipKey}
          AND created_at > NOW() - INTERVAL '1 hour'
      )::int AS per_ip,
      COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour')::int AS global_n,
      COUNT(*) FILTER (
        WHERE created_at > NOW() - INTERVAL '24 hours'
          AND NOT EXISTS (
            SELECT 1 FROM oauth_refresh_tokens rt WHERE rt.client_id = oauth_clients.id
          )
      )::int AS unused
    FROM oauth_clients
    WHERE created_by IS NULL AND revoked_at IS NULL
  `;
  return (ipKnown && counts.per_ip >= DCR_PER_IP_HOUR)
    || counts.global_n >= DCR_GLOBAL_HOUR
    || counts.unused >= DCR_UNUSED_CAP;
}
const DCR_CLIENT_NAME_MAX = 80;
// The row outlives the request and every redirect URI is re-read on each
// /authorize and listed in Settings, so an anonymous registrant gets a bounded
// write. Real connectors register one or two.
const DCR_REDIRECT_URIS_MAX = 10;
const DCR_REDIRECT_URI_MAX = 2048;

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string');

oauth.post('/register', async (c) => {
  if (!dcrEnabled(c.env)) {
    return c.json({ error: 'registration disabled' }, 403);
  }
  const sql = getDb(c.env);
  const caller = clientIp((n) => c.req.header(n));
  const ip = caller.full;
  // Counted by the limiter key: an IPv6 caller holds a whole /64.
  const ipKey = ip === null ? null : caller.key;
  // Counted before any work, mirroring the windowed-COUNT throttle on login.
  // `unused` reclaims the case where a script registers repeatedly but never
  // completes a flow — those clients never mint a refresh token. It is
  // windowed like the others: counted over all time, abandoned registrations
  // pile up until the cap shuts registration for good. Read once here, so a
  // flood is refused before the body is parsed; read again under the lock
  // that guards the insert, so a burst at the last slot admits one.
  if (await dcrOverQuota(sql, ipKey, ip !== null)) {
    c.header('Retry-After', '3600');
    return c.json({
      error: 'temporarily_unavailable',
      error_description: 'registration rate limit reached',
    }, 429);
  }
  const body = (await c.req.json().catch(() => null)) as null | {
    client_name?: unknown;
    redirect_uris?: unknown;
    grant_types?: unknown;
    scope?: unknown;
    token_endpoint_auth_method?: unknown;
  };
  if (!body?.client_name || !Array.isArray(body.redirect_uris) || body.redirect_uris.length === 0) {
    return c.json({ error: 'client_name and redirect_uris required' }, 400);
  }
  // The name is shown to managers on the consent screen and in Settings, and
  // whoever registers is anonymous: no control characters, and a bounded length.
  const clientName = typeof body.client_name === 'string'
    ? body.client_name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()
    : '';
  if (!clientName || clientName.length > DCR_CLIENT_NAME_MAX) {
    return c.json({
      error: 'invalid_client_metadata',
      error_description: `client_name must be 1–${DCR_CLIENT_NAME_MAX} characters`,
    }, 400);
  }
  const { redirect_uris: redirectUris, grant_types: grantTypesIn, scope: scopeIn } = body;
  if (!isStringArray(redirectUris)
      || (grantTypesIn !== undefined && !isStringArray(grantTypesIn))
      || (scopeIn !== undefined && typeof scopeIn !== 'string')) {
    return c.json({
      error: 'invalid_client_metadata',
      error_description: 'redirect_uris and grant_types must be arrays of strings, scope a string',
    }, 400);
  }
  if (redirectUris.length > DCR_REDIRECT_URIS_MAX
      || redirectUris.some((r) => r.length > DCR_REDIRECT_URI_MAX)) {
    return c.json({
      error: 'invalid_redirect_uri',
      error_description: `at most ${DCR_REDIRECT_URIS_MAX} redirect_uris of ${DCR_REDIRECT_URI_MAX} characters each`,
    }, 400);
  }
  for (const r of redirectUris) {
    // The rejected URI is deliberately not echoed. Registration is open and
    // unauthenticated, and a validation failure creates no client row — so it
    // never reaches the throttle above, which counts rows. Echoing would hand
    // an anonymous caller a free write of chosen text into the request log.
    if (!isValidRedirectUri(r)) return c.json({ error: 'invalid_redirect_uri' }, 400);
  }
  const allowedGrants = new Set(['authorization_code', 'refresh_token']);
  const grants = (grantTypesIn ?? ['authorization_code', 'refresh_token']).filter(g => allowedGrants.has(g));
  if (grants.length === 0) return c.json({ error: 'no allowed grant_types requested' }, 400);
  // Narrow to the advertised scope set, but keep market:write: registration
  // alone grants nothing — a DCR client can only mint a token through the
  // interactive code flow, where market:write survives only if the consenting
  // user is a manager (see /authorize + /authorize/consent). RFC 7591 §3.2.1
  // lets the AS return a narrower scope than requested.
  //
  // A client that names no scope gets all of them. Defaulting to market:read
  // silently hid the sell-order and write tools from every connector that
  // registered without asking, which reads as "the server only has two tools"
  // rather than as a permissions issue.
  const requested = scopeIn?.split(' ').filter(Boolean) ?? [...DCR_SCOPES];
  const scopes = requested.filter(s => DCR_SCOPES.has(s));
  if (scopes.length === 0) scopes.push(...DCR_SCOPES);
  // token_endpoint_auth_method: "none" = public client (PKCE only, no secret).
  // Honour it so the SDK that asked for it isn't handed a secret it'll discard.
  const authMethod = body.token_endpoint_auth_method === 'none' ? 'none'
    : body.token_endpoint_auth_method === 'client_secret_post' ? 'client_secret_post'
    : 'client_secret_basic';
  const isPublic = authMethod === 'none';
  // The count and the insert are one step: counted outside a lock, every
  // registration in a burst saw the same room and all of them were stored.
  const out = await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('oauth:dcr'))`;
    if (await dcrOverQuota(tx, ipKey, ip !== null)) return null;
    return createOAuthClient(tx, {
      name: clientName,
      redirectUris,
      grantTypes: grants,
      scopes,
      createdBy: null,
      createdIp: ip,
      createdIpKey: ipKey,
      public: isPublic,
    });
  });
  if (!out) {
    c.header('Retry-After', '3600');
    return c.json({
      error: 'temporarily_unavailable',
      error_description: 'registration rate limit reached',
    }, 429);
  }
  return c.json({
    client_id: out.clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    // client_secret_expires_at is REQUIRED alongside a secret (RFC 7591
    // §3.2.1); 0 means it never expires. Strict registrants reject the
    // response without it.
    ...(out.clientSecret
      ? { client_secret: out.clientSecret, client_secret_expires_at: 0 }
      : {}),
    client_name: clientName,
    redirect_uris: redirectUris,
    grant_types: grants,
    response_types: ['code'],
    scope: scopes.join(' '),
    token_endpoint_auth_method: authMethod,
  }, 201);
});

oauth.get('/authorize', async (c) => {
  const q = c.req.query();
  if (!q.client_id) return c.json({ error: 'invalid_request', detail: 'client_id required' }, 400);
  const sql = getDb(c.env);
  const client = await findOAuthClient(sql, q.client_id);
  if (!client) return c.json({ error: 'invalid_client' }, 400);
  if (!q.redirect_uri || !redirectUriMatches(client.redirect_uris, q.redirect_uri)) {
    // Echo what was presented — it's the caller's own input, so nothing leaks,
    // and a connector whose callback URL we guessed wrong is otherwise a silent
    // dead end for whoever has to fix the client's registration.
    return c.json({
      error: 'invalid_redirect_uri',
      presented: q.redirect_uri ?? null,
    }, 400);
  }
  // Signature-only on purpose: this just parks the request. The consent POST
  // that issues the code sits behind authMiddleware, which checks the user.
  const at = getCookie(c, 'at');
  const payload = at ? await verifyToken(c.env, at) : null;
  // Per RFC 6749 §4.1.2.1, once client_id + redirect_uri are validated,
  // subsequent errors must redirect back so the client sees a structured
  // error rather than a 400 page. Not for a self-registered client before
  // anyone signed in: anybody can register one, and the redirect would make
  // an ERP link land a stranger on the registrant's page (RFC 9700 §4.11.2).
  const redirectWithError = (code: string) => {
    if (client.created_by === null && !payload) return c.json({ error: code }, 400);
    const u = new URL(q.redirect_uri!);
    u.searchParams.set('error', code);
    if (q.state) u.searchParams.set('state', q.state);
    return c.redirect(u.toString(), 302);
  };
  if (q.response_type !== 'code') return redirectWithError('unsupported_response_type');
  if (q.code_challenge_method !== 'S256' || !q.code_challenge) {
    return redirectWithError('invalid_request');
  }
  // Narrow rather than reject: an MCP SDK may request the union of
  // scopes_supported (market:read + market:write). Drop scopes the client
  // wasn't registered for; only fail if nothing remains. RFC 6749 §3.3 permits
  // a narrower granted scope.
  const requestedRaw = (q.scope ?? '').split(' ').filter(Boolean);
  const requested = requestedRaw.length === 0
    ? [...client.scopes]
    : requestedRaw.filter(s => client.scopes.includes(s));
  if (requested.length === 0) return redirectWithError('invalid_scope');
  // The live set, not the cookie's role: the token may be an hour older than
  // a change. Nobody active behind it is the same as nobody signed in.
  const holder = payload ? await liveAccess(sql, payload.sub) : null;
  if (!payload || !holder) {
    const next = encodeURIComponent('/oauth/authorize?' + new URLSearchParams(q).toString());
    return c.redirect(`/login?next=${next}`, 302);
  }
  // Apply the ceiling here so the consent screen shows only the scopes that
  // will actually be granted. /authorize/consent applies it again.
  const granted = restrictScopes(requested, holder);
  if (granted.length === 0) return redirectWithError('invalid_scope');
  // Park the request server-side; hand the SPA an opaque handle so the long
  // PKCE challenge stays out of the URL on the consent screen.
  const req = randomBytes(16).toString('hex');
  await sql`
    INSERT INTO oauth_pending_consent (req, client_id, redirect_uri, scopes, code_challenge, state, expires_at, user_id_from_cookie)
    VALUES (${req}, ${q.client_id}, ${q.redirect_uri}, ${granted}, ${q.code_challenge}, ${q.state ?? null},
            NOW() + INTERVAL '10 minutes', ${payload.sub})
  `;
  return c.redirect(`/authorize?req=${req}`, 302);
});

// The SPA asks for JSON so it can navigate itself; anything else gets the
// redirect.
function finishRedirect(
  c: Context<{ Bindings: Env; Variables: { user: User } }>,
  redirectUri: string,
  param: [name: string, value: string],
  state: string | null,
) {
  const url = new URL(redirectUri);
  url.searchParams.set(...param);
  if (state) url.searchParams.set('state', state);
  const target = url.toString();
  if ((c.req.header('accept') ?? '').includes('application/json')) {
    return c.json({ redirectUri: target });
  }
  return c.redirect(target, 302);
}

oauth.post('/authorize/consent', authMiddleware, async (c) => {
  const body = (await c.req.json().catch(() => null)) as null | {
    req?: string; scopes?: string[]; optIn?: string[];
  };
  if (!body?.req) return c.json({ error: 'invalid_request', detail: 'req required' }, 400);
  // Capture into a local so the narrowed string survives the async closure.
  const reqHandle = body.req;
  // The consent screen lets the user tick a subset. Absent means "everything
  // parked at /authorize" — the old all-or-nothing behaviour, kept so a client
  // that posts only { req } still works — except the opt-in scopes.
  const chosen = Array.isArray(body.scopes) ? body.scopes : null;
  // An opt-in scope is granted only when it is named here as well: the page
  // sends it only for a box the person ticked.
  const optIn = Array.isArray(body.optIn) ? body.optIn : [];
  const sql = getDb(c.env);
  const user = c.var.user;

  type Outcome =
    | { ok: true; redirectUri: string; code: string; state: string | null }
    | { ok: false; status: 400 | 401 | 404; error: string };

  const result: Outcome = await sql.begin(async (tx): Promise<Outcome> => {
    // Before anything is written: a sign-out, reset or deactivation under way
    // has already deleted this person's codes, and one added after it would be
    // exchanged as if it were new.
    const holder = await holdSessionTx(tx, c.env, getCookie(c, 'at') ?? '', user.id);
    if (!holder) return { ok: false, status: 401, error: 'Session expired' };
    const row = (await tx`
      SELECT client_id, redirect_uri, scopes, code_challenge, state,
             user_id_from_cookie, (expires_at <= NOW()) AS expired
      FROM oauth_pending_consent
      WHERE req = ${reqHandle}
      FOR UPDATE
      LIMIT 1
    `)[0] as {
      client_id: string; redirect_uri: string; scopes: string[];
      code_challenge: string; state: string | null;
      user_id_from_cookie: string | null; expired: boolean;
    } | undefined;
    if (!row) return { ok: false, status: 404, error: 'expired_or_unknown' };
    if (row.expired) return { ok: false, status: 404, error: 'expired_or_unknown' };
    if (row.user_id_from_cookie !== user.id) {
      return { ok: false, status: 400, error: 'user_mismatch' };
    }
    // Authoritative scope gate: the pending row was frozen at /authorize;
    // re-derive against what the user holds now so an access lost since (or a
    // tampered row) can't leak above-ceiling scopes.
    const allowed = restrictScopes(row.scopes, holder);
    // Intersect, never union: the user can only narrow what /authorize already
    // parked, so a tampered request body can't widen the grant past what the
    // client asked for or past what their access permits.
    const scopes = (chosen ? allowed.filter(s => chosen.includes(s)) : allowed)
      .filter(s => !OPT_IN_SCOPES.has(s) || optIn.includes(s));
    if (scopes.length === 0) return { ok: false, status: 400, error: 'invalid_scope' };
    const code = randomBytes(32).toString('base64url');
    const expires = new Date(Date.now() + CODE_TTL_SEC * 1000);
    await tx`
      INSERT INTO oauth_authorization_codes
        (code_hash, client_id, user_id, redirect_uri, scopes, code_challenge, expires_at)
      VALUES
        (${sha256hex(code)}, ${row.client_id}, ${user.id}, ${row.redirect_uri},
         ${scopes}, ${row.code_challenge}, ${expires})
    `;
    await tx`DELETE FROM oauth_pending_consent WHERE req = ${reqHandle}`;
    return { ok: true, redirectUri: row.redirect_uri, code, state: row.state };
  });
  if (!result.ok) return c.json({ error: result.error }, result.status);
  return finishRedirect(c, result.redirectUri, ['code', result.code], result.state);
});

// RFC 6749 §4.1.2.1 access_denied: explicit deny path so the OAuth client sees
// a structured error rather than a hung redirect when the user refuses.
oauth.post('/authorize/deny', authMiddleware, async (c) => {
  const body = (await c.req.json().catch(() => null)) as null | { req?: string };
  if (!body?.req) return c.json({ error: 'invalid_request', detail: 'req required' }, 400);
  const reqHandle = body.req;
  const sql = getDb(c.env);
  const user = c.var.user;

  type Outcome =
    | { ok: true; redirectUri: string; state: string | null }
    | { ok: false; status: 400 | 404; error: string };

  const result: Outcome = await sql.begin(async (tx): Promise<Outcome> => {
    const row = (await tx<{
      redirect_uri: string; state: string | null;
      user_id_from_cookie: string | null; expired: boolean;
    }[]>`
      SELECT redirect_uri, state, user_id_from_cookie,
             (expires_at <= NOW()) AS expired
      FROM oauth_pending_consent
      WHERE req = ${reqHandle}
      FOR UPDATE
      LIMIT 1
    `)[0];
    if (!row || row.expired) return { ok: false, status: 404, error: 'expired_or_unknown' };
    if (row.user_id_from_cookie !== user.id) {
      return { ok: false, status: 400, error: 'user_mismatch' };
    }
    await tx`DELETE FROM oauth_pending_consent WHERE req = ${reqHandle}`;
    return { ok: true, redirectUri: row.redirect_uri, state: row.state };
  });
  if (!result.ok) return c.json({ error: result.error }, result.status);
  return finishRedirect(c, result.redirectUri, ['error', 'access_denied'], result.state);
});

// ── /oauth/token helpers ────────────────────────────────────────────────────

type ParsedClientCreds = { id: string; secret: string | null };

function readClientCreds(
  c: Context<{ Bindings: Env; Variables: { user: User } }>,
  body: Record<string, string>,
): ParsedClientCreds | null {
  const authz = c.req.header('authorization');
  if (authz?.startsWith('Basic ')) {
    try {
      const decoded = Buffer.from(authz.slice(6), 'base64').toString('utf8');
      const i = decoded.indexOf(':');
      if (i > 0) {
        return {
          id: decodeURIComponent(decoded.slice(0, i)),
          secret: decodeURIComponent(decoded.slice(i + 1)),
        };
      }
    } catch { /* malformed Basic header — fall through */ }
  }
  if (body.client_id) {
    return { id: body.client_id, secret: body.client_secret ?? null };
  }
  return null;
}

// A JSON body can put any type where the form grammar only has strings, so a
// non-string value is dropped and reads as absent: `code: {}` gets the same
// invalid_request as no code, instead of reaching the hash or the SQL.
async function readFormBody(
  c: Context<{ Bindings: Env; Variables: { user: User } }>,
): Promise<Record<string, string>> {
  const ct = c.req.header('content-type') ?? '';
  if (ct.includes('application/json')) {
    const body: unknown = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
    return Object.fromEntries(
      Object.entries(body).filter((e): e is [string, string] => typeof e[1] === 'string'),
    );
  }
  const text = await c.req.text();
  return Object.fromEntries(new URLSearchParams(text));
}

// /token and /revoke check a bcrypt-hashed client secret on every call and
// are reachable by anyone, so each is a CPU lever. A connector refreshes a few
// times an hour; these budgets only bite a loop. A client id is public (it sits
// in every authorize URL), so once the Worker names the caller the per-client
// budget is per client *and* address: otherwise anyone could spend a live
// connector's budget for it. Without X-Client-IP the address is a Cloudflare
// egress shared by everyone, so only the per-client budget applies.
const tokenCallsByClient = createRateLimiter(60_000, 60);
const tokenCallsByAddress = createRateLimiter(60_000, 120);
// Real ids are 32 hex characters (clients.ts). A longer one can't match a
// client, and must not become a limiter key: each key is held for the whole
// window, and the form body allows a megabyte, so the key cap alone would not
// bound memory.
const MAX_CLIENT_ID_LEN = 64;

function tokenEndpointBusy(c: Context, clientId: string | undefined): Response | null {
  if (clientId && clientId.length > MAX_CLIENT_ID_LEN) {
    return c.json({ error: 'invalid_client' }, 401);
  }
  const ip = clientIp((n) => c.req.header(n));
  const known = !!c.req.header('x-client-ip');
  // Address first, so a flood from one caller is turned away before it can
  // mint a per-client key for every id it invents.
  const wait = (known ? tokenCallsByAddress(ip.key) : null)
    ?? (clientId ? tokenCallsByClient(known ? `${clientId} ${ip.key}` : clientId) : null);
  if (wait === null) return null;
  c.header('Retry-After', String(wait));
  return c.json({ error: 'temporarily_unavailable' }, 429);
}

const GRANT_LABELS = new Set(['authorization_code', 'refresh_token', 'client_credentials']);

oauth.post('/token', async (c) => {
  const env = c.env;
  const sql = getDb(env);
  const form = await readFormBody(c);
  const creds = readClientCreds(c, form);
  const busy = tokenEndpointBusy(c, creds?.id);
  if (busy) return busy;
  // Failed-mint counter: label with the requested grant_type if known, else
  // 'unknown' for top-of-handler rejects (no client/secret means we never
  // got far enough to commit to a particular grant flow). Only a supported
  // grant may become a label: the caller's own text would mint a series per
  // distinct value, held for the life of the process.
  const labelGrant = !form.grant_type ? 'unknown'
    : GRANT_LABELS.has(form.grant_type) ? form.grant_type : 'other';
  const fail = (grantType: string, body: Record<string, string>, status: 400 | 401) => {
    oauthGrantsTotal.inc({ grant_type: grantType, status: 'error' });
    return c.json(body, status);
  };
  if (!creds) {
    return fail(labelGrant, { error: 'invalid_client' }, 401);
  }

  const client = await findOAuthClient(sql, creds.id);
  if (!client) {
    return fail(labelGrant, { error: 'invalid_client' }, 401);
  }

  if (client.secret_hash) {
    if (!creds.secret || !(await verifyClientSecret(client, creds.secret))) {
      return fail(labelGrant, { error: 'invalid_client' }, 401);
    }
  }

  const grant = form.grant_type;

  if (grant === 'authorization_code') {
    if (!client.grant_types.includes('authorization_code')) {
      return fail('authorization_code', { error: 'unauthorized_client' }, 400);
    }
    const { code, code_verifier, redirect_uri } = form;
    if (!code || !code_verifier || !redirect_uri) {
      return fail('authorization_code', { error: 'invalid_request' }, 400);
    }
    type CodeRow = {
      client_id: string; user_id: string; redirect_uri: string;
      scopes: OAuthScope[]; code_challenge: string; user_cv: number;
      rt: { raw: string } | null;
    };
    const row = await sql.begin<CodeRow | null>(async (tx): Promise<CodeRow | null> => {
      // The user row first, shared, then the code — the order a password
      // reset or deactivation takes (its UPDATE of users, then its DELETE of
      // the user's codes), so the two serialise instead of deadlocking. A
      // code redeemed against an in-flight reset either waits and finds the
      // code gone, or commits its whole grant (refresh token included) before
      // the reset's revocation runs over it. The user's live state, not the
      // code's, decides: a deactivated account or an access lost since consent
      // is refused or narrowed here, not left to the next rotation. The set is
      // read after the lock: one statement would join the locked row to the
      // role as it was before the wait.
      const u = (await tx<{ id: string; credential_version: number }[]>`
        SELECT id, credential_version FROM users
        WHERE id = (SELECT user_id FROM oauth_authorization_codes WHERE code_hash = ${sha256hex(code)})
        FOR SHARE
      `)[0];
      const holder = u ? await liveAccess(tx, u.id) : null;
      if (!u || !holder) return null;
      const r = (await tx<{
        client_id: string; user_id: string; redirect_uri: string;
        scopes: OAuthScope[]; code_challenge: string; expired: boolean;
        consumed_at: Date | null;
      }[]>`
        SELECT client_id, user_id, redirect_uri, scopes, code_challenge,
               (expires_at <= NOW()) AS expired, consumed_at
        FROM oauth_authorization_codes
        WHERE code_hash = ${sha256hex(code)}
        FOR UPDATE
        LIMIT 1
      `)[0];
      if (!r || r.consumed_at || r.expired) return null;
      if (r.client_id !== client.id) return null;
      // Stays an exact comparison even for loopback clients (RFC 6749 §4.1.3):
      // this is against the concrete URI recorded at /authorize, which already
      // carries the real ephemeral port. Don't route it through
      // redirectUriMatches — that would let a code minted for one port be
      // redeemed against another.
      if (r.redirect_uri !== redirect_uri) return null;
      if (!verifyChallenge(r.code_challenge, code_verifier)) return null;
      const scopes = restrictScopes(r.scopes, holder) as OAuthScope[];
      if (scopes.length === 0) return null;
      await tx`
        UPDATE oauth_authorization_codes
        SET consumed_at = NOW()
        WHERE code_hash = ${sha256hex(code)}
      `;
      const rt = client.grant_types.includes('refresh_token')
        ? await issueRefreshToken(tx, env, { clientId: client.id, userId: r.user_id, scopes })
        : null;
      return {
        client_id: r.client_id, user_id: r.user_id, redirect_uri: r.redirect_uri,
        scopes, code_challenge: r.code_challenge, user_cv: u.credential_version, rt,
      };
    });
    if (!row) {
      return fail('authorization_code', { error: 'invalid_grant' }, 400);
    }
    const at = await signAccessToken(env, {
      clientId: client.id, userId: row.user_id, scopes: row.scopes, credentialVersion: row.user_cv,
    });
    oauthGrantsTotal.inc({ grant_type: 'authorization_code', status: 'ok' });
    return c.json({
      access_token: at,
      token_type: 'Bearer',
      expires_in: Number.parseInt(env.OAUTH_ACCESS_TOKEN_TTL_SEC ?? '900', 10),
      refresh_token: row.rt?.raw,
      scope: row.scopes.join(' '),
    });
  }

  if (grant === 'refresh_token') {
    if (!client.grant_types.includes('refresh_token')) {
      return fail('refresh_token', { error: 'unauthorized_client' }, 400);
    }
    const raw = form.refresh_token;
    if (!raw) {
      return fail('refresh_token', { error: 'invalid_request' }, 400);
    }
    const res = await rotateRefreshToken(sql, env, raw, client.id);
    if (!res.ok) {
      return fail('refresh_token', { error: 'invalid_grant' }, 400);
    }
    const at = await signAccessToken(env, {
      clientId: client.id, userId: res.userId, scopes: res.scopes, credentialVersion: res.credentialVersion,
    });
    oauthGrantsTotal.inc({ grant_type: 'refresh_token', status: 'ok' });
    return c.json({
      access_token: at,
      token_type: 'Bearer',
      expires_in: Number.parseInt(env.OAUTH_ACCESS_TOKEN_TTL_SEC ?? '900', 10),
      refresh_token: res.raw,
      scope: res.scopes.join(' '),
    });
  }

  if (grant === 'client_credentials') {
    if (!client.grant_types.includes('client_credentials')) {
      return fail('client_credentials', { error: 'unauthorized_client' }, 400);
    }
    if (!client.secret_hash) {
      return fail('client_credentials', { error: 'invalid_client', detail: 'client_credentials requires a confidential client' }, 401);
    }
    const requested = (form.scope ?? '').split(' ').filter(Boolean);
    if (requested.length === 0) {
      return fail('client_credentials', { error: 'invalid_scope' }, 400);
    }
    for (const s of requested) {
      if (!client.scopes.includes(s) || USER_ONLY_SCOPES.has(s)) {
        return fail('client_credentials', { error: 'invalid_scope' }, 400);
      }
    }
    const at = await signAccessToken(env, {
      clientId: client.id, userId: null, scopes: requested as OAuthScope[],
    });
    oauthGrantsTotal.inc({ grant_type: 'client_credentials', status: 'ok' });
    return c.json({
      access_token: at,
      token_type: 'Bearer',
      expires_in: Number.parseInt(env.OAUTH_ACCESS_TOKEN_TTL_SEC ?? '900', 10),
      scope: requested.join(' '),
    });
  }

  // unsupported_grant_type: skip counter — labels assume a known grant_type
  // and we don't want to mint an 'unknown'-labeled series for malformed input.
  return c.json({ error: 'unsupported_grant_type' }, 400);
});

// RFC 7009 token revocation. Returns 200 even when the token is unknown so a
// client can blindly revoke without leaking which tokens exist.
oauth.post('/revoke', async (c) => {
  const form = await readFormBody(c);
  const creds = readClientCreds(c, form);
  const busy = tokenEndpointBusy(c, creds?.id);
  if (busy) return busy;
  if (!creds) return c.json({ error: 'invalid_client' }, 401);
  const sql = getDb(c.env);
  const client = await findOAuthClient(sql, creds.id);
  if (!client) return c.json({ error: 'invalid_client' }, 401);
  if (client.secret_hash && !(await verifyClientSecret(client, creds.secret ?? ''))) {
    return c.json({ error: 'invalid_client' }, 401);
  }
  const raw = form.token;
  if (!raw) return c.json({}, 200);
  const row = (await sql<{ family_id: string; client_id: string }[]>`
    SELECT family_id, client_id FROM oauth_refresh_tokens
    WHERE token_hash = ${sha256hex(raw)} LIMIT 1
  `)[0];
  if (row && row.client_id === client.id) {
    await revokeRefreshFamily(sql, row.family_id, 'manual');
  }
  return c.json({}, 200);
});

function hostOf(uri: string): string | null {
  try { return new URL(uri).host; } catch { return null; }
}

oauth.get('/authorize/pending/:req', authMiddleware, async (c) => {
  const sql = getDb(c.env);
  const row = (await sql<{
    client_id: string; redirect_uri: string; scopes: string[];
    code_challenge: string; state: string | null;
  }[]>`
    SELECT client_id, redirect_uri, scopes, code_challenge, state
    FROM oauth_pending_consent
    WHERE req = ${c.req.param('req')} AND expires_at > NOW()
      AND user_id_from_cookie = ${c.var.user.id}
    LIMIT 1
  `)[0];
  if (!row) return c.json({ error: 'expired_or_unknown' }, 404);
  const client = await findOAuthClient(sql, row.client_id);
  if (!client) return c.json({ error: 'invalid_client' }, 400);
  return c.json({
    clientId: row.client_id,
    clientName: client.name,
    redirectUri: row.redirect_uri,
    // The name is whatever the registrant typed — anyone can register a
    // client called "Claude". Where the code will be sent, and whether a
    // manager made the client or it registered itself, are what the person
    // approving can actually check.
    redirectHost: hostOf(row.redirect_uri),
    selfRegistered: client.created_by === null,
    scopes: row.scopes,
    codeChallenge: row.code_challenge,
    state: row.state,
  });
});

// ── /api/oauth/clients (admin) ──────────────────────────────────────────────
// Cookie-authed, manager-only. Surfaces the OAuth client list to the Settings
// > Connectors tab and lets managers mint service clients (for the market
// scraper) or revoke existing ones. The mutating verbs go through csrfGuard
// like every other /api/* route — this surface is NOT exempt.
const VALID_GRANT_TYPES = ['authorization_code', 'refresh_token', 'client_credentials'] as const;

export const oauthAdmin = new Hono<{ Bindings: Env; Variables: { user: User } }>()
  .use('*', authMiddleware)
  // A service client has no person behind it to limit, so only whoever manages
  // access may list or mint one.
  .use('*', requireAccess('access.manage'))
  .get('/', async (c) => {
    const sql = getDb(c.env);
    const rows = await listOAuthClients(sql);
    // Separate aggregate keeps listOAuthClients pure — admin UI is the only
    // surface that wants last_used_at, so the join doesn't belong in the helper.
    // last_used_at counts revoked tokens too: rotation revokes the token it
    // replaces, so filtering them out reports a connector whose family was
    // later killed as having never signed in at all.
    const activity = await sql<{ client_id: string; last_used_at: Date; live: number }[]>`
      SELECT client_id,
             MAX(created_at) AS last_used_at,
             COUNT(*) FILTER (WHERE revoked_at IS NULL)::int AS live
      FROM oauth_refresh_tokens
      GROUP BY client_id
    `;
    const activityByClient = new Map(activity.map(r => [r.client_id, r]));
    return c.json({
      // With DCR on, connectors mint their own client and the Settings form for
      // doing it by hand is dead UI — so the page hides it unless it's needed.
      dcrOpen: dcrEnabled(c.env),
      clients: rows.map(r => ({
        id: r.id,
        name: r.name,
        scopes: r.scopes,
        grantTypes: r.grant_types,
        redirectUris: r.redirect_uris,
        selfRegistered: r.created_by === null,
        createdAt: r.created_at,
        lastUsedAt: activityByClient.get(r.id)?.last_used_at ?? null,
        // What the cleanup sweep goes by: a connector with no live refresh
        // token can't reach anything again without a fresh authorization.
        hasLiveGrant: (activityByClient.get(r.id)?.live ?? 0) > 0,
      })),
    });
  })
  .post('/', async (c) => {
    const body = (await c.req.json().catch(() => null)) as null | {
      name?: string;
      redirectUris?: string[];
      grantTypes?: string[];
      scopes?: string[];
      public?: boolean;
    };
    if (!body?.name) return c.json({ error: 'name required' }, 400);
    const grantTypes = body.grantTypes ?? ['client_credentials'];
    const scopes = body.scopes ?? ['market:read'];
    for (const g of grantTypes) {
      if (!VALID_GRANT_TYPES.includes(g as typeof VALID_GRANT_TYPES[number])) {
        return c.json({ error: `invalid grant_type: ${g}` }, 400);
      }
    }
    for (const s of scopes) {
      if (!OAUTH_SCOPES.includes(s as OAuthScope)) {
        return c.json({ error: `invalid scope: ${s}` }, 400);
      }
      if (grantTypes.includes('client_credentials') && (USER_ONLY_SCOPES.has(s) || BRIDGED_SCOPES.has(s))) {
        return c.json({ error: `${s} needs a person behind the token: a client_credentials client cannot hold it` }, 400);
      }
    }
    // Same allowlist DCR enforces — being a manager shouldn't buy the ability to
    // point a client at a javascript: or data: URI.
    const redirectUris = body.redirectUris ?? [];
    for (const r of redirectUris) {
      if (!isValidRedirectUri(r)) return c.json({ error: `invalid redirect_uri: ${r}` }, 400);
    }
    // A connector client with no callback can never complete a code flow, so
    // reject it here rather than at the first confusing /authorize 400.
    if (grantTypes.includes('authorization_code') && redirectUris.length === 0) {
      return c.json({ error: 'redirectUris required for authorization_code clients' }, 400);
    }
    const out = await createOAuthClient(getDb(c.env), {
      name: body.name,
      redirectUris,
      grantTypes,
      scopes,
      createdBy: c.var.user.id,
      public: body.public ?? false,
    });
    return c.json({ ...out, name: body.name, grantTypes, scopes, redirectUris }, 201);
  })
  // Registered before '/:id' — Hono matches in order, so the param route would
  // otherwise swallow this and try to revoke a client literally named "unused".
  .delete('/unused', async (c) => {
    const sql = getDb(c.env);
    // Dead = no live refresh token: either the connector never finished a
    // sign-in, or the family it got has since been revoked, which it cannot
    // undo without registering again. Matching on "never had one at all" left
    // the second kind listed forever while the button still counted it.
    // client_credentials clients are exempt — that grant mints access tokens
    // only, so a healthy scraper has no refresh token to show for itself.
    // The hour of grace protects a connector that has registered but not
    // finished its consent yet; without it, cleaning up mid-setup silently
    // breaks the flow the user is in. The predicate already excludes every
    // client with a live family, so there is nothing to cascade.
    const stale = await sql<{ id: string }[]>`
      UPDATE oauth_clients c SET revoked_at = NOW()
      WHERE c.revoked_at IS NULL
        AND c.created_at < NOW() - INTERVAL '1 hour'
        AND NOT ('client_credentials' = ANY(c.grant_types))
        AND NOT EXISTS (
          SELECT 1 FROM oauth_refresh_tokens rt
          WHERE rt.client_id = c.id AND rt.revoked_at IS NULL
        )
      RETURNING c.id
    `;
    return c.json({ revoked: stale.length });
  })
  .delete('/:id', async (c) => {
    await revokeOAuthClient(getDb(c.env), c.req.param('id'));
    return c.json({ ok: true });
  });
