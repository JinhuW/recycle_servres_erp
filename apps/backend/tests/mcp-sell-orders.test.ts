import { describe, it, expect, beforeAll } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { createOAuthClient } from '../src/oauth/clients';
import { signAccessToken, generateSigningKey } from '../src/oauth/tokens';
import { api } from './helpers/app';
import { loginAs, ALEX } from './helpers/auth';
import { freeSellableLine } from './helpers/inventory';
import { REPORTING_TZ, todayIn } from '@recycle-erp/shared';

describe('MCP sell-order migration seed', () => {
  beforeAll(async () => { await resetDb(); });

  it('seeds the MCP customer and the default-customer setting', async () => {
    const sql = getTestDb();
    const cust = (await sql<{ name: string }[]>`
      SELECT name FROM customers WHERE id = 'f30f98bc-09c7-4108-b083-c7d69cc9968c'
    `)[0];
    expect(cust?.name).toBe('MCP');
    const setting = (await sql<{ value: string }[]>`
      SELECT value FROM workspace_settings WHERE key = 'mcp.sellOrderCustomerId'
    `)[0];
    expect(setting?.value).toBe('f30f98bc-09c7-4108-b083-c7d69cc9968c');
  });
});

describe('MCP search_sellable_inventory', () => {
  let bearerRead: string;
  let bearerNone: string;
  beforeAll(async () => {
    await resetDb();
    const key = await generateSigningKey();
    process.env.__TEST_OAUTH_KEY__ = key;
    process.env.OAUTH_ISSUER_URL = 'http://localhost:8787';
    const sql = getTestDb();
    const u = (await sql<{ id: string }[]>`SELECT id FROM users WHERE active LIMIT 1`)[0].id;
    const env = {
      OAUTH_ISSUER_URL: 'http://localhost:8787',
      OAUTH_SIGNING_KEY_CURRENT: key,
      OAUTH_ACCESS_TOKEN_TTL_SEC: '900',
    } as any;
    const rc = await createOAuthClient(sql, {
      name: 'so-reader', redirectUris: [],
      grantTypes: ['client_credentials'], scopes: ['sellorder:read'],
      createdBy: u, public: false,
    });
    const nc = await createOAuthClient(sql, {
      name: 'market-only', redirectUris: [],
      grantTypes: ['client_credentials'], scopes: ['market:read'],
      createdBy: u, public: false,
    });
    bearerRead = await signAccessToken(env, { clientId: rc.clientId, userId: null, scopes: ['sellorder:read'] });
    bearerNone = await signAccessToken(env, { clientId: nc.clientId, userId: null, scopes: ['market:read'] });
  });

  const call = (bearer: string, args: unknown, id = 1) =>
    api('POST', '/api/mcp', {
      headers: { authorization: `Bearer ${bearer}` },
      body: { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'search_sellable_inventory', arguments: args } },
    });

  it('lists sellable lines with a derived label and availableQty', async () => {
    const r = await call(bearerRead, { limit: 5 });
    const body = r.body as any;
    expect(body.error).toBeUndefined();
    const rows = JSON.parse(body.result.content[0].text);
    expect(Array.isArray(rows)).toBe(true);
    expect(rows.length).toBeGreaterThan(0);
    expect(typeof rows[0].inventoryId).toBe('string');
    expect(typeof rows[0].label).toBe('string');
    expect(typeof rows[0].availableQty).toBe('number');
  });

  it('flags lines on a rival draft, excludes them once fully committed', async () => {
    const { token } = await loginAs(ALEX);
    const line = await freeSellableLine(token);
    const customerId = (await api<{ items: { id: string }[] }>('GET', '/api/customers', { token })).body.items[0].id;
    // The whole lot — a commitment reserves only the qty it names, so a partial
    // one would leave the line listed with its remainder.
    const created = await api<{ id: string }>('POST', '/api/sell-orders', {
      token,
      body: { customerId, lines: [{ inventoryId: line.id, category: 'RAM', label: 'x', qty: line.qty, unitPrice: line.sell_price }] },
    });
    expect(created.status).toBe(201);

    // Drafts are proposals — still listed, with the contention reported.
    const onDraft = await call(bearerRead, { limit: 200 });
    const draftRows = JSON.parse((onDraft.body as any).result.content[0].text);
    expect(draftRows.find((x: any) => x.inventoryId === line.id)?.draftCount).toBe(1);

    await api('POST', `/api/sell-orders/${created.body.id}/status`, { token, body: { to: 'Shipped', note: 's' } });
    const r = await call(bearerRead, { limit: 200 });
    const rows = JSON.parse((r.body as any).result.content[0].text);
    expect(rows.some((x: any) => x.inventoryId === line.id)).toBe(false);
  });

  it('refuses a token without sellorder:read', async () => {
    const r = await call(bearerNone, { limit: 5 });
    const body = r.body as any;
    expect(body.result).toBeUndefined();
    expect(body.error.message).toMatch(/insufficient_scope/);
  });

  it('returns every match when limit is omitted, and honours a limit past the old cap', async () => {
    const sql = getTestDb();
    const { token } = await loginAs(ALEX);
    const line = await freeSellableLine(token);
    // The seed has fewer than 100 sellable lots; clone one past the old caps.
    const cols = (await sql<{ c: string }[]>`
      SELECT column_name AS c FROM information_schema.columns
      WHERE table_name = 'order_lines' AND column_name <> 'id'`).map((r) => r.c).join(', ');
    const clones = await sql.unsafe<{ id: string }[]>(
      `INSERT INTO order_lines (${cols}) SELECT ${cols} FROM order_lines, generate_series(1, 230)
       WHERE id = $1 RETURNING id`, [line.id]);
    try {
      const all = JSON.parse(((await call(bearerRead, {})).body as any).result.content[0].text);
      expect(all.length).toBeGreaterThan(230);
      const ids = new Set(all.map((x: any) => x.inventoryId));
      for (const cl of clones) expect(ids.has(cl.id)).toBe(true);

      const capped = JSON.parse(((await call(bearerRead, { limit: 210 })).body as any).result.content[0].text);
      expect(capped).toHaveLength(210);
    } finally {
      await sql`DELETE FROM order_lines WHERE id IN ${sql(clones.map((c) => c.id))}`;
    }
  });
});

describe('MCP list_sell_orders / get_sell_order', () => {
  let bearerRead: string;
  let bearerNone: string;
  beforeAll(async () => {
    await resetDb();
    const key = await generateSigningKey();
    process.env.__TEST_OAUTH_KEY__ = key;
    process.env.OAUTH_ISSUER_URL = 'http://localhost:8787';
    const sql = getTestDb();
    const u = (await sql<{ id: string }[]>`SELECT id FROM users WHERE active LIMIT 1`)[0].id;
    const env = {
      OAUTH_ISSUER_URL: 'http://localhost:8787',
      OAUTH_SIGNING_KEY_CURRENT: key,
      OAUTH_ACCESS_TOKEN_TTL_SEC: '900',
    } as any;
    const rc = await createOAuthClient(sql, {
      name: 'so-lister', redirectUris: [],
      grantTypes: ['client_credentials'], scopes: ['sellorder:read'],
      createdBy: u, public: false,
    });
    const nc = await createOAuthClient(sql, {
      name: 'market-only-2', redirectUris: [],
      grantTypes: ['client_credentials'], scopes: ['market:read'],
      createdBy: u, public: false,
    });
    bearerRead = await signAccessToken(env, { clientId: rc.clientId, userId: null, scopes: ['sellorder:read'] });
    bearerNone = await signAccessToken(env, { clientId: nc.clientId, userId: null, scopes: ['market:read'] });
  });

  const rpc = (bearer: string, method: string, params?: unknown) =>
    api('POST', '/api/mcp', {
      headers: { authorization: `Bearer ${bearer}` },
      body: { jsonrpc: '2.0', id: 1, method, params },
    });
  const tool = async (bearer: string, name: string, args: unknown) => {
    const body = (await rpc(bearer, 'tools/call', { name, arguments: args })).body as any;
    return body;
  };
  const payload = (body: any) => JSON.parse(body.result.content[0].text);

  it('lists the read tools only to a sellorder:read token', async () => {
    const names = (t: string) => rpc(t, 'tools/list').then(r => (r.body as any).result.tools.map((x: any) => x.name));
    expect(await names(bearerRead)).toEqual(expect.arrayContaining(['list_sell_orders', 'get_sell_order']));
    expect(await names(bearerNone)).not.toContain('list_sell_orders');
    const refused = await tool(bearerNone, 'list_sell_orders', {});
    expect(refused.error.message).toMatch(/insufficient_scope/);
  });

  it('returns every order, past the REST page size, with count matching', async () => {
    const sql = getTestDb();
    const customerId = (await sql<{ id: string }[]>`SELECT id FROM customers ORDER BY name LIMIT 1`)[0].id;
    const ids: string[] = [];
    for (let i = 0; i < 230; i++) ids.push(`SO-MCP${String(i).padStart(4, '0')}`);
    await sql`
      INSERT INTO sell_orders (id, customer_id, status)
      SELECT x, ${customerId}, 'Draft' FROM unnest(${ids}::text[]) AS x
    `;
    try {
      const all = payload(await tool(bearerRead, 'list_sell_orders', {}));
      const total = (await sql<{ n: number }[]>`
        SELECT COUNT(*)::int AS n FROM sell_orders WHERE archived_at IS NULL`)[0].n;
      expect(all.count).toBe(total);
      expect(all.orders).toHaveLength(total);
      const got = new Set(all.orders.map((o: any) => o.id));
      for (const id of ids) expect(got.has(id)).toBe(true);

      const shipped = payload(await tool(bearerRead, 'list_sell_orders', { status: 'Shipped' }));
      expect(shipped.orders.every((o: any) => o.status === 'Shipped')).toBe(true);
      expect(shipped.orders.some((o: any) => ids.includes(o.id))).toBe(false);
    } finally {
      await sql`DELETE FROM sell_orders WHERE id IN ${sql(ids)}`;
    }
  });

  it('filters by customer and date, and rejects a bad status or date', async () => {
    const { token } = await loginAs(ALEX);
    const line = await freeSellableLine(token);
    const cust = (await api<{ items: { id: string; name: string }[] }>('GET', '/api/customers', { token })).body.items[0];
    const created = await api<{ id: string }>('POST', '/api/sell-orders', {
      token,
      body: { customerId: cust.id, lines: [{ inventoryId: line.id, category: 'RAM', label: 'x', qty: 1, unitPrice: 12.5 }] },
    });
    expect(created.status).toBe(201);
    const today = todayIn(REPORTING_TZ);

    const mine = payload(await tool(bearerRead, 'list_sell_orders', { customer: cust.name.toUpperCase(), from: today }));
    expect(mine.orders.map((o: any) => o.id)).toContain(created.body.id);
    expect(mine.orders.every((o: any) => o.customer.id === cust.id)).toBe(true);

    const past = payload(await tool(bearerRead, 'list_sell_orders', { to: '2000-01-01' }));
    expect(past.count).toBe(0);
    // The last day there is: the day after it is a year past 9999.
    const ever = payload(await tool(bearerRead, 'list_sell_orders', { to: '9999-12-31' }));
    expect(ever.orders.map((o: any) => o.id)).toContain(created.body.id);

    const badStatus = await tool(bearerRead, 'list_sell_orders', { status: 'Lost' });
    expect(badStatus.result.isError).toBe(true);
    expect(badStatus.result.content[0].text).toMatch(/unknown status/);
    const badDate = await tool(bearerRead, 'list_sell_orders', { from: '12/01/2026' });
    expect(badDate.result.isError).toBe(true);
    expect((await tool(bearerRead, 'list_sell_orders', { from: '2026-02-30' })).result.isError).toBe(true);
  });

  it('bounds from and to by Denver business days', async () => {
    const { token } = await loginAs(ALEX);
    const line = await freeSellableLine(token);
    const cust = (await api<{ items: { id: string }[] }>('GET', '/api/customers', { token })).body.items[0];
    const created = await api<{ id: string }>('POST', '/api/sell-orders', {
      token,
      body: { customerId: cust.id, lines: [{ inventoryId: line.id, category: 'RAM', label: 'x', qty: 1, unitPrice: 1 }] },
    });
    // 18:30 MST on 14 January is 01:30 UTC on the 15th.
    await getTestDb()`UPDATE sell_orders SET created_at = '2026-01-15T01:30:00Z' WHERE id = ${created.body.id}`;
    const on = async (day: string) =>
      payload(await tool(bearerRead, 'list_sell_orders', { from: day, to: day })).orders.map((o: any) => o.id);
    expect(await on('2026-01-14')).toContain(created.body.id);
    expect(await on('2026-01-15')).not.toContain(created.body.id);
  });

  it('gets one order with every line and its totals', async () => {
    const { token } = await loginAs(ALEX);
    // The order below takes 2; the seed's lines hold 1-12 at random.
    const line = await freeSellableLine(token, 2);
    const customerId = (await api<{ items: { id: string }[] }>('GET', '/api/customers', { token })).body.items[0].id;
    const created = await api<{ id: string }>('POST', '/api/sell-orders', {
      token,
      body: { customerId, notes: 'via test', lines: [{ inventoryId: line.id, category: 'RAM', label: 'x', qty: 2, unitPrice: 10 }] },
    });
    const o = payload(await tool(bearerRead, 'get_sell_order', { id: created.body.id.toLowerCase() }));
    expect(o.id).toBe(created.body.id);
    expect(o.status).toBe('Draft');
    expect(o.notes).toBe('via test');
    expect(o.lines).toHaveLength(1);
    expect(o.lines[0]).toMatchObject({ qty: 2, unitPriceUsd: 10, lineTotalUsd: 20, inventoryId: line.id });
    expect(o.totalUsd).toBe(20);

    const missing = await tool(bearerRead, 'get_sell_order', { id: 'SO-NOPE' });
    expect(missing.result.isError).toBe(true);
    expect(missing.result.content[0].text).toMatch(/not found/);
  });
});

describe('MCP create_sell_order_draft', () => {
  let bearerWrite: string;
  let bearerRead: string;
  beforeAll(async () => {
    await resetDb();
    const key = await generateSigningKey();
    process.env.__TEST_OAUTH_KEY__ = key;
    process.env.OAUTH_ISSUER_URL = 'http://localhost:8787';
    const sql = getTestDb();
    const u = (await sql<{ id: string }[]>`SELECT id FROM users WHERE active LIMIT 1`)[0].id;
    const env = {
      OAUTH_ISSUER_URL: 'http://localhost:8787',
      OAUTH_SIGNING_KEY_CURRENT: key,
      OAUTH_ACCESS_TOKEN_TTL_SEC: '900',
    } as any;
    const wc = await createOAuthClient(sql, {
      name: 'so-writer', redirectUris: [],
      grantTypes: ['client_credentials'], scopes: ['sellorder:read', 'sellorder:write'],
      createdBy: u, public: false,
    });
    const rc = await createOAuthClient(sql, {
      name: 'so-reader2', redirectUris: [],
      grantTypes: ['client_credentials'], scopes: ['sellorder:read'],
      createdBy: u, public: false,
    });
    bearerWrite = await signAccessToken(env, { clientId: wc.clientId, userId: null, scopes: ['sellorder:read', 'sellorder:write'] });
    bearerRead = await signAccessToken(env, { clientId: rc.clientId, userId: null, scopes: ['sellorder:read'] });
  });

  const create = (bearer: string, args: unknown, id = 1) =>
    api('POST', '/api/mcp', {
      headers: { authorization: `Bearer ${bearer}` },
      body: { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'create_sell_order_draft', arguments: args } },
    });

  async function aFreeLineId(): Promise<{ id: string; sellPrice: number }> {
    const { token } = await loginAs(ALEX);
    const line = await freeSellableLine(token);
    return { id: line.id, sellPrice: line.sell_price };
  }

  it('creates a Draft for the default MCP customer with a derived label', async () => {
    const sql = getTestDb();
    const { id: invId } = await aFreeLineId();
    const r = await create(bearerWrite, { lines: [{ inventoryId: invId, qty: 1, unitPrice: 50 }] });
    const body = r.body as any;
    expect(body.error).toBeUndefined();
    const payload = JSON.parse(body.result.content[0].text);
    expect(payload.status).toBe('Draft');
    expect(payload.id).toMatch(/^SO-/);
    expect(payload.customerId).toBe('f30f98bc-09c7-4108-b083-c7d69cc9968c');

    const so = (await sql<{ status: string; customer_id: string }[]>`
      SELECT status, customer_id FROM sell_orders WHERE id = ${payload.id}
    `)[0];
    expect(so.status).toBe('Draft');
    expect(so.customer_id).toBe('f30f98bc-09c7-4108-b083-c7d69cc9968c');

    const sol = (await sql<{ inventory_id: string; label: string; unit_price: number }[]>`
      SELECT inventory_id, label, unit_price::float AS unit_price FROM sell_order_lines WHERE sell_order_id = ${payload.id}
    `)[0];
    expect(sol.inventory_id).toBe(invId);
    expect(sol.label.length).toBeGreaterThan(0);
    expect(sol.unit_price).toBe(50);

    const ev = (await sql<{ detail: { source: string } }[]>`
      SELECT detail FROM sell_order_events WHERE sell_order_id = ${payload.id} AND kind = 'created'
    `)[0];
    expect(ev.detail.source).toMatch(/^mcp:/);
  });

  it('refuses a sellorder:read-only token with insufficient_scope', async () => {
    const { id: invId } = await aFreeLineId();
    const r = await create(bearerRead, { lines: [{ inventoryId: invId, qty: 1, unitPrice: 50 }] });
    const body = r.body as any;
    expect(body.result).toBeUndefined();
    expect(body.error.message).toMatch(/insufficient_scope/);
  });

  // Validation failures are tool results, not protocol errors — see the same
  // assertion in mcp-server.test.ts for why that distinction matters.
  it('rejects an unknown inventoryId as a tool result', async () => {
    const r = await create(bearerWrite, { lines: [{ inventoryId: '00000000-0000-0000-0000-000000000000', qty: 1, unitPrice: 10 }] });
    const body = r.body as any;
    expect(body.error).toBeUndefined();
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toMatch(/not found/);
  });

  it('rejects oversell beyond available qty as a tool result', async () => {
    const { id: invId } = await aFreeLineId();
    const r = await create(bearerWrite, { lines: [{ inventoryId: invId, qty: 999999, unitPrice: 10 }] });
    const body = r.body as any;
    expect(body.error).toBeUndefined();
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toMatch(/exceeds inventory available/);
  });
});
