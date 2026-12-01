import { describe, it, expect, beforeEach } from 'vitest';
import { resetDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';

type Totals = {
  lots: number; units: number; pos: number; cost: number; sell: number;
  priced_cost: number; unpriced_units: number; uncosted_units: number;
};
type Group = { key: string; label: string; lots: number; units: number; cost: number; sell: number; unpriced_units: number };
type Data = {
  groupBy: string; totals: Totals; groups: Group[]; groupCount: number;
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

// The page promises its figures are the sum of the rows the list shows for the
// same filters, so the list is what these check against, not seed counts.
describe('GET /api/inventory/data', () => {
  beforeEach(async () => { await resetDb(); });

  it('is manager-only', async () => {
    const { token } = await loginAs(MARCUS);
    expect((await api('GET', '/api/inventory/data', { token })).status).toBe(403);
  });

  it('totals the cost of the lots the list shows', async () => {
    const { token } = await loginAs(ALEX);
    const rows = await listAll(token);
    expect(rows.length).toBeGreaterThan(0);
    const res = await api<Data>('GET', '/api/inventory/data', { token });
    expect(res.status).toBe(200);
    const { totals, groups, groupBy, groupCount, purchasers } = res.body;

    expect(groupBy).toBe('category');
    expect(totals.lots).toBe(rows.length);
    expect(totals.units).toBe(sum(rows, r => r.qty));
    expect(cents(totals.cost)).toBe(cents(sum(rows, r => r.qty * r.unit_cost)));
    expect(totals.cost).toBeGreaterThan(0);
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
    expect(byCat.totals.lots).toBe(catRows.length);
    expect(cents(byCat.totals.cost)).toBe(cents(full.groups[0]!.cost));
    expect(cents(byCat.totals.cost)).toBe(cents(sum(catRows, r => r.qty * r.unit_cost)));

    const who = rows[0]!.user_id;
    const whoRows = rows.filter(r => r.user_id === who);
    const byWho = (await api<Data>('GET', `/api/inventory/data?purchaser=${who}`, { token })).body;
    expect(byWho.totals.lots).toBe(whoRows.length);
    expect(cents(byWho.totals.cost)).toBe(cents(sum(whoRows, r => r.qty * r.unit_cost)));
    // The picker keeps every purchaser while one is chosen.
    expect(byWho.purchasers).toEqual(full.purchasers);

    // A purchaser id that is not a uuid is ignored, not a 500.
    const bad = await api<Data>('GET', '/api/inventory/data?purchaser=nobody', { token });
    expect(bad.status).toBe(200);
    expect(bad.body.totals).toEqual(full.totals);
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
    expect(one.totals).toMatchObject({ lots: 1, units: 7, pos: 1, cost: 351.75, sell: 0, priced_cost: 0 });
    expect(one.groups).toEqual([
      { key: id, label: id, lots: 1, units: 7, cost: 351.75, sell: 0, unpriced_units: 7 },
    ]);

    expect((await api('POST', `/api/orders/${id}/advance`, { token: mgr, body: { toStage: 'reviewing' } })).status).toBe(200);
    expect((await api('POST', `/api/orders/${id}/archive`, { token: mgr })).status).toBe(200);
    const gone = (await api<Data>('GET', '/api/inventory/data', { token: mgr })).body.totals;
    expect(gone).toEqual(before);
  });
});
