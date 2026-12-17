import { describe, it, expect, beforeEach } from 'vitest';
import { getTestDb, resetDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX, MARCUS, PRIYA } from './helpers/auth';

type OrderSummary = { id: string; userId: string; lifecycle: string };

// When a manager has tweaks.previewRole = 'purchaser' they're previewing
// the system as if they were a purchaser; the backend must scope reads to
// their own POs so the FE preview and BE authority don't disagree. Unsetting
// the preference restores manager visibility.
describe('GET /api/orders manager role preview scoping', () => {
  beforeEach(async () => { await resetDb(); });

  async function makeAdvancedPO(token: string): Promise<string> {
    const created = await api<{ id: string }>('POST', '/api/orders', {
      token,
      body: {
        warehouseId: 'WH-LA1',
        paypalTxnId: 'TESTPAYTXN0000001',
        category: 'RAM',
        lines: [{ category: 'RAM', qty: 1, unitCost: 10, condition: 'New' }],
      },
    });
    expect(created.status).toBe(201);
    const adv = await api('POST', `/api/orders/${created.body.id}/advance`, { token });
    expect(adv.status).toBe(200);
    return created.body.id;
  }

  it('manager sees other purchasers\' POs when not previewing', async () => {
    const { token: marcusTok } = await loginAs(MARCUS);
    const marcusPo = await makeAdvancedPO(marcusTok);

    const { token: priyaTok } = await loginAs(PRIYA);
    const priyaPo = await makeAdvancedPO(priyaTok);

    const { token: alexTok } = await loginAs(ALEX);
    const list = await api<{ orders: OrderSummary[] }>('GET', '/api/orders', { token: alexTok });
    expect(list.status).toBe(200);
    const ids = list.body.orders.map(o => o.id);
    expect(ids).toContain(marcusPo);
    expect(ids).toContain(priyaPo);
  });

  it('manager previewing a purchaser is scoped to own POs and 403s on others', async () => {
    const { token: marcusTok } = await loginAs(MARCUS);
    const marcusPo = await makeAdvancedPO(marcusTok);

    const { token: alexTok } = await loginAs(ALEX);
    const setPref = await api('PATCH', '/api/me/preferences', {
      token: alexTok,
      body: { 'tweaks.previewRole': 'purchaser' },
    });
    expect(setPref.status).toBe(200);

    const list = await api<{ orders: OrderSummary[] }>('GET', '/api/orders', { token: alexTok });
    expect(list.status).toBe(200);
    expect(list.body.orders.find(o => o.id === marcusPo)).toBeUndefined();
    expect(list.body.orders.every(o => o.userId !== undefined)).toBe(true);

    const detail = await api('GET', `/api/orders/${marcusPo}`, { token: alexTok });
    expect(detail.status).toBe(403);

    const events = await api('GET', `/api/orders/${marcusPo}/events`, { token: alexTok });
    expect(events.status).toBe(403);
  });

  it('a role of its own with the tab is scoped alike, and still saves as the manager', async () => {
    const { token: marcusTok } = await loginAs(MARCUS);
    const marcusPo = await makeAdvancedPO(marcusTok);
    const { token } = await loginAs(ALEX);
    const sql = getTestDb();
    await sql`INSERT INTO roles (id, name) VALUES ('r1', 'Buyer')`;
    await sql`INSERT INTO role_access (role_id, access) VALUES ('r1', 'orders.view')`;
    await api('PATCH', '/api/me/preferences', { token, body: { 'tweaks.previewRole': 'r1' } });

    const list = await api<{ orders: OrderSummary[] }>('GET', '/api/orders', { token });
    expect(list.status).toBe(200);
    expect(list.body.orders.find(o => o.id === marcusPo)).toBeUndefined();
    expect((await api('GET', `/api/orders/${marcusPo}`, { token })).status).toBe(403);
    expect((await api('PATCH', `/api/orders/${marcusPo}`, { token, body: { notes: 'mine to change' } })).status).toBe(200);
  });

  it('ending the preview restores full manager visibility', async () => {
    const { token: marcusTok } = await loginAs(MARCUS);
    const marcusPo = await makeAdvancedPO(marcusTok);

    const { token: alexTok } = await loginAs(ALEX);
    await api('PATCH', '/api/me/preferences', {
      token: alexTok, body: { 'tweaks.previewRole': 'purchaser' },
    });
    await api('PATCH', '/api/me/preferences', {
      token: alexTok, body: { 'tweaks.previewRole': null },
    });

    const list = await api<{ orders: OrderSummary[] }>('GET', '/api/orders', { token: alexTok });
    expect(list.body.orders.find(o => o.id === marcusPo)).toBeDefined();

    const detail = await api('GET', `/api/orders/${marcusPo}`, { token: alexTok });
    expect(detail.status).toBe(200);
  });
});
