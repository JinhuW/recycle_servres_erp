import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WechatDayPush, WechatPoint, WechatRamPopular } from '@recycle-erp/shared';
import { WECHAT_RAM_RULES } from '@recycle-erp/shared';
import { createOAuthClient } from '../src/oauth/clients';
import { generateSigningKey, signAccessToken } from '../src/oauth/tokens';
import { buildStaleRamDays } from '../src/lib/wechatRam';
import { api } from './helpers/app';
import { ALEX, MARCUS, loginAs } from './helpers/auth';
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

describe('WeChat popular RAM', () => {
  type Q = {
    sender: string; side?: 'buy' | 'sell'; ddr?: 'DDR4' | 'DDR5' | null; brand?: string | null; cap?: number; code: string;
    speed?: number | null; rank?: string | null; form?: 'server' | 'pc' | null; bucket?: string | null; usable?: boolean;
    price?: number | null; at?: string;
  };
  let token: string;

  beforeEach(async () => {
    await resetDb();
    token = (await loginAs(ALEX)).token;
  });

  // The default quote is a full DDR5 spec so a test names only what it varies.
  async function seed(date: string, quotes: Q[], opts: { rules?: number | null; stored?: number } = {}) {
    const sql = getTestDb();
    const rules = opts.rules === undefined ? WECHAT_RAM_RULES : opts.rules;
    await sql`
      INSERT INTO wechat_market_days (report_date, window_start, window_end, messages, groups_total, groups_active,
        candidates, posts, buy_posts, sell_posts, buyers, sellers, point_count, stored_points, ram_rules)
      VALUES (${date}, ${date + 'T00:00:00Z'}, ${date + 'T23:59:59Z'}, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2,
        ${opts.stored ?? 2}, ${rules})
      ON CONFLICT (report_date) DO NOTHING
    `;
    const rows = quotes.map((q) => ({
      report_date: date, sender_id: q.sender, side: q.side ?? 'buy',
      ddr: q.ddr === undefined ? 'DDR5' : q.ddr, brand: q.brand === undefined ? 'Samsung' : q.brand,
      capacity_gb: q.cap ?? 64, code: q.code, speed: q.speed === undefined ? 5600 : q.speed,
      rank: q.rank === undefined ? '2Rx4' : q.rank, form: q.form === undefined ? 'server' : q.form,
      bucket: q.bucket === undefined ? 'RMB' : q.bucket, usable: q.usable ?? true,
      price: q.price === undefined ? 700 : q.price, last_at: q.at ?? `${date}T03:00:00Z`,
    }));
    if (rows.length) {
      await sql`
        INSERT INTO wechat_ram_quotes (report_date, sender_id, side, ddr, brand, capacity_gb, code, speed, rank, form,
                                       bucket, usable, price, last_at)
        SELECT r.report_date::date, r.sender_id, r.side, r.ddr, r.brand, r.capacity_gb, r.code, r.speed, r.rank, r.form,
               r.bucket, r.usable, r.price, r.last_at
          FROM jsonb_to_recordset(${sql.json(rows as never)}::jsonb)
            AS r(report_date text, sender_id text, side text, ddr text, brand text, capacity_gb int, code text,
                 speed int, rank text, form text, bucket text, usable boolean, price numeric, last_at timestamptz)
      `;
    }
  }

  const D = '2026-10-20';
  const popular = async (ddr = 'DDR5', date = D, t = token) =>
    api<WechatRamPopular>('GET', `/api/wechat-market/days/${date}/popular?ddr=${ddr}`, { token: t });
  const wordsOf = async (ddr = 'DDR5') => (await popular(ddr)).body.words;

  it('counts a trader once, on both sides', async () => {
    await seed(D, [
      { sender: 'wxid_a', code: 'DM0', price: 700 }, { sender: 'wxid_a', code: 'DM0', price: 710, usable: false },
      { sender: 'wxid_a', code: 'DM0', price: 720, bucket: 'USD' },
      { sender: 'wxid_a', side: 'sell', code: 'DM0', price: 900 },
      { sender: 'wxid_b', code: 'DM0', price: 720 },
    ]);
    const [w, ...rest] = await wordsOf();
    expect(rest).toHaveLength(0);
    expect(w).toMatchObject({ traders: 2, buyers: 2, sellers: 1, detail: 'full', brand: 'Samsung', speed: 5600 });
  });

  it('splits one code by speed and by rank', async () => {
    await seed(D, [
      { sender: 'a', code: 'AFR', speed: 2400, ddr: 'DDR4', price: 680 },
      { sender: 'b', code: 'AFR', speed: 2666, ddr: 'DDR4', price: 750 },
      { sender: 'c', code: 'AFR', speed: 2666, ddr: 'DDR4', rank: '1Rx4', price: 500 },
    ]);
    const words = await wordsOf('DDR4');
    expect(words.map((w) => [w.speed, w.rank, w.bid?.median]).sort()).toEqual([
      [2400, '2Rx4', 680], [2666, '1Rx4', 500], [2666, '2Rx4', 750],
    ]);
  });

  it('keeps CB1 Samsung DDR4 and CXMT DDR5 apart', async () => {
    await seed(D, [
      { sender: 'a', code: 'CB1', ddr: 'DDR4', brand: 'Samsung', speed: 2666 },
      { sender: 'b', code: 'CB1', ddr: 'DDR5', brand: 'CXMT' },
    ]);
    const d4 = await wordsOf('DDR4');
    const d5 = await wordsOf('DDR5');
    expect(d4.map((w) => w.brand)).toEqual(['Samsung']);
    expect(d5.map((w) => w.brand)).toEqual(['CXMT']);
  });

  it('brands each code of a two-maker post', async () => {
    const facts: Q[] = ['t1', 't2', 't3'].flatMap((t) => [
      { sender: t, code: 'EB2', brand: 'SK Hynix' }, { sender: t, code: 'PB0', brand: 'Samsung' },
    ]);
    // The "SK/三星" post names both makers, so neither code carries a brand of its own.
    await seed(D, [...facts, { sender: 'two', code: 'EB2', brand: null }, { sender: 'two', code: 'PB0', brand: null }]);
    const words = await wordsOf();
    expect(words.map((w) => [w.code, w.brand, w.traders]).sort()).toEqual([
      ['EB2', 'SK Hynix', 4], ['PB0', 'Samsung', 4],
    ]);
  });

  it('shows a post without speed as a partial word, unpriced', async () => {
    await seed(D, [
      { sender: 'a', code: 'DM0', speed: 2400, ddr: 'DDR4' }, { sender: 'b', code: 'DM0', speed: 2666, ddr: 'DDR4' },
      { sender: 'c', code: 'DM0', speed: 2400, ddr: 'DDR4' }, { sender: 'd', code: 'DM0', speed: 2666, ddr: 'DDR4' },
      { sender: 'e', code: 'DM0', speed: null, ddr: 'DDR4', price: 650 },
    ]);
    const words = await wordsOf('DDR4');
    const unstated = words.filter((w) => w.detail === 'partial');
    expect(unstated).toHaveLength(1);
    expect(unstated[0]).toMatchObject({ speed: null, rank: null, form: null, bid: null, ask: null, traders: 1 });
    expect(unstated[0]!.key).not.toBe(words.find((w) => w.detail === 'full')!.key);
    expect(words.filter((w) => w.detail === 'full')).toHaveLength(2);
  });

  it('keeps a module missing only server or PC as its own priced group', async () => {
    // Two facts each way, so the missing form is never filled in.
    await seed(D, [
      { sender: 's1', code: 'WFL', rank: '2Rx8', price: 500 }, { sender: 's2', code: 'WFL', rank: '2Rx8', price: 500 },
      { sender: 'p1', code: 'WFL', rank: '2Rx8', form: 'pc', price: 400 }, { sender: 'p2', code: 'WFL', rank: '2Rx8', form: 'pc', price: 400 },
      ...['n1', 'n2', 'n3'].map((sender): Q => ({ sender, code: 'WFL', rank: '2Rx8', form: null, price: 450 })),
      { sender: 'n4', side: 'sell', code: 'WFL', rank: '2Rx8', form: null, price: 480 },
      { sender: 'x', code: 'JJR', rank: null, form: null },
    ]);
    const { body } = await popular();
    expect(body.words.map((w) => [w.detail, w.form, w.traders]).sort()).toEqual([
      ['full', 'pc', 2], ['full', 'server', 2], ['noForm', null, 4], ['partial', null, 1],
    ]);
    const open = body.words.find((w) => w.detail === 'noForm')!;
    expect(open).toMatchObject({
      speed: 5600, rank: '2Rx8', bid: { bucket: 'RMB', median: 450, traders: 3 }, ask: { bucket: 'RMB', median: 480, traders: 1 },
    });
    expect(new Set(body.words.map((w) => w.key)).size).toBe(4);
    expect(body.coverage).toEqual({ groups: 3, priced: 1 });
  });

  it('fills a missing detail the code is known by, and counts unplaced traders once', async () => {
    const facts: Q[] = ['t1', 't2', 't3'].map((t) => ({ sender: t, code: 'DM0' }));
    await seed('2026-10-18', facts);
    await seed(D, [
      { sender: 'x', code: 'DM0', ddr: null, speed: null, rank: null, form: null, brand: null },
      { sender: 'y', code: 'ZZ9', ddr: null }, { sender: 'y', code: 'ZZ8', ddr: null, side: 'sell' },
    ]);
    const { body } = await popular();
    expect(body.words).toHaveLength(1);
    // The three who stated it are in the 30 days too.
    expect(body.words[0]).toMatchObject({ code: 'DM0', detail: 'full', traders: 4, brand: 'Samsung' });
    expect(body.unplaced).toBe(1);
    expect((await popular('DDR4')).body.unplaced).toBe(1);
  });

  it('does not fill from two traders who each stated two ranks', async () => {
    await seed('2026-10-18', ['t1', 't2'].flatMap((t) => [
      { sender: t, code: 'DM0' }, { sender: t, code: 'DM0', rank: '1Rx4' },
    ]));
    await seed(D, [{ sender: 'x', code: 'DM0', ddr: null, brand: null, speed: null, rank: null, form: null }]);
    const { body } = await popular();
    expect(body.words.map((w) => [w.rank, w.traders]).sort()).toEqual([['1Rx4', 2], ['2Rx4', 2]]);
    expect(body.unplaced).toBe(1);
  });

  it('never mixes price buckets', async () => {
    await seed(D, [
      { sender: 'a', code: 'DM0', price: 700 }, { sender: 'b', code: 'DM0', price: 720 },
      { sender: 'c', code: 'DM0', price: 95, bucket: 'USD' },
    ]);
    const [w] = await wordsOf();
    expect(w!.bid).toEqual({ bucket: 'RMB', median: 710, traders: 2 });
    expect(w!.traders).toBe(3);
  });

  it('drops a price far off the median and takes the newest price per trader', async () => {
    await seed(D, [
      { sender: 'a', code: 'DM0', price: 700 }, { sender: 'b', code: 'DM0', price: 720 },
      { sender: 'c', code: 'DM0', price: 710 }, { sender: 'd', code: 'DM0', price: 7000 },
      { sender: 'a', code: 'DM0', price: 100, bucket: 'RMB未税', at: '2026-10-20T09:00:00Z' },
    ]);
    const [w] = await wordsOf();
    expect(w!.bid).toEqual({ bucket: 'RMB', median: 710, traders: 3 });
  });

  it('counts groups with three priced bidders in seven days', async () => {
    const bidders = (days: string[]) => days.map((d, i) => ({ d, q: { sender: `b${i}`, code: 'DM0' } }));
    for (const { d, q } of bidders(['2026-10-20', '2026-10-18', '2026-10-15'])) await seed(d, [q]);
    expect((await popular()).body.coverage).toEqual({ groups: 1, priced: 1 });

    await resetDb();
    token = (await loginAs(ALEX)).token;
    for (const { d, q } of bidders(['2026-10-20', '2026-10-18', '2026-10-13'])) await seed(d, [q]);
    expect((await popular()).body.coverage).toEqual({ groups: 1, priced: 0 });
  });

  it('counts the 30 days to the date, each trader once', async () => {
    await seed(D, [{ sender: 'a', code: 'DM0' }, { sender: 'b', code: 'DM0' }]);
    await seed('2026-10-01', [{ sender: 'a', code: 'DM0' }, { sender: 'c', side: 'sell', code: 'DM0' }]);
    await seed('2026-09-21', [{ sender: 'd', code: 'DM0' }]);
    await seed('2026-09-20', [{ sender: 'e', code: 'DM0' }]);
    const { body } = await popular();
    expect(body).toMatchObject({ from: '2026-09-21', date: D });
    expect(body.words).toHaveLength(1);
    expect(body.words[0]).toMatchObject({ traders: 4, buyers: 3, sellers: 1 });
    const daily = body.words[0]!.daily;
    expect(daily).toHaveLength(30);
    expect([daily[0], daily[10], daily[29]]).toEqual([1, 2, 2]);
    // A day with no report is not a day nobody posted.
    expect(daily[1]).toBeNull();
  });

  it('leaves days not built under the current rules out of the window', async () => {
    await seed(D, [{ sender: 'a', code: 'DM0' }]);
    await seed('2026-10-19', [{ sender: 'b', code: 'DM0' }], { rules: null });
    const [w] = await wordsOf();
    expect(w).toMatchObject({ traders: 1 });
    expect(w!.daily[28]).toBeNull();
  });

  it('prices from the last 7 days only', async () => {
    await seed(D, [{ sender: 'a', code: 'DM0', price: 700 }]);
    await seed('2026-10-10', [{ sender: 'b', code: 'DM0', price: 500 }, { sender: 'c', side: 'sell', code: 'DM0', price: 900 }]);
    const [w] = await wordsOf();
    expect(w).toMatchObject({ traders: 3, bid: { median: 700, traders: 1 }, ask: null });
  });

  it('marks a module rising, falling or steady against the week before', async () => {
    const many = (code: string, n: number, tag: string): Q[] =>
      Array.from({ length: n }, (_, i) => ({ sender: `${tag}${i}`, code }));
    await seed(D, [...many('UP0', 5, 'u'), ...many('DN0', 1, 'd'), ...many('FL0', 3, 'f')]);
    await seed('2026-10-12', [...many('UP0', 2, 'x'), ...many('DN0', 4, 'y'), ...many('FL0', 3, 'z')]);
    const trend = Object.fromEntries((await wordsOf()).map((w) => [w.code, w.trend]));
    expect(trend).toEqual({ UP0: 'up', DN0: 'down', FL0: 'flat' });
  });

  it('answers ready false for a half-pushed day, 404 for none, 400 for ddr=DDR3', async () => {
    await seed(D, [{ sender: 'a', code: 'DM0' }], { stored: 1 });
    const half = await popular();
    expect(half.status).toBe(200);
    expect(half.body).toMatchObject({ ready: false, words: [], unplaced: 0, coverage: { groups: 0, priced: 0 } });
    await getTestDb()`UPDATE wechat_market_days SET stored_points = 2, ram_rules = NULL`;
    expect((await popular()).body.ready).toBe(false);
    expect((await popular('DDR5', '2026-10-19')).status).toBe(404);
    expect((await popular('DDR3')).status).toBe(400);
    expect((await popular('DDR5', 'nope')).status).toBe(400);
  });

  it('refuses a user without wechat.view', async () => {
    await seed(D, []);
    const { token: purchaser } = await loginAs(MARCUS);
    expect((await popular('DDR5', D, purchaser)).status).toBe(403);
  });
});
