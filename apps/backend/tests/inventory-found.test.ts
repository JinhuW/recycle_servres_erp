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

async function createReviewing(pur: string, mgr: string, lineCount = 1): Promise<{ id: string; lineId: string }> {
  const line = {
    category: 'RAM', brand: 'Samsung', capacity: '32GB', type: 'DDR4',
    classification: 'RDIMM', speed: '3200', partNumber: PN, condition: 'Pulled — Tested',
    qty: 3, unitCost: 50, sellPrice: 80,
  };
  const created = await api<{ id: string }>('POST', '/api/orders', {
    token: pur,
    body: {
      paypalTxnId: 'TESTPAYTXN0000004',
      category: 'RAM', warehouseId: 'WH-LA1', payment: 'company',
      lines: Array.from({ length: lineCount }, (_, i) => (i === 0 ? line : { ...line, partNumber: `${PN}-${i}` })),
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
  api<{ foundLineId: string; sourceLineId: string; foundFree: number; error?: string }>(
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
    // Nothing else holds the found lot yet: the order may take all of it.
    expect(r.body.foundFree).toBe(2);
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

    type Me = { stats: { count: number; commission: number } };
    const meBefore = (await api<Me>('GET', '/api/me', { token: pur })).body.stats;
    await signOffAll(soId);
    expect((await api('POST', `/api/sell-orders/${soId}/status`, { token: mgr, body: { to: 'Done', note: 'x' } })).status).toBe(200);
    // A sold-out lot keeps the size of its last sale in qty.
    const [lot] = await getTestDb()<{ status: string }[]>`
      SELECT status FROM order_lines WHERE id = ${r.body.foundLineId}`;
    expect(lot.status).toBe('Sold');
    // The PO's realized figure counts what was bought, not the found units.
    const realized = (await detail(id, mgr)).realized!;
    expect(realized.boughtQty).toBe(3);

    // So does the purchaser's Profile: the sale of the found lot earns nothing.
    const meAfter = (await api<Me>('GET', '/api/me', { token: pur })).body.stats;
    expect(meAfter.count - meBefore.count).toBe(1);
    expect(meAfter.commission - meBefore.commission).toBeCloseTo((90 - 50) * 3 * 0.1, 2);

    // Review mode counts no units on a sold-out line: its qty is its last sale.
    const poLines = (await api<{ order: { lines: { id: string; stockQty: number }[] } }>(
      'GET', `/api/orders/${id}`, { token: mgr })).body.order.lines;
    expect(poLines.find(l => l.id === lineId)!.stockQty).toBe(0);
    expect((await api('PUT', `/api/orders/${id}/checks/${lineId}`, {
      token: mgr, body: { counted: 1, checked: true },
    })).status).toBe(400);

    // Another find doesn't revive the sold-out found lot's last sale as stock:
    // it opens a lot of its own.
    const again = await found(mgr, lineId, { qty: 1, note: 'one more turned up' });
    expect(again.status).toBe(200);
    expect(again.body.foundLineId).not.toBe(r.body.foundLineId);
    const rows = await getTestDb()<{ id: string; qty: number; status: string }[]>`
      SELECT id, qty, status FROM order_lines WHERE found_of = ${lineId} ORDER BY created_at`;
    expect(rows).toEqual([
      { id: r.body.foundLineId, qty: 2, status: 'Sold' },
      { id: again.body.foundLineId, qty: 1, status: 'Reviewing' },
    ]);
  });

  it('adds to a partly sold found lot without breaking its bought count', async () => {
    const { token: pur } = await loginAs(MARCUS);
    const { token: mgr } = await loginAs(ALEX);
    const { lineId } = await createReviewing(pur, mgr);
    const first = await found(mgr, lineId, { qty: 3, note: 'three extra' });
    expect(first.status).toBe(200);
    const so = await createSellOrderOn(mgr, first.body.foundLineId, PN, 1, 90);
    await signOffAll(so);
    expect((await api('POST', `/api/sell-orders/${so}/status`, { token: mgr, body: { to: 'Done', note: 'x' } })).status).toBe(200);

    const more = await found(mgr, lineId, { qty: 2, note: 'two more' });
    expect(more.status).toBe(200);
    expect(more.body.foundLineId).toBe(first.body.foundLineId);
    const [lot] = await getTestDb()<{ qty: number; qty_purchased: number | null }[]>`
      SELECT qty, qty_purchased FROM order_lines WHERE id = ${first.body.foundLineId}`;
    expect(lot).toEqual({ qty: 4, qty_purchased: 5 });
  });

  it('tells the sell order only what is free on a found lot another order holds', async () => {
    const { token: pur } = await loginAs(MARCUS);
    const { token: mgr } = await loginAs(ALEX);
    const { lineId } = await createReviewing(pur, mgr);
    const first = await found(mgr, lineId, { qty: 2, note: 'two extra' });
    const other = await createSellOrderOn(mgr, first.body.foundLineId, PN, 2, 90);
    expect((await api('POST', `/api/sell-orders/${other}/status`, { token: mgr, body: { to: 'Shipped', note: 's' } })).status)
      .toBe(200);
    const mine = await createSellOrderOn(mgr, lineId, PN, 3, 90);
    const r = await found(mgr, lineId, { qty: 1, note: 'one more', sellOrderId: mine });
    expect(r.status).toBe(200);
    expect(r.body.foundLineId).toBe(first.body.foundLineId);
    expect(r.body.foundFree).toBe(1);
  });

  it('a sell order shows found units not on it yet, and a repeated find is refused', async () => {
    const { token: pur } = await loginAs(MARCUS);
    const { token: mgr } = await loginAs(ALEX);
    const { lineId } = await createReviewing(pur, mgr);
    const so = await createSellOrderOn(mgr, lineId, PN, 3);
    type Lots = { inventoryId: string; free: number; note: string | null }[];
    const lots = async () => (await api<{ order: { lines: { foundLots: Lots }[] } }>(
      'GET', `/api/sell-orders/${so}`, { token: mgr })).body.order.lines[0].foundLots;
    expect(await lots()).toEqual([]);

    const body = { qty: 2, note: 'two more in the box', sellOrderId: so };
    const first = await found(mgr, lineId, { ...body, knownFree: 0 });
    expect(first.status).toBe(200);
    const now = [{ inventoryId: first.body.foundLineId, free: 2, note: 'two more in the box' }];
    expect(first.body).toMatchObject({ foundLots: now });
    // The order was never saved with them, so a reload has to learn of them here.
    expect(await lots()).toEqual(now);

    // The same request again: the answer was lost, or the page was reloaded.
    const again = await found(mgr, lineId, { ...body, knownFree: 0 });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'found_changed', foundLots: now });
    const [{ qty }] = await getTestDb()<{ qty: number }[]>`
      SELECT qty FROM order_lines WHERE id = ${first.body.foundLineId}`;
    expect(qty).toBe(2);

    // Knowing about them, a real second find still goes in; so does one from a
    // page that predates the check.
    expect((await found(mgr, lineId, { ...body, qty: 1, knownFree: 2 })).body).toMatchObject({ foundFree: 3 });
    expect((await found(mgr, lineId, { ...body, qty: 1 })).body).toMatchObject({ foundFree: 4 });
    expect((await found(mgr, lineId, { ...body, knownFree: -1 })).status).toBe(400);
  });

  it('two finds sent at once from the same view: one goes in', async () => {
    const { token: pur } = await loginAs(MARCUS);
    const { token: mgr } = await loginAs(ALEX);
    const { lineId } = await createReviewing(pur, mgr);
    const body = { qty: 2, note: 'x', knownFree: 0 };
    const both = await Promise.all([found(mgr, lineId, body), found(mgr, lineId, body)]);
    expect(both.map(r => r.status).sort()).toEqual([200, 409]);
  });

  it("removing a PO line checks, then takes and logs, its found lots", async () => {
    const { token: pur } = await loginAs(MARCUS);
    const { token: mgr } = await loginAs(ALEX);
    // A PO keeps at least one product, so this one has a second.
    const { id, lineId } = await createReviewing(pur, mgr, 2);
    const f = await found(mgr, lineId, { qty: 2, note: 'two extra' });
    const so = await createSellOrderOn(mgr, f.body.foundLineId, PN, 1, 90);

    const refused = await api<{ offendingLineIds?: string[] }>('PATCH', `/api/orders/${id}`, {
      token: mgr, body: { removeLineIds: [lineId] },
    });
    expect(refused.status).toBe(409);
    expect(refused.body.offendingLineIds).toEqual([lineId]);
    expect((await getTestDb()`SELECT 1 FROM order_lines WHERE id = ${f.body.foundLineId}`).length).toBe(1);

    // Closed releases the stock (closing through the route wants a reason).
    await getTestDb()`UPDATE sell_orders SET status = 'Closed' WHERE id = ${so}`;
    const ok = await api<{ error?: string }>('PATCH', `/api/orders/${id}`, { token: mgr, body: { removeLineIds: [lineId] } });
    expect(ok.body.error).toBeUndefined();
    expect(ok.status).toBe(200);
    const removed = await getTestDb()<{ detail: { lineId: string } }[]>`
      SELECT detail FROM order_events WHERE order_id = ${id} AND kind = 'line_removed'`;
    expect(removed.map(e => e.detail.lineId).sort()).toEqual([lineId, f.body.foundLineId].sort());
  });

  it('a discarded transfer hands units found on its clone back to the source lot', async () => {
    const { token: pur } = await loginAs(MARCUS);
    const { token: mgr } = await loginAs(ALEX);
    const { lineId } = await createReviewing(pur, mgr);
    const t = await api<{ transferOrderId: string; lines: { sourceId: string; destId: string }[] }>(
      'POST', '/api/inventory/transfer', {
        token: mgr, body: { toWarehouseId: 'WH-NJ2', lines: [{ id: lineId, qty: 1 }] },
      });
    expect(t.status).toBe(200);
    const clone = t.body.lines[0].destId;
    expect(clone).not.toBe(lineId);
    const f = await found(mgr, clone, { qty: 1, note: 'one extra in transit' });
    expect(f.status).toBe(200);

    expect((await api('DELETE', `/api/inventory/transfer-orders/${t.body.transferOrderId}`, { token: mgr })).status)
      .toBe(200);
    const [lot] = await getTestDb()<{ found_of: string }[]>`
      SELECT found_of FROM order_lines WHERE id = ${f.body.foundLineId}`;
    expect(lot.found_of).toBe(lineId);
  });

  it("keeps a find's sell order off the purchaser's PO history", async () => {
    const { token: pur } = await loginAs(MARCUS);
    const { token: mgr } = await loginAs(ALEX);
    const { id, lineId } = await createReviewing(pur, mgr);
    const so = await createSellOrderOn(mgr, lineId, PN, 1, 90);
    expect((await found(mgr, lineId, { qty: 1, note: 'x', sellOrderId: so })).status).toBe(200);
    type Ev = { events: { kind: string; detail: Record<string, unknown> }[] };
    const forPur = (await api<Ev>('GET', `/api/orders/${id}/events`, { token: pur })).body.events
      .find(e => e.kind === 'line_found')!;
    expect(forPur.detail.sellOrder).toBeUndefined();
    const forMgr = (await api<Ev>('GET', `/api/orders/${id}/events`, { token: mgr })).body.events
      .find(e => e.kind === 'line_found')!;
    expect(forMgr.detail.sellOrder).toBe(so);
  });

  it('refuses a qty change on a sold-out lot through the lot editor', async () => {
    const { token: pur } = await loginAs(MARCUS);
    const { token: mgr } = await loginAs(ALEX);
    const { lineId } = await createReviewing(pur, mgr);
    const so = await createSellOrderOn(mgr, lineId, PN, 3, 90);
    await signOffAll(so);
    expect((await api('POST', `/api/sell-orders/${so}/status`, { token: mgr, body: { to: 'Done', note: 'x' } })).status).toBe(200);
    const r = await api<{ error: string }>('PATCH', `/api/inventory/${lineId}`, { token: mgr, body: { qty: 5 } });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/sold out/);
    expect((await api('PATCH', `/api/inventory/${lineId}`, { token: mgr, body: { qty: 3, sellPrice: 95 } })).status).toBe(200);
  });
});
