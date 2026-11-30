import type postgres from 'postgres';
import { log } from '../lib/log';
import { notifyManagers } from '../lib/notify';
import { TelegramError } from '../lib/telegramBot';
import { terminalTelegramAuthError } from '../lib/telegramUser';
import type { Budget, FbChatTelegramConfig } from './fbChatTelegram';

// The hub's alert queue: fb_chat_events rows with an `alert` and no
// `alerted_at`. Two lanes, so neither holds the other: account alerts go to
// the hub group's General topic, website leads to the lead chat when one is
// set. Three kinds of failure are told apart:
//   - a rate limit pauses the whole tick, as everywhere in the hub;
//   - a chat that refuses us (not a member, wrong id), a session Telegram
//     ended, or Telegram being down fails every alert the same way, so that
//     lane waits and nothing is counted against the rows;
//   - a refusal of the message itself is counted, spaced out, and given up
//     on after ALERT_MAX_ATTEMPTS, so one row cannot hold the queue.

const flog = log.child({ module: 'fbChat' });

const LANE_BATCH = 5;
export const ALERT_MAX_ATTEMPTS = 5;
/** Minutes before tries 2, 3, 4 and 5. */
const ALERT_BACKOFF_MIN = [1, 5, 30, 120];
const ALERT_ERROR_MAX = 300;

// A lead chat the hub can't post to is retried this often.
const LEAD_RETRY_MS = 60_000;
let leadRetryAt = 0;

/** Tests: forget a lead chat failure. */
export function resetLeadRetryForTests(): void {
  leadRetryAt = 0;
}

// A 400 that is about the chat or the account, not about what the message
// says. One missing here is counted against the alert instead: after the last
// try managers are told in the app, and the list grows by what they report.
const CHAT_REFUSAL = new RegExp([
  'chat not found', 'CHAT_WRITE_FORBIDDEN', 'CHAT_ID_INVALID', 'PEER_ID_INVALID', 'CHANNEL_PRIVATE', 'CHANNEL_INVALID',
  'USER_BANNED_IN_CHANNEL', 'kicked', 'not a member', 'not enough rights', 'have no rights', 'CHAT_ADMIN_REQUIRED',
  'CHAT_RESTRICTED', 'CHAT_SEND_PLAIN_FORBIDDEN', 'TOPIC_CLOSED', 'TOPIC_DELETED', 'thread not found',
  'upgraded to a supergroup', 'deactivated', 'PEER_FLOOD', 'AUTH_KEY', 'SESSION_',
].join('|'), 'i');

const rateLimited = (e: unknown) => e instanceof TelegramError && e.retryAfterSec !== null && e.retryAfterSec > 0;

/**
 * Telegram refused this message itself; the same send ends the same way.
 * Only a plain 400: 401, 403, 404, 406 and 409 are about the token, the
 * session or the chat, in the Bot API and for an account alike.
 */
const messageRefused = (e: unknown): e is TelegramError =>
  e instanceof TelegramError && !rateLimited(e) && e.code === 400 && !CHAT_REFUSAL.test(e.message)
  && terminalTelegramAuthError(e) === null;

type Alert = { id: number; kind: string; alert: string; attempts: number };

const due = (sql: postgres.Sql, leads: boolean) => sql<Alert[]>`
  SELECT id::int AS id, kind, alert, alert_attempts AS attempts FROM fb_chat_events
   WHERE alert IS NOT NULL AND alerted_at IS NULL AND alert_failed_at IS NULL
     AND (alert_next_at IS NULL OR alert_next_at <= NOW())
     AND ${leads ? sql`kind = 'web_lead'` : sql`kind <> 'web_lead'`}
   ORDER BY id LIMIT ${LANE_BATCH}`;

/** Counts a refused message; past the last try the row leaves the queue and managers are told. */
async function refused(sql: postgres.Sql, a: Alert, e: TelegramError): Promise<void> {
  const attempts = a.attempts + 1;
  const error = `${e.code} ${e.message}`.slice(0, ALERT_ERROR_MAX);
  const wait = ALERT_BACKOFF_MIN[attempts - 1];
  if (attempts < ALERT_MAX_ATTEMPTS && wait !== undefined) {
    await sql`
      UPDATE fb_chat_events
         SET alert_attempts = ${attempts}, alert_error = ${error},
             alert_next_at = NOW() + make_interval(mins => ${wait})
       WHERE id = ${a.id}`;
    flog.warn('telegram refused an alert; it will be tried again', { eventId: a.id, kind: a.kind, attempts, error });
    return;
  }
  await sql.begin(async (tx) => {
    await tx`
      UPDATE fb_chat_events
         SET alert_attempts = ${attempts}, alert_error = ${error}, alert_next_at = NULL, alert_failed_at = NOW()
       WHERE id = ${a.id}`;
    await notifyManagers(tx, {
      kind: 'fb_chat_alert_failed',
      tone: 'warn',
      icon: 'bell',
      title: 'A Telegram alert could not be posted',
      body: `${a.alert.split('\n')[0]} · Telegram answered: ${error}`,
    });
  });
  flog.error('telegram refused an alert; giving up on it', { eventId: a.id, kind: a.kind, attempts, error });
}

async function send(cfg: FbChatTelegramConfig, chatId: string, text: string): Promise<void> {
  // The text is a stranger's on a website lead; no preview of a link in it.
  await cfg.call('sendMessage', { chat_id: chatId, text, link_preview_options: { is_disabled: true } });
}

const posted = (sql: postgres.Sql, a: Alert) => sql`UPDATE fb_chat_events SET alerted_at = NOW() WHERE id = ${a.id}`;

export async function postAlerts(sql: postgres.Sql, cfg: FbChatTelegramConfig, budget: Budget): Promise<void> {
  // Account alerts first: they say a Facebook account stopped working.
  for (const a of await due(sql, false)) {
    if (!budget.take()) return;
    try {
      await send(cfg, cfg.chatId, a.alert);
    } catch (e) {
      // The hub's own group refusing us, or Telegram being down, stops the
      // tick as before: the mirror would fail the same way.
      if (!messageRefused(e)) throw e;
      await refused(sql, a, e);
      continue;
    }
    await posted(sql, a);
  }

  const leadChat = cfg.leadChatId;
  if (leadChat && Date.now() < leadRetryAt) return;
  for (const a of await due(sql, true)) {
    if (!budget.take()) return;
    try {
      await send(cfg, leadChat ?? cfg.chatId, a.alert);
    } catch (e) {
      // A session Telegram ended is the hub's to act on, whichever chat showed it.
      if (rateLimited(e) || terminalTelegramAuthError(e) !== null) throw e;
      if (messageRefused(e)) {
        await refused(sql, a, e);
        continue;
      }
      // Leads sharing the hub's group fail with it, as account alerts do.
      if (!leadChat) throw e;
      leadRetryAt = Date.now() + LEAD_RETRY_MS;
      flog.warn('web lead alert: could not post to WEB_LEAD_TELEGRAM_CHAT_ID', { error: e instanceof Error ? e.message : String(e) });
      return;
    }
    await posted(sql, a);
  }
}
