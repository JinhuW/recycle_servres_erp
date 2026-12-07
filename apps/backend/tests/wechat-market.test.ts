import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { currentReportDate, shiftDate } from '@recycle-erp/shared';
import type { WechatActivity, WechatDay, WechatDayPush, WechatRerun, WechatSettings, WechatWarningAck, WechatEvidence, WechatHistoryDay, WechatPoint, WechatRow } from '@recycle-erp/shared';
import { createOAuthClient } from '../src/oauth/clients';
import { generateSigningKey, signAccessToken } from '../src/oauth/tokens';
import { api } from './helpers/app';
import { ALEX, MARCUS, loginAs } from './helpers/auth';
import { getTestDb, resetDb } from './helpers/db';

const side = (senders: number, median?: number) => ({
  posts: senders, senders, groups: 1, exposures: senders * 2, qty: 0,
  prices: median === undefined ? [] : [{ bucket: 'RMB含税', n: senders, min: median - 100, median, max: median + 100, approx: 0, outliers: 0 }],
});

function dayPush(over: Partial<WechatDayPush> = {}): WechatDayPush {
  return {
    windowStart: '2026-10-20T12:00:00Z',
    windowEnd: '2026-10-21T12:00:00Z',
    degraded: false,
    summary: '- **64G 5600** 需求最旺',
    warnings: [],
    totals: {
      messages: 8000, groupsTotal: 2, groupsActive: 2, candidates: 500, posts: 90,
      buyPosts: 30, sellPosts: 40, buyers: 20, sellers: 25,
    },
    groups: [
      { id: 'g1@chatroom', name: '深圳内存群', messages: 6000, candidates: 400, firstSeen: '2026-08-03T21:43:00Z' },
      { id: 'g2@chatroom', name: '港深30群', messages: 2000, candidates: 100, firstSeen: null },
    ],
    rows: [
      {
        kind: 'quote', key: '三星 64G 5600 DM0', brand: '三星', capacityGb: 64, speed: 5600, code: 'DM0',
        ddr: 'DDR5', formFactor: null, ranks: ['2R4'], partNumbers: ['M321R8GA0BB0-CQK'], signal: '均衡',
        buy: side(3, 14500), sell: side(4, 16000),
      },
      {
        kind: 'spec', key: '64G 5600', brand: null, capacityGb: 64, speed: 5600, code: null,
        ddr: 'DDR5', formFactor: null, ranks: [], partNumbers: [], signal: '偏紧',
        buy: side(10, 14600), sell: side(5),
      },
    ],
    pointCount: 2,
    ...over,
  };
}

function point(over: Partial<WechatPoint> = {}): WechatPoint {
  return {
    postKey: 'wxid_a|abc', itemIndex: 0, senderId: 'wxid_a', senderName: '老王',
    groupIds: ['g2@chatroom', 'g1@chatroom'], firstAt: '2026-10-21T01:00:00Z', lastAt: '2026-10-21T03:00:00Z',
    messages: 5, source: 'llm', direction: 'sell', brands: ['三星'], capacityGb: 64, speed: 5600,
    ddr: 'DDR5', rank: '2R4', formFactor: null, partCodes: ['DM0'], dateCode: null, condition: '全新',
    price: 16000, priceApprox: false, currency: 'RMB', tax: '含税', qty: 100, location: '深圳',
    rawLine: '出 三星 64G 5600 DM0 16000含税', rowKeys: ['spec:64G 5600', 'quote:三星 64G 5600 DM0'],
    ...over,
  };
}

describe('WeChat market (/api/wechat-market)', () => {
  let pushBearer: string;
  let marketBearer: string;

  beforeAll(async () => {
    const key = await generateSigningKey();
    process.env.__TEST_OAUTH_KEY__ = key;
    process.env.OAUTH_ISSUER_URL = 'http://localhost:8787';
  });

  beforeEach(async () => {
    await resetDb();
    const env = {
      OAUTH_ISSUER_URL: 'http://localhost:8787',
      OAUTH_SIGNING_KEY_CURRENT: process.env.__TEST_OAUTH_KEY__,
      OAUTH_ACCESS_TOKEN_TTL_SEC: '900',
    } as never;
    const sql = getTestDb();
    const [{ id: manager }] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${ALEX}`;
    const mint = async (scopes: ('wechat:write' | 'market:write')[]) => {
      const client = await createOAuthClient(sql, {
        name: scopes.join(' '), redirectUris: [], grantTypes: ['client_credentials'], scopes,
        createdBy: manager, public: false,
      });
      return signAccessToken(env, { clientId: client.clientId, userId: null, scopes });
    };
    pushBearer = await mint(['wechat:write']);
    marketBearer = await mint(['market:write']);
  });

  const push = (date: string, body: unknown, bearer = pushBearer) =>
    api('PUT', `/api/wechat-market/push/days/${date}`, {
      body, headers: { authorization: `Bearer ${bearer}`, 'X-Requested-By': '' },
    });
  const pushPoints = (date: string, points: unknown[]) =>
    api<{ stored: number }>('POST', `/api/wechat-market/push/days/${date}/points`, {
      body: { points }, headers: { authorization: `Bearer ${pushBearer}`, 'X-Requested-By': '' },
    });

  it('takes a push only with a wechat:write token, and without the CSRF header', async () => {
    expect((await api('PUT', '/api/wechat-market/push/days/2026-10-21', { body: dayPush() })).status).toBe(401);
    expect((await push('2026-10-21', dayPush(), marketBearer)).status).toBe(403);
    const r = await push('2026-10-21', dayPush());
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ date: '2026-10-21', rows: 2, groups: 2, pushId: expect.any(String) });
  });

  it('refuses a malformed day, naming the field, and stores nothing', async () => {
    const bad = dayPush();
    (bad.rows[0] as unknown as Record<string, unknown>).buy = { ...side(1), posts: -1 };
    const r = await push('2026-10-21', bad);
    expect(r.status).toBe(400);
    expect((r.body as { detail: string }).detail).toContain('rows[0].buy.posts');
    expect((await push('2026-02-30', dayPush())).status).toBe(400);
    const dup = dayPush({ rows: [dayPush().rows[0]!, dayPush().rows[0]!] });
    expect((await push('2026-10-21', dup)).status).toBe(400);
    // Date.parse reads this; Postgres's timestamptz cast doesn't.
    const local = await push('2026-10-21', dayPush({ windowEnd: '10/21/2026 12:00 PM' }));
    expect(local.status).toBe(400);
    expect((local.body as { detail: string }).detail).toContain('windowEnd');
    const [{ n }] = await getTestDb()<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM wechat_market_days`;
    expect(n).toBe(0);
  });

  it('takes points only for a pushed day, and a retried batch once', async () => {
    expect((await pushPoints('2026-10-21', [point()])).status).toBe(404);
    await push('2026-10-21', dayPush());
    expect((await pushPoints('2026-10-21', [point()])).body.stored).toBe(1);
    const again = await pushPoints('2026-10-21', [point(), point({ itemIndex: 1, direction: 'buy', price: 14500 })]);
    expect(again.body.stored).toBe(2);
    expect((await pushPoints('2026-10-21', [point({ source: 'guess' as never })])).status).toBe(400);
  });

  it('takes a group with no name and a sender with no display name', async () => {
    const day = dayPush();
    day.groups[1]!.name = '';
    expect((await push('2026-10-21', day)).status).toBe(200);
    expect((await pushPoints('2026-10-21', [point({ senderName: '' })])).body.stored).toBe(1);
    const { token } = await loginAs(ALEX);
    const r = await api<{ points: WechatEvidence[] }>(
      'GET', `/api/wechat-market/days/2026-10-20/points?kind=spec&key=${encodeURIComponent('64G 5600')}`, { token },
    );
    expect(r.body.points[0]).toMatchObject({ senderName: '', groups: ['g2@chatroom', '深圳内存群'] });
  });

  it('refuses a batch left over from a push the day has since replaced', async () => {
    const first = await push('2026-10-21', dayPush());
    const stale = (first.body as { pushId: string }).pushId;
    const second = await push('2026-10-21', dayPush());
    const current = (second.body as { pushId: string }).pushId;
    expect(current).not.toBe(stale);

    const batch = (pushId: string) => api<{ stored?: number; error?: string }>(
      'POST', '/api/wechat-market/push/days/2026-10-21/points', {
        body: { points: [point()], pushId }, headers: { authorization: `Bearer ${pushBearer}`, 'X-Requested-By': '' },
      });
    const refused = await batch(stale);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('day_replaced');
    expect((await batch(current)).body.stored).toBe(1);
    const [{ stored_points }] = await getTestDb()<{ stored_points: number }[]>`
      SELECT stored_points FROM wechat_market_days WHERE report_date = '2026-10-20'
    `;
    expect(stored_points).toBe(1);
  });

  it('replaces the whole day on a re-push', async () => {
    await push('2026-10-21', dayPush());
    await pushPoints('2026-10-21', [point()]);
    const redo = dayPush({ degraded: true, rows: [dayPush().rows[1]!], pointCount: 0 });
    expect((await push('2026-10-21', redo)).status).toBe(200);
    const sql = getTestDb();
    const [counts] = await sql<{ rows: number; points: number; degraded: boolean }[]>`
      SELECT (SELECT COUNT(*) FROM wechat_market_rows)::int AS rows,
             (SELECT COUNT(*) FROM wechat_market_points)::int AS points,
             (SELECT degraded FROM wechat_market_days) AS degraded
    `;
    expect(counts).toEqual({ rows: 1, points: 0, degraded: true });
  });

  describe('flow, traders and sentiment (RS-599)', () => {
    const flow = {
      buyQty: 1200, sellQty: 3400, buyQtyPosts: 8, sellQtyPosts: 15,
      buyOnly: 14, sellOnly: 19, both: 6, newBuyers: 3, newSellers: null,
    };
    const sentiment = {
      score: 25, bullish: 12, neutral: 20, bearish: 4, urgent: 7,
      buy: { bullish: 9, neutral: 9, bearish: 1 }, sell: { bullish: 3, neutral: 11, bearish: 3 },
    };
    const traders = {
      buy: [{ senderId: 'wxid_a', name: '老王', posts: 6, lines: 4, qty: 500, groups: 3, both: true, mood: 'bullish' }],
      sell: [{ senderId: 'wxid_b', name: '', posts: 9, lines: 7, qty: 0, groups: 5, both: false, mood: null }],
    };
    const full = () => {
      const d = dayPush();
      d.totals = { ...d.totals, ...flow } as never;
      d.rows[1] = { ...d.rows[1]!, sentiment: { score: 50, bullish: 3, neutral: 1, bearish: 0 } };
      return { ...d, traders, sentiment };
    };

    it('stores and reads back what memtrade sends', async () => {
      expect((await push('2026-10-21', full())).status).toBe(200);
      await pushPoints('2026-10-21', [point({ mood: 'bearish', urgent: true } as never)]);
      const { token } = await loginAs(ALEX);
      const list = await api<{ days: { totals: object }[] }>('GET', '/api/wechat-market/days', { token });
      expect(list.body.days[0]!.totals).toMatchObject(flow);
      const spec = await api<{ day: WechatDay; rows: WechatRow[] }>(
        'GET', '/api/wechat-market/days/2026-10-20?kind=spec', { token },
      );
      expect(spec.body.day.traders).toEqual(traders);
      expect(spec.body.day.sentiment).toEqual(sentiment);
      expect(spec.body.rows[0]!.sentiment).toEqual({ score: 50, bullish: 3, neutral: 1, bearish: 0 });
      const quote = await api<{ rows: WechatRow[] }>('GET', '/api/wechat-market/days/2026-10-20?kind=quote', { token });
      expect(quote.body.rows[0]!.sentiment).toBeNull();
      const ev = await api<{ points: WechatEvidence[] }>(
        'GET', `/api/wechat-market/days/2026-10-20/points?kind=spec&key=${encodeURIComponent('64G 5600')}`, { token },
      );
      expect(ev.body.points[0]).toMatchObject({ mood: 'bearish', urgent: true });
      const act = await api<WechatActivity>('GET', '/api/wechat-market/activity?until=2026-10-20', { token });
      expect(act.body.days[0]).toMatchObject({ buyQty: 1200, sellQty: 3400, sentiment: 25 });
    });

    it('reads a day from a memtrade that predates them as nulls', async () => {
      await push('2026-10-21', dayPush());
      await pushPoints('2026-10-21', [point()]);
      const { token } = await loginAs(ALEX);
      const r = await api<{ day: WechatDay; rows: WechatRow[] }>('GET', '/api/wechat-market/days/2026-10-20?kind=spec', { token });
      expect(r.body.day.totals).toMatchObject({ buyQty: null, both: null, newSellers: null });
      expect(r.body.day.traders).toBeNull();
      expect(r.body.day.sentiment).toBeNull();
      expect(r.body.rows[0]!.sentiment).toBeNull();
      const ev = await api<{ points: WechatEvidence[] }>(
        'GET', `/api/wechat-market/days/2026-10-20/points?kind=spec&key=${encodeURIComponent('64G 5600')}`, { token },
      );
      expect(ev.body.points[0]).toMatchObject({ mood: null, urgent: false });
      const act = await api<WechatActivity>('GET', '/api/wechat-market/activity?until=2026-10-20', { token });
      expect(act.body.days[0]).toMatchObject({ buyQty: null, sellQty: null, sentiment: null });
    });

    it('refuses a bad mood, score or trader list, naming the field', async () => {
      const detail = async (body: unknown) => ((await push('2026-10-21', body)).body as { detail: string }).detail;
      expect(await detail({ ...full(), sentiment: { ...sentiment, score: 140 } })).toContain('sentiment.score');
      expect(await detail({ ...full(), sentiment: { ...sentiment, buy: null } })).toContain('sentiment.buy');
      const moody = { ...traders, buy: [{ ...traders.buy[0], mood: 'happy' }] };
      expect(await detail({ ...full(), traders: moody })).toContain('traders.buy[0].mood');
      const many = { ...traders, sell: Array.from({ length: 11 }, () => traders.sell[0]) };
      expect(await detail({ ...full(), traders: many })).toContain('traders.sell');
      const d = full();
      d.totals = { ...d.totals, buyQty: -1 } as never;
      expect(await detail(d)).toContain('totals.buyQty');
      await push('2026-10-21', dayPush());
      expect((await pushPoints('2026-10-21', [point({ mood: 'up' } as never)])).status).toBe(400);
    });
  });

  describe('warning acknowledgements', () => {
    const GAP = '数据可能不完整：2026-10-21 08:00 → 2026-10-21 13:17 共 5.3 小时没有任何群消息。';
    const ack = (token: string, warning: string, acked: boolean, date = '2026-10-20') =>
      api<{ warningAcks: WechatWarningAck[] }>('PUT', `/api/wechat-market/days/${date}/warning-acks`, {
        token, body: { warning, acked },
      });
    const dayAcks = async (token: string) =>
      (await api<{ day: WechatDay }>('GET', '/api/wechat-market/days/2026-10-20', { token })).body.day.warningAcks;

    beforeEach(async () => {
      await push('2026-10-21', dayPush({ warnings: [GAP, 'other'] }));
    });

    it('is set and undone by managers, for a warning the day carries', async () => {
      const { token: purchaser } = await loginAs(MARCUS);
      expect((await ack(purchaser, GAP, true)).status).toBe(403);
      const { token } = await loginAs(ALEX);
      expect(await dayAcks(token)).toEqual([]);
      expect((await ack(token, 'not on the day', true)).status).toBe(404);
      expect((await ack(token, GAP, true, '2026-10-21')).status).toBe(404);
      expect((await ack(token, GAP, 'yes' as never)).status).toBe(400);
      const res = await ack(token, GAP, true);
      expect(res.status).toBe(200);
      expect(res.body.warningAcks).toEqual([{ warning: GAP, by: expect.any(String), at: expect.any(String) }]);
      expect((await ack(token, GAP, true)).body.warningAcks).toHaveLength(1);
      expect(await dayAcks(token)).toHaveLength(1);
      expect((await ack(token, GAP, false)).body.warningAcks).toEqual([]);
    });

    it('takes a warning too long to be an index key', async () => {
      const { token } = await loginAs(ALEX);
      const long = '警'.repeat(4000);
      await push('2026-10-21', dayPush({ warnings: [long] }));
      const res = await ack(token, long, true);
      expect(res.status).toBe(200);
      expect(res.body.warningAcks).toHaveLength(1);
      expect(res.body.warningAcks[0]!.warning).toHaveLength(4000);
      const again = await ack(token, long, true);
      expect(again.status).toBe(200);
      expect(again.body.warningAcks).toHaveLength(1);
      expect((await ack(token, long, false)).body.warningAcks).toEqual([]);
    });

    it('keeps two long warnings apart', async () => {
      const { token } = await loginAs(ALEX);
      const a = `${'警'.repeat(2999)}a`;
      const b = `${'警'.repeat(2999)}b`;
      await push('2026-10-21', dayPush({ warnings: [a, b] }));
      expect((await ack(token, a, true)).body.warningAcks.map((w) => w.warning)).toEqual([a]);
      expect((await ack(token, b, true)).body.warningAcks).toHaveLength(2);
      expect((await ack(token, a, false)).body.warningAcks.map((w) => w.warning)).toEqual([b]);
    });

    it('survives a re-push that repeats the warning, and hides once it is gone', async () => {
      const { token } = await loginAs(ALEX);
      await ack(token, GAP, true);
      await push('2026-10-21', dayPush({ warnings: [GAP] }));
      expect((await dayAcks(token)).map((a) => a.warning)).toEqual([GAP]);
      await push('2026-10-21', dayPush({ warnings: ['changed'] }));
      expect(await dayAcks(token)).toEqual([]);
    });
  });

  describe('settings', () => {
    const pull = (body: unknown, bearer = pushBearer) =>
      api<{ summaryPrompt: string | null }>('POST', '/api/wechat-market/push/settings', {
        body, headers: { authorization: `Bearer ${bearer}`, 'X-Requested-By': '' },
      });
    const save = (token: string, summaryPrompt: unknown) =>
      api<WechatSettings>('PUT', '/api/wechat-market/settings', { token, body: { summaryPrompt } });

    it('hands memtrade the managers\' prompt, else none, and keeps its default to show', async () => {
      const { token: purchaser } = await loginAs(MARCUS);
      expect((await api('GET', '/api/wechat-market/settings', { token: purchaser })).status).toBe(403);
      expect((await pull({}, marketBearer)).status).toBe(403);
      const { token } = await loginAs(ALEX);
      expect((await pull({ defaults: { summaryPrompt: 'built-in' } })).body).toEqual({ summaryPrompt: null });
      const got = await api<WechatSettings>('GET', '/api/wechat-market/settings', { token });
      expect(got.body.summaryPrompt).toEqual({ value: null, default: 'built-in', updatedBy: null, updatedAt: null });

      expect((await save(token, 42)).status).toBe(400);
      const saved = await save(token, '写 3 条要点');
      expect(saved.status).toBe(200);
      expect(saved.body.summaryPrompt).toMatchObject({ value: '写 3 条要点', default: 'built-in', updatedBy: expect.any(String) });
      expect((await pull({ defaults: { summaryPrompt: 'built-in v2' } })).body).toEqual({ summaryPrompt: '写 3 条要点' });
      expect((await save(token, '  ')).body.summaryPrompt).toMatchObject({ value: null, default: 'built-in v2' });
      expect((await pull({})).body).toEqual({ summaryPrompt: null });
    });
  });

  describe('activity', () => {
    const activity = (token: string, q = 'until=2026-10-21&days=30') =>
      api<WechatActivity>('GET', `/api/wechat-market/activity?${q}`, { token });

    it('lines up each group\'s messages by day and buckets the last day\'s posts by hour', async () => {
      await push('2026-10-21', dayPush());
      await push('2026-10-22', dayPush({
        windowStart: '2026-10-21T12:00:00Z', windowEnd: '2026-10-22T12:00:00Z',
        warnings: ['gap'], pointCount: 3,
        groups: [{ id: 'g1@chatroom', name: '深圳内存群 (new)', messages: 50, candidates: 5, firstSeen: null }],
      }));
      expect((await pushPoints('2026-10-22', [
        point({ firstAt: '2026-10-21T12:10:00Z' }),
        point({ postKey: 'wxid_b|x', firstAt: '2026-10-21T12:50:00Z' }),
        point({ postKey: 'wxid_c|y', firstAt: '2026-10-21T15:00:00Z' }),
      ])).status).toBe(200);
      const { token: purchaser } = await loginAs(MARCUS);
      expect((await activity(purchaser)).status).toBe(403);
      const { token } = await loginAs(ALEX);
      expect((await activity(token, 'until=nope')).status).toBe(400);
      const { body } = await activity(token);
      expect(body.days.map((d) => [d.date, d.messages, d.warnings])).toEqual([
        ['2026-10-20', 8000, []],
        ['2026-10-21', 8000, ['gap']],
      ]);
      expect(body.groups.map((g) => [g.id, g.name, g.messages])).toEqual([
        ['g1@chatroom', '深圳内存群 (new)', [6000, 50]],
        ['g2@chatroom', '港深30群', [2000, null]],
      ]);
      expect(body.hours).toHaveLength(24);
      expect(body.hours.slice(0, 4)).toEqual([2, 0, 0, 1]);
      expect((await activity(token, 'until=2026-10-20&days=30')).body.days).toHaveLength(1);
      expect((await activity(token, 'until=2026-10-01')).body).toEqual({ days: [], groups: [], hours: [] });
    });
  });

  describe('re-run', () => {
    const claim = (bearer = pushBearer) =>
      api<{ id: string; date: string }>('POST', '/api/wechat-market/push/reruns/claim', {
        headers: { authorization: `Bearer ${bearer}`, 'X-Requested-By': '' },
      });
    const finish = (id: string, body: unknown) =>
      api('POST', `/api/wechat-market/push/reruns/${id}/finish`, {
        body, headers: { authorization: `Bearer ${pushBearer}`, 'X-Requested-By': '' },
      });
    const ask = (token: string, date = '2026-10-20') =>
      api<{ rerun: WechatRerun }>('POST', `/api/wechat-market/days/${date}/rerun`, { token });
    const dayRerun = async (token: string) =>
      (await api<{ day: WechatDay }>('GET', '/api/wechat-market/days/2026-10-20', { token })).body.day.rerun;

    beforeEach(async () => {
      await push('2026-10-21', dayPush({ degraded: true }));
    });

    it('is asked for by managers, for a stored day, once while open', async () => {
      const { token: purchaser } = await loginAs(MARCUS);
      expect((await ask(purchaser)).status).toBe(403);
      const { token } = await loginAs(ALEX);
      expect(await dayRerun(token)).toBeNull();
      expect((await ask(token, '2026-10-21')).status).toBe(404);
      const first = await ask(token);
      expect(first.status).toBe(200);
      expect(first.body.rerun).toMatchObject({ date: '2026-10-20', status: 'queued', claimedAt: null });
      expect(first.body.rerun.requestedBy).toEqual(expect.any(String));
      const second = await ask(token);
      expect(second.body.rerun.id).toBe(first.body.rerun.id);
      expect((await dayRerun(token))?.id).toBe(first.body.rerun.id);
    });

    it('is claimed by memtrade, runs and finishes', async () => {
      const { token } = await loginAs(ALEX);
      expect((await claim()).status).toBe(204);
      expect((await claim(marketBearer)).status).toBe(403);
      const { body: { rerun } } = await ask(token);
      // The 204 above was an ask too: the page can tell memtrade is polling.
      expect(Date.now() - Date.parse(rerun.pollSeenAt!)).toBeLessThan(60_000);
      const c = await claim();
      expect(c.status).toBe(200);
      expect(c.body).toEqual({ id: rerun.id, date: '2026-10-21' });
      expect((await claim()).status).toBe(204);
      expect((await dayRerun(token))?.status).toBe('running');
      // The rerun's own push replaces the day; the request survives it.
      await push('2026-10-21', dayPush());
      expect((await finish(rerun.id, { ok: false })).status).toBe(400);
      expect((await finish(rerun.id, { ok: true, degraded: true })).status).toBe(200);
      expect(await dayRerun(token)).toMatchObject({ status: 'done', degraded: true, error: null });
      expect((await finish(rerun.id, { ok: true })).status).toBe(409);
      expect((await finish('00000000-0000-0000-0000-000000000000', { ok: true })).status).toBe(404);
      // Closed, so the day can be asked for again.
      expect((await ask(token)).body.rerun.id).not.toBe(rerun.id);
    });

    it('records a failure with memtrade\'s error', async () => {
      const { token } = await loginAs(ALEX);
      const { body: { rerun } } = await ask(token);
      await claim();
      expect((await finish(rerun.id, { ok: false, error: 'claude exited 1' })).status).toBe(200);
      expect(await dayRerun(token)).toMatchObject({ status: 'failed', error: 'claude exited 1' });
    });

    it('runs the day still in progress up to the claim, before it is stored (Run now)', async () => {
      const { token } = await loginAs(ALEX);
      const today = currentReportDate();
      // memtrade names the day by the 08:00 ET that ends it.
      const pushDate = shiftDate(today, 1);
      const { status, body: { rerun } } = await ask(token, today);
      expect(status).toBe(200);
      expect(rerun).toMatchObject({ date: today, status: 'queued', untilNow: true });
      const c = await claim();
      expect(c.body).toEqual({ id: rerun.id, date: pushDate, untilNow: true, until: expect.any(String) });
      expect(Date.now() - Date.parse((c.body as { until: string }).until)).toBeLessThan(60_000);

      // memtrade cuts the window at the claim and says so.
      const end = new Date(Date.now() - 1000).toISOString();
      const start = new Date(Date.now() - 6 * 3_600_000).toISOString();
      expect((await push(pushDate, dayPush({ windowStart: start, windowEnd: end, partial: true }))).status).toBe(200);
      expect((await finish(rerun.id, { ok: true })).status).toBe(200);
      const read = await api<{ day: WechatDay }>('GET', `/api/wechat-market/days/${today}`, { token });
      expect(read.body.day).toMatchObject({ partial: true, readThrough: new Date(end).toISOString(), rerun: { untilNow: true, status: 'done' } });

      // One that predates the flag sends the scheduled end; it still reads as partial, through the push.
      const later = new Date(Date.now() + 3 * 3_600_000).toISOString();
      await push(pushDate, dayPush({ windowStart: start, windowEnd: later }));
      const old = (await api<{ day: WechatDay }>('GET', `/api/wechat-market/days/${today}`, { token })).body.day;
      expect(old.partial).toBe(true);
      expect(Date.parse(old.readThrough)).toBeLessThan(Date.parse(later));

      // The full scheduled push is a whole day again.
      await push(pushDate, dayPush({ windowStart: start, windowEnd: end }));
      expect((await api<{ day: WechatDay }>('GET', `/api/wechat-market/days/${today}`, { token })).body.day.partial).toBe(false);
    });

    describe('a partial push and the full day', () => {
      const HOUR = 3_600_000;
      const iso = (ms: number) => new Date(ms).toISOString();
      const today = () => currentReportDate();
      const full = (now: number) => dayPush({ windowStart: iso(now - 24 * HOUR), windowEnd: iso(now - HOUR) });
      const readDay = async (token: string, date: string) =>
        (await api<{ day: WechatDay }>('GET', `/api/wechat-market/days/${date}`, { token })).body.day;
      const storedPushId = async () =>
        (await getTestDb()<{ push_id: string }[]>`
          SELECT push_id FROM wechat_market_days WHERE report_date = ${today()}`)[0]!.push_id;

      it('refuses a partial push over a complete day', async () => {
        const { token } = await loginAs(ALEX);
        const now = Date.now();
        const pushDate = shiftDate(today(), 1);
        expect((await push(pushDate, full(now))).status).toBe(200);
        const before = await storedPushId();
        const late = await push(pushDate, dayPush({
          windowStart: iso(now - 24 * HOUR), windowEnd: iso(now - 2 * HOUR), partial: true, degraded: true,
        }));
        expect(late.status).toBe(409);
        expect(late.body).toMatchObject({ error: 'day_complete' });
        expect(await readDay(token, today())).toMatchObject({ partial: false, degraded: false });
        expect(await storedPushId()).toBe(before);
      });

      it('refuses a pre-flag partial push (window still open) over a complete day', async () => {
        const now = Date.now();
        const pushDate = shiftDate(today(), 1);
        await push(pushDate, full(now));
        const before = await storedPushId();
        const late = await push(pushDate, dayPush({ windowStart: iso(now - 24 * HOUR), windowEnd: iso(now + 3 * HOUR) }));
        expect(late.status).toBe(409);
        expect(await storedPushId()).toBe(before);
      });

      it('lets a partial push replace a partial day, and a full push replace anything', async () => {
        const { token } = await loginAs(ALEX);
        const now = Date.now();
        const pushDate = shiftDate(today(), 1);
        const part = (end: number) => dayPush({ windowStart: iso(now - 24 * HOUR), windowEnd: iso(end), partial: true });
        expect((await push(pushDate, part(now - 3 * HOUR))).status).toBe(200);
        expect((await push(pushDate, part(now - 2 * HOUR))).status).toBe(200);
        expect(await readDay(token, today())).toMatchObject({ partial: true, readThrough: iso(now - 2 * HOUR) });
        expect((await push(pushDate, full(now))).status).toBe(200);
        expect((await push(pushDate, full(now))).status).toBe(200);
        expect((await readDay(token, today())).partial).toBe(false);
      });

      it('keeps a full push that a partial push of the day queued behind', async () => {
        const db = getTestDb();
        const { token } = await loginAs(ALEX);
        const now = Date.now();
        const pushDate = shiftDate(today(), 1);
        const part = dayPush({ windowStart: iso(now - 24 * HOUR), windowEnd: iso(now - 3 * HOUR), partial: true });
        expect((await push(pushDate, part)).status).toBe(200);
        // Holds the stored day so both pushes queue, the full one first.
        let release!: () => void;
        let locked!: () => void;
        const ready = new Promise<void>((r) => { locked = r; });
        const gate = new Promise<void>((r) => { release = r; });
        const held = db.begin(async (tx) => {
          await tx`SELECT 1 FROM wechat_market_days WHERE report_date = ${today()} FOR UPDATE`;
          locked();
          await gate;
        });
        await ready;
        const blocked = async (n: number) => {
          for (let i = 0; i < 200; i++) {
            const [r] = await db<{ n: number }[]>`
              SELECT count(*)::int AS n FROM pg_stat_activity
               WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`;
            if (r.n >= n) return;
            await new Promise((res) => setTimeout(res, 20));
          }
          throw new Error(`expected ${n} blocked pushes`);
        };
        const fullPush = push(pushDate, full(now));
        await blocked(1);
        const latePush = push(pushDate, dayPush({
          windowStart: iso(now - 24 * HOUR), windowEnd: iso(now - 2 * HOUR), partial: true,
        }));
        await blocked(2);
        release();
        await held;
        expect((await fullPush).status).toBe(200);
        expect((await latePush).status).toBe(409);
        expect((await readDay(token, today())).partial).toBe(false);
      });

      it('closes the Run now when its push is refused', async () => {
        const { token } = await loginAs(ALEX);
        const now = Date.now();
        const pushDate = shiftDate(today(), 1);
        const { body: { rerun } } = await ask(token, today());
        await claim();
        // The scheduled run gets in first.
        await push(pushDate, full(now));
        const late = await push(pushDate, dayPush({
          windowStart: iso(now - 24 * HOUR), windowEnd: iso(now - 2 * HOUR), partial: true,
        }));
        expect(late.status).toBe(409);
        expect((await readDay(token, today())).rerun).toMatchObject({ id: rerun.id, status: 'done', error: null });
        const fin = await finish(rerun.id, { ok: false, error: 'x' });
        expect(fin.status).toBe(409);
        expect(fin.body).toMatchObject({ error: 'not_running' });
        expect((await readDay(token, today())).rerun).toMatchObject({ status: 'done', error: null });
      });

      it('leaves a plain re-run of the day open when a partial push is refused', async () => {
        const { token } = await loginAs(ALEX);
        // 2026-10-20 is stored complete by the block's beforeEach.
        const { body: { rerun } } = await ask(token);
        await claim();
        expect((await push('2026-10-21', dayPush({ partial: true }))).status).toBe(409);
        expect(await dayRerun(token)).toMatchObject({ id: rerun.id, status: 'running' });
      });

      it('hands a Run now whose day has ended to memtrade as a plain re-run', async () => {
        const { token } = await loginAs(ALEX);
        const { body: { rerun } } = await ask(token, today());
        expect(rerun.untilNow).toBe(true);
        const sql = getTestDb();
        // Midnight ET passes before memtrade asks.
        await sql`UPDATE wechat_market_reruns SET report_date = report_date - 1 WHERE id = ${rerun.id}`;
        const c = await claim();
        expect(c.status).toBe(200);
        expect(c.body).toEqual({ id: rerun.id, date: today() });
        const [row] = await sql<{ until_now: boolean; status: string }[]>`
          SELECT until_now, status FROM wechat_market_reruns WHERE id = ${rerun.id}`;
        expect(row).toEqual({ until_now: false, status: 'running' });
      });
    });

    describe('run-now', () => {
      const runNow = (token: string) =>
        api<{ today: string; rerun: WechatRerun }>('POST', '/api/wechat-market/run-now', { token });

      it('queues the server\'s day, once while open, and names it', async () => {
        const { token } = await loginAs(ALEX);
        const first = await runNow(token);
        expect(first.status).toBe(200);
        expect(first.body.today).toMatch(/^\d{4}-\d\d-\d\d$/);
        expect([currentReportDate(), shiftDate(currentReportDate(), -1)]).toContain(first.body.today);
        expect(first.body.rerun).toMatchObject({ date: first.body.today, status: 'queued', untilNow: true });
        expect((await runNow(token)).body.rerun.id).toBe(first.body.rerun.id);
        // A page loaded before /run-now existed joins the same request.
        expect((await ask(token, first.body.today)).body.rerun.id).toBe(first.body.rerun.id);
      });

      it('is manager-only', async () => {
        const { token } = await loginAs(MARCUS);
        expect((await runNow(token)).status).toBe(403);
      });

      it('lists the days with the server\'s today', async () => {
        const { token } = await loginAs(ALEX);
        const res = await api<{ days: unknown[]; today: string }>('GET', '/api/wechat-market/days', { token });
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body.days)).toBe(true);
        expect([currentReportDate(), shiftDate(currentReportDate(), -1)]).toContain(res.body.today);
      });
    });

    it('refuses a day that is neither stored nor in progress', async () => {
      const { token } = await loginAs(ALEX);
      expect((await ask(token, '2026-10-25')).status).toBe(404);
      const r = await ask(token);
      expect(r.body.rerun.untilNow).toBe(false);
    });

    it('takes a claim nobody finished in 2 hours as failed, and lets the day be asked for again', async () => {
      const { token } = await loginAs(ALEX);
      const { body: { rerun } } = await ask(token);
      await claim();
      await getTestDb()`UPDATE wechat_market_reruns SET claimed_at = NOW() - INTERVAL '3 hours'`;
      expect(await dayRerun(token)).toMatchObject({ id: rerun.id, status: 'failed', error: expect.stringContaining('2 hours') });
      const again = await ask(token);
      expect(again.body.rerun).toMatchObject({ status: 'queued' });
      expect(again.body.rerun.id).not.toBe(rerun.id);
      expect((await finish(rerun.id, { ok: true })).status).toBe(409);
    });
  });

  describe('reads', () => {
    beforeEach(async () => {
      const prev = dayPush({
        windowStart: '2026-10-19T12:00:00Z', windowEnd: '2026-10-20T12:00:00Z',
        rows: [{ ...dayPush().rows[0]!, sell: side(2, 15000) }],
      });
      await push('2026-10-20', prev);
      await push('2026-10-21', dayPush());
      await pushPoints('2026-10-21', [point(), point({ postKey: 'wxid_b|def', senderName: '小李', direction: 'buy', price: 14500, rowKeys: ['spec:64G 5600'] })]);
    });

    it('is for managers only', async () => {
      expect((await api('GET', '/api/wechat-market/days')).status).toBe(401);
      const { token } = await loginAs(MARCUS);
      expect((await api('GET', '/api/wechat-market/days', { token })).status).toBe(403);
    });

    it('lists the days newest first, with how much evidence arrived', async () => {
      const { token } = await loginAs(ALEX);
      const r = await api<{ days: WechatDay[] }>('GET', '/api/wechat-market/days', { token });
      expect(r.body.days.map((d) => [d.date, d.pointCount, d.storedPoints])).toEqual([
        ['2026-10-20', 2, 2],
        ['2026-10-19', 2, 0],
      ]);
      expect(r.body.days[0]!.totals.buyers).toBe(20);
    });

    it('returns one kind of line, each with the day before', async () => {
      const { token } = await loginAs(ALEX);
      const r = await api<{ day: WechatDay; rows: WechatRow[] }>('GET', '/api/wechat-market/days/2026-10-20?kind=quote', { token });
      expect(r.status).toBe(200);
      expect(r.body.day).toMatchObject({ prevDate: '2026-10-19', nextDate: null, summary: '- **64G 5600** 需求最旺' });
      expect(r.body.day.groups.map((g) => g.name)).toEqual(['深圳内存群', '港深30群']);
      expect(r.body.rows).toHaveLength(1);
      const [row] = r.body.rows;
      expect(row).toMatchObject({ key: '三星 64G 5600 DM0', brand: '三星', code: 'DM0', ranks: ['2R4'] });
      expect(row!.sell.prices[0]!.median).toBe(16000);
      expect(row!.prev).toEqual({ buy: expect.objectContaining({ median: 14500 }), sell: expect.objectContaining({ median: 15000 }) });

      const spec = await api<{ rows: WechatRow[] }>('GET', '/api/wechat-market/days/2026-10-20?kind=spec', { token });
      expect(spec.body.rows.map((x) => [x.key, x.prev])).toEqual([['64G 5600', null]]);
      expect((await api('GET', '/api/wechat-market/days/2026-10-21', { token })).status).toBe(404);
      expect((await api('GET', '/api/wechat-market/days/2026-10-20?kind=brand', { token })).status).toBe(400);
    });

    it('finds the posts behind a line, with group names', async () => {
      const { token } = await loginAs(ALEX);
      const q = (qs: string) => api<{ points: WechatEvidence[] }>('GET', `/api/wechat-market/days/2026-10-20/points?${qs}`, { token });
      const all = await q(`kind=spec&key=${encodeURIComponent('64G 5600')}`);
      expect(all.body.points.map((p) => p.senderName).sort()).toEqual(['小李', '老王']);
      const sells = await q(`kind=quote&key=${encodeURIComponent('三星 64G 5600 DM0')}&side=sell`);
      expect(sells.body.points).toHaveLength(1);
      expect(sells.body.points[0]).toMatchObject({ groups: ['港深30群', '深圳内存群'], price: 16000, currency: 'RMB' });
    });

    it('charts a line across report days, zero on a day it was missing', async () => {
      await push('2026-10-22', dayPush({ windowStart: '2026-10-21T12:00:00Z', windowEnd: '2026-10-22T12:00:00Z', rows: [] }));
      const { token } = await loginAs(ALEX);
      const r = await api<{ history: WechatHistoryDay[] }>(
        'GET', `/api/wechat-market/history?kind=quote&key=${encodeURIComponent('三星 64G 5600 DM0')}&until=2026-10-21`, { token },
      );
      expect(r.body.history.map((h) => [h.date, h.sell.senders, h.sell.price?.median ?? null])).toEqual([
        ['2026-10-19', 2, 15000],
        ['2026-10-20', 4, 16000],
        ['2026-10-21', 0, null],
      ]);
    });
  });
});
