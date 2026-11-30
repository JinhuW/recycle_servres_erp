// The eBay developer app this ERP connects through: one row of
// ebay_app_credentials, set on Settings ▸ eBay. Sandbox and production are
// separate keysets on separate hosts, so the stored environment picks both
// the hosts and which credentials are meaningful. Nothing here reads the
// EBAY_CLIENT_ID / _SECRET / _RU_NAME / EBAY_ENV variables: they are imported
// once at boot (ebay/appCredentials.ts) and not read again.

import { getDb, type SqlLike } from '../db';
import { log } from '../lib/log';
import { ebayAppKey, unseal } from '../lib/sealed';
import type { Env } from '../types';

export type EbayEnvironment = 'sandbox' | 'production';
export const EBAY_ENVIRONMENTS: readonly EbayEnvironment[] = ['sandbox', 'production'];

export interface EbayConfig {
  clientId: string;
  clientSecret: string;
  /** The RuName (eBay redirect URL name): the `redirect_uri` of every grant. */
  ruName: string;
  environment: EbayEnvironment;
  /** REST host, e.g. https://api.ebay.com (also serves the token endpoint). */
  apiBase: string;
  /** Consent host, e.g. https://auth.ebay.com. */
  authBase: string;
}

const HOSTS: Record<EbayEnvironment, { apiBase: string; authBase: string }> = {
  production: { apiBase: 'https://api.ebay.com', authBase: 'https://auth.ebay.com' },
  sandbox: { apiBase: 'https://api.sandbox.ebay.com', authBase: 'https://auth.sandbox.ebay.com' },
};

const TTL_MS = 60_000;
const clog = log.child({ module: 'ebay-config' });

let cache: { cfg: EbayConfig | null; expiresAt: number } | null = null;
// Bumped on every save or removal, so a read that started before one can't
// put the old keys back into the cache after it.
let generation = 0;

export function invalidateEbayConfig(): void {
  generation++;
  cache = null;
}

/** 'sandbox' or 'production' exactly (any case, trimmed); null for anything else. */
export function parseEbayEnvironment(raw: unknown): EbayEnvironment | null {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return (EBAY_ENVIRONMENTS as readonly string[]).includes(v) ? (v as EbayEnvironment) : null;
}

/**
 * eBay App IDs carry their keyset: …-PRD-… or …-SBX-…. A production App ID
 * saved as sandbox (or the reverse) can only fail later and confusingly, so
 * it is refused where it is entered. An id with neither marker passes.
 */
export function keysetMismatch(clientId: string, environment: EbayEnvironment): boolean {
  const other = environment === 'production' ? '-SBX-' : '-PRD-';
  return clientId.toUpperCase().includes(other);
}

export function buildEbayConfig(
  f: { clientId: string; clientSecret: string; ruName: string; environment: EbayEnvironment },
): EbayConfig {
  return { ...f, ...HOSTS[f.environment] };
}

/**
 * The connection settings, or null when eBay is not configured: no row, or a
 * secret this server's key no longer opens. `sql` lets a caller inside a
 * transaction read on its own connection.
 */
export async function ebayConfig(env: Env, sql?: SqlLike): Promise<EbayConfig | null> {
  if (cache && Date.now() < cache.expiresAt) return cache.cfg;
  const key = ebayAppKey(env);
  if (!key) return null;
  const gen = generation;
  const [row] = await (sql ?? getDb(env))<{
    environment: EbayEnvironment; client_id: string; client_secret_enc: string; ru_name: string;
  }[]>`SELECT environment, client_id, client_secret_enc, ru_name FROM ebay_app_credentials WHERE id = 1`;
  let cfg: EbayConfig | null = null;
  if (row) {
    try {
      cfg = buildEbayConfig({
        clientId: row.client_id, clientSecret: unseal(row.client_secret_enc, key),
        ruName: row.ru_name, environment: row.environment,
      });
    } catch {
      // A rotated EBAY_KEY (or the scrubbed copy on dev): say that, never what.
      clog.warn('stored eBay app secret could not be unsealed');
    }
  }
  if (gen === generation) cache = { cfg, expiresAt: Date.now() + TTL_MS };
  return cfg;
}

export async function ebayConfigured(env: Env, sql?: SqlLike): Promise<boolean> {
  return (await ebayConfig(env, sql)) !== null;
}
