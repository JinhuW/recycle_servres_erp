// The eBay app keyset the Market's eBay price lookup uses: pasted on
// Settings ▸ eBay and kept sealed in ebay_app_keys. A production
// EBAY_CLIENT_ID / EBAY_CLIENT_SECRET pair stands in while nothing is saved.
// The Browse API only answers usefully in production, so a saved keyset is
// always a production one.

import { hkdfSync } from 'node:crypto';
import type { SqlLike } from '../db';
import { log } from '../lib/log';
import { seal, unseal } from '../lib/sealed';
import type { Env } from '../types';
import { ebayConfig, type EbayConfig } from './config';

const TTL_MS = 30_000;
const PRODUCTION_HOSTS = { apiBase: 'https://api.ebay.com', authBase: 'https://auth.ebay.com' };
const klog = log.child({ module: 'ebay-app-keys' });

/** Derived from FB_POOL_KEY under its own label, as aiKeysKey is. */
export function ebayAppKeysKey(env: Env): Buffer | null {
  const raw = env.FB_POOL_KEY?.trim();
  if (raw) return Buffer.from(hkdfSync('sha256', Buffer.from(raw, 'hex'), '', 'ebay-app-keys', 32));
  if (env.NODE_ENV === 'production' || !env.JWT_SECRET) return null;
  return Buffer.from(hkdfSync('sha256', env.JWT_SECRET, '', 'ebay-app-keys', 32));
}

export type BrowseKeysSource = 'stored' | 'env';

export interface BrowseKeys {
  cfg: EbayConfig;
  source: BrowseKeysSource;
}

let cache: { value: BrowseKeys | null; expiresAt: number } | null = null;
let generation = 0;

export function invalidateBrowseKeys(): void {
  generation++;
  cache = null;
}

export function productionConfig(clientId: string, clientSecret: string): EbayConfig {
  return { clientId, clientSecret, ruName: '', environment: 'production', ...PRODUCTION_HOSTS };
}

/** The keyset to search eBay with, or null when there is none. */
export async function browseKeys(sql: SqlLike, env: Env): Promise<BrowseKeys | null> {
  if (cache && Date.now() < cache.expiresAt) return cache.value;
  const gen = generation;
  let value: BrowseKeys | null = null;
  const key = ebayAppKeysKey(env);
  const [row] = await sql<{ client_id: string; client_secret_enc: string }[]>`
    SELECT client_id, client_secret_enc FROM ebay_app_keys WHERE id = 1`;
  // The prod→dev copy leaves '' here; that is expected, so it isn't logged.
  if (row && key && row.client_secret_enc) {
    try {
      value = { cfg: productionConfig(row.client_id, unseal(row.client_secret_enc, key)), source: 'stored' };
    } catch {
      // Blanked by the prod→dev copy, or FB_POOL_KEY rotated: fall through to env.
      klog.warn('stored eBay app secret could not be unsealed');
    }
  }
  if (!value) {
    const envCfg = ebayConfig(env);
    if (envCfg?.environment === 'production') value = { cfg: envCfg, source: 'env' };
  }
  if (gen === generation) cache = { value, expiresAt: Date.now() + TTL_MS };
  return value;
}

export async function storeBrowseKeys(
  sql: SqlLike,
  key: Buffer,
  clientId: string,
  clientSecret: string,
  userId: string,
): Promise<void> {
  await sql`
    INSERT INTO ebay_app_keys (id, client_id, client_secret_enc, updated_by, updated_at)
    VALUES (1, ${clientId}, ${seal(clientSecret, key)}, ${userId}, NOW())
    ON CONFLICT (id) DO UPDATE SET
      client_id = EXCLUDED.client_id,
      client_secret_enc = EXCLUDED.client_secret_enc,
      updated_by = EXCLUDED.updated_by,
      updated_at = NOW()`;
  invalidateBrowseKeys();
}

export async function removeBrowseKeys(sql: SqlLike): Promise<void> {
  await sql`DELETE FROM ebay_app_keys WHERE id = 1`;
  invalidateBrowseKeys();
}
