// Provider API keys: pasted on Settings ▸ AI models and stored sealed in
// ai_provider_keys, the only place calls read them from. A saved key is
// pushed to the Reddit tracker too, so every key is managed in one place.
// The old env vars are read once, at boot, by importEnvAiSettings.

import { hkdfSync } from 'node:crypto';
import {
  AI_PROVIDERS, isModelRef, parseModelRef, type AiModelsSetting, type AiProviderId,
} from '@recycle-erp/shared';
import type { Env } from '../types';
import { getDb, type SqlLike } from '../db';
import { seal, unseal } from '../lib/sealed';
import { getWorkspaceSetting } from '../lib/settings';
import { log } from '../lib/log';
import { isProdCopy } from '../services/fbChatTelegramGuard';
import { fallbackModel, invalidateAiModelsSetting } from './llm';

export type AiKeys = Partial<Record<AiProviderId, string>>;

export const KEY_ENV: Record<AiProviderId, 'OPENROUTER_API_KEY' | 'ANTHROPIC_API_KEY' | 'OPENAI_API_KEY'> = {
  openrouter: 'OPENROUTER_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
};

const TTL_MS = 30_000;
const TRACKER_TIMEOUT_MS = 10_000;
// Shorter: the settings page and every model picker wait on this read.
const TRACKER_READ_TIMEOUT_MS = 3_000;
const klog = log.child({ module: 'ai-keys' });

/**
 * The sealing key: derived from FB_POOL_KEY under its own label, so it is not
 * the pool's key and needs no variable of its own. Null when production has
 * no FB_POOL_KEY; outside production it comes from JWT_SECRET, as poolKey does.
 */
export function aiKeysKey(env: Env): Buffer | null {
  const raw = env.FB_POOL_KEY?.trim();
  if (raw) return Buffer.from(hkdfSync('sha256', Buffer.from(raw, 'hex'), '', 'ai-keys', 32));
  if (env.NODE_ENV === 'production' || !env.JWT_SECRET) return null;
  return Buffer.from(hkdfSync('sha256', env.JWT_SECRET, '', 'ai-keys', 32));
}

let cache: { stored: AiKeys; expiresAt: number } | null = null;
// Bumped on every save or removal, so a read that started before one can't
// put the old keys back into the cache after it.
let generation = 0;

export function invalidateAiKeys(): void {
  generation++;
  cache = null;
}

async function storedKeys(env: Env, { quiet = false } = {}): Promise<AiKeys> {
  if (cache && Date.now() < cache.expiresAt) return cache.stored;
  if (!env.DATABASE_URL) return {};
  const key = aiKeysKey(env);
  if (!key) return {};
  const gen = generation;
  try {
    const rows = await getDb(env)<{ provider: AiProviderId; sealed: string }[]>`
      SELECT provider, sealed FROM ai_provider_keys`;
    const stored: AiKeys = {};
    for (const r of rows) {
      try {
        stored[r.provider] = unseal(r.sealed, key);
      } catch {
        // A rotated FB_POOL_KEY leaves the row unreadable: say which, never what.
        if (!quiet) klog.warn('stored AI key could not be unsealed', { provider: r.provider });
      }
    }
    if (gen === generation) cache = { stored, expiresAt: Date.now() + TTL_MS };
    return stored;
  } catch (e) {
    if (!quiet) klog.warn('could not read ai_provider_keys', e);
    return cache?.stored ?? {};
  }
}

/** Every provider's saved key. */
export async function aiKeys(env: Env): Promise<AiKeys> {
  return storedKeys(env);
}

/** Serializes every change to keys and to the models that need them. */
export async function lockAiConfig(tx: SqlLike): Promise<void> {
  await tx`SELECT pg_advisory_xact_lock(hashtext('ai_config'))`;
}

/** The saved keys as the database holds them now: never the cache. For checks that guard a write. */
export async function readKeysFresh(sql: SqlLike, env: Env): Promise<AiKeys> {
  const key = aiKeysKey(env);
  if (!key) return {};
  const rows = await sql<{ provider: AiProviderId; sealed: string }[]>`
    SELECT provider, sealed FROM ai_provider_keys`;
  const out: AiKeys = {};
  for (const r of rows) {
    try {
      out[r.provider] = unseal(r.sealed, key);
    } catch {
      // Unreadable serves no call, so it guards no setting.
    }
  }
  return out;
}

/**
 * Writes the model unpinned features use right now into ai_models.default,
 * so a change to `changing`'s key can't move them to another provider.
 * Returns the model it wrote. Null, and nothing written, when a default is
 * already chosen or when no other provider has a key: with one provider
 * there is nowhere for the features to move, and a written default would
 * only stand in the way of removing the last key.
 */
export async function pinDefaultModel(tx: SqlLike, env: Env, changing: AiProviderId): Promise<string | null> {
  const models = await getWorkspaceSetting<AiModelsSetting>(tx, 'ai_models', { default: null });
  if (models.default) return null;
  const keys = await readKeysFresh(tx, env);
  if (!AI_PROVIDERS.some((p) => p !== changing && keys[p])) return null;
  const pinned = fallbackModel(keys);
  await tx`
    INSERT INTO workspace_settings (key, value, updated_at)
    VALUES ('ai_models', ${tx.json({ ...models, default: pinned } as never)}, NOW())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`;
  return pinned;
}

/**
 * For /api/health: the last read of saved keys, without logging. Reads the
 * table only while nothing has been read yet (just after a restart), when
 * the snapshot would report no saved key at all.
 */
export async function aiKeysForHealth(env: Env): Promise<AiKeys> {
  if (cache) return cache.stored;
  return storedKeys(env, { quiet: true });
}

/** Whether calls to `provider` have a saved key. */
export async function providerHasKey(env: Env, provider: AiProviderId): Promise<boolean> {
  return !!(await aiKeys(env))[provider];
}

/** Whether a call to model ref `ref` has a key for its provider. */
export async function modelHasKey(env: Env, ref: string): Promise<boolean> {
  return providerHasKey(env, parseModelRef(ref).provider);
}

export function sealKey(env: Env, plain: string): string {
  const key = aiKeysKey(env);
  if (!key) throw new Error('FB_POOL_KEY is not set');
  return seal(plain, key);
}

const PROD_COPY_REFUSAL = 'This ERP’s database is a copy of production, so it never changes the tracker’s keys';

export type TrackerSync = { trackerSynced: boolean; trackerError?: string };

/**
 * Writes (or with null, removes) `provider`'s key on the Reddit tracker. Never
 * throws: the ERP's own save stands either way, and the page offers a retry.
 */
export async function pushKeyToTracker(env: Env, provider: AiProviderId, plain: string | null): Promise<TrackerSync> {
  const base = env.TRACKER_API_URL?.replace(/\/+$/, '');
  const token = env.TRACKER_API_TOKEN;
  if (!base || !token) return { trackerSynced: false, trackerError: 'Tracker is not configured' };
  try {
    // A dev ERP's TRACKER_API_URL may name prod's tracker: a push from here
    // would replace the key prod's posts are judged with.
    if (await isProdCopy(getDb(env))) return { trackerSynced: false, trackerError: PROD_COPY_REFUSAL };
    const res = await fetch(`${base}/api/llm-keys/${provider}`, {
      method: plain === null ? 'DELETE' : 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(plain === null ? {} : { body: JSON.stringify({ key: plain }) }),
      signal: AbortSignal.timeout(TRACKER_TIMEOUT_MS),
    });
    if (res.ok) return { trackerSynced: true };
    klog.warn('tracker refused an AI key push', { provider, upstreamStatus: res.status });
    return { trackerSynced: false, trackerError: `Tracker answered ${res.status}` };
  } catch {
    klog.warn('tracker unreachable for an AI key push', { provider });
    return { trackerSynced: false, trackerError: 'Tracker API is unreachable' };
  }
}

/**
 * The last four characters of each key the Reddit tracker holds, null where it
 * holds none. Null when it can't say: not configured, unreachable, or an
 * answer this doesn't know. A copy of prod has no say over the tracker, so it
 * doesn't ask.
 */
export async function trackerKeyTails(env: Env): Promise<Map<string, string | null> | null> {
  const base = env.TRACKER_API_URL?.replace(/\/+$/, '');
  const token = env.TRACKER_API_TOKEN;
  if (!base || !token) return null;
  try {
    if (await isProdCopy(getDb(env))) return null;
    const res = await fetch(`${base}/api/llm-keys`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TRACKER_READ_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const keys = ((await res.json()) as { keys?: { provider: string; last4: string | null }[] } | null)?.keys;
    return Array.isArray(keys) ? new Map(keys.map((k) => [k.provider, k.last4])) : null;
  } catch {
    return null;
  }
}

/**
 * Records a key push's outcome, matched on the sealed value: a save that
 * landed meanwhile owns the flag. A push that finds no row at all was still
 * out when the key was removed, and may have put the key back on the tracker
 * after the removal's own push: a removal row says so, and the page offers to
 * push the removal again. Recorded whatever the outcome, since a push that
 * timed out may still land.
 */
export async function recordSync(
  sql: ReturnType<typeof getDb>, provider: AiProviderId, sealed: string, synced: boolean,
): Promise<void> {
  const updated = await sql`
    UPDATE ai_provider_keys SET tracker_synced = ${synced}
    WHERE provider = ${provider} AND sealed = ${sealed}
    RETURNING provider`;
  if (updated.length > 0) return;
  await sql.begin(async (tx) => {
    await lockAiConfig(tx);
    const [key] = await tx`SELECT 1 FROM ai_provider_keys WHERE provider = ${provider}`;
    if (key) return;
    // A newer requested_at tells a removal push already out that this push
    // may have landed after it (settleRemoval).
    await tx`
      INSERT INTO ai_provider_key_removals (provider) VALUES (${provider})
      ON CONFLICT (provider) DO UPDATE SET requested_at = NOW()`;
  });
}

/** The `ai_env_imported` workspace setting: what the boot import took from env. */
export type AiEnvImported = { providers: AiProviderId[]; model: boolean; at: string };

/**
 * Moves the old env settings into the database, once per database: each
 * provider's key into ai_provider_keys (and on to the tracker), and AI_MODEL
 * (or OPENROUTER_OCR_MODEL) into an empty ai_models.default. The marker it
 * writes stops every later boot, so a key removed on the page doesn't come
 * back from a variable nobody deleted. Never throws: boot goes on without it.
 */
export async function importEnvAiSettings(
  env: Env,
  // The boot passes false: the listener must not wait on the tracker.
  { awaitPush = true }: { awaitPush?: boolean } = {},
): Promise<AiEnvImported | null> {
  try {
    return await runEnvImport(env, awaitPush);
  } catch (e) {
    klog.error('importing AI settings from env failed; will retry on the next boot', e);
    return null;
  }
}

async function runEnvImport(env: Env, awaitPush: boolean): Promise<AiEnvImported | null> {
  if (!env.DATABASE_URL) return null;
  const envKeys: AiKeys = {};
  for (const p of AI_PROVIDERS) {
    const v = env[KEY_ENV[p]]?.trim();
    if (v) envKeys[p] = v;
  }
  const envModel = env.AI_MODEL?.trim() || env.OPENROUTER_OCR_MODEL?.trim() || null;
  const envModelShown = envModel?.slice(0, 60);
  if (envModel && !isModelRef(envModel)) {
    klog.error('AI_MODEL in env is not a model ref and was not imported; pick the model on Settings ▸ AI models', {
      value: envModelShown,
    });
  }
  const sealKeyBuf = aiKeysKey(env);
  if (!sealKeyBuf && Object.keys(envKeys).length > 0) {
    // No marker either, so the import runs once FB_POOL_KEY is set.
    klog.error('AI keys in env were not imported: FB_POOL_KEY is not set, so they cannot be stored');
    return null;
  }

  const sql = getDb(env);
  const imported: { provider: AiProviderId; plain: string; sealed: string }[] = [];
  const done = await sql.begin(async (tx) => {
    // Two instances booting together must not both import.
    await tx`SELECT pg_advisory_xact_lock(hashtext('ai_env_imported'))`;
    const [marker] = await tx`SELECT 1 FROM workspace_settings WHERE key = 'ai_env_imported'`;
    if (marker) return null;
    const [rows, removals] = await Promise.all([
      tx<{ provider: AiProviderId }[]>`SELECT provider FROM ai_provider_keys`,
      tx<{ provider: AiProviderId }[]>`SELECT provider FROM ai_provider_key_removals`,
    ]);
    // A removal still pending on the tracker counts as a decision too.
    const taken = new Set([...rows, ...removals].map((r) => r.provider));
    const keyed = new Set(rows.map((r) => r.provider));
    for (const p of AI_PROVIDERS) {
      const plain = envKeys[p];
      if (!plain || taken.has(p)) continue;
      const sealed = seal(plain, sealKeyBuf!);
      await tx`
        INSERT INTO ai_provider_keys (provider, sealed, last4, updated_by, tracker_synced)
        VALUES (${p}, ${sealed}, ${plain.slice(-4)}, NULL, FALSE)`;
      imported.push({ provider: p, plain, sealed });
      keyed.add(p);
    }

    // Only a model whose provider has a key: before, an env model without
    // one gave way to a keyed provider's default, and it still does.
    let model = false;
    const models = await getWorkspaceSetting<AiModelsSetting>(tx, 'ai_models', { default: null });
    if (!models.default && envModel && isModelRef(envModel) && keyed.has(parseModelRef(envModel).provider)) {
      await tx`
        INSERT INTO workspace_settings (key, value, updated_at)
        VALUES ('ai_models', ${tx.json({ ...models, default: envModel } as never)}, NOW())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`;
      model = true;
    }

    const result: AiEnvImported = {
      providers: imported.map((i) => i.provider), model, at: new Date().toISOString(),
    };
    await tx`
      INSERT INTO workspace_settings (key, value, updated_at)
      VALUES ('ai_env_imported', ${tx.json(result as never)}, NOW())`;
    return result;
  });
  if (!done) return null;

  invalidateAiKeys();
  if (done.model) invalidateAiModelsSetting();
  const push = async () => {
    for (const { provider, plain, sealed } of imported) {
      const sync = await pushKeyToTracker(env, provider, plain);
      await recordSync(sql, provider, sealed, sync.trackerSynced);
    }
  };
  if (awaitPush) await push();
  else void push().catch((e: unknown) => klog.warn('pushing imported AI keys to the tracker failed', e));
  klog.info('AI settings imported from env; the env vars are no longer read', {
    providers: done.providers, model: done.model,
  });
  return done;
}
