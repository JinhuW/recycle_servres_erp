import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TelegramCall } from '../src/lib/telegramBot';
import { formatWebLead } from '../src/lib/webLeadAlert';
import { TelegramError } from '../src/lib/telegramBot';
import { fbChatTelegramConfig, resetLeadRetryForTests, runFbChatTelegramTick, setFbChatTelegramForTests } from '../src/services/fbChatTelegram';
import { NO_TELEGRAM_SETTINGS } from '../src/services/fbChatTelegramSettings';
import { api, testEnv } from './helpers/app';
import { getTestDb, resetDb } from './helpers/db';

// A website submission queues a Telegram alert on the chat hub, which posts it
// to the group's General topic.

const CHAT = '-1009876543';
let ipSeq = 0;
const post = <T>(path: string, body: unknown) =>
  api<T>('POST', `/api/public/${path}`, {
    body, headers: { 'X-Forwarded-For': `198.51.100.${++ipSeq}`, 'X-Requested-By': '' },
  });

const ramLine = {
  category: 'RAM', qty: 24,
  fields: { capacity: '32GB', speed: '2933', brand: 'Samsung', part_number: 'M393A4K40CB2-CVF' },
};
const quote = {
  customer_type: 'business', hardware: ['Servers', 'Networking'], quantity: '11-50',
  name: 'Dana Ops', company: 'Acme DC', email: 'dana@acme.example', phone: '(303) 555-0100',
  origin_zip: '80216', notes: 'Two racks of R740s',
};

type Call = { method: string; params: Record<string, unknown> };

describe('website lead alerts on Telegram', () => {
  let calls: Call[];
  let refuse: string | null;
  let fail: ((c: Call) => Error | null) | null;
  const telegram: TelegramCall = async <T>(method: string, params: Record<string, unknown>) => {
    if (refuse && params.chat_id === refuse) throw new TelegramError('CHAT_WRITE_FORBIDDEN', 403, null);
    const error = fail?.({ method, params });
    if (error) throw error;
    calls.push({ method, params });
    return (method === 'getUpdates' ? [] : { message_id: calls.length }) as T;
  };
  const settings = { ...NO_TELEGRAM_SETTINGS, chatId: CHAT };
  const tick = (over: Partial<typeof settings> = {}) =>
    runFbChatTelegramTick(getTestDb(), fbChatTelegramConfig({ ...settings, ...over }, testEnv)!);
  const sentTexts = () => calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.params.text));

  beforeEach(async () => {
    await resetDb();
    calls = [];
    refuse = null;
    fail = null;
    resetLeadRetryForTests();
    setFbChatTelegramForTests(telegram);
  });
  afterEach(() => setFbChatTelegramForTests(null));

  it('posts a sell lot to General once, with its lines', async () => {
    const r = await post<{ ref: string }>('intake', { email: 'seller@example.com', source: 'reddit', lines: [ramLine] });
    expect(r.status).toBe(201);

    await tick();
    const texts = sentTexts();
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain(`New sell request ${r.body.ref} · ram4cash.com`);
    expect(texts[0]).toContain('seller@example.com');
    expect(texts[0]).toContain('Source: reddit');
    expect(texts[0]).toContain('• 24× RAM Samsung 32GB 2933 [M393A4K40CB2-CVF]');
    const msg = calls.find((c) => c.method === 'sendMessage')!;
    expect(msg.params.chat_id).toBe(CHAT);
    expect(msg.params.message_thread_id).toBeUndefined();

    await tick();
    expect(sentTexts()).toHaveLength(1);
  });

  it('posts a quote request with the contact', async () => {
    const r = await post<{ ref: string }>('quote', quote);
    expect(r.status).toBe(201);
    await tick();
    const [text] = sentTexts();
    expect(text).toContain(`New quote request ${r.body.ref} · recycleservers.com`);
    expect(text).toContain('Name: Dana Ops (Acme DC) · business');
    expect(text).toContain('Phone: (303) 555-0100');
    expect(text).toContain('Hardware: Servers, Networking');
    expect(text).toContain('Notes: Two racks of R740s');
  });

  it('posts to the dedicated lead chat when one is set, and account alerts stay in the hub group', async () => {
    const LEADS = '-1005550001';
    const r = await post<{ ref: string }>('quote', quote);
    await getTestDb()`INSERT INTO fb_chat_events (kind, alert) VALUES ('restricted', 'account alert')`;
    await tick({ leadChatId: LEADS });
    const sends = calls.filter((c) => c.method === 'sendMessage');
    expect(sends.map((c) => [c.params.chat_id, String(c.params.text).split('\n')[0]])).toEqual([
      [CHAT, 'account alert'],
      [LEADS, `🟢 New quote request ${r.body.ref} · recycleservers.com`],
    ]);
  });

  it('keeps a lead the lead chat refused, without holding up other alerts', async () => {
    const LEADS = '-1005550002';
    refuse = LEADS;
    await post('quote', quote);
    await getTestDb()`INSERT INTO fb_chat_events (kind, alert) VALUES ('restricted', 'account alert')`;
    await tick({ leadChatId: LEADS });
    expect(sentTexts()).toEqual(['account alert']);
    const [lead] = await getTestDb()`SELECT alerted_at FROM fb_chat_events WHERE kind = 'web_lead'`;
    expect(lead.alerted_at).toBeNull();

    refuse = null;
    resetLeadRetryForTests();
    await tick({ leadChatId: LEADS });
    expect(calls.at(-1)!.params.chat_id).toBe(LEADS);
  });

  it('queues nothing for a refused or trapped submission', async () => {
    expect((await post('quote', { ...quote, email: 'nope' })).status).toBe(400);
    expect((await post('intake', { email: 'bot@example.com', website: 'x', lines: [ramLine] })).status).toBe(201);
    expect(await getTestDb()`SELECT 1 FROM fb_chat_events WHERE kind = 'web_lead'`).toHaveLength(0);
  });

  describe('an alert Telegram refuses', () => {
    const TOO_LONG = () => new TelegramError('Bad Request: message is too long', 400, null);
    const refuseText = (text: string) => {
      fail = (c) => (c.method === 'sendMessage' && c.params.text === text ? TOO_LONG() : null);
    };
    const event = async (alert: string) => {
      const [{ id }] = await getTestDb()<{ id: number }[]>`
        INSERT INTO fb_chat_events (kind, alert) VALUES ('restricted', ${alert}) RETURNING id::int AS id`;
      return id;
    };
    const state = async (id: number) => (await getTestDb()<{
      attempts: number; error: string | null; alerted: boolean; failed: boolean; waiting: boolean;
    }[]>`
      SELECT alert_attempts AS attempts, alert_error AS error, alerted_at IS NOT NULL AS alerted,
             alert_failed_at IS NOT NULL AS failed, COALESCE(alert_next_at > NOW(), FALSE) AS waiting
        FROM fb_chat_events WHERE id = ${id}`)[0]!;

    it('sends alerts with link previews off', async () => {
      await post('quote', { ...quote, notes: 'see https://evil.example' });
      await event('account alert');
      await tick();
      const sends = calls.filter((c) => c.method === 'sendMessage');
      expect(sends).toHaveLength(2);
      for (const c of sends) expect(c.params.link_preview_options).toEqual({ is_disabled: true });
    });

    it('is skipped for now, and the alerts behind it and the leads still post', async () => {
      const bad = await event('bad alert');
      const good = await event('good alert');
      await post('quote', quote);
      refuseText('bad alert');
      await expect(tick()).resolves.toMatchObject({ ran: true });
      expect(sentTexts()).toEqual(['good alert', expect.stringContaining('New quote request')]);
      expect(await state(bad)).toEqual({
        attempts: 1, error: '400 Bad Request: message is too long', alerted: false, failed: false, waiting: true,
      });
      expect((await state(good)).alerted).toBe(true);
      // Not tried again until its wait is over.
      calls.length = 0;
      fail = null;
      await tick();
      expect(sentTexts()).toEqual([]);
      await getTestDb()`UPDATE fb_chat_events SET alert_next_at = NOW() WHERE id = ${bad}`;
      await tick();
      expect(sentTexts()).toEqual(['bad alert']);
      expect(await state(bad)).toMatchObject({ alerted: true, failed: false });
    });

    it('is given up on after five tries, and managers are told', async () => {
      const bad = await event('bad alert\nsecond line');
      refuseText('bad alert\nsecond line');
      const sql = getTestDb();
      for (let i = 1; i <= 5; i++) {
        await tick();
        expect(await state(bad)).toMatchObject({ attempts: i, failed: i === 5 });
        await sql`UPDATE fb_chat_events SET alert_next_at = NOW() WHERE id = ${bad} AND alert_next_at IS NOT NULL`;
      }
      const notes = await sql<{ title: string; body: string }[]>`
        SELECT title, body FROM notifications WHERE kind = 'fb_chat_alert_failed'`;
      expect(notes.length).toBeGreaterThan(0);
      expect(notes[0]).toEqual({
        title: 'A Telegram alert could not be posted',
        body: 'bad alert · Telegram answered: 400 Bad Request: message is too long',
      });
      // Out of the queue for good.
      fail = null;
      await tick();
      expect(sentTexts()).toEqual([]);
      expect(await state(bad)).toMatchObject({ attempts: 5, alerted: false, failed: true });
    });

    it('does not hold the leads behind a refused lead', async () => {
      const LEADS = '-1005550004';
      const first = await post<{ ref: string }>('quote', quote);
      const second = await post<{ ref: string }>('quote', { ...quote, name: 'Sam Second' });
      fail = (c) => (String(c.params.text).includes(first.body.ref) ? TOO_LONG() : null);
      await tick({ WEB_LEAD_TELEGRAM_CHAT_ID: LEADS });
      expect(sentTexts()).toEqual([expect.stringContaining(second.body.ref)]);
      const leads = await getTestDb()<{ attempts: number; alerted: boolean }[]>`
        SELECT alert_attempts AS attempts, alerted_at IS NOT NULL AS alerted FROM fb_chat_events
         WHERE kind = 'web_lead' ORDER BY id`;
      expect(leads).toEqual([{ attempts: 1, alerted: false }, { attempts: 0, alerted: true }]);
    });

    it('is not counted when it is the chat that refuses the hub', async () => {
      const LEADS = '-1005550005';
      refuse = LEADS;
      await post('quote', quote);
      await tick({ WEB_LEAD_TELEGRAM_CHAT_ID: LEADS });
      // A 400 that names the chat, as the Bot API words a wrong chat id.
      refuse = null;
      resetLeadRetryForTests();
      fail = (c) => (c.params.chat_id === LEADS ? new TelegramError('Bad Request: chat not found', 400, null) : null);
      await tick({ WEB_LEAD_TELEGRAM_CHAT_ID: LEADS });
      const [lead] = await getTestDb()<{ attempts: number; failed: boolean }[]>`
        SELECT alert_attempts AS attempts, alert_failed_at IS NOT NULL AS failed FROM fb_chat_events WHERE kind = 'web_lead'`;
      expect(lead).toEqual({ attempts: 0, failed: false });
    });

    it('is not counted when the hub\'s own group refuses, and the tick fails as before', async () => {
      const id = await event('account alert');
      fail = (c) => (c.method === 'sendMessage' ? new TelegramError('Forbidden: bot was kicked from the supergroup chat', 403, null) : null);
      await expect(tick()).rejects.toThrow(/kicked/);
      expect(await state(id)).toMatchObject({ attempts: 0, failed: false, alerted: false });
    });

    it('lets a session Telegram ended through, from the lead chat too', async () => {
      const LEADS = '-1005550006';
      await post('quote', quote);
      fail = (c) => (c.params.chat_id === LEADS ? new TelegramError('AUTH_KEY_UNREGISTERED', 401, null) : null);
      await expect(tick({ WEB_LEAD_TELEGRAM_CHAT_ID: LEADS })).rejects.toThrow(/AUTH_KEY_UNREGISTERED/);
      const [lead] = await getTestDb()<{ attempts: number }[]>`
        SELECT alert_attempts AS attempts FROM fb_chat_events WHERE kind = 'web_lead'`;
      expect(lead!.attempts).toBe(0);
    });

    // Last of the ticking tests: the pause it sets outlives it by a second.
    it('still pauses the tick on a rate limit, counting nothing', async () => {
      const id = await event('account alert');
      fail = (c) => (c.method === 'sendMessage' ? new TelegramError('Too Many Requests', 429, 1) : null);
      await expect(tick()).resolves.toEqual({ ran: true, queued: 0, posted: 0 });
      expect(await state(id)).toMatchObject({ attempts: 0, failed: false, alerted: false });
    });
  });

  it('keeps the alert waiting while the hub is unconfigured', async () => {
    setFbChatTelegramForTests(null);
    const r = await post<{ ref: string }>('quote', quote);
    const [row] = await getTestDb()<{ detail: { submission_id: string }; alerted_at: Date | null }[]>`
      SELECT detail, alerted_at FROM fb_chat_events WHERE kind = 'web_lead'`;
    expect(row.detail.submission_id).toBe(r.body.ref);
    expect(row.alerted_at).toBeNull();
  });
});

describe('formatWebLead', () => {
  it('names the pickup city and caps a long note', () => {
    const text = formatWebLead({
      kind: 'sell_lot', ref: 'WS-9', photos: 1,
      payload: {
        email: 'a@b.example', notes: 'x'.repeat(2000), source: 'web', handoff: 'pickup',
        pickup_location: 'Denver', lines: [{ category: 'SSD', qty: 1, fields: {} }],
      },
    });
    expect(text).toContain('Handoff: pickup in Denver');
    expect(text).toContain('1 line · 1 unit · 1 photo');
    expect(text).toContain('• 1× SSD');
    expect(text.length).toBeLessThan(800);
  });
});
