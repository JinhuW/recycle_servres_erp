import { createHash } from 'node:crypto';
import type postgres from 'postgres';
import {
  FB_CHAT_MEDIA_MAX_UPLOAD_BYTES, FB_CHAT_MEDIA_MIMES, FB_CHAT_REPLY_MEDIA_MAX, type FbChatTelegramState,
} from '@recycle-erp/shared';
import { getDb, type SqlLike } from '../db';
import { chunkForTelegram, FB_CHAT_REPLY_MAX, fbChatTopicName } from '../lib/fbChat';
import { FbChatMediaTooLargeError, ImageRejectedError, fbChatMediaFile, storeFbChatMedia } from '../lib/fbChatMedia';
import { log } from '../lib/log';
import { notifyManagers } from '../lib/notify';
import {
  DOWNLOAD_FILE, TelegramError, TelegramUpload, telegramCaller, type TelegramCall, type TelegramDownload,
} from '../lib/telegramBot';
import { connectUserClient, terminalTelegramAuthError, userAccountCaller, type UserSessionConfig } from '../lib/telegramUser';
import { StorageUnavailableError } from '../r2';
import type { Env } from '../types';
import { notifyOutbox } from './fbChat';
import { postAlerts } from './fbChatAlerts';
import { FB_CHAT_TELEGRAM_REFUSAL_TEXT, fbChatTelegramRefusal } from './fbChatTelegramGuard';
import { readTelegramSettings, type TelegramSettings } from './fbChatTelegramSettings';

// The Telegram half of the Facebook chat hub. One pass:
//   1. reads the bot's updates and queues the replies typed in topics, text
//      or photos (an album is one reply);
//   2. posts account alerts to General;
//   3. mirrors stored messages into each buyer's topic, creating it on first
//      use; a reply typed in the ERP is one of them, named after who typed it;
//   4. renames a topic whose buyer name or location has since changed;
//   5. tells Telegram how each reply ended.
// Every step works from rows, so a pass that dies midway is finished by the
// next one. getUpdates is exclusive per bot token: the advisory lock keeps two
// backend instances from both consuming updates, and the token must not be one
// another program polls.
//
// It speaks to Telegram as a bot or as an ordinary account
// (lib/telegramUser.ts), whichever Leads ▸ Facebook ▸ Settings holds
// (fbChatTelegramSettings.ts); nothing here reads env. An account's session must be connected from one place at a time, or Telegram ends it for
// good. The session advisory lock keeps two instances on one database apart;
// two ERPs with a database each are kept apart by fbChatTelegramGuard.ts.

const flog = log.child({ module: 'fbChat' });

const TICK_MS = 2_000;
const FIRST_RUN_MS = 3_000;
const MIRROR_BATCH = 40;
// More unposted messages than this in one thread go out as a transcript.
const TRANSCRIPT_OVER = 4;
// Telegram allows a bot about 20 messages a minute in one group.
const SENDS_PER_TICK = 6;
// An extension without media support leaves the photos for the hub to fetch
// just after the sync; a message with photos waits this long for them.
const MEDIA_GRACE_SEC = 60;
// Telegram's limits on a photo's caption and on photos per album.
const CAPTION_MAX = 1024;
const ALBUM_MAX = 10;
const TEXT_MAX = 4000;

export type FbChatTelegramConfig = {
  call: TelegramCall;
  chatId: string;
  userIds: Set<string>;
  /** Where the reply cursor is kept: a bot's update id, or an account's last message id. */
  mode: 'bot' | 'user';
  /** Where stored chat photos are read from. Without it none can be read, and photos go as links. */
  env?: Env;
  /** Where website lead alerts go; unset, the group's General topic. */
  leadChatId?: string;
};

const USER_LOCK = 'fb-chat-telegram-session';
const USER_RETRY_MS = 15_000;
// How long an instance may go on as the account after the settings moved the
// hub to the bot: its settings cache (15 s), a pass in flight, and a margin.
const BOT_TAKEOVER_GRACE_MS = 60_000;
// Each failed sign-in is a new connection as the owner's account; a wrong
// setting must not turn into one every few seconds.
const USER_FAIL_BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000];

let testCall: TelegramCall | null = null;
/** Tests replace the Bot API with a recorder. */
export function setFbChatTelegramForTests(call: TelegramCall | null): void {
  testCall = call;
}

/** The account to sign in as, when the settings name one completely. */
export function fbChatUserSession(s: TelegramSettings): UserSessionConfig | null {
  if (!s.chatId || !s.session || !s.apiId || !s.apiHash) return null;
  // Topics exist only in a supergroup, whose id starts -100. A plain group's
  // id (what a group has before Topics is turned on) can never work. The page
  // refuses one; one that arrived another way is refused here too, rather
  // than signing the account in to find that out.
  if (!/^-100\d{5,}$/.test(s.chatId)) {
    flog.error('the Telegram group id is not a supergroup id (-100…); turn Topics on in the group and use its new id');
    return null;
  }
  return { apiId: s.apiId, apiHash: s.apiHash, session: s.session, chatId: s.chatId };
}

/**
 * The bot's config, or null. An account is configured through
 * `fbChatUserSession` and connected by the loop, so it has no `call` until
 * then; `fbChatTelegramConfigured` answers "is Telegram set up at all".
 */
export function fbChatTelegramConfig(s: TelegramSettings, env?: Env): FbChatTelegramConfig | null {
  if (!s.chatId || !(s.botToken || testCall)) return null;
  return {
    call: testCall ?? telegramCaller(s.botToken!), chatId: s.chatId, userIds: new Set(s.userIds), mode: 'bot', env,
    leadChatId: s.leadChatId ?? undefined,
  };
}

export function fbChatTelegramConfigured(s: TelegramSettings): boolean {
  return fbChatTelegramConfig(s) !== null || fbChatUserSession(s) !== null;
}

// How long a connected account goes between checks that Telegram still
// accepts the session, and how many may fail before it reconnects.
const HEALTH_MS = 5 * 60_000;
const HEALTH_FAILURES_MAX = 3;
// Passes that may fail in a row, a blip, before the status says so.
const LOOP_FAILURES_SHOWN = 3;

type HubState = { state: FbChatTelegramState; error: string | null; since: Date };
let hub: HubState = { state: 'off', error: null, since: new Date() };

function setHub(state: FbChatTelegramState, error: string | null = null, since = new Date()): void {
  if (hub.state === state && hub.error === error) return;
  hub = { state, error, since };
}

/** Tests: start from a hub that has done nothing. */
export function resetFbChatTelegramStateForTests(): void {
  hub = { state: 'off', error: null, since: new Date() };
  adoptedChat = null;
}

/** This instance's view of the connection. */
export function fbChatTelegramState(): HubState {
  return hub;
}

/**
 * For /api/health: the state, and for a dead session how long it has been
 * dead and since when (Unix seconds). The uptime check places its daily alert
 * by the latter: an age read off two clocks a second apart can land either
 * side of a five-minute slot's edge.
 */
export function fbChatTelegramHealth(): {
  fbChatTelegram: FbChatTelegramState; fbChatTelegramDeadForSec?: number; fbChatTelegramDeadSince?: number;
} {
  return hub.state === 'dead'
    ? {
      fbChatTelegram: 'dead',
      fbChatTelegramDeadForSec: Math.max(0, Math.floor((Date.now() - hub.since.getTime()) / 1000)),
      fbChatTelegramDeadSince: Math.floor(hub.since.getTime() / 1000),
    }
    : { fbChatTelegram: hub.state };
}

type StateRow = { session_state: 'off' | 'connected' | 'dead'; session_error: string | null; session_changed_at: Date };

/** What the pages show. A standby instance answers with what the instance holding the session last recorded. */
export async function fbChatTelegramStatus(sql: SqlLike): Promise<{ state: FbChatTelegramState; error: string | null; since: string }> {
  const mine = { state: hub.state, error: hub.error, since: hub.since.toISOString() };
  if (hub.state !== 'standby') return mine;
  const [row] = await sql<StateRow[]>`SELECT session_state, session_error, session_changed_at FROM fb_chat_telegram_state`;
  if (!row || row.session_state === 'off') return mine;
  return { state: row.session_state, error: row.session_error, since: row.session_changed_at.toISOString() };
}

/** Names a session or token without holding it. */
export const telegramFingerprint = (secret: string): string =>
  createHash('sha256').update(secret).digest('hex').slice(0, 16);

const deadText = (reason: string): string =>
  `Telegram ended this session (${reason}). Create a new one with apps/backend/scripts/telegram-session.ts and paste it on Leads ▸ Facebook ▸ Settings ▸ Telegram, on this ERP only.`;

async function recordConnected(sql: postgres.Sql, fingerprint: string): Promise<void> {
  await sql`
    UPDATE fb_chat_telegram_state
       SET session_state = 'connected', session_error = NULL, session_changed_at = NOW(), session_fingerprint = ${fingerprint}`;
}

/** Records the session as dead, and tells the managers the first time it is. */
async function recordDead(sql: postgres.Sql, fingerprint: string, error: string): Promise<void> {
  await sql.begin(async (tx) => {
    const news = await tx`
      UPDATE fb_chat_telegram_state
         SET session_state = 'dead', session_error = ${error}, session_changed_at = NOW(), session_fingerprint = ${fingerprint}
       WHERE NOT (session_state = 'dead' AND session_fingerprint IS NOT DISTINCT FROM ${fingerprint})
      RETURNING 1`;
    if (!news.length) return;
    // Telegram can't carry this one: it is the thing that is down.
    await notifyManagers(tx, {
      kind: 'fb_chat_telegram_dead', tone: 'warn', icon: 'alert',
      title: 'Facebook chats are not reaching Telegram',
      body: `${error} Buyer messages and website lead alerts wait until then. Leads ▸ Facebook ▸ Settings shows the state.`,
    });
  });
}

/** The recorded death of this very session, if any. */
async function recordedDead(sql: postgres.Sql, fingerprint: string): Promise<{ error: string; since: Date } | null> {
  const [row] = await sql<{ session_error: string | null; session_changed_at: Date }[]>`
    SELECT session_error, session_changed_at FROM fb_chat_telegram_state
     WHERE session_state = 'dead' AND session_fingerprint = ${fingerprint}`;
  return row ? { error: row.session_error ?? deadText('unknown'), since: row.session_changed_at } : null;
}

type PhotoSize = { file_id: string; width: number; height: number; file_size?: number };

type Message = {
  message_id: number;
  message_thread_id?: number;
  is_topic_message?: boolean;
  chat: { id: number };
  /** Unix seconds. Absent from the account's history reads. */
  date?: number;
  from?: { id: number; is_bot: boolean; first_name?: string; last_name?: string; username?: string };
  text?: string;
  caption?: string;
  /** The same photo in several sizes. */
  photo?: PhotoSize[];
  document?: { file_id: string; mime_type?: string; file_size?: number };
  /** Shared by the messages of one album. */
  media_group_id?: string;
};

type Update = { update_id: number; message?: Message };

export class Budget {
  private left = SENDS_PER_TICK;
  /**
   * Takes `n` sends, all or none. A fresh budget lets one step overdraw it, so
   * a step bigger than a whole tick still goes out, at the start of one.
   */
  take(n = 1): boolean {
    if (this.left <= 0 || (n > this.left && this.left < SENDS_PER_TICK)) return false;
    this.left -= n;
    return true;
  }
}

/**
 * Moves the bot's offset past every update Telegram still holds, handling
 * none: `offset -1` answers the newest and confirms all before it.
 */
async function placeBotCursor(sql: postgres.Sql, cfg: FbChatTelegramConfig): Promise<void> {
  const newest = await cfg.call<Update[]>('getUpdates', { offset: -1, timeout: 0, limit: 1, allowed_updates: ['message'] });
  const last = newest.at(-1);
  await sql`
    UPDATE fb_chat_telegram_state
       SET bot_cursor_placed = TRUE${last ? sql`, "offset" = ${last.update_id + 1}` : sql``}`;
  flog.info('fb chat telegram bot cursor placed; earlier updates are not replies', { offset: last ? last.update_id + 1 : null });
}

async function pollUpdates(sql: postgres.Sql, cfg: FbChatTelegramConfig): Promise<number> {
  let notBefore: number | null = null;
  if (cfg.mode === 'bot') {
    const [bot] = await sql<{ placed: boolean; since: Date | null }[]>`
      SELECT bot_cursor_placed AS placed, bot_mode_since AS since FROM fb_chat_telegram_state`;
    if (!bot!.placed) {
      await placeBotCursor(sql, cfg);
      return 0;
    }
    // Belt and braces for whatever the placement did not cover: nothing
    // written before the bot took over is a reply to it (adoptGroup dates a
    // takeover from the account a grace period on).
    if (bot!.since) notBefore = Math.floor(bot!.since.getTime() / 1000);
  }
  const column = cfg.mode === 'user' ? 'user_last_message_id' : 'offset';
  const [state] = await sql<{ cursor: string }[]>`SELECT ${sql(column)} AS cursor FROM fb_chat_telegram_state`;
  let cursor = Number(state!.cursor);
  const updates = await cfg.call<Update[]>('getUpdates', {
    offset: cursor, timeout: 0, limit: 50, allowed_updates: ['message'],
  });
  const units = replyUnits(updates);
  const done = new Set<number>();
  let queued = 0;
  for (const unit of units) {
    const n = await handleUnit(sql, cfg, unit, notBefore);
    // The photo store is busy: this and everything after it waits for the next tick.
    if (n === 'later') break;
    queued += n;
    for (const u of unit) done.add(u.update_id);
    const next = safeCursor(updates, units, done);
    if (next !== cursor) {
      await sql`UPDATE fb_chat_telegram_state SET ${sql(column)} = ${next}`;
      cursor = next;
    }
  }
  return queued;
}

/**
 * The batch's updates as replies, in the order each first appears: the
 * messages of one album (same group, topic and sender) together, ordered by
 * message id, every other update on its own. Album messages a later batch
 * brings are a reply of their own there.
 */
function replyUnits(updates: Update[]): Update[][] {
  const units: Update[][] = [];
  const albums = new Map<string, Update[]>();
  for (const u of updates) {
    const m = u.message;
    if (!m?.media_group_id) {
      units.push([u]);
      continue;
    }
    const key = [m.chat.id, m.message_thread_id ?? '', m.from?.id ?? '', m.media_group_id].join(':');
    const album = albums.get(key);
    if (album) {
      album.push(u);
      continue;
    }
    const fresh = [u];
    albums.set(key, fresh);
    units.push(fresh);
  }
  for (const album of albums.values()) album.sort((a, b) => a.message!.message_id - b.message!.message_id);
  return units;
}

/**
 * The cursor once the `done` updates are handled: the first update not yet
 * handled, but never inside a handled album. Read again from inside one, its
 * later photos would come back without the first message and be queued as a
 * second reply; read again from its start, the whole album is regrouped and
 * meets its own row (keyed on the first message), so nothing is queued twice.
 */
function safeCursor(updates: Update[], units: Update[][], done: Set<number>): number {
  const pending = updates.filter((u) => !done.has(u.update_id)).map((u) => u.update_id);
  let at = pending.length ? Math.min(...pending) : Math.max(...updates.map((u) => u.update_id)) + 1;
  for (let moved = true; moved;) {
    moved = false;
    for (const unit of units) {
      const ids = unit.map((u) => u.update_id);
      const first = Math.min(...ids);
      if (first < at && Math.max(...ids) >= at) {
        at = first;
        moved = true;
      }
    }
  }
  return at;
}

const SEND_MIMES: ReadonlySet<string> = new Set(FB_CHAT_MEDIA_MIMES);
const MB = 1024 * 1024;
const SUPPORTED = 'Only text, photos, and JPEG, PNG or WebP files can be sent to Facebook.';
const NOT_FORWARDED = 'Nothing was forwarded.';

type TgFile = { fileId: string; mime: string; size?: number };

/** The photo a message carries, in its largest size, or an image sent as a file; null for anything else. */
function fileOf(m: Message): TgFile | null {
  if (m.photo?.length) {
    const big = m.photo.reduce((a, b) => (b.width * b.height >= a.width * a.height ? b : a));
    // Telegram re-encodes every photo it is sent as a JPEG.
    return { fileId: big.file_id, mime: 'image/jpeg', size: big.file_size };
  }
  const mime = m.document?.mime_type?.toLowerCase();
  if (m.document && mime && SEND_MIMES.has(mime)) return { fileId: m.document.file_id, mime, size: m.document.file_size };
  return null;
}

/** The stored photo's id, a refusal to tell the topic, or 'later' when the store is busy. */
async function storeTelegramFile(
  sql: postgres.Sql, cfg: FbChatTelegramConfig, f: TgFile,
): Promise<{ id: string } | { refusal: string } | 'later'> {
  const tooLarge = { refusal: `Too large to send (the limit is ${FB_CHAT_MEDIA_MAX_UPLOAD_BYTES / MB} MB a photo). ${NOT_FORWARDED}` };
  if ((f.size ?? 0) > FB_CHAT_MEDIA_MAX_UPLOAD_BYTES) return tooLarge;
  try {
    const { bytes } = await cfg.call<TelegramDownload>(DOWNLOAD_FILE, { file_id: f.fileId });
    if (bytes.length > FB_CHAT_MEDIA_MAX_UPLOAD_BYTES) return tooLarge;
    if (!cfg.env) throw new StorageUnavailableError();
    const { id } = await storeFbChatMedia(sql, cfg.env, bytes, f.mime, 'telegram');
    return { id };
  } catch (e) {
    // A refusal on Telegram's side (a bot's 20 MB limit, a file gone) is
    // final; a rate limit pauses the pass, and a network or server error
    // fails the tick, which reads the update again on the next one.
    if (e instanceof TelegramError && !e.retryAfterSec && e.code >= 400 && e.code < 500) {
      flog.warn('fb chat telegram photo download refused', { error: e.message });
      return { refusal: `Telegram did not hand over the file (${e.message}). ${NOT_FORWARDED}` };
    }
    if (e instanceof ImageRejectedError) {
      if (e.reason === 'busy') return 'later';
      return { refusal: `The image could not be read. ${SUPPORTED} ${NOT_FORWARDED}` };
    }
    if (e instanceof FbChatMediaTooLargeError) return tooLarge;
    // Missing storage is configuration: retrying every tick would hold every
    // later reply behind this one. The sender is told, and can send again.
    if (e instanceof StorageUnavailableError) {
      flog.error('fb chat telegram photo not stored', e);
      return { refusal: `Photos cannot be stored on the ERP right now. ${NOT_FORWARDED} Send it again later.` };
    }
    throw e;
  }
}

/** One reply: a text message, or a photo or album with its caption. Answers how many were queued. */
async function handleUnit(
  sql: postgres.Sql, cfg: FbChatTelegramConfig, unit: Update[], notBefore: number | null,
): Promise<number | 'later'> {
  const u = unit[0]!;
  const m = u.message;
  // Every message the pass passes over says why, without its text: a reply
  // that never reaches Facebook is otherwise invisible.
  const skip = (reason: string) => {
    flog.info('fb chat telegram message skipped', {
      reason, messageId: m?.message_id ?? u.update_id, topicId: m?.message_thread_id ?? null,
      fromId: m?.from?.id ?? null, ownPost: m?.from?.is_bot ?? null, hasText: !!m?.text,
      hasMedia: !!(m?.photo || m?.document), parts: unit.length,
    });
    return 0;
  };
  if (!m) return skip('not a message');
  if (String(m.chat.id) !== cfg.chatId) return skip('another chat');
  if (notBefore !== null && m.date !== undefined && m.date < notBefore) return skip('before the bot took over');
  if (!m.from) return skip('no sender');
  if (m.from.is_bot) return skip('own post');
  // General and service messages carry no topic; a reply belongs to a buyer.
  if (!m.is_topic_message || !m.message_thread_id) return skip('not in a topic');
  if (cfg.userIds.size && !cfg.userIds.has(String(m.from.id))) return skip('sender not allowed');
  const [thread] = await sql<{ id: number }[]>`
    SELECT id::int AS id FROM fb_chat_threads WHERE telegram_topic_id = ${m.message_thread_id}`;
  if (!thread) return skip('topic has no conversation');
  const reply = (text: string) => cfg.call('sendMessage', {
    chat_id: cfg.chatId, message_thread_id: m.message_thread_id, text,
    reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
  }).catch((e) => flog.warn('telegram reply failed', e));
  const refuse = async (text: string) => {
    await reply(text);
    return 0;
  };

  const text = unit.length === 1 ? m.text?.trim() : undefined;
  const files = text ? [] : unit.map((x) => fileOf(x.message!));
  // An album's caption sits on whichever of its messages it was typed on.
  const body = text ?? unit.map((x) => x.message?.caption?.trim()).find(Boolean) ?? '';
  // A leading slash is a bot command or a note to self, never for the buyer.
  if (body.startsWith('/')) return skip('note to self');
  // A reply goes whole or not at all: one part that cannot be sent holds back the album.
  if (!text && files.some((f) => !f)) return refuse(`${SUPPORTED} ${NOT_FORWARDED}`);
  if (body.length > FB_CHAT_REPLY_MAX) {
    return refuse(`Too long to send (${body.length} characters; the limit is ${FB_CHAT_REPLY_MAX}). Not forwarded.`);
  }
  const media: string[] = [];
  for (const f of files.slice(0, FB_CHAT_REPLY_MEDIA_MAX)) {
    const stored = await storeTelegramFile(sql, cfg, f!);
    if (stored === 'later') return 'later';
    if ('refusal' in stored) return refuse(stored.refusal);
    media.push(stored.id);
  }
  const who = [m.from.first_name, m.from.last_name].filter(Boolean).join(' ') || m.from.username || String(m.from.id);
  const rows = await sql`
    INSERT INTO fb_chat_messages (
      thread_id, direction, source, body, media, send_state, tg_chat_id, tg_message_id, tg_user_id, tg_user_name, mirrored_at)
    VALUES (${thread.id}, 'out', 'telegram', ${body}, ${sql.json(media)}, 'queued', ${cfg.chatId}, ${m.message_id}, ${m.from.id}, ${who}, NOW())
    ON CONFLICT (thread_id, tg_chat_id, tg_message_id) DO NOTHING
    RETURNING id`;
  if (rows.length) {
    if (media.length) flog.info('fb chat telegram photo reply queued', { messageId: m.message_id, photos: media.length });
    // Answering is reading: the chat stops showing as unread for the team.
    await sql`UPDATE fb_chat_threads SET read_seq = last_seq WHERE id = ${thread.id}`;
    await notifyOutbox(sql);
  }
  return rows.length;
}

export { resetLeadRetryForTests } from './fbChatAlerts';

type Unmirrored = {
  id: number; thread_id: number; direction: 'in' | 'out'; body: string; images: string[]; backfill: boolean;
  /** Stored photo ids, in bubble order. */
  media: string[];
  /** Has photo links, none stored yet, and is young enough that they may still arrive. */
  media_pending: boolean;
  fb_sent_label: string | null;
  source: 'facebook' | 'telegram' | 'erp';
  /** For a reply typed in the ERP: that user's name, null once the user is gone. */
  erp_name: string | null;
};

const firstName = (name: string | null) => name?.trim().split(/\s+/)[0] || null;

/** Who an outbound message is shown as: the account's holder, or the ERP user who typed it. */
function ourName(m: Pick<Unmirrored, 'source' | 'erp_name'>): string {
  if (m.source !== 'erp') return 'You';
  const who = firstName(m.erp_name);
  return who ? `${who} (ERP)` : 'ERP';
}

type ThreadRow = {
  id: number; fb_thread_id: string; buyer_name: string | null; buyer_location: string | null;
  listing_id: string | null; listing_title: string | null;
  telegram_topic_id: string | null; telegram_topic_name: string | null; header_sent_at: Date | null;
  account_label: string; fb_uid: string;
  rating: string | null; rating_count: number | null; joined_year: number | null;
};

function header(t: ThreadRow): string {
  const stars = t.rating == null ? 'no ratings yet'
    : `⭐ ${Number(t.rating).toFixed(1)}${t.rating_count == null ? '' : ` (${t.rating_count} rating${t.rating_count === 1 ? '' : 's'})`}`;
  const lines = [`👤 ${t.buyer_name ?? 'Unknown buyer'} · ${stars}`];
  const where = [t.buyer_location && `📍 ${t.buyer_location}`, t.joined_year && `on Facebook since ${t.joined_year}`].filter(Boolean);
  if (where.length) lines.push(where.join(' · '));
  if (t.listing_title || t.listing_id) {
    lines.push(`🛒 ${[t.listing_title, t.listing_id && `https://www.facebook.com/marketplace/item/${t.listing_id}/`].filter(Boolean).join(' — ')}`);
  }
  lines.push(`🔑 Account: ${t.account_label || t.fb_uid}`);
  lines.push('', 'Reply here to answer on Facebook. Start a line with / to keep a note to yourself.');
  return lines.join('\n');
}

const gone = (e: unknown) => e instanceof TelegramError
  && /thread not found|topic.?(deleted|closed|not.?found)|TOPIC_/i.test(e.message);

// Telegram refusing the photo itself (dimensions, ratio, format). Retrying
// would refuse it again every tick and hold up the rest of the thread.
const photoRefused = (e: unknown) => e instanceof TelegramError
  && e.code === 400 && !e.retryAfterSec && !gone(e);

/** Sends the stored photos; if Telegram refuses them, `fallback` gets the message across instead. */
async function sendStoredOr(send: () => Promise<void>, fallback: () => Promise<void>): Promise<void> {
  try {
    await send();
  } catch (e) {
    if (!photoRefused(e)) throw e;
    flog.warn('fb chat telegram photo refused', { error: (e as Error).message });
    await fallback();
  }
}

/** The thread's topic, created or renamed as needed. Null when out of budget. */
async function ensureTopic(sql: postgres.Sql, cfg: FbChatTelegramConfig, t: ThreadRow, budget: Budget): Promise<number | null> {
  const name = fbChatTopicName(t.buyer_name, t.buyer_location, t.fb_thread_id);
  let topicId = t.telegram_topic_id == null ? null : Number(t.telegram_topic_id);
  if (topicId == null) {
    if (!budget.take()) return null;
    const made = await cfg.call<{ message_thread_id: number }>('createForumTopic', { chat_id: cfg.chatId, name });
    topicId = made.message_thread_id;
    await sql`
      UPDATE fb_chat_threads SET telegram_topic_id = ${topicId}, telegram_topic_name = ${name}, header_sent_at = NULL
       WHERE id = ${t.id}`;
    await sql`INSERT INTO fb_chat_events (thread_id, kind, detail) VALUES (${t.id}, 'topic_created', ${sql.json({ topic_id: topicId, name })})`;
  } else if (t.telegram_topic_name !== name) {
    // The location often arrives after the first message, from the profile page.
    if (!budget.take()) return null;
    try {
      await cfg.call('editForumTopic', { chat_id: cfg.chatId, message_thread_id: topicId, name });
    } catch (e) {
      // Telegram refuses a rename to the name the topic already has.
      if (!(e instanceof TelegramError) || !/not.?modified/i.test(e.message)) throw e;
    }
    await sql`UPDATE fb_chat_threads SET telegram_topic_name = ${name} WHERE id = ${t.id}`;
  }
  if (!t.header_sent_at) {
    if (!budget.take()) return null;
    await cfg.call('sendMessage', {
      chat_id: cfg.chatId, message_thread_id: topicId, text: header(t), link_preview_options: { is_disabled: true },
    });
    await sql`UPDATE fb_chat_threads SET header_sent_at = NOW() WHERE id = ${t.id}`;
  }
  return topicId;
}

function speaker(m: Unmirrored, buyer: string): string {
  const when = m.fb_sent_label ? `[${m.fb_sent_label}] ` : '';
  return `${when}${m.direction === 'in' ? buyer : ourName(m)}:`;
}

function transcriptLine(m: Unmirrored, buyer: string): string {
  const text = [m.body, ...m.images.map(() => '[photo]')].filter(Boolean).join(' ');
  return `${speaker(m, buyer)} ${text}`;
}

/**
 * Some of the Telegram calls for one tick's work, and the messages that are in
 * the topic once all of them succeeded. `cost` is how many sends it may make;
 * the budget is taken for all of them before the first, so a step is either
 * posted whole or left for the next tick, and nothing goes out twice.
 */
type Step = { cost: number; ids: number[]; run: () => Promise<void> };

type MediaReader = (id: string) => Promise<TelegramUpload | null>;

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

function mediaReader(sql: postgres.Sql, env: Env | undefined): MediaReader {
  return async (id) => {
    if (!env) return null;
    const file = await fbChatMediaFile(sql, env, id);
    return file && new TelegramUpload(file.bytes, file.mime, `photo.${EXT[file.mime] ?? 'jpg'}`);
  };
}

/** The message's stored photos that can still be read; one that cannot is left out. */
async function readPhotos(m: Unmirrored, read: MediaReader): Promise<TelegramUpload[]> {
  const files: TelegramUpload[] = [];
  for (const id of m.media) {
    const f = await read(id);
    if (f) files.push(f);
  }
  return files;
}

const albumsOf = (n: number) => Math.ceil(n / ALBUM_MAX);

async function sendText(cfg: FbChatTelegramConfig, topicId: number, text: string): Promise<void> {
  for (const chunk of chunkForTelegram(text, TEXT_MAX)) {
    await cfg.call('sendMessage', {
      chat_id: cfg.chatId, message_thread_id: topicId, text: chunk, link_preview_options: { is_disabled: true },
    });
  }
}

/** Photos as bytes: one photo alone, more as albums of up to ten, the caption on the very first. */
async function sendPhotos(cfg: FbChatTelegramConfig, topicId: number, files: TelegramUpload[], caption: string): Promise<void> {
  for (let at = 0; at < files.length; at += ALBUM_MAX) {
    const group = files.slice(at, at + ALBUM_MAX);
    const text = at === 0 && caption ? caption : undefined;
    if (group.length === 1) {
      await cfg.call('sendPhoto', { chat_id: cfg.chatId, message_thread_id: topicId, photo: group[0], caption: text });
    } else {
      await cfg.call('sendMediaGroup', {
        chat_id: cfg.chatId, message_thread_id: topicId,
        media: group.map((photo, i) => ({ type: 'photo', media: photo, ...(i === 0 && text ? { caption: text } : {}) })),
      });
    }
  }
}

function photosCost(text: string, photos: number): number {
  return (text.length > CAPTION_MAX ? chunkForTelegram(text, TEXT_MAX).length : 0) + albumsOf(photos);
}

/**
 * Photos with their words: the words as the caption where they fit, else
 * posted first, with `short` as the caption.
 */
async function sendCaptioned(
  cfg: FbChatTelegramConfig, topicId: number, files: TelegramUpload[], text: string, short: string,
): Promise<void> {
  if (text.length <= CAPTION_MAX) return sendPhotos(cfg, topicId, files, text);
  await sendText(cfg, topicId, text);
  await sendPhotos(cfg, topicId, files, short);
}

/** A message whose photos were never stored: the links, for Telegram to fetch, else as text. */
async function sendPhotoLinks(cfg: FbChatTelegramConfig, topicId: number, m: Unmirrored, text: string): Promise<void> {
  const [first, ...more] = m.images;
  try {
    await cfg.call('sendPhoto', {
      chat_id: cfg.chatId, message_thread_id: topicId, photo: first, caption: text.slice(0, 1000) || undefined,
    });
    for (const url of more) await cfg.call('sendPhoto', { chat_id: cfg.chatId, message_thread_id: topicId, photo: url });
    return;
  } catch (e) {
    if (gone(e) || (e instanceof TelegramError && e.retryAfterSec)) throw e;
    // Telegram could not fetch the image; the link still gets it across.
  }
  await cfg.call('sendMessage', { chat_id: cfg.chatId, message_thread_id: topicId, text: [text, ...m.images].filter(Boolean).join('\n') });
}

/** One message on its own, as it happens. */
function liveStep(cfg: FbChatTelegramConfig, topicId: number, m: Unmirrored, buyer: string, read: MediaReader): Step {
  // Named either way: posted as an ordinary account, a buyer's message would
  // otherwise read as the owner's own on a phone signed in to that account.
  const who = m.direction === 'in' ? `👤 ${buyer}:` : `↩️ ${ourName(m)}:`;
  const text = `${who} ${m.body}`.trimEnd();
  // Sending links costs at most one send per photo, plus the fallback.
  const linkCost = m.images.length + 1;
  if (m.media.length) {
    return {
      cost: Math.max(photosCost(text, m.media.length), linkCost),
      ids: [m.id],
      run: async () => {
        const files = await readPhotos(m, read);
        const without = () => (m.images.length ? sendPhotoLinks(cfg, topicId, m, text) : sendText(cfg, topicId, `${text} [photo]`));
        if (files.length) return sendStoredOr(() => sendCaptioned(cfg, topicId, files, text, who), without);
        return without();
      },
    };
  }
  if (m.images.length) return { cost: linkCost, ids: [m.id], run: () => sendPhotoLinks(cfg, topicId, m, text) };
  return { cost: chunkForTelegram(text, TEXT_MAX).length, ids: [m.id], run: () => sendText(cfg, topicId, text) };
}

/**
 * Many messages as a transcript: lines of text, broken at each message with
 * stored photos, which goes as its own album captioned with its line.
 * `title` heads whatever goes first.
 */
function transcriptSteps(
  cfg: FbChatTelegramConfig, topicId: number, messages: Unmirrored[], buyer: string, title: string, read: MediaReader,
): Step[] {
  const steps: Step[] = [];
  let lines: string[] = [];
  let ids: number[] = [];
  let head = title;
  const flush = () => {
    if (!ids.length) return;
    const text = lines.join('\n');
    steps.push({ cost: 1, ids, run: () => sendText(cfg, topicId, text) });
    lines = [];
    ids = [];
  };
  for (const m of messages) {
    if (m.media.length) {
      flush();
      const lead = head;
      const short = lead + speaker(m, buyer);
      const caption = `${short} ${m.body}`.trimEnd();
      head = '';
      steps.push({
        cost: photosCost(caption, m.media.length),
        ids: [m.id],
        run: async () => {
          const files = await readPhotos(m, read);
          const without = () => sendText(cfg, topicId, lead + transcriptLine(m, buyer));
          if (files.length) return sendStoredOr(() => sendCaptioned(cfg, topicId, files, caption, short), without);
          return without();
        },
      });
      continue;
    }
    const line = head + transcriptLine(m, buyer);
    head = '';
    if (line.length > TEXT_MAX) {
      // Longer than one message on its own: its parts go out together.
      flush();
      const text = line;
      steps.push({ cost: chunkForTelegram(text, TEXT_MAX).length, ids: [m.id], run: () => sendText(cfg, topicId, text) });
      continue;
    }
    if (ids.length && [...lines, line].join('\n').length > TEXT_MAX) flush();
    lines.push(line);
    ids.push(m.id);
  }
  flush();
  return steps;
}

async function loadThread(sql: postgres.Sql, threadId: number): Promise<ThreadRow> {
  const [t] = await sql<ThreadRow[]>`
    SELECT t.id::int AS id, t.fb_thread_id, t.buyer_name, t.buyer_location, t.listing_id, t.listing_title,
           t.telegram_topic_id, t.telegram_topic_name, t.header_sent_at,
           a.label AS account_label, a.fb_uid, b.rating, b.rating_count, b.joined_year
      FROM fb_chat_threads t JOIN fb_chat_accounts a ON a.id = t.account_id
      LEFT JOIN fb_chat_buyers b ON b.id = t.buyer_id
     WHERE t.id = ${threadId}`;
  return t!;
}

const forgetTopic = (sql: postgres.Sql, threadId: number) => sql`
  UPDATE fb_chat_threads SET telegram_topic_id = NULL, telegram_topic_name = NULL, header_sent_at = NULL
   WHERE id = ${threadId}`;

/** Topics whose buyer name or location changed since they were named. */
async function renameTopics(sql: postgres.Sql, cfg: FbChatTelegramConfig, budget: Budget): Promise<void> {
  const stale = await sql<{ id: number }[]>`
    SELECT id::int AS id FROM fb_chat_threads
     WHERE telegram_topic_id IS NOT NULL AND telegram_topic_name IS NULL ORDER BY id LIMIT 5`;
  for (const { id } of stale) {
    try {
      if ((await ensureTopic(sql, cfg, await loadThread(sql, id), budget)) == null) return;
    } catch (e) {
      if (!gone(e)) throw e;
      await forgetTopic(sql, id);
    }
  }
}

async function mirror(sql: postgres.Sql, cfg: FbChatTelegramConfig, budget: Budget): Promise<number> {
  const rows = await sql<Unmirrored[]>`
    SELECT m.id::int AS id, m.thread_id::int AS thread_id, m.direction, m.body, m.images, m.media, m.backfill,
           m.fb_sent_label, m.source, u.name AS erp_name,
           (jsonb_array_length(m.images) > 0 AND jsonb_array_length(m.media) = 0
             AND m.created_at > NOW() - make_interval(secs => ${MEDIA_GRACE_SEC})) AS media_pending
      FROM fb_chat_messages m LEFT JOIN users u ON u.id = m.erp_user_id
     WHERE m.mirrored_at IS NULL ORDER BY m.id LIMIT ${MIRROR_BATCH}`;
  const byThread = new Map<number, Unmirrored[]>();
  for (const r of rows) byThread.set(r.thread_id, [...(byThread.get(r.thread_id) ?? []), r]);
  const read = mediaReader(sql, cfg.env);
  let posted = 0;
  for (const [threadId, all] of byThread) {
    // A message whose photos may still be on their way waits, and what came
    // after it waits behind it, so the topic keeps the conversation's order.
    const pending = all.findIndex((m) => m.media_pending);
    const messages = pending < 0 ? all : all.slice(0, pending);
    if (!messages.length) continue;
    const t = await loadThread(sql, threadId);
    try {
      const topicId = await ensureTopic(sql, cfg, t, budget);
      if (topicId == null) return posted;
      const buyer = t.buyer_name ?? 'Buyer';
      let steps: Step[];
      if (messages.some((m) => m.backfill) || messages.length > TRANSCRIPT_OVER) {
        // A history longer than one tick goes out over several; only its
        // first part carries the title.
        const [begun] = messages[0]!.backfill ? await sql<{ yes: boolean }[]>`
          SELECT EXISTS (SELECT 1 FROM fb_chat_messages
                          WHERE thread_id = ${threadId} AND backfill AND mirrored_at IS NOT NULL) AS yes` : [{ yes: true }];
        const title = begun!.yes ? '' : '📜 Earlier messages\n';
        steps = transcriptSteps(cfg, topicId, messages, buyer, title, read);
      } else {
        steps = messages.map((m) => liveStep(cfg, topicId, m, buyer, read));
      }
      for (const step of steps) {
        if (!budget.take(step.cost)) return posted;
        await step.run();
        await sql`UPDATE fb_chat_messages SET mirrored_at = NOW() WHERE id IN ${sql(step.ids)}`;
        posted += step.ids.length;
      }
    } catch (e) {
      if (!gone(e)) throw e;
      // The topic was deleted in Telegram: open a new one on the next pass.
      await forgetTopic(sql, threadId);
    }
  }
  return posted;
}

async function ackReplies(sql: postgres.Sql, cfg: FbChatTelegramConfig, budget: Budget): Promise<void> {
  // A reply typed in the ERP has no Telegram message to react or reply to:
  // its outcome is told on its own line, and only once the reply itself is in
  // the topic, so the two never arrive the wrong way round.
  const rows = await sql<{
    id: number; send_state: string; error: string | null; tg_message_id: string | null; topic: string | null;
    source: string; erp_name: string | null; troubled: boolean;
  }[]>`
    SELECT m.id::int AS id, m.send_state, m.error, m.tg_message_id, t.telegram_topic_id AS topic, m.source, u.name AS erp_name,
           EXISTS (SELECT 1 FROM fb_chat_events e
                    WHERE e.thread_id = m.thread_id AND e.kind IN ('send_failed','send_uncertain')
                      AND e.detail->>'message_id' = m.id::text) AS troubled
      FROM fb_chat_messages m JOIN fb_chat_threads t ON t.id = m.thread_id
      LEFT JOIN users u ON u.id = m.erp_user_id
     WHERE m.send_state IN ('sent','failed','uncertain') AND m.acked_at IS NULL
       AND ((m.tg_message_id IS NOT NULL AND m.tg_chat_id = ${cfg.chatId}) OR (m.source = 'erp' AND m.mirrored_at IS NOT NULL))
     ORDER BY m.id LIMIT 10`;
  for (const r of rows) {
    if (r.tg_message_id === null) {
      // The ERP shows a sent reply as sent; Telegram already has its text. One
      // that failed or went unconfirmed first is the exception: the topic was
      // told so, and left at that, someone working there types it again.
      if (r.send_state !== 'sent' || r.troubled) {
        if (!budget.take()) return;
        const who = firstName(r.erp_name);
        const whose = who ? `${who}'s reply from the ERP` : 'A reply from the ERP';
        try {
          await cfg.call('sendMessage', {
            chat_id: cfg.chatId, message_thread_id: r.topic == null ? undefined : Number(r.topic),
            text: r.send_state === 'sent'
              ? `✅ ${whose} was sent to Facebook after all.`
              : r.send_state === 'failed'
                ? `❌ ${whose} was not sent to Facebook: ${r.error ?? 'unknown error'}. Retry it in the ERP.`
                : `⚠️ ${whose} may not have reached the buyer (${r.error ?? 'not confirmed'}). Check the conversation on Facebook before retrying it in the ERP.`,
          });
        } catch (e) {
          if (e instanceof TelegramError && e.retryAfterSec) throw e;
          flog.warn('telegram ack failed', e);
        }
      }
      await sql`UPDATE fb_chat_messages SET acked_at = NOW() WHERE id = ${r.id}`;
      continue;
    }
    if (!budget.take()) return;
    try {
      if (r.send_state === 'sent') {
        await cfg.call('setMessageReaction', {
          chat_id: cfg.chatId, message_id: Number(r.tg_message_id), reaction: [{ type: 'emoji', emoji: '👍' }],
        });
      } else {
        await cfg.call('sendMessage', {
          chat_id: cfg.chatId, message_thread_id: r.topic == null ? undefined : Number(r.topic),
          text: r.send_state === 'failed'
            ? `❌ Not sent to Facebook: ${r.error ?? 'unknown error'}. Send it again to retry.`
            : `⚠️ This reply may not have reached the buyer (${r.error ?? 'not confirmed'}). Check the conversation on Facebook before sending it again.`,
          reply_parameters: { message_id: Number(r.tg_message_id), allow_sending_without_reply: true },
        });
      }
    } catch (e) {
      if (e instanceof TelegramError && e.retryAfterSec) throw e;
      // The owner's message was deleted, or reactions are off: nothing to tell.
      flog.warn('telegram ack failed', e);
    }
    await sql`UPDATE fb_chat_messages SET acked_at = NOW() WHERE id = ${r.id}`;
  }
}

let pausedUntil = 0;

export type FbChatTickResult = { ran: boolean; queued: number; posted: number };

let adoptedChat: string | null = null;

/**
 * Message and topic ids belong to one group. When the hub starts on another,
 * the account cursor would ask the new group for messages after the old one's
 * last id, and threads would post to the old group's topic ids: both start
 * over. The account cursor also starts over after the hub ran as the bot,
 * which moves only its own offset: the account would otherwise read the bot's
 * posts since as replies. The bot, entering from either, places its cursor
 * past what it missed (placeBotCursor), and replies still unacknowledged in
 * the old group are left there: their ids mean nothing in the new one.
 */
async function adoptGroup(sql: postgres.Sql, chatId: string, mode: FbChatTelegramConfig['mode']): Promise<void> {
  const key = `${chatId}|${mode}`;
  if (adoptedChat === key) return;
  // Into bot mode from the account, or from another group. NULLs are a first
  // run, which has nothing to skip.
  const entering = mode === 'bot'
    ? sql`((cursor_chat_id IS NOT NULL AND cursor_chat_id <> ${chatId}) OR (cursor_mode IS NOT NULL AND cursor_mode <> 'bot'))`
    : sql`FALSE`;
  // One statement, so it is atomic without holding a transaction open (an
  // account's pass runs without one). NULL is the first run: adopt, reset nothing.
  // A takeover from the account counts from a grace period on: another
  // instance that has not yet re-read the settings goes on posting buyers'
  // messages as the account, and the bot can't tell those from a reply.
  const [r] = await sql<{ was: string | null }[]>`
    WITH s AS (SELECT cursor_chat_id AS was FROM fb_chat_telegram_state),
    t AS (
      UPDATE fb_chat_threads SET telegram_topic_id = NULL, telegram_topic_name = NULL, header_sent_at = NULL
       WHERE (SELECT was FROM s) IS NOT NULL AND (SELECT was FROM s) <> ${chatId}
         AND (telegram_topic_id IS NOT NULL OR header_sent_at IS NOT NULL)
    ),
    a AS (
      UPDATE fb_chat_messages SET acked_at = NOW()
       WHERE (SELECT was FROM s) IS NOT NULL AND (SELECT was FROM s) <> ${chatId}
         AND acked_at IS NULL AND tg_message_id IS NOT NULL AND tg_chat_id IS DISTINCT FROM ${chatId}
    ),
    u AS (
      UPDATE fb_chat_telegram_state
         SET cursor_chat_id = ${chatId},
             cursor_mode = ${mode},
             user_last_message_id = CASE
               WHEN cursor_chat_id IS NOT NULL AND cursor_chat_id <> ${chatId} THEN 0
               WHEN cursor_mode IS NOT NULL AND cursor_mode <> ${mode} THEN 0
               ELSE user_last_message_id END,
             bot_cursor_placed = CASE WHEN ${entering} THEN FALSE ELSE bot_cursor_placed END,
             bot_mode_since = CASE WHEN NOT ${entering} THEN bot_mode_since
               WHEN cursor_mode = 'user' THEN NOW() + make_interval(secs => ${BOT_TAKEOVER_GRACE_MS / 1000})
               ELSE NOW() END
       WHERE cursor_chat_id IS DISTINCT FROM ${chatId} OR cursor_mode IS DISTINCT FROM ${mode}
    )
    SELECT was FROM s`;
  if (r?.was != null && r.was !== chatId) flog.info('fb chat telegram group changed; reply cursor and topics start over');
  adoptedChat = key;
}

async function pass(sql: postgres.Sql, cfg: FbChatTelegramConfig): Promise<FbChatTickResult> {
  const budget = new Budget();
  await adoptGroup(sql, cfg.chatId, cfg.mode);
  try {
    const queued = await pollUpdates(sql, cfg);
    await postAlerts(sql, cfg, budget);
    const posted = await mirror(sql, cfg, budget);
    await renameTopics(sql, cfg, budget);
    await ackReplies(sql, cfg, budget);
    return { ran: true, queued, posted };
  } catch (e) {
    if (e instanceof TelegramError && e.retryAfterSec) {
      pausedUntil = Date.now() + e.retryAfterSec * 1000;
      flog.warn('telegram rate limit', { retryAfterSec: e.retryAfterSec });
      return { ran: true, queued: 0, posted: 0 };
    }
    throw e;
  }
}

export async function runFbChatTelegramTick(sql: postgres.Sql, cfg: FbChatTelegramConfig): Promise<FbChatTickResult> {
  if (Date.now() < pausedUntil) return { ran: false, queued: 0, posted: 0 };
  // An account's pass runs only on the instance that holds the session lock,
  // so it is alone already; a transaction here would sit idle on one of the
  // pool's ten connections for as long as an album takes to upload.
  if (cfg.mode === 'user') return pass(sql, cfg);
  return sql.begin(async (tx) => {
    // The transaction only holds the lock; the work commits row by row.
    const [lock] = await tx<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended('fb-chat-telegram', 0)) AS ok`;
    if (!lock!.ok) return { ran: false, queued: 0, posted: 0 };
    // It sits idle while photos move to and from Telegram, which can outlast
    // the pool's 60 s idle-in-transaction limit on an album.
    await tx`SET LOCAL idle_in_transaction_session_timeout = '10min'`;
    return pass(sql, cfg);
  }) as Promise<FbChatTickResult>;
}

let kick: (() => void) | null = null;
/** Runs a pass now rather than at the next tick: a buyer's message just landed. */
export function kickFbChatTelegram(): void {
  kick?.();
}

type LoopHooks = {
  /** A pass ran. */
  onRan?: () => void;
  /** Several passes in a row have failed, for reasons that may pass. */
  onFailing?: (error: string) => void;
  /** Telegram no longer accepts the session or token. The loop has stopped itself. */
  onFatal?: (reason: string) => void;
};

function runLoop(sql: postgres.Sql, cfg: FbChatTelegramConfig, hooks: LoopHooks = {}): { stop: () => void } {
  let stopped = false;
  let busy = false;
  let again = false;
  let failures = 0;
  // Another instance may have run the hub in the other mode since this one adopted.
  adoptedChat = null;
  const stop = () => {
    stopped = true;
    // A loop stopped late must not take a newer loop's kick with it.
    if (kick === wake) kick = null;
    clearTimeout(first);
    clearInterval(handle);
  };
  const tick = async () => {
    if (stopped) return;
    if (busy) { again = true; return; }
    busy = true;
    try {
      const r = await runFbChatTelegramTick(sql, cfg);
      // A pass that outlived its loop speaks for a connection already gone.
      if (stopped) return;
      if (r.ran) {
        failures = 0;
        hooks.onRan?.();
      }
      if (r.queued || r.posted) flog.info('fb chat telegram tick', r);
    } catch (e) {
      if (stopped) return;
      const reason = terminalTelegramAuthError(e);
      if (reason && hooks.onFatal) {
        // Every later pass would fail the same way, one error line each.
        stop();
        hooks.onFatal(reason);
        return;
      }
      flog.error('fb chat telegram tick failed', e);
      failures += 1;
      if (failures >= LOOP_FAILURES_SHOWN) hooks.onFailing?.(e instanceof Error ? e.message : String(e));
    } finally {
      busy = false;
      if (again) { again = false; setImmediate(() => void tick()); }
    }
  };
  const wake = () => void tick();
  kick = wake;
  const first = setTimeout(() => void tick(), FIRST_RUN_MS);
  const handle = setInterval(() => void tick(), TICK_MS);
  first.unref?.();
  handle.unref?.();
  return { stop };
}

// What a save may change on a running connection without a new one: who may
// reply, and where lead alerts go.
type Live = { userIds: Set<string>; leadChatId: string | undefined };

// The connection a test message goes out on; null while nothing is connected.
let liveCall: { call: TelegramCall; chatId: string; live: Live } | null = null;

export type FbChatTelegramTestResult = { group: string | null; leads?: string | null };

/**
 * Posts a line to the group's General topic and to the lead chat. Each answers
 * null for sent, or why not; `leads` is absent with no lead chat. Null when
 * nothing is connected.
 */
export async function sendFbChatTelegramTest(by: string): Promise<FbChatTelegramTestResult | null> {
  const at = liveCall;
  if (!at) return null;
  const text = `✅ Test message from the ERP (${by}).`;
  const send = async (chatId: string): Promise<string | null> => {
    try {
      await at.call('sendMessage', { chat_id: chatId, text });
      return null;
    } catch (e) {
      return e instanceof Error ? e.message.slice(0, 200) : 'Telegram refused it';
    }
  };
  const group = await send(at.chatId);
  const leadChatId = at.live.leadChatId;
  return leadChatId && leadChatId !== at.chatId ? { group, leads: await send(leadChatId) } : { group };
}

let connectUser = connectUserClient;
/** Tests sign in to nothing. Null puts the real client back. */
export function setFbChatUserConnectForTests(fn: typeof connectUserClient | null): void {
  connectUser = fn ?? connectUserClient;
}

type SessionLoop = { tick: () => Promise<void>; stop: () => Promise<void> };

/**
 * Signs the account in only while this instance holds the session lock, so a
 * deploy's old and new instances never connect the same session at once. One
 * `tick` is one step: the timer in `startUserSessionLoop` calls it, and so do
 * the tests.
 */
function userSessionLoop(env: Env, session: UserSessionConfig, live: Live): SessionLoop {
  const sql = getDb(env);
  const fingerprint = telegramFingerprint(session.session);
  // Reserved only while it holds the lock: a standby instance keeps none.
  let conn: postgres.ReservedSql | null = null;
  let held: { stop: () => void; disconnect: () => Promise<void>; ping: () => Promise<void> } | null = null;
  let stopped = false;
  let inflight: Promise<void> | null = null;
  let failures = 0;
  let retryAt = 0;
  let dead = false;
  let askedRecord = false;
  let fatal: string | null = null;
  let pingAt = 0;
  let pingFailures = 0;
  let mine: typeof liveCall = null;

  // The client goes first: the lock must never be free while it is connected.
  const release = async () => {
    const was = held;
    held = null;
    if (liveCall === mine) liveCall = null;
    was?.stop();
    await was?.disconnect().catch((e) => flog.warn('telegram session disconnect failed', e));
    const c = conn;
    conn = null;
    if (c) {
      await c`SELECT pg_advisory_unlock(hashtextextended(${USER_LOCK}, 0))`.catch(() => {});
      c.release();
    }
  };

  const acquire = async (): Promise<boolean> => {
    const c = await sql.reserve();
    try {
      const [r] = await c<{ ok: boolean }[]>`SELECT pg_try_advisory_lock(hashtextextended(${USER_LOCK}, 0)) AS ok`;
      if (r?.ok) {
        conn = c;
        return true;
      }
    } catch (e) {
      c.release();
      throw e;
    }
    c.release();
    return false;
  };

  const die = async (reason: string) => {
    dead = true;
    await release();
    const error = deadText(reason);
    setHub('dead', error);
    flog.error('fb chat telegram session is dead; not retrying until it is replaced', { reason });
    await recordDead(sql, fingerprint, error).catch((e) => flog.warn('could not record the dead telegram session', e));
  };

  const step = async () => {
    if (dead) return;
    if (fatal) {
      const reason = fatal;
      fatal = null;
      await die(reason);
      return;
    }
    if (held) {
      await conn!`SELECT 1`;
      if (Date.now() < pingAt) return;
      pingAt = Date.now() + HEALTH_MS;
      try {
        await held.ping();
        pingFailures = 0;
      } catch (e) {
        const reason = terminalTelegramAuthError(e);
        if (reason) {
          await die(reason);
          return;
        }
        pingFailures += 1;
        if (pingFailures >= HEALTH_FAILURES_MAX) throw e;
        flog.warn('fb chat telegram health check failed', { error: e instanceof Error ? e.message : String(e), failures: pingFailures });
      }
      return;
    }
    if (Date.now() < retryAt) return;
    if (!askedRecord) {
      const was = await recordedDead(sql, fingerprint);
      askedRecord = true;
      if (was) {
        dead = true;
        setHub('dead', was.error, was.since);
        flog.warn('fb chat telegram session was recorded dead; not connecting until it is replaced');
        return;
      }
    }
    if (!(await acquire())) {
      setHub('standby');
      return;
    }
    if (stopped) {
      await release();
      return;
    }
    setHub('connecting', hub.state === 'connecting' ? hub.error : null);
    const { client, disconnect } = await connectUser(session);
    // A shutdown that began while Telegram was answering: this client must
    // not outlive the lock, which stop() frees as soon as this step ends.
    if (stopped) {
      await disconnect().catch(() => {});
      await release();
      return;
    }
    const cfg: FbChatTelegramConfig = {
      call: userAccountCaller(client, session.chatId), chatId: session.chatId, mode: 'user', env,
      get userIds() { return live.userIds; },
      get leadChatId() { return live.leadChatId; },
    };
    const loop = runLoop(sql, cfg, {
      onRan: () => setHub('connected'),
      onFailing: (error) => setHub('connecting', `Last pass failed: ${error}`),
      onFatal: (reason) => { fatal = reason; void tick(); },
    });
    held = { ...loop, disconnect, ping: () => client.ping() };
    failures = 0;
    pingFailures = 0;
    pingAt = Date.now() + HEALTH_MS;
    setHub('connected');
    mine = { call: cfg.call, chatId: session.chatId, live };
    liveCall = mine;
    await recordConnected(sql, fingerprint).catch((e) => flog.warn('could not record the telegram session state', e));
    flog.info('fb chat telegram session connected');
  };

  const failed = async (e: unknown) => {
    const reason = terminalTelegramAuthError(e);
    if (reason) {
      await die(reason);
      return;
    }
    const waitMs = USER_FAIL_BACKOFF_MS[Math.min(failures, USER_FAIL_BACKOFF_MS.length - 1)]!;
    failures += 1;
    retryAt = Date.now() + waitMs;
    const error = e instanceof Error ? e.message : String(e);
    setHub('connecting', `Last attempt failed: ${error}`);
    flog.error('fb chat telegram session failed', { error, retryInSec: waitMs / 1000 });
    await release();
  };

  const tick = (): Promise<void> => {
    if (inflight) return inflight;
    if (stopped) return Promise.resolve();
    inflight = step()
      .catch(failed)
      .catch((e) => flog.error('fb chat telegram session step failed', e))
      .finally(() => { inflight = null; });
    return inflight;
  };

  return {
    tick,
    stop: async () => {
      stopped = true;
      await inflight;
      await release();
      if (!dead) setHub('off');
    },
  };
}

/** Tests drive the steps themselves. */
export const fbChatUserSessionLoopForTests = userSessionLoop;

function startUserSessionLoop(env: Env, session: UserSessionConfig, live: Live): { stop: () => Promise<void> } {
  const loop = userSessionLoop(env, session, live);
  void loop.tick();
  const timer = setInterval(() => void loop.tick(), USER_RETRY_MS);
  timer.unref?.();
  return { stop: async () => { clearInterval(timer); await loop.stop(); } };
}

/** A bot has no session to lose; a revoked token is its one terminal error. */
function startBotLoop(env: Env, cfg: FbChatTelegramConfig, live: Live, fingerprint: string): { stop: () => void } {
  const sql = getDb(env);
  setHub('connecting');
  const mine = { call: cfg.call, chatId: cfg.chatId, live };
  liveCall = mine;
  const loop = runLoop(sql, cfg, {
    onRan: () => setHub('connected'),
    onFailing: (error) => setHub('connecting', `Last pass failed: ${error}`),
    onFatal: (reason) => {
      const error = `Telegram refused the bot token (${reason}). Set a working bot token on Leads ▸ Facebook ▸ Settings.`;
      setHub('dead', error);
      if (liveCall === mine) liveCall = null;
      flog.error('fb chat telegram bot token is dead; the loop has stopped', { reason });
      void recordDead(sql, fingerprint, error).catch((e) => flog.warn('could not record the dead telegram bot', e));
    },
  });
  return {
    stop: () => {
      loop.stop();
      if (liveCall === mine) liveCall = null;
      if (hub.state !== 'dead') setHub('off');
    },
  };
}

let reconcileNow: (() => void) | null = null;
/** A setting was saved: apply it now rather than at the next look. */
export function kickFbChatTelegramSettings(): void {
  reconcileNow?.();
}

/**
 * Runs the hub against the saved settings and follows them: a new session,
 * token or group restarts the connection; a new lead chat or allowed-user
 * list applies to the running one.
 */
export function startFbChatTelegramLoop(env: Env): { stop: () => Promise<void> } {
  // Not gated on FLEET_ROLE: that says where the fleet runs, and it has moved
  // between environments. What must hold is that one ERP runs the hub.
  let running: { key: string; live: Live; stop: () => void | Promise<void> } | null = null;
  let stopped = false;
  let inflight: Promise<void> | null = null;
  let again = false;
  let refused: string | null = null;

  const reconcile = async () => {
    const s = await readTelegramSettings(env);
    const session = fbChatUserSession(s);
    const bot = session ? null : fbChatTelegramConfig(s, env);
    const botPrint = telegramFingerprint(s.botToken ?? 'test');
    // What the connection is made of. A change to it is a new connection.
    const key = session ? `user:${session.chatId}:${session.apiId}:${telegramFingerprint(`${session.apiHash}:${session.session}`)}`
      : bot ? `bot:${bot.chatId}:${botPrint}`
        : '';
    if (running && running.key !== key) {
      const was = running;
      running = null;
      await was.stop();
    }
    if (!key) {
      refused = null;
      setHub('off');
      return;
    }
    if (running) {
      running.live.userIds = new Set(s.userIds);
      running.live.leadChatId = s.leadChatId ?? undefined;
      return;
    }
    // Checked before anything connects: a second ERP on the same session gets
    // it revoked for both.
    const refusal = await fbChatTelegramRefusal(env, getDb(env));
    if (stopped) return;
    if (refusal) {
      if (refused !== refusal) flog.warn('fb chat telegram: not started on this ERP', { reason: refusal });
      refused = refusal;
      setHub('off', FB_CHAT_TELEGRAM_REFUSAL_TEXT[refusal]);
      return;
    }
    refused = null;
    const live: Live = { userIds: new Set(s.userIds), leadChatId: s.leadChatId ?? undefined };
    if (session) {
      running = { key, live, ...startUserSessionLoop(env, session, live) };
      return;
    }
    const cfg: FbChatTelegramConfig = {
      call: bot!.call, chatId: bot!.chatId, mode: 'bot', env,
      get userIds() { return live.userIds; },
      get leadChatId() { return live.leadChatId; },
    };
    running = { key, live, ...startBotLoop(env, cfg, live, botPrint) };
  };

  const tick = (): Promise<void> => {
    // A save that lands while a look is under way is looked at right after it.
    if (inflight) { again = true; return inflight; }
    if (stopped) return Promise.resolve();
    inflight = reconcile()
      .catch((e) => flog.warn('fb chat telegram: could not apply the settings; trying again', e))
      .finally(() => {
        inflight = null;
        if (again) { again = false; void tick(); }
      });
    return inflight;
  };
  const wake = () => void tick();
  reconcileNow = wake;
  void tick();
  const timer = setInterval(wake, USER_RETRY_MS);
  timer.unref?.();
  return {
    stop: async () => {
      stopped = true;
      if (reconcileNow === wake) reconcileNow = null;
      clearInterval(timer);
      await inflight;
      await running?.stop();
      running = null;
    },
  };
}
