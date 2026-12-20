import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCESSES, GRANTABLE_ACCESS, type AccessKey } from '@recycle-erp/shared';
import app from '../src/index';
import { forgetGateMode } from '../src/lib/accessGate';
import { syncBankTransactions } from '../src/banktx/sync';
import { api, testEnv } from './helpers/app';
import { ALEX, loginAs, MARCUS } from './helpers/auth';
import { NOW, DAY, fakeProvider } from './helpers/bankProvider';
import { getTestDb, resetDb } from './helpers/db';
import { createSellOrderOn } from './helpers/fixtures';
import { freeSellableLine } from './helpers/inventory';
import { fillParams, isSessionRoute, sessionGetPaths, ZERO_UUID } from './helpers/routes';

// A tab granted to a role that is not Manager opens its reads and nothing
// else. The handlers are asked with the gate enforcing and only logging: while
// it logs, they are all that stands between a member and another tab.

type Method = Parameters<typeof api>[0];

async function setMode(mode: 'log' | 'enforce'): Promise<void> {
  const sql = getTestDb();
  await sql`
    INSERT INTO workspace_settings (key, value) VALUES ('access_gate', ${sql.json(mode)})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  forgetGateMode();
}

/** Puts Marcus on a custom role holding exactly `access`. */
async function hold(...access: AccessKey[]): Promise<void> {
  const sql = getTestDb();
  await sql`INSERT INTO roles (id, name) VALUES ('r1', 'Test role') ON CONFLICT DO NOTHING`;
  await sql`DELETE FROM role_access WHERE role_id = 'r1'`;
  for (const a of access) await sql`INSERT INTO role_access (role_id, access) VALUES ('r1', ${a})`;
  await sql`UPDATE users SET role_id = 'r1' WHERE email = ${MARCUS}`;
}

async function marcus(...access: AccessKey[]): Promise<string> {
  const { token } = await loginAs(MARCUS);
  await hold(...access);
  return token;
}

const Z = ZERO_UUID;
const post = (path: string): [Method, string] => ['POST', path];

const ROWS: { key: AccessKey; reads: string[]; posts?: string[]; refused: [Method, string][] }[] = [
  {
    key: 'sellorders.view',
    reads: [
      '/api/sell-orders', '/api/sell-orders/stats', '/api/sell-orders/export', `/api/sell-orders/${Z}`,
      `/api/sell-orders/${Z}/events`, `/api/sell-orders/${Z}/pack`, `/api/sell-orders/${Z}/packing-list`,
      `/api/sell-orders/${Z}/price-template`, '/api/customers', '/api/workspace/fx-rates',
    ],
    refused: [
      post('/api/sell-orders'), post(`/api/sell-orders/${Z}/signoff`), ['DELETE', `/api/sell-orders/${Z}/signoff`],
      post(`/api/sell-orders/${Z}/status`), ['PATCH', `/api/sell-orders/${Z}`], ['PUT', `/api/sell-orders/${Z}/pack/${Z}`],
      post('/api/customers'), post('/api/workspace/fx-rates'),
    ],
  },
  {
    key: 'aftersales.view',
    reads: ['/api/after-sales', '/api/after-sales/summary', `/api/after-sales/by-order/${Z}`, `/api/after-sales/${Z}`],
    refused: [post('/api/after-sales'), ['PATCH', `/api/after-sales/${Z}`]],
  },
  {
    key: 'inventory.view',
    reads: [
      '/api/inventory', '/api/inventory/products', '/api/inventory/export', '/api/inventory/events/all',
      '/api/inventory/events/by-part?partNumber=X', `/api/inventory/${Z}`,
    ],
    posts: ['/api/inventory/rows', '/api/inventory/export'],
    refused: [post(`/api/inventory/${Z}/found`), post('/api/inventory/transfer')],
  },
  { key: 'inventory_data.view', reads: ['/api/inventory/data'], refused: [] },
  {
    key: 'transfers.view',
    reads: ['/api/inventory/transfer-orders'],
    // Receiving one is theirs; creating one takes the stock list too.
    refused: [
      post(`/api/inventory/transfer-orders/${Z}/reopen`),
      ['DELETE', `/api/inventory/transfer-orders/${Z}`], post('/api/inventory/transfer'),
    ],
  },
  {
    key: 'payments.view',
    reads: [
      '/api/bank-transactions', '/api/bank-transactions/stats', `/api/bank-transactions/by-order/${Z}`,
      `/api/bank-transactions/by-sell-order/${Z}`, `/api/bank-transactions/${Z}/pair-candidates`,
      `/api/bank-transactions/${Z}/join-candidates`, '/api/bank-transactions/ignore-rules',
      '/api/internal-transactions', `/api/internal-transactions/${Z}`,
    ],
    refused: [
      post('/api/bank-transactions/sync'), post(`/api/bank-transactions/${Z}/link`),
      post('/api/bank-transactions/ignore-rules'), post('/api/internal-transactions'),
      // Lists other areas' records for the link picker.
      ['GET', `/api/bank-transactions/${Z}/suggestions`],
    ],
  },
  {
    key: 'rmb.view',
    reads: [
      '/api/accounting/summary?from=2026-01-01&to=2026-01-31', '/api/accounting/entries', `/api/accounting/entries/${Z}`,
      '/api/accounting/review', '/api/accounting/review/count', `/api/accounting/by-order/${Z}?kind=purchase`,
    ],
    refused: [
      post('/api/accounting/entries'), post(`/api/accounting/entries/${Z}/review`), post('/api/accounting/review/bulk'),
      post('/api/accounting/scan-receipt'), ['GET', '/api/accounting/targets?kind=sale'],
    ],
  },
  {
    key: 'leads_website.view',
    reads: [
      '/api/web-submissions', '/api/web-submissions/count', `/api/web-submissions/${Z}`, `/api/web-submissions/${Z}/messages`,
    ],
    refused: [['PATCH', `/api/web-submissions/${Z}`], post(`/api/web-submissions/${Z}/messages`), post(`/api/web-submissions/${Z}/convert`)],
  },
  {
    key: 'leads_facebook.view',
    reads: [
      '/api/fb-chat/accounts', '/api/fb-chat/summary', '/api/fb-chat/threads', '/api/fb-chat/threads/1/messages',
      `/api/fb-chat/media/${Z}`,
    ],
    refused: [
      ['GET', '/api/fb-chat/config'], ['GET', '/api/fb-chat/devices'], ['GET', '/api/fb-chat/telegram'],
      ['GET', '/api/fb-chat/telegram/settings'], post('/api/fb-chat/threads/1/messages'), post('/api/fb-chat/threads/1/read'),
      post('/api/fb-chat/media'), ['PUT', '/api/fb-chat/config/global'], ['DELETE', '/api/fb-chat/devices/1'],
    ],
  },
  { key: 'activity.view', reads: ['/api/activity'], refused: [] },
  {
    key: 'tracker.view',
    reads: ['workers', 'rules', 'subreddits', 'matches', 'stats', 'prompt-stats', 'analytics', 'seen'].map((p) => `/api/tracker/${p}`),
    refused: [
      ['GET', '/api/tracker/secrets/redditapis_key'], ['GET', '/api/tracker/llm-keys'],
      ['GET', '/api/tracker/settings/llm_max_tokens'], ['GET', '/api/tracker/settings/llm_credit_alert_usd'],
      ['GET', '/api/tracker/settings/eval_stall_alert_min'], post('/api/tracker/rules'),
      ['PUT', '/api/tracker/settings/llm_model'], ['DELETE', '/api/tracker/workers/w1'], post('/api/tracker/subreddits/vendor-sync'),
    ],
  },
  {
    key: 'wechat.view',
    reads: [
      '/api/wechat-market/days', '/api/wechat-market/days/2026-01-02', '/api/wechat-market/days/2026-01-02/rerun',
      '/api/wechat-market/days/2026-01-02/points', '/api/wechat-market/days/2026-01-02/popular?ddr=DDR5', '/api/wechat-market/history', '/api/wechat-market/activity',
      '/api/wechat-market/settings',
    ],
    refused: [
      post('/api/wechat-market/run-now'), post('/api/wechat-market/days/2026-01-02/rerun'),
      ['PUT', '/api/wechat-market/settings'], ['PUT', '/api/wechat-market/days/2026-01-02/warning-acks'],
    ],
  },
];

// A purchaser's own lots, without cost: what these answer anyone the gate lets
// through, so they are not a Manager's reads.
const OWN_LOTS = new Set([
  '/api/inventory', '/api/inventory/products', '/api/inventory/events/all', '/api/inventory/events/by-part?partNumber=X',
  `/api/inventory/${Z}`,
]);

beforeAll(() => {
  vi.stubGlobal('fetch', async () => new Response('bad gateway', { status: 502 }));
});
afterAll(() => { vi.unstubAllGlobals(); });

/** The calls among these that answer 403. */
async function refusedOf(token: string, calls: [Method, string][]): Promise<string[]> {
  const out: string[] = [];
  for (const [method, path] of calls) {
    const r = await api(method, path, { token, body: method === 'GET' ? undefined : { ids: [] } });
    if (r.status === 403) out.push(`${method} ${path}`);
  }
  return out;
}
const named = (calls: [Method, string][]) => calls.map(([m, p]) => `${m} ${p}`);
const opens = (row: (typeof ROWS)[number]): [Method, string][] =>
  [...row.reads.map((p): [Method, string] => ['GET', p]), ...(row.posts ?? []).map(post)];

describe('one key opens its tab, to read', () => {
  beforeAll(async () => { await resetDb(); });

  it.each(ROWS.flatMap((row) => (['enforce', 'log'] as const).map((mode) => ({ row, key: row.key, mode }))))(
    '$key with the gate in $mode mode', async ({ row, mode }) => {
      await setMode(mode);
      const token = await marcus(row.key);
      expect(await refusedOf(token, opens(row))).toEqual([]);
      expect(await refusedOf(token, row.refused)).toEqual(named(row.refused));
      const others = ROWS.filter((r) => r !== row).flatMap((r) => [...opens(r), ...r.refused])
        .filter(([, path]) => mode === 'enforce' || !OWN_LOTS.has(path))
        .filter(([m, p]) => !named(opens(row)).includes(`${m} ${p}`));
      expect(await refusedOf(token, others)).toEqual(named(others));
    });

  it('the rack key opens neither the coordinator nor the pool’s edits', async () => {
    for (const mode of ['log', 'enforce'] as const) {
      await setMode(mode);
      const token = await marcus('fleet.view');
      expect((await api('GET', '/api/facebook-pool', { token })).status).toBe(200);
      const poolWriteAsCustomRole = await api('POST', '/api/facebook-pool/accounts', { token, body: {} });
      expect(poolWriteAsCustomRole.status).toBe(403);
      expect((await api('GET', '/api/coordinator/workers', { token })).status).toBe(403);
    }
  });
});

describe('every grantable key at once', () => {
  const VIEW_ONLY = ACCESSES.filter((a) => a.grantable && a.gives === 'view').map((a) => a.key);

  it.each(['log', 'enforce'] as const)('still leaves a Manager’s reads shut (%s)', async (mode) => {
    await resetDb();
    await setMode(mode);
    const token = await marcus(...GRANTABLE_ACCESS);
    const shut = await refusedOf(token, sessionGetPaths().map((p) => ['GET', fillParams(p)]));
    const at = (prefix: string) => shut.filter((s) => s.startsWith(`GET ${prefix}`));
    const rest = shut.filter((s) => !/^GET \/api\/(fleet|coordinator|facebook-pool|ai|oauth|members|roles|ebay)\b/.test(s));
    expect(rest).toEqual([
      'GET /api/accounting/targets',
      `GET /api/bank-transactions/${Z}/suggestions`,
      'GET /api/catalog-link',
      'GET /api/fb-chat/config',
      'GET /api/fb-chat/devices',
      'GET /api/fb-chat/telegram',
      'GET /api/fb-chat/telegram/settings',
      `GET /api/orders/${Z}/ai-review`,
      `GET /api/orders/${Z}/checks`,
      `GET /api/orders/${Z}/sell-order-prices`,
      'GET /api/tracker/llm-keys',
      'GET /api/tracker/secrets/redditapis_key',
      'GET /api/tracker/settings/eval_stall_alert_min',
      'GET /api/tracker/settings/llm_credit_alert_usd',
      'GET /api/tracker/settings/llm_max_tokens',
    ]);
    expect(at('/api/coordinator').length).toBeGreaterThan(3);
    expect(at('/api/fleet').length).toBeGreaterThan(10);
  }, 60_000);

  it.each(['log', 'enforce'] as const)('the read-only keys open no write (%s)', async (mode) => {
    await resetDb();
    const writes = [...new Set(app.routes
      .filter((r) => r.path.startsWith('/api/') && !r.path.includes('*') && !['ALL', 'GET'].includes(r.method) && isSessionRoute(r.path))
      .map((r) => `${r.method} ${r.path}`))].map((s) => s.split(' ') as [Method, string]);
    const walk = async (token: string) => {
      const shut = new Set(await refusedOf(token, writes.map(([m, p]) => [m, fillParams(p)])));
      return writes.filter(([m, p]) => !shut.has(`${m} ${fillParams(p)}`)).map(([m, p]) => `${m} ${p}`);
    };
    await setMode(mode);
    const token = await marcus();
    const without = await walk(token);
    await hold(...VIEW_ONLY);
    const more = (await walk(token)).filter((w) => !without.includes(w)).sort();
    // The last four pass the gate on stock or sell orders: an edit of one's own
    // lot, and the part lookups every priced page shares.
    expect(more).toEqual(mode === 'log'
      ? ['POST /api/inventory/export', 'POST /api/inventory/rows']
      : [
        'PATCH /api/inventory/:id', 'POST /api/inventory/export', 'POST /api/inventory/rows',
        'POST /api/item-types', 'POST /api/market/chips', 'POST /api/market/lookup',
      ]);
  }, 60_000);

  it('a lot someone else bought stays uneditable', async () => {
    await resetDb();
    const token = await marcus('inventory.view');
    const [lot] = await getTestDb()<{ id: string }[]>`
      SELECT l.id FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN users u ON u.id = o.user_id
      WHERE u.email <> ${MARCUS} LIMIT 1`;
    expect((await api('GET', `/api/inventory/${lot!.id}`, { token })).status).toBe(200);
    expect((await api('PATCH', `/api/inventory/${lot!.id}`, { token, body: { condition: 'New' } })).status).toBe(403);
    const [own] = await getTestDb()<{ id: string }[]>`
      SELECT l.id FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN users u ON u.id = o.user_id
      WHERE u.email = ${MARCUS} LIMIT 1`;
    expect((await api('PATCH', `/api/inventory/${own!.id}`, { token, body: { sellPrice: 5 } })).status).toBe(403);
  });
});

// ── What a granted tab leaves out ────────────────────────────────────────────

type Any = any;
const read = async (token: string, path: string): Promise<Any> => {
  const r = await api<Any>('GET', path, { token });
  expect([path, r.status]).toEqual([path, 200]);
  return r.body;
};

describe('inventory', () => {
  beforeEach(async () => { await resetDb(); });

  it('shows every lot to inventory.view, with its cost to inventory_costs.view, and own lots without it to anyone else', async () => {
    const alex = await loginAs(ALEX);
    const all = (await read(alex.token, '/api/inventory')).items as Any[];
    const token = await marcus('inventory.view', 'inventory_costs.view');
    const seen = (await read(token, '/api/inventory')).items as Any[];
    expect(seen.map((i) => i.id)).toEqual(all.map((i) => i.id));
    expect(seen.map((i) => i.unit_cost)).toEqual(all.map((i) => i.unit_cost));
    const groups = await read(token, '/api/inventory/products');
    expect(groups.products[0]).toHaveProperty('unit_cost_avg');
    expect(groups.sellable_ids.length).toBeGreaterThan(0);
    const other = all.find((i) => i.user_id !== (seen.find((x) => x.user_name === 'Marcus Chen')?.user_id))!;
    const rows = await api<Any>('POST', '/api/inventory/rows', { token, body: { ids: groups.sellable_ids.slice(0, 3) } });
    expect(rows.body.items[0]).toHaveProperty('unit_cost');
    expect((await read(token, `/api/inventory/${other.id}`)).item).toHaveProperty('unit_cost');

    for (const keys of [[], ['orders.view'], ['inventory_data.view', 'transfers.view', 'sellorders.view']] as AccessKey[][]) {
      await hold(...keys);
      const own = (await read(token, '/api/inventory')).items as Any[];
      const me = await getTestDb()<{ id: string }[]>`SELECT id FROM users WHERE email = ${MARCUS}`;
      expect(own.every((i) => i.user_id === me[0]!.id)).toBe(true);
      expect(own[0]).not.toHaveProperty('unit_cost');
      const g = await read(token, '/api/inventory/products');
      expect(g.products[0]).not.toHaveProperty('unit_cost_avg');
      expect(g).not.toHaveProperty('sellable_ids');
    }
  });

  it('inventory_data.view totals the whole stock, not the member’s own', async () => {
    const alex = await loginAs(ALEX);
    const whole = await read(alex.token, '/api/inventory/data');
    const token = await marcus('inventory_data.view');
    expect((await read(token, '/api/inventory/data')).totals).toEqual(whole.totals);
  });

  it('leaves out sell orders, transfers and eBay without their keys', async () => {
    const sql = getTestDb();
    const alex = await loginAs(ALEX);
    const lot = await freeSellableLine(alex.token, 2);
    await sql`INSERT INTO ebay_listings (id, qty, list_price, title, spec, status, inventory_id)
              VALUES ('EB-T1', 1, 10, 't', 's', 'Listed', ${lot.id})`;
    await sql`INSERT INTO inventory_events (order_line_id, kind, detail) VALUES
      (${lot.id}, 'found', ${sql.json({ qty: 1, sellOrder: 'SO-X' })}),
      (${lot.id}, 'transferred', ${sql.json({ qty: 1, transfer_order_id: 'TO-X' })}),
      (${lot.id}, 'ebay_listed', ${sql.json({ qty: 1, listing: 'EB-T1' })}),
      (${lot.id}, 'edited', ${sql.json({ field: 'unitCost', from: '1', to: '2' })})`;
    const token = await marcus('inventory.view', 'inventory_costs.view');
    const shown = async () => {
      const row = ((await read(token, '/api/inventory?ebay=listed')).items as Any[]);
      const rows = (await api<Any>('POST', '/api/inventory/rows', { token, body: { ids: [lot.id] } })).body.items[0];
      const { events } = await read(token, `/api/inventory/${lot.id}`);
      return { row, rows, detail: Object.assign({}, ...events.map((e: Any) => e.detail)) as Any };
    };

    const bare = await shown();
    expect(bare.row.length).toBeGreaterThan(1); // the eBay filter is not answered
    expect(bare.row.some((r) => 'ebay' in r || 'committed_qty' in r)).toBe(false);
    expect(bare.rows).not.toHaveProperty('committed_qty');
    expect(bare.detail).toMatchObject({ field: 'unitCost', from: '1', to: '2' });
    for (const k of ['sellOrder', 'transfer_order_id', 'listing']) expect(bare.detail).not.toHaveProperty(k);
    for (const tab of ['sell-orders', 'ebay-listings']) {
      expect((await api('GET', `/api/inventory/${lot.id}/${tab}`, { token })).status).toBe(403);
    }

    await hold('inventory.view', 'inventory_costs.view', 'sellorders.view', 'transfers.view', 'ebay.view');
    const full = await shown();
    expect(full.row).toHaveLength(1);
    expect(full.row[0].ebay[0].listingId).toBe('EB-T1');
    expect(full.rows).toHaveProperty('committed_qty');
    expect(full.detail).toMatchObject({ sellOrder: 'SO-X', transfer_order_id: 'TO-X', listing: 'EB-T1' });
    for (const tab of ['sell-orders', 'ebay-listings']) {
      expect((await api('GET', `/api/inventory/${lot.id}/${tab}`, { token })).status).toBe(200);
    }
  });

  it('a lot names its transfer, and that a shipped sale holds it, only with their keys', async () => {
    const sql = getTestDb();
    const alex = await loginAs(ALEX);
    const [lot] = await sql<{ id: string; qty: number }[]>`
      SELECT l.id, l.qty FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN users u ON u.id = o.user_id
      WHERE u.email = ${MARCUS} AND l.status IN ('Reviewing', 'Done') AND l.qty > 0
        AND NOT EXISTS (SELECT 1 FROM sell_order_lines sol WHERE sol.inventory_id = l.id) LIMIT 1`;
    const so = await createSellOrderOn(alex.token, lot!.id, 'PN-1', 1, 90);
    await sql`UPDATE sell_orders SET status = 'Shipped' WHERE id = ${so}`;
    await sql`INSERT INTO transfer_orders (id, to_warehouse_id, status)
              VALUES ('TO-X', (SELECT id FROM warehouses LIMIT 1), 'Received')`;
    // A lot still held when its PO went back to Reviewing stays Done.
    await sql`UPDATE order_lines SET transfer_order_id = 'TO-X', status = 'Done' WHERE id = ${lot!.id}`;
    await sql`UPDATE orders SET lifecycle = 'reviewing' WHERE id = (SELECT order_id FROM order_lines WHERE id = ${lot!.id})`;
    const item = async (token: string) => (await read(token, `/api/inventory/${lot!.id}`)).item as Any;
    const both = { transfer_order_id: 'TO-X', line_held: true };
    expect(await item(alex.token)).toMatchObject(both);
    // Their own lot, as a purchaser has always read it.
    const { token } = await loginAs(MARCUS);
    expect(await item(token)).toMatchObject(both);

    await hold('inventory.view');
    const bare = await item(token);
    expect(bare).not.toHaveProperty('transfer_order_id');
    expect(bare).not.toHaveProperty('line_held');
    await hold('inventory.view', 'transfers.view');
    const moved = await item(token);
    expect(moved).toHaveProperty('transfer_order_id', 'TO-X');
    expect(moved).not.toHaveProperty('line_held');
    await hold('inventory.view', 'sellorders.view');
    const sold = await item(token);
    expect(sold).toHaveProperty('line_held', true);
    expect(sold).not.toHaveProperty('transfer_order_id');

    // Held by an eBay listing instead: that is eBay's to say.
    await sql`UPDATE sell_orders SET status = 'Draft' WHERE id = ${so}`;
    await sql`INSERT INTO ebay_listings (id, qty, list_price, title, spec, status, inventory_id)
              VALUES ('EB-T1', 1, 10, 't', 's', 'Listed', ${lot!.id})`;
    expect(await item(alex.token)).toHaveProperty('line_held', true);
    expect(await item(token)).not.toHaveProperty('line_held');
    await hold('inventory.view', 'ebay.view');
    expect(await item(token)).toHaveProperty('line_held', true);
  });

  it('does not answer which lots a pending sell order holds', async () => {
    const alex = await loginAs(ALEX);
    const lot = await freeSellableLine(alex.token, 1);
    const [{ qty }] = await getTestDb()<{ qty: number }[]>`SELECT qty FROM order_lines WHERE id = ${lot.id}`;
    const so = await createSellOrderOn(alex.token, lot.id, 'PN-1', qty!, 90);
    await getTestDb()`UPDATE sell_orders SET status = 'Shipped' WHERE id = ${so}`;
    const token = await marcus('inventory.view');
    const ids = async () => ((await read(token, '/api/inventory?hidePending=1')).items as Any[]).map((i) => i.id);
    expect(await ids()).toContain(lot.id);
    await hold('inventory.view', 'sellorders.view');
    expect(await ids()).not.toContain(lot.id);
  });
});

describe('sell orders, payments and the RMB Flow', () => {
  let so: string;
  let alexId: string;
  beforeEach(async () => {
    await resetDb();
    const sql = getTestDb();
    const alex = await loginAs(ALEX);
    alexId = alex.user.id;
    const lot = await freeSellableLine(alex.token, 1);
    so = await createSellOrderOn(alex.token, lot.id, 'PN-1', 1, 90);
    await sql`UPDATE sell_orders SET status = 'Shipped' WHERE id = ${so}`;
    // A rate on file, so nothing asks for one.
    await sql`INSERT INTO fx_rates (base_currency, quote_currency, rate, source, effective_date)
              VALUES ('USD', 'CNY', 7, 'manual', CURRENT_DATE) ON CONFLICT DO NOTHING`;
    const entry = await api<Any>('POST', '/api/accounting/entries', {
      token: alex.token,
      body: {
        direction: 'in', kind: 'sale', amount: 600, currency: 'CNY', method: 'wechat',
        occurredOn: '2026-01-05', managerId: alexId, targetId: so,
      },
    });
    expect([entry.status, entry.body.error]).toEqual([201, undefined]);
    await syncBankTransactions(testEnv, [
      fakeProvider('mercury', [{ externalId: 'm-in', amount: 90, postedAt: new Date(NOW - DAY) }]),
    ]);
    const [txn] = await sql<{ id: string }[]>`SELECT id FROM bank_transactions WHERE external_id = 'm-in'`;
    expect((await api('POST', `/api/bank-transactions/${txn!.id}/link`, { token: alex.token, body: { sellOrderId: so } })).status).toBe(200);
  });

  it('a sell order names who took the money only with rmb.view', async () => {
    const token = await marcus('sellorders.view');
    const row = async () => ((await read(token, '/api/sell-orders')).rows as Any[]).find((r) => r.id === so);
    expect(await row()).toMatchObject({ total: 90, paymentReceiverName: null });
    expect((await read(token, `/api/sell-orders/${so}`)).order.paymentReceiverName).toBeNull();
    await hold('sellorders.view', 'rmb.view');
    expect((await row()).paymentReceiverName).toBeTruthy();
    expect((await read(token, `/api/sell-orders/${so}`)).order.paymentReceiverName).toBeTruthy();
  });

  it('a sell order says the Business Account was paid only with payments.view', async () => {
    const token = await marcus('sellorders.view', 'rmb.view');
    const says = async () => [
      ((await read(token, '/api/sell-orders')).rows as Any[]).find((r) => r.id === so).paidToBusiness,
      (await read(token, `/api/sell-orders/${so}`)).order.paidToBusiness,
    ];
    expect(await says()).toEqual([false, false]);
    await hold('sellorders.view', 'payments.view');
    expect(await says()).toEqual([true, true]);
  });

  it('the stock picker of a sell order needs the stock too', async () => {
    const token = await marcus('sellorders.view');
    expect((await api('GET', '/api/sell-orders/sellable', { token })).status).toBe(403);
    await hold('inventory.view');
    expect((await api('GET', '/api/sell-orders/sellable', { token })).status).toBe(403);
    await hold('sellorders.view', 'inventory.view');
    expect((await api('GET', '/api/sell-orders/sellable', { token })).status).toBe(200);
  });

  it('a payment carries its sell order’s total only with sellorders.view', async () => {
    const token = await marcus('payments.view');
    const row = async () => ((await read(token, '/api/bank-transactions')).rows as Any[]).find((r) => r.sellOrderId === so);
    expect(await row()).toMatchObject({ amount: 90, sellOrderTotal: null, sellOrderCurrency: null });
    await hold('payments.view', 'sellorders.view');
    expect(await row()).toMatchObject({ sellOrderTotal: 90, sellOrderCurrency: 'USD' });
  });

  it('a payment suggests a PO to a Manager alone, and keeps a linked one’s cost', async () => {
    const sql = getTestDb();
    const [po] = await sql<{ id: string; due: number; at: Date }[]>`
      SELECT id, (total_cost + other_fees)::float AS due, created_at AS at FROM orders
      WHERE total_cost > 0 AND archived_at IS NULL ORDER BY created_at DESC LIMIT 1`;
    await syncBankTransactions(testEnv, [
      fakeProvider('mercury', [{ externalId: 'm-out', amount: -po!.due, postedAt: new Date(po!.at.getTime() + 3_600_000) }]),
    ]);
    const [txn] = await sql<{ id: string }[]>`SELECT id FROM bank_transactions WHERE external_id = 'm-out'`;
    const row = async (token: string) =>
      ((await read(token, '/api/bank-transactions')).rows as Any[]).find((r) => r.id === txn!.id);
    const alex = await loginAs(ALEX);
    expect((await row(alex.token)).match.count).toBeGreaterThan(0);
    const token = await marcus(...GRANTABLE_ACCESS);
    expect(await row(token)).toMatchObject({ amount: -po!.due, match: null });

    expect((await api('POST', `/api/bank-transactions/${txn!.id}/link`, { token: alex.token, body: { orderId: po!.id } })).status).toBe(200);
    await hold('payments.view');
    expect(await row(token)).toMatchObject({ orderId: po!.id, orderCost: po!.due });
  });

  it('an RMB entry carries the sale and the bank’s side of it only with their keys', async () => {
    const token = await marcus('rmb.view');
    const look = async () => {
      const book = ((await read(token, '/api/accounting/entries')).rows as Any[]).find((r) => r.target?.id === so);
      const one = (await read(token, `/api/accounting/entries/${book.id}`)).entry;
      const review = ((await read(token, '/api/accounting/review')).rows as Any[]).find((r) => r.id === book.id);
      return { book, one, review };
    };
    const bare = await look();
    expect(bare.book).toMatchObject({ amount: 600, record: null, mismatch: null });
    expect(bare.one.targetFacts).toBeNull();
    expect(bare.review.targetFacts).toBeNull();
    const unseen = (what: string) => ({ kind: 'notShown', tone: 'info', what });
    expect(bare.review.checks).toEqual([unseen('record'), unseen('payments')]);
    expect((await api('GET', `/api/accounting/by-sell-order/${so}`, { token })).status).toBe(403);
    expect((await api('GET', '/api/accounting/by-after-sales/AS-1', { token })).status).toBe(403);

    await hold('rmb.view', 'sellorders.view');
    const sale = await look();
    expect(sale.book.record).toMatchObject({ amount: 90 });
    expect(sale.one.targetFacts).toMatchObject({ amount: 90 });
    // The sale is short of its record here, and the bank's side is not known
    // to be clean.
    expect(sale.review.checks).toEqual([expect.objectContaining({ kind: 'record' }), unseen('payments')]);
    expect((await read(token, `/api/accounting/by-sell-order/${so}`)).net).toBe(600);

    await hold('rmb.view', 'sellorders.view', 'payments.view');
    const { checks } = (await look()).review;
    expect(checks).toEqual([sale.review.checks[0], { kind: 'businessReceived', tone: 'warn' }]);
    const sofia = await loginAs('sofia@recycleservers.io');
    const asManager = ((await read(sofia.token, '/api/accounting/review')).rows as Any[]).find((r) => r.target?.id === so);
    expect(asManager.checks).toEqual(checks);
  });

  it('an RMB check never says whether a record it can’t show is gone', async () => {
    const sql = getTestDb();
    const { token: sofia } = await loginAs('sofia@recycleservers.io');
    const token = await marcus('rmb.view');
    const [entry] = await sql<{ id: string }[]>`SELECT id FROM accounting_entries WHERE sell_order_id = ${so}`;
    const checks = async (t: string) =>
      ((await read(t, '/api/accounting/review')).rows as Any[]).find((r) => r.id === entry!.id).checks as Any[];
    const live = await checks(token);
    await sql`UPDATE accounting_entries SET sell_order_id = NULL WHERE id = ${entry!.id}`;
    expect(await checks(token)).toEqual(live);
    expect(JSON.stringify(live)).not.toContain('recordGone');
    await hold('rmb.view', 'sellorders.view');
    expect(await checks(token)).toContainEqual({ kind: 'recordGone', tone: 'info' });
    expect(await checks(sofia)).toEqual([{ kind: 'recordGone', tone: 'info' }]);

    // A case is its own area: the sell orders' key does not open it.
    await sql`UPDATE accounting_entries SET kind = 'after_sales' WHERE id = ${entry!.id}`;
    expect(await checks(token)).toEqual([{ kind: 'notShown', tone: 'info', what: 'record' }]);
    expect(await checks(sofia)).toEqual([{ kind: 'recordGone', tone: 'info' }]);
  });
});

describe('Facebook leads', () => {
  it('shows the chats without the Chrome behind an account, its sign-up queue or the Telegram link', async () => {
    await resetDb();
    const sql = getTestDb();
    const [dev] = await sql<{ id: string }[]>`
      INSERT INTO fb_chat_devices (id, label, token_hash, code, status, user_agent, created_ip)
      VALUES ('d1', 'Office Mac', 'h1', 'AAAA', 'approved', 'UA', '10.1.2.3') RETURNING id`;
    await sql`INSERT INTO fb_chat_devices (id, label, token_hash, code, status) VALUES ('d2', 'New', 'h2', 'BBBB', 'pending')`;
    const [acc] = await sql<{ id: string }[]>`
      INSERT INTO fb_chat_accounts (fb_uid, label, client_id) VALUES ('100', 'Shop', ${'device:' + dev!.id}) RETURNING id`;
    await sql`INSERT INTO fb_chat_threads (account_id, fb_thread_id, buyer_name, telegram_topic_id)
              VALUES (${acc!.id}, 't1', 'Bo', 7)`;
    const token = await marcus('leads_facebook.view');
    const { accounts } = await read(token, '/api/fb-chat/accounts');
    expect(accounts[0]).toMatchObject({ label: 'Shop', threads: 1, device: null });
    expect(await read(token, '/api/fb-chat/summary')).toEqual({ unread: 0, pending_devices: 0 });
    expect((await read(token, '/api/fb-chat/threads')).threads[0]).toMatchObject({ buyer_name: 'Bo', telegram_topic_url: null });

    const alex = await loginAs(ALEX);
    expect((await read(alex.token, '/api/fb-chat/accounts')).accounts[0].device).toMatchObject({ created_ip: '10.1.2.3' });
    expect((await read(alex.token, '/api/fb-chat/summary')).pending_devices).toBe(1);
  });
});

describe('activity', () => {
  let ownPo: string;
  let otherPo: string;
  beforeEach(async () => {
    await resetDb();
    const sql = getTestDb();
    const pick = async (own: boolean) => (await sql<{ id: string }[]>`
      SELECT o.id FROM orders o JOIN users u ON u.id = o.user_id
      WHERE (u.email = ${MARCUS}) = ${own} ORDER BY o.id LIMIT 1`)[0]!.id;
    ownPo = await pick(true);
    otherPo = await pick(false);
    for (const t of ['order_events', 'inventory_events', 'sell_order_events'] as const) {
      await sql`ALTER TABLE ${sql(t)} DISABLE TRIGGER USER`;
      await sql`DELETE FROM ${sql(t)}`;
      await sql`ALTER TABLE ${sql(t)} ENABLE TRIGGER USER`;
    }
    const [so] = await sql<{ id: string }[]>`SELECT id FROM sell_orders LIMIT 1`;
    const [line] = await sql<{ id: string }[]>`SELECT id FROM order_lines LIMIT 1`;
    const [rp] = await sql<{ id: string }[]>`SELECT id FROM ref_prices LIMIT 1`;
    await sql`INSERT INTO order_events (order_id, kind, detail) VALUES
      (${ownPo}, 'line_found', ${sql.json({ qty: 1, sellOrder: 'SO-X' })}),
      (${ownPo}, 'archived', ${sql.json({ removedSellOrderLines: 2 })}),
      (${ownPo}, 'ai_review_done', ${sql.json({ high: 1 })}),
      (${otherPo}, 'meta_changed', ${sql.json({ changes: [{ field: 'commission_rate', from: 1, to: 2 }] })})`;
    await sql`INSERT INTO sell_order_events (sell_order_id, kind, detail) VALUES (${so!.id}, 'signed_off', '{}')`;
    await sql`INSERT INTO inventory_events (order_line_id, kind, detail) VALUES
      (${line!.id}, 'sold', ${sql.json({ soldQty: 1, sellOrder: 'SO-X' })})`;
    await sql`INSERT INTO ref_price_events (ref_price_id, price, source) VALUES (${rp!.id}, 5, 'manual')`;
  });

  const feed = (token: string, qs = '') => read(token, `/api/activity?limit=200${qs}`);
  const areas = (b: Any) => [...new Set((b.events as Any[]).map((e) => e.area))].sort();

  it('keeps to the areas the member can view, rows and counts', async () => {
    const token = await marcus('activity.view', 'sellorders.view');
    const b = await feed(token);
    expect(areas(b)).toEqual(['so']);
    expect(Object.keys(b.counts).sort()).toEqual(['all', 'so']);
    expect(b.counts).toEqual({ all: b.events.length, so: b.events.length });
    for (const area of ['acct', 'po', 'inv', 'price', 'ebay']) {
      expect([area, (await api('GET', `/api/activity?area=${area}`, { token })).status]).toEqual([area, 403]);
    }
    expect(areas(await feed(token, '&area=so'))).toEqual(['so']);
    expect(areas(await feed(token, '&areas=so,acct,price'))).toEqual(['so']);
    const none = await feed(token, '&areas=acct');
    expect([none.events, none.counts]).toEqual([[], { all: 0 }]);
  });

  it.each([
    ['orders.view', 'po'], ['sellorders.view', 'so'], ['inventory.view', 'inv'], ['market.view', 'price'],
  ] as [AccessKey, string][])('%s is what shows %s', async (key, area) => {
    const b = await feed(await marcus('activity.view', key));
    expect(areas(b)).toEqual([area]);
  });

  it('with no area to show, answers an empty feed', async () => {
    const b = await feed(await marcus('activity.view'));
    expect([b.events, b.counts]).toEqual([[], { all: 0 }]);
  });

  it('shows a member their own POs as the PO page does', async () => {
    const token = await marcus('activity.view', 'orders.view');
    const b = await feed(token);
    expect(new Set(b.events.map((e: Any) => e.target))).toEqual(new Set([ownPo]));
    expect(b.events.map((e: Any) => e.kind).sort()).toEqual(['archived', 'line_found']);
    expect(b.counts).toEqual({ all: 2, po: 2 });
    expect(JSON.stringify(b.events)).not.toMatch(/SO-X|removedSellOrderLines/);
    const alex = await loginAs(ALEX);
    const all = await feed(alex.token, '&area=po');
    expect(all.events).toHaveLength(4);
    expect(JSON.stringify(all.events)).toMatch(/SO-X/);
  });

  it('a lot’s event names its sell order only with sellorders.view', async () => {
    const token = await marcus('activity.view', 'inventory.view');
    expect(JSON.stringify((await feed(token)).events)).not.toContain('SO-X');
    await hold('activity.view', 'inventory.view', 'sellorders.view');
    expect(JSON.stringify((await feed(token, '&area=inv')).events)).toContain('SO-X');
  });

  it('names another area’s record only with that area’s key', async () => {
    const sql = getTestDb();
    const [so] = await sql<{ id: string }[]>`SELECT id FROM sell_orders LIMIT 1`;
    const [rp] = await sql<{ id: string }[]>`SELECT id FROM ref_prices LIMIT 1`;
    await sql`INSERT INTO ebay_listings (id, qty, list_price, title, spec, status) VALUES ('EB-T1', 1, 10, 't', 's', 'Listed')`;
    await sql`INSERT INTO ebay_listing_events (listing_id, kind, detail) VALUES
      ('EB-T1', 'created', ${sql.json({ qty: 1, inventoryId: 'LOT-X' })}),
      ('EB-T1', 'sale_detected', ${sql.json({ qty: 1, restored: true, closedSellOrderId: 'SO-X' })})`;
    await sql`INSERT INTO sell_order_events (sell_order_id, kind, detail) VALUES
      (${so!.id}, 'line_removed', ${sql.json({ no: 1, reason: 'po_archived', orderId: 'PO-X' })}),
      (${so!.id}, 'stock_found', ${sql.json({ qty: 1, lot: 'PO-X #3', sourceLineId: 'LOT-X' })})`;
    await sql`INSERT INTO ref_price_events (ref_price_id, price, source) VALUES
      (${rp!.id}, 5, 'sale:SO-X'), (${rp!.id}, 5, 'bid:SO-X')`;
    const text = async (token: string, area: string) =>
      JSON.stringify(((await feed(token, `&area=${area}`)).events as Any[]).map((e) => e.detail));
    const token = await marcus('activity.view', 'ebay.view', 'market.view');
    expect(await text(token, 'ebay')).not.toMatch(/SO-X|LOT-X/);
    expect(await text(token, 'ebay')).toContain('"restored":true');
    const prices = await text(token, 'price');
    expect(prices).not.toContain('SO-X');
    for (const source of ['sale', 'bid', 'manual']) expect(prices).toContain(`"source":"${source}"`);

    await hold('activity.view', 'sellorders.view');
    expect(await text(token, 'so')).not.toMatch(/PO-X|LOT-X/);
    expect(await text(token, 'so')).toContain('po_archived');
    await hold('activity.view', 'sellorders.view', 'orders.view');
    expect(await text(token, 'so')).toContain('"orderId":"PO-X"');
    expect(await text(token, 'so')).not.toMatch(/#3|LOT-X/);
    await hold('activity.view', 'sellorders.view', 'inventory.view', 'ebay.view', 'market.view');
    expect(await text(token, 'so')).toMatch(/PO-X #3.*LOT-X|LOT-X.*PO-X #3/);
    expect(await text(token, 'ebay')).toMatch(/closedSellOrderId/);
    expect(await text(token, 'price')).toContain('sale:SO-X');
    expect(await text((await loginAs(ALEX)).token, 'price')).toContain('bid:SO-X');
  });
});
