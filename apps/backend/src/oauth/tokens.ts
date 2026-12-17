import { createPrivateKey, createPublicKey, randomBytes, type KeyObject } from 'node:crypto';
import { exportPKCS8, generateKeyPair, jwtVerify, SignJWT } from 'jose';
import type postgres from 'postgres';
import { sha256hex } from '../auth';
import type { AccessKey } from '@recycle-erp/shared';
import type { SqlLike } from '../db';
import { liveAccess } from '../lib/access';
import type { Env, OAuthScope } from '../types';
import { oauthRefreshRevocationsTotal } from '../metrics';

type AnySql = SqlLike;

const sec = (n?: string, d?: number) => Number.parseInt(n ?? String(d), 10) || (d ?? 0);

// Operator stores Ed25519 private keys in env as base64-encoded PKCS#8 PEM so
// .env doesn't have to wrap multi-line values.
export async function generateSigningKey(): Promise<string> {
  const { privateKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
  const pem = await exportPKCS8(privateKey);
  return Buffer.from(pem).toString('base64');
}

// jose's importPKCS8 only yields a "private" CryptoKey, which can sign but not
// verify. Round-tripping through node's KeyObject lets us derive the matching
// public key for verification from the same env-stored secret.
//
// Parsed keys are cached per env value because every bearer request verifies
// a token. Only successful parses are stored, so a malformed key keeps
// throwing on every call exactly as it would uncached.
const privateKeyCache = new Map<string, KeyObject>();
const publicKeyCache = new Map<string, KeyObject>();

function loadPrivateKey(b64: string): KeyObject {
  let key = privateKeyCache.get(b64);
  if (!key) {
    key = createPrivateKey(Buffer.from(b64, 'base64').toString('utf8'));
    privateKeyCache.set(b64, key);
  }
  return key;
}

function loadPublicKey(b64: string): KeyObject {
  let key = publicKeyCache.get(b64);
  if (!key) {
    key = createPublicKey(loadPrivateKey(b64));
    publicKeyCache.set(b64, key);
  }
  return key;
}

// Deterministic short kid derived from the key bytes; lets the verifier pick
// the matching key from the ring without exposing the key itself.
function keyKid(b64: string): string {
  return sha256hex(b64).slice(0, 16);
}

export type AccessClaims = {
  iss: string;
  sub: string | null;
  cid: string;
  scopes: OAuthScope[];
  jti: string;
  exp: number;
  iat: number;
  // users.credential_version at mint time; absent for service clients and for
  // tokens minted before the claim existed. bearerGuard refuses a user token
  // whose version has moved on (a password change or deactivation).
  cv?: number;
  aud: 'recycle-erp-api';
};

export async function signAccessToken(env: Env, input: {
  clientId: string; userId: string | null; scopes: OAuthScope[];
  credentialVersion?: number | null;
}): Promise<string> {
  if (!env.OAUTH_SIGNING_KEY_CURRENT) throw new Error('OAUTH_SIGNING_KEY_CURRENT not set');
  const key = loadPrivateKey(env.OAUTH_SIGNING_KEY_CURRENT);
  const kid = keyKid(env.OAUTH_SIGNING_KEY_CURRENT);
  const ttl = sec(env.OAUTH_ACCESS_TOKEN_TTL_SEC, 900);
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    cid: input.clientId, scopes: input.scopes,
    ...(input.credentialVersion != null ? { cv: input.credentialVersion } : {}),
  })
    .setProtectedHeader({ alg: 'EdDSA', typ: 'at+jwt', kid })
    .setIssuedAt(now)
    .setExpirationTime(now + ttl)
    .setIssuer(env.OAUTH_ISSUER_URL ?? '')
    .setAudience('recycle-erp-api')
    .setSubject(input.userId ?? '')
    .setJti(randomBytes(16).toString('hex'))
    .sign(key);
}

export async function verifyAccessToken(env: Env, token: string): Promise<AccessClaims | null> {
  const candidates = [env.OAUTH_SIGNING_KEY_CURRENT, env.OAUTH_SIGNING_KEY_PREVIOUS]
    .filter((s): s is string => Boolean(s));
  for (const b64 of candidates) {
    try {
      const key = loadPublicKey(b64);
      const { payload } = await jwtVerify(token, key, {
        issuer: env.OAUTH_ISSUER_URL ?? '',
        audience: 'recycle-erp-api',
      });
      return {
        iss: payload.iss as string,
        sub: (payload.sub as string) || null,
        cid: payload.cid as string,
        scopes: payload.scopes as OAuthScope[],
        jti: payload.jti as string,
        exp: payload.exp as number,
        iat: payload.iat as number,
        ...(typeof payload.cv === 'number' ? { cv: payload.cv } : {}),
        aud: 'recycle-erp-api',
      };
    } catch { /* try next key in ring */ }
  }
  return null;
}

const opaqueToken = () => randomBytes(32).toString('hex');

// Interactive grants are ceilinged by what the person holds: a Manager can
// grant any scope; anyone else only market prices, and only with the Market
// access (their MCP use case is price lookup — sell-order data stays
// manager-only, reads included). Applied at consent time and re-derived from
// the live set on every refresh rotation. Service clients (no user) are
// untouched — their scopes are minted by a manager.
export function restrictScopes(
  scopes: string[], who: { role?: string; access: readonly AccessKey[] },
): string[] {
  if (who.role === 'manager') return scopes;
  return who.access.includes('market.view') ? scopes.filter(s => s === 'market:read') : [];
}

export type IssueRefreshInput = {
  clientId: string;
  userId: string | null;
  scopes: OAuthScope[];
  familyId?: string;
  parentId?: number;
};

export async function issueRefreshToken(
  sql: AnySql,
  env: Env,
  input: IssueRefreshInput,
): Promise<{ raw: string; familyId: string; id: number }> {
  const raw = opaqueToken();
  const familyId = input.familyId ?? crypto.randomUUID();
  const ttl = sec(env.OAUTH_REFRESH_TOKEN_TTL_SEC, 2_592_000);
  const exp = new Date(Date.now() + ttl * 1000);
  const rows = await sql<{ id: number }[]>`
    INSERT INTO oauth_refresh_tokens
      (token_hash, client_id, user_id, scopes, family_id, parent_id, expires_at)
    VALUES
      (${sha256hex(raw)}, ${input.clientId}, ${input.userId}, ${input.scopes},
       ${familyId}, ${input.parentId ?? null}, ${exp})
    RETURNING id
  `;
  return { raw, familyId, id: rows[0].id };
}

export type RotateRefreshResult =
  | {
      ok: true; raw: string; clientId: string; userId: string | null; scopes: OAuthScope[];
      familyId: string; credentialVersion: number | null;
    }
  | { ok: false; reason: 'not_found' | 'expired' | 'revoked' | 'reused' };

// `expectedClientId` is the client that authenticated at /token. A token held
// by a different client is refused before anything is written: otherwise any
// registered client presenting a stolen token would rotate it, or trip the
// reuse path and burn the owner's whole family.
export async function rotateRefreshToken(
  sql: postgres.Sql,
  env: Env,
  raw: string,
  expectedClientId: string,
): Promise<RotateRefreshResult> {
  return sql.begin<RotateRefreshResult>(async (tx) => {
    // The user's row first, as everything that ends their grants takes it: a
    // rotation under way would otherwise insert a successor the revoke can't
    // see, and the grant would outlive it.
    await tx`
      SELECT 1 FROM users
      WHERE id = (SELECT user_id FROM oauth_refresh_tokens WHERE token_hash = ${sha256hex(raw)})
      FOR SHARE`;
    const row = (await tx<{
      id: number; client_id: string; user_id: string | null; scopes: OAuthScope[];
      family_id: string; revoked_at: Date | null; expired: boolean;
      user_cv: number | null;
    }[]>`
      SELECT rt.id, rt.client_id, rt.user_id, rt.scopes, rt.family_id, rt.revoked_at,
             (rt.expires_at <= NOW()) AS expired,
             u.credential_version AS user_cv
      FROM oauth_refresh_tokens rt
      LEFT JOIN users u ON u.id = rt.user_id
      WHERE rt.token_hash = ${sha256hex(raw)}
      FOR UPDATE OF rt
      LIMIT 1
    `)[0];
    if (!row || row.client_id !== expectedClientId) return { ok: false, reason: 'not_found' };
    if (row.revoked_at) {
      // Token-theft signal: someone replayed an already-rotated token.
      await revokeRefreshFamily(tx, row.family_id, 'reuse');
      return { ok: false, reason: 'reused' };
    }
    if (row.expired) return { ok: false, reason: 'expired' };
    const holder = row.user_id ? await liveAccess(tx, row.user_id) : null;
    // Liveness: a deactivated (or deleted) user must not keep minting access
    // tokens via rotation — kill the family so the grant dies with the account.
    if (row.user_id && !holder) {
      await revokeRefreshFamily(tx, row.family_id, 'manual');
      return { ok: false, reason: 'revoked' };
    }
    // Re-derive the scope ceiling from what the user holds now, so a grant
    // narrows on the next rotation instead of living on as consented.
    const scopes = holder ? (restrictScopes(row.scopes, holder) as OAuthScope[]) : row.scopes;
    await tx`UPDATE oauth_refresh_tokens SET revoked_at = NOW() WHERE id = ${row.id}`;
    const next = await issueRefreshToken(tx, env, {
      clientId: row.client_id,
      userId: row.user_id,
      scopes,
      familyId: row.family_id,
      parentId: row.id,
    });
    return {
      ok: true, raw: next.raw, clientId: row.client_id, userId: row.user_id,
      scopes, familyId: row.family_id, credentialVersion: row.user_cv,
    };
  });
}

export type RevokeReason = 'reuse' | 'manual' | 'client_revoked';

export async function revokeRefreshFamily(
  sql: AnySql,
  familyId: string,
  reason: RevokeReason = 'manual',
): Promise<void> {
  await sql`
    UPDATE oauth_refresh_tokens SET revoked_at = NOW()
    WHERE family_id = ${familyId} AND revoked_at IS NULL
  `;
  oauthRefreshRevocationsTotal.inc({ reason });
}

// Kill every OAuth grant a user holds. Offboarding and password resets must
// close this path too — revoking only the cookie refresh_tokens would leave
// MCP/API access alive indefinitely through rotation. An authorization code
// not yet redeemed goes with them: within its ten minutes it would otherwise
// mint a fresh grant after the reset.
export async function revokeUserOAuthTokens(sql: AnySql, userId: string): Promise<void> {
  await sql`
    UPDATE oauth_refresh_tokens SET revoked_at = NOW()
    WHERE user_id = ${userId} AND revoked_at IS NULL
  `;
  await sql`
    DELETE FROM oauth_authorization_codes
    WHERE user_id = ${userId} AND consumed_at IS NULL
  `;
  oauthRefreshRevocationsTotal.inc({ reason: 'manual' });
}
