import { describe, it, expect, beforeEach } from 'vitest';
import { resetDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX, SOFIA, MARCUS } from './helpers/auth';
import { freeSellableLine } from './helpers/inventory';
import { getTestDb } from './helpers/db';
import { eventsOf } from './helpers/sellOrderEvents';
import { signOffAll } from './helpers/fixtures';

const findSellableLine = (token: string) => freeSellableLine(token);

async function firstCustomerId(token: string): Promise<string> {
  const r = await api<{ items: { id: string }[] }>('GET', '/api/customers', { token });
  if (r.status !== 200 || !r.body.items?.length) throw new Error('no customers in seed');
  return r.body.items[0].id;
}

async function createDraftSellOrder(token: string): Promise<string> {
  const line = await findSellableLine(token);
  const customerId = await firstCustomerId(token);
  const r = await api<{ id: string }>('POST', '/api/sell-orders', {
    token,
    body: {
      customerId,
      lines: [{
        inventoryId: line.id, category: 'RAM', label: 'Sample',
        partNumber: 'PN-1', qty: 1, unitPrice: line.sell_price,
        warehouseId: 'WH-LA1', condition: 'Pulled — Tested',
      }],
    },
  });
  expect(r.status).toBe(201);
  return r.body.id;
}

describe('POST /api/sell-orders/:id/status', () => {
  beforeEach(async () => { await resetDb(); });

  it('Shipped no longer requires note or attachments', async () => {
    const { token } = await loginAs(ALEX);
    const id = await createDraftSellOrder(token);
    const r = await api('POST', `/api/sell-orders/${id}/status`, {
      token, body: { to: 'Shipped' },
    });
    expect(r.status).toBe(200);
    const got = await api<{ order: { status: string } }>('GET', `/api/sell-orders/${id}`, { token });
    expect(got.body.order.status).toBe('Shipped');
  });

  it('Shipped accepts a note', async () => {
    const { token } = await loginAs(ALEX);
    const id = await createDraftSellOrder(token);
    const r = await api('POST', `/api/sell-orders/${id}/status`, {
      token, body: { to: 'Shipped', note: 'FedEx 7732' },
    });
    expect(r.status).toBe(200);
    const got = await api<{ order: { status: string; statusMeta?: Record<string, { note?: string }> } }>(
      'GET', `/api/sell-orders/${id}`, { token });
    expect(got.body.order.status).toBe('Shipped');
    expect(got.body.order.statusMeta?.Shipped?.note).toBe('FedEx 7732');
  });

  it('Done consumes stock: decrements the source line qty (status unchanged)', async () => {
    const { token } = await loginAs(ALEX);
    // Needs two units: selling a line's last unit flips it to 'Sold' and leaves
    // qty alone (order_lines carries CHECK (qty > 0)), which is a different
    // assertion than the decrement under test here.
    const line = await freeSellableLine(token, 2);
    const customerId = await firstCustomerId(token);
    const create = await api<{ id: string }>('POST', '/api/sell-orders', {
      token,
      body: {
        customerId,
        lines: [{ inventoryId: line.id, category: 'RAM', label: 'x', partNumber: 'pn',
          qty: 1, unitPrice: line.sell_price }],
      },
    });
    const soId = create.body.id;
    await api('POST', `/api/sell-orders/${soId}/status`, { token, body: { to: 'Shipped', note: 's' } });
    await api('POST', `/api/sell-orders/${soId}/status`, { token, body: { to: 'Awaiting payment', note: 'a' } });
    await signOffAll(soId);
    await api('POST', `/api/sell-orders/${soId}/status`, { token, body: { to: 'Done', note: 'paid' } });

    const got = await api<{ item: { status: string; qty: number } }>('GET', `/api/inventory/${line.id}`, { token });
    expect(got.body.item.qty).toBe(line.qty - 1);
    expect(got.body.item.status).toBe('Reviewing'); // status is left untouched; qty is the source of truth
  });

  it('purchaser is forbidden', async () => {
    const { token: mTok } = await loginAs(ALEX);
    const id = await createDraftSellOrder(mTok);
    const { token: pTok } = await loginAs(MARCUS);
    const r = await api('POST', `/api/sell-orders/${id}/status`, { token: pTok, body: { to: 'Shipped', note: 's' } });
    expect(r.status).toBe(403);
  });
});

describe('payment_received notification', () => {
  beforeEach(async () => { await resetDb(); });

  it('notifies submitter when sell order is Done', async () => {
    const { token: mTok } = await loginAs(ALEX);
    const target = await freeSellableLine(mTok);
    const owner = await api<{ item: { user_id: string } }>('GET', `/api/inventory/${target.id}`, { token: mTok });
    const submitterRow = (await api<{ items: { id: string; email: string }[] }>(
      'GET', '/api/members', { token: mTok })).body.items.find(m => m.id === owner.body.item.user_id);
    const submitterEmail = submitterRow!.email;
    const { token: subTok } = await loginAs(submitterEmail);

    // Use firstCustomerId helper from earlier in the file
    const customers = await api<{ items: { id: string }[] }>('GET', '/api/customers', { token: mTok });
    const customerId = customers.body.items[0].id;

    const create = await api<{ id: string }>('POST', '/api/sell-orders', {
      token: mTok,
      body: { customerId, lines: [{
        inventoryId: target.id, category: 'RAM', label: 'x', partNumber: 'pn',
        qty: 1, unitPrice: target.sell_price as number,
      }] },
    });
    const soId = create.body.id;
    await api('POST', `/api/sell-orders/${soId}/status`, { token: mTok, body: { to: 'Shipped', note: 's' } });
    await api('POST', `/api/sell-orders/${soId}/status`, { token: mTok, body: { to: 'Awaiting payment', note: 'a' } });
    await signOffAll(soId);
    await api('POST', `/api/sell-orders/${soId}/status`, { token: mTok, body: { to: 'Done', note: 'paid' } });

    const got = await api<{ items: { kind: string }[] }>('GET', '/api/notifications', { token: subTok });
    expect(got.body.items.some(i => i.kind === 'payment_received')).toBe(true);
  });
});

describe('PATCH /api/sell-orders/:id — editing customer + lines', () => {
  beforeEach(async () => { await resetDb(); });

  async function makeOrder(token: string) {
    const line = await findSellableLine(token);
    const customerId = await firstCustomerId(token);
    const r = await api<{ id: string }>('POST', '/api/sell-orders', {
      token,
      body: {
        customerId,
        lines: [{
          inventoryId: line.id, category: 'RAM', label: 'Sample', partNumber: 'PN-1',
          qty: 1, unitPrice: line.sell_price, warehouseId: 'WH-LA1', condition: 'Pulled — Tested',
        }],
      },
    });
    expect(r.status).toBe(201);
    return { id: r.body.id, line };
  }

  it('replaces lines and updates notes in one PATCH', async () => {
    const { token } = await loginAs(ALEX);
    const { id, line } = await makeOrder(token);
    const newPrice = +(line.sell_price + 5).toFixed(2);

    const r = await api('PATCH', `/api/sell-orders/${id}`, {
      token,
      body: {
        notes: 'edited note',
        lines: [{
          inventoryId: line.id, category: 'RAM', label: 'Edited label', partNumber: 'PN-2',
          qty: 1, unitPrice: newPrice, warehouseId: 'WH-LA1', condition: 'Pulled — Tested',
        }],
      },
    });
    expect(r.status).toBe(200);

    const got = await api<{ order: {
      notes: string;
      lines: { label: string; unitPrice: number }[];
    } }>('GET', `/api/sell-orders/${id}`, { token });
    expect(got.body.order.notes).toBe('edited note');
    expect(got.body.order.lines).toHaveLength(1);
    expect(got.body.order.lines[0].label).toBe('Edited label');
    expect(got.body.order.lines[0].unitPrice).toBe(newPrice);
  });

  it('updates the customer', async () => {
    const { token } = await loginAs(ALEX);
    const { id } = await makeOrder(token);
    const customers = await api<{ items: { id: string }[] }>('GET', '/api/customers', { token });
    const target = customers.body.items[customers.body.items.length - 1].id;

    const r = await api('PATCH', `/api/sell-orders/${id}`, { token, body: { customerId: target } });
    expect(r.status).toBe(200);

    const got = await api<{ order: { customer: { id: string } } }>(
      'GET', `/api/sell-orders/${id}`, { token });
    expect(got.body.order.customer.id).toBe(target);
  });

  it('rejects qty exceeding inventory on edit', async () => {
    const { token } = await loginAs(ALEX);
    const { id, line } = await makeOrder(token);
    const r = await api('PATCH', `/api/sell-orders/${id}`, {
      token,
      body: { lines: [{
        inventoryId: line.id, category: 'RAM', label: 'x', partNumber: 'pn',
        qty: line.qty + 99, unitPrice: line.sell_price,
      }] },
    });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toMatch(/qty/i);
  });

  it('rejects line/customer edits on a Done order', async () => {
    const { token } = await loginAs(ALEX);
    const { id, line } = await makeOrder(token);
    // Walk Draft → Shipped → Awaiting payment → Done via the dedicated route.
    // PATCH no longer accepts a status change (see "PATCH rejects status …").
    for (const to of ['Shipped', 'Awaiting payment', 'Done']) {
      if (to === 'Done') await signOffAll(id);
      const r = await api('POST', `/api/sell-orders/${id}/status`, {
        token, body: { to, note: 'evidence' },
      });
      expect(r.status).toBe(200);
    }

    const r = await api('PATCH', `/api/sell-orders/${id}`, {
      token,
      body: { lines: [{
        inventoryId: line.id, category: 'RAM', label: 'x', partNumber: 'pn',
        qty: 1, unitPrice: line.sell_price,
      }] },
    });
    expect(r.status).toBe(409);
  });

  it('rejects line/customer edits on a Closed order, but still takes a note', async () => {
    const { token } = await loginAs(ALEX);
    const { id, line } = await makeOrder(token);
    expect((await api('POST', `/api/sell-orders/${id}/status`, {
      token, body: { to: 'Closed', closeReasonId: 'customer_cancelled' },
    })).status).toBe(200);

    const lines = await api<{ error: string }>('PATCH', `/api/sell-orders/${id}`, {
      token,
      body: { lines: [{
        inventoryId: line.id, category: 'RAM', label: 'x', partNumber: 'pn',
        qty: 1, unitPrice: line.sell_price,
      }] },
    });
    expect(lines.status).toBe(409);
    expect(lines.body.error).toMatch(/Closed/);
    const customers = await api<{ items: { id: string }[] }>('GET', '/api/customers', { token });
    const target = customers.body.items[customers.body.items.length - 1].id;
    expect((await api('PATCH', `/api/sell-orders/${id}`, { token, body: { customerId: target } })).status)
      .toBe(409);
    expect((await api('PATCH', `/api/sell-orders/${id}`, { token, body: { notes: 'why it closed' } })).status)
      .toBe(200);
  });

  it('PATCH rejects status changes — must go through POST /:id/status', async () => {
    const { token } = await loginAs(ALEX);
    const { id } = await makeOrder(token);
    // Move to Done via the dedicated route first.
    for (const to of ['Shipped', 'Awaiting payment', 'Done']) {
      if (to === 'Done') await signOffAll(id);
      const r = await api('POST', `/api/sell-orders/${id}/status`, {
        token, body: { to, note: 'evidence' },
      });
      expect(r.status).toBe(200);
    }
    // PATCH attempting to revert status must 400 AND leave the row untouched.
    const bad = await api<{ error: string }>('PATCH', `/api/sell-orders/${id}`, {
      token, body: { status: 'Draft' },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/POST/i);

    const got = await api<{ order: { status: string } }>(
      'GET', `/api/sell-orders/${id}`, { token });
    expect(got.body.order.status).toBe('Done');
  });
});

describe('sell-order qty clamp', () => {
  beforeEach(async () => { await resetDb(); });

  it('POST rejects qty > inventory line qty', async () => {
    const { token } = await loginAs(ALEX);
    const line = await findSellableLine(token);
    const customerId = await firstCustomerId(token);
    const r = await api('POST', '/api/sell-orders', {
      token,
      body: { customerId, lines: [{
        inventoryId: line.id, category: 'RAM', label: 'x', partNumber: 'pn',
        qty: line.qty + 99, unitPrice: line.sell_price,
      }]},
    });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toMatch(/qty/i);
  });
});

describe('GET /api/sell-orders — archive filter', () => {
  beforeEach(async () => { await resetDb(); });

  it('hides archived sell orders by default; includes them with ?includeArchived=true', async () => {
    const { token } = await loginAs(ALEX);
    const id = await createDraftSellOrder(token);

    // Soft-archive directly via SQL (the endpoints don't exist yet).
    const sql = getTestDb();
    await sql`UPDATE sell_orders SET archived_at = NOW() WHERE id = ${id}`;

    const def = await api<{ items: { id: string; archivedAt: string | null }[] }>(
      'GET', '/api/sell-orders', { token },
    );
    expect(def.status).toBe(200);
    expect(def.body.items.find(o => o.id === id)).toBeUndefined();

    const all = await api<{ items: { id: string; archivedAt: string | null }[] }>(
      'GET', '/api/sell-orders?includeArchived=true', { token },
    );
    expect(all.status).toBe(200);
    const row = all.body.items.find(o => o.id === id);
    expect(row).toBeDefined();
    expect(typeof row!.archivedAt).toBe('string');
  });

  it('list rows carry the customer region', async () => {
    const { token } = await loginAs(ALEX);
    const id = await createDraftSellOrder(token);
    const sql = getTestDb();
    await sql`
      UPDATE customers SET region = 'Denver, CO'
      WHERE id = (SELECT customer_id FROM sell_orders WHERE id = ${id})
    `;

    const list = await api<{ items: { id: string; customer: { region: string } }[] }>(
      'GET', '/api/sell-orders', { token },
    );
    expect(list.status).toBe(200);
    expect(list.body.items.find(o => o.id === id)?.customer.region).toBe('Denver, CO');
  });

  it('detail response includes archivedAt', async () => {
    const { token } = await loginAs(ALEX);
    const id = await createDraftSellOrder(token);

    const sql = getTestDb();
    await sql`UPDATE sell_orders SET archived_at = NOW() WHERE id = ${id}`;

    const got = await api<{ order: { id: string; archivedAt: string | null } }>(
      'GET', `/api/sell-orders/${id}`, { token },
    );
    expect(got.status).toBe(200);
    expect(typeof got.body.order.archivedAt).toBe('string');
  });
});

describe('GET /api/sell-orders/:id — line spec', () => {
  beforeEach(async () => { await resetDb(); });

  it('reads each line\'s spec live from its lot; a hand-typed line has none', async () => {
    const { token } = await loginAs(ALEX);
    const line = await findSellableLine(token);
    // Pin the spec: the seed picks attributes at random.
    const sql = getTestDb();
    await sql`
      UPDATE order_lines
         SET category = 'RAM', type = 'Server', classification = 'RDIMM',
             rank = '2Rx4', speed = '3200'
       WHERE id = ${line.id}
    `;
    const customerId = await firstCustomerId(token);
    const created = await api<{ id: string }>('POST', '/api/sell-orders', {
      token,
      body: {
        customerId,
        lines: [
          {
            inventoryId: line.id, category: 'RAM', label: 'Sample',
            partNumber: 'PN-1', qty: 1, unitPrice: line.sell_price,
            warehouseId: 'WH-LA1', condition: 'Pulled — Tested',
          },
          { inventoryId: null, category: 'Other', label: 'Rails', qty: 1, unitPrice: 10 },
        ],
      },
    });
    expect(created.status).toBe(201);

    type Line = { inventoryId: string | null; type: string | null; classification: string | null;
      rank: string | null; speed: string | null; formFactor: string | null };
    const got = await api<{ order: { lines: Line[] } }>(
      'GET', `/api/sell-orders/${created.body.id}`, { token },
    );
    expect(got.status).toBe(200);
    const fromLot = got.body.order.lines.find(l => l.inventoryId === line.id)!;
    expect(fromLot).toMatchObject({
      type: 'Server', classification: 'RDIMM', rank: '2Rx4', speed: '3200',
    });
    const typed = got.body.order.lines.find(l => l.inventoryId === null)!;
    expect(typed).toMatchObject({ type: null, rank: null, speed: null, formFactor: null });
  });
});

describe('POST /api/sell-orders/:id/archive (+/unarchive)', () => {
  beforeEach(async () => { await resetDb(); });

  // Close a sell order so it is eligible for archive: Draft is refused, and so
  // are Shipped / Awaiting payment, which still hold their units.
  async function nonDraftSellOrder(token: string): Promise<string> {
    const id = await createDraftSellOrder(token);
    const r = await api('POST', `/api/sell-orders/${id}/status`, {
      token, body: { to: 'Closed', closeReasonId: 'customer_cancelled', note: 'closed for test' },
    });
    expect(r.status).toBe(200);
    return id;
  }

  it('manager can archive a non-Draft sell order, and unarchive it back', async () => {
    const { token } = await loginAs(ALEX);
    const id = await nonDraftSellOrder(token);

    const arch = await api('POST', `/api/sell-orders/${id}/archive`, { token });
    expect(arch.status).toBe(200);

    const got = await api<{ order: { archivedAt: string | null } }>(
      'GET', `/api/sell-orders/${id}`, { token },
    );
    expect(typeof got.body.order.archivedAt).toBe('string');

    const unarch = await api('POST', `/api/sell-orders/${id}/unarchive`, { token });
    expect(unarch.status).toBe(200);
    const got2 = await api<{ order: { archivedAt: string | null } }>(
      'GET', `/api/sell-orders/${id}`, { token },
    );
    expect(got2.body.order.archivedAt).toBeNull();
  });

  it('refuses to archive a Draft (delete instead)', async () => {
    const { token } = await loginAs(ALEX);
    const id = await createDraftSellOrder(token);
    const r = await api<{ error: string }>(
      'POST', `/api/sell-orders/${id}/archive`, { token },
    );
    expect(r.status).toBe(403);
    expect(r.body.error).toMatch(/delete instead/);
  });

  it('refuses to archive a Shipped or Awaiting payment order (409), leaving it unarchived', async () => {
    const { token } = await loginAs(ALEX);
    for (const to of ['Shipped', 'Awaiting payment']) {
      const id = await createDraftSellOrder(token);
      expect((await api('POST', `/api/sell-orders/${id}/status`, { token, body: { to } })).status).toBe(200);
      const r = await api<{ error: string }>('POST', `/api/sell-orders/${id}/archive`, { token });
      expect(r.status).toBe(409);
      expect(r.body.error).toMatch(/close or complete/);
      const got = await api<{ order: { archivedAt: string | null } }>('GET', `/api/sell-orders/${id}`, { token });
      expect(got.body.order.archivedAt).toBeNull();
    }
  });

  it('an archived order cannot move into a committed status, and its Draft can still be unarchived', async () => {
    const { token } = await loginAs(ALEX);
    const id = await nonDraftSellOrder(token);
    expect((await api('POST', `/api/sell-orders/${id}/archive`, { token })).status).toBe(200);
    // Reopen is how an archived order becomes an archived Draft.
    expect((await api('POST', `/api/sell-orders/${id}/status`, {
      token, body: { to: 'Draft', note: 'customer came back' },
    })).status).toBe(200);

    for (const to of ['Shipped', 'Awaiting payment']) {
      const r = await api<{ error: string }>('POST', `/api/sell-orders/${id}/status`, { token, body: { to } });
      expect(r.status).toBe(409);
      expect(r.body.error).toMatch(/unarchive/);
    }
    const still = await api<{ order: { status: string } }>('GET', `/api/sell-orders/${id}`, { token });
    expect(still.body.order.status).toBe('Draft');

    expect((await api('POST', `/api/sell-orders/${id}/unarchive`, { token })).status).toBe(200);
    expect((await api('POST', `/api/sell-orders/${id}/status`, {
      token, body: { to: 'Shipped' },
    })).status).toBe(200);
  });

  it('double-archive returns 409', async () => {
    const { token } = await loginAs(ALEX);
    const id = await nonDraftSellOrder(token);
    await api('POST', `/api/sell-orders/${id}/archive`, { token });
    const r = await api('POST', `/api/sell-orders/${id}/archive`, { token });
    expect(r.status).toBe(409);
  });

  it('non-manager (purchaser) gets 403', async () => {
    const { token: mgr } = await loginAs(ALEX);
    const id = await nonDraftSellOrder(mgr);
    const { token: pTok } = await loginAs(MARCUS);
    const r = await api('POST', `/api/sell-orders/${id}/archive`, { token: pTok });
    expect(r.status).toBe(403);
  });

  it('writes archived / unarchived audit events into sell_order_events', async () => {
    const { token } = await loginAs(ALEX);
    const id = await nonDraftSellOrder(token);
    await api('POST', `/api/sell-orders/${id}/archive`,   { token });
    await api('POST', `/api/sell-orders/${id}/unarchive`, { token });

    const kinds = (await eventsOf(id)).map(e => e.kind);
    expect(kinds).toContain('archived');
    expect(kinds).toContain('unarchived');
  });

  it('two concurrent archive POSTs result in one ok + one 409 (FOR UPDATE lock)', async () => {
    const { token } = await loginAs(ALEX);
    const id = await nonDraftSellOrder(token);

    const [a, b] = await Promise.all([
      api('POST', `/api/sell-orders/${id}/archive`, { token }),
      api('POST', `/api/sell-orders/${id}/archive`, { token }),
    ]);
    const codes = [a.status, b.status].sort();
    expect(codes).toEqual([200, 409]);
  });
});

describe('sell_order_events append-only triggers', () => {
  beforeEach(async () => { await resetDb(); });

  it('UPDATE on sell_order_events raises the lock exception', async () => {
    const { token } = await loginAs(ALEX);
    const id = await createDraftSellOrder(token);
    await api('POST', `/api/sell-orders/${id}/status`, {
      token, body: { to: 'Closed', closeReasonId: 'customer_cancelled', note: 'n' },
    });
    expect((await api('POST', `/api/sell-orders/${id}/archive`, { token })).status).toBe(200);

    const sql = getTestDb();
    await expect(sql`UPDATE sell_order_events SET kind = 'tampered' WHERE sell_order_id = ${id}`)
      .rejects.toThrow(/append-only/);
  });
});

describe('POST /api/sell-orders oversell guard', () => {
  beforeEach(async () => { await resetDb(); });

  // Two lines on one order pointing at the same inventory line must be checked
  // against their COMBINED qty — otherwise each passes the per-line qty check
  // in isolation and the order silently oversells the source line.
  it('rejects duplicate inventory_id lines whose summed qty exceeds stock', async () => {
    const { token } = await loginAs(ALEX);
    const line = await findSellableLine(token);
    const customerId = await firstCustomerId(token);
    const mkLine = () => ({
      inventoryId: line.id, category: 'RAM', label: 'Sample',
      partNumber: 'PN-1', qty: line.qty, unitPrice: line.sell_price,
      warehouseId: 'WH-LA1', condition: 'Pulled — Tested',
    });
    const r = await api('POST', '/api/sell-orders', {
      token,
      // Each line alone is exactly the available qty; together they are 2×.
      body: { customerId, lines: [mkLine(), mkLine()] },
    });
    expect(r.status).toBe(400);
    expect((r.body as { error?: string }).error).toMatch(/exceeds inventory available/);
  });
});


describe('sell-order payment receiver', () => {
  beforeEach(async () => { await resetDb(); });

  async function createOrder(token: string, extra: Record<string, unknown> = {}) {
    const line = await findSellableLine(token);
    const r = await api<{ id: string }>('POST', '/api/sell-orders', {
      token,
      body: {
        customerId: await firstCustomerId(token),
        lines: [{
          inventoryId: line.id, category: 'RAM', label: 'Sample',
          partNumber: 'PN-1', qty: 1, unitPrice: line.sell_price,
          warehouseId: 'WH-LA1', condition: 'Pulled — Tested',
        }],
        ...extra,
      },
    });
    expect(r.status).toBe(201);
    return r.body.id;
  }

  async function receipt(token: string, targetId: string, managerId: string, extra: Record<string, unknown> = {}) {
    const r = await api<{ id: string }>('POST', '/api/accounting/entries', {
      token,
      body: {
        direction: 'in', kind: 'sale', amount: 100, currency: 'CNY', method: 'alipay',
        occurredOn: '2026-10-05', managerId, targetId, ...extra,
      },
    });
    expect(r.status).toBe(201);
    return r.body.id;
  }

  // What the page and the list say, which have to agree.
  async function receiver(token: string, id: string) {
    const got = await api<{ order: { paymentReceiverName: string | null } }>('GET', `/api/sell-orders/${id}`, { token });
    const list = await api<{ rows: { id: string; paymentReceiverName: string | null }[] }>('GET', '/api/sell-orders', { token });
    const name = got.body.order.paymentReceiverName;
    expect(list.body.rows.find(x => x.id === id)?.paymentReceiverName).toBe(name);
    return name;
  }

  it('is whoever took the order\'s live Sale receipts, first receipt first', async () => {
    const { token, user: alex } = await loginAs(ALEX);
    const { user: sofia } = await loginAs(SOFIA);
    const id = await createOrder(token);
    expect(await receiver(token, id)).toBeNull();

    const first = await receipt(token, id, alex.id);
    await receipt(token, id, alex.id, { occurredOn: '2026-10-07' });
    expect(await receiver(token, id)).toBe(alex.name);

    const earlier = await receipt(token, id, sofia.id, { occurredOn: '2026-10-01' });
    expect(await receiver(token, id)).toBe(`${sofia.name}, ${alex.name}`);

    await api('POST', `/api/accounting/entries/${earlier}/void`, { token, body: { reason: 'wrong order' } });
    expect(await receiver(token, id)).toBe(alex.name);
    await api('PATCH', `/api/accounting/entries/${first}`, { token, body: { managerId: sofia.id } });
    expect(await receiver(token, id)).toBe(`${sofia.name}, ${alex.name}`);
  });

  it('money paid back out names no receiver', async () => {
    const { token, user } = await loginAs(ALEX);
    const id = await createOrder(token);
    await receipt(token, id, user.id, { direction: 'out' });
    expect(await receiver(token, id)).toBeNull();
  });

  it('ignores a receiver picked on a page from before the change', async () => {
    const { token, user } = await loginAs(ALEX);
    const id = await createOrder(token, { paymentReceivedBy: user.id });
    const patched = await api('PATCH', `/api/sell-orders/${id}`, { token, body: { paymentReceivedBy: user.id } });
    expect(patched.status).toBe(200);
    expect(await receiver(token, id)).toBeNull();
    const row = (await getTestDb()`SELECT payment_received_by FROM sell_orders WHERE id = ${id}`)[0];
    expect(row.payment_received_by).toBeNull();
    expect((await eventsOf(id)).filter(e => e.kind === 'meta_changed')).toEqual([]);
  });
});

describe('POST /api/sell-orders — SO numbering', () => {
  beforeEach(async () => { await resetDb(); });

  it('a refused create does not burn an SO id', async () => {
    const { token } = await loginAs(ALEX);
    const line = await findSellableLine(token);
    const customerId = await firstCustomerId(token);
    const post = (qty: number) => api<{ id: string; error?: string }>('POST', '/api/sell-orders', {
      token,
      body: { customerId, lines: [{
        inventoryId: line.id, category: 'RAM', label: 'x', partNumber: 'pn', qty, unitPrice: 1,
      }] },
    });
    const first = await post(1);
    expect(first.status).toBe(201);
    const refused = await post(line.qty + 99);
    expect(refused.status).toBe(400);
    const second = await post(1);
    expect(second.status).toBe(201);
    const n = (id: string) => Number(id.replace(/^SO-/, ''));
    expect(n(second.body.id)).toBe(n(first.body.id) + 1);
  });
});

describe('sell-order input boundaries', () => {
  beforeEach(async () => { await resetDb(); });

  const line = (over: Record<string, unknown> = {}) => ({
    category: 'RAM', label: 'x', partNumber: 'pn', qty: 1, unitPrice: 1, ...over,
  });

  it('POST answers 400, not 500, for malformed ids and missing line fields', async () => {
    const { token } = await loginAs(ALEX);
    const customerId = await firstCustomerId(token);
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ customerId: 'not-a-uuid', lines: [line()] }, /customerId/],
      [{ customerId, lines: [line({ inventoryId: 'not-a-uuid' })] }, /inventoryId/],
      [{ customerId, lines: [line({ category: undefined })] }, /category/],
      [{ customerId, lines: [line({ category: 7 })] }, /category/],
      [{ customerId, lines: [line({ label: null })] }, /label/],
      [{ customerId, lines: [line({ qty: '2' })] }, /qty/],
      [{ customerId, lines: [line({ unitPrice: 'free' })] }, /unitPrice/],
      [{ customerId, lines: [null] }, /line/],
    ];
    for (const [body, msg] of cases) {
      const r = await api<{ error: string }>('POST', '/api/sell-orders', { token, body });
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.body.error).toMatch(msg);
    }
  });

  it('PATCH answers 400 for a malformed customerId or line', async () => {
    const { token } = await loginAs(ALEX);
    const id = await createDraftSellOrder(token);
    const bad = await api<{ error: string }>('PATCH', `/api/sell-orders/${id}`, {
      token, body: { customerId: 'nope' },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/customerId/);
    const badLine = await api<{ error: string }>('PATCH', `/api/sell-orders/${id}`, {
      token, body: { lines: [line({ inventoryId: 'nope' })] },
    });
    expect(badLine.status).toBe(400);
    expect(badLine.body.error).toMatch(/inventoryId/);
  });
});

describe('GET /api/sell-orders/:id — maxQty', () => {
  beforeEach(async () => { await resetDb(); });

  type Detail = { order: { lines: { inventoryId: string | null; maxQty: number; qty: number }[] } };

  it('offers nothing once the lot leaves the sellable statuses or its PO is archived', async () => {
    const { token } = await loginAs(ALEX);
    const src = await findSellableLine(token);
    const customerId = await firstCustomerId(token);
    const created = await api<{ id: string }>('POST', '/api/sell-orders', {
      token,
      body: { customerId, lines: [
        { inventoryId: src.id, category: 'RAM', label: 'x', partNumber: 'pn', qty: 1, unitPrice: 1 },
        { category: 'RAM', label: 'manual', qty: 3, unitPrice: 1 },
      ] },
    });
    expect(created.status).toBe(201);
    const maxQtys = async () => {
      const got = await api<Detail>('GET', `/api/sell-orders/${created.body.id}`, { token });
      expect(got.status).toBe(200);
      return got.body.order.lines.map(l => l.maxQty);
    };
    // A manual line has no lot behind it, so its own qty is the ceiling.
    expect(await maxQtys()).toEqual([src.qty, 3]);

    const sql = getTestDb();
    const [{ order_id: poId }] = await sql<{ order_id: string }[]>`
      SELECT order_id FROM order_lines WHERE id = ${src.id}`;
    await sql`UPDATE orders SET archived_at = NOW() WHERE id = ${poId}`;
    expect(await maxQtys()).toEqual([0, 3]);

    await sql`UPDATE orders SET archived_at = NULL WHERE id = ${poId}`;
    await sql`UPDATE order_lines SET status = 'In Transit' WHERE id = ${src.id}`;
    expect(await maxQtys()).toEqual([0, 3]);
  });
});
