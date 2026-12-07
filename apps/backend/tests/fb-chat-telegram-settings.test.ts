import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FbChatTelegramSettingsView, FbChatTelegramTestAnswer } from '@recycle-erp/shared';
import { TelegramError, type TelegramCall } from '../src/lib/telegramBot';
import type { TelegramUserClient } from '../src/lib/telegramUser';
import { setFbChatBotCheckForTests } from '../src/routes/fbChat';
import {
  fbChatTelegramState, resetFbChatTelegramStateForTests, setFbChatTelegramForTests, setFbChatUserConnectForTests,
  startFbChatTelegramLoop,
} from '../src/services/fbChatTelegram';
import {
  importEnvTelegramSettings, invalidateTelegramSettings, telegramSettings,
} from '../src/services/fbChatTelegramSettings';
import { api, testEnv } from './helpers/app';
import { ALEX, MARCUS, loginAs } from './helpers/auth';
import { getTestDb, resetDb } from './helpers/db';

// The hub's Telegram setup lives in fb_chat_telegram_settings. These cover
// the one-time import of the old env variables, the routes the Settings card
// uses, and the hub following a save. No test signs in to Telegram.

const CHAT = '-1001234567';
const LEADS = '-1007654321';
const HASH = '0123456789abcdef0123456789abcdef';
const SESSION = 'session-string-one-WXYZ';
const TOKEN = '123456789:AAEhBOweik6ad9r_QXMENQjcrGbqCr4K-ab';
const OLD_ENV = {
  FB_CHAT_TELEGRAM_CHAT_ID: CHAT, WEB_LEAD_TELEGRAM_CHAT_ID: LEADS, FB_CHAT_TELEGRAM_USER_IDS: ' 7, 9 ',
  FB_CHAT_TELEGRAM_API_ID: '123', FB_CHAT_TELEGRAM_API_HASH: HASH, FB_CHAT_TELEGRAM_SESSION: SESSION,
  FB_CHAT_TELEGRAM_BOT_TOKEN: TOKEN,
};
const env = { ...testEnv, ...OLD_ENV } as typeof testEnv;

const row = async () => {
  const [r] = await getTestDb()`
    SELECT chat_id, lead_chat_id, user_ids, api_id, api_hash_enc, session_enc, session_last4,
           bot_token_enc, bot_token_last4, updated_by, env_imported_at
      FROM fb_chat_telegram_settings`;
  return r!;
};

function fakeClient(): TelegramUserClient {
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
  };
}

describe('the chat hub’s Telegram settings', () => {
  beforeEach(async () => {
    await resetDb();
    invalidateTelegramSettings();
    resetFbChatTelegramStateForTests();
  });
  afterEach(() => {
    setFbChatTelegramForTests(null);
    setFbChatUserConnectForTests(null);
    setFbChatBotCheckForTests(null);
  });

  describe('the import from env', () => {
    it('imports the env settings once, sealed', async () => {
      expect(await importEnvTelegramSettings(env)).toBe('imported');
      const r = await row();
      expect(r).toMatchObject({
        chat_id: CHAT, lead_chat_id: LEADS, user_ids: '7,9', api_id: 123, session_last4: 'WXYZ', bot_token_last4: 'K-ab',
        updated_by: null,
      });
      expect(r.env_imported_at).not.toBeNull();
      for (const sealed of [r.session_enc, r.api_hash_enc, r.bot_token_enc]) expect(sealed).toMatch(/^v1\./);
      expect(JSON.stringify(r)).not.toContain(SESSION);
      expect(JSON.stringify(r)).not.toContain(HASH);
      expect(JSON.stringify(r)).not.toContain(TOKEN);
      expect(await telegramSettings(testEnv)).toEqual({
        chatId: CHAT, leadChatId: LEADS, userIds: ['7', '9'], apiId: 123, apiHash: HASH, session: SESSION, botToken: TOKEN,
      });
      expect(await importEnvTelegramSettings(env)).toBe('done_before');
    });

    it('two boots at once import once', async () => {
      const both = await Promise.all([importEnvTelegramSettings(env), importEnvTelegramSettings(env)]);
      expect(both.sort()).toEqual(['done_before', 'imported']);
    });

    it('a value saved on the page first wins over the env', async () => {
      await getTestDb()`UPDATE fb_chat_telegram_settings SET chat_id = '-1005555555'`;
      expect(await importEnvTelegramSettings(env)).toBe('ui_first');
      const r = await row();
      expect(r.chat_id).toBe('-1005555555');
      expect(r.session_enc).toBeNull();
      expect(r.env_imported_at).not.toBeNull();
    });

    it('a removed value does not come back from a variable nobody deleted', async () => {
      await importEnvTelegramSettings(env);
      await getTestDb()`UPDATE fb_chat_telegram_settings SET session_enc = NULL, session_last4 = NULL`;
      expect(await importEnvTelegramSettings(env)).toBe('done_before');
      expect((await row()).session_enc).toBeNull();
    });

    it('never imports on a copy of production', async () => {
      expect(await importEnvTelegramSettings({ ...env, RAILWAY_ENVIRONMENT_NAME: 'dev' })).toBe('refused');
      expect(await row()).toMatchObject({ chat_id: null, session_enc: null, env_imported_at: null });
      await getTestDb()`CREATE TABLE env_marker (name TEXT PRIMARY KEY)`;
      expect(await importEnvTelegramSettings({ ...env, RAILWAY_ENVIRONMENT_NAME: 'production' })).toBe('refused');
      expect(await row()).toMatchObject({ chat_id: null, session_enc: null, env_imported_at: null });
      // The override is for a test ERP's own account; prod's variables on a copy stay out.
      expect(await importEnvTelegramSettings({ ...env, FB_CHAT_TELEGRAM_ALLOW_NONPROD: '1' })).toBe('refused');
      expect(await row()).toMatchObject({ chat_id: null, session_enc: null, env_imported_at: null });
    });

    it('imports where the override says so, on a database that is not a copy', async () => {
      expect(await importEnvTelegramSettings({ ...env, RAILWAY_ENVIRONMENT_NAME: 'dev', FB_CHAT_TELEGRAM_ALLOW_NONPROD: '1' }))
        .toBe('imported');
      expect((await row()).session_enc).not.toBeNull();
    });

    it('does not import without a sealing key in production', async () => {
      expect(await importEnvTelegramSettings({ ...env, NODE_ENV: 'production', FB_POOL_KEY: undefined })).toBe('no_key');
      expect(await row()).toMatchObject({ chat_id: null, env_imported_at: null });
    });

    it('nothing in env is nothing to do', async () => {
      expect(await importEnvTelegramSettings(testEnv)).toBe('nothing');
      expect((await row()).env_imported_at).toBeNull();
    });
  });

  describe('the Settings routes', () => {
    let token: string;
    const get = () => api<FbChatTelegramSettingsView>('GET', '/api/fb-chat/telegram/settings', { token });
    const put = (body: unknown, opts: { env?: Partial<typeof testEnv>; as?: string } = {}) =>
      api<FbChatTelegramSettingsView & { detail?: string }>('PUT', '/api/fb-chat/telegram/settings', {
        token: opts.as ?? token, body, env: opts.env,
      });

    beforeEach(async () => {
      token = (await loginAs(ALEX)).token;
    });

    it('GET never returns a secret', async () => {
      await importEnvTelegramSettings(env);
      const view = await get();
      expect(view.status).toBe(200);
      expect(view.body).toMatchObject({
        chatId: CHAT, leadChatId: LEADS, userIds: ['7', '9'], apiId: 123, apiHashSet: true, sessionLast4: 'WXYZ',
        botTokenLast4: 'K-ab', mode: 'account', unreadable: false, canStore: true, refusal: null,
      });
      const text = JSON.stringify(view.body);
      for (const secret of [SESSION, HASH, TOKEN]) expect(text).not.toContain(secret);
    });

    it('PUT keeps what it is not sent, and clears on null', async () => {
      await importEnvTelegramSettings(env);
      const before = await row();
      const saved = await put({ leadChatId: '-1009999999', userIds: ['7'] });
      expect(saved.status).toBe(200);
      expect(saved.body).toMatchObject({ leadChatId: '-1009999999', userIds: ['7'], mode: 'account' });
      const kept = await row();
      expect(kept.session_enc).toBe(before.session_enc);
      expect(kept.api_hash_enc).toBe(before.api_hash_enc);
      expect(kept.bot_token_enc).toBe(before.bot_token_enc);
      expect(kept.updated_by).not.toBeNull();

      const cleared = await put({ session: null, leadChatId: '' });
      expect(cleared.body).toMatchObject({ sessionLast4: null, leadChatId: null, mode: 'bot' });
      expect(await row()).toMatchObject({ session_enc: null, session_last4: null, lead_chat_id: null });
      expect((await telegramSettings(testEnv)).session).toBeNull();
    });

    it('PUT stores a pasted account sealed, and never answers with it', async () => {
      const saved = await put({ chatId: CHAT, apiId: 123, apiHash: HASH, session: SESSION });
      expect(saved.status).toBe(200);
      expect(saved.body).toMatchObject({ chatId: CHAT, apiId: 123, apiHashSet: true, sessionLast4: 'WXYZ', mode: 'account' });
      expect(JSON.stringify(saved.body)).not.toContain(SESSION);
      const r = await row();
      expect(r.session_enc).toMatch(/^v1\./);
      expect(JSON.stringify(r)).not.toContain(SESSION);
      expect(await telegramSettings(testEnv)).toMatchObject({ session: SESSION, apiHash: HASH });
    });

    it('PUT refuses a plain group id, a bad hash, a spaced session and the rest', async () => {
      for (const [body, reason] of [
        [{ chatId: '-5324994024' }, /supergroup/],
        [{ apiHash: 'abc' }, /32 hex/],
        [{ session: 'two words' }, /session string/],
        [{ leadChatId: 'leads' }, /chat id/],
        [{ userIds: ['seven'] }, /numbers/],
        [{ userIds: '7' }, /numbers/],
        [{ apiId: 1.5 }, /positive number/],
        [{ apiId: '1234567a' }, /positive number/],
        [{ apiId: true }, /positive number/],
        [{ apiId: '' }, /positive number/],
        [{ botToken: 'nope' }, /bot token/],
        [{ chatId: 12 }, /must be text/],
        [[], /object/],
      ] as const) {
        const answer = await put(body);
        expect(answer.status, JSON.stringify(body)).toBe(400);
        expect(answer.body.detail).toMatch(reason);
      }
      expect(await row()).toMatchObject({ chat_id: null, api_hash_enc: null, session_enc: null });
    });

    it('PUT keeps a stored api_id when the one sent is not a number, and clears it only on null', async () => {
      await put({ chatId: CHAT, apiId: 123, apiHash: HASH, session: SESSION });
      expect((await put({ apiId: 'l23' })).status).toBe(400);
      expect(await row()).toMatchObject({ api_id: 123 });
      expect((await put({ apiId: '456' })).body).toMatchObject({ apiId: 456, mode: 'account' });
      expect((await put({ apiId: null })).body).toMatchObject({ apiId: null, mode: null });
    });

    it('PUT asks Telegram about a bot token before storing it, and never about a session', async () => {
      const asked: string[] = [];
      let refuse = true;
      setFbChatBotCheckForTests(((botToken: string) => (async (method: string) => {
        asked.push(`${method} ${botToken}`);
        if (refuse) throw new TelegramError('Unauthorized', 401, null);
        return { id: 1 };
      })) as never);
      const refused = await put({ chatId: CHAT, botToken: TOKEN });
      expect(refused.status).toBe(400);
      expect(refused.body.detail).toContain('Unauthorized');
      expect((await row()).bot_token_enc).toBeNull();
      refuse = false;
      expect((await put({ chatId: CHAT, botToken: TOKEN })).body).toMatchObject({ botTokenLast4: 'K-ab', mode: 'bot' });
      await put({ apiId: 123, apiHash: HASH, session: SESSION });
      expect(asked).toEqual([`getMe ${TOKEN}`, `getMe ${TOKEN}`]);
    });

    it('PUT refuses on a copy of production, and without a sealing key', async () => {
      const copy = await put({ chatId: CHAT }, { env: { RAILWAY_ENVIRONMENT_NAME: 'dev' } });
      expect(copy.status).toBe(409);
      expect(copy.body.detail).toContain('not the production environment');
      const noKey = await put({ session: SESSION }, { env: { NODE_ENV: 'production' } });
      expect(noKey.status).toBe(503);
      expect(await row()).toMatchObject({ chat_id: null, session_enc: null });
    });

    it('is manager-only', async () => {
      const purchaser = (await loginAs(MARCUS)).token;
      expect((await put({ chatId: CHAT }, { as: purchaser })).status).toBe(403);
      expect((await api('GET', '/api/fb-chat/telegram/settings', { token: purchaser })).status).toBe(403);
      expect((await api('POST', '/api/fb-chat/telegram/test', { token: purchaser })).status).toBe(403);
      expect((await row()).chat_id).toBeNull();
    });

    it('a rotated key shows as unreadable, not as a crash', async () => {
      await getTestDb()`UPDATE fb_chat_telegram_settings SET chat_id = ${CHAT}, api_id = 123, api_hash_enc = 'v1.a.b.c', session_enc = 'v1.a.b.c', session_last4 = 'wxyz'`;
      const view = await get();
      expect(view.status).toBe(200);
      expect(view.body).toMatchObject({ unreadable: true, mode: null, sessionLast4: 'wxyz' });
      expect((await telegramSettings(testEnv)).session).toBeNull();
    });

    it('a saved change reaches the hub without a restart', async () => {
      const disconnects: string[] = [];
      const connect = vi.fn(async (cfg: { session: string }) => ({
        client: fakeClient(), disconnect: async () => { disconnects.push(cfg.session); },
      }));
      setFbChatUserConnectForTests(connect as never);
      const loop = startFbChatTelegramLoop(testEnv);
      try {
        await put({ chatId: CHAT, apiId: 123, apiHash: HASH, session: SESSION });
        await vi.waitFor(() => expect(fbChatTelegramState().state).toBe('connected'));
        expect(connect).toHaveBeenCalledTimes(1);

        await put({ session: 'another-session' });
        await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
        // The old client is gone before the new one signs in.
        expect(disconnects).toEqual([SESSION]);
        expect(connect.mock.calls[1]![0]).toMatchObject({ session: 'another-session', chatId: CHAT });
        await vi.waitFor(() => expect(fbChatTelegramState().state).toBe('connected'));

        // Who may reply and where leads go are read from the running connection.
        await put({ leadChatId: LEADS, userIds: ['7'] });
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(connect).toHaveBeenCalledTimes(2);
        expect(disconnects).toEqual([SESSION]);

        await put({ session: null });
        await vi.waitFor(() => expect(fbChatTelegramState().state).toBe('off'));
        expect(disconnects).toEqual([SESSION, 'another-session']);
      } finally {
        await loop.stop();
      }
    });

    it('POST /telegram/test says where it could post', async () => {
      const post = () => api<FbChatTelegramTestAnswer>('POST', '/api/fb-chat/telegram/test', { token });
      expect((await post()).status).toBe(409);

      const sent: string[] = [];
      const call: TelegramCall = async <T>(method: string, params: Record<string, unknown>) => {
        if (method === 'sendMessage' && params.chat_id === LEADS) throw new TelegramError('chat not found', 400, null);
        if (method === 'sendMessage') sent.push(`${params.chat_id}: ${params.text}`);
        return (method === 'getUpdates' ? [] : { message_id: 1 }) as T;
      };
      setFbChatTelegramForTests(call);
      await getTestDb()`UPDATE fb_chat_telegram_settings SET chat_id = ${CHAT}`;
      invalidateTelegramSettings();
      const loop = startFbChatTelegramLoop(testEnv);
      try {
        await vi.waitFor(() => expect(fbChatTelegramState().state).not.toBe('off'));
        expect((await post()).body).toEqual({ group: null });
        expect(sent).toHaveLength(1);
        expect(sent[0]).toContain(`${CHAT}: ✅ Test message from the ERP`);

        await put({ leadChatId: LEADS });
        await vi.waitFor(async () => expect((await post()).body).toEqual({ group: null, leads: 'chat not found' }));
      } finally {
        await loop.stop();
      }
      expect((await post()).status).toBe(409);
    });
  });
});
