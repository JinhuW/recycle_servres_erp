import { describe, it, expect, beforeAll } from 'vitest';
import { REPORTING_TZ } from '@recycle-erp/shared';
import { resetDb, getTestDb } from './helpers/db';
import { createOAuthClient } from '../src/oauth/clients';
import { signAccessToken, generateSigningKey } from '../src/oauth/tokens';
import { bridgeGet, segment } from '../src/mcp/bridge';
import { BRIDGED_TOOLS } from '../src/mcp/tools/bridged';
import { isIsoInstant } from '../src/lib/isoInstant';
import { api } from './helpers/app';
import { loginAs, ALEX } from './helpers/auth';
import type { OAuthScope, User } from '../src/types';

// A tool reads through routes that answer more than its own scope covers; the
// token's other scopes decide what leaves the tool.

async function call(bearer: string, name: string, args: Record<string, unknown> = {}) {
  const r = await api('POST', '/api/mcp', {
    headers: { authorization: `Bearer ${bearer}` },
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
  });
  const body = r.body as any;
  const text = body.result?.content?.[0]?.text;
  return { isError: body.result?.isError === true, text, json: body.result?.isError ? null : JSON.parse(text) };
}
const ok = async (bearer: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await call(bearer, name, args);
  expect({ name, err: r.isError ? r.text : null }).toEqual({ name, err: null });
  return r.json;
};

const ALL = [...new Set(BRIDGED_TOOLS.map(t => t.scope)), 'market:read'] as OAuthScope[];

describe('MCP scope containment', () => {
  let alexId: string;
  let alexCookie: string;
  const tokens: Record<string, string> = {};

  beforeAll(async () => {
    await resetDb();
    const key = await generateSigningKey();
    process.env.__TEST_OAUTH_KEY__ = key;
    process.env.OAUTH_ISSUER_URL = 'http://localhost:8787';
    const env = {
      OAUTH_ISSUER_URL: 'http://localhost:8787', OAUTH_SIGNING_KEY_CURRENT: key, OAUTH_ACCESS_TOKEN_TTL_SEC: '900',
    } as any;
    const alex = await loginAs(ALEX);
    alexId = alex.user.id;
    alexCookie = alex.token;
    const client = await createOAuthClient(getTestDb(), {
      name: 'scopes', redirectUris: [], grantTypes: ['client_credentials'],
      scopes: ALL, createdBy: alexId, public: false,
    });
    const mint = (scopes: OAuthScope[]) =>
      signAccessToken(env, { clientId: client.clientId, userId: alexId, scopes });
    tokens.opsOnly = await mint(['ops:read']);
    tokens.opsSales = await mint(['ops:read', 'sellorder:read']);
    tokens.all = await mint(ALL);
    tokens.crmOnly = await mint(['crm:read']);
    tokens.inventoryOnly = await mint(['inventory:read']);
  });

  it('list_activity: an ops:read-only token sees no ledger, and no acct or po event', async () => {
    const sql = getTestDb();
    const po = (await sql<{ id: string }[]>`SELECT id FROM orders ORDER BY id LIMIT 1`)[0].id;
    await sql`INSERT INTO order_events (order_id, actor_id, kind, detail)
              VALUES (${po}, ${alexId}, 'edited', '{"total_cost": {"from": 1, "to": 2}}'::jsonb)`;
    const so = (await sql<{ id: string }[]>`SELECT id FROM sell_orders LIMIT 1`)[0].id;
    await sql`INSERT INTO sell_order_events (sell_order_id, actor_id, kind, detail)
              VALUES (${so}, ${alexId}, 'line_edited', '{}'::jsonb)`;

    const bare = await ok(tokens.opsOnly, 'list_activity');
    expect(bare.events).toEqual([]);
    expect(bare.counts).toEqual({ all: 0 });
    expect(bare.withheldAreas).toEqual(['po', 'so', 'inv', 'price', 'acct', 'ebay']);

    // areas the token can't read are dropped from the list it asks for.
    const asked = await ok(tokens.opsOnly, 'list_activity', { areas: 'po,acct' });
    expect(asked.events).toEqual([]);

    for (const area of ['acct', 'po']) {
      const r = await call(tokens.opsOnly, 'list_activity', { area });
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(new RegExp(`area ${area} needs the`));
    }

    const sales = await ok(tokens.opsSales, 'list_activity');
    expect(sales.count).toBeGreaterThan(0);
    expect(new Set(sales.events.map((e: any) => e.area))).toEqual(new Set(['so']));
    expect(Object.keys(sales.counts).sort()).toEqual(['all', 'so']);
    expect(sales.withheldAreas).toEqual(['po', 'inv', 'price', 'acct', 'ebay']);

    const all = await ok(tokens.all, 'list_activity');
    expect(all.withheldAreas).toBeUndefined();
    expect(all.counts.po).toBeGreaterThan(0);
    expect(Object.keys(all.counts).sort()).toEqual(['acct', 'all', 'ebay', 'inv', 'po', 'price', 'so']);
  });

  it('list_activity: an unreadable since is the caller\'s error, in the tool and the route', async () => {
    const r = await call(tokens.all, 'list_activity', { since: 'last week' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/since must be an ISO date or timestamp/);
    const route = await api('GET', '/api/activity?since=last%20week', { cookies: { at: alexCookie } });
    expect(route.status).toBe(400);
    for (const since of ['2026-12-01', '2026-12-01T08:00:00Z', '2026-12-01T08:00:00.123-07:00']) {
      expect((await call(tokens.all, 'list_activity', { since })).isError).toBe(false);
      expect((await api('GET', `/api/activity?since=${encodeURIComponent(since)}`, { cookies: { at: alexCookie } })).status)
        .toBe(200);
    }
    expect(isIsoInstant('2026-02-30')).toBe(false);
    expect(isIsoInstant('2026-12-01T25:00')).toBe(false);
    expect(isIsoInstant(new Date().toISOString())).toBe(true);
    // Postgres reads offsets up to 15:59 either way; past that it errors.
    expect(isIsoInstant('2026-12-01T08:00:00+15:59')).toBe(true);
    expect(isIsoInstant('2026-12-01T08:00:00-15:00')).toBe(true);
    for (const off of ['+16:00', '+23:00', '-20']) expect(isIsoInstant(`2026-12-01T08:00:00${off}`)).toBe(false);
  });

  it('get_home_summary leaves out bank, ledger and commission money without finance:read', async () => {
    const viaUi = (await api('GET', '/api/home', { cookies: { at: alexCookie } })).body as any;
    expect(viaUi.manager.bank).toBeDefined();

    const ops = await ok(tokens.opsOnly, 'get_home_summary');
    for (const k of ['bank', 'rmb', 'cashFlow']) expect(ops.manager).not.toHaveProperty(k);
    expect(ops.manager.readyToPay).not.toHaveProperty('commission');
    expect(ops.manager.readyToPay.count).toBe(viaUi.manager.readyToPay.count);
    expect(ops.withheld).toEqual(['bank', 'rmb', 'cashFlow', 'readyToPay.commission']);

    const all = await ok(tokens.all, 'get_home_summary');
    expect(all).toEqual(viaUi);
  });

  it('supplier spend and PO totals need po:read', async () => {
    const sql = getTestDb();
    const [sup] = await sql<{ id: string }[]>`
      INSERT INTO suppliers (name, owner_id) VALUES ('Scope Supplier', ${alexId}) RETURNING id::text`;
    await sql`UPDATE orders SET supplier_id = ${sup.id}
              WHERE id IN (SELECT id FROM orders WHERE archived_at IS NULL ORDER BY id LIMIT 2)`;
    const list = await ok(tokens.crmOnly, 'list_suppliers', { status: 'all' });
    expect(list.items.length).toBeGreaterThan(0);
    for (const s of list.items) {
      expect(s).not.toHaveProperty('spendTotal');
      expect(s).not.toHaveProperty('spendRecent');
    }
    const id = sup.id;
    const one = await ok(tokens.crmOnly, 'get_supplier', { id });
    expect(one).not.toHaveProperty('spendTotal');
    expect(one.orders.length).toBeGreaterThan(0);
    for (const o of one.orders) expect(o).not.toHaveProperty('total_cost');
    for (const s of one.sold) expect(s).not.toHaveProperty('spend');

    const full = await ok(tokens.all, 'get_supplier', { id });
    expect(full.spendTotal).toBeTypeOf('number');
    expect(full.orders[0]).toHaveProperty('total_cost');
    expect((await ok(tokens.all, 'list_suppliers', { status: 'all' })).items[0]).toHaveProperty('spendTotal');
  });

  it('get_inventory_item: a lot\'s sell orders need sellorder:read, its listings leads:read', async () => {
    const lot = (await getTestDb()<{ id: string }[]>`
      SELECT inventory_id::text AS id FROM sell_order_lines WHERE inventory_id IS NOT NULL LIMIT 1`)[0].id;
    const bare = await ok(tokens.inventoryOnly, 'get_inventory_item', { id: lot });
    expect(bare.item).toBeDefined();
    expect(bare).not.toHaveProperty('sellOrders');
    expect(bare).not.toHaveProperty('ebayListings');
    const full = await ok(tokens.all, 'get_inventory_item', { id: lot });
    expect(full.sellOrders.length).toBeGreaterThan(0);
    expect(Array.isArray(full.ebayListings)).toBe(true);
  });

  it('list_transfer_orders: every transfer by default, and only the statuses the route knows', async () => {
    const sql = getTestDb();
    const wh = (await sql<{ id: string }[]>`SELECT id FROM warehouses LIMIT 1`)[0].id;
    await sql`INSERT INTO transfer_orders (id, status, to_warehouse_id) VALUES
                ('TO-SCOPE-P', 'Pending', ${wh}), ('TO-SCOPE-R', 'Received', ${wh})`;
    const ids = (r: any) => r.orders.map((o: any) => o.id);
    const all = await ok(tokens.all, 'list_transfer_orders');
    expect(ids(all)).toEqual(expect.arrayContaining(['TO-SCOPE-P', 'TO-SCOPE-R']));
    expect(ids(await ok(tokens.all, 'list_transfer_orders', { status: 'received' }))).not.toContain('TO-SCOPE-P');
    expect(ids(await ok(tokens.all, 'list_transfer_orders', { status: 'pending' }))).not.toContain('TO-SCOPE-R');
    const bad = await call(tokens.all, 'list_transfer_orders', { status: 'done' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/status must be pending, received, all/);
  });

  it('get_part_history says when its cap cut it short', async () => {
    const sql = getTestDb();
    const line = (await sql<{ id: string; part_number: string }[]>`
      SELECT id::text, part_number FROM order_lines WHERE part_number IS NOT NULL AND part_number <> '' LIMIT 1`)[0];
    const few = await ok(tokens.all, 'get_part_history', { partNumber: line.part_number });
    expect(few.complete).toBe(true);
    expect(few.count).toBe(few.events.length);
    await sql`INSERT INTO inventory_events (order_line_id, actor_id, kind, detail)
              SELECT ${line.id}, ${alexId}, 'edited', '{}'::jsonb FROM generate_series(1, 210)`;
    const many = await ok(tokens.all, 'get_part_history', { partNumber: line.part_number });
    expect(many.count).toBe(200);
    expect(many.complete).toBe(false);
    expect(many.note).toMatch(/newest 200/);
  });

  it('list_inbound_packages returns only packages still coming in', async () => {
    const sql = getTestDb();
    const po = (await sql<{ id: string }[]>`SELECT id FROM orders ORDER BY id LIMIT 1`)[0].id;
    await sql`INSERT INTO packages (tracking_number, carrier, status, order_id) VALUES
                ('SCOPEMOVING01', 'UPS', 'in_transit', NULL),
                ('SCOPELOOSE001', 'UPS', 'delivered', NULL),
                ('SCOPEDONE0001', 'UPS', 'delivered', ${po})`;
    const r = await ok(tokens.all, 'list_inbound_packages');
    const tracking = r.packages.map((p: any) => p.trackingNumber);
    expect(tracking).toEqual(expect.arrayContaining(['SCOPEMOVING01', 'SCOPELOOSE001']));
    expect(tracking).not.toContain('SCOPEDONE0001');
    expect(r.count).toBe(r.packages.length);
    expect(r.counts.moving + r.counts.needs).toBe(r.count);
  });

  it('list_inventory_products says whether it holds every product, and drops the select-all ids', async () => {
    const r = await ok(tokens.all, 'list_inventory_products');
    expect(r.complete).toBe(r.count < 200);
    expect(r.count).toBe(r.products.length);
    expect(r).not.toHaveProperty('sellable_ids');
  });

  it('segment() refuses dot segments, and the bridge refuses a path the parser would rewrite', async () => {
    expect(() => segment('..', 'id')).toThrow(/must be an id/);
    expect(() => segment('.', 'id')).toThrow(/must be an id/);
    expect(segment('SO-1.2', 'id')).toBe('SO-1.2');
    const user = { id: alexId, role: 'manager', preferences: {} } as unknown as User;
    await expect(bridgeGet({} as any, user, '/api/orders/../activity')).rejects.toThrow(/would rewrite/);
    await expect(bridgeGet({} as any, user, '/api/orders/./x')).rejects.toThrow(/would rewrite/);
    const r = await call(tokens.all, 'get_purchase_order', { id: '..' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/must be an id/);
  });
});

describe('Inventory data age counts business days', () => {
  beforeAll(async () => { await resetDb(); });

  it('ages a lot by the Denver calendar, not the UTC one', async () => {
    const sql = getTestDb();
    const { token } = await loginAs(ALEX);
    const first = (await api<any>('GET', '/api/inventory/data', { token })).body;
    // Two of the lots the page lists, on different POs.
    const lots: { id: string; order_id: string }[] = [];
    for (const l of first.topLots) if (!lots.some(x => x.order_id === l.order_id)) lots.push(l);
    expect(lots.length).toBeGreaterThanOrEqual(2);
    const [early, late] = lots;
    const denverMidnight = sql`(date_trunc('day', NOW() AT TIME ZONE ${REPORTING_TZ}) AT TIME ZONE ${REPORTING_TZ})`;
    // 00:30 today and 23:30 yesterday in Denver: whatever the hour, a UTC
    // calendar puts one of them on the wrong day.
    await sql`UPDATE orders SET created_at = ${denverMidnight} + INTERVAL '30 minutes' WHERE id = ${early.order_id}`;
    await sql`UPDATE orders SET created_at = ${denverMidnight} - INTERVAL '30 minutes' WHERE id = ${late.order_id}`;
    const after = (await api<any>('GET', '/api/inventory/data', { token })).body;
    const age = (id: string) => after.topLots.find((l: any) => l.id === id)?.age_days;
    expect(age(early.id)).toBe(0);
    expect(age(late.id)).toBe(1);
  });
});
