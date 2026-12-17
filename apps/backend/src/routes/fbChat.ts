import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { authMiddleware } from '../auth';
import { getDb } from '../db';
import {
  FB_CHAT_ACCOUNT_LABEL_MAX, FB_CHAT_CONFIG_KEY, FB_CHAT_MEDIA_MAX_UPLOAD_BYTES, FB_CHAT_MEDIA_MIMES, FB_CHAT_REPLY_MAX_CHARS,
  FB_CHAT_REPLY_MEDIA_MAX,
  FB_CHAT_THREAD_FILTERS, fbChatConfigProblem,
  type FbChatApproveRefusal, type FbChatDeviceAnswer, type FbChatDeviceApproval, type FbChatMediaAnswer, type FbChatMessagesAnswer, type FbChatReplyAnswer,
  type FbChatTelegramSettingsView, type FbChatTelegramStatus, type FbChatTelegramTestAnswer, type FbChatThreadFilter, type FbChatThreadsAnswer,
} from '@recycle-erp/shared';
import {
  FbChatPushError, fbChatConfigValueProblem, parseBuyerPush, parseClaim, parseConfigRequest, parseEnrollRequest,
  parseEventPush, parseSendResult, parseSyncPush,
} from '../lib/fbChat';
import {
  FbChatMediaTooLargeError, ImageRejectedError, fbChatMediaFile, isFbChatMediaId, storeFbChatMedia, type FbChatMediaSource,
} from '../lib/fbChatMedia';
import { clientIp } from '../lib/clientIp';
import { allLimited } from '../lib/concurrency';
import { addLogContext, log } from '../lib/log';
import { telegramCaller } from '../lib/telegramBot';
import { armWake, holdsDraining, listening } from '../lib/pgWake';
import { canRead, readsOpenTo } from '../lib/access';
import { bearerGuard } from '../oauth/guard';
import { StorageUnavailableError } from '../r2';
import {
  claimReply, FB_CHAT_OUTBOX_CHANNEL, FbChatAccountTaken, ingestBuyer, ingestSync, outboundMediaAllowed, recordEvent,
  recordSendResult, touchAccount,
} from '../services/fbChat';
import { configFor, knownFields, notePickup, reportFields, setConfig } from '../services/fbChatConfig';
import {
  approveDevice, decideDevice, deleteDevice, deviceForBearer, enrollDevice, helloDevice, isDeviceBearer, listDevices, touchDevice,
  type DeviceDecision, type DeviceRow,
} from '../services/fbChatDevices';
import {
  alsoMessaged, listAccounts, listMessages, listThreads, markThread, queueErpReply, renameAccount, retryReply, summary,
  topicCount, type ThreadQuery,
} from '../services/fbChatPage';
import { queueFbChatMediaFetch } from '../services/fbChatMediaFetch';
import {
  fbChatTelegramConfigured, fbChatTelegramStatus, kickFbChatTelegram, kickFbChatTelegramSettings, sendFbChatTelegramTest,
} from '../services/fbChatTelegram';
import { FB_CHAT_TELEGRAM_REFUSAL_TEXT, fbChatTelegramRefusal } from '../services/fbChatTelegramGuard';
import {
  invalidateTelegramSettings, openSealed, sealTelegramSecret, splitUserIds, telegramSettings, telegramSettingsKey,
  telegramSettingsRow,
} from '../services/fbChatTelegramSettings';
import type { Env, OAuthCtx, User } from '../types';

// ─── Facebook chat hub ────────────────────────────────────────────────────────
// The owner's Chrome extensions, one per browser profile and Facebook account,
// push their Marketplace conversations here and claim the replies typed in
// Telegram or on the ERP's Leads ▸ Facebook page. The backend owns the one
// bot, so any number of extensions share one group. Self-applies its auth (oauthAdmin pattern): on /push/* a device
// bearer a manager approved, or a fbchat:write service token from extensions
// set up before enrollment existed; /enroll is open; the session cookie on
// everything else, leads_facebook.view for the inbox's reads and a manager for
// the rest.

type Vars = { user: User; oauthCtx: OAuthCtx; device: DeviceRow | null };

const PUSH_PREFIX = '/api/fb-chat/push/';
const ENROLL_PATH = '/api/fb-chat/enroll';
const isPush = (path: string) => path.startsWith(PUSH_PREFIX);
// A held claim wakes on a NOTIFY (services/fbChat.ts → notifyOutbox) from any
// instance. It also looks again this often, in case a write that freed a reply
// sent none: a stale claim turning uncertain, say.
const HOLD_RECHECK_MS = 5_000;

const asVars = (mw: unknown) => mw as MiddlewareHandler<{ Bindings: Env; Variables: Vars }>;
const oauthPushGuard = asVars(bearerGuard({ scopes: ['fbchat:write'] }));

// The inbox. Settings, devices and the Telegram link stay a manager's, reads too.
const INBOX_READS = /^\/api\/fb-chat\/(accounts|summary|threads|threads\/[^/]+\/messages|media\/[^/]+)$/;
const viewGuard = asVars(readsOpenTo('leads_facebook.view', INBOX_READS));
// So what the inbox shows of them goes by who may read them.
const seesSetup = (u: User) => canRead(u, 'settings.manage');
const topicChat = async (env: Env, u: User) =>
  (seesSetup(u) ? (await telegramSettings(env)).chatId ?? undefined : undefined);

// A device may only ask about itself until it is approved, so the extension
// can show its pairing code and learn when to start.
const pushGuard: MiddlewareHandler<{ Bindings: Env; Variables: Vars }> = async (c, next) => {
  const header = c.req.header('authorization');
  if (!isDeviceBearer(header)) {
    c.set('device', null);
    return oauthPushGuard(c, next);
  }
  const sql = getDb(c.env);
  const device = await deviceForBearer(sql, header!);
  if (!device) return c.json({ error: 'invalid_token' }, 401);
  if (device.status !== 'approved' && c.req.path !== `${PUSH_PREFIX}device`) {
    return c.json({ error: device.status === 'pending' ? 'device_pending' : 'device_rejected' }, 403);
  }
  if (device.status === 'approved') await touchDevice(sql, device.id);
  c.set('device', device);
  c.set('oauthCtx', { clientId: `device:${device.id}`, userId: null, scopes: ['fbchat:write'], jti: '' });
  addLogContext({ oauthClientId: `device:${device.id}` });
  return next();
};

const fbChat = new Hono<{ Bindings: Env; Variables: Vars }>()
  .use('*', (c, next) => {
    if (c.req.path === ENROLL_PATH) return next();
    return isPush(c.req.path) ? pushGuard(c, next) : asVars(authMiddleware)(c, next);
  })
  .use('*', (c, next) => (isPush(c.req.path) || c.req.path === ENROLL_PATH ? next() : viewGuard(c, next)))
  .onError((err, c) => {
    if (err instanceof FbChatAccountTaken) return c.json({ error: 'conflict', detail: err.message }, 409);
    throw err;
  });

/** Parses the body, or answers 400 with the reason. */
async function parsed<T>(c: { req: { json: () => Promise<unknown> } }, parse: (v: unknown) => T): Promise<T | string> {
  try {
    return parse(await c.req.json().catch(() => null));
  } catch (err) {
    if (err instanceof FbChatPushError) return err.message;
    throw err;
  }
}
const invalid = (detail: string) => ({ error: 'invalid_request', detail });

// ── Enrollment ────────────────────────────────────────────────────────────────

// Open to anyone, like the website's intake forms: an extension has nothing
// to authenticate with yet. What it gets is a pending device that can do
// nothing until a manager approves it.
fbChat.post('/enroll', async (c) => {
  const info = parseEnrollRequest(await c.req.json().catch(() => null));
  const ip = clientIp((n) => c.req.header(n));
  const outcome = await enrollDevice(getDb(c.env), info, {
    ip: ip.full, ipKey: ip.key, userAgent: c.req.header('user-agent')?.slice(0, 300) ?? null,
  });
  if (outcome === 'ip_limit' || outcome === 'pending_limit') {
    c.header('Retry-After', '3600');
    return c.json({ error: 'too_many_requests', detail: outcome }, 429);
  }
  log.info('fb chat device enrolled', { module: 'fbChat', deviceId: outcome.deviceId, label: info.label });
  return c.json(outcome);
});

// The extension's hello: while pending, every half minute or so; once
// approved, now and then. Answers what it may do.
fbChat.post('/push/device', async (c) => {
  const device = c.var.device;
  if (!device) return c.json({ error: 'not_a_device' }, 400);
  const info = parseEnrollRequest(await c.req.json().catch(() => null));
  await helloDevice(getDb(c.env), device.id, info);
  const answer: FbChatDeviceAnswer = { deviceId: device.id, code: device.code, status: device.status };
  return c.json(answer);
});

// ── Push ──────────────────────────────────────────────────────────────────────

fbChat.post('/push/sync', async (c) => {
  const push = await parsed(c, parseSyncPush);
  if (typeof push === 'string') return c.json(invalid(push), 400);
  const sql = getDb(c.env);
  const { answer, missingMedia } = await sql.begin((tx) => ingestSync(tx, push, c.var.oauthCtx.clientId));
  if (answer.added) kickFbChatTelegram();
  queueFbChatMediaFetch(sql, c.env, missingMedia, kickFbChatTelegram);
  return c.json(answer);
});

const MEDIA_MIMES: ReadonlySet<string> = new Set(FB_CHAT_MEDIA_MIMES);

/**
 * Stores one photo sent as the raw body and answers its id. index.ts caps the
 * body at the upload limit as it streams in; the length header is checked
 * here too so a refusal does not wait for the bytes.
 */
async function storeUpload(c: Context<{ Bindings: Env; Variables: Vars }>, source: FbChatMediaSource) {
  const mime = (c.req.header('content-type') ?? '').toLowerCase().split(';')[0]!.trim();
  if (!MEDIA_MIMES.has(mime)) return c.json({ error: 'unsupported_media_type', detail: `type ${mime || 'unknown'}` }, 415);
  if (Number(c.req.header('content-length')) > FB_CHAT_MEDIA_MAX_UPLOAD_BYTES) {
    return c.json({ error: 'payload_too_large', detail: `max ${FB_CHAT_MEDIA_MAX_UPLOAD_BYTES} bytes` }, 413);
  }
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (!bytes.byteLength) return c.json(invalid('body is empty'), 400);
  if (bytes.byteLength > FB_CHAT_MEDIA_MAX_UPLOAD_BYTES) {
    return c.json({ error: 'payload_too_large', detail: `max ${FB_CHAT_MEDIA_MAX_UPLOAD_BYTES} bytes` }, 413);
  }
  try {
    const stored = await storeFbChatMedia(getDb(c.env), c.env, bytes, mime, source);
    if (stored.created) log.info('fb chat photo stored', { module: 'fbChat', mediaId: stored.id, bytes: bytes.byteLength, source });
    const answer: FbChatMediaAnswer = { mediaId: stored.id };
    return c.json(answer);
  } catch (e) {
    if (e instanceof ImageRejectedError) {
      if (e.reason === 'busy') {
        c.header('Retry-After', '30');
        return c.json({ error: 'busy', detail: 'too many photos being processed' }, 503);
      }
      return c.json({ error: 'unsupported_media_type', detail: e.reason }, 415);
    }
    if (e instanceof FbChatMediaTooLargeError) return c.json({ error: 'payload_too_large', detail: e.message }, 413);
    if (e instanceof StorageUnavailableError) return c.json({ error: 'storage_unavailable' }, 503);
    throw e;
  }
}

// One bubble photo, as the extension read it off the page.
fbChat.post('/push/media', (c) => storeUpload(c, 'facebook'));

// A photo for a reply the extension is sending. Only the photos of replies
// still going out on this extension's own accounts are served.
fbChat.get('/push/media/:id', async (c) => {
  const id = c.req.param('id').toLowerCase();
  const sql = getDb(c.env);
  if (!isFbChatMediaId(id) || !(await outboundMediaAllowed(sql, id, c.var.oauthCtx.clientId))) {
    return c.json({ error: 'not_found' }, 404);
  }
  const file = await fbChatMediaFile(sql, c.env, id);
  if (!file) return c.json({ error: 'not_found' }, 404);
  return c.body(new Uint8Array(file.bytes), 200, {
    'Content-Type': file.mime,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
});

fbChat.post('/push/buyer', async (c) => {
  const push = await parsed(c, parseBuyerPush);
  if (typeof push === 'string') return c.json(invalid(push), 400);
  const known = await getDb(c.env).begin((tx) => ingestBuyer(tx, push, c.var.oauthCtx.clientId));
  if (!known) return c.json({ error: 'not_found' }, 404);
  kickFbChatTelegram();
  return c.json({ ok: true });
});

fbChat.post('/push/outbox/claim', async (c) => {
  const req = await parsed(c, parseClaim);
  if (typeof req === 'string') return c.json(invalid(req), 400);
  const sql = getDb(c.env);
  const clientId = c.var.oauthCtx.clientId;
  const deadline = Date.now() + req.wait * 1000;
  if (req.wait > 0) await listening(sql, FB_CHAT_OUTBOX_CHANNEL);
  // Armed before each look, so a reply queued between the look and the wait
  // still wakes it.
  let wake = armWake(sql, FB_CHAT_OUTBOX_CHANNEL);
  try {
    for (;;) {
      const claimed = await sql.begin((tx) => claimReply(tx, req.account, clientId, req.caps));
      if (claimed) {
        log.info('fb chat reply claimed', { module: 'fbChat', id: claimed.id, clientId, photos: claimed.media?.length ?? 0 });
        return c.json(claimed);
      }
      const left = deadline - Date.now();
      if (left <= 0 || holdsDraining() || c.req.raw.signal.aborted) return c.body(null, 204);
      await wake.wait(Math.min(left, HOLD_RECHECK_MS));
      wake.dispose();
      wake = armWake(sql, FB_CHAT_OUTBOX_CHANNEL);
    }
  } finally {
    wake.dispose();
  }
});

fbChat.post('/push/outbox/:id/result', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isSafeInteger(id) || id <= 0) return c.json({ error: 'not_found' }, 404);
  const result = await parsed(c, parseSendResult);
  if (typeof result === 'string') return c.json(invalid(result), 400);
  const outcome = await getDb(c.env).begin((tx) => recordSendResult(tx, id, result, c.var.oauthCtx.clientId));
  if (outcome === 'not_found') return c.json({ error: 'not_found' }, 404);
  if (outcome === 'not_sending') return c.json({ error: 'not_sending' }, 409);
  kickFbChatTelegram();
  return c.json({ ok: true });
});

fbChat.post('/push/events', async (c) => {
  const push = await parsed(c, parseEventPush);
  if (typeof push === 'string') return c.json(invalid(push), 400);
  await getDb(c.env).begin((tx) => recordEvent(tx, push, c.var.oauthCtx.clientId));
  kickFbChatTelegram();
  return c.json({ ok: true });
});

// Each extension asks for its settings about once a minute, bridge on or off,
// and says which fields it understands so the settings page can show them.
fbChat.post('/push/config', async (c) => {
  const req = await parsed(c, parseConfigRequest);
  if (typeof req === 'string') return c.json(invalid(req), 400);
  const answer = await getDb(c.env).begin(async (tx) => {
    await reportFields(tx, req.extVersion, req.fields);
    if (!req.account) return configFor(tx, null);
    const account = await touchAccount(tx, req.account, c.var.oauthCtx.clientId);
    const config = await configFor(tx, account.id);
    await notePickup(tx, account.id, config.rev);
    return config;
  });
  return c.json(answer);
});

// The extension's settings page calls this to prove its credentials and to say
// whether replies can arrive at all. `telegram` stays a boolean for the
// extensions already installed; `telegramState` says why it is false.
fbChat.get('/push/status', async (c) => {
  const { state } = await fbChatTelegramStatus(getDb(c.env));
  const up = state === 'connected' || state === 'connecting' || state === 'standby';
  return c.json({ ok: true, telegram: fbChatTelegramConfigured(await telegramSettings(c.env)) && up, telegramState: state });
});

// ── The page (manager) ────────────────────────────────────────────────────────

/** A positive row id from a path or query, or null. */
function rowId(v: string | undefined): number | null {
  const id = Number(v);
  return v !== undefined && /^\d+$/.test(v) && Number.isSafeInteger(id) && id > 0 ? id : null;
}
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// Polled by the sidebar every half minute: two counts and nothing else.
fbChat.get('/summary', async (c) => {
  const counts = await summary(getDb(c.env));
  return c.json(seesSetup(c.var.user) ? counts : { ...counts, pending_devices: 0 });
});

fbChat.get('/accounts', async (c) => {
  const answer = await listAccounts(getDb(c.env));
  if (seesSetup(c.var.user)) return c.json(answer);
  return c.json({ ...answer, accounts: answer.accounts.map((a) => ({ ...a, device: null })) });
});

fbChat.patch('/accounts/:id', async (c) => {
  const id = rowId(c.req.param('id'));
  if (id === null) return c.json({ error: 'not_found' }, 404);
  const body = await c.req.json().catch(() => null) as { label?: unknown } | null;
  const label = typeof body?.label === 'string' ? body.label.trim() : '';
  if (!label || label.length > FB_CHAT_ACCOUNT_LABEL_MAX) {
    return c.json(invalid(`label must be 1 to ${FB_CHAT_ACCOUNT_LABEL_MAX} characters`), 400);
  }
  if (!(await renameAccount(getDb(c.env), id, label))) return c.json({ error: 'not_found' }, 404);
  log.info('fb chat account renamed', { module: 'fbChat', accountId: id });
  return c.json({ ok: true });
});

fbChat.get('/threads', async (c) => {
  const query: ThreadQuery = {};
  const account = c.req.query('account');
  if (account) {
    const id = rowId(account);
    if (id === null) return c.json(invalid('account is not an id'), 400);
    query.account = id;
  }
  const filter = c.req.query('filter');
  if (filter) {
    if (!FB_CHAT_THREAD_FILTERS.includes(filter as FbChatThreadFilter)) return c.json(invalid('unknown filter'), 400);
    query.filter = filter as FbChatThreadFilter;
  }
  const q = c.req.query('q')?.trim().slice(0, 100);
  if (q) query.q = q;
  const answer: FbChatThreadsAnswer = { threads: await listThreads(getDb(c.env), await topicChat(c.env, c.var.user), query) };
  return c.json(answer);
});

// Reading a conversation does not mark it read: the page says when it has
// been looked at (/read), so a background refetch never clears the mark.
fbChat.get('/threads/:id/messages', async (c) => {
  const id = rowId(c.req.param('id'));
  if (id === null) return c.json({ error: 'not_found' }, 404);
  const sql = getDb(c.env);
  const chatId = await topicChat(c.env, c.var.user);
  const [threads, messages, also] = await allLimited([
    () => listThreads(sql, chatId, { id }),
    () => listMessages(sql, { threadId: id }),
    () => alsoMessaged(sql, id),
  ]);
  if (!threads[0]) return c.json({ error: 'not_found' }, 404);
  const answer: FbChatMessagesAnswer = { thread: threads[0], messages, also_messaged: also };
  return c.json(answer);
});

// The stored copy of a chat photo. Its bytes never change under an id.
fbChat.get('/media/:id', async (c) => {
  const file = await fbChatMediaFile(getDb(c.env), c.env, c.req.param('id'));
  if (!file) return c.json({ error: 'not_found' }, 404);
  return c.body(new Uint8Array(file.bytes), 200, {
    'Content-Type': file.mime,
    'Cache-Control': 'private, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  });
});

// A photo for a reply typed on the page, attached before it is sent.
fbChat.post('/media', (c) => storeUpload(c, 'erp'));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A reply's photo ids, deduplicated in order, or the reason they are refused. */
function replyMedia(v: unknown): string[] | string {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return 'media must be a list of photo ids';
  if (!v.every(isFbChatMediaId)) return 'media must be photo ids';
  const ids = [...new Set(v.map((m) => m.toLowerCase()))];
  if (ids.length > FB_CHAT_REPLY_MEDIA_MAX) return `a reply carries at most ${FB_CHAT_REPLY_MEDIA_MAX} photos`;
  return ids;
}

// A reply typed on the page. It is queued whatever state the account is in,
// and goes out when its extension next claims.
fbChat.post('/threads/:id/messages', async (c) => {
  const id = rowId(c.req.param('id'));
  if (id === null) return c.json({ error: 'not_found' }, 404);
  const raw = await c.req.json().catch(() => null) as { body?: unknown; clientKey?: unknown; media?: unknown } | null;
  const media = replyMedia(raw?.media);
  if (typeof media === 'string') return c.json(invalid(media), 400);
  if (raw?.body !== undefined && typeof raw.body !== 'string') return c.json(invalid('body must be text'), 400);
  const body = typeof raw?.body === 'string' ? raw.body.trim() : '';
  // With photos the text is a caption, and may be left out.
  if (!body && !media.length) return c.json(invalid('body is empty'), 400);
  if (body.length > FB_CHAT_REPLY_MAX_CHARS) {
    return c.json(invalid(`body is ${body.length} characters; the limit is ${FB_CHAT_REPLY_MAX_CHARS}`), 400);
  }
  const clientKey = raw?.clientKey ?? null;
  if (clientKey !== null && (typeof clientKey !== 'string' || !UUID.test(clientKey))) {
    return c.json(invalid('clientKey must be a UUID'), 400);
  }
  const sql = getDb(c.env);
  if (media.length) {
    const known = await sql<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM fb_chat_media WHERE id = ANY(${media}::uuid[])`;
    if (known[0]!.n !== media.length) return c.json(invalid('media names a photo that was not uploaded'), 400);
  }
  const queued = await sql.begin((tx) => queueErpReply(tx, id, body, c.var.user.id, clientKey, media));
  if (queued === null) return c.json({ error: 'not_found' }, 404);
  const answer: FbChatReplyAnswer = { message: (await listMessages(sql, { messageId: queued.id }))[0]! };
  // The same reply sent again: the one already queued is the answer.
  if (!queued.created) return c.json(answer);
  kickFbChatTelegram();
  log.info('fb chat reply queued from the ERP', { module: 'fbChat', id: queued.id, threadId: id, photos: media.length });
  return c.json(answer, 201);
});

fbChat.post('/messages/:id/retry', async (c) => {
  const id = rowId(c.req.param('id'));
  if (id === null) return c.json({ error: 'not_found' }, 404);
  const raw = await c.req.json().catch(() => null) as { force?: unknown } | null;
  const sql = getDb(c.env);
  const outcome = await sql.begin((tx) => retryReply(tx, id, raw?.force === true));
  if (outcome === 'not_found') return c.json({ error: 'not_found' }, 404);
  if (outcome === 'not_waiting') return c.json({ error: 'conflict', detail: 'this reply is not waiting for a retry' }, 409);
  if (outcome === 'needs_force') {
    return c.json({ error: 'conflict', detail: 'this reply may already be on Facebook; retry it with force to send it again' }, 409);
  }
  log.info('fb chat reply requeued', { module: 'fbChat', id });
  const answer: FbChatReplyAnswer = { message: (await listMessages(sql, { messageId: id }))[0]! };
  return c.json(answer);
});

for (const mark of ['read', 'unread'] as const) {
  fbChat.post(`/threads/:id/${mark}`, async (c) => {
    const id = rowId(c.req.param('id'));
    if (id === null || !(await markThread(getDb(c.env), id, mark === 'read'))) return c.json({ error: 'not_found' }, 404);
    return c.json({ ok: true });
  });
}

fbChat.get('/telegram', async (c) => {
  const sql = getDb(c.env);
  const [status, topics] = await Promise.all([fbChatTelegramStatus(sql), topicCount(sql)]);
  const configured = fbChatTelegramConfigured(await telegramSettings(c.env));
  const answer: FbChatTelegramStatus = { configured, ...status, topics };
  return c.json(answer);
});

let botCaller = telegramCaller;
/** Tests answer a pasted bot token's getMe themselves. Null puts the Bot API back. */
export function setFbChatBotCheckForTests(fn: typeof telegramCaller | null): void {
  botCaller = fn ?? telegramCaller;
}

const CHAT_ID = /^-100\d{5,}$/;
const ANY_CHAT_ID = /^-?\d{5,20}$/;
const API_HASH = /^[0-9a-f]{32}$/i;
const BOT_TOKEN = /^\d{5,}:[\w-]{30,}$/;
const SESSION_MAX = 2000;

async function telegramSettingsView(env: Env): Promise<FbChatTelegramSettingsView> {
  const row = await telegramSettingsRow(env);
  const key = telegramSettingsKey(env);
  const opens = (blob: string | null, what: string) => blob !== null && openSealed(blob, key, what) !== null;
  const sessionOk = opens(row.session_enc, 'session');
  const hashOk = opens(row.api_hash_enc, 'api hash');
  const botOk = opens(row.bot_token_enc, 'bot token');
  return {
    chatId: row.chat_id, leadChatId: row.lead_chat_id, userIds: splitUserIds(row.user_ids), apiId: row.api_id,
    apiHashSet: row.api_hash_enc !== null,
    sessionLast4: row.session_last4, botTokenLast4: row.bot_token_last4,
    mode: row.chat_id && row.api_id && hashOk && sessionOk ? 'account' : row.chat_id && botOk ? 'bot' : null,
    // Sealed under a key this server no longer has (FB_POOL_KEY rotated).
    unreadable: (row.session_enc !== null && !sessionOk) || (row.api_hash_enc !== null && !hashOk)
      || (row.bot_token_enc !== null && !botOk),
    canStore: key !== null,
    refusal: await fbChatTelegramRefusal(env, getDb(env)),
    updatedAt: row.updated_at.toISOString(),
  };
}

fbChat.get('/telegram/settings', async (c) => c.json(await telegramSettingsView(c.env)));

// A field left out keeps what is stored; null or '' clears it. No secret is
// ever read back, so the page sends one only when the manager typed it.
fbChat.put('/telegram/settings', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!isObj(body)) return c.json(invalid('body must be an object'), 400);
  const sql = getDb(c.env);
  // A copy of production holds prod's topics; with prod's session pasted in
  // it would also sign prod's account in from a second place.
  const refusal = await fbChatTelegramRefusal(c.env, sql);
  if (refusal) return c.json({ error: 'conflict', detail: FB_CHAT_TELEGRAM_REFUSAL_TEXT[refusal] }, 409);

  let mistyped: string | null = null;
  const text = (k: string): string | null | undefined => {
    const v = body[k];
    if (v === undefined) return undefined;
    if (v === null) return null;
    if (typeof v !== 'string') {
      mistyped = k;
      return undefined;
    }
    return v.trim() || null;
  };
  const chatId = text('chatId');
  const leadChatId = text('leadChatId');
  const apiHash = text('apiHash');
  const session = text('session');
  const botToken = text('botToken');
  if (mistyped) return c.json(invalid(`${mistyped} must be text`), 400);
  // Null clears it; anything else must be a number. A page that sent a typo
  // as null would have cleared it, and with it the account the hub posts as.
  const rawApiId = body.apiId;
  const apiId = rawApiId === undefined ? undefined : rawApiId === null ? null
    : typeof rawApiId === 'number' || (typeof rawApiId === 'string' && /^\s*\d+\s*$/.test(rawApiId)) ? Number(rawApiId) : NaN;
  const userIds = body.userIds === undefined ? undefined
    : Array.isArray(body.userIds) ? body.userIds.map((v) => String(v).trim()).filter(Boolean) : null;

  if (chatId && !CHAT_ID.test(chatId)) return c.json(invalid('The group id must be a supergroup id (-100…). Turn Topics on in the group and use its new id.'), 400);
  if (leadChatId && !ANY_CHAT_ID.test(leadChatId)) return c.json(invalid('The lead chat id is not a chat id'), 400);
  if (userIds === null || userIds?.some((id) => !/^\d{1,20}$/.test(id))) return c.json(invalid('User ids are numbers'), 400);
  if (apiId !== undefined && apiId !== null && (!Number.isInteger(apiId) || apiId <= 0 || apiId > 2_147_483_647)) return c.json(invalid('api_id is a positive number'), 400);
  if (apiHash && !API_HASH.test(apiHash)) return c.json(invalid('api_hash is 32 hex characters'), 400);
  if (session && (session.length > SESSION_MAX || /\s/.test(session))) return c.json(invalid('That is not a session string'), 400);
  if (botToken && !BOT_TOKEN.test(botToken)) return c.json(invalid('That is not a bot token'), 400);
  if ((apiHash || session || botToken) && !telegramSettingsKey(c.env)) {
    return c.json({ error: 'unavailable', detail: 'Telegram secrets can’t be stored until FB_POOL_KEY is set on the server' }, 503);
  }

  // A bot token is tested before it is stored: getMe costs nothing. A session
  // is not: testing it is a second sign-in as the account, which is what gets
  // a session revoked. The hub connects it once and the page shows the result.
  if (botToken) {
    try {
      await botCaller(botToken)('getMe', {});
    } catch (e) {
      return c.json(invalid(`Telegram rejected this bot token: ${e instanceof Error ? e.message.slice(0, 200) : 'refused'}`), 400);
    }
  }

  const sealed = (v: string | null) => (v ? sealTelegramSecret(c.env, v) : null);
  await sql`
    UPDATE fb_chat_telegram_settings SET
      chat_id = ${chatId === undefined ? sql`chat_id` : chatId},
      lead_chat_id = ${leadChatId === undefined ? sql`lead_chat_id` : leadChatId},
      user_ids = ${userIds === undefined ? sql`user_ids` : userIds!.join(',')},
      api_id = ${apiId === undefined ? sql`api_id` : apiId},
      api_hash_enc = ${apiHash === undefined ? sql`api_hash_enc` : sealed(apiHash)},
      session_enc = ${session === undefined ? sql`session_enc` : sealed(session)},
      session_last4 = ${session === undefined ? sql`session_last4` : session ? session.slice(-4) : null},
      bot_token_enc = ${botToken === undefined ? sql`bot_token_enc` : sealed(botToken)},
      bot_token_last4 = ${botToken === undefined ? sql`bot_token_last4` : botToken ? botToken.slice(-4) : null},
      updated_at = NOW(), updated_by = ${c.var.user.id}`;
  invalidateTelegramSettings();
  kickFbChatTelegramSettings();
  // The names of what changed, never a value.
  log.info('fb chat telegram settings saved', { module: 'fbChat', fields: Object.keys(body).filter((k) => body[k] !== undefined) });
  return c.json(await telegramSettingsView(c.env));
});

fbChat.post('/telegram/test', async (c) => {
  const result = await sendFbChatTelegramTest(c.var.user.name || c.var.user.email);
  if (!result) return c.json({ error: 'conflict', detail: 'Telegram is not connected' }, 409);
  const answer: FbChatTelegramTestAnswer = result;
  return c.json(answer);
});

// ── Extensions (manager) ──────────────────────────────────────────────────────

fbChat.get('/devices', async (c) => c.json({ devices: await listDevices(getDb(c.env)) }));

const DECISIONS = new Set<DeviceDecision>(['approve', 'reject', 'revoke']);

/** The name and pause chosen at approval. No body at all is an approval that chooses neither. */
function parseApproval(v: unknown): FbChatDeviceApproval | string {
  if (v === null) return {};
  if (!isObj(v)) return 'body must be an object';
  if (v.label !== undefined && typeof v.label !== 'string') return 'label must be text';
  if (v.startPaused !== undefined && typeof v.startPaused !== 'boolean') return 'startPaused must be true or false';
  const label = v.label?.trim() || undefined;
  if (label && label.length > FB_CHAT_ACCOUNT_LABEL_MAX) return `label must be at most ${FB_CHAT_ACCOUNT_LABEL_MAX} characters`;
  let takeOver: FbChatDeviceApproval['takeOver'];
  if (v.takeOver !== undefined) {
    const t = v.takeOver;
    if (!isObj(t) || typeof t.accountId !== 'number' || !Number.isInteger(t.accountId)
        || typeof t.fromDeviceId !== 'string' || typeof t.fbUid !== 'string'
        || typeof t.code !== 'string' || t.code.length > 20) {
      return 'takeOver must be { accountId, fromDeviceId, fbUid, code }';
    }
    takeOver = { accountId: t.accountId, fromDeviceId: t.fromDeviceId, fbUid: t.fbUid, code: t.code };
  }
  return { label, startPaused: v.startPaused, takeOver };
}

const APPROVE_REFUSALS: Record<FbChatApproveRefusal, { status: 400 | 409; detail: string }> = {
  conflict: { status: 409, detail: 'cannot approve this extension now' },
  takeover_required: {
    status: 409,
    detail: 'another approved extension relays this Facebook account; choose to replace it, or deny the request',
  },
  device_changed: { status: 409, detail: 'this request changed since the page loaded; look at it again' },
  wrong_code: { status: 400, detail: 'that is not the pairing code this extension shows' },
};

fbChat.post('/devices/:id/:decision', async (c) => {
  const decision = c.req.param('decision') as DeviceDecision;
  if (!DECISIONS.has(decision)) return c.json({ error: 'not_found' }, 404);
  const id = c.req.param('id');
  const sql = getDb(c.env);
  if (decision === 'approve') {
    const approval = parseApproval(await c.req.json().catch(() => null));
    if (typeof approval === 'string') return c.json(invalid(approval), 400);
    const outcome = await sql.begin((tx) => approveDevice(tx, id, approval, c.var.user.id));
    if (outcome !== 'ok') {
      const refusal = APPROVE_REFUSALS[outcome];
      log.warn('fb chat device approval refused', { module: 'fbChat', deviceId: id, outcome });
      return c.json({ error: outcome, detail: refusal.detail }, refusal.status);
    }
    if (approval.takeOver) {
      log.warn('fb chat device took over an account', {
        module: 'fbChat', deviceId: id, accountId: approval.takeOver.accountId, fromDeviceId: approval.takeOver.fromDeviceId,
      });
      kickFbChatTelegram();
    }
  } else if (!(await decideDevice(sql, id, decision, c.var.user.id))) {
    return c.json({ error: 'conflict', detail: `cannot ${decision} this extension now` }, 409);
  }
  log.info('fb chat device decided', { module: 'fbChat', deviceId: id, decision });
  return c.json({ ok: true });
});

fbChat.delete('/devices/:id', async (c) => {
  const id = c.req.param('id');
  if (!(await deleteDevice(getDb(c.env), id))) return c.json({ error: 'not_found' }, 404);
  log.info('fb chat device deleted', { module: 'fbChat', deviceId: id });
  return c.json({ ok: true });
});

// ── Settings (manager) ────────────────────────────────────────────────────────

fbChat.get('/config', async (c) => {
  const sql = getDb(c.env);
  const [fields, entries, accounts] = await allLimited([
    () => knownFields(sql),
    () => sql`
      SELECT c.account_id::int AS account_id, c.key, c.value, c.updated_at, u.name AS updated_by
        FROM fb_chat_config c LEFT JOIN users u ON u.id = c.updated_by
       ORDER BY c.account_id NULLS FIRST, c.key`,
    () => sql<{ id: number; config_rev: string | null }[]>`
      SELECT id::int AS id, fb_uid, label, ext_version, last_seen_at, config_rev, config_seen_at
        FROM fb_chat_accounts ORDER BY label, id`,
  ]);
  // What each profile should have by now, so the page can say whether it has.
  const expected = await allLimited(accounts.map((a) => async () => (await configFor(sql, a.id)).rev), 4);
  return c.json({
    fields,
    entries,
    accounts: accounts.map((a, i) => ({ ...a, expected_rev: expected[i] })),
  });
});

/** The account a settings write names: null for every profile, or a known id. */
function accountParam(v: unknown): number | null | 'bad' {
  if (v === null || v === undefined || v === '') return null;
  const id = Number(v);
  return Number.isSafeInteger(id) && id > 0 ? id : 'bad';
}

fbChat.put('/config/:key', async (c) => {
  const key = c.req.param('key');
  if (!FB_CHAT_CONFIG_KEY.test(key)) return c.json(invalid('not a setting key'), 400);
  const body = await c.req.json().catch(() => null) as { accountId?: unknown; value?: unknown } | null;
  const accountId = accountParam(body?.accountId);
  if (accountId === 'bad') return c.json(invalid('accountId is not an id'), 400);
  const sizeProblem = fbChatConfigValueProblem(body?.value);
  if (sizeProblem) return c.json(invalid(`value ${sizeProblem}`), 400);
  const sql = getDb(c.env);
  // A key no extension reports yet is taken as given, so the ERP can be set
  // ahead of an extension release; one that is reported must fit its field.
  const field = (await knownFields(sql)).find((f) => f.key === key);
  const problem = field ? fbChatConfigProblem(field, body!.value) : null;
  if (problem) return c.json(invalid(`${field!.label} ${problem}`), 400);
  if (accountId !== null) {
    const [known] = await sql`SELECT 1 FROM fb_chat_accounts WHERE id = ${accountId}`;
    if (!known) return c.json({ error: 'not_found' }, 404);
  }
  await setConfig(sql, accountId, key, body!.value, c.var.user.id);
  log.info('fb chat setting changed', { module: 'fbChat', key, accountId });
  return c.json({ ok: true });
});

fbChat.delete('/config/:key', async (c) => {
  const key = c.req.param('key');
  if (!FB_CHAT_CONFIG_KEY.test(key)) return c.json(invalid('not a setting key'), 400);
  const accountId = accountParam(c.req.query('accountId'));
  if (accountId === 'bad') return c.json(invalid('accountId is not an id'), 400);
  await setConfig(getDb(c.env), accountId, key, undefined, c.var.user.id);
  log.info('fb chat setting reset', { module: 'fbChat', key, accountId });
  return c.json({ ok: true });
});

export default fbChat;
