import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeAll } from 'vitest';
import { builtInAccess } from '@recycle-erp/shared';
import { resetDb, getTestDb } from './helpers/db';
import { createOAuthClient } from '../src/oauth/clients';
import { signAccessToken, generateSigningKey, restrictScopes } from '../src/oauth/tokens';
import { BRIDGED_TOOLS } from '../src/mcp/tools/bridged';
import { api } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';

const NEW_SCOPES = ['finance:read', 'po:read', 'inventory:read'] as const;
// Every scope a bridged tool needs, so the smoke tests below cover each tool
// any domain file adds.
const BRIDGED_SCOPES = [...new Set(BRIDGED_TOOLS.map(t => t.scope))] as any[];

async function rpc(bearer: string, method: string, params: Record<string, unknown> = {}) {
  const r = await api('POST', '/api/mcp', {
    headers: { authorization: `Bearer ${bearer}` },
    body: { jsonrpc: '2.0', id: 1, method, params },
  });
  return r.body as any;
}
async function call(bearer: string, name: string, args: Record<string, unknown> = {}) {
  const body = await rpc(bearer, 'tools/call', { name, arguments: args });
  const text = body.result?.content?.[0]?.text;
  return { isError: body.result?.isError === true, text, json: body.result?.isError ? null : JSON.parse(text) };
}

describe('MCP route bridge', () => {
  let manager: string;
  let purchaser: string;
  let service: string;
  let narrow: string;
  let alexCookie: string;

  beforeAll(async () => {
    await resetDb();
    const key = await generateSigningKey();
    process.env.__TEST_OAUTH_KEY__ = key;
    process.env.OAUTH_ISSUER_URL = 'http://localhost:8787';
    const sql = getTestDb();
    const env = {
      OAUTH_ISSUER_URL: 'http://localhost:8787',
      OAUTH_SIGNING_KEY_CURRENT: key,
      OAUTH_ACCESS_TOKEN_TTL_SEC: '900',
    } as any;
    const alex = await loginAs(ALEX);
    const marcus = await loginAs(MARCUS);
    alexCookie = alex.token;
    const client = await createOAuthClient(sql, {
      name: 'bridge', redirectUris: [], grantTypes: ['client_credentials'],
      scopes: BRIDGED_SCOPES, createdBy: alex.user.id, public: false,
    });
    manager = await signAccessToken(env, { clientId: client.clientId, userId: alex.user.id, scopes: BRIDGED_SCOPES });
    // A purchaser can never be granted these through consent; the token is
    // minted directly to prove the routes' own role checks still run.
    purchaser = await signAccessToken(env, { clientId: client.clientId, userId: marcus.user.id, scopes: BRIDGED_SCOPES });
    service = await signAccessToken(env, { clientId: client.clientId, userId: null, scopes: BRIDGED_SCOPES });
    narrow = await signAccessToken(env, {
      clientId: client.clientId, userId: alex.user.id, scopes: ['po:read', 'inventory:read'],
    });
  });

  it('leaves out eBay links without leads:read, and sales without sellorder:read', async () => {
    const sql = getTestDb();
    const [lot] = await sql<{ id: string }[]>`
      SELECT ol.id FROM order_lines ol JOIN orders o ON o.id = ol.order_id
       WHERE ol.status IN ('Reviewing', 'Done') AND o.archived_at IS NULL AND ol.qty > 0 LIMIT 1`;
    await sql`
      INSERT INTO ebay_listings (id, qty, list_price, title, spec, status, inventory_id)
      VALUES ('EB-7001', 1, 10, 't', 's', 'Queued', ${lot.id})`;
    const linked = (items: any[]) => items.some(i => (i.ebay ?? []).some((l: any) => l.listingId === 'EB-7001'));
    const hasEbayKey = (items: any[]) => items.some(i => 'ebay' in i);

    const full = await call(manager, 'search_inventory', {});
    expect(linked(full.json.items)).toBe(true);
    const bare = await call(narrow, 'search_inventory', {});
    expect(bare.isError).toBe(false);
    expect(bare.json.items.length).toBe(full.json.items.length);
    expect(hasEbayKey(bare.json.items)).toBe(false);

    const lines = (r: any) => r.json.products.flatMap((p: any) => p.lines);
    expect(linked(lines(await call(manager, 'list_inventory_products', {})))).toBe(true);
    expect(hasEbayKey(lines(await call(narrow, 'list_inventory_products', {})))).toBe(false);

    const [po] = await sql<{ id: string }[]>`
      SELECT ol.order_id AS id FROM sell_order_lines sol JOIN order_lines ol ON ol.id = sol.inventory_id
        JOIN sell_orders so ON so.id = sol.sell_order_id WHERE so.status = 'Done' AND sol.qty > 0 LIMIT 1`;
    const withSales = await call(manager, 'get_purchase_order', { id: po.id });
    expect(withSales.json.order.sellOrders.length).toBeGreaterThan(0);
    expect(withSales.json.order.lines.some((l: any) => 'finalSellPrice' in l)).toBe(true);
    const without = await call(narrow, 'get_purchase_order', { id: po.id });
    expect(without.isError).toBe(false);
    expect(without.json.order.sellOrders).toBeUndefined();
    expect(without.json.order.lines.length).toBe(withSales.json.order.lines.length);
    expect(without.json.order.lines.some((l: any) => 'finalSellPrice' in l || 'finalSoldQty' in l)).toBe(false);

    expect((await call(manager, 'get_purchase_order_checks', { id: po.id })).json.sellOrderPrices).toBeDefined();
    const checks = await call(narrow, 'get_purchase_order_checks', { id: po.id });
    expect(checks.isError).toBe(false);
    expect(checks.json.sellOrderPrices).toBeUndefined();
  });

  it('lists every bridged tool for a token holding the new scopes', async () => {
    const names = (await rpc(manager, 'tools/list')).result.tools.map((t: any) => t.name);
    for (const t of BRIDGED_TOOLS) expect(names).toContain(t.def.name);
  });

  it('get_dashboard returns what the UI route returns', async () => {
    const viaMcp = await call(manager, 'get_dashboard', { range: '90d' });
    expect(viaMcp.isError).toBe(false);
    const viaUi = await api('GET', '/api/dashboard?range=90d', { cookies: { at: alexCookie } });
    expect(viaUi.status).toBe(200);
    expect(viaMcp.json).toEqual(viaUi.body);
  });

  it('list tools return the whole list across pages', async () => {
    const r = await call(manager, 'list_purchase_orders', {});
    expect(r.isError).toBe(false);
    expect(r.json.complete).toBe(true);
    expect(r.json.count).toBe(r.json.orders.length);
    const total = (await getTestDb()<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM orders WHERE archived_at IS NULL`)[0].n;
    expect(r.json.count).toBe(total);
  });

  it('runs the route\'s own role checks: a purchaser is refused manager-only books', async () => {
    const r = await call(purchaser, 'get_accounting_summary', { from: '2026-01-01', to: '2026-12-31' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/403/);
  });

  it('refuses a service-client token, which has no user to read as', async () => {
    const r = await call(service, 'get_dashboard', {});
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/service-client/);
  });

  it('rejects an id that is not a plain path segment', async () => {
    const r = await call(manager, 'get_purchase_order', { id: '../tracker/llm-keys' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/must be an id/);
  });

  it('rejects arguments the tool does not declare', async () => {
    const r = await call(manager, 'get_fx_rates', { path: '/api/tracker/llm-keys' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/unknown argument/);
  });

  it('cannot be borrowed from the network: a bare request is still 401', async () => {
    const r = await api('GET', '/api/orders', { headers: { 'X-Proxy-Secret': 'x' } });
    expect(r.status).toBe(401);
  });

  it('keeps the new scopes manager-only', () => {
    expect(restrictScopes([...NEW_SCOPES], { role: 'purchaser', access: builtInAccess('purchaser') })).toEqual([]);
    expect(restrictScopes([...NEW_SCOPES], { role: 'ebay', access: builtInAccess('ebay') })).toEqual([]);
    expect(restrictScopes([...NEW_SCOPES], { role: 'manager', access: builtInAccess('manager') })).toEqual([...NEW_SCOPES]);
  });

  it('every tool without required arguments answers for a manager', async () => {
    for (const t of BRIDGED_TOOLS) {
      if (t.def.inputSchema.required?.length || t.external) continue;
      const r = await call(manager, t.def.name, {});
      expect({ tool: t.def.name, isError: r.isError, text: r.isError ? r.text : '' })
        .toEqual({ tool: t.def.name, isError: false, text: '' });
    }
  });

  it('every tool with an id answers for a real record', async () => {
    const sql = getTestDb();
    const po = (await sql<{ id: string }[]>`SELECT id FROM orders ORDER BY created_at DESC LIMIT 1`)[0].id;
    const lot = (await sql<{ id: string }[]>`SELECT id::text FROM order_lines LIMIT 1`)[0].id;
    for (const [name, args] of [
      ['get_purchase_order', { id: po }],
      ['get_purchase_order_history', { id: po }],
      ['get_purchase_order_checks', { id: po }],
      ['get_accounting_for_record', { kind: 'po', id: po }],
      ['get_payments_for_record', { kind: 'po', id: po }],
      ['get_inventory_item', { id: lot }],
      ['get_part_history', { partNumber: 'X' }],
      ['get_accounting_summary', { from: '2026-01-01', to: '2026-12-31' }],
    ] as const) {
      const r = await call(manager, name, args);
      expect({ name, err: r.isError ? r.text : null }).toEqual({ name, err: null });
    }
  });

  it('migrations 0293 and 0295 widen self-registered connectors, not service clients', async () => {
    const sql = getTestDb();
    const owner = (await sql<{ id: string }[]>`SELECT id FROM users WHERE role = 'manager' LIMIT 1`)[0].id;
    const old = ['market:read', 'market:write', 'sellorder:read', 'sellorder:write', 'wechat:read'];
    const connector = await createOAuthClient(sql, {
      name: 'claude', redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
      grantTypes: ['authorization_code', 'refresh_token'], scopes: old as any, createdBy: null, public: true,
    });
    const svc = await createOAuthClient(sql, {
      name: 'svc', redirectUris: [], grantTypes: ['client_credentials'],
      scopes: ['sellorder:read'], createdBy: owner, public: false,
    });
    for (const name of ['0293_oauth_erp_read_scopes.sql', '0295_oauth_crm_leads_ops_scopes.sql']) {
      const file = readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
      await sql.unsafe(file);
      await sql.unsafe(file); // idempotent: a second run adds nothing
    }
    const scopesOf = async (id: string) =>
      (await sql<{ scopes: string[] }[]>`SELECT scopes FROM oauth_clients WHERE id = ${id}`)[0].scopes;
    // erp:sql is opt-in: never added to an existing connector.
    expect(await scopesOf(connector.clientId)).toEqual([...old, ...NEW_SCOPES, 'crm:read', 'leads:read', 'ops:read']);
    expect(await scopesOf(svc.clientId)).toEqual(['sellorder:read']);
  });

  it('0303 takes 0293\'s scopes back from narrow connectors, and from no one else', async () => {
    const sql = getTestDb();
    const owner = (await sql<{ id: string }[]>`SELECT id FROM users WHERE role = 'manager' LIMIT 1`)[0].id;
    const full = ['market:read', 'market:write', 'sellorder:read', 'sellorder:write', 'wechat:read'];
    const make = (name: string, scopes: string[], createdBy: string | null) => createOAuthClient(sql, {
      name, redirectUris: ['https://example.com/cb'], grantTypes: ['authorization_code', 'refresh_token'],
      scopes: scopes as any, createdBy, public: false,
    });
    const unscoped = await make('dcr-unscoped', full, null);
    const narrowDcr = await make('dcr-narrow', ['market:read', 'sellorder:read'], null);
    const narrowMinted = await make('minted-narrow', ['sellorder:read', 'crm:read'], owner);
    await sql`
      UPDATE oauth_clients
         SET created_at = (SELECT applied_at FROM schema_migrations
                            WHERE filename = '0293_oauth_erp_read_scopes.sql') - INTERVAL '1 day'
       WHERE id IN ${sql([unscoped.clientId, narrowDcr.clientId, narrowMinted.clientId])}`;
    const run = (name: string) => sql.unsafe(readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
    await run('0293_oauth_erp_read_scopes.sql');
    const deliberate = await make('minted-since', ['sellorder:read', 'po:read'], owner);
    await run('0303_oauth_undo_0293_narrow_backfill.sql');
    await run('0303_oauth_undo_0293_narrow_backfill.sql');

    const scopesOf = async (id: string) =>
      (await sql<{ scopes: string[] }[]>`SELECT scopes FROM oauth_clients WHERE id = ${id}`)[0].scopes;
    expect(await scopesOf(unscoped.clientId)).toEqual([...full, ...NEW_SCOPES]);
    expect(await scopesOf(narrowDcr.clientId)).toEqual(['market:read', 'sellorder:read']);
    expect(await scopesOf(narrowMinted.clientId)).toEqual(['sellorder:read', 'crm:read']);
    expect(await scopesOf(deliberate.clientId)).toEqual(['sellorder:read', 'po:read']);
  });

  it('0297 takes 0295\'s scopes back from narrow connectors, and from no one else', async () => {
    const sql = getTestDb();
    const owner = (await sql<{ id: string }[]>`SELECT id FROM users WHERE role = 'manager' LIMIT 1`)[0].id;
    const full = ['market:read', 'market:write', 'sellorder:read', 'sellorder:write', 'wechat:read'];
    const make = (name: string, scopes: string[], createdBy: string | null) => createOAuthClient(sql, {
      name, redirectUris: ['https://example.com/cb'], grantTypes: ['authorization_code', 'refresh_token'],
      scopes: scopes as any, createdBy, public: false,
    });
    const unscoped = await make('dcr-unscoped', full, null);
    const narrowDcr = await make('dcr-narrow', ['market:read', 'sellorder:read'], null);
    const narrowMinted = await make('minted-narrow', ['sellorder:read'], owner);
    // Before 0295 ran, as every client on prod is when both run in one boot.
    await sql`
      UPDATE oauth_clients
         SET created_at = (SELECT applied_at FROM schema_migrations
                            WHERE filename = '0295_oauth_crm_leads_ops_scopes.sql') - INTERVAL '1 day'
       WHERE id IN ${sql([unscoped.clientId, narrowDcr.clientId, narrowMinted.clientId])}`;
    const run = (name: string) => sql.unsafe(readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
    await run('0295_oauth_crm_leads_ops_scopes.sql');
    // Made since, with the scopes on purpose: left alone.
    const deliberate = await make('minted-since', ['sellorder:read', 'crm:read'], owner);
    await run('0297_mcp_reader_limits.sql');
    await run('0297_mcp_reader_limits.sql');

    const scopesOf = async (id: string) =>
      (await sql<{ scopes: string[] }[]>`SELECT scopes FROM oauth_clients WHERE id = ${id}`)[0].scopes;
    expect(await scopesOf(unscoped.clientId)).toEqual([...full, 'crm:read', 'leads:read', 'ops:read']);
    expect(await scopesOf(narrowDcr.clientId)).toEqual(['market:read', 'sellorder:read']);
    expect(await scopesOf(narrowMinted.clientId)).toEqual(['sellorder:read']);
    expect(await scopesOf(deliberate.clientId)).toEqual(['sellorder:read', 'crm:read']);
  });

  it('a token with no user behind it lists no bridged tool', async () => {
    const names = (await rpc(service, 'tools/list')).result.tools.map((t: any) => t.name);
    for (const t of BRIDGED_TOOLS) expect(names).not.toContain(t.def.name);
    // The user's token with the same scopes still lists them all.
    const withUser = (await rpc(manager, 'tools/list')).result.tools.map((t: any) => t.name);
    for (const t of BRIDGED_TOOLS) expect(withUser).toContain(t.def.name);
  });

  it('every bridged tool is read-only', () => {
    for (const t of BRIDGED_TOOLS) expect(t.def.annotations.readOnlyHint).toBe(true);
  });
});
