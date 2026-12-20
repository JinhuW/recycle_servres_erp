import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WechatDayPush, WechatPoint } from '@recycle-erp/shared';
import { WECHAT_RAM_RULES } from '@recycle-erp/shared';
import { createOAuthClient } from '../src/oauth/clients';
import { generateSigningKey, signAccessToken } from '../src/oauth/tokens';
import { buildStaleRamDays } from '../src/lib/wechatRam';
import { api } from './helpers/app';
import { ALEX } from './helpers/auth';
import { getTestDb, resetDb } from './helpers/db';

// memtrade names a day by the date after the report day.
const PUSHED = '2026-10-21';
const STORED = '2026-10-20';

const side = (senders: number) => ({ posts: senders, senders, groups: 1, exposures: senders, qty: 0, prices: [] });

function dayPush(pointCount: number): WechatDayPush {
  return {
    windowStart: '2026-10-20T12:00:00Z', windowEnd: '2026-10-21T12:00:00Z', degraded: false,
    summary: null as never, warnings: [],
    totals: {
      messages: 100, groupsTotal: 1, groupsActive: 1, candidates: 10, posts: 5,
      buyPosts: 2, sellPosts: 3, buyers: 2, sellers: 3,
    },
    groups: [{ id: 'g1@chatroom', name: 'g', messages: 100, candidates: 10, firstSeen: null }],
    rows: [{
      kind: 'spec', key: '64G 5600', brand: null, capacityGb: 64, speed: 5600, code: null,
      ddr: 'DDR5', formFactor: null, ranks: [], partNumbers: [], signal: '均衡', buy: side(1), sell: side(1),
    }],
    pointCount,
  };
}

function point(over: Partial<WechatPoint> = {}): WechatPoint {
  return {
    postKey: 'wxid_a|abc', itemIndex: 0, senderId: 'wxid_a', senderName: '老王',
    groupIds: ['g1@chatroom'], firstAt: '2026-10-21T01:00:00Z', lastAt: '2026-10-21T03:00:00Z',
    messages: 1, source: 'llm', direction: 'sell', brands: ['三星'], capacityGb: 64, speed: 5600,
    ddr: 'DDR5', rank: '2R4', formFactor: null, partCodes: ['DM0'], dateCode: null, condition: null,
    price: 700, priceApprox: false, currency: 'RMB', tax: '未税', qty: 10, location: null,
    rawLine: '出 三星 64G 5600 DM0', rowKeys: ['code:64G DM0'],
    ...over,
  };
}

describe('WeChat RAM quotes', () => {
  let bearer: string;

  beforeAll(async () => {
    process.env.__TEST_OAUTH_KEY__ = await generateSigningKey();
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
    const client = await createOAuthClient(sql, {
      name: 'wechat:write', redirectUris: [], grantTypes: ['client_credentials'], scopes: ['wechat:write'],
      createdBy: manager, public: false,
    });
    bearer = await signAccessToken(env, { clientId: client.clientId, userId: null, scopes: ['wechat:write'] });
  });

  const headers = () => ({ authorization: `Bearer ${bearer}`, 'X-Requested-By': '' });
  const pushDay = (pointCount: number) => api('PUT', `/api/wechat-market/push/days/${PUSHED}`, { body: dayPush(pointCount), headers: headers() });
  const pushPoints = (points: WechatPoint[]) =>
    api('POST', `/api/wechat-market/push/days/${PUSHED}/points`, { body: { points }, headers: headers() });
  const rows = () => getTestDb()<{ sender_id: string; price: string | null; speed: number | null; rank: string | null }[]>`
    SELECT sender_id, price, speed, rank FROM wechat_ram_quotes WHERE report_date = ${STORED} ORDER BY sender_id, price
  `;
  const rulesOf = async () => (await getTestDb()<{ r: number | null }[]>`
    SELECT ram_rules AS r FROM wechat_market_days WHERE report_date = ${STORED}`)[0]!.r;

  it('builds the day when its last batch lands, not before', async () => {
    await pushDay(2);
    await pushPoints([point()]);
    expect(await rows()).toHaveLength(0);
    expect(await rulesOf()).toBeNull();
    await pushPoints([point({ postKey: 'wxid_b|x', senderId: 'wxid_b' })]);
    expect(await rows()).toHaveLength(2);
    expect(await rulesOf()).toBe(WECHAT_RAM_RULES);
  });

  it('replaces the quotes when the day is pushed again', async () => {
    await pushDay(2);
    await pushPoints([point(), point({ postKey: 'wxid_b|x', senderId: 'wxid_b' })]);
    expect(await rows()).toHaveLength(2);
    await pushDay(1);
    expect(await rows()).toHaveLength(0);
    expect(await rulesOf()).toBeNull();
    await pushPoints([point({ senderId: 'wxid_c' })]);
    expect((await rows()).map((r) => r.sender_id)).toEqual(['wxid_c']);
  });

  it('stores one quote per trader and spec, the newest', async () => {
    await pushDay(2);
    await pushPoints([
      point({ postKey: 'p1', price: 700, lastAt: '2026-10-21T01:00:00Z' }),
      point({ postKey: 'p2', price: 720, lastAt: '2026-10-21T05:00:00Z' }),
    ]);
    const r = await rows();
    expect(r).toHaveLength(1);
    expect(Number(r[0]!.price)).toBe(720);
  });

  it('keeps unstated details null and dedupes them', async () => {
    await pushDay(2);
    await pushPoints([
      point({ postKey: 'p1', speed: null, rank: null }),
      point({ postKey: 'p2', speed: null, rank: null, lastAt: '2026-10-21T04:00:00Z' }),
    ]);
    const r = await rows();
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ speed: null, rank: null });
  });

  it('back-fills a stored day once', async () => {
    const sql = getTestDb();
    await pushDay(1);
    await pushPoints([point()]);
    await sql`DELETE FROM wechat_ram_quotes`;
    await sql`UPDATE wechat_market_days SET ram_rules = NULL`;
    expect(await buildStaleRamDays(sql)).toBe(1);
    expect(await rows()).toHaveLength(1);
    expect(await rulesOf()).toBe(WECHAT_RAM_RULES);
    expect(await buildStaleRamDays(sql)).toBe(0);
  });

  it('leaves a half-pushed day alone', async () => {
    await pushDay(2);
    await pushPoints([point()]);
    expect(await buildStaleRamDays(getTestDb())).toBe(0);
    expect(await rulesOf()).toBeNull();
  });

  it('builds a day that has no points to come', async () => {
    await pushDay(0);
    expect(await buildStaleRamDays(getTestDb())).toBe(1);
    expect(await rulesOf()).toBe(WECHAT_RAM_RULES);
  });

  describe('when building fails', () => {
    const breakBuild = () => getTestDb().unsafe(`
      CREATE FUNCTION wechat_ram_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'ram build broke'; END $$;
      CREATE TRIGGER wechat_ram_test_fail BEFORE INSERT ON wechat_ram_quotes FOR EACH ROW EXECUTE FUNCTION wechat_ram_test_fail();
    `);
    const fixBuild = () => getTestDb().unsafe(`
      DROP TRIGGER IF EXISTS wechat_ram_test_fail ON wechat_ram_quotes; DROP FUNCTION IF EXISTS wechat_ram_test_fail();
    `);
    afterEach(async () => { vi.restoreAllMocks(); await fixBuild(); });

    it('fails the push, rolls the batch back, and a retry builds the day', async () => {
      await pushDay(1);
      await breakBuild();
      const failed = await pushPoints([point()]);
      expect(failed.status).toBe(500);
      const [day] = await getTestDb()<{ stored: number; points: number }[]>`
        SELECT stored_points AS stored, (SELECT COUNT(*)::int FROM wechat_market_points) AS points
          FROM wechat_market_days WHERE report_date = ${STORED}`;
      expect(day).toEqual({ stored: 0, points: 0 });
      await fixBuild();
      const retried = await pushPoints([point()]);
      expect(retried.status).toBe(200);
      expect(await rows()).toHaveLength(1);
      expect(await rulesOf()).toBe(WECHAT_RAM_RULES);
    });

    it('logs the date, message and stack when the back-fill skips a day', async () => {
      await pushDay(1);
      await pushPoints([point()]);
      await getTestDb()`UPDATE wechat_market_days SET ram_rules = NULL`;
      await breakBuild();
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(await buildStaleRamDays(getTestDb())).toBe(0);
      const line = JSON.parse(String(spy.mock.calls[0]![0]));
      expect(line).toMatchObject({ message: 'wechat ram day build failed', date: STORED });
      expect(line.error).toContain('ram build broke');
      expect(line.stack).toContain('ram build broke');
    });
  });
});
