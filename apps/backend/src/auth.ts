// JWT + bcrypt helpers. The access token is a short-lived (60 minute) JWT
// signed HS256 with env.JWT_SECRET and delivered only via the httpOnly `at`
// cookie (never in the response body). A separate opaque refresh token,
// delivered via the httpOnly `rt` cookie and rotated on each use, is used to
// mint fresh access tokens.

import { createHash, randomBytes } from 'node:crypto';
import jwt from '@tsndr/cloudflare-worker-jwt';
import bcrypt from 'bcryptjs';
import { withBcryptSlot } from './lib/bcryptGate';
import type { Context, MiddlewareHandler } from 'hono';
import { setCookie, deleteCookie, getCookie } from 'hono/cookie';
import type postgres from 'postgres';
import { getDb, type SqlLike } from './db';
import { accessCols, liveAccess, previewCol, withAccess, type RawUser } from './lib/access';
import { gateMode, passesGate } from './lib/accessGate';
import { addLogContext } from './lib/log';
import { bridgedUser } from './mcp/bridge';
import type { Env, User } from './types';

const isProd = (env: Env) => env.NODE_ENV === 'production';

// Access-token lifetime, and the `at` cookie's — the two must agree or the
// cookie evaporates while the JWT inside it is still valid, or the reverse.
//
// Raised from 15 minutes (2026-09-03). At 15, four out of five app loads opened
// with the whole bootstrap 401ing, a refresh, and a retry — three serial round
// trips of blank screen — because a user who steps away for a coffee comes back
// past the deadline. What actually bounds a stolen cookie is the rotating
// refresh family and its reuse-revocation, not this number; and deactivating a
// user or changing their password still takes effect on their very next
// request, because authMiddleware re-checks `active` and `tokens_valid_after`
// every time rather than trusting the JWT.
const TOKEN_TTL_SEC = 60 * 60;

export function setAuthCookies(c: Context, env: Env, accessJwt: string, refreshRaw: string) {
  const secure = isProd(env);
  setCookie(c, 'at', accessJwt, { httpOnly: true, sameSite: 'Lax', secure, path: '/', maxAge: TOKEN_TTL_SEC });
  setCookie(c, 'rt', refreshRaw, { httpOnly: true, sameSite: 'Lax', secure, path: '/api/auth', maxAge: 14 * 24 * 60 * 60 });
}

export function clearAuthCookies(c: Context, env: Env) {
  const secure = isProd(env);
  deleteCookie(c, 'at', { path: '/', secure });
  deleteCookie(c, 'rt', { path: '/api/auth', secure });
}

export async function hashPassword(plain: string): Promise<string> {
  return withBcryptSlot(() => bcrypt.hash(plain, 10));
}

export function generateTempPassword(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, b => alphabet[b % alphabet.length]).join('');
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return withBcryptSlot(() => bcrypt.compare(plain, hash));
}

/**
 * Whole seconds on the app clock: what signToken stamps as `iat`, and what a
 * password change stores as `users.tokens_valid_after`. With both on one clock
 * at one resolution, a token minted after the change can never compare as
 * older, whatever the database clock says.
 */
export const epochSeconds = (): number => Math.floor(Date.now() / 1000);

// `fid` names the refresh family this access token was minted alongside. The
// `rt` cookie is scoped to /api/auth, so outside that path this claim is the
// only way a request can tell which session it belongs to — and the way the
// token dies with the session: once the family is revoked (logout, or a
// replayed refresh token) authMiddleware refuses it instead of letting it
// live out its hour. A token without the claim predates it and is refused.
// `cv` is the users.credential_version the token was minted under: a
// password change or deactivation bumps it, and authMiddleware refuses a
// token whose version has moved on. The second-resolution tokens_valid_after
// check stays beside it for tokens minted before the claim existed.
export async function signToken(
  env: Env,
  user: { id: string; email: string; role: string; credentialVersion: number },
  familyId?: string,
): Promise<string> {
  const now = epochSeconds();
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      role: user.role,
      cv: user.credentialVersion,
      ...(familyId ? { fid: familyId } : {}),
      iss: env.JWT_ISSUER ?? 'recycle-erp',
      iat: now,
      exp: now + TOKEN_TTL_SEC,
    },
    env.JWT_SECRET,
  );
}

export type AccessTokenPayload = {
  sub: string; role?: string; fid?: string; cv?: number; iat: number;
};

export async function verifyToken(env: Env, token: string): Promise<AccessTokenPayload | null> {
  try {
    // verify() returns the decoded token when valid, undefined when not — no
    // need for a second decode() parse.
    const decoded = await jwt.verify<{ sub: string; role?: string; fid?: string; cv?: number }>(
      token, env.JWT_SECRET,
    );
    if (!decoded) return null;
    const { payload } = decoded;
    // signToken always stamps iat; a token without one can't be placed
    // against a password change, so it isn't honoured.
    if (typeof payload.iat !== 'number') return null;
    return {
      ...payload, iat: payload.iat,
      ...(typeof payload.cv === 'number' ? { cv: payload.cv } : {}),
    };
  } catch {
    return null;
  }
}

// Whether the session behind a verified token still stands, for a query on
// `users`: stale = minted before the credentials last changed; sessionLive =
// its refresh family is neither revoked nor expired.
const sessionCols = (sql: SqlLike, payload: AccessTokenPayload) => sql`
  ((tokens_valid_after IS NOT NULL
     AND to_timestamp(${payload.iat}) < tokens_valid_after)
   OR (${payload.cv ?? null}::int IS NOT NULL
       AND credential_version <> ${payload.cv ?? null}::int)) AS stale,
  EXISTS (
    SELECT 1 FROM refresh_tokens rt
    WHERE rt.family_id = ${payload.fid ?? null}::uuid
      AND rt.revoked_at IS NULL AND rt.expires_at > NOW()
  ) AS "sessionLive"`;

/**
 * For a write that outlives the session making it, such as approving a
 * connector: takes the caller's row as whatever ends their sessions does, then
 * asks again whether this one still stands. authMiddleware's answer is from
 * before the wait. Null when it doesn't; otherwise what the caller holds now.
 */
export async function holdSessionTx(
  tx: SqlLike, env: Env, at: string, userId: string,
): Promise<Awaited<ReturnType<typeof liveAccess>>> {
  const payload = await verifyToken(env, at);
  if (payload?.sub !== userId) return null;
  await tx`SELECT 1 FROM users WHERE id = ${userId} FOR SHARE`;
  // Its own statement: one that waited for the row would still read the
  // refresh tokens as they were before the wait.
  const [row] = await tx<{ stale: boolean; sessionLive: boolean }[]>`
    SELECT ${sessionCols(tx, payload)} FROM users WHERE id = ${userId}`;
  return row && !row.stale && row.sessionLive ? liveAccess(tx, userId) : null;
}

// Hono middleware: reads the access JWT from the httpOnly `at` cookie, looks
// up the user, and attaches it as c.var.user. 401s if missing/invalid.
export const authMiddleware: MiddlewareHandler<{
  Bindings: Env;
  Variables: { user: User };
}> = async (c, next) => {
  // A path registered bare beside its `/*` runs this twice; the first pass
  // settled who is calling and what they may reach.
  if (c.get('user')) return next();
  // An MCP tool reading through a GET handler (mcp/bridge.ts). bearerGuard
  // already checked the token, its client and the user; only that module can
  // put a Request in this map.
  const bridged = bridgedUser(c.req.raw);
  if (bridged) {
    c.set('user', bridged);
    addLogContext({ userId: bridged.id });
    if (!(await mayCall(c))) return c.json({ error: 'Forbidden' }, 403);
    return next();
  }
  const token = getCookie(c, 'at') || '';
  if (!token) return c.json({ error: 'Missing auth token' }, 401);

  const payload = await verifyToken(c.env, token);
  if (!payload) return c.json({ error: 'Invalid auth token' }, 401);

  const sql = getDb(c.env);
  const rows = await sql<(RawUser & { stale: boolean; sessionLive: boolean })[]>`
    SELECT id, email, name, initials, role, team, language,
           default_warehouse_id AS "defaultWarehouseId",
           COALESCE(preferences, '{}'::jsonb) AS preferences,
           ${accessCols(sql)},
           ${previewCol(sql)},
           ${sessionCols(sql, payload)}
    FROM users
    WHERE id = ${payload.sub} AND active = TRUE
    LIMIT 1
  `;
  if (rows.length === 0) return c.json({ error: 'User not found' }, 401);
  const { stale, sessionLive, ...row } = rows[0];
  // Minted before the credentials last changed, or after its session ended.
  // A plain 401, so a session that kept its refresh family (the one that made
  // the change) refreshes past it.
  if (stale || !sessionLive) return c.json({ error: 'Session expired' }, 401);

  const user = withAccess(row);
  c.set('user', user);
  addLogContext({ userId: user.id });
  if (!(await mayCall(c))) return c.json({ error: 'Forbidden' }, 403);
  await next();
};

// While the access gate only logs, the eBay operator's own list below still
// holds; once it refuses, the gate covers the operator with everyone else.
async function mayCall(c: Context<{ Bindings: Env; Variables: { user: User } }>): Promise<boolean> {
  const mode = await gateMode(getDb(c.env));
  if (mode === 'log' && c.var.user.role === 'ebay' && !ebayRoleMayCall(c.req.method, c.req.path)) return false;
  return passesGate(c, mode);
}

// The eBay operator is denied by default, here, because many routes check only
// for 'manager' where they mean to let a purchaser in: anything that isn't the
// eBay desk or what the app shell reads on boot stays out of reach, including
// routes added later that forget this role exists.
const EBAY_ROLE_GETS = new Set(['/api/lookups', '/api/workspace', '/api/warehouses', '/api/members/names']);
const EBAY_ROLE_POSTS = new Set(['/api/client-errors', '/api/client-timings', '/api/notifications/mark-read']);

function ebayRoleMayCall(method: string, path: string): boolean {
  const under = (prefix: string) => path === prefix || path.startsWith(prefix + '/');
  if (under('/api/ebay') || under('/api/me')) return true;
  if (method === 'GET' && (EBAY_ROLE_GETS.has(path) || path === '/api/notifications')) return true;
  return method === 'POST' && EBAY_ROLE_POSTS.has(path);
}

// ── Refresh tokens ────────────────────────────────────────────────────────
// Opaque random tokens stored hashed; rotated on each use. Reusing an already
// rotated token revokes the whole family (token-theft detection).

type AnySql = SqlLike;

const REFRESH_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const sha256hex = (s: string): string => createHash('sha256').update(s).digest('hex');

export async function issueRefresh(
  sql: AnySql,
  userId: string,
  familyId?: string,
): Promise<{ raw: string; familyId: string }> {
  const raw = randomBytes(32).toString('hex');
  const fam = familyId ?? crypto.randomUUID();
  const expires = new Date(Date.now() + REFRESH_TTL_MS);
  await sql`INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
            VALUES (${userId}, ${sha256hex(raw)}, ${fam}, ${expires})`;
  return { raw, familyId: fam };
}

export type RotateResult =
  | { ok: true; userId: string; raw: string; familyId: string }
  | { ok: false };

// Always called with the pooled client (route + tests); it opens its own
// transaction for the row-locked rotate, so the param is the pool Sql.
export async function rotateRefresh(sql: postgres.Sql, raw: string): Promise<RotateResult> {
  // The whole check-then-rotate must be atomic: take a row lock on the
  // refresh_tokens row (FOR UPDATE OF rt) inside a transaction so two
  // concurrent presentations of the same token serialize — the first
  // rotates, the second then sees revoked_at set and hits the reuse/theft
  // path instead of minting a second live successor. Passing an existing
  // TransactionSql just opens a savepoint, which is fine.
  return sql.begin<RotateResult>(async (tx) => {
    // The member's row first, as everything that ends their sessions takes it:
    // a rotation under way would otherwise insert a successor the revoke
    // can't see, and the session would outlive it.
    await tx`
      SELECT 1 FROM users
      WHERE id = (SELECT user_id FROM refresh_tokens WHERE token_hash = ${sha256hex(raw)})
      FOR SHARE`;
    const row = (await tx<{
      id: string;
      user_id: string;
      family_id: string;
      revoked_at: Date | null;
      expired: boolean;
      active: boolean;
    }[]>`
      SELECT rt.id, rt.user_id, rt.family_id, rt.revoked_at,
             (rt.expires_at <= NOW()) AS expired, u.active AS active
      FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id
      WHERE rt.token_hash = ${sha256hex(raw)}
      FOR UPDATE OF rt
      LIMIT 1`)[0];
    if (!row) return { ok: false };
    if (row.revoked_at) { await revokeFamily(tx, row.family_id); return { ok: false }; }
    if (row.expired || !row.active) return { ok: false };
    await tx`UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = ${row.id}`;
    const next = await issueRefresh(tx, row.user_id, row.family_id);
    return { ok: true, userId: row.user_id, raw: next.raw, familyId: row.family_id };
  });
}

export async function revokeFamily(sql: AnySql, familyId: string): Promise<void> {
  await sql`UPDATE refresh_tokens SET revoked_at = NOW()
            WHERE family_id = ${familyId} AND revoked_at IS NULL`;
}

export async function revokeUserRefreshTokens(sql: AnySql, userId: string): Promise<void> {
  await sql`UPDATE refresh_tokens SET revoked_at = NOW()
            WHERE user_id = ${userId} AND revoked_at IS NULL`;
}
