import { createHash, randomBytes } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { authMiddleware } from '../auth';
import { getDb } from '../db';
import { getIdentityUser, EbayClient } from '../ebay/client';
import { ebayConfig, ebayEnvironment } from '../ebay/config';
import {
  ebayFailure, ebayTokenCache, missingDefaults, pickAccountDefaults, TOKEN_UNREADABLE, tokenOpens, type ConnectionRow,
} from '../ebay/connection';
import { consentUrl, EBAY_SCOPES, EbayOAuthError, exchangeCode, mintAppToken } from '../ebay/oauth';
import { browseKeys, ebayAppKeysKey, productionConfig, removeBrowseKeys, storeBrowseKeys } from '../ebay/appKeys';
import {
  SoldApiError, soldPriceKey, soldPriceSealKey, soldUsage, storeSoldPriceKey, type SoldUsage,
} from '../ebay/soldPrices';
import { syncEbayOrders } from '../ebay/sync';
import { requireAccess } from '../lib/access';
import { log } from '../lib/log';
import { requireManager } from '../lib/role';
import { ebayKey, seal } from '../lib/sealed';
import type { Env, User } from '../types';

// Settings ▸ eBay: the seller account the desk publishes to and the sync reads
// orders from. Manager-only. Mounted at /api/ebay ahead of routes/ebay.ts,
// whose router-wide role gate would otherwise run first; the OAuth callback is
// left out of the /api/ebay/* authMiddleware (index.ts) and checks the session
// itself, so an expired one lands back on the page instead of on a JSON 401.
// No response here ever carries a token.
const app = new Hono<{ Bindings: Env; Variables: { user: User } }>();
const ebayLog = log.child({ module: 'ebay-oauth' });

const STATE_TTL_MIN = 10;
const RECONNECT_WARN_DAYS = 30;
const DAY_MS = 86_400_000;
// Lets the consent also name the seller's username. A token is only ever
// minted later for EBAY_SCOPES, which every call the ERP makes needs.
const IDENTITY_SCOPE = 'https://api.ebay.com/oauth/api_scope/commerce.identity.readonly';

const hashState = (s: string) => createHash('sha256').update(s).digest('hex');

/** Where the callback sends the browser: the SPA's Settings ▸ eBay with an outcome flag. */
export const settingsUrl = (outcome: { ok: true } | { error: string }) =>
  '/#/settings?section=ebay&' + ('ok' in outcome ? 'ebay=connected' : `ebay=error&reason=${encodeURIComponent(outcome.error)}`);

async function connectionJson(c: Context<{ Bindings: Env; Variables: { user: User } }>) {
  const sql = getDb(c.env);
  const cfg = ebayConfig(c.env);
  const environment = ebayEnvironment(c.env);
  const key = ebayKey(c.env);
  const [row] = await sql<(ConnectionRow & { connected_by_name: string | null })[]>`
    SELECT ec.*, u.name AS connected_by_name
    FROM ebay_connection ec LEFT JOIN users u ON u.id = ec.connected_by WHERE ec.id = 1
  `;
  const conn = row && row.environment === environment ? row : null;
  const now = Date.now();
  const [{ n: publishedListings }] = await sql<{ n: number }[]>`
    SELECT COUNT(*)::int AS n FROM ebay_listings
    WHERE ebay_offer_id IS NOT NULL AND status IN ('Queued', 'Listed')
  `;
  return {
    // Listings the API published: ending one needs this account to own its offer.
    publishedListings,
    configured: cfg !== null,
    keyAvailable: key !== null,
    // False when EBAY_KEY changed since the account was connected.
    tokenReadable: conn ? (key !== null && tokenOpens(conn.refresh_token_sealed, key)) : null,
    environment,
    connected: conn !== null,
    // A row made with the other keyset: it has to be connected again here.
    otherEnvironment: row && !conn ? row.environment : null,
    account: conn ? { userId: conn.ebay_user_id, username: conn.ebay_username } : null,
    marketplaceId: conn?.marketplace_id ?? null,
    refreshTokenExpiresAt: conn?.refresh_token_expires_at ?? null,
    reconnectSoon: conn ? conn.refresh_token_expires_at.getTime() - now < RECONNECT_WARN_DAYS * DAY_MS : false,
    expired: conn ? conn.refresh_token_expires_at.getTime() <= now : false,
    defaults: conn ? {
      merchantLocationKey: conn.merchant_location_key,
      fulfillmentPolicyId: conn.fulfillment_policy_id,
      paymentPolicyId: conn.payment_policy_id,
      returnPolicyId: conn.return_policy_id,
    } : null,
    missingDefaults: conn ? missingDefaults(conn) : [],
    setupIssues: conn?.setup_issues ?? [],
    connectedAt: conn?.connected_at ?? null,
    connectedBy: conn?.connected_by ? { id: conn.connected_by, name: conn.connected_by_name } : null,
    sync: conn ? {
      lastSyncAt: conn.last_sync_at,
      lastError: conn.last_error,
      lastResult: conn.last_result,
      cursor: conn.sync_cursor,
    } : null,
  };
}

app.get('/connection', requireManager, async (c) => c.json(await connectionJson(c)));

// Forgets the account: the sealed token goes, and with it publishing and the
// sync. Listings keep their eBay item numbers.
app.delete('/connection', requireManager, async (c) => {
  await getDb(c.env)`DELETE FROM ebay_connection WHERE id = 1`;
  ebayTokenCache.clear();
  return c.json({ ok: true });
});

// A full-page navigation from the Connect button, so every refusal after the
// role check goes back to the page rather than leaving a JSON body on screen.
app.get('/oauth/start', requireManager, async (c) => {
  const cfg = ebayConfig(c.env);
  if (!cfg) return c.redirect(settingsUrl({ error: 'not_configured' }), 302);
  if (!ebayKey(c.env)) return c.redirect(settingsUrl({ error: 'no_key' }), 302);
  const state = randomBytes(32).toString('base64url');
  const sql = getDb(c.env);
  await sql`DELETE FROM ebay_oauth_states WHERE expires_at < NOW()`;
  await sql`
    INSERT INTO ebay_oauth_states (state_hash, user_id, expires_at)
    VALUES (${hashState(state)}, ${c.var.user.id}, NOW() + make_interval(mins => ${STATE_TTL_MIN}))
  `;
  return c.redirect(consentUrl(cfg, state, [...EBAY_SCOPES, IDENTITY_SCOPE]), 302);
});

// eBay sends the browser here (the RuName's accept and decline URLs) with
// `code` and `state`. The state must be one this server issued, unexpired,
// unused, and issued to the manager whose session is completing it.
app.get('/oauth/callback', async (c) => {
  let authed = false;
  await authMiddleware(c, async () => { authed = true; });
  if (!authed) return c.redirect(settingsUrl({ error: 'session' }), 302);
  const user = c.var.user;

  const state = c.req.query('state') ?? '';
  const sql = getDb(c.env);
  const [st] = state
    ? await sql<{ user_id: string; live: boolean }[]>`
        DELETE FROM ebay_oauth_states WHERE state_hash = ${hashState(state)}
        RETURNING user_id, expires_at > NOW() AS live
      `
    : [];
  if (!st || !st.live || st.user_id !== user.id) return c.redirect(settingsUrl({ error: 'state' }), 302);
  if (user.role !== 'manager') return c.redirect(settingsUrl({ error: 'forbidden' }), 302);
  const cfg = ebayConfig(c.env);
  const key = ebayKey(c.env);
  if (!cfg || !key) return c.redirect(settingsUrl({ error: 'not_configured' }), 302);
  const code = c.req.query('code');
  if (!code) return c.redirect(settingsUrl({ error: 'declined' }), 302);

  let tokens;
  try {
    tokens = await exchangeCode(cfg, code);
  } catch (e) {
    if (!(e instanceof EbayOAuthError) && !ebayFailure(e)) throw e;
    ebayLog.warn('code exchange refused', { error: e instanceof Error ? e.message : String(e) });
    return c.redirect(settingsUrl({ error: 'exchange' }), 302);
  }

  // Both best effort: a connection without a username or a default still
  // works, and the card says what is missing.
  let identity: { userId: string | null; username: string | null } = { userId: null, username: null };
  try {
    const u = await getIdentityUser(cfg, tokens.accessToken);
    identity = { userId: u.userId ?? null, username: u.username ?? null };
  } catch (e) {
    if (!ebayFailure(e)) throw e;
    ebayLog.warn('identity lookup failed', { error: e instanceof Error ? e.message : String(e) });
  }
  const client = new EbayClient({ cfg, getAccessToken: async () => tokens.accessToken });
  const defaults = await pickAccountDefaults(client);

  const environment = ebayEnvironment(c.env);
  await sql`
    INSERT INTO ebay_connection (
      id, environment, refresh_token_sealed, refresh_token_expires_at, ebay_user_id, ebay_username,
      merchant_location_key, fulfillment_policy_id, payment_policy_id, return_policy_id, setup_issues,
      connected_by, connected_at, updated_at)
    VALUES (
      1, ${environment}, ${seal(tokens.refreshToken, key)}, ${tokens.refreshTokenExpiresAt},
      ${identity.userId}, ${identity.username},
      ${defaults.merchantLocationKey}, ${defaults.fulfillmentPolicyId}, ${defaults.paymentPolicyId},
      ${defaults.returnPolicyId}, ${sql.json(defaults.issues as never)}, ${user.id}, NOW(), NOW())
    ON CONFLICT (id) DO UPDATE SET
      environment = EXCLUDED.environment,
      refresh_token_sealed = EXCLUDED.refresh_token_sealed,
      refresh_token_expires_at = EXCLUDED.refresh_token_expires_at,
      ebay_user_id = EXCLUDED.ebay_user_id,
      ebay_username = EXCLUDED.ebay_username,
      merchant_location_key = EXCLUDED.merchant_location_key,
      fulfillment_policy_id = EXCLUDED.fulfillment_policy_id,
      payment_policy_id = EXCLUDED.payment_policy_id,
      return_policy_id = EXCLUDED.return_policy_id,
      setup_issues = EXCLUDED.setup_issues,
      connected_by = EXCLUDED.connected_by,
      connected_at = EXCLUDED.connected_at,
      updated_at = EXCLUDED.updated_at,
      -- Reconnecting the same account keeps its place in the order history;
      -- another account (or keyset) starts over. So does one eBay didn't
      -- name: unknown is not "the same" (= is NULL when either side is).
      sync_cursor = CASE
        WHEN ebay_connection.environment = EXCLUDED.environment
         AND ebay_connection.ebay_user_id = EXCLUDED.ebay_user_id
        THEN ebay_connection.sync_cursor END,
      last_error = NULL
  `;
  ebayTokenCache.clear();
  ebayLog.info('eBay account connected', {
    environment, username: identity.username, missingDefaults: defaults.issues.map((i) => i.field),
  });
  return c.redirect(settingsUrl({ ok: true }), 302);
});

app.post('/sync', requireManager, async (c) => {
  try {
    const result = await syncEbayOrders(c.env);
    if (result.skipped === 'busy') return c.json({ error: 'an eBay sync is already running — try again in a minute' }, 409);
    if (result.skipped === 'reconnect_needed') return c.json({ error: TOKEN_UNREADABLE }, 409);
    if (result.skipped) return c.json({ error: 'eBay is not connected' }, 409);
    return c.json({ ok: true, result });
  } catch (e) {
    const f = ebayFailure(e);
    if (f) return c.json(f.body, f.status);
    throw e;
  }
});

// An eBay app keyset for the Browse API, kept for a later use: nothing searches
// with it since the Market stopped showing asking prices. Only the client id and the secret's last four ever leave the server.
async function priceKeysJson(env: Env) {
  const sql = getDb(env);
  const keys = await browseKeys(sql, env);
  const [row] = await sql<{ client_id: string; updated_at: Date; updated_by_name: string | null }[]>`
    SELECT k.client_id, k.updated_at, u.name AS updated_by_name
    FROM ebay_app_keys k LEFT JOIN users u ON u.id = k.updated_by WHERE k.id = 1`;
  const [stats] = await sql<{ priced: number; no_match: number; skipped: number; unchecked: number; last: Date | null }[]>`
    SELECT COUNT(*) FILTER (WHERE ebay_price IS NOT NULL)::int AS priced,
           COUNT(*) FILTER (WHERE ebay_skip = 'no_match')::int AS no_match,
           COUNT(*) FILTER (WHERE ebay_skip IN ('empty', 'note'))::int AS skipped,
           COUNT(*) FILTER (WHERE ebay_checked_at IS NULL)::int AS unchecked,
           MAX(ebay_checked_at) AS last
    FROM ref_prices`;
  return {
    source: keys?.source ?? null,
    clientId: keys?.cfg.clientId ?? row?.client_id ?? null,
    secretLast4: keys ? keys.cfg.clientSecret.slice(-4) : null,
    // A row whose secret no longer opens: blanked by the prod→dev copy, or a rotated key.
    storedUnreadable: !!row && keys?.source !== 'stored',
    keyAvailable: ebayAppKeysKey(env) !== null,
    updatedAt: row?.updated_at.toISOString() ?? null,
    updatedBy: row?.updated_by_name ?? null,
    stats: {
      priced: stats.priced,
      noMatch: stats.no_match,
      skipped: stats.skipped,
      unchecked: stats.unchecked,
      lastCheckedAt: stats.last?.toISOString() ?? null,
    },
  };
}

app.get('/price-keys', requireManager, async (c) => c.json(await priceKeysJson(c.env)));

// Tested by minting an application token, which costs no API call.
app.put('/price-keys', requireManager, async (c) => {
  const body = (await c.req.json().catch(() => null)) as null | { clientId?: unknown; clientSecret?: unknown };
  const clientId = typeof body?.clientId === 'string' ? body.clientId.trim() : '';
  const clientSecret = typeof body?.clientSecret === 'string' ? body.clientSecret.trim() : '';
  if (!clientId || !clientSecret || clientId.length > 200 || clientSecret.length > 200) {
    return c.json({ error: 'Paste both the Client ID and the Client Secret of the production keyset.' }, 400);
  }
  const key = ebayAppKeysKey(c.env);
  if (!key) return c.json({ error: 'FB_POOL_KEY is not set on this server, so the secret cannot be sealed.' }, 503);
  try {
    await mintAppToken(productionConfig(clientId, clientSecret));
  } catch (e) {
    if (e instanceof EbayOAuthError) {
      return c.json({ error: `eBay refused these keys: ${e.errorDescription || e.error}` }, 400);
    }
    return c.json({ error: 'Could not reach eBay to test the keys — try again.' }, 502);
  }
  await storeBrowseKeys(getDb(c.env), key, clientId, clientSecret, c.var.user.id);
  ebayLog.info('eBay price keys saved', { userId: c.var.user.id });
  return c.json(await priceKeysJson(c.env));
});

app.delete('/price-keys', requireManager, async (c) => {
  await removeBrowseKeys(getDb(c.env));
  return c.json(await priceKeysJson(c.env));
});

// The CompSniper key behind the Market's eBay sold price (ebay/soldPrices.ts).
// Only its last four ever leave the server.
async function soldPriceKeyJson(env: Env, known?: SoldUsage) {
  const sql = getDb(env);
  const apiKey = await soldPriceKey(sql, env);
  const [row] = await sql<{ updated_at: Date; updated_by_name: string | null }[]>`
    SELECT k.updated_at, u.name AS updated_by_name
    FROM sold_price_keys k LEFT JOIN users u ON u.id = k.updated_by WHERE k.id = 1`;
  const [stats] = await sql<{ priced: number; no_match: number; skipped: number; unchecked: number; last: Date | null }[]>`
    SELECT COUNT(*) FILTER (WHERE ebay_sold_price IS NOT NULL)::int AS priced,
           COUNT(*) FILTER (WHERE ebay_sold_skip = 'no_match')::int AS no_match,
           COUNT(*) FILTER (WHERE ebay_sold_skip IN ('empty', 'note'))::int AS skipped,
           COUNT(*) FILTER (WHERE ebay_sold_checked_at IS NULL)::int AS unchecked,
           MAX(ebay_sold_checked_at) AS last
    FROM ref_prices`;
  // The page still opens when CompSniper is down; it only loses the quota line.
  const usage = known ?? (apiKey ? await soldUsage(apiKey).catch(() => null) : null);
  return {
    saved: apiKey !== null,
    last4: apiKey?.slice(-4) ?? null,
    // Blanked by the prod→dev copy, or a rotated FB_POOL_KEY.
    storedUnreadable: !!row && apiKey === null,
    keyAvailable: soldPriceSealKey(env) !== null,
    updatedAt: row?.updated_at.toISOString() ?? null,
    updatedBy: row?.updated_by_name ?? null,
    usage,
    stats: {
      priced: stats.priced, noMatch: stats.no_match, skipped: stats.skipped, unchecked: stats.unchecked,
      lastCheckedAt: stats.last?.toISOString() ?? null,
    },
  };
}

app.get('/sold-price-key', requireAccess('settings.manage'), async (c) => c.json(await soldPriceKeyJson(c.env)));

// Tested by reading the account's quota, which costs no search.
app.put('/sold-price-key', requireAccess('settings.manage'), async (c) => {
  const body = (await c.req.json().catch(() => null)) as null | { apiKey?: unknown };
  const apiKey = typeof body?.apiKey === 'string' ? body.apiKey.trim() : '';
  if (!/^[\x21-\x7e]{10,200}$/.test(apiKey)) return c.json({ error: 'Paste the CompSniper API key.' }, 400);
  const sealKey = soldPriceSealKey(c.env);
  if (!sealKey) return c.json({ error: 'FB_POOL_KEY is not set on this server, so the key cannot be sealed.' }, 503);
  let usage: SoldUsage;
  try {
    usage = await soldUsage(apiKey);
  } catch (e) {
    if (e instanceof SoldApiError && (e.status === 401 || e.status === 403)) {
      return c.json({ error: `CompSniper refused this key: ${e.message}` }, 400);
    }
    return c.json({ error: 'Could not reach CompSniper to test the key — try again.' }, 502);
  }
  await storeSoldPriceKey(getDb(c.env), sealKey, apiKey, c.var.user.id);
  ebayLog.info('sold-price key saved', { userId: c.var.user.id, plan: usage.plan });
  return c.json(await soldPriceKeyJson(c.env, usage));
});

app.delete('/sold-price-key', requireAccess('settings.manage'), async (c) => {
  await getDb(c.env)`DELETE FROM sold_price_keys WHERE id = 1`;
  return c.json(await soldPriceKeyJson(c.env));
});

export default app;
