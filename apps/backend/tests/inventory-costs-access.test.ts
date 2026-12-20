import { readFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AccessKey } from '@recycle-erp/shared';
import app from '../src/index';
import { forgetGateMode } from '../src/lib/accessGate';
import { api, testEnv } from './helpers/app';
import { ALEX, loginAs, MARCUS, PRIYA } from './helpers/auth';
import { getTestDb, resetDb } from './helpers/db';
import { createSellOrderOn } from './helpers/fixtures';
import { freeSellableLine } from './helpers/inventory';

// Inventory > Stock > Costs and prices: Stock without it has no money on it.
// And Transfers, which a warehouse role creates and receives.

type Any = any;
const STOCK = 'inventory.view';
const COSTS = 'inventory_costs.view';
const MOVES = 'transfers.view';

let alex: string;
let staff: string;
let lot: { id: string; qty: number };

async function hold(...access: AccessKey[]): Promise<void> {
  const sql = getTestDb();
  await sql`INSERT INTO roles (id, name) VALUES ('wh', 'Warehouse') ON CONFLICT DO NOTHING`;
  await sql`DELETE FROM role_access WHERE role_id = 'wh'`;
  for (const a of access) await sql`INSERT INTO role_access (role_id, access) VALUES ('wh', ${a})`;
  await sql`UPDATE users SET role_id = 'wh' WHERE email = ${PRIYA}`;
}

beforeEach(async () => {
  await resetDb();
  const sql = getTestDb();
  await sql`INSERT INTO workspace_settings (key, value) VALUES ('access_gate', '"enforce"')
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  forgetGateMode();
  alex = (await loginAs(ALEX)).token;
  staff = (await loginAs(PRIYA)).token;
  // Someone else's lot, priced, with an edit of each kind in its history.
  const [own] = await sql<{ id: string }[]>`
    SELECT l.id FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN users u ON u.id = o.user_id
    WHERE u.email = ${PRIYA} LIMIT 1`;
  lot = await freeSellableLine(alex, 2, new Set(own ? [own.id] : []));
  await sql`UPDATE order_lines SET unit_cost = 777.75, sell_price = 888.5, part_number = 'COSTTEST-1' WHERE id = ${lot.id}`;
  await sql`INSERT INTO inventory_events (order_line_id, kind, detail) VALUES
    (${lot.id}, 'priced', ${sql.json({ field: 'sellPrice', from: '1', to: '888.5' })}),
    (${lot.id}, 'edited', ${sql.json({ field: 'unitCost', from: '1', to: '777.75' })}),
    (${lot.id}, 'edited', ${sql.json({ field: 'condition', from: 'Used', to: 'New' })}),
    (${lot.id}, 'found', ${sql.json({ qty: 1 })})`;
});

const MONEY = /unit_?cost|sell_?price|unitCost|sellPrice|profit|margin|777\.75|888\.5/;

async function read(path: string): Promise<Any> {
  const r = await api<Any>('GET', path, { token: staff });
  expect([path, r.status]).toEqual([path, 200]);
  return r.body;
}
const READS = () => [
  '/api/inventory', '/api/inventory?q=COSTTEST', '/api/inventory/products', '/api/inventory/products?q=COSTTEST',
  `/api/inventory/${lot.id}`, '/api/inventory/events/all', '/api/inventory/events/by-part?partNumber=COSTTEST-1',
];

async function exported(): Promise<string> {
  const res = await app.fetch(new Request('http://t/api/inventory/export', {
    headers: { Cookie: `at=${staff}` },
  }), testEnv);
  expect(res.status).toBe(200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await res.arrayBuffer() as never);
  return wb.worksheets.map((ws) => {
    const rows: string[] = [];
    ws.eachRow((r) => { rows.push(JSON.stringify(r.values)); });
    return rows.join('\n');
  }).join('\n');
}

describe('Stock without Costs and prices', () => {
  beforeEach(() => hold(STOCK, 'activity.view'));

  it('lists every lot, and names no cost or price on any read', async () => {
    const all = (await api<Any>('GET', '/api/inventory', { token: alex })).body.items as Any[];
    expect((await read('/api/inventory')).items.map((i: Any) => i.id)).toEqual(all.map((i) => i.id));
    for (const path of READS()) expect(JSON.stringify(await read(path)), path).not.toMatch(MONEY);
    const rows = await api<Any>('POST', '/api/inventory/rows', { token: staff, body: { ids: [lot.id] } });
    expect(rows.body.items).toHaveLength(1);
    expect(JSON.stringify(rows.body)).not.toMatch(MONEY);
    expect(JSON.stringify((await read('/api/activity?area=inv&q=COSTTEST')).events)).not.toMatch(MONEY);
  });

  it('keeps the rest of a lot and its history', async () => {
    const { item, events } = await read(`/api/inventory/${lot.id}`);
    expect(item).toMatchObject({ id: lot.id, qty: lot.qty, part_number: 'COSTTEST-1' });
    const said = events.map((e: Any) => [e.kind, e.detail.field ?? null]);
    expect(said).toContainEqual(['edited', 'condition']);
    expect(said).toContainEqual(['found', null]);
  });

  it('exports the stock without the money columns', async () => {
    const sheet = await exported();
    expect(sheet).toContain('COSTTEST-1');
    expect(sheet).not.toMatch(/Unit cost|Sell price|Profit|Margin|777\.75|888\.5/);
    await hold(STOCK, COSTS);
    expect(await exported()).toMatch(/Unit cost.*Sell price.*Profit.*Margin/);
  });

  it('does not rank by a figure it leaves out', async () => {
    const keys = async (q: string) => (await read(`/api/inventory/products${q}`)).products.map((p: Any) => p.key);
    const plain = await keys('');
    for (const col of ['cost', 'sell']) for (const dir of ['asc', 'desc']) {
      expect(await keys(`?sort=${col}&dir=${dir}`), `${col} ${dir}`).toEqual(plain);
    }
    expect(await keys('?sort=qty&dir=desc')).not.toEqual(plain);
  });

  it('has no market price lookup', async () => {
    const ask = async () => (await api('POST', '/api/market/lookup', { token: staff, body: { partNumbers: ['COSTTEST-1'] } })).status;
    expect(await ask()).toBe(403);
    await hold(STOCK, COSTS);
    expect(await ask()).toBe(200);
  });
});

it('Stock with Costs and prices has them everywhere', async () => {
  await hold(STOCK, COSTS, 'activity.view');
  expect((await read(`/api/inventory/${lot.id}`)).item).toMatchObject({ unit_cost: 777.75, sell_price: 888.5 });
  const [p] = (await read('/api/inventory/products?q=COSTTEST')).products;
  expect(p).toMatchObject({ unit_cost_avg: 777.75, sell_price: 888.5 });
  expect(p.lines[0]).toMatchObject({ unit_cost: 777.75, sell_price: 888.5 });
  const kinds = (await read('/api/inventory/events/by-part?partNumber=COSTTEST-1')).events.map((e: Any) => e.detail.field ?? e.kind);
  expect(kinds).toEqual(expect.arrayContaining(['sellPrice', 'unitCost']));
  const feed = (await read('/api/activity?area=inv&q=COSTTEST')).events.map((e: Any) => e.detail.field ?? e.kind);
  expect(feed).toEqual(expect.arrayContaining(['sellPrice', 'unitCost']));
});

it('the key without Stock gives nothing, and a purchaser still reads their own sell prices', async () => {
  await hold(COSTS);
  expect((await read('/api/me')).user.access).toEqual([]);
  const own = await api<Any>('GET', '/api/inventory', { token: (await loginAs(MARCUS)).token });
  expect(own.body.items[0]).toHaveProperty('sell_price');
  expect(own.body.items[0]).not.toHaveProperty('unit_cost');
});

describe('saving the key', () => {
  const as = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', path: string, body?: unknown) => api<Any>(method, path, { token: alex, body });
  const access = async (id: string) => (await as('GET', '/api/roles')).body.roles.find((r: Any) => r.id === id).access;
  const priya = async () => (await getTestDb()<{ id: string }[]>`SELECT id FROM users WHERE email = ${PRIYA}`)[0]!.id;

  it('drops it from a role without Stock', async () => {
    const { id } = (await as('POST', '/api/roles', { name: 'W', access: [COSTS, MOVES] })).body;
    expect(await access(id)).toEqual([MOVES]);
    await as('PATCH', `/api/roles/${id}`, { access: [STOCK, COSTS] });
    expect(await access(id)).toEqual([STOCK, COSTS]);
    await as('PATCH', `/api/roles/${id}`, { access: [COSTS] });
    expect(await access(id)).toEqual([]);
  });

  it('is an extra for one member whose role gives Stock', async () => {
    await hold(STOCK);
    const path = `/api/members/${await priya()}/access`;
    expect((await as('PUT', path, { extras: [COSTS] })).status).toBe(200);
    expect((await read(`/api/inventory/${lot.id}`)).item).toHaveProperty('unit_cost', 777.75);
    // Stock leaves the role: the extra is left with nothing to be part of.
    await hold(MOVES);
    expect((await read('/api/me')).user.access).toEqual([MOVES]);
    await as('PUT', path, { extras: [COSTS] });
    expect((await as('GET', path)).body.extras).toEqual([]);
  });

  it('migration 0307 gives it to whoever holds Stock', async () => {
    const sql = getTestDb();
    await hold(STOCK);
    await sql`INSERT INTO member_access (user_id, access) SELECT id, ${STOCK} FROM users WHERE email = ${MARCUS}`;
    const file = readFileSync(new URL('../migrations/0307_inventory_costs_access.sql', import.meta.url), 'utf8');
    await sql.begin(async (tx) => { await tx.unsafe(file); });
    expect((await sql`SELECT access FROM role_access WHERE role_id = 'wh' ORDER BY 1`).map((r) => r.access)).toEqual([STOCK, COSTS].sort());
    expect(await sql`SELECT 1 FROM member_access WHERE access = ${COSTS}`).toHaveLength(1);
    expect(await sql`SELECT 1 FROM role_access WHERE access = ${COSTS}`).toHaveLength(1);
  });
});

describe('a warehouse role’s transfers', () => {
  const post = (path: string, body: unknown = {}) => api<Any>('POST', path, { token: staff, body });
  async function moveBody() {
    const [to] = await getTestDb()<{ id: string }[]>`
      SELECT w.id FROM warehouses w WHERE w.id <> (
        SELECT COALESCE(l.warehouse_id, o.warehouse_id) FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE l.id = ${lot.id}) LIMIT 1`;
    return { toWarehouseId: to!.id, lines: [{ id: lot.id, qty: lot.qty }] };
  }

  it('creates one and confirms it arrived, but neither reopens nor discards it', async () => {
    await hold(STOCK, MOVES);
    const made = await post('/api/inventory/transfer', await moveBody());
    expect(made.status).toBe(200);
    const to = `/api/inventory/transfer-orders/${made.body.transferOrderId}`;
    expect((await api('DELETE', to, { token: staff })).status).toBe(403);
    expect((await post(`${to}/receive`)).status).toBe(200);
    expect((await post(`${to}/reopen`)).status).toBe(403);
    const [row] = await getTestDb()`
      SELECT t.status, u.email FROM transfer_orders t JOIN users u ON u.id = t.received_by WHERE t.id = ${made.body.transferOrderId}`;
    expect(row).toEqual({ status: 'Received', email: PRIYA });
    expect(JSON.stringify(await read('/api/inventory/transfer-orders?status=all'))).not.toMatch(MONEY);
  });

  it('takes both tabs to create one, and Transfers to receive', async () => {
    const body = await moveBody();
    for (const keys of [[MOVES], [STOCK, COSTS], []] as AccessKey[][]) {
      await hold(...keys);
      expect((await post('/api/inventory/transfer', body)).status, keys.join()).toBe(403);
    }
    expect((await post('/api/inventory/transfer-orders/TO-1/receive')).status).toBe(403);
  });

  it('is told of sell orders in the way without their numbers', async () => {
    const draft = await createSellOrderOn(alex, lot.id, 'COSTTEST-1', 1, 90);
    const body = await moveBody();
    await hold(STOCK, MOVES);
    const asked = await post('/api/inventory/transfer', body);
    expect(asked.status).toBe(409);
    expect(asked.body).toMatchObject({ needsConfirm: true, drafts: [] });
    expect(JSON.stringify(asked.body)).not.toContain(draft);
    await getTestDb()`UPDATE sell_orders SET status = 'Shipped' WHERE id = ${draft}`;
    const held = await post('/api/inventory/transfer', body);
    expect(held.status).toBe(409);
    expect(held.body.error).toContain('units free to move');
  });
});
