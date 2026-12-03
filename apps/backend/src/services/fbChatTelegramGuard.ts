import type { SqlLike } from '../db';
import type { Env } from '../types';

// The Facebook chat hub speaks to Telegram as one account or one bot, from
// one ERP. A second ERP that holds the same settings signs the same account
// in from a second place, and Telegram ends the session for both: prod's hub
// was down for a week from 2026-11-22 for that. A copy of prod's database
// also holds prod's topics and cursors, so even with a login of its own it
// would post prod's chats into prod's group again.

export type FbChatTelegramRefusal = 'non_production' | 'copy';

export const FB_CHAT_TELEGRAM_REFUSAL_TEXT: Record<FbChatTelegramRefusal, string> = {
  non_production: 'Off on this ERP: it is not the production environment.',
  copy: 'Off on this ERP: its database is a copy of production.',
};

/**
 * Why this instance must not run the hub, or null. FB_CHAT_TELEGRAM_ALLOW_NONPROD=1
 * lifts it, for a test ERP with a Telegram account and group of its own. It is
 * an env var because it describes the instance: the database arrives from prod.
 */
export async function fbChatTelegramRefusal(env: Env, sql: SqlLike): Promise<FbChatTelegramRefusal | null> {
  if (env.FB_CHAT_TELEGRAM_ALLOW_NONPROD === '1') return null;
  const railway = env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_ENVIRONMENT;
  if (railway && railway !== 'production') return 'non_production';
  return (await isProdCopy(sql)) ? 'copy' : null;
}

/** The database arrived from prod by the nightly sync. No override lifts this. */
export async function isProdCopy(sql: SqlLike): Promise<boolean> {
  // Only the prod→dev sync creates this table (deploy/railway-sync/scrub.sql).
  const [marker] = await sql<{ present: boolean }[]>`SELECT to_regclass('public.env_marker') IS NOT NULL AS present`;
  return !!marker?.present;
}
