import { describe, it, expect, beforeAll } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { createOAuthClient } from '../src/oauth/clients';
import { signAccessToken, generateSigningKey } from '../src/oauth/tokens';
import { CRM_TOOLS } from '../src/mcp/tools/bridgedCrm';
import { api } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';

const SCOPES = ['crm:read'] as any[];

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

describe('MCP crm:read tools', () => {
  let manager: string;
  let purchaser: string;
  let soId: string;
  let supplierId: string;
  let marcusId: string;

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
    marcusId = marcus.user.id;
    const client = await createOAuthClient(sql, {
      name: 'crm', redirectUris: [], grantTypes: ['client_credentials'],
      scopes: SCOPES, createdBy: alex.user.id, public: false,
    });
    manager = await signAccessToken(env, { clientId: client.clientId, userId: alex.user.id, scopes: SCOPES });
    // Minted directly: consent would never grant a purchaser crm:read. It proves
    // the routes' own role checks still run behind the tools.
    purchaser = await signAccessToken(env, { clientId: client.clientId, userId: marcus.user.id, scopes: SCOPES });

    // More rows than one page of every paged route (200 for cursor routes,
    // offset pages of 200 for suppliers), so "the whole list" has to cross a page boundary.
    soId = (await sql<{ id: string }[]>`SELECT id FROM sell_orders ORDER BY created_at DESC LIMIT 1`)[0].id;
    await sql`
      INSERT INTO after_sales_cases (id, sell_order_id, issue, amount, currency_code, created_at)
      SELECT 'AS-MCP-' || g, ${soId}, 'issue ' || g, g, CASE WHEN g % 2 = 0 THEN 'CNY' ELSE 'USD' END,
             NOW() - (g || ' minutes')::interval
      FROM generate_series(1, 205) g`;
    await sql`
      INSERT INTO web_submissions (id, site, kind, email, payload, created_at)
      SELECT 'WS-MCP-' || g, CASE WHEN g % 2 = 0 THEN 'ram4cash' ELSE 'recycleservers' END, 'quote',
             'seller' || g || '@example.com', '{}'::jsonb, NOW() - (g || ' minutes')::interval
      FROM generate_series(1, 205) g`;
    await sql`
      INSERT INTO web_submission_messages (submission_id, direction, from_addr, to_addr, subject, body_text, message_id, status)
      VALUES ('WS-MCP-1', 'in', 'seller1@example.com', 'sell@ram4cash.com', 'My RAM', 'hello', '<mcp-1@test>', 'received')`;
    await sql`
      INSERT INTO suppliers (name, owner_id)
      SELECT 'MCP Supplier ' || g, ${marcusId} FROM generate_series(1, 210) g`;
    supplierId = (await sql<{ id: string }[]>`SELECT id::text FROM suppliers WHERE name = 'MCP Supplier 1'`)[0].id;
  });

  it('lists every crm tool for a crm:read token', async () => {
    const names = (await rpc(manager, 'tools/list')).result.tools.map((t: any) => t.name);
    for (const t of CRM_TOOLS) expect(names).toContain(t.def.name);
  });

  it('list_customers returns every customer', async () => {
    const r = await call(manager, 'list_customers', {});
    expect(r.isError).toBe(false);
    const n = (await getTestDb()<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM customers`)[0].n;
    expect(n).toBeGreaterThan(0);
    expect(r.json).toMatchObject({ count: n, complete: true });
    expect(r.json.items).toHaveLength(n);
    expect(r.json.items[0]).toHaveProperty('lifetime_revenue');
  });

  it('list_suppliers reads every offset page', async () => {
    const r = await call(manager, 'list_suppliers', { status: 'all' });
    expect(r.isError).toBe(false);
    const n = (await getTestDb()<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM suppliers`)[0].n;
    expect(n).toBeGreaterThan(200);
    expect(r.json).toMatchObject({ count: n, complete: true });
    expect(new Set(r.json.items.map((s: any) => s.id)).size).toBe(n);
    expect(r.json.counts).toHaveProperty('total');
  });

  it('list_suppliers resumes from an offset', async () => {
    const r = await call(manager, 'list_suppliers', { status: 'all', offset: '200' });
    expect(r.isError).toBe(false);
    const n = (await getTestDb()<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM suppliers`)[0].n;
    expect(r.json.count).toBe(n - 200);
  });

  it('get_supplier returns the detail', async () => {
    const r = await call(manager, 'get_supplier', { id: supplierId });
    expect(r.isError).toBe(false);
    expect(r.json).toMatchObject({ id: supplierId, name: 'MCP Supplier 1' });
    for (const k of ['timeline', 'orders', 'sold']) expect(Array.isArray(r.json[k])).toBe(true);
  });

  it('list_after_sales returns every case across pages', async () => {
    const r = await call(manager, 'list_after_sales', {});
    expect(r.isError).toBe(false);
    const n = (await getTestDb()<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM after_sales_cases`)[0].n;
    expect(n).toBeGreaterThan(200);
    expect(r.json).toMatchObject({ count: n, complete: true });
    expect(new Set(r.json.rows.map((c: any) => c.id)).size).toBe(n);
  });

  it('get_after_sales_summary, get_after_sales and get_after_sales_for_sell_order answer', async () => {
    const s = await call(manager, 'get_after_sales_summary');
    expect(s.isError).toBe(false);
    expect(s.json.byStatus.Open.count).toBeGreaterThanOrEqual(205);

    const one = await call(manager, 'get_after_sales', { id: 'AS-MCP-1' });
    expect(one.isError).toBe(false);
    expect(one.json.case).toMatchObject({ id: 'AS-MCP-1', status: 'Open', currency: 'USD', amount: 1 });

    const bySo = await call(manager, 'get_after_sales_for_sell_order', { sellOrderId: soId });
    expect(bySo.isError).toBe(false);
    expect(bySo.json.cases.length).toBeGreaterThanOrEqual(205);
  });

  it('list_web_submissions returns every row across pages, with filters', async () => {
    const r = await call(manager, 'list_web_submissions', {});
    expect(r.isError).toBe(false);
    const n = (await getTestDb()<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM web_submissions`)[0].n;
    expect(n).toBeGreaterThan(200);
    expect(r.json).toMatchObject({ count: n, complete: true });
    expect(new Set(r.json.items.map((w: any) => w.id)).size).toBe(n);

    const site = await call(manager, 'list_web_submissions', { site: 'ram4cash', q: 'WS-MCP' });
    expect(site.isError).toBe(false);
    expect(site.json.count).toBe(102);
    expect(site.json.items.every((w: any) => w.site === 'ram4cash')).toBe(true);
  });

  it('get_web_submission merges the submission and its email thread, without mailbox config', async () => {
    const r = await call(manager, 'get_web_submission', { id: 'WS-MCP-1' });
    expect(r.isError).toBe(false);
    expect(r.json.submission).toMatchObject({ id: 'WS-MCP-1', site: 'recycleservers', photos: [] });
    expect(r.json.messages).toHaveLength(1);
    expect(r.json.messages[0]).toMatchObject({ direction: 'in', body: 'hello' });
    expect(r.json).not.toHaveProperty('mail');
  });

  it('a purchaser is refused the manager-only routes', async () => {
    for (const [name, args] of [
      ['list_customers', {}],
      ['list_after_sales', {}],
      ['get_after_sales_summary', {}],
      ['get_after_sales', { id: 'AS-MCP-1' }],
      ['get_after_sales_for_sell_order', { sellOrderId: soId }],
      ['list_web_submissions', {}],
      ['get_web_submission', { id: 'WS-MCP-1' }],
    ] as const) {
      const r = await call(purchaser, name, args);
      expect({ name, isError: r.isError, has403: /403/.test(r.text ?? '') }).toEqual({ name, isError: true, has403: true });
    }
  });

  it('a purchaser sees only their own suppliers', async () => {
    const r = await call(purchaser, 'list_suppliers', { status: 'all' });
    expect(r.isError).toBe(false);
    const n = (await getTestDb()<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM suppliers WHERE owner_id = ${marcusId}`)[0].n;
    expect(r.json.count).toBe(n);
  });

  it('rejects a bad id', async () => {
    for (const [name, args, msg] of [
      ['get_supplier', { id: '../tracker/llm-keys' }, /must be an id/],
      ['get_supplier', { id: 'not-a-uuid' }, /must be a uuid/],
      ['get_after_sales', { id: '../settings' }, /must be an id/],
      ['get_after_sales_for_sell_order', { sellOrderId: 'SO 1' }, /must be an id/],
      ['get_web_submission', { id: 'a/b' }, /must be an id/],
      ['list_suppliers', { offset: '-1' }, /whole number/],
    ] as const) {
      const r = await call(manager, name, args);
      expect({ name, isError: r.isError, ok: msg.test(r.text ?? '') }).toEqual({ name, isError: true, ok: true });
    }
  });

  it('answers 404 for an id that does not exist', async () => {
    for (const [name, args] of [
      ['get_supplier', { id: '00000000-0000-0000-0000-000000000000' }],
      ['get_after_sales', { id: 'AS-NOPE' }],
      ['get_web_submission', { id: 'WS-NOPE' }],
    ] as const) {
      const r = await call(manager, name, args);
      expect({ name, isError: r.isError, has404: /404/.test(r.text ?? '') }).toEqual({ name, isError: true, has404: true });
    }
  });
});
