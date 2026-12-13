import { RPCError } from 'telegram/errors/index.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TelegramError, type TelegramCall } from '../src/lib/telegramBot';
import type { TelegramUserClient } from '../src/lib/telegramUser';
import {
  fbChatTelegramHealth, fbChatTelegramState, fbChatTelegramStatus, fbChatUserSessionLoopForTests, kickFbChatTelegram,
  resetFbChatTelegramStateForTests, runFbChatTelegramTick, setFbChatUserConnectForTests, startFbChatTelegramLoop,
  telegramFingerprint,
} from '../src/services/fbChatTelegram';
import { FB_CHAT_TELEGRAM_REFUSAL_TEXT, fbChatTelegramRefusal } from '../src/services/fbChatTelegramGuard';
import { invalidateTelegramSettings, sealTelegramSecret } from '../src/services/fbChatTelegramSettings';
import { getDb } from '../src/db';
import { testEnv } from './helpers/app';
import { getTestDb, resetDb } from './helpers/db';

// The account mode's connection: which ERP may hold it, what ends it for
// good, and what it leaves behind when it stops. Nothing here signs in: the
// connect is a fake, and the tests take each step of the loop themselves.

const CHAT = '-1001234567';
const SESSION = { apiId: 123, apiHash: 'abc', session: 'session-one', chatId: CHAT };
const env = testEnv;
const LIVE = { userIds: new Set<string>(), leadChatId: undefined };
/** Saves the account the way the Settings page does, without the HTTP. */
async function saveAccount(): Promise<void> {
  await getTestDb()`
    UPDATE fb_chat_telegram_settings SET chat_id = ${CHAT}, api_id = 123,
      api_hash_enc = ${sealTelegramSecret(testEnv, 'abc')}, session_enc = ${sealTelegramSecret(testEnv, 'session-one')}`;
  invalidateTelegramSettings();
}
const rpc = (code: number, name: string) => new RPCError(name, undefined as never, code);
const USER_LOCK = 'fb-chat-telegram-session';

function fakeClient(over: Partial<TelegramUserClient> = {}): TelegramUserClient {
  return {
    async history() { return []; },
    async send() { return 0; },
    async sendPhotoUrl() { return 0; },
    async sendPhotos() { return []; },
    async createTopic() { return 1; },
    async renameTopic() {},
    async react() {},
    async download() { return Buffer.alloc(0); },
    onActivity() {},
    async ping() {},
    ...over,
  };
}

/** Session advisory locks held in this test's database. */
async function locksHeld(): Promise<number> {
  const [r] = await getTestDb()<{ n: number }[]>`
    SELECT count(*)::int AS n FROM pg_locks
     WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
  return r!.n;
}

const deadNotices = async () => {
  const [r] = await getTestDb()<{ n: number }[]>`SELECT count(*)::int AS n FROM notifications WHERE kind = 'fb_chat_telegram_dead'`;
  return r!.n;
};

describe('the chat hub’s Telegram session', () => {
  let connect: ReturnType<typeof vi.fn>;
  let disconnect: ReturnType<typeof vi.fn>;
  let now: number;
  const advance = (ms: number) => { now += ms; vi.setSystemTime(now); };

  beforeEach(async () => {
    await resetDb();
    resetFbChatTelegramStateForTests();
    disconnect = vi.fn(async () => {});
    connect = vi.fn(async () => ({ client: fakeClient(), disconnect }));
    setFbChatUserConnectForTests(connect as never);
    // Only the clock: postgres.js needs real timers.
    vi.useFakeTimers({ toFake: ['Date'] });
    now = Date.now();
  });
  afterEach(() => {
    vi.useRealTimers();
    setFbChatUserConnectForTests(null);
  });

  describe('which ERP may run it', () => {
    it('does not start outside production', async () => {
      await saveAccount();
      const loop = startFbChatTelegramLoop({ ...env, RAILWAY_ENVIRONMENT_NAME: 'dev' });
      try {
        await vi.waitFor(() => expect(fbChatTelegramState().error).toBe(FB_CHAT_TELEGRAM_REFUSAL_TEXT.non_production));
      } finally {
        await loop.stop();
      }
      expect(connect).not.toHaveBeenCalled();
      expect(fbChatTelegramState().state).toBe('off');
    });

    it('does not start on a copy of production', async () => {
      await getTestDb()`CREATE TABLE env_marker (name TEXT PRIMARY KEY)`;
      await getTestDb()`INSERT INTO env_marker VALUES ('dev')`;
      await saveAccount();
      const loop = startFbChatTelegramLoop(env);
      try {
        await vi.waitFor(() => expect(fbChatTelegramState().error).toBe(FB_CHAT_TELEGRAM_REFUSAL_TEXT.copy));
      } finally {
        await loop.stop();
      }
      expect(connect).not.toHaveBeenCalled();
      expect(fbChatTelegramState().state).toBe('off');
    });

    it('starts on production, and where the override says so', async () => {
      await saveAccount();
      for (const over of [
        { RAILWAY_ENVIRONMENT_NAME: 'production' },
        { RAILWAY_ENVIRONMENT_NAME: 'dev', FB_CHAT_TELEGRAM_ALLOW_NONPROD: '1' },
      ]) {
        connect.mockClear();
        const loop = startFbChatTelegramLoop({ ...env, ...over });
        try {
          await vi.waitFor(() => expect(fbChatTelegramState().state).toBe('connected'));
          expect(connect).toHaveBeenCalledTimes(1);
        } finally {
          await loop.stop();
        }
        expect(fbChatTelegramState().state).toBe('off');
        expect(await locksHeld()).toBe(0);
      }
    });

    it('the guard reads the Railway name and the marker', async () => {
      const sql = getTestDb();
      expect(await fbChatTelegramRefusal(testEnv, sql)).toBeNull();
      expect(await fbChatTelegramRefusal({ ...testEnv, RAILWAY_ENVIRONMENT_NAME: 'production' }, sql)).toBeNull();
      expect(await fbChatTelegramRefusal({ ...testEnv, RAILWAY_ENVIRONMENT_NAME: 'dev' }, sql)).toBe('non_production');
      expect(await fbChatTelegramRefusal({ ...testEnv, RAILWAY_ENVIRONMENT: 'pr-12' }, sql)).toBe('non_production');
      await sql`CREATE TABLE env_marker (name TEXT PRIMARY KEY)`;
      expect(await fbChatTelegramRefusal({ ...testEnv, RAILWAY_ENVIRONMENT_NAME: 'production' }, sql)).toBe('copy');
      expect(await fbChatTelegramRefusal({ ...testEnv, FB_CHAT_TELEGRAM_ALLOW_NONPROD: '1' }, sql)).toBeNull();
    });
  });

  describe('a session Telegram has ended', () => {
    it('stops for good, says so once, and stays stopped across a restart until it is replaced', async () => {
      const sql = getTestDb();
      connect.mockRejectedValue(rpc(406, 'AUTH_KEY_DUPLICATED'));
      const loop = fbChatUserSessionLoopForTests(env, SESSION, LIVE);
      try {
        await loop.tick();
        for (let i = 0; i < 480; i++) {
          advance(15_000);
          await loop.tick();
        }
        expect(connect).toHaveBeenCalledTimes(1);
        expect(fbChatTelegramState().state).toBe('dead');
        expect(fbChatTelegramState().error).toContain('AUTH_KEY_DUPLICATED');
        expect(fbChatTelegramHealth()).toEqual({
          fbChatTelegram: 'dead', fbChatTelegramDeadForSec: 7200,
          fbChatTelegramDeadSince: Math.floor(fbChatTelegramState().since.getTime() / 1000),
        });
        const [row] = await sql`SELECT session_state, session_error, session_fingerprint FROM fb_chat_telegram_state`;
        expect(row).toMatchObject({ session_state: 'dead', session_fingerprint: telegramFingerprint('session-one') });
        expect(row!.session_error).toContain('AUTH_KEY_DUPLICATED');
        expect(row!.session_fingerprint).not.toContain('session-one');
        const [managers] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM users WHERE role = 'manager' AND COALESCE(active, true)`;
        expect(managers!.n).toBeGreaterThan(0);
        expect(await deadNotices()).toBe(managers!.n);
        expect(await locksHeld()).toBe(0);
      } finally {
        await loop.stop();
      }
      const notices = await deadNotices();

      // A new process, the same session.
      resetFbChatTelegramStateForTests();
      const again = fbChatUserSessionLoopForTests(env, SESSION, LIVE);
      try {
        await again.tick();
        expect(connect).toHaveBeenCalledTimes(1);
        expect(fbChatTelegramState().state).toBe('dead');
        expect(fbChatTelegramState().error).toContain('AUTH_KEY_DUPLICATED');
        expect(await deadNotices()).toBe(notices);
      } finally {
        await again.stop();
      }

      connect.mockResolvedValue({ client: fakeClient(), disconnect });
      const replaced = fbChatUserSessionLoopForTests(env, { ...SESSION, session: 'session-two' }, LIVE);
      try {
        await replaced.tick();
        expect(connect).toHaveBeenCalledTimes(2);
        expect(fbChatTelegramState()).toMatchObject({ state: 'connected', error: null });
        const [row] = await sql`SELECT session_state, session_error, session_fingerprint FROM fb_chat_telegram_state`;
        expect(row).toEqual({ session_state: 'connected', session_error: null, session_fingerprint: telegramFingerprint('session-two') });
      } finally {
        await replaced.stop();
      }
    });

    it('a pass that Telegram refuses for good ends the session', async () => {
      const client = fakeClient({ async history() { throw rpc(401, 'AUTH_KEY_UNREGISTERED'); } });
      connect.mockResolvedValue({ client, disconnect });
      const loop = fbChatUserSessionLoopForTests(env, SESSION, LIVE);
      try {
        await loop.tick();
        expect(fbChatTelegramState().state).toBe('connected');
        kickFbChatTelegram();
        await vi.waitFor(async () => {
          await loop.tick();
          expect(fbChatTelegramState().state).toBe('dead');
        });
        expect(disconnect).toHaveBeenCalledTimes(1);
        expect(fbChatTelegramState().error).toContain('AUTH_KEY_UNREGISTERED');
        expect(await locksHeld()).toBe(0);
      } finally {
        await loop.stop();
      }
    });

    it('checks the session every five minutes while connected', async () => {
      const ping = vi.fn(async () => {});
      connect.mockResolvedValue({ client: fakeClient({ ping }), disconnect });
      const loop = fbChatUserSessionLoopForTests(env, SESSION, LIVE);
      try {
        await loop.tick();
        advance(60_000);
        await loop.tick();
        expect(ping).not.toHaveBeenCalled();
        advance(4 * 60_000 + 1_000);
        await loop.tick();
        expect(ping).toHaveBeenCalledTimes(1);

        // Two failures are a bad network; the third reconnects.
        ping.mockRejectedValue(new Error('ETIMEDOUT'));
        for (let i = 0; i < 2; i++) {
          advance(5 * 60_000 + 1_000);
          await loop.tick();
        }
        expect(fbChatTelegramState().state).toBe('connected');
        expect(disconnect).not.toHaveBeenCalled();
        advance(5 * 60_000 + 1_000);
        await loop.tick();
        expect(disconnect).toHaveBeenCalledTimes(1);
        expect(fbChatTelegramState()).toMatchObject({ state: 'connecting', error: 'Last attempt failed: ETIMEDOUT' });
        expect(await locksHeld()).toBe(0);

        advance(61_000);
        await loop.tick();
        expect(connect).toHaveBeenCalledTimes(2);
        expect(fbChatTelegramState().state).toBe('connected');
        ping.mockRejectedValue(rpc(401, 'SESSION_REVOKED'));
        advance(5 * 60_000 + 1_000);
        await loop.tick();
        expect(fbChatTelegramState().state).toBe('dead');
        expect(disconnect).toHaveBeenCalledTimes(2);
      } finally {
        await loop.stop();
      }
    });
  });

  it('backs off a failure that may pass, and retries', async () => {
    connect.mockRejectedValueOnce(new Error('ETIMEDOUT'));
    const loop = fbChatUserSessionLoopForTests(env, SESSION, LIVE);
    try {
      await loop.tick();
      expect(connect).toHaveBeenCalledTimes(1);
      expect(fbChatTelegramState()).toMatchObject({ state: 'connecting', error: 'Last attempt failed: ETIMEDOUT' });
      expect(await locksHeld()).toBe(0);
      advance(59_000);
      await loop.tick();
      expect(connect).toHaveBeenCalledTimes(1);
      advance(2_000);
      await loop.tick();
      expect(connect).toHaveBeenCalledTimes(2);
      expect(fbChatTelegramState()).toMatchObject({ state: 'connected', error: null });
      expect(await locksHeld()).toBe(1);
    } finally {
      await loop.stop();
    }
    expect(await locksHeld()).toBe(0);
  });

  it('a standby instance holds no connection and unlocks nothing, and answers what the holder recorded', async () => {
    const sql = getTestDb();
    const other = await sql.reserve();
    const loop = fbChatUserSessionLoopForTests(env, SESSION, LIVE);
    try {
      await other`SELECT pg_advisory_lock(hashtextextended(${USER_LOCK}, 0))`;
      await loop.tick();
      expect(connect).not.toHaveBeenCalled();
      expect(fbChatTelegramState().state).toBe('standby');
      expect(await locksHeld()).toBe(1);
      // Nothing recorded yet: the standby speaks for itself.
      expect((await fbChatTelegramStatus(sql)).state).toBe('standby');
      await sql`UPDATE fb_chat_telegram_state SET session_state = 'dead', session_error = 'ended', session_changed_at = '2026-11-22T23:55:00Z'`;
      expect(await fbChatTelegramStatus(sql)).toEqual({ state: 'dead', error: 'ended', since: '2026-11-22T23:55:00.000Z' });
      await loop.stop();
      const [mine] = await other<{ ok: boolean }[]>`SELECT pg_advisory_unlock(hashtextextended(${USER_LOCK}, 0)) AS ok`;
      expect(mine!.ok).toBe(true);
    } finally {
      await loop.stop();
      other.release();
    }
  });

  it('a stop during a connect destroys the client before the lock is free', async () => {
    let answer!: (v: unknown) => void;
    let lockedAtDisconnect = -1;
    disconnect.mockImplementation(async () => { lockedAtDisconnect = await locksHeld(); });
    connect.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const loop = fbChatUserSessionLoopForTests(env, SESSION, LIVE);
    const ticking = loop.tick();
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    const stopping = loop.stop();
    answer({ client: fakeClient(), disconnect });
    await Promise.all([ticking, stopping]);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(lockedAtDisconnect).toBe(1);
    expect(await locksHeld()).toBe(0);
    expect(fbChatTelegramState().state).toBe('off');
  });

  it('an account’s pass opens no transaction; a bot’s holds its lock in one', async () => {
    const sql = getDb(testEnv);
    const begin = vi.spyOn(sql, 'begin');
    const call: TelegramCall = async <T>() => [] as T;
    const cfg = { call, chatId: CHAT, userIds: new Set<string>() };
    try {
      expect((await runFbChatTelegramTick(sql, { ...cfg, mode: 'user' })).ran).toBe(true);
      expect(begin).not.toHaveBeenCalled();
      expect((await runFbChatTelegramTick(sql, { ...cfg, mode: 'bot' })).ran).toBe(true);
      expect(begin).toHaveBeenCalledTimes(1);
    } finally {
      begin.mockRestore();
    }
    expect(TelegramError).toBeDefined();
  });

  it('a new group starts the reply cursor and the topics over; the first run keeps them', async () => {
    const db = getTestDb();
    const [a] = await db<{ id: string }[]>`INSERT INTO fb_chat_accounts (fb_uid) VALUES ('uid-1') RETURNING id`;
    await db`
      INSERT INTO fb_chat_threads (account_id, fb_thread_id, telegram_topic_id, telegram_topic_name, header_sent_at)
      VALUES (${a!.id}, 't-1', 77, 'Buyer', NOW())`;
    await db`UPDATE fb_chat_telegram_state SET user_last_message_id = 48213`;
    const state = async () => {
      const [s] = await db<{ cursor: string; chat: string | null }[]>`
        SELECT user_last_message_id::text AS cursor, cursor_chat_id AS chat FROM fb_chat_telegram_state`;
      const [t] = await db<{ topic: string | null; name: string | null; header: Date | null }[]>`
        SELECT telegram_topic_id::text AS topic, telegram_topic_name AS name, header_sent_at AS header FROM fb_chat_threads`;
      return { ...s!, ...t! };
    };
    const call: TelegramCall = async <T>() => [] as T;
    const tick = (chatId: string) =>
      runFbChatTelegramTick(getDb(testEnv), { call, chatId, mode: 'user', userIds: new Set<string>() });

    await tick(CHAT);
    expect(await state()).toMatchObject({ cursor: '48213', chat: CHAT, topic: '77', name: 'Buyer' });

    await tick('-1009876543');
    expect(await state()).toEqual({ cursor: '0', chat: '-1009876543', topic: null, name: null, header: null });
  });

  it('an account back from the bot starts its reply cursor over and keeps the topics', async () => {
    const db = getTestDb();
    const [a] = await db<{ id: string }[]>`INSERT INTO fb_chat_accounts (fb_uid) VALUES ('uid-1') RETURNING id`;
    await db`
      INSERT INTO fb_chat_threads (account_id, fb_thread_id, telegram_topic_id, telegram_topic_name, header_sent_at)
      VALUES (${a!.id}, 't-1', 77, 'Buyer', NOW())`;
    // Before the column: the chat is known, the mode is not.
    await db`UPDATE fb_chat_telegram_state SET user_last_message_id = 48213, cursor_chat_id = ${CHAT}`;
    const state = async () => {
      const [s] = await db<{ cursor: string; mode: string | null }[]>`
        SELECT user_last_message_id::text AS cursor, cursor_mode AS mode FROM fb_chat_telegram_state`;
      const [t] = await db<{ topic: string | null; name: string | null }[]>`
        SELECT telegram_topic_id::text AS topic, telegram_topic_name AS name FROM fb_chat_threads`;
      return { ...s!, ...t! };
    };
    const call: TelegramCall = async <T>() => [] as T;
    const tick = (mode: 'user' | 'bot') =>
      runFbChatTelegramTick(getDb(testEnv), { call, chatId: CHAT, mode, userIds: new Set<string>() });

    await tick('user');
    expect(await state()).toEqual({ cursor: '48213', mode: 'user', topic: '77', name: 'Buyer' });

    await tick('bot');
    expect(await state()).toMatchObject({ mode: 'bot', topic: '77', name: 'Buyer' });

    // The account's cursor as it stood when the bot took over.
    await db`UPDATE fb_chat_telegram_state SET user_last_message_id = 48213`;
    await tick('user');
    expect(await state()).toEqual({ cursor: '0', mode: 'user', topic: '77', name: 'Buyer' });
  });

  it('says so when passes keep failing, and is connected again once one runs', async () => {
    let failing = true;
    const history = vi.fn(async () => {
      if (failing) throw new Error('ETIMEDOUT');
      return [];
    });
    connect.mockResolvedValue({ client: fakeClient({ history }), disconnect });
    const loop = fbChatUserSessionLoopForTests(env, SESSION, LIVE);
    try {
      await loop.tick();
      expect(fbChatTelegramState().state).toBe('connected');
      await vi.waitFor(() => {
        kickFbChatTelegram();
        expect(fbChatTelegramState().state).toBe('connecting');
      });
      expect(history.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(fbChatTelegramState().error).toMatch(/ETIMEDOUT/);
      expect(disconnect).not.toHaveBeenCalled();

      failing = false;
      await vi.waitFor(() => {
        kickFbChatTelegram();
        expect(fbChatTelegramState()).toMatchObject({ state: 'connected', error: null });
      });
    } finally {
      await loop.stop();
    }
  });
});
