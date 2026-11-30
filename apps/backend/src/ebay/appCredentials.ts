// Saving and importing the eBay developer app's keys (ebay_app_credentials).
// Reading them for calls is ebay/config.ts.

import { getDb, type SqlLike } from '../db';
import { log } from '../lib/log';
import { ebayAppKey, seal, unseal } from '../lib/sealed';
import type { Env } from '../types';
import { invalidateEbayConfig, keysetMismatch, parseEbayEnvironment, type EbayEnvironment } from './config';

const alog = log.child({ module: 'ebay-app' });

export type EbayAppInput = { environment: EbayEnvironment; clientId: string; clientSecret: string; ruName: string };

export async function saveEbayApp(sql: SqlLike, key: Buffer, a: EbayAppInput, userId: string | null): Promise<void> {
  await sql`
    INSERT INTO ebay_app_credentials (id, environment, client_id, client_secret_enc, client_secret_last4, ru_name, updated_by)
    VALUES (1, ${a.environment}, ${a.clientId}, ${seal(a.clientSecret, key)}, ${a.clientSecret.slice(-4)}, ${a.ruName}, ${userId})
    ON CONFLICT (id) DO UPDATE SET
      environment = EXCLUDED.environment, client_id = EXCLUDED.client_id,
      client_secret_enc = EXCLUDED.client_secret_enc, client_secret_last4 = EXCLUDED.client_secret_last4,
      ru_name = EXCLUDED.ru_name, updated_by = EXCLUDED.updated_by, updated_at = NOW()
  `;
  invalidateEbayConfig();
}

/** The `ebay_env_imported` workspace setting: what the boot import did. */
export type EbayEnvImported = { imported: boolean; reason?: 'none_set' | 'incomplete' | 'already_saved'; at: string };

/**
 * Moves EBAY_CLIENT_ID, EBAY_CLIENT_SECRET, EBAY_RU_NAME and EBAY_ENV into
 * the database, once per database. Awaited at boot, before the sync loop and
 * the listener exist, so nothing ever sees eBay half-configured; under an
 * advisory lock, so two instances booting together import once; and only
 * into an empty table, so keys saved on the page always win. A value it
 * can't trust (an unknown EBAY_ENV, a keyset that contradicts it, no sealing
 * key) is refused with no marker, so the next boot tries again once it is
 * fixed. Never throws, and never calls eBay: boot goes on either way.
 */
export async function importEnvEbayApp(env: Env): Promise<EbayEnvImported | null> {
  try {
    return await runImport(env);
  } catch (e) {
    alog.error('importing the eBay app keys from env failed; will retry on the next boot', e);
    return null;
  }
}

async function runImport(env: Env): Promise<EbayEnvImported | null> {
  if (!env.DATABASE_URL) return null;
  const clientId = env.EBAY_CLIENT_ID?.trim() ?? '';
  const clientSecret = env.EBAY_CLIENT_SECRET?.trim() ?? '';
  const ruName = env.EBAY_RU_NAME?.trim() ?? '';
  const set = [clientId, clientSecret, ruName].filter(Boolean).length;
  let input: EbayAppInput | null = null;
  if (set === 3) {
    // Unset meant sandbox while these were variables; anything else has to be
    // one of the two words.
    const rawEnv = env.EBAY_ENV?.trim() ?? '';
    const environment = rawEnv === '' ? 'sandbox' : parseEbayEnvironment(rawEnv);
    if (!environment) {
      alog.error('eBay app keys in env were not imported: EBAY_ENV must be sandbox or production', { value: rawEnv.slice(0, 20) });
      return null;
    }
    if (keysetMismatch(clientId, environment)) {
      alog.error('eBay app keys in env were not imported: EBAY_CLIENT_ID is not a keyset of that environment', { environment });
      return null;
    }
    input = { environment, clientId, clientSecret, ruName };
  }
  const key = ebayAppKey(env);
  if (input && !key) {
    // No marker either, so the import runs once EBAY_KEY is set.
    alog.error('eBay app keys in env were not imported: EBAY_KEY is not set, so they cannot be stored');
    return null;
  }

  const done = await getDb(env).begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('ebay_env_imported'))`;
    const [marker] = await tx`SELECT 1 FROM workspace_settings WHERE key = 'ebay_env_imported'`;
    if (marker) return null;
    const [saved] = await tx`SELECT 1 FROM ebay_app_credentials WHERE id = 1`;
    const result: EbayEnvImported = {
      imported: input !== null && !saved,
      ...(saved ? { reason: 'already_saved' as const }
        : set === 0 ? { reason: 'none_set' as const }
        : !input ? { reason: 'incomplete' as const } : {}),
      at: new Date().toISOString(),
    };
    if (result.imported && input && key) {
      // DO NOTHING: a save from the page that lands between the check above
      // and here still wins.
      await tx`
        INSERT INTO ebay_app_credentials (id, environment, client_id, client_secret_enc, client_secret_last4, ru_name, updated_by)
        VALUES (1, ${input.environment}, ${input.clientId}, ${seal(input.clientSecret, key)},
                ${input.clientSecret.slice(-4)}, ${input.ruName}, NULL)
        ON CONFLICT (id) DO NOTHING`;
    }
    await tx`
      INSERT INTO workspace_settings (key, value, updated_at)
      VALUES ('ebay_env_imported', ${tx.json(result as never)}, NOW())`;
    return result;
  });
  if (!done) return null;
  invalidateEbayConfig();
  if (done.imported) alog.info('eBay app keys imported from env; the env vars are no longer read');
  else if (done.reason === 'incomplete') alog.warn('eBay app keys in env are incomplete and were not imported; set them on Settings ▸ eBay');
  return done;
}

/** For the Settings card: what is saved, never the secret. */
export async function ebayAppStatus(sql: SqlLike, env: Env) {
  const key = ebayAppKey(env);
  const [row] = await sql<{
    environment: EbayEnvironment; client_id: string; client_secret_enc: string; client_secret_last4: string;
    ru_name: string; updated_at: Date; updated_by: string | null; updated_by_name: string | null;
  }[]>`
    SELECT a.environment, a.client_id, a.client_secret_enc, a.client_secret_last4, a.ru_name, a.updated_at,
           a.updated_by, u.name AS updated_by_name
    FROM ebay_app_credentials a LEFT JOIN users u ON u.id = a.updated_by WHERE a.id = 1`;
  let readable = false;
  if (row && key) {
    try {
      unseal(row.client_secret_enc, key);
      readable = true;
    } catch {
      // Sealed under a key this server no longer has.
    }
  }
  return {
    canStore: key !== null,
    saved: Boolean(row),
    // Saved but unopenable serves no call, so it doesn't count as configured.
    configured: readable,
    environment: row?.environment ?? null,
    clientId: row?.client_id ?? null,
    secretLast4: row?.client_secret_last4 ?? null,
    ruName: row?.ru_name ?? null,
    updatedAt: row?.updated_at ?? null,
    updatedBy: row?.updated_by ? { id: row.updated_by, name: row.updated_by_name } : null,
  };
}
