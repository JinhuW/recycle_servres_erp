import { describe, it, expect, beforeAll } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { createOAuthClient } from '../src/oauth/clients';
import { signAccessToken, generateSigningKey } from '../src/oauth/tokens';
import { OPS_TOOLS } from '../src/mcp/tools/bridgedOps';
import { SALES_TOOLS } from '../src/mcp/tools/bridgedSales';
import { api } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';

const SCOPES = ['ops:read', 'sellorder:read'] as any[];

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

describe('MCP ops:read and sell-order extras', () => {
  let manager: string;
  let purchaser: string;
  let alexCookie: string;
  let alexId: string;

  beforeAll(async () => {
    await resetDb();
    const key = await generateSigningKey();
    process.env.__TEST_OAUTH_KEY__ = key;
    process.env.OAUTH_ISSUER_URL = 'http://localhost:8787';
    const env = {
      OAUTH_ISSUER_URL: 'http://localhost:8787', OAUTH_SIGNING_KEY_CURRENT: key, OAUTH_ACCESS_TOKEN_TTL_SEC: '900',
    } as any;
    const alex = await loginAs(ALEX);
    const marcus = await loginAs(MARCUS);
    alexCookie = alex.token;
    alexId = alex.user.id;
    const client = await createOAuthClient(getTestDb(), {
      name: 'ops', redirectUris: [], grantTypes: ['client_credentials'],
      scopes: SCOPES, createdBy: alex.user.id, public: false,
    });
    manager = await signAccessToken(env, { clientId: client.clientId, userId: alex.user.id, scopes: SCOPES });
    purchaser = await signAccessToken(env, { clientId: client.clientId, userId: marcus.user.id, scopes: SCOPES });
  });

  it('registers each tool under its scope', () => {
    expect(OPS_TOOLS.map(t => t.def.name).sort()).toEqual([
      'get_action', 'get_actions_for_record', 'get_fleet_stats', 'get_home_summary',
      'list_actions', 'list_activity', 'list_archived_actions',
    ]);
    expect(OPS_TOOLS.every(t => t.scope === 'ops:read' && !t.external)).toBe(true);
    expect(SALES_TOOLS.map(t => t.def.name).sort()).toEqual([
      'get_sell_order_history', 'get_sell_order_packing_list', 'get_sell_order_stats',
    ]);
    expect(SALES_TOOLS.every(t => t.scope === 'sellorder:read')).toBe(true);
  });

  it('actions: board, counts, one card, cards for a record', async () => {
    const po = (await getTestDb()<{ id: string }[]>`SELECT id FROM orders ORDER BY id LIMIT 1`)[0].id;
    const made = await api<{ item: { id: string } }>('POST', '/api/actions', {
      token: alexCookie, body: { title: 'Chase the supplier', link: { type: 'po', id: po } },
    });
    expect(made.status).toBe(201);
    const id = made.body.item.id;

    const board = await ok(manager, 'list_actions', { countsFor: 'po' });
    expect(board.items.map((i: any) => i.id)).toContain(id);
    expect(board.openCountsByRecord[po]).toBeGreaterThanOrEqual(1);
    const viaUi = await api('GET', '/api/actions', { cookies: { at: alexCookie } });
    expect(board.items).toEqual((viaUi.body as any).items);

    const one = await ok(manager, 'get_action', { id });
    expect(one.item.id).toBe(id);
    expect(one.events.map((e: any) => e.kind)).toContain('created');

    const forPo = await ok(manager, 'get_actions_for_record', { type: 'po', id: po });
    expect(forPo.items.map((i: any) => i.id)).toContain(id);

    const bad = await call(manager, 'get_action', { id: '../activity' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/must be an id/);
    const missing = await call(manager, 'get_action', { id: 'TK-999999' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/404/);
  });

  it('archived actions come back whole, past the route\'s page size', async () => {
    const sql = getTestDb();
    const ids = Array.from({ length: 230 }, (_, i) => `TK-ARC${String(i).padStart(4, '0')}`);
    await sql`
      INSERT INTO action_items (id, title, status, completed_at, created_by)
      SELECT x, 'old done card', 'done', NOW() - INTERVAL '30 days' - (n * INTERVAL '1 minute'), ${alexId}
      FROM unnest(${ids}::text[]) WITH ORDINALITY AS t(x, n)`;
    const total = (await sql<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM action_items
      WHERE removed_at IS NULL AND status = 'done' AND completed_at < NOW() - INTERVAL '14 days'`)[0].n;
    const r = await ok(manager, 'list_archived_actions');
    expect(r.complete).toBe(true);
    expect(r.count).toBe(total);
    expect(new Set(r.items.map((i: any) => i.id)).size).toBe(total);
  });

  it('activity: every event across pages, with the first page\'s counts', async () => {
    const sql = getTestDb();
    const so = (await sql<{ id: string }[]>`SELECT id FROM sell_orders LIMIT 1`)[0].id;
    await sql`
      INSERT INTO sell_order_events (sell_order_id, actor_id, kind, detail)
      SELECT ${so}, ${alexId}, 'line_edited', '{}'::jsonb FROM generate_series(1, 230)`;
    const r = await ok(manager, 'list_activity', { area: 'so' });
    expect(r.complete).toBe(true);
    const total = (await sql<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM sell_order_events`)[0].n;
    expect(r.count).toBe(total);
    expect(r.events).toHaveLength(total);
    expect(r.counts.so).toBe(total);
    expect(r.events.every((e: any) => e.area === 'so')).toBe(true);

    const mine = await ok(manager, 'list_activity', { actor: alexId, action: 'edited', area: 'so' });
    expect(mine.events.every((e: any) => e.actor?.id === alexId)).toBe(true);

    const badActor = await call(manager, 'list_activity', { actor: 'nobody' });
    expect(badActor.isError).toBe(true);
    // The audit page is manager-only, and so is the tool.
    const refused = await call(purchaser, 'list_activity');
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/403/);
  });

  it('activity counts only the ledgers the connector may read', async () => {
    // ops:read and sellorder:read: of the six ledgers only so is readable, and
    // an `areas` naming none of them must not widen the counts to all six.
    const r = await ok(manager, 'list_activity', { area: 'so', areas: '', q: 'SO-' });
    expect(Object.keys(r.counts).sort()).toEqual(['all', 'so']);
    expect(r.withheldAreas).toEqual(expect.arrayContaining(['po', 'inv', 'price', 'acct', 'ebay']));
  });

  it('activity reads a bare since date as the start of that Denver day', async () => {
    const sql = getTestDb();
    const so = (await sql<{ id: string }[]>`SELECT id FROM sell_orders LIMIT 1`)[0].id;
    // 07:30Z on Dec 1 is still Nov 30 in Denver (UTC-7); 07:30 is past its midnight.
    await sql`
      INSERT INTO sell_order_events (sell_order_id, actor_id, kind, detail, created_at)
      VALUES (${so}, ${alexId}, 'line_edited', '{"probe":"before"}'::jsonb, '2036-12-01T06:30:00Z'),
             (${so}, ${alexId}, 'line_edited', '{"probe":"after"}'::jsonb, '2036-12-01T07:30:00Z')`;
    const r = await ok(manager, 'list_activity', { area: 'so', since: '2036-12-01' });
    const probes = r.events.map((e: any) => e.detail?.probe).filter(Boolean);
    expect(probes).toEqual(['after']);
  });

  it('home summary is the Home page\'s answer', async () => {
    const r = await ok(manager, 'get_home_summary');
    const viaUi = await api('GET', '/api/home', { cookies: { at: alexCookie } });
    // Without finance:read or po:read the money is left out; the rest is the page's.
    const { bank: _b, rmb: _r, cashFlow: _c, readyToPay: { commission: _m, ...readyToPay }, ...rest } =
      (viaUi.body as any).manager;
    expect(r).toEqual({ ...(viaUi.body as any), manager: { ...rest, readyToPay }, withheld: r.withheld });
    expect(r.role).toBe('manager');
  });

  it('fleet stats read the ERP\'s own tables', async () => {
    const r = await ok(manager, 'get_fleet_stats', { funnelDays: '7', days: '30' });
    expect(r.health.mirror).toBe(false);
    expect(Array.isArray(r.funnel)).toBe(true);
    expect(r.engineLoss.days).toBe(30);
    expect(r.cohorts.pilot).toBeNull();
    const bad = await call(manager, 'get_fleet_stats', { funnelDays: '500' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/funnelDays must be a whole number from 1 to 92/);
    expect((await call(purchaser, 'get_fleet_stats')).isError).toBe(true);
  });

  it('sell-order stats, history and packing list', async () => {
    const sql = getTestDb();
    const stats = await ok(manager, 'get_sell_order_stats');
    const viaUi = await api('GET', '/api/sell-orders/stats', { cookies: { at: alexCookie } });
    expect(stats).toEqual(viaUi.body);

    const so = (await sql<{ id: string }[]>`
      SELECT so.id FROM sell_orders so
      WHERE EXISTS (SELECT 1 FROM sell_order_lines l WHERE l.sell_order_id = so.id AND l.qty > 0)
      ORDER BY so.id LIMIT 1`)[0].id;
    const history = await ok(manager, 'get_sell_order_history', { id: so });
    expect(Array.isArray(history.events)).toBe(true);

    const list = await ok(manager, 'get_sell_order_packing_list', { id: so });
    const lines = (await sql<{ n: number; units: number }[]>`
      SELECT COUNT(*)::int AS n, COALESCE(SUM(qty), 0)::int AS units
      FROM sell_order_lines WHERE sell_order_id = ${so} AND qty > 0`)[0];
    expect(list.totals.lines).toBe(lines.n);
    expect(list.totals.units).toBe(lines.units);
    expect(list.groups.flatMap((g: any) => g.lines)).toHaveLength(lines.n);

    const byPo = await ok(manager, 'get_sell_order_packing_list', { id: so, groupBy: 'po' });
    expect(byPo.groups.every((g: any) => 'po' in g)).toBe(true);
    expect(byPo.groups.flatMap((g: any) => g.lines)).toHaveLength(lines.n);

    const nowhere = await call(manager, 'get_sell_order_packing_list', { id: so, warehouse: 'NOPE' });
    expect(nowhere.isError).toBe(true);
    expect(nowhere.text).toMatch(/no products in warehouse NOPE/);

    for (const name of ['get_sell_order_history', 'get_sell_order_packing_list']) {
      const bad = await call(manager, name, { id: 'SO-1/../x' });
      expect(bad.isError).toBe(true);
      expect(bad.text).toMatch(/must be an id/);
      const missing = await call(manager, name, { id: 'SO-NOPE' });
      expect(missing.isError).toBe(true);
      expect(missing.text).toMatch(/404/);
    }
  });

  it('a sell order history past the size cap comes in parts, not as an error', async () => {
    const sql = getTestDb();
    const so = (await sql<{ id: string }[]>`SELECT id FROM sell_orders ORDER BY id LIMIT 1`)[0].id;
    const before = (await ok(manager, 'get_sell_order_history', { id: so })).total as number;
    const note = 'x'.repeat(2_000);
    // sell_order_events is append-only, so these stay; no test after this one reads the order.
    await sql`
      INSERT INTO sell_order_events (sell_order_id, kind, detail, created_at)
      SELECT ${so}, CASE WHEN g % 10 = 0 THEN 'status_changed' ELSE 'line_edited' END,
             jsonb_build_object('note', ${note}::text, 'n', g), NOW() + g * INTERVAL '1 second'
      FROM generate_series(1, 200) g`;

    const seen: string[] = [];
    let offset: number | undefined;
    let parts = 0;
    for (;;) {
      const page = await ok(manager, 'get_sell_order_history', { id: so, ...(offset ? { offset } : {}) });
      expect(page.total).toBe(before + 200);
      seen.push(...page.events.map((e: any) => e.id));
      parts += 1;
      if (page.complete) break;
      offset = page.nextOffset;
    }
    expect(parts).toBeGreaterThan(1);
    expect(new Set(seen).size).toBe(before + 200);

    const changes = await ok(manager, 'get_sell_order_history', { id: so, kind: 'status_changed' });
    expect(changes.complete).toBe(true);
    expect(changes.events.filter((e: any) => e.detail?.note === note)).toHaveLength(20);
    expect(changes.events.every((e: any) => e.kind === 'status_changed')).toBe(true);
  });
});
