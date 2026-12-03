// The Facebook chat hub's Telegram setup: set on Leads ▸ Facebook ▸ Settings
// and stored in fb_chat_telegram_settings, the only place the hub reads it
// from. The old env variables are read once, at boot, by
// importEnvTelegramSettings.

import { hkdfSync } from 'node:crypto';
import { getDb } from '../db';
import { log } from '../lib/log';
import { seal, unseal } from '../lib/sealed';
import type { Env } from '../types';
import { fbChatTelegramRefusal, isProdCopy } from './fbChatTelegramGuard';

const slog = log.child({ module: 'fbChat' });
// A save on this instance drops the cache at once; this is how long another
// instance takes to see it.
const TTL_MS = 15_000;

export type TelegramSettings = {
  chatId: string | null;
  leadChatId: string | null;
  userIds: string[];
  apiId: number | null;
  apiHash: string | null;
  session: string | null;
  botToken: string | null;
};

export const NO_TELEGRAM_SETTINGS: TelegramSettings = {
  chatId: null, leadChatId: null, userIds: [], apiId: null, apiHash: null, session: null, botToken: null,
};

/** Derived from FB_POOL_KEY under its own label; the same contract as aiKeysKey. */
export function telegramSettingsKey(env: Env): Buffer | null {
  const raw = env.FB_POOL_KEY?.trim();
  if (raw) return Buffer.from(hkdfSync('sha256', Buffer.from(raw, 'hex'), '', 'fb-chat-telegram', 32));
  if (env.NODE_ENV === 'production' || !env.JWT_SECRET) return null;
  return Buffer.from(hkdfSync('sha256', env.JWT_SECRET, '', 'fb-chat-telegram', 32));
}

export type TelegramSettingsRow = {
  chat_id: string | null; lead_chat_id: string | null; user_ids: string; api_id: number | null;
  api_hash_enc: string | null; session_enc: string | null; session_last4: string | null;
  bot_token_enc: string | null; bot_token_last4: string | null;
  updated_at: Date; env_imported_at: Date | null;
};

export const splitUserIds = (raw: string): string[] => raw.split(',').map((s) => s.trim()).filter(Boolean);

let cache: { settings: TelegramSettings; expiresAt: number } | null = null;
// Bumped on every save, so a read that began before one can't put the old
// settings back afterwards.
let generation = 0;

export function invalidateTelegramSettings(): void {
  generation++;
  cache = null;
}

export async function telegramSettingsRow(env: Env): Promise<TelegramSettingsRow> {
  const [row] = await getDb(env)<TelegramSettingsRow[]>`
    SELECT chat_id, lead_chat_id, user_ids, api_id, api_hash_enc, session_enc, session_last4,
           bot_token_enc, bot_token_last4, updated_at, env_imported_at
      FROM fb_chat_telegram_settings`;
  return row!;
}

/** Opens a sealed column; null when it is empty or was sealed under another key. */
export function openSealed(blob: string | null, key: Buffer | null, what: string): string | null {
  if (!blob || !key) return null;
  try {
    return unseal(blob, key);
  } catch {
    // A rotated FB_POOL_KEY leaves the value unreadable: say which, never what.
    slog.warn('stored telegram setting could not be unsealed', { what });
    return null;
  }
}

/**
 * The hub's Telegram setup, as saved. Throws when it cannot be read: the hub's
 * loop must not take "could not read" for "nothing is set" and sign out.
 */
export async function readTelegramSettings(env: Env): Promise<TelegramSettings> {
  if (cache && Date.now() < cache.expiresAt) return cache.settings;
  const gen = generation;
  const row = await telegramSettingsRow(env);
  const key = telegramSettingsKey(env);
  const settings: TelegramSettings = {
    chatId: row.chat_id, leadChatId: row.lead_chat_id, userIds: splitUserIds(row.user_ids), apiId: row.api_id,
    apiHash: openSealed(row.api_hash_enc, key, 'api hash'),
    session: openSealed(row.session_enc, key, 'session'),
    botToken: openSealed(row.bot_token_enc, key, 'bot token'),
  };
  if (gen === generation) cache = { settings, expiresAt: Date.now() + TTL_MS };
  return settings;
}

/** The same for a request: a read that fails answers the last one it had. */
export async function telegramSettings(env: Env): Promise<TelegramSettings> {
  if (!env.DATABASE_URL) return NO_TELEGRAM_SETTINGS;
  try {
    return await readTelegramSettings(env);
  } catch (e) {
    slog.warn('could not read fb_chat_telegram_settings', e);
    return cache?.settings ?? NO_TELEGRAM_SETTINGS;
  }
}

export function sealTelegramSecret(env: Env, plain: string): string {
  const key = telegramSettingsKey(env);
  if (!key) throw new Error('FB_POOL_KEY is not set');
  return seal(plain, key);
}

export type TelegramEnvImport = 'imported' | 'ui_first' | 'nothing' | 'refused' | 'no_key' | 'done_before';

/**
 * Moves the old env settings into the database, once per database. It runs
 * before the hub's loop starts and nothing reads the variables afterwards, so
 * the page and the env can never disagree. A value saved on the page first
 * wins: the marker is written and the env is left unread. Never throws.
 */
export async function importEnvTelegramSettings(env: Env): Promise<TelegramEnvImport | null> {
  try {
    return await runImport(env);
  } catch (e) {
    slog.error('importing Telegram settings from env failed; will retry on the next boot', e);
    return null;
  }
}

async function runImport(env: Env): Promise<TelegramEnvImport> {
  if (!env.DATABASE_URL) return 'nothing';
  const apiId = Number(env.FB_CHAT_TELEGRAM_API_ID);
  const v = {
    chatId: env.FB_CHAT_TELEGRAM_CHAT_ID?.trim() || null,
    leadChatId: env.WEB_LEAD_TELEGRAM_CHAT_ID?.trim() || null,
    userIds: splitUserIds(env.FB_CHAT_TELEGRAM_USER_IDS ?? '').join(','),
    apiId: Number.isInteger(apiId) && apiId > 0 ? apiId : null,
    apiHash: env.FB_CHAT_TELEGRAM_API_HASH?.trim() || null,
    session: env.FB_CHAT_TELEGRAM_SESSION?.trim() || null,
    botToken: env.FB_CHAT_TELEGRAM_BOT_TOKEN?.trim() || null,
  };
  if (!v.chatId && !v.leadChatId && !v.session && !v.botToken) return 'nothing';
  const sql = getDb(env);
  // A copy of production must not seal production's session into itself: the
  // variables on dev were the same ones prod held. The override is for a test
  // ERP's own account, which it saves on the page, so it does not lift this.
  if (await isProdCopy(sql) || await fbChatTelegramRefusal(env, sql)) {
    slog.warn('Telegram settings in env were not imported: this ERP is not production');
    return 'refused';
  }
  const key = telegramSettingsKey(env);
  if (!key && (v.apiHash || v.session || v.botToken)) {
    // No marker either, so the import runs once FB_POOL_KEY is set.
    slog.error('Telegram settings in env were not imported: FB_POOL_KEY is not set, so they cannot be stored');
    return 'no_key';
  }
  const sealOrNull = (plain: string | null) => (plain ? seal(plain, key!) : null);
  const outcome = await sql.begin(async (tx): Promise<TelegramEnvImport> => {
    // Two instances booting together must not both import.
    await tx`SELECT pg_advisory_xact_lock(hashtext('fb_chat_telegram_env_imported'))`;
    const [row] = await tx<{ imported: boolean; set: boolean }[]>`
      SELECT env_imported_at IS NOT NULL AS imported,
             (chat_id IS NOT NULL OR session_enc IS NOT NULL OR bot_token_enc IS NOT NULL) AS set
        FROM fb_chat_telegram_settings FOR UPDATE`;
    if (row!.imported) return 'done_before';
    if (row!.set) {
      await tx`UPDATE fb_chat_telegram_settings SET env_imported_at = NOW()`;
      return 'ui_first';
    }
    await tx`
      UPDATE fb_chat_telegram_settings SET
        chat_id = ${v.chatId}, lead_chat_id = ${v.leadChatId}, user_ids = ${v.userIds}, api_id = ${v.apiId},
        api_hash_enc = ${sealOrNull(v.apiHash)},
        session_enc = ${sealOrNull(v.session)}, session_last4 = ${v.session ? v.session.slice(-4) : null},
        bot_token_enc = ${sealOrNull(v.botToken)}, bot_token_last4 = ${v.botToken ? v.botToken.slice(-4) : null},
        updated_at = NOW(), updated_by = NULL, env_imported_at = NOW()`;
    return 'imported';
  });
  if (outcome === 'imported') {
    invalidateTelegramSettings();
    slog.info('Telegram settings imported from env; the env vars are no longer read');
  }
  return outcome;
}
