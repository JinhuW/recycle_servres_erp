// What a sell order says about its money: received in the order's currency,
// what is still due, the margin on the goods, a Done sale nobody recorded a
// receipt for, the invoice's terms, and the line a commitment elsewhere blocks.

import { beforeEach, describe, expect, it } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX } from './helpers/auth';
import { freeSellableLine } from './helpers/inventory';
import { createSellOrderOn, firstCustomerId, signOffAll } from './helpers/fixtures';

type Money = {
  received: number | null; balanceDue: number | null; doneUnpaid: boolean;
  costUsd: number | null; marginPct: number | null; profitUsd: number | null;
};
type Meta = Record<string, { note: string | null; invoiceAmount?: number | null; dueDate?: string | null }>;

let mgr: string;
let alexId: string;

async function detail(id: string) {
  const r = await api<{ order: { money: Money; statusMeta: Meta; nativeTotal: number } }>(
    'GET', `/api/sell-orders/${id}`, { token: mgr });
  expect(r.status).toBe(200);
  return r.body.order;
}

async function listRow(id: string) {
  const r = await api<{ rows: { id: string; money: Money; dueDate: string | null }[] }>(
    'GET', '/api/sell-orders?includeArchived=true&limit=200', { token: mgr });
  return r.body.rows.find(row => row.id === id)!;
}

const toStatus = (id: string, to: string) =>
  api('POST', `/api/sell-orders/${id}/status`, { token: mgr, body: { to, note: 'x' } });

function receipt(id: string, amount: number, currency: 'USD' | 'CNY') {
  return api<{ error?: string }>('POST', '/api/accounting/entries', {
    token: mgr,
    body: {
      direction: 'in', kind: 'sale', amount, currency, method: 'bank',
      ...(currency === 'USD' ? { fxRate: 7 } : {}),
      occurredOn: '2026-12-01', managerId: alexId, targetId: id,
    },
  });
}

describe('sell order money state', () => {
  beforeEach(async () => {
    await resetDb();
    mgr = (await loginAs(ALEX)).token;
    const sql = getTestDb();
    [{ id: alexId }] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${ALEX}`;
    await sql`INSERT INTO fx_rates (base_currency, quote_currency, rate, source, effective_date)
              VALUES ('USD', 'CNY', 7, 'manual', CURRENT_DATE) ON CONFLICT DO NOTHING`;
  });

  it('counts receipts in the order currency, whatever they were booked in, and what is still due', async () => {
    const lot = await freeSellableLine(mgr, 2);
    const id = await createSellOrderOn(mgr, lot.id, 'MONEY-1', 2, 90);
    // A proposal owes nothing yet.
    expect((await detail(id)).money).toMatchObject({ received: 0, balanceDue: null, doneUnpaid: false });
    expect((await toStatus(id, 'Shipped')).status).toBe(200);
    expect((await detail(id)).money).toMatchObject({ received: 0, balanceDue: 180 });

    expect((await receipt(id, 100, 'USD')).status).toBe(201);
    expect((await receipt(id, 140, 'CNY')).status).toBe(201);
    const { money } = await detail(id);
    expect(money).toMatchObject({ received: 120, balanceDue: 60 });
    expect(money.costUsd).toBeCloseTo(2 * lot.unit_cost, 2);
    expect(money.marginPct).toBeCloseTo(((180 - 2 * lot.unit_cost) / 180) * 100, 1);
    expect((await listRow(id)).money).toMatchObject({ received: 120, balanceDue: 60 });
  });

  it('flags a Done sale with no receipt, and stops once one is recorded', async () => {
    const lot = await freeSellableLine(mgr, 1);
    const id = await createSellOrderOn(mgr, lot.id, 'MONEY-2', 1, 90);
    await signOffAll(id);
    expect((await toStatus(id, 'Done')).status).toBe(200);
    expect((await detail(id)).money.doneUnpaid).toBe(true);
    expect((await listRow(id)).money.doneUnpaid).toBe(true);
    expect((await receipt(id, 90, 'USD')).status).toBe(201);
    expect((await detail(id)).money).toMatchObject({ doneUnpaid: false, balanceDue: 0 });
  });

  it('keeps an invoice amount and due date on Awaiting payment only', async () => {
    const lot = await freeSellableLine(mgr, 1);
    const id = await createSellOrderOn(mgr, lot.id, 'MONEY-3', 1, 90);
    const put = (status: string, body: unknown) =>
      api('PUT', `/api/sell-orders/${id}/status-meta/${encodeURIComponent(status)}`, { token: mgr, body });
    expect((await put('Shipped', { note: 'x', invoiceAmount: 90 })).status).toBe(400);
    expect((await put('Awaiting payment', { note: 'x', dueDate: '2027-02-30' })).status).toBe(400);
    expect((await put('Awaiting payment', { note: 'x', invoiceAmount: -1 })).status).toBe(400);
    expect((await put('Awaiting payment', { note: 'INV-9', invoiceAmount: 90, dueDate: '2027-01-15' })).status).toBe(200);
    // A note saved on its own keeps the terms.
    expect((await put('Awaiting payment', { note: 'INV-9 sent' })).status).toBe(200);
    expect((await detail(id)).statusMeta['Awaiting payment']).toMatchObject({
      note: 'INV-9 sent', invoiceAmount: 90, dueDate: '2027-01-15',
    });
    expect((await listRow(id)).dueDate).toBe('2027-01-15');
    expect((await put('Awaiting payment', { note: 'x', invoiceAmount: null, dueDate: null })).status).toBe(200);
    expect((await detail(id)).statusMeta['Awaiting payment']).toMatchObject({ invoiceAmount: null, dueDate: null });
  });

  it('says which line ran into stock committed elsewhere', async () => {
    const lot = await freeSellableLine(mgr, 1);
    const held = await createSellOrderOn(mgr, lot.id, 'MONEY-4', lot.qty, 90);
    expect((await toStatus(held, 'Shipped')).status).toBe(200);
    const r = await api<{ code?: string; conflict?: Record<string, unknown> }>('POST', '/api/sell-orders', {
      token: mgr,
      body: {
        customerId: await firstCustomerId(mgr),
        lines: [{ inventoryId: lot.id, category: 'RAM', label: 'x', qty: 1, unitPrice: 90 }],
      },
    });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('committed_elsewhere');
    expect(r.body.conflict).toMatchObject({
      inventoryId: lot.id, requested: 1, free: 0, committed: lot.qty, sellOrderId: held,
    });
  });

  // Inventory's free stock is what the take dialog offers: units a committed
  // order holds are counted as held, not in stock.
  it('counts units committed elsewhere as held on the inventory row', async () => {
    const lot = await freeSellableLine(mgr, 2);
    const held = await createSellOrderOn(mgr, lot.id, 'MONEY-5', 1, 90);
    expect((await toStatus(held, 'Shipped')).status).toBe(200);
    const [{ part_number: pn }] = await getTestDb()<{ part_number: string }[]>`
      SELECT part_number FROM order_lines WHERE id = ${lot.id}`;
    type Group = {
      qty: number; qty_in_stock: number; qty_reviewing: number; qty_in_transit: number; qty_held: number;
      lines: { id: string; committed_qty?: number }[];
    };
    const r = await api<{ products: Group[] }>('GET', `/api/inventory/products?q=${encodeURIComponent(pn)}`, { token: mgr });
    const g = r.body.products.find(p => p.lines.some(l => l.id === lot.id))!;
    expect(g.lines.find(l => l.id === lot.id)!.committed_qty).toBe(1);
    expect(g.qty_held).toBeGreaterThanOrEqual(1);
    expect(g.qty_in_stock + g.qty_reviewing + g.qty_in_transit + g.qty_held).toBe(g.qty);
  });

  // Stock that dropped on the lot itself, with nobody else holding it, is
  // still a marked line the take dialog can explain.
  it('says which line asks for more than the lot now has', async () => {
    const lot = await freeSellableLine(mgr, 1);
    const r = await api<{ code?: string; conflict?: Record<string, unknown> }>('POST', '/api/sell-orders', {
      token: mgr,
      body: {
        customerId: await firstCustomerId(mgr),
        lines: [{ inventoryId: lot.id, category: 'RAM', label: 'x', qty: lot.qty + 5, unitPrice: 90 }],
      },
    });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('committed_elsewhere');
    expect(r.body.conflict).toMatchObject({
      inventoryId: lot.id, requested: lot.qty + 5, free: lot.qty, committed: 0, sellOrderId: null,
    });
  });
});
