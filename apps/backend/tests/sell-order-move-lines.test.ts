// POST /api/sell-orders/:id/move-lines: units go from one open sell order to
// another, or to a new Draft, and both orders change together or not at all.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';
import { freeSellableLine, type SellableLine } from './helpers/inventory';
import { firstCustomerId } from './helpers/fixtures';
import { eventsOf } from './helpers/sellOrderEvents';
import { mockFrankfurter } from './helpers/fx';

type Line = {
  id: string; no: number; inventoryId: string | null; label: string; qty: number;
  unitPrice: number; nativeUnitPrice: number;
};
type Detail = {
  status: string; currency: string; fxRateToUsd: number; linesVersion: string; lines: Line[];
  priceAdjustment: unknown; signoff: { fingerprint: string; managers: { signedAt: string | null; stale: boolean }[] };
};
type NewLine = { inventoryId?: string; qty: number; unitPrice: number; label?: string };
type Moved = { ok?: boolean; orderId: string; units: number; error?: string; code?: string };

let mgr: string;
let customerId: string;
let a: SellableLine;
let b: SellableLine;

const detail = async (id: string) =>
  (await api<{ order: Detail }>('GET', `/api/sell-orders/${id}`, { token: mgr })).body.order;

async function order(lines: NewLine[], currency = 'USD'): Promise<string> {
  const r = await api<{ id: string }>('POST', '/api/sell-orders', {
    token: mgr,
    body: {
      customerId, currency,
      lines: lines.map(l => ({ category: 'RAM', label: 'Stick', partNumber: 'MOVE-PN', ...l })),
    },
  });
  expect(r.status).toBe(201);
  return r.body.id;
}

const KIT: NewLine = { label: 'Rail kit', qty: 3, unitPrice: 12 };
const lineOf = (d: Detail, lot: string) => d.lines.find(l => l.inventoryId === lot);

async function move(
  from: string, take: [string, number][], to: { orderId: string } | { customerId: string },
  extra: Record<string, unknown> = {}, token = mgr,
) {
  const d = await detail(from);
  return api<Moved>('POST', `/api/sell-orders/${from}/move-lines`, {
    token,
    body: {
      lines: take.map(([lot, qty]) => ({ id: lineOf(d, lot)!.id, qty })), linesVersion: d.linesVersion, to, ...extra,
    },
  });
}
const setStatus = async (id: string, to: string) =>
  expect((await api('POST', `/api/sell-orders/${id}/status`, { token: mgr, body: { to } })).status).toBe(200);
const snapshot = async (...ids: string[]) => {
  const sql = getTestDb();
  return JSON.stringify([
    await sql`SELECT * FROM sell_order_lines WHERE sell_order_id = ANY(${ids}) ORDER BY id`,
    await sql`SELECT * FROM sell_orders ORDER BY id`,
    await sql`SELECT count(*) FROM sell_order_events`,
    await sql`SELECT * FROM id_counters ORDER BY 1`,
  ]);
};

describe('moving sell order lines', () => {
  beforeEach(async () => {
    await resetDb();
    mockFrankfurter(7, '2026-06-07');
    mgr = (await loginAs(ALEX)).token;
    customerId = await firstCustomerId(mgr);
    a = await freeSellableLine(mgr, 3);
    b = await freeSellableLine(mgr, 2, new Set([a.id]));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('moves part of one line and all of another to a new Draft, keeping prices and #s', async () => {
    const from = await order([
      { inventoryId: a.id, qty: 3, unitPrice: 10 }, { inventoryId: b.id, qty: 2, unitPrice: 20 }, KIT,
    ]);
    const before = await detail(from);
    const r = await move(from, [[b.id, 2], [a.id, 1]], { customerId });
    expect(r.status).toBe(200);
    expect(r.body.units).toBe(3);

    const left = await detail(from);
    expect(left.lines.map(l => [l.label, l.qty]).sort()).toEqual([['Rail kit', 3], ['Stick', 2]]);
    for (const l of left.lines) {
      const was = before.lines.find(x => x.id === l.id)!;
      expect([l.no, l.nativeUnitPrice]).toEqual([was.no, was.nativeUnitPrice]);
    }
    const made = await detail(r.body.orderId);
    expect(made.status).toBe('Draft');
    expect(lineOf(made, a.id)).toMatchObject({ qty: 1, nativeUnitPrice: 10 });
    expect(lineOf(made, b.id)).toMatchObject({ qty: 2, nativeUnitPrice: 20 });

    const out = (await eventsOf(from)).find(e => e.kind === 'lines_moved')!;
    expect(out.detail).toMatchObject({ direction: 'out', otherOrderId: r.body.orderId, units: 3 });
    expect((out.detail as { lines: unknown[] }).lines).toContainEqual(
      expect.objectContaining({ qty: 1, unitPrice: 10, newUnitPrice: 10, currency: 'USD', newCurrency: 'USD' }));
    const inn = (await eventsOf(r.body.orderId)).find(e => e.kind === 'lines_moved')!;
    expect(inn.detail).toMatchObject({ direction: 'in', otherOrderId: from, units: 3 });
  });

  it('joins the same lot at the same price on an existing order, and keeps a second price apart', async () => {
    const from = await order([{ inventoryId: a.id, qty: 2, unitPrice: 10 }, KIT]);
    const to = await order([{ inventoryId: a.id, qty: 1, unitPrice: 10 }, { inventoryId: b.id, qty: 1, unitPrice: 5 }]);
    const kept = lineOf(await detail(to), a.id)!;
    expect((await move(from, [[a.id, 1]], { orderId: to })).status).toBe(200);
    expect(lineOf(await detail(to), a.id)).toMatchObject({ id: kept.id, no: kept.no, qty: 2 });

    expect((await move(from, [[a.id, 1]], { orderId: to }, { unitPrice: 14 })).status).toBe(200);
    const lots = (await detail(to)).lines.filter(l => l.inventoryId === a.id);
    expect(lots.map(l => [l.qty, l.nativeUnitPrice]).sort()).toEqual([[1, 14], [2, 10]]);
    expect((await detail(from)).lines.map(l => l.label)).toEqual(['Rail kit']);
  });

  it('frees the units of a committed source for the order they move to', async () => {
    const from = await order([{ inventoryId: a.id, qty: a.qty, unitPrice: 10 }, KIT]);
    const to = await order([KIT]);
    await setStatus(from, 'Shipped');
    await setStatus(to, 'Shipped');
    const refused = await move(from, [[a.id, a.qty]], { orderId: to });
    expect(refused.status).toBe(409);
    expect((refused.body as { code?: string }).code).toBe('amend_required');
    expect((await move(from, [[a.id, a.qty]], { orderId: to }, { amendReason: 'one truck' })).status).toBe(200);
    for (const id of [from, to]) {
      expect((await eventsOf(id)).find(e => e.kind === 'amended')?.detail).toMatchObject({ reason: 'one truck', via: 'move' });
    }
    expect(lineOf(await detail(to), a.id)!.qty).toBe(a.qty);
  });

  it('changes neither order when the target cannot take the units', async () => {
    const from = await order([{ inventoryId: a.id, qty: 2, unitPrice: 10 }, KIT]);
    const to = await order([KIT]);
    const rival = await order([{ inventoryId: a.id, qty: a.qty, unitPrice: 10 }]);
    await setStatus(rival, 'Shipped');
    const before = await snapshot(from, to);
    const existing = await move(from, [[a.id, 2]], { orderId: to });
    expect(existing.status).toBe(409);
    expect(existing.body.error).toContain(rival);
    expect((await move(from, [[a.id, 2]], { customerId })).status).toBe(409);
    expect(await snapshot(from, to)).toBe(before);
  });

  it('converts the price when the other order is in another currency', async () => {
    const from = await order([{ inventoryId: a.id, qty: 3, unitPrice: 10 }, KIT]);
    const to = await order([KIT], 'CNY');
    expect((await move(from, [[a.id, 1]], { orderId: to })).status).toBe(200);
    expect(lineOf(await detail(to), a.id)!.nativeUnitPrice).toBeCloseTo(70, 1);
    // And back, at one price named in the source's currency.
    expect((await move(to, [[a.id, 1]], { orderId: from }, { unitPrice: 140 })).status).toBe(200);
    const back = (await detail(from)).lines.filter(l => l.inventoryId === a.id).map(l => l.nativeUnitPrice).sort();
    expect(back[0]).toBe(10);
    expect(back[1]).toBeCloseTo(20, 1);
  });

  it('keeps a new order in the source currency', async () => {
    const from = await order([{ inventoryId: a.id, qty: 2, unitPrice: 70 }, KIT], 'CNY');
    const r = await move(from, [[a.id, 1]], { customerId });
    const made = await detail(r.body.orderId);
    expect(made.currency).toBe('CNY');
    expect(made.lines[0]).toMatchObject({ qty: 1, nativeUnitPrice: 70 });
  });

  it('clears the pack tick, the negotiated total and the sign-off the move outdates', async () => {
    const from = await order([{ inventoryId: a.id, qty: 2, unitPrice: 10 }, KIT]);
    const to = await order([KIT]);
    const lot = lineOf(await detail(from), a.id)!;
    await api('PUT', `/api/sell-orders/${from}/pack/${lot.id}`, { token: mgr, body: { counted: 2, packed: true } });
    for (const id of [from, to]) {
      expect((await api('POST', `/api/sell-orders/${id}/adjust-price`, { token: mgr, body: { targetTotal: 30 } })).status).toBe(200);
      const { signoff } = await detail(id);
      expect((await api('POST', `/api/sell-orders/${id}/signoff`, { token: mgr, body: { fingerprint: signoff.fingerprint } })).status).toBe(200);
    }
    expect((await move(from, [[a.id, 2]], { orderId: to })).status).toBe(200);
    expect(await getTestDb()`SELECT 1 FROM sell_order_packs WHERE sell_order_id = ${from}`).toHaveLength(0);
    for (const id of [from, to]) {
      const d = await detail(id);
      expect(d.priceAdjustment).toBeNull();
      expect(d.signoff.managers.find(m => m.signedAt)!.stale).toBe(true);
    }
  });

  it("clears every pack tick of a lot it changes, so no line inherits another's", async () => {
    const pack = (id: string, lineId: string, counted: number) =>
      api('PUT', `/api/sell-orders/${id}/pack/${lineId}`, { token: mgr, body: { counted, packed: true } });
    const ticked = async (id: string) =>
      (await api<{ lines: { packedAt: string | null }[] }>('GET', `/api/sell-orders/${id}/pack`, { token: mgr }))
        .body.lines.filter(l => l.packedAt).length;
    // One lot on two lines, and only the one that leaves is ticked.
    const from = await order([
      { inventoryId: a.id, qty: 1, unitPrice: 10 }, { inventoryId: a.id, qty: 1, unitPrice: 14 }, KIT,
    ]);
    const to = await order([{ inventoryId: a.id, qty: 1, unitPrice: 10 }, KIT]);
    const d = await detail(from);
    const ten = d.lines.find(l => l.nativeUnitPrice === 10)!;
    expect((await pack(from, ten.id, 1)).status).toBe(200);
    const held = await detail(to);
    for (const l of held.lines) expect((await pack(to, l.id, l.qty)).status).toBe(200);

    const r = await api('POST', `/api/sell-orders/${from}/move-lines`, {
      token: mgr, body: { lines: [{ id: ten.id, qty: 1 }], linesVersion: d.linesVersion, to: { orderId: to } },
    });
    expect(r.status).toBe(200);
    expect(await ticked(from)).toBe(0);
    // The rail kit on the target didn't move, so it keeps its tick.
    expect(await ticked(to)).toBe(1);
  });

  it('refuses a tick from a pack page that has not seen the units moved onto its line', async () => {
    const from = await order([{ inventoryId: a.id, qty: 2, unitPrice: 10 }, KIT]);
    const to = await order([{ inventoryId: a.id, qty: 1, unitPrice: 10 }, KIT]);
    const line = lineOf(await detail(to), a.id)!;
    expect((await move(from, [[a.id, 2]], { orderId: to })).status).toBe(200);
    const tick = (body: Record<string, unknown>) =>
      api('PUT', `/api/sell-orders/${to}/pack/${line.id}`, { token: mgr, body });
    expect((await tick({ counted: 1, packed: true, seenQty: 1 })).status).toBe(409);
    expect(lineOf(await detail(to), a.id)!.qty).toBe(3);
    expect((await tick({ counted: 3, packed: true, seenQty: 3 })).status).toBe(200);
  });

  it('records the price a move changed, and Activity files the move under Moved', async () => {
    const from = await order([{ inventoryId: a.id, qty: 2, unitPrice: 80 }, KIT]);
    const r = await move(from, [[a.id, 2]], { customerId }, { unitPrice: 50 });
    for (const id of [from, r.body.orderId]) {
      const e = (await eventsOf(id)).find(x => x.kind === 'lines_moved')!;
      expect((e.detail as { lines: unknown[] }).lines[0]).toMatchObject({ qty: 2, unitPrice: 80, newUnitPrice: 50 });
    }
    const act = await api<{ events: { kind: string; action: string }[] }>(
      'GET', '/api/activity?action=moved&limit=200', { token: mgr });
    expect(act.body.events.find(e => e.kind === 'lines_moved')?.action).toBe('moved');
  });

  it('refuses to leave an order with nothing but lines at 0', async () => {
    const from = await order([{ inventoryId: a.id, qty: 1, unitPrice: 10 }, { inventoryId: b.id, qty: 1, unitPrice: 10 }]);
    await getTestDb()`UPDATE sell_order_lines SET qty = 0 WHERE sell_order_id = ${from} AND inventory_id = ${b.id}`;
    expect((await move(from, [[a.id, 1]], { customerId })).status).toBe(409);
  });

  it('refuses what it cannot move', async () => {
    const from = await order([{ inventoryId: a.id, qty: 2, unitPrice: 10 }, KIT]);
    const to = await order([KIT]);
    const only = await order([{ inventoryId: b.id, qty: 1, unitPrice: 10 }]);
    expect((await move(from, [[a.id, 1]], { orderId: from })).status).toBe(400);
    expect((await move(from, [[a.id, 3]], { orderId: to })).status).toBe(400);
    expect((await move(from, [[a.id, 0]], { orderId: to })).status).toBe(400);
    expect((await move(from, [[a.id, 1]], { orderId: 'SO-999999' })).status).toBe(404);
    expect((await move(from, [[a.id, 1]], { customerId: '00000000-0000-4000-8000-000000000000' })).status).toBe(400);
    expect((await move(only, [[b.id, 1]], { orderId: to })).status).toBe(409);

    const stale = await move(from, [[a.id, 1]], { orderId: to }, { linesVersion: 'old' });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('lines_changed');

    const marcus = (await loginAs(MARCUS)).token;
    expect((await move(from, [[a.id, 1]], { orderId: to }, {}, marcus)).status).toBe(403);

    const sql = getTestDb();
    await sql`UPDATE sell_orders SET status = 'Closed' WHERE id = ${to}`;
    expect((await move(from, [[a.id, 1]], { orderId: to })).status).toBe(409);
    await sql`UPDATE sell_orders SET status = 'Draft', archived_at = NOW() WHERE id = ${to}`;
    expect((await move(from, [[a.id, 1]], { orderId: to })).status).toBe(409);
    await sql`UPDATE sell_orders SET archived_at = NULL WHERE id = ${to}`;
    await sql`UPDATE sell_orders SET status = 'Done' WHERE id = ${from}`;
    expect((await move(from, [[a.id, 1]], { orderId: to })).status).toBe(409);
  });

  it('takes a line held at 0 off with the rest of its group', async () => {
    const from = await order([{ inventoryId: a.id, qty: 1, unitPrice: 10 }, { inventoryId: b.id, qty: 1, unitPrice: 10 }, KIT]);
    await getTestDb()`UPDATE sell_order_lines SET qty = 0 WHERE sell_order_id = ${from} AND inventory_id = ${b.id}`;
    const r = await move(from, [[a.id, 1], [b.id, 0]], { customerId });
    expect(r.status).toBe(200);
    expect((await detail(from)).lines.map(l => l.label)).toEqual(['Rail kit']);
    expect((await detail(r.body.orderId)).lines).toHaveLength(1);
  });

  it('two opposite moves at once queue rather than deadlock', async () => {
    const x = await order([{ inventoryId: a.id, qty: 1, unitPrice: 10 }, KIT]);
    const y = await order([{ inventoryId: b.id, qty: 1, unitPrice: 10 }, KIT]);
    const [dx, dy] = [await detail(x), await detail(y)];
    const go = (from: string, d: Detail, lot: string, to: string) =>
      api<Moved>('POST', `/api/sell-orders/${from}/move-lines`, {
        token: mgr, body: { lines: [{ id: lineOf(d, lot)!.id, qty: 1 }], linesVersion: d.linesVersion, to: { orderId: to } },
      });
    const statuses = (await Promise.all([go(x, dx, a.id, y), go(y, dy, b.id, x)])).map(r => r.status).sort();
    // The second waits, then finds the lines it read have changed.
    expect(statuses).toEqual([200, 409]);
  });
});
