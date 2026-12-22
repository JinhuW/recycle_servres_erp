import { describe, it, expect, beforeEach } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';

type InvRow = { id: string; status: string; warehouse_id: string | null; qty: number };
const WAREHOUSES = ['WH-LA1', 'WH-DAL', 'WH-NJ2', 'WH-HK', 'WH-AMS'];

// The seed already commits some lines to Shipped sell orders, and transfer,
// reopen and discard correctly 409 on those. Seed ids are random, so which
// line sorts first varies per run — without this the suite passed or failed
// by luck of the draw.
async function committedLineIds(): Promise<Set<string>> {
  return new Set(
    (await getTestDb()`
      SELECT sl.inventory_id AS id
        FROM sell_order_lines sl
        JOIN sell_orders so ON so.id = sl.sell_order_id
       WHERE so.status = ANY(${['Shipped', 'Awaiting payment']}::text[])
    ` as unknown as Array<{ id: string }>).map((r) => r.id),
  );
}

type Moved = { id: string; from: string; to: string; orderId: string; status: string };

// `status` is the line's status before the move — what receive gives back.
async function transferOne(token: string, only?: 'Reviewing' | 'Done'): Promise<Moved> {
  const inv = await api<{ items: InvRow[] }>('GET', '/api/inventory', { token });
  const committed = await committedLineIds();
  const line = inv.body.items.find(
    (i) => (only ? i.status === only : i.status === 'Reviewing' || i.status === 'Done')
      && i.warehouse_id && !committed.has(i.id),
  );
  if (!line) throw new Error('no uncommitted sellable line in seed');
  const to = WAREHOUSES.find((w) => w !== line.warehouse_id)!;
  const r = await api<{ ok: true; transferOrderId: string }>(
    'POST', '/api/inventory/transfer',
    { token, body: { confirmDrafts: true, toWarehouseId: to, lines: [{ id: line.id, qty: line.qty }] } },
  );
  expect(r.status).toBe(200);
  expect(typeof r.body.transferOrderId).toBe('string');
  return { id: line.id, from: line.warehouse_id!, to, orderId: r.body.transferOrderId, status: line.status };
}

describe('migration 0028 — transfer_orders schema', () => {
  beforeEach(async () => { await resetDb(); });

  it('creates transfer_orders and order_lines.transfer_order_id', async () => {
    const db = getTestDb();
    const t = await db`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'transfer_orders' AND table_schema = 'public' ORDER BY column_name
    `;
    const cols = t.map((r: { column_name: string }) => r.column_name);
    expect(cols).toEqual(expect.arrayContaining([
      'id', 'from_warehouse_id', 'to_warehouse_id', 'note',
      'created_by', 'created_at', 'status', 'received_at', 'received_by',
    ]));
    const ol = await db`
      SELECT 1 AS ok FROM information_schema.columns
      WHERE table_name = 'order_lines' AND column_name = 'transfer_order_id' AND table_schema = 'public'
    `;
    expect(ol.length).toBe(1);
  });
});

describe('POST /api/inventory/transfer — creates a transfer order', () => {
  beforeEach(async () => { await resetDb(); });

  it('creates one TO-<n> order and links the moved line', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await transferOne(token);
    expect(moved.orderId).toMatch(/^TO-\d+$/);

    const db = getTestDb();
    const ord = (await db`SELECT * FROM transfer_orders WHERE id = ${moved.orderId}`)[0] as
      Record<string, unknown>;
    expect(ord).toBeDefined();
    expect(ord.status).toBe('Pending');
    expect(ord.to_warehouse_id).toBe(moved.to);
    expect(ord.from_warehouse_id).toBe(moved.from);
    expect(ord.received_at).toBeNull();

    const ln = (await db`SELECT transfer_order_id FROM order_lines WHERE id = ${moved.id}`)[0] as
      { transfer_order_id: string };
    expect(ln.transfer_order_id).toBe(moved.orderId);

    const ev = (await db`
      SELECT detail FROM inventory_events
      WHERE order_line_id = ${moved.id} AND kind = 'transferred'
      ORDER BY created_at DESC LIMIT 1
    `)[0] as { detail: Record<string, unknown> };
    expect(ev.detail.transfer_order_id).toBe(moved.orderId);
  });

  it('records prior_status on the transferred event', async () => {
    const { token } = await loginAs(ALEX);
    const db = getTestDb();
    const before = (await db`
      SELECT l.id, l.status, l.qty, COALESCE(l.warehouse_id, o.warehouse_id) AS wh
      FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE l.status IN ('Reviewing','Done') AND COALESCE(l.warehouse_id, o.warehouse_id) IS NOT NULL
        AND NOT (l.id = ANY(${[...await committedLineIds()]}::uuid[]))
      LIMIT 1
    `)[0] as { id: string; status: string; qty: number; wh: string };
    const to = WAREHOUSES.find((w) => w !== before.wh)!;
    const r = await api<{ ok: true; transferOrderId: string }>(
      'POST', '/api/inventory/transfer',
      { token, body: { confirmDrafts: true, toWarehouseId: to, lines: [{ id: before.id, qty: before.qty }] } },
    );
    expect(r.status).toBe(200);
    const ev = (await db`
      SELECT detail FROM inventory_events
      WHERE order_line_id = ${before.id} AND kind = 'transferred' ORDER BY created_at DESC LIMIT 1
    `)[0] as { detail: Record<string, unknown> };
    expect(ev.detail.prior_status).toBe(before.status);
  });

  it('400 for a malformed line id or the same line twice', async () => {
    const { token } = await loginAs(ALEX);
    const bad = await api<{ error: string }>('POST', '/api/inventory/transfer', {
      token, body: { confirmDrafts: true, toWarehouseId: 'WH-LA1', lines: [{ id: 'not-a-uuid', qty: 1 }] },
    });
    expect(bad.status).toBe(400);
    const inv = await api<{ items: InvRow[] }>('GET', '/api/inventory', { token });
    const any = inv.body.items[0];
    const to = WAREHOUSES.find((w) => w !== any.warehouse_id)!;
    const dup = await api<{ error: string }>('POST', '/api/inventory/transfer', {
      token, body: { confirmDrafts: true, toWarehouseId: to, lines: [{ id: any.id, qty: 1 }, { id: any.id.toUpperCase(), qty: 1 }] },
    });
    expect(dup.status).toBe(400);
    expect(dup.body.error).toMatch(/more than once/);
  });

  it('uses NULL from_warehouse_id when sources differ', async () => {
    const { token } = await loginAs(ALEX);
    const inv = await api<{ items: InvRow[] }>('GET', '/api/inventory', { token });
    const committed = await committedLineIds();
    const sellable = inv.body.items.filter(
      (i) => (i.status === 'Reviewing' || i.status === 'Done') && i.warehouse_id && !committed.has(i.id),
    );
    const a = sellable[0]!;
    const b = sellable.find((i) => i.warehouse_id !== a.warehouse_id);
    if (!b) return; // seed lacked two distinct-source sellable lines — nothing to assert
    const to = WAREHOUSES.find((w) => w !== a.warehouse_id && w !== b.warehouse_id)!;
    const r = await api<{ ok: true; transferOrderId: string }>(
      'POST', '/api/inventory/transfer',
      { token, body: { confirmDrafts: true, toWarehouseId: to, lines: [
        { id: a.id, qty: a.qty }, { id: b.id, qty: b.qty },
      ] } },
    );
    expect(r.status).toBe(200);
    const db = getTestDb();
    const ord = (await db`SELECT from_warehouse_id FROM transfer_orders WHERE id = ${r.body.transferOrderId}`)[0] as
      { from_warehouse_id: string | null };
    expect(ord.from_warehouse_id).toBeNull();
  });

  it('a partial move\'s clone keeps the source\'s Chip #', async () => {
    const { token } = await loginAs(ALEX);
    const db = getTestDb();
    const src = (await db`
      SELECT l.id, COALESCE(l.warehouse_id, o.warehouse_id) AS wh
      FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE l.status IN ('Reviewing','Done') AND o.archived_at IS NULL
        AND COALESCE(l.warehouse_id, o.warehouse_id) IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sell_order_lines sl WHERE sl.inventory_id = l.id)
      LIMIT 1
    `)[0] as { id: string; wh: string };
    await db`UPDATE order_lines SET qty = 5, chip_number = 'VPP' WHERE id = ${src.id}`;
    const to = WAREHOUSES.find((w) => w !== src.wh)!;
    const r = await api<{ ok: true; transferOrderId: string }>(
      'POST', '/api/inventory/transfer',
      { token, body: { confirmDrafts: true, toWarehouseId: to, lines: [{ id: src.id, qty: 2 }] } },
    );
    expect(r.status).toBe(200);
    const clone = (await db`
      SELECT chip_number, qty FROM order_lines WHERE transfer_order_id = ${r.body.transferOrderId}
    `)[0] as { chip_number: string | null; qty: number };
    expect(clone).toEqual({ chip_number: 'VPP', qty: 2 });
  });
});

describe('GET /api/inventory/transfer-orders', () => {
  beforeEach(async () => { await resetDb(); });

  it('403 for non-manager', async () => {
    const { token } = await loginAs(MARCUS);
    const r = await api('GET', '/api/inventory/transfer-orders', { token });
    expect(r.status).toBe(403);
  });

  it('default lists Pending orders with their lines + from/to enrichment', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await transferOne(token);
    const r = await api<{ orders: Array<{
      id: string; status: string; to_warehouse_id: string; from_warehouse_id: string | null;
      item_count: number; unit_count: number;
      lines: Array<{ id: string; from_wh: string | null; qty: number }>;
    }> }>('GET', '/api/inventory/transfer-orders', { token });
    expect(r.status).toBe(200);
    const ord = r.body.orders.find((o) => o.id === moved.orderId);
    expect(ord).toBeDefined();
    expect(ord!.status).toBe('Pending');
    expect(ord!.to_warehouse_id).toBe(moved.to);
    expect(ord!.item_count).toBe(1);
    expect(ord!.unit_count).toBeGreaterThanOrEqual(1);
    const line = ord!.lines.find((l) => l.id === moved.id);
    expect(line).toBeDefined();
    expect(line!.from_wh).toBe(moved.from);
  });

  it('pages with limit + cursor, never skipping rows created in the same millisecond', async () => {
    const { token } = await loginAs(ALEX);
    const db = getTestDb();
    // Microsecond-apart timestamps inside one millisecond: a cursor rounded to
    // a JS Date would skip the rows after the page boundary.
    await db`
      INSERT INTO transfer_orders (id, to_warehouse_id, status, created_at)
      SELECT 'TO-PAGE-' || g, 'WH-LA1', 'Pending',
             TIMESTAMPTZ '2030-01-01 00:00:00.123000+00' + make_interval(secs => g / 1000000.0)
      FROM generate_series(1, 7) g
    `;
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 20; page++) {
      const qs = `?status=all&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const r = await api<{ orders: Array<{ id: string; cursor_ts?: unknown }>; nextCursor: string | null }>(
        'GET', `/api/inventory/transfer-orders${qs}`, { token });
      expect(r.status).toBe(200);
      expect(r.body.orders.length).toBeLessThanOrEqual(3);
      expect(r.body.orders.every((o) => o.cursor_ts === undefined)).toBe(true);
      seen.push(...r.body.orders.map((o) => o.id));
      cursor = r.body.nextCursor;
      if (!cursor) break;
    }
    expect(cursor).toBeNull();
    const all = (await db`SELECT id FROM transfer_orders ORDER BY created_at DESC, id DESC`)
      .map((r) => (r as { id: string }).id);
    expect(seen).toEqual(all);
  });

  it('status=all includes the order; default (pending) does too while Pending', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await transferOne(token);
    const all = await api<{ orders: Array<{ id: string }> }>(
      'GET', '/api/inventory/transfer-orders?status=all', { token },
    );
    expect(all.body.orders.some((o) => o.id === moved.orderId)).toBe(true);
  });
});

describe('POST /api/inventory/transfer-orders/:id/receive', () => {
  beforeEach(async () => { await resetDb(); });

  it('403 for non-manager', async () => {
    const { token } = await loginAs(MARCUS);
    const r = await api('POST', '/api/inventory/transfer-orders/TO-forbidden-test/receive', { token });
    expect(r.status).toBe(403);
  });

  it('404 for unknown order', async () => {
    const { token } = await loginAs(ALEX);
    const r = await api('POST', '/api/inventory/transfer-orders/TO-999999/receive', { token });
    expect(r.status).toBe(404);
  });

  it('receives the whole order: lines back at their prior status, order Received', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await transferOne(token);
    const r = await api<{ ok: true; id: string }>(
      'POST', `/api/inventory/transfer-orders/${moved.orderId}/receive`, { token },
    );
    expect(r.status).toBe(200);

    const db = getTestDb();
    const ord = (await db`SELECT status, received_at, received_by FROM transfer_orders WHERE id = ${moved.orderId}`)[0] as
      { status: string; received_at: string | null; received_by: string | null };
    expect(ord.status).toBe('Received');
    expect(ord.received_at).not.toBeNull();
    expect(ord.received_by).not.toBeNull();
    const ln = (await db`SELECT status FROM order_lines WHERE id = ${moved.id}`)[0] as { status: string };
    expect(ln.status).toBe(moved.status);
    const ev = (await db`
      SELECT detail FROM inventory_events
      WHERE order_line_id = ${moved.id} AND kind = 'received' ORDER BY created_at DESC LIMIT 1
    `)[0] as { detail: Record<string, unknown> };
    expect(ev.detail.transfer_order_id).toBe(moved.orderId);
    expect(ev.detail.at).toBe(moved.to);
    expect(ev.detail).toMatchObject({ field: 'status', from: 'In Transit', to: moved.status });

    const pend = await api<{ orders: Array<{ id: string }> }>(
      'GET', '/api/inventory/transfer-orders', { token },
    );
    expect(pend.body.orders.some((o) => o.id === moved.orderId)).toBe(false);
    const recv = await api<{ orders: Array<{ id: string }> }>(
      'GET', '/api/inventory/transfer-orders?status=received', { token },
    );
    expect(recv.body.orders.some((o) => o.id === moved.orderId)).toBe(true);
  });

  it('a Reviewing line comes back Reviewing, not promoted to Done', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await transferOne(token, 'Reviewing');
    expect((await api('POST', `/api/inventory/transfer-orders/${moved.orderId}/receive`, { token })).status)
      .toBe(200);
    const ln = (await getTestDb()`SELECT status FROM order_lines WHERE id = ${moved.id}`)[0] as { status: string };
    expect(ln.status).toBe('Reviewing');
  });

  it('after a reopen, receive restores the status the line had at the reopen', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await transferOne(token, 'Reviewing');
    const db = getTestDb();
    await api('POST', `/api/inventory/transfer-orders/${moved.orderId}/receive`, { token });
    // The PO moved the received line on before the transfer was reopened.
    await db`UPDATE order_lines SET status = 'Done' WHERE id = ${moved.id}`;
    expect((await api('POST', `/api/inventory/transfer-orders/${moved.orderId}/reopen`, { token })).status)
      .toBe(200);
    expect((await api('POST', `/api/inventory/transfer-orders/${moved.orderId}/receive`, { token })).status)
      .toBe(200);
    const ln = (await db`SELECT status FROM order_lines WHERE id = ${moved.id}`)[0] as { status: string };
    expect(ln.status).toBe('Done');
  });

  it('400 when the order is already Received', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await transferOne(token);
    await api('POST', `/api/inventory/transfer-orders/${moved.orderId}/receive`, { token });
    const again = await api('POST', `/api/inventory/transfer-orders/${moved.orderId}/receive`, { token });
    expect(again.status).toBe(400);
  });
});

describe('POST /api/inventory/transfer-orders/:id/receive — counted per line', () => {
  beforeEach(async () => { await resetDb(); });

  // A whole move of an uncommitted sellable line holding at least 3 units.
  async function moveMulti(token: string): Promise<Moved & { qty: number }> {
    const inv = await api<{ items: InvRow[] }>('GET', '/api/inventory', { token });
    const committed = await committedLineIds();
    const line = inv.body.items.find(
      (i) => (i.status === 'Reviewing' || i.status === 'Done') && i.warehouse_id && i.qty >= 3 && !committed.has(i.id),
    );
    if (!line) throw new Error('no multi-unit sellable line in seed');
    const to = WAREHOUSES.find((w) => w !== line.warehouse_id)!;
    const r = await api<{ transferOrderId: string }>('POST', '/api/inventory/transfer', {
      token, body: { confirmDrafts: true, toWarehouseId: to, lines: [{ id: line.id, qty: line.qty }] },
    });
    expect(r.status).toBe(200);
    return { id: line.id, from: line.warehouse_id!, to, orderId: r.body.transferOrderId, status: line.status, qty: line.qty };
  }

  it('a short count lands what arrived and leaves the rest in transit, order still Pending', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await moveMulti(token);
    const r = await api<{ ok: true; status: string }>(
      'POST', `/api/inventory/transfer-orders/${moved.orderId}/receive`,
      { token, body: { lines: [{ id: moved.id, qty: 2 }] } },
    );
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('Pending');

    const db = getTestDb();
    const rows = await db`
      SELECT id, qty, status, warehouse_id FROM order_lines WHERE transfer_order_id = ${moved.orderId} ORDER BY status
    ` as unknown as Array<{ id: string; qty: number; status: string; warehouse_id: string }>;
    expect(rows).toHaveLength(2);
    const transit = rows.find((x) => x.status === 'In Transit')!;
    const landed = rows.find((x) => x.status !== 'In Transit')!;
    expect(transit.id).toBe(moved.id);
    expect(transit.qty).toBe(moved.qty - 2);
    expect(landed.qty).toBe(2);
    expect(landed.status).toBe(moved.status);
    expect(landed.warehouse_id).toBe(moved.to);
    const ord = (await db`SELECT status FROM transfer_orders WHERE id = ${moved.orderId}`)[0] as { status: string };
    expect(ord.status).toBe('Pending');

    // Both halves still list under the order.
    const list = await api<{ orders: Array<{ id: string; lines: Array<{ id: string; qty: number }> }> }>(
      'GET', '/api/inventory/transfer-orders', { token },
    );
    const o = list.body.orders.find((x) => x.id === moved.orderId)!;
    expect(o.lines.map((l) => l.qty).sort()).toEqual([2, moved.qty - 2].sort());

    // Counting the rest closes the order.
    const rest = await api<{ status: string }>(
      'POST', `/api/inventory/transfer-orders/${moved.orderId}/receive`,
      { token, body: { lines: [{ id: moved.id, qty: moved.qty - 2 }] } },
    );
    expect(rest.status).toBe(200);
    expect(rest.body.status).toBe('Received');
    const after = (await db`SELECT status FROM order_lines WHERE id = ${moved.id}`)[0] as { status: string };
    expect(after.status).toBe(moved.status);
  });

  it('a full count per line behaves like receiving the whole order', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await moveMulti(token);
    const r = await api<{ status: string }>(
      'POST', `/api/inventory/transfer-orders/${moved.orderId}/receive`,
      { token, body: { lines: [{ id: moved.id, qty: moved.qty }] } },
    );
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('Received');
    const rows = await getTestDb()`SELECT qty, status FROM order_lines WHERE transfer_order_id = ${moved.orderId}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ qty: moved.qty, status: moved.status });
  });

  it('400 on a qty above what is in transit, a negative or fractional qty, a foreign line, or all zeros', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await moveMulti(token);
    const url = `/api/inventory/transfer-orders/${moved.orderId}/receive`;
    for (const lines of [
      [{ id: moved.id, qty: moved.qty + 1 }],
      [{ id: moved.id, qty: -1 }],
      [{ id: moved.id, qty: 1.5 }],
      [{ id: '00000000-0000-4000-8000-000000000000', qty: 1 }],
      [{ id: moved.id, qty: 0 }],
    ]) {
      const r = await api('POST', url, { token, body: { lines } });
      expect(r.status).toBe(400);
    }
    const ln = (await getTestDb()`SELECT qty, status FROM order_lines WHERE id = ${moved.id}`)[0] as { qty: number; status: string };
    expect(ln).toMatchObject({ qty: moved.qty, status: 'In Transit' });
  });

  it('discard after a reopen sends both halves of a split receipt home, units intact', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await moveMulti(token);
    const url = `/api/inventory/transfer-orders/${moved.orderId}`;
    await api('POST', url + '/receive', { token, body: { lines: [{ id: moved.id, qty: 1 }] } });
    await api('POST', url + '/receive', { token, body: { lines: [{ id: moved.id, qty: moved.qty - 1 }] } });
    expect((await api('POST', url + '/reopen', { token })).status).toBe(200);
    expect((await api('DELETE', url, { token })).status).toBe(200);
    const db = getTestDb();
    const ln = (await db`SELECT qty, status FROM order_lines WHERE id = ${moved.id}`)[0] as { qty: number; status: string };
    expect(ln.status).toBe(moved.status);
    const total = (await db`
      SELECT COALESCE(SUM(qty),0)::int AS n,
             COUNT(*) FILTER (WHERE status = 'In Transit' OR transfer_order_id IS NOT NULL)::int AS moving
        FROM order_lines
       WHERE order_id = (SELECT order_id FROM order_lines WHERE id = ${moved.id})
         AND product_no = (SELECT product_no FROM order_lines WHERE id = ${moved.id})
    `)[0] as { n: number; moving: number };
    expect(total).toEqual({ n: moved.qty, moving: 0 });
  });
});

describe('POST /api/inventory/transfer-orders/:id/reopen', () => {
  beforeEach(async () => { await resetDb(); });

  it('403 for non-manager', async () => {
    const { token } = await loginAs(MARCUS);
    const r = await api('POST', '/api/inventory/transfer-orders/TO-forbidden-test/reopen', { token });
    expect(r.status).toBe(403);
  });

  it('404 for unknown order', async () => {
    const { token } = await loginAs(ALEX);
    const r = await api('POST', '/api/inventory/transfer-orders/TO-999999/reopen', { token });
    expect(r.status).toBe(404);
  });

  it('400 when the order is not Received', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await transferOne(token); // still Pending
    const r = await api('POST', `/api/inventory/transfer-orders/${moved.orderId}/reopen`, { token });
    expect(r.status).toBe(400);
  });

  it('reverts a clean received order back to Pending / In Transit', async () => {
    const { token } = await loginAs(ALEX);
    // Pick a line NOT committed to any sell order so the reopen guard passes.
    const db = getTestDb();
    const clean = (await db`
      SELECT l.id, l.status, COALESCE(l.warehouse_id, o.warehouse_id) AS warehouse_id, l.qty
      FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE l.status IN ('Reviewing','Done')
        AND NOT EXISTS (SELECT 1 FROM sell_order_lines sl WHERE sl.inventory_id = l.id)
        AND COALESCE(l.warehouse_id, o.warehouse_id) IS NOT NULL
      LIMIT 1
    `)[0] as { id: string; status: string; warehouse_id: string; qty: number } | undefined;
    expect(clean).toBeDefined(); // seed has unsold lines
    const to = WAREHOUSES.find((w) => w !== clean!.warehouse_id)!;
    const tr = await api<{ ok: true; transferOrderId: string }>(
      'POST', '/api/inventory/transfer',
      { token, body: { confirmDrafts: true, toWarehouseId: to, lines: [{ id: clean!.id, qty: clean!.qty }] } },
    );
    expect(tr.status).toBe(200);
    const orderId = tr.body.transferOrderId;
    await api('POST', `/api/inventory/transfer-orders/${orderId}/receive`, { token });
    const r = await api<{ ok: true; id: string }>(
      'POST', `/api/inventory/transfer-orders/${orderId}/reopen`, { token },
    );
    expect(r.status).toBe(200);
    const ord = (await db`SELECT status, received_at FROM transfer_orders WHERE id = ${orderId}`)[0] as
      { status: string; received_at: string | null };
    expect(ord.status).toBe('Pending');
    expect(ord.received_at).toBeNull();
    const ln = (await db`SELECT status FROM order_lines WHERE id = ${clean!.id}`)[0] as { status: string };
    expect(ln.status).toBe('In Transit');
    const ev = (await db`
      SELECT detail FROM inventory_events
      WHERE order_line_id = ${clean!.id} AND kind = 'reopened' ORDER BY created_at DESC LIMIT 1
    `)[0] as { detail: Record<string, unknown> };
    expect(ev.detail.transfer_order_id).toBe(orderId);
  });

  // Reuse a seeded sell order (avoids fabricating sell_orders + its FKs); just
  // force its status and add a sell_order_lines row pointing at our line.
  async function attachSellOrder(inventoryId: string, status: string): Promise<string> {
    const db = getTestDb();
    const so = (await db`SELECT id FROM sell_orders ORDER BY created_at LIMIT 1`)[0] as
      { id: string } | undefined;
    expect(so).toBeDefined(); // seed has sell orders
    await db`UPDATE sell_orders SET status = ${status} WHERE id = ${so!.id}`;
    await db`INSERT INTO sell_order_lines (sell_order_id, inventory_id, category, label, qty, unit_price)
             VALUES (${so!.id}, ${inventoryId}, 'RAM', 'x', 1, 1)`;
    return so!.id;
  }

  it('409 (no writes) when a line is committed to a sell order', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await transferOne(token);
    await api('POST', `/api/inventory/transfer-orders/${moved.orderId}/receive`, { token });
    await attachSellOrder(moved.id, 'Shipped');
    const r = await api('POST', `/api/inventory/transfer-orders/${moved.orderId}/reopen`, { token });
    expect(r.status).toBe(409);
    const db = getTestDb();
    const ord = (await db`SELECT status FROM transfer_orders WHERE id = ${moved.orderId}`)[0] as
      { status: string };
    expect(ord.status).toBe('Received'); // unchanged — no writes
  });

  it('reopens despite a line sitting on a mere Draft sell order', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await transferOne(token);
    await api('POST', `/api/inventory/transfer-orders/${moved.orderId}/receive`, { token });
    // A draft is a proposal, not a claim — it must not strand the transfer order.
    await attachSellOrder(moved.id, 'Draft');
    const r = await api('POST', `/api/inventory/transfer-orders/${moved.orderId}/reopen`, { token });
    expect(r.status).toBe(200);
  });

  it('409 (no writes) when every line was re-transferred away', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await transferOne(token);
    await api('POST', `/api/inventory/transfer-orders/${moved.orderId}/receive`, { token });
    // Re-transfer the (now Done) line into a NEW order — this overwrites its
    // transfer_order_id, so the original order has zero lines left.
    // Use the full current qty so it's a full move (not a partial clone).
    const db = getTestDb();
    const ln = (await db`SELECT qty FROM order_lines WHERE id = ${moved.id}`)[0] as { qty: number };
    const to2 = WAREHOUSES.find((w) => w !== moved.to)!;
    const r2 = await api<{ ok: true; transferOrderId: string }>(
      'POST', '/api/inventory/transfer',
      { token, body: { confirmDrafts: true, toWarehouseId: to2, lines: [{ id: moved.id, qty: ln.qty }] } },
    );
    expect(r2.status).toBe(200);
    const r = await api('POST', `/api/inventory/transfer-orders/${moved.orderId}/reopen`, { token });
    expect(r.status).toBe(409);
    const ord = (await db`SELECT status FROM transfer_orders WHERE id = ${moved.orderId}`)[0] as
      { status: string };
    expect(ord.status).toBe('Received'); // unchanged — no writes
  });
});

describe('DELETE /api/inventory/transfer-orders/:id — discard', () => {
  beforeEach(async () => { await resetDb(); });

  it('403 for non-manager', async () => {
    const { token } = await loginAs(MARCUS);
    const r = await api('DELETE', '/api/inventory/transfer-orders/TO-1', { token });
    expect(r.status).toBe(403);
  });

  it('404 for unknown order', async () => {
    const { token } = await loginAs(ALEX);
    const r = await api('DELETE', '/api/inventory/transfer-orders/TO-999999', { token });
    expect(r.status).toBe(404);
  });

  it('400 when the order is not Pending', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await transferOne(token);
    await api('POST', `/api/inventory/transfer-orders/${moved.orderId}/receive`, { token });
    const r = await api('DELETE', `/api/inventory/transfer-orders/${moved.orderId}`, { token });
    expect(r.status).toBe(400);
  });

  it('full move: line returns to origin at its prior status, TO deleted', async () => {
    const { token } = await loginAs(ALEX);
    const db = getTestDb();
    const before = (await db`
      SELECT l.id, l.status, l.qty, COALESCE(l.warehouse_id, o.warehouse_id) AS wh
      FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE l.status IN ('Reviewing','Done')
        AND COALESCE(l.warehouse_id, o.warehouse_id) IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sell_order_lines sl WHERE sl.inventory_id = l.id)
      LIMIT 1
    `)[0] as { id: string; status: string; qty: number; wh: string };
    const to = WAREHOUSES.find((w) => w !== before.wh)!;
    const tr = await api<{ ok: true; transferOrderId: string }>(
      'POST', '/api/inventory/transfer',
      { token, body: { confirmDrafts: true, toWarehouseId: to, lines: [{ id: before.id, qty: before.qty }] } },
    );
    const orderId = tr.body.transferOrderId;

    const r = await api<{ ok: true; id: string }>(
      'DELETE', `/api/inventory/transfer-orders/${orderId}`, { token },
    );
    expect(r.status).toBe(200);

    const ln = (await db`SELECT status, warehouse_id, transfer_order_id FROM order_lines WHERE id = ${before.id}`)[0] as
      { status: string; warehouse_id: string | null; transfer_order_id: string | null };
    expect(ln.status).toBe(before.status);
    expect(ln.warehouse_id).toBe(before.wh);
    expect(ln.transfer_order_id).toBeNull();
    const gone = await db`SELECT id FROM transfer_orders WHERE id = ${orderId}`;
    expect(gone.length).toBe(0);
    const ev = (await db`
      SELECT detail FROM inventory_events
      WHERE order_line_id = ${before.id} AND kind = 'transfer_discarded' ORDER BY created_at DESC LIMIT 1
    `)[0] as { detail: Record<string, unknown> };
    expect(ev.detail.transfer_order_id).toBe(orderId);
  });

  it('mixed-source full move: each line returns to its own origin, TO deleted', async () => {
    const { token } = await loginAs(ALEX);
    const db = getTestDb();
    const sellable = (await db`
      SELECT l.id, l.status, l.qty, COALESCE(l.warehouse_id, o.warehouse_id) AS wh
      FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE l.status IN ('Reviewing','Done')
        AND COALESCE(l.warehouse_id, o.warehouse_id) IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sell_order_lines sl WHERE sl.inventory_id = l.id)
    `) as unknown as Array<{ id: string; status: string; qty: number; wh: string }>;
    const a = sellable[0];
    const b = sellable.find((l) => l.wh !== a?.wh);
    if (!a || !b) return; // seed lacked two distinct-source sellable lines — nothing to assert
    const to = WAREHOUSES.find((w) => w !== a.wh && w !== b.wh)!;
    const tr = await api<{ ok: true; transferOrderId: string }>(
      'POST', '/api/inventory/transfer',
      { token, body: { confirmDrafts: true, toWarehouseId: to, lines: [
        { id: a.id, qty: a.qty }, { id: b.id, qty: b.qty },
      ] } },
    );
    expect(tr.status).toBe(200);
    const orderId = tr.body.transferOrderId;
    const ord = (await db`SELECT from_warehouse_id FROM transfer_orders WHERE id = ${orderId}`)[0] as
      { from_warehouse_id: string | null };
    expect(ord.from_warehouse_id).toBeNull(); // genuinely mixed-source

    const r = await api<{ ok: true; id: string }>(
      'DELETE', `/api/inventory/transfer-orders/${orderId}`, { token },
    );
    expect(r.status).toBe(200);

    const lnA = (await db`SELECT warehouse_id, transfer_order_id FROM order_lines WHERE id = ${a.id}`)[0] as
      { warehouse_id: string | null; transfer_order_id: string | null };
    const lnB = (await db`SELECT warehouse_id, transfer_order_id FROM order_lines WHERE id = ${b.id}`)[0] as
      { warehouse_id: string | null; transfer_order_id: string | null };
    expect(lnA.warehouse_id).toBe(a.wh);
    expect(lnB.warehouse_id).toBe(b.wh);
    expect(lnA.transfer_order_id).toBeNull();
    expect(lnB.transfer_order_id).toBeNull();
    const gone = await db`SELECT id FROM transfer_orders WHERE id = ${orderId}`;
    expect(gone.length).toBe(0);
  });

  it('partial move: source qty restored, clone deleted, TO deleted', async () => {
    const { token } = await loginAs(ALEX);
    const db = getTestDb();
    const src = (await db`
      SELECT l.id, COALESCE(l.warehouse_id, o.warehouse_id) AS wh
      FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE l.status IN ('Reviewing','Done')
        AND COALESCE(l.warehouse_id, o.warehouse_id) IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sell_order_lines sl WHERE sl.inventory_id = l.id)
      LIMIT 1
    `)[0] as { id: string; wh: string };
    await db`UPDATE order_lines SET qty = 5 WHERE id = ${src.id}`;
    const to = WAREHOUSES.find((w) => w !== src.wh)!;
    const tr = await api<{ ok: true; transferOrderId: string }>(
      'POST', '/api/inventory/transfer',
      { token, body: { confirmDrafts: true, toWarehouseId: to, lines: [{ id: src.id, qty: 2 }] } },
    );
    const orderId = tr.body.transferOrderId;
    const clone = (await db`SELECT id FROM order_lines WHERE transfer_order_id = ${orderId}`)[0] as { id: string };
    expect(clone).toBeDefined();

    const r = await api('DELETE', `/api/inventory/transfer-orders/${orderId}`, { token });
    expect(r.status).toBe(200);

    const srcRow = (await db`SELECT qty FROM order_lines WHERE id = ${src.id}`)[0] as { qty: number };
    expect(srcRow.qty).toBe(5);
    const cloneGone = await db`SELECT id FROM order_lines WHERE id = ${clone.id}`;
    expect(cloneGone.length).toBe(0);
    const toGone = await db`SELECT id FROM transfer_orders WHERE id = ${orderId}`;
    expect(toGone.length).toBe(0);
  });

  it('partial move with consumed source: clone reverts standalone (fallback)', async () => {
    const { token } = await loginAs(ALEX);
    const db = getTestDb();
    const src = (await db`
      SELECT l.id, COALESCE(l.warehouse_id, o.warehouse_id) AS wh
      FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE l.status IN ('Reviewing','Done')
        AND COALESCE(l.warehouse_id, o.warehouse_id) IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sell_order_lines sl WHERE sl.inventory_id = l.id)
      LIMIT 1
    `)[0] as { id: string; wh: string };
    await db`UPDATE order_lines SET qty = 5 WHERE id = ${src.id}`;
    const to = WAREHOUSES.find((w) => w !== src.wh)!;
    const tr = await api<{ ok: true; transferOrderId: string }>(
      'POST', '/api/inventory/transfer',
      { token, body: { confirmDrafts: true, toWarehouseId: to, lines: [{ id: src.id, qty: 2 }] } },
    );
    const orderId = tr.body.transferOrderId;
    const clone = (await db`SELECT id FROM order_lines WHERE transfer_order_id = ${orderId}`)[0] as { id: string };
    const so = (await db`SELECT id FROM sell_orders ORDER BY created_at LIMIT 1`)[0] as { id: string };
    await db`INSERT INTO sell_order_lines (sell_order_id, inventory_id, category, label, qty, unit_price)
             VALUES (${so.id}, ${src.id}, 'RAM', 'x', 1, 1)`;

    const r = await api('DELETE', `/api/inventory/transfer-orders/${orderId}`, { token });
    expect(r.status).toBe(200);

    const cloneRow = (await db`SELECT warehouse_id, transfer_order_id, status FROM order_lines WHERE id = ${clone.id}`)[0] as
      { warehouse_id: string | null; transfer_order_id: string | null; status: string };
    expect(cloneRow.transfer_order_id).toBeNull();
    expect(cloneRow.warehouse_id).toBe(src.wh);
    expect(['Reviewing', 'Done']).toContain(cloneRow.status);
    const toGone = await db`SELECT id FROM transfer_orders WHERE id = ${orderId}`;
    expect(toGone.length).toBe(0);
  });

  // Merging deletes the clone, and the FK would null the sell order's link
  // to it: the draft keeps a line no stock backs and Done never consumes it.
  it('partial move whose clone is on a Draft sell order: clone reverts standalone, link kept', async () => {
    const { token } = await loginAs(ALEX);
    const db = getTestDb();
    const src = (await db`
      SELECT l.id, COALESCE(l.warehouse_id, o.warehouse_id) AS wh
      FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE l.status IN ('Reviewing','Done')
        AND COALESCE(l.warehouse_id, o.warehouse_id) IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sell_order_lines sl WHERE sl.inventory_id = l.id)
      LIMIT 1
    `)[0] as { id: string; wh: string };
    await db`UPDATE order_lines SET qty = 5 WHERE id = ${src.id}`;
    const to = WAREHOUSES.find((w) => w !== src.wh)!;
    const tr = await api<{ ok: true; transferOrderId: string }>(
      'POST', '/api/inventory/transfer',
      { token, body: { confirmDrafts: true, toWarehouseId: to, lines: [{ id: src.id, qty: 2 }] } },
    );
    const orderId = tr.body.transferOrderId;
    const clone = (await db`SELECT id FROM order_lines WHERE transfer_order_id = ${orderId}`)[0] as { id: string };
    const so = (await db`SELECT id FROM sell_orders ORDER BY created_at LIMIT 1`)[0] as { id: string };
    await db`UPDATE sell_orders SET status = 'Draft' WHERE id = ${so.id}`;
    const [sl] = await db<{ id: string }[]>`
      INSERT INTO sell_order_lines (sell_order_id, inventory_id, category, label, qty, unit_price)
      VALUES (${so.id}, ${clone.id}, 'RAM', 'x', 2, 1) RETURNING id`;

    const r = await api('DELETE', `/api/inventory/transfer-orders/${orderId}`, { token });
    expect(r.status).toBe(200);

    const cloneRow = (await db`SELECT qty, warehouse_id, transfer_order_id FROM order_lines WHERE id = ${clone.id}`)[0] as
      { qty: number; warehouse_id: string | null; transfer_order_id: string | null } | undefined;
    expect(cloneRow).toBeDefined();
    expect(cloneRow!.qty).toBe(2);
    expect(cloneRow!.transfer_order_id).toBeNull();
    expect(cloneRow!.warehouse_id).toBe(src.wh);
    const srcRow = (await db`SELECT qty FROM order_lines WHERE id = ${src.id}`)[0] as { qty: number };
    expect(srcRow.qty).toBe(3);
    const link = (await db`SELECT inventory_id FROM sell_order_lines WHERE id = ${sl!.id}`)[0] as { inventory_id: string | null };
    expect(link.inventory_id).toBe(clone.id);
  });

  it('409 (no writes) when a line is committed to a sell order', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await transferOne(token);
    const db = getTestDb();
    const so = (await db`SELECT id FROM sell_orders ORDER BY created_at LIMIT 1`)[0] as { id: string };
    await db`UPDATE sell_orders SET status = 'Shipped' WHERE id = ${so.id}`;
    await db`INSERT INTO sell_order_lines (sell_order_id, inventory_id, category, label, qty, unit_price)
             VALUES (${so.id}, ${moved.id}, 'RAM', 'x', 1, 1)`;
    const r = await api('DELETE', `/api/inventory/transfer-orders/${moved.orderId}`, { token });
    expect(r.status).toBe(409);
    const ord = (await db`SELECT status FROM transfer_orders WHERE id = ${moved.orderId}`)[0] as { status: string };
    expect(ord.status).toBe('Pending'); // unchanged — no writes
  });

  it('discards despite a line sitting on a mere Draft sell order', async () => {
    const { token } = await loginAs(ALEX);
    const moved = await transferOne(token);
    const db = getTestDb();
    const so = (await db`SELECT id FROM sell_orders ORDER BY created_at LIMIT 1`)[0] as { id: string };
    await db`UPDATE sell_orders SET status = 'Draft' WHERE id = ${so.id}`;
    await db`INSERT INTO sell_order_lines (sell_order_id, inventory_id, category, label, qty, unit_price)
             VALUES (${so.id}, ${moved.id}, 'RAM', 'x', 1, 1)`;
    const r = await api('DELETE', `/api/inventory/transfer-orders/${moved.orderId}`, { token });
    expect(r.status).toBe(200);
  });
});

// A partial transfer clones the line, and photos live on the clone. Discarding
// the transfer merges that clone back into its peer and deletes it — the FK
// cascades the photo rows away, and once they are gone nothing in the database
// can name their R2 objects, so they leak forever.
describe('discarding a partial transfer keeps the clone\'s photos', () => {
  beforeEach(async () => { await resetDb(); });

  it('reparents them onto the line that absorbs it', async () => {
    const { token } = await loginAs(ALEX);
    const db = getTestDb();

    const src = (await db`
      SELECT l.id, l.qty, COALESCE(l.warehouse_id, o.warehouse_id) AS wh
      FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE l.status IN ('Reviewing','Done') AND l.qty >= 2
        AND COALESCE(l.warehouse_id, o.warehouse_id) IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sell_order_lines sl WHERE sl.inventory_id = l.id)
      LIMIT 1
    `)[0] as { id: string; qty: number; wh: string };
    const to = WAREHOUSES.find(w => w !== src.wh)!;

    // Partial: move less than the whole quantity, so a clone is minted.
    const tr = await api<{ ok: true; transferOrderId: string; lines: { destId: string }[] }>(
      'POST', '/api/inventory/transfer',
      { token, body: { confirmDrafts: true, toWarehouseId: to, lines: [{ id: src.id, qty: 1 }] } },
    );
    expect(tr.status).toBe(200);
    const destId = tr.body.lines[0].destId;
    expect(destId).not.toBe(src.id);

    const [{ order_id }] = await db<{ order_id: string }[]>`
      SELECT order_id FROM order_lines WHERE id = ${destId}::uuid
    `;
    await db`
      INSERT INTO order_line_photos
        (order_line_id, order_id, filename, size_bytes, mime_type, storage_key, delivery_url, position)
      VALUES (${destId}::uuid, ${order_id}, 'goods.png', 1234, 'image/png',
              'photos/clone-key.png', 'https://cdn.test/photos/clone-key.png', 0)
    `;

    const r = await api('DELETE', `/api/inventory/transfer-orders/${tr.body.transferOrderId}`, { token });
    expect(r.status).toBe(200);

    // The clone is gone (merged back), and its photo went with the quantity.
    const clone = await db`SELECT id FROM order_lines WHERE id = ${destId}::uuid`;
    expect(clone).toHaveLength(0);
    const [photo] = await db<{ order_line_id: string }[]>`
      SELECT order_line_id FROM order_line_photos WHERE storage_key = 'photos/clone-key.png'
    `;
    expect(photo, 'the photo must survive the merge, not cascade away').toBeDefined();
    expect(photo.order_line_id).toBe(src.id);
  });
});

// A PO cannot be archived while a line is out on a pending transfer, but
// migration 0122 left such lines at In Transit on POs archived before that
// rule. Receiving or discarding them must land at Archived — not Done or the
// prior status — or the line sits at a stock status behind the archive flag,
// hidden from every list yet never restorable by unarchive.
describe('transfer receive / discard into an archived PO', () => {
  beforeEach(async () => { await resetDb(); });

  // The 0121 + 0122 state: the PO archived by flag, its other lines Archived,
  // the transferred line still In Transit.
  async function archiveUnderneath(orderId: string, lineId: string): Promise<void> {
    const db = getTestDb();
    await db`UPDATE orders SET archived_at = NOW() WHERE id = ${orderId}`;
    await db`UPDATE order_lines SET status = 'Archived' WHERE order_id = ${orderId} AND id <> ${lineId}`;
  }

  async function lineRow(id: string): Promise<{ status: string; warehouse_id: string | null }> {
    const rows = await getTestDb()`SELECT status, warehouse_id FROM order_lines WHERE id = ${id}`;
    return rows[0] as { status: string; warehouse_id: string | null };
  }

  it('receive lands the line at Archived with the audit row unarchive reads', async () => {
    const { token } = await loginAs(ALEX);
    const t = await transferOne(token);
    const orderRow = (await getTestDb()`SELECT order_id FROM order_lines WHERE id = ${t.id}`)[0] as { order_id: string };
    await archiveUnderneath(orderRow.order_id, t.id);

    expect((await api('POST', `/api/inventory/transfer-orders/${t.orderId}/receive`, { token })).status).toBe(200);
    expect((await lineRow(t.id)).status).toBe('Archived');
    const list = await api<{ items: InvRow[] }>('GET', '/api/inventory', { token });
    expect(list.body.items.find((i) => i.id === t.id)).toBeUndefined();
    const archived = await api<{ items: InvRow[] }>('GET', '/api/inventory?status=Archived', { token });
    expect(archived.body.items.find((i) => i.id === t.id)).toBeDefined();

    // The received transfer cannot be reopened while the PO is archived —
    // reopen wants its lines at a stock status. Unarchive first.
    expect((await api('POST', `/api/inventory/transfer-orders/${t.orderId}/reopen`, { token })).status).toBe(409);

    expect((await api('POST', `/api/orders/${orderRow.order_id}/unarchive`, { token })).status).toBe(200);
    expect(await lineRow(t.id)).toEqual({ status: t.status, warehouse_id: t.to });
  });

  it('discard lands the line at Archived and unarchive restores its prior status', async () => {
    const { token } = await loginAs(ALEX);
    const t = await transferOne(token);
    const orderRow = (await getTestDb()`SELECT order_id FROM order_lines WHERE id = ${t.id}`)[0] as { order_id: string };
    const prior = (await getTestDb()`
      SELECT detail->>'prior_status' AS s FROM inventory_events
      WHERE order_line_id = ${t.id} AND kind = 'transferred' ORDER BY created_at DESC LIMIT 1
    `)[0] as { s: string } | undefined;
    await archiveUnderneath(orderRow.order_id, t.id);

    expect((await api('DELETE', `/api/inventory/transfer-orders/${t.orderId}`, { token })).status).toBe(200);
    expect(await lineRow(t.id)).toEqual({ status: 'Archived', warehouse_id: t.from });

    expect((await api('POST', `/api/orders/${orderRow.order_id}/unarchive`, { token })).status).toBe(200);
    const restored = await lineRow(t.id);
    expect(restored.warehouse_id).toBe(t.from);
    expect(['Reviewing', 'Done']).toContain(restored.status);
    if (prior?.s) expect(restored.status).toBe(prior.s);
  });
});
