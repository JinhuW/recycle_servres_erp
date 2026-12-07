import { describe, it, expect, beforeEach } from 'vitest';
import { NO_WAREHOUSE } from '@recycle-erp/shared';
import { getTestDb, resetDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';
import { freeSellableLine } from './helpers/inventory';
import { firstCustomerId, signOffAll } from './helpers/fixtures';

type Totals = {
  lots: number; units: number; pos: number; cost: number; sell: number;
  priced_cost: number; unpriced_units: number; uncosted_units: number; age_days: number;
  inbound_units: number; inbound_cost: number; sold_units: number; sold_cost: number;
};
type Group = {
  key: string; label: string; lots: number; units: number; cost: number; sell: number;
  priced_cost: number; unpriced_units: number; age_days: number;
};
type Lot = { id: string; label: string; order_id: string; units: number; unit_cost: number; cost: number; age_days: number };
type Data = {
  groupBy: string; totals: Totals; groups: Group[]; groupCount: number;
  ages: { key: string; lots: number; units: number; cost: number }[];
  topLots: Lot[];
  purchasers: { id: string; name: string }[];
};
type ListRow = { id: string; qty: number; unit_cost: number; category: string; user_id: string };

const cents = (n: number) => Math.round(n * 100);
const sum = <T>(rows: T[], f: (r: T) => number) => rows.reduce((s, r) => s + f(r), 0);

// Every lot the list shows for a query, all pages.
async function listAll(token: string, query = ''): Promise<ListRow[]> {
  const out: ListRow[] = [];
  let cursor: string | null = null;
  do {
    const qs = [query, 'limit=200', cursor ? `cursor=${encodeURIComponent(cursor)}` : ''].filter(Boolean).join('&');
    const res = await api<{ items: ListRow[]; nextCursor: string | null }>('GET', `/api/inventory?${qs}`, { token });
    expect(res.status).toBe(200);
    out.push(...res.body.items);
    cursor = res.body.nextCursor;
  } while (cursor);
  return out;
}

// The list's qty still holds units a shipped or unpaid sell order has sold, so
// the list's rows are this page's stock plus those units. That identity is
// what these check against, not seed counts.
describe('GET /api/inventory/data', () => {
  beforeEach(async () => { await resetDb(); });

  it('is manager-only', async () => {
    const { token } = await loginAs(MARCUS);
    expect((await api('GET', '/api/inventory/data', { token })).status).toBe(403);
  });

  it('totals the list\'s lots, less the units already sold', async () => {
    const { token } = await loginAs(ALEX);
    const rows = await listAll(token);
    expect(rows.length).toBeGreaterThan(0);
    const res = await api<Data>('GET', '/api/inventory/data', { token });
    expect(res.status).toBe(200);
    const { totals, groups, groupBy, groupCount, purchasers } = res.body;

    expect(groupBy).toBe('category');
    expect(totals.lots).toBeLessThanOrEqual(rows.length);
    expect(totals.units + totals.sold_units).toBe(sum(rows, r => r.qty));
    expect(cents(totals.cost) + cents(totals.sold_cost)).toBe(cents(sum(rows, r => r.qty * r.unit_cost)));
    expect(totals.cost).toBeGreaterThan(0);
    // The seed ships sell orders, so there is something to leave out.
    expect(totals.sold_units).toBeGreaterThan(0);
    expect(totals.inbound_cost).toBeLessThanOrEqual(totals.cost);

    // Every age bucket, and together they are the total.
    expect(res.body.ages.map(a => a.key)).toEqual(['0-30', '31-60', '61-90', '91-180', '181+']);
    expect(cents(sum(res.body.ages, a => a.cost))).toBe(cents(totals.cost));
    expect(sum(res.body.ages, a => a.units)).toBe(totals.units);

    // The lots holding the most money, largest first.
    const top = res.body.topLots;
    expect(top.length).toBeGreaterThan(0);
    expect(top.length).toBeLessThanOrEqual(8);
    expect(top.map(l => l.cost)).toEqual([...top.map(l => l.cost)].sort((a, b) => b - a));
    for (const l of top) expect(cents(l.cost)).toBe(cents(l.units * l.unit_cost));
    expect(totals.priced_cost).toBeLessThanOrEqual(totals.cost);

    expect(groupCount).toBe(groups.length);
    expect(sum(groups, g => g.lots)).toBe(totals.lots);
    expect(sum(groups, g => g.units)).toBe(totals.units);
    expect(cents(sum(groups, g => g.cost))).toBe(cents(totals.cost));
    expect(cents(sum(groups, g => g.sell))).toBe(cents(totals.sell));
    expect(sum(groups, g => g.unpriced_units)).toBe(totals.unpriced_units);
    // Largest cost first.
    expect(groups.map(g => g.cost)).toEqual([...groups.map(g => g.cost)].sort((a, b) => b - a));
    expect(purchasers.length).toBeGreaterThan(0);
  });

  it('breaks the same total down along every axis', async () => {
    const { token } = await loginAs(ALEX);
    const full = (await api<Data>('GET', '/api/inventory/data', { token })).body.totals;
    for (const axis of ['warehouse', 'status', 'brand', 'condition', 'purchaser', 'po']) {
      const res = await api<Data>('GET', `/api/inventory/data?groupBy=${axis}`, { token });
      expect(res.status, axis).toBe(200);
      expect(res.body.groupBy).toBe(axis);
      expect(res.body.totals).toEqual(full);
      // Uncapped at seed size, so the rows carry the whole total.
      expect(res.body.groupCount).toBe(res.body.groups.length);
      expect(cents(sum(res.body.groups, g => g.cost)), axis).toBe(cents(full.cost));
      expect(sum(res.body.groups, g => g.units), axis).toBe(full.units);
      expect(new Set(res.body.groups.map(g => g.key)).size, axis).toBe(res.body.groups.length);
    }
    // An axis nobody offers falls back to category rather than reaching SQL.
    const odd = await api<Data>('GET', '/api/inventory/data?groupBy=unit_cost', { token });
    expect(odd.status).toBe(200);
    expect(odd.body.groupBy).toBe('category');
  });

  it('follows the list filters and the purchaser filter', async () => {
    const { token } = await loginAs(ALEX);
    const rows = await listAll(token);
    const full = (await api<Data>('GET', '/api/inventory/data', { token })).body;

    const cat = full.groups[0]!.key;
    const catRows = rows.filter(r => r.category === cat);
    const byCat = (await api<Data>('GET', `/api/inventory/data?category=${encodeURIComponent(cat)}&groupBy=warehouse`, { token })).body;
    expect(byCat.totals.lots).toBe(full.groups[0]!.lots);
    expect(cents(byCat.totals.cost)).toBe(cents(full.groups[0]!.cost));
    expect(cents(byCat.totals.cost) + cents(byCat.totals.sold_cost)).toBe(cents(sum(catRows, r => r.qty * r.unit_cost)));

    const who = rows[0]!.user_id;
    const whoRows = rows.filter(r => r.user_id === who);
    const byWho = (await api<Data>('GET', `/api/inventory/data?purchaser=${who}`, { token })).body;
    expect(byWho.totals.units + byWho.totals.sold_units).toBe(sum(whoRows, r => r.qty));
    expect(cents(byWho.totals.cost) + cents(byWho.totals.sold_cost)).toBe(cents(sum(whoRows, r => r.qty * r.unit_cost)));
    // The picker keeps every purchaser while one is chosen.
    expect(byWho.purchasers).toEqual(full.purchasers);

    // A purchaser id that is not a uuid is ignored, not a 500.
    const bad = await api<Data>('GET', '/api/inventory/data?purchaser=nobody', { token });
    expect(bad.status).toBe(200);
    expect(bad.body.totals).toEqual(full.totals);

    // One age bucket narrows the figures to it; the chart keeps every bucket.
    const bucket = full.ages.find(a => a.cost > 0)!;
    const aged = (await api<Data>('GET', `/api/inventory/data?age=${encodeURIComponent(bucket.key)}`, { token })).body;
    expect(cents(aged.totals.cost)).toBe(cents(bucket.cost));
    expect(aged.totals.units).toBe(bucket.units);
    expect(aged.ages).toEqual(full.ages);
  });

  it('filters to the stock with no warehouse recorded, the row the page calls Not recorded', async () => {
    const { token } = await loginAs(ALEX);
    const line = await freeSellableLine(token);
    const db = getTestDb();
    await db`UPDATE order_lines SET warehouse_id = NULL WHERE id = ${line.id}`;
    await db`UPDATE orders SET warehouse_id = NULL WHERE id = (SELECT order_id FROM order_lines WHERE id = ${line.id})`;

    const full = (await api<Data>('GET', '/api/inventory/data?groupBy=warehouse', { token })).body;
    const blank = full.groups.find(g => g.key === '')!;
    expect(blank.lots).toBeGreaterThan(0);
    const none = (await api<Data>('GET', `/api/inventory/data?groupBy=warehouse&warehouse=${NO_WAREHOUSE}`, { token })).body;
    expect(none.groups.map(g => g.key)).toEqual(['']);
    expect(none.totals.lots).toBe(blank.lots);
    expect(cents(none.totals.cost)).toBe(cents(blank.cost));
    expect(none.totals.lots).toBeLessThan(full.totals.lots);
  });

  it('is stock only: the list\'s ways of showing sold lots are not passed through', async () => {
    const { token } = await loginAs(ALEX);
    const full = (await api<Data>('GET', '/api/inventory/data', { token })).body.totals;
    for (const q of ['includeSold=1', 'status=Sold', 'status=Archived']) {
      const res = await api<Data>('GET', `/api/inventory/data?${q}`, { token });
      expect(res.status, q).toBe(200);
      expect(res.body.totals, q).toEqual(full);
    }
  });

  it('stops counting units once their sell order ships, before it is Done', async () => {
    const { token } = await loginAs(ALEX);
    const line = await freeSellableLine(token, 2);
    const before = (await api<Data>('GET', '/api/inventory/data', { token })).body.totals;

    const created = await api<{ id: string }>('POST', '/api/sell-orders', {
      token,
      body: { customerId: await firstCustomerId(token), lines: [{ inventoryId: line.id, category: 'RAM',
        label: 'x', partNumber: 'pn', qty: 1, unitPrice: line.sell_price }] },
    });
    expect(created.status).toBe(201);
    // A draft is a proposal: nothing has been sold yet.
    expect((await api<Data>('GET', '/api/inventory/data', { token })).body.totals).toEqual(before);

    const ship = await api('POST', `/api/sell-orders/${created.body.id}/status`, { token, body: { to: 'Shipped', note: 'ship' } });
    expect(ship.status).toBe(200);
    const shipped = (await api<Data>('GET', '/api/inventory/data', { token })).body.totals;
    expect(shipped.units).toBe(before.units - 1);
    expect(cents(shipped.cost)).toBe(cents(before.cost) - cents(line.unit_cost));
    expect(shipped.sold_units).toBe(before.sold_units + 1);
    expect(cents(shipped.sold_cost)).toBe(cents(before.sold_cost) + cents(line.unit_cost));

    // Done takes the unit off the lot itself: the total stays where shipping
    // put it, and nothing is left waiting to be closed out.
    await signOffAll(created.body.id);
    const done = await api('POST', `/api/sell-orders/${created.body.id}/status`, { token, body: { to: 'Done', note: 'paid' } });
    expect(done.status).toBe(200);
    const closed = (await api<Data>('GET', '/api/inventory/data', { token })).body.totals;
    expect(closed.units).toBe(shipped.units);
    expect(cents(closed.cost)).toBe(cents(shipped.cost));
    expect(closed.sold_units).toBe(before.sold_units);
  });

  it('counts units listed on eBay as still on hand', async () => {
    const { token } = await loginAs(ALEX);
    const line = await freeSellableLine(token, 2);
    const before = (await api<Data>('GET', '/api/inventory/data', { token })).body.totals;
    await getTestDb()`
      INSERT INTO ebay_listings (id, qty, list_price, title, spec, status, inventory_id)
      VALUES ('EB-9101', 1, 35.00, 'x', 'x', 'Listed', ${line.id})`;
    expect((await api<Data>('GET', '/api/inventory/data', { token })).body.totals).toEqual(before);
  });

  it('counts a new PO at qty × unit cost, and leaves it out once archived', async () => {
    const { token: pur } = await loginAs(MARCUS);
    const { token: mgr } = await loginAs(ALEX);
    const before = (await api<Data>('GET', '/api/inventory/data', { token: mgr })).body.totals;
    const created = await api<{ id: string }>('POST', '/api/orders', {
      token: pur,
      body: {
        paypalTxnId: 'TESTPAYTXN0000002',
        category: 'RAM', warehouseId: 'WH-LA1', payment: 'company',
        lines: [{ category: 'RAM', brand: 'Samsung', capacity: '32GB', type: 'DDR4', classification: 'RDIMM',
          speed: '3200', partNumber: 'INVDATA-PN-1', condition: 'Pulled — Tested', qty: 7, unitCost: 50.25 }],
      },
    });
    expect(created.status).toBe(201);
    const id = created.body.id;
    expect((await api('POST', `/api/orders/${id}/advance`, { token: pur })).status).toBe(200);

    const after = (await api<Data>('GET', '/api/inventory/data', { token: mgr })).body.totals;
    expect(after.units).toBe(before.units + 7);
    expect(cents(after.cost)).toBe(cents(before.cost) + 35175);
    expect(after.unpriced_units).toBe(before.unpriced_units + 7);

    const one = (await api<Data>('GET', '/api/inventory/data?q=invdata-pn-1&groupBy=po', { token: mgr })).body;
    expect(one.totals).toMatchObject({
      lots: 1, units: 7, pos: 1, cost: 351.75, sell: 0, priced_cost: 0,
      inbound_units: 7, inbound_cost: 351.75, sold_units: 0, age_days: 0,
    });
    expect(one.groups).toEqual([
      { key: id, label: id, lots: 1, units: 7, cost: 351.75, sell: 0, priced_cost: 0, unpriced_units: 7, age_days: 0 },
    ]);
    expect(one.topLots).toMatchObject([{ order_id: id, units: 7, unit_cost: 50.25, cost: 351.75, age_days: 0 }]);

    expect((await api('POST', `/api/orders/${id}/advance`, { token: mgr, body: { toStage: 'reviewing' } })).status).toBe(200);
    expect((await api('POST', `/api/orders/${id}/archive`, { token: mgr })).status).toBe(200);
    const gone = (await api<Data>('GET', '/api/inventory/data', { token: mgr })).body.totals;
    expect(gone).toEqual(before);
  });
});
