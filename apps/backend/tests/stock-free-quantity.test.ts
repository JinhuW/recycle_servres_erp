import { describe, it, expect, beforeEach } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';
import { freeSellableLine, freeSellableLine as freeSellableLineAny } from './helpers/inventory';
import { createSellOrderOn, signOffAll } from './helpers/fixtures';

// One rule for "how much of this line is free": its qty less the units
// committed sell orders (Shipped, Awaiting payment) name. Every surface that
// moves or edits stock has to read the same number.

const ship = (token: string, id: string) =>
  api('POST', `/api/sell-orders/${id}/status`, { token, body: { to: 'Shipped', note: 's' } });

async function lineOrder(lineId: string): Promise<string> {
  const [r] = await getTestDb()<{ order_id: string }[]>`SELECT order_id FROM order_lines WHERE id = ${lineId}`;
  return r.order_id;
}

async function lineQty(lineId: string): Promise<{ qty: number; qty_purchased: number | null }> {
  const [r] = await getTestDb()<{ qty: number; qty_purchased: number | null }[]>`
    SELECT qty, qty_purchased FROM order_lines WHERE id = ${lineId}`;
  return r;
}

async function otherWarehouse(token: string, lineId: string): Promise<string> {
  const [r] = await getTestDb()<{ wh: string | null }[]>`
    SELECT COALESCE(l.warehouse_id, o.warehouse_id) AS wh
    FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE l.id = ${lineId}`;
  const whs = await api<{ items: { id: string }[] }>('GET', '/api/warehouses', { token });
  return whs.body.items.find((w) => w.id !== r.wh)!.id;
}

describe('a partly committed line', () => {
  beforeEach(async () => { await resetDb(); });

  it('reads the same free quantity in the picker, the transfer and both editors', async () => {
    const { token } = await loginAs(ALEX);
    const line = await freeSellableLine(token, 4);
    const committed = 2;
    const so = await createSellOrderOn(token, line.id, 'PN-FREE', committed);
    expect((await ship(token, so)).status).toBe(200);

    const sellable = await api<{ items: { inventoryId: string; availableQty: number }[] }>(
      'GET', '/api/sell-orders/sellable', { token });
    expect(sellable.body.items.find((i) => i.inventoryId === line.id)?.availableQty)
      .toBe(line.qty - committed);

    const listed = await api<{ items: { id: string; committed_qty?: number }[] }>(
      'GET', '/api/inventory?status=Reviewing', { token });
    expect(listed.body.items.find((i) => i.id === line.id)?.committed_qty).toBe(committed);

    // Moving more than the free units is refused; the free units move.
    const to = await otherWarehouse(token, line.id);
    const over = await api('POST', '/api/inventory/transfer', {
      token, body: { toWarehouseId: to, lines: [{ id: line.id, qty: line.qty - committed + 1 }] },
    });
    expect(over.status).toBe(409);

    // Inventory editor: a recount may not drop below the committed units, and
    // the status can't move while any are committed; a recount above is fine.
    const tooLow = await api<{ committedQty?: number }>('PATCH', `/api/inventory/${line.id}`, {
      token, body: { qty: committed - 1 },
    });
    expect(tooLow.status).toBe(409);
    expect(tooLow.body.committedQty).toBe(committed);
    expect((await api('PATCH', `/api/inventory/${line.id}`, { token, body: { status: 'Done' } })).status).toBe(409);
    expect((await api('PATCH', `/api/inventory/${line.id}`, { token, body: { qty: committed } })).status).toBe(200);

    // PO editor: the same floor, naming the sell order to a manager.
    const orderId = await lineOrder(line.id);
    const po = await api<{ sellOrderIds?: string[]; offendingLineIds?: string[] }>(
      'PATCH', `/api/orders/${orderId}`, { token, body: { lines: [{ id: line.id, qty: committed - 1 }] } });
    expect(po.status).toBe(409);
    expect(po.body.sellOrderIds).toEqual([so]);
    expect(po.body.offendingLineIds).toEqual([line.id]);
  });

  it('keeps the PO on what was bought when part of a line sells', async () => {
    const { token } = await loginAs(ALEX);
    const line = await freeSellableLine(token, 3);
    const orderId = await lineOrder(line.id);
    type Detail = { order: { lines: { id: string; qty: number }[] } };
    type Row = { id: string; qty: number };
    const poQty = async () =>
      (await api<Detail>('GET', `/api/orders/${orderId}`, { token })).body.order.lines.find(l => l.id === line.id)!.qty;
    const listQty = async () =>
      (await api<{ orders: Row[] }>('GET', '/api/orders?limit=200&status=Reviewing', { token })).body.orders.find(o => o.id === orderId)?.qty;
    const unitsBefore = await listQty();
    expect(unitsBefore).toBeGreaterThan(0);

    const so = await createSellOrderOn(token, line.id, 'PN-RECOUNT', 1);
    await signOffAll(so);
    expect((await api('POST', `/api/sell-orders/${so}/status`, { token, body: { to: 'Done', note: 'paid' } })).status)
      .toBe(200);
    const sold = await lineQty(line.id);
    expect(sold).toEqual({ qty: line.qty - 1, qty_purchased: line.qty });
    expect(await poQty()).toBe(line.qty);
    expect(await listQty()).toBe(unitsBefore);

    // Echoing the bought qty back is no edit.
    expect((await api('PATCH', `/api/orders/${orderId}`, {
      token, body: { lines: [{ id: line.id, qty: line.qty }] },
    })).status).toBe(200);
    expect(await lineQty(line.id)).toEqual(sold);

    // A PO qty is what was bought; the stock moves with it and the sale stays.
    expect((await api('PATCH', `/api/orders/${orderId}`, {
      token, body: { lines: [{ id: line.id, qty: line.qty + 2, expectQty: line.qty }] },
    })).status).toBe(200);
    expect(await lineQty(line.id)).toEqual({ qty: sold.qty + 2, qty_purchased: line.qty + 2 });
    const events = (await api<{ events: { kind: string; detail: { lineId?: string; changes?: unknown[] } }[] }>(
      'GET', `/api/orders/${orderId}/events`, { token })).body.events;
    expect(events.filter(e => e.kind === 'line_edited' && e.detail.lineId === line.id).at(-1)?.detail.changes)
      .toContainEqual({ field: 'qty', from: line.qty, to: line.qty + 2 });

    // Not below what sold.
    const below = await api<{ error: string }>('PATCH', `/api/orders/${orderId}`, {
      token, body: { lines: [{ id: line.id, qty: 0, expectQty: line.qty + 2 }] },
    });
    expect(below.status).toBe(409);
    expect(below.body.error).toMatch(/1 sold already/);
    expect(await lineQty(line.id)).toEqual({ qty: sold.qty + 2, qty_purchased: line.qty + 2 });

    // The inventory editor still recounts the stock.
    expect((await api('PATCH', `/api/inventory/${line.id}`, { token, body: { qty: sold.qty } })).status).toBe(200);
    expect(await lineQty(line.id)).toEqual({ qty: sold.qty, qty_purchased: line.qty });
  });

  it('refuses a qty change on a sold-out line and keeps what was bought', async () => {
    const { token } = await loginAs(ALEX);
    const line = await freeSellableLine(token, 3);
    const orderId = await lineOrder(line.id);
    for (const [pn, n] of [['PN-A', 1], ['PN-B', line.qty - 1]] as const) {
      const so = await createSellOrderOn(token, line.id, pn, n);
      await signOffAll(so);
      expect((await api('POST', `/api/sell-orders/${so}/status`, { token, body: { to: 'Done', note: 'paid' } })).status)
        .toBe(200);
    }
    const after = await lineQty(line.id);
    expect(after.qty_purchased).toBe(line.qty);

    type Detail = { order: { lines: { id: string; qty: number }[] } };
    const d = await api<Detail>('GET', `/api/orders/${orderId}`, { token });
    expect(d.body.order.lines.find(l => l.id === line.id)!.qty).toBe(line.qty);

    const moved = await api<{ error: string }>('PATCH', `/api/orders/${orderId}`, {
      token, body: { lines: [{ id: line.id, qty: line.qty + 1 }] },
    });
    expect(moved.status).toBe(409);
    expect(moved.body.error).toMatch(/sold out/);
    expect(await lineQty(line.id)).toEqual(after);
  });
});

describe('the PO qty of a line that has sold', () => {
  beforeEach(async () => { await resetDb(); });

  // The seed's DDR5 RAM has no serials, and serialIssue refuses any qty edit
  // on such a line, so a random pick of one turned these tests into 400s.
  async function freeSellableLine(token: string, minQty: number) {
    const skip = new Set<string>();
    for (;;) {
      const line = await freeSellableLineAny(token, minQty, skip);
      const [r] = await getTestDb()<{ category: string; generation: string | null }[]>`
        SELECT category, generation FROM order_lines WHERE id = ${line.id}`;
      if (!(r.category === 'RAM' && (r.generation ?? '').trim().toUpperCase() === 'DDR5')) return line;
      skip.add(line.id);
    }
  }

  type DetailLine = { id: string; qty: number; stockQty: number; sellPrice: number | null };
  const detailLine = async (token: string, orderId: string, lineId: string) =>
    (await api<{ order: { lines: DetailLine[] } }>('GET', `/api/orders/${orderId}`, { token }))
      .body.order.lines.find(l => l.id === lineId)!;
  const sell = async (token: string, lineId: string, pn: string, n: number) => {
    const so = await createSellOrderOn(token, lineId, pn, n);
    await signOffAll(so);
    expect((await api('POST', `/api/sell-orders/${so}/status`, { token, body: { to: 'Done', note: 'paid' } })).status)
      .toBe(200);
    return so;
  };
  const patchLine = (token: string, orderId: string, line: Record<string, unknown>) =>
    api<{ error: string; code?: string }>('PATCH', `/api/orders/${orderId}`, { token, body: { lines: [line] } });
  const lineRow = async (lineId: string) => {
    const [r] = await getTestDb()<{ qty: number; qty_purchased: number | null; status: string; sell_price: number | null }[]>`
      SELECT qty, qty_purchased, status, sell_price::float AS sell_price FROM order_lines WHERE id = ${lineId}`;
    return r;
  };

  // Bought 10, 2 sold: the PO says 10, the shelf holds 8.
  async function partlySold(token: string) {
    const line = await freeSellableLine(token, 1);
    expect((await api('PATCH', `/api/inventory/${line.id}`, { token, body: { qty: 10 } })).status).toBe(200);
    const orderId = await lineOrder(line.id);
    const so = await sell(token, line.id, 'PN-PART', 2);
    expect(await lineQty(line.id)).toEqual({ qty: 8, qty_purchased: 10 });
    return { id: line.id, orderId, so };
  }

  it('box-checks against the stock and applies a count back as what was bought', async () => {
    const { token } = await loginAs(ALEX);
    const { id, orderId } = await partlySold(token);
    const d = await detailLine(token, orderId, id);
    expect(d).toMatchObject({ qty: 10, stockQty: 8 });

    // Ticking at the default count, the stock, is accepted.
    expect((await api('PUT', `/api/orders/${orderId}/checks/${id}`, {
      token, body: { counted: d.stockQty, checked: true },
    })).status).toBe(200);

    // Apply 7 counted: bought = 7 + the 2 sold.
    const counted = 7;
    expect((await patchLine(token, orderId, {
      id, qty: counted + (d.qty - d.stockQty), expectQty: d.qty,
    })).status).toBe(200);
    expect(await lineQty(id)).toEqual({ qty: 7, qty_purchased: 9 });
  });

  it('refuses a qty edit without the qty the page loaded, or a stale one, once something sold', async () => {
    const { token } = await loginAs(ALEX);
    const { id, orderId } = await partlySold(token);

    // A page from before qty meant "bought" sends the stock it showed.
    const old = await patchLine(token, orderId, { id, qty: 8, sellPrice: 50 });
    expect(old.status).toBe(409);
    expect(old.body.code).toBe('qtyStale');
    expect(old.body.error).toMatch(/Reload this PO/);
    const stale = await patchLine(token, orderId, { id, qty: 11, expectQty: 9 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('qtyStale');
    expect(await lineQty(id)).toEqual({ qty: 8, qty_purchased: 10 });

    // An echo of the bought qty is no qty edit, with or without expectQty.
    expect((await patchLine(token, orderId, { id, qty: 10, sellPrice: 51 })).status).toBe(200);
    expect(await lineRow(id)).toMatchObject({ qty: 8, qty_purchased: 10, sell_price: 51 });
  });

  it('refuses a count applied against stock a sale has moved since', async () => {
    const { token } = await loginAs(ALEX);
    const { id, orderId } = await partlySold(token);
    const d = await detailLine(token, orderId, id);
    // Another sale after the page loaded: the shelf now holds 7, not 8.
    await sell(token, id, 'PN-PART-2', 1);
    const r = await patchLine(token, orderId, {
      id, qty: 5 + (d.qty - d.stockQty), expectQty: d.qty, expectStockQty: d.stockQty,
    });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('qtyStale');
    expect(await lineQty(id)).toEqual({ qty: 7, qty_purchased: 10 });
  });

  it('zeroes a partly sold line with serials down to what sold', async () => {
    const { token } = await loginAs(ALEX);
    const { id, orderId } = await partlySold(token);
    const serials = Array.from({ length: 10 }, (_, i) => `SN-ZERO-${i}`).join('\n');
    await getTestDb()`UPDATE order_lines SET serial_number = ${serials} WHERE id = ${id}`;
    const r = await patchLine(token, orderId, { id, qty: 2, expectQty: 10, expectStockQty: 8 });
    expect(r.status).toBe(200);
    expect(await lineQty(id)).toEqual({ qty: 0, qty_purchased: 2 });
  });

  it('still takes a bare qty on a line nothing has sold from', async () => {
    const { token } = await loginAs(ALEX);
    // From 2, the first edit leaves 1 and the stale one below changes nothing.
    const line = await freeSellableLine(token, 3);
    const orderId = await lineOrder(line.id);
    expect((await patchLine(token, orderId, { id: line.id, qty: line.qty - 1 })).status).toBe(200);
    expect(await lineQty(line.id)).toEqual({ qty: line.qty - 1, qty_purchased: null });
    // A stale expectQty is refused there too.
    const stale = await patchLine(token, orderId, { id: line.id, qty: 1, expectQty: line.qty });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('qtyStale');
  });

  for (const how of ['sold out in one sale', 'hand-set to Sold'] as const) {
    it(`refuses a qty change on a line ${how}, and takes an echo`, async () => {
      const { token } = await loginAs(ALEX);
      const line = await freeSellableLine(token, 2);
      const orderId = await lineOrder(line.id);
      if (how === 'sold out in one sale') {
        await sell(token, line.id, 'PN-ALL', line.qty);
      } else {
        expect((await api('PATCH', `/api/inventory/${line.id}`, { token, body: { status: 'Sold' } })).status)
          .toBe(200);
      }
      const before = await lineRow(line.id);
      expect(before).toMatchObject({ status: 'Sold', qty_purchased: null });
      const bought = (await detailLine(token, orderId, line.id)).qty;
      expect(bought).toBe(line.qty);

      for (const qty of [bought + 1, 0]) {
        for (const extra of [{}, { expectQty: bought }]) {
          const r = await patchLine(token, orderId, { id: line.id, qty, ...extra });
          expect(r.status).toBe(409);
          expect(r.body.error).toMatch(/sold out/);
        }
      }
      expect(await lineRow(line.id)).toEqual(before);

      expect((await patchLine(token, orderId, { id: line.id, qty: bought, sellPrice: 77 })).status).toBe(200);
      expect(await lineRow(line.id)).toEqual({ ...before, sell_price: 77 });
    });
  }

  it('frees qty_purchased when a reopen gives every unit back', async () => {
    const { token } = await loginAs(ALEX);
    const { id, orderId, so } = await partlySold(token);
    expect((await api('POST', `/api/sell-orders/${so}/status`, {
      token, body: { to: 'Awaiting payment', from: 'Done', note: 'wrong price' },
    })).status).toBe(200);
    expect(await lineQty(id)).toEqual({ qty: 10, qty_purchased: null });

    // Down to what the reopened sale still holds: nothing is sold, so
    // nothing is kept apart from the stock.
    expect((await patchLine(token, orderId, { id, qty: 2, expectQty: 10 })).status).toBe(200);
    expect(await lineQty(id)).toEqual({ qty: 2, qty_purchased: null });
  });

  it('takes a line reopened before qty_purchased was freed down to 0', async () => {
    const { token } = await loginAs(ALEX);
    const line = await freeSellableLine(token, 2);
    const orderId = await lineOrder(line.id);
    await getTestDb()`UPDATE order_lines SET qty_purchased = qty WHERE id = ${line.id}`;
    // Nothing sold: a page from before still means the same number.
    expect((await patchLine(token, orderId, { id: line.id, qty: 0 })).status).toBe(200);
    expect(await lineQty(line.id)).toEqual({ qty: 0, qty_purchased: null });
  });

  it('frees qty_purchased when an inventory recount leaves nothing sold', async () => {
    const { token } = await loginAs(ALEX);
    const line = await freeSellableLine(token, 2);
    await getTestDb()`UPDATE order_lines SET qty_purchased = qty WHERE id = ${line.id}`;
    expect((await api('PATCH', `/api/inventory/${line.id}`, { token, body: { qty: 1 } })).status).toBe(200);
    expect(await lineQty(line.id)).toEqual({ qty: 1, qty_purchased: null });
  });
});

describe('moving a whole line a Draft names', () => {
  beforeEach(async () => { await resetDb(); });

  it('names the drafts first and moves once confirmed', async () => {
    const { token } = await loginAs(ALEX);
    const line = await freeSellableLine(token, 1);
    const draft = await createSellOrderOn(token, line.id, 'PN-DRAFT', 1);
    const to = await otherWarehouse(token, line.id);
    const body = { toWarehouseId: to, lines: [{ id: line.id, qty: line.qty }] };

    const asked = await api<{ needsConfirm?: boolean; drafts?: string[] }>(
      'POST', '/api/inventory/transfer', { token, body });
    expect(asked.status).toBe(409);
    expect(asked.body).toMatchObject({ needsConfirm: true, drafts: [draft] });
    expect((await lineQty(line.id)).qty).toBe(line.qty);

    const moved = await api('POST', '/api/inventory/transfer', { token, body: { ...body, confirmDrafts: true } });
    expect(moved.status).toBe(200);
  });

  it('does not ask about a draft that holds the line only at 0', async () => {
    const { token } = await loginAs(ALEX);
    const line = await freeSellableLine(token, 1);
    const draft = await createSellOrderOn(token, line.id, 'PN-DRAFT0', 1);
    await getTestDb()`UPDATE sell_order_lines SET qty = 0 WHERE sell_order_id = ${draft}`;
    const to = await otherWarehouse(token, line.id);

    const moved = await api('POST', '/api/inventory/transfer', {
      token, body: { toWarehouseId: to, lines: [{ id: line.id, qty: line.qty }] },
    });
    expect(moved.status).toBe(200);
  });
});

describe('POST /api/orders/:id/total-cost/follow-lines', () => {
  beforeEach(async () => { await resetDb(); });

  it('lets a manager drop a pinned lot price, and audits it', async () => {
    const { token } = await loginAs(ALEX);
    const sql = getTestDb();
    const [po] = await sql<{ id: string; sum: number }[]>`
      SELECT o.id, SUM(COALESCE(l.qty_purchased, l.qty) * l.unit_cost)::float AS sum
      FROM orders o JOIN order_lines l ON l.order_id = o.id
      WHERE o.archived_at IS NULL
      GROUP BY o.id ORDER BY o.id LIMIT 1`;
    await sql`UPDATE orders SET total_cost = ${po.sum + 100} WHERE id = ${po.id}`;

    type Detail = { order: { goodsFollowsLines?: boolean; totalCost: number | null } };
    expect((await api<Detail>('GET', `/api/orders/${po.id}`, { token })).body.order.goodsFollowsLines).toBe(false);

    const { token: purchaser } = await loginAs(MARCUS);
    expect((await api('POST', `/api/orders/${po.id}/total-cost/follow-lines`, { token: purchaser, body: {} })).status)
      .toBe(403);

    const r = await api<{ totalCost: number }>('POST', `/api/orders/${po.id}/total-cost/follow-lines`, { token, body: {} });
    expect(r.status).toBe(200);
    expect(r.body.totalCost).toBeCloseTo(po.sum, 2);
    const after = await api<Detail>('GET', `/api/orders/${po.id}`, { token });
    expect(after.body.order.goodsFollowsLines).toBe(true);

    const events = await api<{ events: { kind: string; detail: { changes?: { field: string }[] } }[] }>(
      'GET', `/api/orders/${po.id}/events`, { token });
    expect(events.body.events.some((e) => e.kind === 'meta_changed'
      && e.detail.changes?.some((ch) => ch.field === 'total_cost'))).toBe(true);
  });

  it('refuses on an archived PO and leaves its lot price pinned', async () => {
    const { token } = await loginAs(ALEX);
    const sql = getTestDb();
    const [po] = await sql<{ id: string; sum: number }[]>`
      SELECT o.id, SUM(COALESCE(l.qty_purchased, l.qty) * l.unit_cost)::float AS sum
      FROM orders o JOIN order_lines l ON l.order_id = o.id
      WHERE o.archived_at IS NULL
      GROUP BY o.id ORDER BY o.id LIMIT 1`;
    const pinned = po.sum + 100;
    await sql`UPDATE orders SET total_cost = ${pinned}, archived_at = NOW() WHERE id = ${po.id}`;

    const r = await api<{ error: string }>('POST', `/api/orders/${po.id}/total-cost/follow-lines`, { token, body: {} });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/archived/i);
    const [row] = await sql<{ total_cost: number }[]>`SELECT total_cost::float AS total_cost FROM orders WHERE id = ${po.id}`;
    expect(row!.total_cost).toBeCloseTo(pinned, 2);
  });

  it('reports a partly sold PO whose total mirrors what was bought as following its lines', async () => {
    const { token } = await loginAs(ALEX);
    const line = await freeSellableLine(token, 3);
    const so = await createSellOrderOn(token, line.id, 'PN-MIRROR', 1);
    await signOffAll(so);
    expect((await api('POST', `/api/sell-orders/${so}/status`, { token, body: { to: 'Done', note: 'paid' } })).status)
      .toBe(200);
    const orderId = await lineOrder(line.id);
    const d = await api<{ order: { goodsFollowsLines?: boolean } }>('GET', `/api/orders/${orderId}`, { token });
    expect(d.body.order.goodsFollowsLines).toBe(true);
  });
});
