// Found stock: units on the shelf beyond what a lot counted go into a $0
// sibling lot of the same product. The PO's goods total, projection and
// commission stay as bought; the units are stock and can be sold.

import { describe, it, expect, beforeEach } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';
import { createSellOrderOn, signOffAll } from './helpers/fixtures';

const PN = 'FOUND-TEST-PN';

type Detail = {
  order: {
    id: string; totalCost: number | null; profit?: number;
    lines: { id: string; qty: number; no: number }[];
    found: { id: string; sourceLineId: string; no: number; qty: number; note: string | null }[];
    realized?: { boughtQty: number; commission: number } | null;
  };
};
type ListRow = { id: string; qty: number; profit: number; totalCost?: number };

async function createReviewing(pur: string, mgr: string): Promise<{ id: string; lineId: string }> {
  const created = await api<{ id: string }>('POST', '/api/orders', {
    token: pur,
    body: {
      paypalTxnId: 'TESTPAYTXN0000004',
      category: 'RAM', warehouseId: 'WH-LA1', payment: 'company',
      lines: [{
        category: 'RAM', brand: 'Samsung', capacity: '32GB', type: 'DDR4',
        classification: 'RDIMM', speed: '3200', partNumber: PN, condition: 'Pulled — Tested',
        qty: 3, unitCost: 50, sellPrice: 80,
      }],
    },
  });
  expect(created.status).toBe(201);
  const id = created.body.id;
  expect((await api('POST', `/api/orders/${id}/advance`, { token: pur })).status).toBe(200);
  expect((await api('POST', `/api/orders/${id}/advance`, {
    token: mgr, body: { toStage: 'reviewing' },
  })).status).toBe(200);
  expect((await api('PATCH', `/api/orders/${id}`, { token: mgr, body: { commissionRate: 0.1 } })).status).toBe(200);
  const got = await api<Detail>('GET', `/api/orders/${id}`, { token: mgr });
  return { id, lineId: got.body.order.lines[0].id };
}

async function detail(id: string, token: string): Promise<Detail['order']> {
  const res = await api<Detail>('GET', `/api/orders/${id}`, { token });
  expect(res.status).toBe(200);
  return res.body.order;
}

async function listed(id: string, token: string): Promise<ListRow> {
  const res = await api<{ orders: ListRow[] }>('GET', '/api/orders', { token });
  expect(res.status).toBe(200);
  return res.body.orders.find(o => o.id === id)!;
}

const found = (token: string, lineId: string, body: Record<string, unknown>) =>
  api<{ foundLineId: string; sourceLineId: string; error?: string }>(
    'POST', `/api/inventory/${lineId}/found`, { token, body });

describe('found stock', () => {
  beforeEach(async () => { await resetDb(); });

  it('adds a $0 sibling lot with the same # and leaves the PO figures as bought, even past review', async () => {
    const { token: pur } = await loginAs(MARCUS);
    const { token: mgr } = await loginAs(ALEX);
    const { id, lineId } = await createReviewing(pur, mgr);
    const before = await detail(id, mgr);
    const listBefore = await listed(id, mgr);
    // Closed book: the inventory PATCH would refuse a qty edit here.
    await getTestDb()`UPDATE orders SET lifecycle = 'ready_to_pay' WHERE id = ${id}`;
    await getTestDb()`UPDATE order_lines SET status = 'Done' WHERE order_id = ${id}`;

    const r = await found(mgr, lineId, { qty: 2, note: 'two more in the box' });
    expect(r.status).toBe(200);
    expect(r.body.sourceLineId).toBe(lineId);

    const [lot] = await getTestDb()<{ qty: number; unit_cost: string; product_no: number; status: string; found_of: string }[]>`
      SELECT qty, unit_cost, product_no, status, found_of FROM order_lines WHERE id = ${r.body.foundLineId}`;
    expect(lot.qty).toBe(2);
    expect(Number(lot.unit_cost)).toBe(0);
    expect(lot.product_no).toBe(before.lines[0].no);
    expect(lot.status).toBe('Done');
    expect(lot.found_of).toBe(lineId);

    const after = await detail(id, mgr);
    expect(after.lines.map(l => l.id)).toEqual([lineId]);
    expect(after.totalCost).toBe(before.totalCost);
    expect(after.profit).toBe(before.profit);
    expect(after.found).toEqual([
      expect.objectContaining({ id: r.body.foundLineId, sourceLineId: lineId, qty: 2, note: 'two more in the box' }),
    ]);
    const listAfter = await listed(id, mgr);
    expect(listAfter.qty).toBe(listBefore.qty);
    expect(listAfter.profit).toBe(listBefore.profit);

    // A second find on either lot adds to the same found lot.
    const again = await found(mgr, r.body.foundLineId, { qty: 1, note: 'one more' });
    expect(again.status).toBe(200);
    expect(again.body.foundLineId).toBe(r.body.foundLineId);
    const [{ qty }] = await getTestDb()<{ qty: number }[]>`SELECT qty FROM order_lines WHERE id = ${r.body.foundLineId}`;
    expect(qty).toBe(3);

    const events = await getTestDb()<{ kind: string }[]>`
      SELECT kind FROM order_events WHERE order_id = ${id} AND kind = 'line_found'`;
    expect(events).toHaveLength(2);
  });

  it('refuses non-managers, a missing note and an archived PO', async () => {
    const { token: pur } = await loginAs(MARCUS);
    const { token: mgr } = await loginAs(ALEX);
    const { id, lineId } = await createReviewing(pur, mgr);
    expect((await found(pur, lineId, { qty: 1, note: 'x' })).status).toBe(403);
    expect((await found(mgr, lineId, { qty: 1, note: '  ' })).status).toBe(400);
    expect((await found(mgr, lineId, { qty: 0, note: 'x' })).status).toBe(400);
    await getTestDb()`UPDATE orders SET archived_at = now() WHERE id = ${id}`;
    expect((await found(mgr, lineId, { qty: 1, note: 'x' })).status).toBe(409);
  });

  it('notes the find on the sell order, and the found units sell to Done at $0 cost', async () => {
    const { token: pur } = await loginAs(MARCUS);
    const { token: mgr } = await loginAs(ALEX);
    const { id, lineId } = await createReviewing(pur, mgr);
    const realizedBefore = (await detail(id, mgr)).realized;
    expect(realizedBefore).toBeNull();

    const soId = await createSellOrderOn(mgr, lineId, PN, 3, 90);
    const r = await found(mgr, lineId, { qty: 2, note: 'extra while packing', sellOrderId: soId });
    expect(r.status).toBe(200);
    const [ev] = await getTestDb()<{ detail: { qty: number; note: string; lineId: string } }[]>`
      SELECT detail FROM sell_order_events WHERE sell_order_id = ${soId} AND kind = 'stock_found'`;
    expect(ev.detail).toMatchObject({ qty: 2, note: 'extra while packing', lineId: r.body.foundLineId });

    // The editor's save puts the found lot on the order beside the original.
    const so = await api<{ order: { lines: { id: string; inventoryId: string; qty: number; unitPrice: number; found?: { note: string } }[] } }>(
      'GET', `/api/sell-orders/${soId}`, { token: mgr });
    const lines = so.body.order.lines.map(l => ({ id: l.id, inventoryId: l.inventoryId, qty: l.qty, unitPrice: l.unitPrice, category: 'RAM', label: 'x', partNumber: PN }));
    const saved = await api('PATCH', `/api/sell-orders/${soId}`, {
      token: mgr,
      body: { lines: [...lines, { inventoryId: r.body.foundLineId, qty: 2, unitPrice: 90, category: 'RAM', label: 'x', partNumber: PN }] },
    });
    expect(saved.status).toBe(200);
    const reread = await api<{ order: { lines: { inventoryId: string; found?: { note: string } }[] } }>(
      'GET', `/api/sell-orders/${soId}`, { token: mgr });
    expect(reread.body.order.lines.find(l => l.inventoryId === r.body.foundLineId)?.found)
      .toEqual({ note: 'extra while packing' });

    await signOffAll(soId);
    expect((await api('POST', `/api/sell-orders/${soId}/status`, { token: mgr, body: { to: 'Done', note: 'x' } })).status).toBe(200);
    // A sold-out lot keeps the size of its last sale in qty.
    const [lot] = await getTestDb()<{ status: string }[]>`
      SELECT status FROM order_lines WHERE id = ${r.body.foundLineId}`;
    expect(lot.status).toBe('Sold');
    // The PO's realized figure counts what was bought, not the found units.
    const realized = (await detail(id, mgr)).realized!;
    expect(realized.boughtQty).toBe(3);
  });
});
