import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { builtInAccess, currentReportDate, shiftDate, type WechatDayPush } from '@recycle-erp/shared';
import { createOAuthClient } from '../src/oauth/clients';
import { generateSigningKey, restrictScopes, signAccessToken } from '../src/oauth/tokens';
import type { OAuthScope } from '../src/types';
import { api } from './helpers/app';
import { ALEX } from './helpers/auth';
import { getTestDb, resetDb } from './helpers/db';

const side = (senders: number, median?: number, bucket = 'RMB含税') => ({
  posts: senders, senders, groups: 1, exposures: senders, qty: 0,
  prices: median === undefined ? [] : [{ bucket, n: senders, min: median - 100, median, max: median + 100, approx: 0, outliers: 0 }],
});

const line = (key: string, over: Record<string, unknown> = {}) => ({
  kind: 'quote', key, brand: '三星', capacityGb: 64, speed: 5600, code: 'DM0', ddr: 'DDR5', formFactor: 'server',
  ranks: [], partNumbers: [], signal: '均衡', buy: side(3, 14500), sell: side(4, 16000), ...over,
});

function day(end: string, rows: unknown[], over: Partial<WechatDayPush> = {}): WechatDayPush {
  const start = new Date(Date.parse(end) - 86_400_000).toISOString();
  return {
    windowStart: start, windowEnd: end, degraded: false, summary: '- 64G 5600 需求最旺', warnings: [],
    totals: { messages: 100, groupsTotal: 1, groupsActive: 1, candidates: 10, posts: 9, buyPosts: 4, sellPosts: 5, buyers: 3, sellers: 4 } as never,
    groups: [{ id: 'g1@chatroom', name: '深圳内存群', messages: 100, candidates: 10, firstSeen: null }],
    rows: rows as never, pointCount: 0, traders: null, sentiment: null, ...over,
  };
}

describe('MCP WeChat tools', () => {
  let read: string;
  let market: string;
  let pushBearer: string;

  beforeAll(async () => {
    process.env.__TEST_OAUTH_KEY__ = await generateSigningKey();
    process.env.OAUTH_ISSUER_URL = 'http://localhost:8787';
  });

  beforeEach(async () => {
    await resetDb();
    const sql = getTestDb();
    const [{ id }] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${ALEX}`;
    const env = {
      OAUTH_ISSUER_URL: 'http://localhost:8787', OAUTH_SIGNING_KEY_CURRENT: process.env.__TEST_OAUTH_KEY__,
      OAUTH_ACCESS_TOKEN_TTL_SEC: '900',
    } as never;
    const mint = async (scopes: OAuthScope[]) => {
      const c = await createOAuthClient(sql, {
        name: scopes.join(' '), redirectUris: [], grantTypes: ['client_credentials'], scopes, createdBy: id, public: false,
      });
      return signAccessToken(env, { clientId: c.clientId, userId: null, scopes });
    };
    read = await mint(['wechat:read']);
    market = await mint(['market:read']);
    pushBearer = await mint(['wechat:write']);
    const push = (date: string, body: unknown) => api('PUT', `/api/wechat-market/push/days/${date}`, {
      body, headers: { authorization: `Bearer ${pushBearer}`, 'X-Requested-By': '' },
    });
    expect((await push('2026-11-27', day('2026-11-27T13:00:00Z', [
      line('三星 64G 5600 DM0'),
      line('海力士 32G 4800 AFR', { brand: '海力士', capacityGb: 32, speed: 4800, code: 'AFR', buy: side(2, 6000), sell: side(2, 7000) }),
      line('镁光 16G 3200', { brand: '镁光', capacityGb: 16, speed: 3200, code: null, ddr: 'DDR4', buy: side(2, 900, 'USD'), sell: side(1) }),
    ]))).status).toBe(200);
    expect((await push('2026-11-28', day('2026-11-28T13:00:00Z', [
      // Bid +10%, ask −5%.
      line('三星 64G 5600 DM0', { buy: side(5, 15950), sell: side(4, 15200), signal: '偏紧' }),
      line('海力士 32G 4800 AFR', { brand: '海力士', capacityGb: 32, speed: 4800, code: 'AFR', buy: side(2, 6000), sell: side(6, 6500) }),
      // Changed bucket: not a move.
      line('镁光 16G 3200', { brand: '镁光', capacityGb: 16, speed: 3200, code: null, ddr: 'DDR4', buy: side(2, 6500), sell: side(1) }),
    ]))).status).toBe(200);
    expect((await api('POST', '/api/wechat-market/push/days/2026-11-28/points', {
      headers: { authorization: `Bearer ${pushBearer}`, 'X-Requested-By': '' },
      body: { points: [{
        postKey: 'wxid_a|1', itemIndex: 0, senderId: 'wxid_a', senderName: '老王', groupIds: ['g1@chatroom'],
        firstAt: '2026-11-28T01:00:00Z', lastAt: '2026-11-28T02:00:00Z', messages: 2, source: 'llm', direction: 'buy',
        brands: ['三星'], capacityGb: 64, speed: 5600, ddr: 'DDR5', rank: null, formFactor: 'server', partCodes: ['DM0'],
        dateCode: null, condition: null, price: 15950, priceApprox: false, currency: 'RMB', tax: '含税', qty: 50,
        location: '深圳', rawLine: '收 三星 64G 5600 DM0 15950含税', rowKeys: ['quote:三星 64G 5600 DM0'], mood: 'bullish', urgent: true,
      }] },
    })).status).toBe(200);
  });

  const rpc = async (bearer: string, method: string, params: unknown = {}) =>
    (await api('POST', '/api/mcp', {
      headers: { authorization: `Bearer ${bearer}` }, body: { jsonrpc: '2.0', id: 1, method, params },
    })).body as any;
  const call = async (name: string, args: unknown = {}, bearer = read) => {
    const r = await rpc(bearer, 'tools/call', { name, arguments: args });
    if (r.error) return { error: r.error };
    return r.result.isError ? { isError: r.result.content[0].text } : JSON.parse(r.result.content[0].text);
  };

  it('lists the WeChat tools only to a wechat:read token', async () => {
    const names = (await rpc(read, 'tools/list')).result.tools.map((t: any) => t.name).sort();
    expect(names).toEqual([
      'wechat_get_activity', 'wechat_get_line_history', 'wechat_get_line_posts', 'wechat_get_market_day',
      'wechat_get_refresh_status', 'wechat_list_report_days', 'wechat_market_movers', 'wechat_refresh_day',
    ]);
    const other = (await rpc(market, 'tools/list')).result.tools.map((t: any) => t.name);
    expect(other.some((n: string) => n.startsWith('wechat_'))).toBe(false);
    expect((await call('wechat_list_report_days', {}, market)).error.message).toMatch(/insufficient_scope/);
  });

  it('keeps wechat:read for managers only', () => {
    expect(restrictScopes(['market:read', 'wechat:read'], { role: 'manager', access: builtInAccess('manager') })).toContain('wechat:read');
    expect(restrictScopes(['market:read', 'wechat:read'], { role: 'purchaser', access: builtInAccess('purchaser') })).toEqual(['market:read']);
  });

  it('lists report days newest first', async () => {
    const r = await call('wechat_list_report_days');
    expect(r.days.map((d: any) => d.date)).toEqual(['2026-11-27', '2026-11-26']);
    expect(r.days[0]).toMatchObject({ partial: false, degraded: false, totals: { buyers: 3 } });
  });

  it('reads the newest day by default, filtered, with moves against the day before', async () => {
    const r = await call('wechat_get_market_day', { ddr: 'ddr5' });
    expect(r).toMatchObject({ date: '2026-11-27', prevDate: '2026-11-26', summary: expect.any(String), linesTotal: 3, linesMatched: 2 });
    const dm0 = r.lines.find((l: any) => l.code === 'DM0');
    expect(dm0).toMatchObject({ bid: { median: 15950, bucket: 'RMB含税' }, bidChangePct: 10, askChangePct: -5, signal: '偏紧' });
    expect(dm0.spread).toEqual({ value: 15200 - 15950, bucket: 'RMB含税' });
    expect((await call('wechat_get_market_day', { q: '海力士 32g' })).lines.map((l: any) => l.key)).toEqual(['海力士 32G 4800 AFR']);
    expect((await call('wechat_get_market_day', { date: '2026-11-01' })).isError).toMatch(/not_found/);
    expect((await call('wechat_get_market_day', { date: 'yesterday' })).isError).toMatch(/invalid_date/);
  });

  it('flags a partial day and says what not to compare', async () => {
    // Pushed as 2026-11-29, so stored as the day 2026-11-28.
    const res = await api('PUT', '/api/wechat-market/push/days/2026-11-29', {
      headers: { authorization: `Bearer ${pushBearer}`, 'X-Requested-By': '' },
      body: { ...day('2026-11-29T02:00:00Z', [line('三星 64G 5600 DM0')]), partial: true },
    });
    expect(res.status).toBe(200);
    for (const tool of ['wechat_get_market_day', 'wechat_market_movers']) {
      const part = await call(tool, { date: '2026-11-28' });
      expect(part).toMatchObject({ partial: true, note: expect.stringMatching(/do not compare/) });
      expect(await call(tool, { date: '2026-11-27' })).not.toHaveProperty('note');
    }
  });

  it('names the movers within one bucket', async () => {
    const r = await call('wechat_market_movers', { minTraders: 2 });
    expect(r.risers).toEqual([expect.objectContaining({ line: '三星 64G 5600 DM0', side: 'bid', changePct: 10, prevMedian: 14500 })]);
    expect(r.fallers.map((m: any) => [m.line, m.side])).toEqual([['海力士 32G 4800 AFR', 'ask'], ['三星 64G 5600 DM0', 'ask']]);
    expect(r.mostOffered[0].key).toBe('海力士 32G 4800 AFR');
    expect(r.tightSupply.map((l: any) => l.key)).toEqual(['三星 64G 5600 DM0']);
  });

  it('reads a line\'s history and posts, and the groups\' activity', async () => {
    const h = await call('wechat_get_line_history', { key: '三星 64G 5600 DM0' });
    expect(h.history.map((d: any) => d.bid.median)).toEqual([14500, 15950]);
    const p = await call('wechat_get_line_posts', { key: '三星 64G 5600 DM0', side: 'buy' });
    expect(p.posts).toEqual([expect.objectContaining({ trader: '老王', price: 15950, qty: 50, groups: ['深圳内存群'], urgent: true })]);
    expect((await call('wechat_get_line_posts', { date: '2026-11-27', key: 'x', side: 'both' })).isError).toMatch(/invalid_side/);
    const a = await call('wechat_get_activity', { days: 7 });
    expect(a.days.map((d: any) => d.date)).toEqual(['2026-11-26', '2026-11-27']);
    expect(a.groups[0]).toEqual({ name: '深圳内存群', messages: [100, 100] });
  });

  describe('refresh', () => {
    const memtrade = () => ({ authorization: `Bearer ${pushBearer}`, 'X-Requested-By': '' });
    const claim = () => api<any>('POST', '/api/wechat-market/push/reruns/claim', { headers: memtrade() });
    const finish = (id: string, body: unknown) =>
      api('POST', `/api/wechat-market/push/reruns/${id}/finish`, { headers: memtrade(), body });

    it('queues a Run now for the day in progress, which memtrade claims up to now', async () => {
      const today = currentReportDate();
      expect(await call('wechat_get_refresh_status')).toMatchObject({ today, date: today, refresh: null, stored: null });

      const first = await call('wechat_refresh_day');
      expect(first).toMatchObject({
        today, date: today, stored: null,
        refresh: { date: today, status: 'queued', untilNow: true, requestedBy: null },
        memtradeLastPolledAt: null, note: expect.stringMatching(/not polled/),
      });
      // Asking again joins the open request.
      expect((await call('wechat_refresh_day', { date: today })).refresh.id).toBe(first.refresh.id);

      const c = await claim();
      expect(c.body).toMatchObject({ id: first.refresh.id, date: shiftDate(today, 1), untilNow: true });
      const running = await call('wechat_get_refresh_status');
      expect(running).toMatchObject({ refresh: { status: 'running' }, note: expect.stringMatching(/In progress/) });
      expect(running.note).toContain(`date ${today}`);
      expect(Date.now() - Date.parse(running.memtradeLastPolledAt)).toBeLessThan(60_000);

      expect((await finish(first.refresh.id, { ok: true })).status).toBe(200);
      expect(await call('wechat_get_refresh_status', { date: today })).toMatchObject({
        refresh: { status: 'done' }, note: expect.stringMatching(/wechat_get_market_day/),
      });
    });

    it('rebuilds a stored past day in full, and refuses a day that is not stored or not begun', async () => {
      const r = await call('wechat_refresh_day', { date: '2026-11-27' });
      expect(r).toMatchObject({ date: '2026-11-27', stored: { partial: false }, refresh: { status: 'queued', untilNow: false } });
      expect((await claim()).body).toEqual({ id: r.refresh.id, date: '2026-11-28' });
      expect((await finish(r.refresh.id, { ok: false, error: 'claude exited 1' })).status).toBe(200);
      expect(await call('wechat_get_refresh_status', { date: '2026-11-27' })).toMatchObject({
        refresh: { status: 'failed', error: 'claude exited 1' }, note: expect.stringMatching(/Failed/),
      });

      expect((await call('wechat_refresh_day', { date: '2026-11-01' })).isError).toMatch(/not_found/);
      expect((await call('wechat_refresh_day', { date: shiftDate(currentReportDate(), 1) })).isError).toMatch(/has not started/);
      expect((await call('wechat_refresh_day', { date: 'now' })).isError).toMatch(/invalid_date/);
      expect((await call('wechat_refresh_day', {}, market)).error.message).toMatch(/insufficient_scope/);
    });
  });
});
