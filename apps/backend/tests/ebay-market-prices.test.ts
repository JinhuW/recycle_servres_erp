import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { api, testEnv } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';
import { invalidateBrowseKeys } from '../src/ebay/appKeys';
import { refreshEbayPrices } from '../src/ebay/marketPrices';

// The Market's eBay price: Settings ▸ eBay's app keys, the refresh pass and the
// per-row lookup. eBay is never reached: fetch is stubbed to answer the token
// endpoint and the Browse search from a table keyed by the query.

const CLIENT_ID = 'RecycleS-erp-PRD-abc';
const SECRET = 'PRD-secret-9f3a'; // pragma: allowlist secret

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// The lookup only counts listings from the last 30 days, so dates are relative.
const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();

type Listing = { title: string; price: string; created: string; currency?: string; conditionId?: string };
let listings: Record<string, Listing[]> = {};
let searches: string[] = [];
let lastSearch: URLSearchParams | null = null;
let tokenOk = true;
let rateLimited = false;
// Queries eBay answers with this status instead of results.
let failing: Record<string, number> = {};

beforeEach(async () => {
  await resetDb();
  invalidateBrowseKeys();
  listings = {};
  searches = [];
  tokenOk = true;
  rateLimited = false;
  failing = {};
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === '/identity/v1/oauth2/token') {
      return tokenOk
        ? json({ access_token: 'APP-TOKEN', expires_in: 7200, token_type: 'Application Access Token' })
        : json({ error: 'invalid_client', error_description: 'client authentication failed' }, 401);
    }
    if (url.pathname === '/buy/browse/v1/item_summary/search') {
      if (rateLimited) return json({ errors: [{ errorId: 2001, message: 'Too many requests' }] }, 429);
      const q = url.searchParams.get('q') ?? '';
      searches.push(q);
      lastSearch = url.searchParams;
      if (failing[q]) return json({ errors: [{ errorId: 12001, message: 'eBay refused the search' }] }, failing[q]);
      return json({
        itemSummaries: (listings[q] ?? []).map((l, i) => ({
          itemId: `v1|${q}|${i}`,
          title: l.title,
          price: { value: l.price, currency: l.currency ?? 'USD' },
          itemWebUrl: `https://www.ebay.com/itm/${100 + i}`,
          itemCreationDate: l.created,
          conditionId: l.conditionId ?? '3000',
        })),
      });
    }
    throw new Error(`unexpected call ${url}`);
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

async function addPart(id: string, partNumber: string | null) {
  const db = getTestDb();
  await db`
    INSERT INTO ref_prices (id, category, part_number, label, target, low_price, high_price, avg_sell)
    VALUES (${id}, 'RAM', ${partNumber}, ${partNumber ?? 'blank'}, NULL, NULL, NULL, NULL)`;
}

async function saveKeys() {
  const { token } = await loginAs(ALEX);
  const r = await api('PUT', '/api/ebay/price-keys', { token, body: { clientId: CLIENT_ID, clientSecret: SECRET } });
  expect(r.status).toBe(200);
}

describe('Settings ▸ eBay price keys', () => {
  it('tests, seals and never returns the secret', async () => {
    const { token } = await loginAs(ALEX);
    const r = await api<Record<string, unknown>>('PUT', '/api/ebay/price-keys', {
      token, body: { clientId: CLIENT_ID, clientSecret: SECRET },
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'stored', clientId: CLIENT_ID, secretLast4: '9f3a' });
    expect(JSON.stringify(r.body)).not.toContain(SECRET);
    const [row] = await getTestDb()`SELECT client_secret_enc FROM ebay_app_keys`;
    expect(row.client_secret_enc).not.toContain(SECRET);
  });

  it('refuses keys eBay refuses, and a non-manager', async () => {
    tokenOk = false;
    const { token } = await loginAs(ALEX);
    const bad = await api<{ error: string }>('PUT', '/api/ebay/price-keys', {
      token, body: { clientId: CLIENT_ID, clientSecret: 'wrong' },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain('client authentication failed');
    expect(await getTestDb()`SELECT 1 FROM ebay_app_keys`).toHaveLength(0);

    const purchaser = await loginAs(MARCUS);
    expect((await api('GET', '/api/ebay/price-keys', { token: purchaser.token })).status).toBe(403);
  });
});

describe('refreshEbayPrices', () => {
  it('does nothing without keys', async () => {
    await addPart('rp-a', 'M393A4K40CB2-CTD');
    expect(await refreshEbayPrices(testEnv)).toMatchObject({ skipped: 'no_keys' });
    expect(searches).toEqual([]);
  });

  it('prices from the cheapest single-unit listing that names the part, and skips notes without a call', async () => {
    await getTestDb()`DELETE FROM ref_prices`;
    await saveKeys();
    await addPart('rp-a', 'M393A4K40CB2-CTD');
    await addPart('rp-b', 'MIXED_512GB_SATA_2.5');
    await addPart('rp-c', null);
    await addPart('rp-d', 'HMA81GU6CJR8N-XN N0 AD');
    await addPart('rp-e', 'KSM32RD4/32HDR');
    listings['M393A4K40CB2-CTD'] = [
      { title: 'Samsung 32GB 2Rx4 PC4-2666V M393A4K40CB2-CTD', price: '41.00', created: daysAgo(3) },
      { title: 'Lot of 10 Samsung M393A4K40CB2-CTD 32GB', price: '380.00', created: daysAgo(1) },
      { title: 'Samsung 32GB M393A4K40CB2CTD server memory', price: '38.50', created: daysAgo(20) },
      { title: 'Samsung 32GB M393A4K40CB2-CVF', price: '12.00', created: daysAgo(1) },
    ];
    // The full value finds nothing; its first word does.
    listings['HMA81GU6CJR8N-XN'] = [
      { title: 'SK Hynix 8GB HMA81GU6CJR8N-XN DDR4', price: '9.99', created: daysAgo(3) },
    ];

    const run = await refreshEbayPrices(testEnv);
    expect(run).toMatchObject({ checked: 5, priced: 2, noMatch: 1, notes: 2 });
    expect(searches).toEqual(expect.arrayContaining(['M393A4K40CB2-CTD', 'HMA81GU6CJR8N-XN N0 AD', 'HMA81GU6CJR8N-XN', 'KSM32RD4/32HDR']));
    expect(searches).not.toContain('MIXED_512GB_SATA_2.5');

    const rows = await getTestDb()<{ id: string; ebay_price: string | null; ebay_skip: string | null; ebay_item_title: string | null }[]>`
      SELECT id, ebay_price, ebay_skip, ebay_item_title FROM ref_prices WHERE id LIKE 'rp-%' ORDER BY id`;
    expect(rows).toEqual([
      { id: 'rp-a', ebay_price: '38.50', ebay_skip: null, ebay_item_title: 'Samsung 32GB M393A4K40CB2CTD server memory' },
      { id: 'rp-b', ebay_price: null, ebay_skip: 'note', ebay_item_title: null },
      { id: 'rp-c', ebay_price: null, ebay_skip: 'empty', ebay_item_title: null },
      { id: 'rp-d', ebay_price: '9.99', ebay_skip: null, ebay_item_title: 'SK Hynix 8GB HMA81GU6CJR8N-XN DDR4' },
      { id: 'rp-e', ebay_price: null, ebay_skip: 'no_match', ebay_item_title: null },
    ]);

    // Checked rows wait a day.
    searches = [];
    expect(await refreshEbayPrices(testEnv)).toMatchObject({ checked: 0 });
  });

  it('counts only working listings put up in the last 30 days', async () => {
    await getTestDb()`DELETE FROM ref_prices`;
    await saveKeys();
    await addPart('rp-a', 'M393A4K40CB2-CTD');
    await addPart('rp-b', 'KSM32RD4/32HDR');
    listings['M393A4K40CB2-CTD'] = [
      { title: 'Samsung 32GB M393A4K40CB2-CTD untested', price: '5.00', created: daysAgo(2), conditionId: '7000' },
      { title: 'Samsung 32GB M393A4K40CB2-CTD', price: '20.00', created: daysAgo(31) },
      { title: 'Samsung 32GB M393A4K40CB2-CTD', price: '44.00', created: daysAgo(1) },
      { title: 'Samsung 32GB M393A4K40CB2-CTD', price: '39.00', created: daysAgo(29) },
    ];
    listings['KSM32RD4/32HDR'] = [
      { title: 'Kingston KSM32RD4/32HDR 32GB', price: '50.00', created: daysAgo(45) },
    ];

    expect(await refreshEbayPrices(testEnv)).toMatchObject({ checked: 2, priced: 1, noMatch: 1 });
    const rows = await getTestDb()<{ id: string; ebay_price: string | null; ebay_skip: string | null }[]>`
      SELECT id, ebay_price, ebay_skip FROM ref_prices ORDER BY id`;
    expect(rows).toEqual([
      { id: 'rp-a', ebay_price: '39.00', ebay_skip: null },
      { id: 'rp-b', ebay_price: null, ebay_skip: 'no_match' },
    ]);
    expect(lastSearch?.get('sort')).toBe('price');
    expect(lastSearch?.get('filter')).toMatch(/itemStartDate:\[\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\.\.\]/);
  });

  it('on a rate limit puts back the rows it did not reach', async () => {
    await saveKeys();
    await addPart('rp-a', 'M393A4K40CB2-CTD');
    rateLimited = true;
    const run = await refreshEbayPrices(testEnv);
    expect(run.stoppedBy).toBe('rate_limited');
    const [row] = await getTestDb()`SELECT ebay_checked_at FROM ref_prices WHERE id = 'rp-a'`;
    expect(row.ebay_checked_at).toBeNull();
  });

  it('a search eBay refuses leaves that row checked and the run goes on', async () => {
    await getTestDb()`DELETE FROM ref_prices`;
    await saveKeys();
    await addPart('rp-0', 'ZZBAD12345X');
    await addPart('rp-a', 'M393A4K40CB2-CTD');
    await addPart('rp-b', '5950X');
    failing['ZZBAD12345X'] = 400;
    listings['M393A4K40CB2-CTD'] = [
      { title: 'Samsung 32GB M393A4K40CB2-CTD', price: '40.00', created: daysAgo(3) },
    ];
    listings['5950X'] = [{ title: 'AMD Ryzen 9 5950X 16-Core Processor', price: '299.00', created: daysAgo(3) }];

    const run = await refreshEbayPrices(testEnv);
    expect(run).toMatchObject({ checked: 3, priced: 2, refused: 1 });
    expect(run.stoppedBy).toBeUndefined();
    const rows = await getTestDb()<{ id: string; ebay_price: string | null; ebay_checked_at: Date | null }[]>`
      SELECT id, ebay_price, ebay_checked_at FROM ref_prices WHERE id LIKE 'rp-%' ORDER BY id`;
    expect(rows.map(r => [r.id, r.ebay_price])).toEqual([['rp-0', null], ['rp-a', '40.00'], ['rp-b', '299.00']]);
    expect(rows.every(r => r.ebay_checked_at !== null)).toBe(true);
  });

  it('a row eBay fails on as a whole keeps its stamp, so it can’t hold up the rest', async () => {
    await getTestDb()`DELETE FROM ref_prices`;
    await saveKeys();
    await addPart('rp-0', 'ZZBAD12345X');
    await addPart('rp-a', 'M393A4K40CB2-CTD');
    failing['ZZBAD12345X'] = 500;
    listings['M393A4K40CB2-CTD'] = [
      { title: 'Samsung 32GB M393A4K40CB2-CTD', price: '40.00', created: daysAgo(3) },
    ];

    const first = await refreshEbayPrices(testEnv);
    expect(first).toMatchObject({ checked: 0 });
    expect(first.stoppedBy).toBeDefined();
    const stamp = async (id: string) =>
      (await getTestDb()<{ ebay_checked_at: Date | null }[]>`SELECT ebay_checked_at FROM ref_prices WHERE id = ${id}`)[0].ebay_checked_at;
    expect(await stamp('rp-0')).not.toBeNull();
    expect(await stamp('rp-a')).toBeNull();

    expect(await refreshEbayPrices(testEnv)).toMatchObject({ checked: 1, priced: 1 });
  });
});

describe('POST /api/market/:id/ebay-refresh', () => {
  it('keeps the row’s internal sales in the reply', async () => {
    await saveKeys();
    await addPart('rp-a', 'M393A4K40CB2-CTD');
    listings['M393A4K40CB2-CTD'] = [
      { title: 'Samsung M393A4K40CB2-CTD 32GB', price: '40.00', created: daysAgo(3) },
    ];
    const { token: purchaser } = await loginAs(MARCUS);
    const po = await api('POST', '/api/orders', {
      token: purchaser,
      body: {
        category: 'RAM', warehouseId: 'WH-LA1',
        lines: [
          { category: 'RAM', partNumber: 'M393A4K40CB2-CTD', condition: 'New', qty: 1, unitCost: 10, sellPrice: 30 },
          { category: 'RAM', partNumber: 'M393A4K40CB2CTD', condition: 'New', qty: 1, unitCost: 12, sellPrice: 50 },
        ],
      },
    });
    expect(po.status).toBe(201);
    const { token } = await loginAs(ALEX);
    const r = await api<{ internalSales: { avgPrice: number | null; samples: number } }>(
      'POST', '/api/market/rp-a/ebay-refresh', { token, body: {} });
    expect(r.status).toBe(200);
    expect(r.body.internalSales.samples).toBe(2);
    expect(r.body.internalSales.avgPrice).toBeCloseTo(40, 5);
  });

  it('looks one part up and returns the row with its eBay price', async () => {
    await saveKeys();
    await addPart('rp-a', 'M393A4K40CB2-CTD');
    listings['M393A4K40CB2-CTD'] = [
      { title: 'Samsung M393A4K40CB2-CTD 32GB', price: '40.00', created: daysAgo(3) },
    ];
    const { token } = await loginAs(ALEX);
    const r = await api<{ ebay: { price: number; url: string } }>('POST', '/api/market/rp-a/ebay-refresh', { token, body: {} });
    expect(r.status).toBe(200);
    expect(r.body.ebay).toMatchObject({ price: 40, url: 'https://www.ebay.com/itm/100' });

    const list = await api<{ items: { id: string; ebay: { price: number | null } }[] }>(
      'GET', '/api/market?sort=ebay-high', { token });
    expect(list.body.items[0]).toMatchObject({ id: 'rp-a', ebay: { price: 40 } });

    const purchaser = await loginAs(MARCUS);
    expect((await api('POST', '/api/market/rp-a/ebay-refresh', { token: purchaser.token, body: {} })).status).toBe(403);
  });
});
