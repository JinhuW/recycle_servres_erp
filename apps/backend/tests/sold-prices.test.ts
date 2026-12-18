import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ebayTitleIsDamaged, ebayTitleUnits } from '@recycle-erp/shared';
import { resetDb, getTestDb } from './helpers/db';
import { api, testEnv } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';
import { refreshSoldPrices } from '../src/ebay/soldPrices';

// The Market's eBay sold price. CompSniper is never reached: fetch is stubbed
// to answer the quota and the sold search from a table keyed by the query.

const KEY = 'cs_test_0123456789ab9f3a'; // pragma: allowlist secret
const PN = 'M393A4K40CB2-CTD';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);

type Sale = {
  title: string; price: string; ago?: number; currency?: string; conditionId?: number;
  offer?: boolean; offerPrice?: string | null;
};
let sales: Record<string, Sale[][]> = {};
let failing: Record<string, number> = {};
let searches: URLSearchParams[] = [];
let quota = 10_000;
let available = 10_000;
let keyOk = true;

beforeEach(async () => {
  await resetDb();
  await getTestDb()`DELETE FROM ref_prices`;
  sales = {}; failing = {}; searches = []; quota = 10_000; available = 10_000; keyOk = true;
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    expect(url.origin).toBe('https://api.compsniper.com');
    if (!keyOk) return json({ code: 'unauthorized', error: 'Invalid API key' }, 401);
    if (url.pathname === '/v1/account/usage') {
      return json({ plan: 'growth', quota, used: quota - available, totalAvailable: available, periodEnd: null });
    }
    const q = url.searchParams.get('keyword') ?? '';
    searches.push(url.searchParams);
    if (failing[q]) return json({ code: failing[q] === 429 ? 'quota_exceeded' : 'upstream_blocked', error: 'no' }, failing[q]);
    const pages = sales[q] ?? [[]];
    const page = Number(url.searchParams.get('page'));
    return json({
      hasNextPage: page < pages.length,
      items: (pages[page - 1] ?? []).map((s, i) => ({
        itemId: String(page * 100 + i), title: s.title, soldPrice: s.price, soldCurrency: s.currency ?? 'USD',
        endedAt: day(s.ago ?? 5), condition: 'Pre-Owned', conditionId: s.conditionId ?? 3000,
        bestOfferAccepted: s.offer ?? null, acceptedOfferPrice: s.offerPrice ?? null,
      })),
    });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

async function addPart(id: string, partNumber: string | null, lastPriceAt: string | null = null) {
  await getTestDb()`
    INSERT INTO ref_prices (id, category, part_number, label, last_price, last_price_at)
    VALUES (${id}, 'RAM', ${partNumber}, ${partNumber ?? 'blank'}, 100, ${lastPriceAt})`;
}
async function saveKey() {
  const { token } = await loginAs(ALEX);
  const r = await api<Record<string, unknown>>('PUT', '/api/ebay/sold-price-key', { token, body: { apiKey: KEY } });
  expect(r.status).toBe(200);
  return r.body;
}
const row = async (id: string) => (await getTestDb()`
  SELECT ebay_sold_price::float AS price, ebay_sold_total::float AS total, ebay_sold_qty AS qty,
         ebay_sold_url AS url, ebay_sold_title AS title, ebay_sold_skip AS skip, ebay_sold_checked_at AS checked,
         last_price::float AS last_price
  FROM ref_prices WHERE id = ${id}`)[0];

describe('units in a sold title', () => {
  it.each([
    ['Samsung 32GB 2Rx4 PC4-2666V M393A4K40BB2-CTD7Q', 1],
    ['HYNIX 64GB (1*64GB) 2RX4 HMAA8GR7MJR4N-WM', 1],
    ['Samsung 64GB (2x32GB) DDR4 M393A4K40BB1-CRC0Q', 2],
    ['LOT OF 8- SK HYNIX 32GB HMA84GR7MFR4N-UH', 8],
    ['Lot (3) 16GB DDR4 2Rx8 M393A2K43BB1-CTD7Q', 3],
    ['(12) SK Hynix Server Memory 32GB (1x32GB) HMA84GR7CJR4N-VK', 12],
    ['4 x Samsung 16GB 64gb total M393A2G40DB0-CPB0Q', 4],
    ['64GB KIT SK HYNIX HMA84GR7CJR4N-VK 32GBX2', 2],
    ['Lot of 7 Toshiba 256GB NVMe KXG60ZNV256G PCIe Gen3 x4 Tested', 7],
    ['Toshiba 256GB NVMe KXG60ZNV256G PCIe Gen 3.0 x4', 1],
    ['Intel S4610 960GB 2.5 Drive SSDSC2KG960G8R', 1],
    ['Samsung 16GB DDR 4 modules M393A2K40BB1-CRC', null],
    ['Hynix HMA84GR7AFR4N-VK 128GB 32GBX4', null],
    ['Samsung 32GB M393A4K40BB2-CTD6Y RDIMM (QTY)', null],
    ['Intel Core i7-6700 19 Each - Lot of 19', null],
    ['Lot of 2 KXG60ZNV256G & Micron 2300', null],
    ['Lot 15) Mixed Samsung/Micron M393A2G40DB0-CPB', null],
    ['Lot of 4 64GB kits (2x32GB) M393A4K40BB2', null],
  ])('%s → %s', (title, units) => { expect(ebayTitleUnits(title)).toBe(units); });

  it('spots damage in the title', () => {
    for (const t of ['32GB RAM DIMM Damage', 'M393 x1Cap Missing', 'RAM (Non-Working)', 'CPU Untested']) {
      expect(ebayTitleIsDamaged(t)).toBe(true);
    }
    expect(ebayTitleIsDamaged('Samsung 32GB M393A4K40BB2-CTD Tested Working Pull')).toBe(false);
  });
});

describe('Settings ▸ eBay sold-price key', () => {
  it('tests, seals and never returns the key', async () => {
    const body = await saveKey();
    expect(body).toMatchObject({ saved: true, last4: '9f3a', usage: { quota: 10_000 } });
    expect(JSON.stringify(body)).not.toContain(KEY);
    const [stored] = await getTestDb()`SELECT api_key_enc FROM sold_price_keys`;
    expect(stored.api_key_enc).not.toContain(KEY);

    const { token } = await loginAs(ALEX);
    const gone = await api<{ saved: boolean }>('DELETE', '/api/ebay/sold-price-key', { token });
    expect(gone.body.saved).toBe(false);
  });

  it('refuses a key CompSniper refuses, and a member without settings access', async () => {
    keyOk = false;
    const { token } = await loginAs(ALEX);
    expect((await api('PUT', '/api/ebay/sold-price-key', { token, body: { apiKey: KEY } })).status).toBe(400);
    expect(await getTestDb()`SELECT 1 FROM sold_price_keys`).toHaveLength(0);
    const purchaser = await loginAs(MARCUS);
    expect((await api('GET', '/api/ebay/sold-price-key', { token: purchaser.token })).status).toBe(403);
  });
});

describe('refreshSoldPrices', () => {
  it('does nothing without a key or without searches left', async () => {
    await addPart('a', PN);
    expect(await refreshSoldPrices(testEnv)).toMatchObject({ skipped: 'no_key' });
    await saveKey();
    available = 0;
    expect(await refreshSoldPrices(testEnv)).toMatchObject({ skipped: 'no_quota' });
    expect(searches).toHaveLength(0);
  });

  it('takes the lowest price per unit among usable sales, and leaves last price alone', async () => {
    await saveKey();
    await addPart('a', PN);
    sales[PN] = [[
      { title: `Samsung 32GB ${PN}`, price: '60.00' },
      { title: `Lot of 4 Samsung 32GB ${PN}`, price: '190.00' },
      { title: `Samsung 32GB ${PN} (QTY)`, price: '50.00' },
      { title: `Samsung 32GB ${PN} DIMM Damage`, price: '10.00' },
      { title: `Samsung 32GB ${PN}`, price: '9.00', conditionId: 7000 },
      { title: `Samsung 32GB ${PN}`, price: '8.00', currency: 'CAD' },
      { title: `Samsung 32GB ${PN}`, price: '7.00', ago: 40 },
      { title: 'Samsung 32GB M393A4K40CB2-CVF', price: '6.00' },
      // What the buyer paid is hidden; then known.
      { title: `Samsung 32GB ${PN}`, price: '5.00', offer: true },
      { title: `Samsung 32GB ${PN}`, price: '99.00', offer: true, offerPrice: '52.00' },
    ]];
    expect(await refreshSoldPrices(testEnv)).toMatchObject({ checked: 1, priced: 1 });
    expect(await row('a')).toMatchObject({
      price: 47.5, total: 190, qty: 4, url: 'https://www.ebay.com/itm/101', skip: null, last_price: 100,
    });
    expect(Object.fromEntries(searches[0])).toMatchObject({ keyword: PN, soldAfter: day(30), relevance: 'false', bestOfferPrice: 'true' });

    const { token } = await loginAs(ALEX);
    const list = () => api<{ items: { id: string; maxBuy: number; ebaySold: Record<string, unknown> }[] }>('GET', '/api/market?sort=ebaysold-low', { token });
    expect((await list()).body.items[0]).toMatchObject({ maxBuy: 70, ebaySold: { price: 47.5, qty: 4, total: 190, soldOn: day(5) } });

    // The sale ages out of the window before the part is looked up again.
    await getTestDb()`UPDATE ref_prices SET ebay_sold_at = CURRENT_DATE - 31`;
    expect((await list()).body.items[0].ebaySold).toMatchObject({ price: null, url: null, skip: 'no_match' });
  });

  it('reads a second page only when the first does not reach back 30 days', async () => {
    await saveKey();
    await addPart('a', PN);
    sales[PN] = [[{ title: PN, price: '60', ago: 3 }], [{ title: PN, price: '40', ago: 20 }], [{ title: PN, price: '1', ago: 25 }]];
    await refreshSoldPrices(testEnv);
    expect(searches).toHaveLength(2);
    expect((await row('a')).price).toBe(40);

    searches = [];
    await addPart('b', 'KSM32RD4/32HDR');
    sales['KSM32RD4/32HDR'] = [[{ title: 'KSM32RD4/32HDR', price: '60', ago: 29 }], [{ title: 'KSM32RD4/32HDR', price: '40' }]];
    await refreshSoldPrices(testEnv);
    expect(searches).toHaveLength(1);
  });

  it('spends no search on notes, and searches a part with a revision once by its base', async () => {
    await saveKey();
    await addPart('a', 'MIXED_512GB_SATA_2.5');
    await addPart('b', null);
    await addPart('c', 'HMA81GU6CJR8N-XN N0 AD');
    expect(await refreshSoldPrices(testEnv)).toMatchObject({ checked: 3, notes: 2, noMatch: 1 });
    expect(searches.map((s) => s.get('keyword'))).toEqual(['HMA81GU6CJR8N-XN']);
    expect((await row('a')).skip).toBe('note');
  });

  it('looks up recently priced parts first and waits longer on a small plan', async () => {
    await saveKey();
    await addPart('a-old', 'AAA111-AAA');
    await addPart('b-new', 'BBB222-BBB', new Date().toISOString());
    await refreshSoldPrices(testEnv, { batch: 1 });
    expect(searches.map((s) => s.get('keyword'))).toEqual(['BBB222-BBB']);

    await getTestDb()`UPDATE ref_prices SET ebay_sold_checked_at = NOW() - INTERVAL '8 days'`;
    quota = 4;
    expect(await refreshSoldPrices(testEnv)).toMatchObject({ checked: 0, recheckDays: 15 });
    quota = 10_000;
    expect(await refreshSoldPrices(testEnv)).toMatchObject({ checked: 2, recheckDays: 7 });
  });

  it('puts back unreached parts when the searches run out', async () => {
    await saveKey();
    await addPart('a', PN);
    failing[PN] = 429;
    expect(await refreshSoldPrices(testEnv)).toMatchObject({ checked: 0, stoppedBy: 'quota_exceeded' });
    expect((await row('a')).checked).toBeNull();
  });

  it('skips past one failed search, and stops after three in a row', async () => {
    await saveKey();
    const pns = ['AAA111-AAA', 'BBB222-BBB', 'CCC333-CCC', 'DDD444-DDD'];
    for (const [i, pn] of pns.entries()) await addPart(`p${i}`, pn);
    failing[pns[0]] = 502;
    expect(await refreshSoldPrices(testEnv)).toMatchObject({ failed: 1, checked: 3 });
    // Tried again in a day, not in a week.
    await getTestDb()`UPDATE ref_prices SET ebay_sold_checked_at = ebay_sold_checked_at - INTERVAL '25 hours'`;
    failing = {};
    expect(await refreshSoldPrices(testEnv)).toMatchObject({ checked: 1 });

    await getTestDb()`UPDATE ref_prices SET ebay_sold_checked_at = NULL`;
    failing = Object.fromEntries(pns.map((p) => [p, 502]));
    expect(await refreshSoldPrices(testEnv)).toMatchObject({ failed: 3, stoppedBy: 'upstream_blocked' });
    expect((await row('p3')).checked).toBeNull();
  });
});
