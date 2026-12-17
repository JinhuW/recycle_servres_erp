import { describe, it, expect, beforeEach } from 'vitest';
import { builtInAccess } from '@recycle-erp/shared';
import { resetDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX, EBAY, MARCUS } from './helpers/auth';
import { freeSellableLine } from './helpers/inventory';
import { restrictScopes } from '../src/oauth/tokens';

// The eBay operator is denied by default in authMiddleware, so this samples
// the routes that check no role at all as well as the manager-only ones.
const DENIED: [string, string][] = [
  ['GET', '/api/orders'],
  ['GET', '/api/inventory'],
  ['GET', '/api/inventory/products'],
  ['GET', '/api/sell-orders'],
  ['GET', '/api/sell-orders/sellable'],
  ['GET', '/api/dashboard'],
  ['GET', '/api/home'],
  ['GET', '/api/market'],
  ['GET', '/api/market/parts'],
  ['GET', '/api/accounting/entries'],
  ['GET', '/api/leads/reddit'],
  ['GET', '/api/customers'],
  ['GET', '/api/suppliers'],
  ['GET', '/api/packages'],
  ['GET', '/api/after-sales'],
  ['GET', '/api/actions'],
  ['GET', '/api/activity'],
  ['GET', '/api/members'],
  ['GET', '/api/workspace/fx-rates'],
  ['GET', '/api/tracker/workers'],
  ['GET', '/api/coordinator/fleet'],
  ['GET', '/api/facebook-pool/accounts'],
  ['GET', '/api/fleet/hosts'],
  ['GET', '/api/ai/models'],
  ['GET', '/api/bank-transactions'],
  ['GET', '/api/oauth/clients'],
  ['POST', '/api/scan/label'],
  ['PATCH', '/api/workspace'],
];

const ALLOWED: string[] = [
  '/api/ebay/listings', '/api/ebay/sales', '/api/me', '/api/lookups', '/api/workspace',
  '/api/members/names', '/api/notifications', '/api/warehouses',
];

describe('eBay role gate', () => {
  beforeEach(async () => { await resetDb(); });

  it('the eBay operator reaches the eBay desk and the app shell, nothing else', async () => {
    const { token, user } = await loginAs(EBAY);
    expect(user.role).toBe('ebay');
    for (const [method, path] of DENIED) {
      const r = await api(method as 'GET', path, { token, body: method === 'GET' ? undefined : {} });
      expect([path, r.status]).toEqual([path, 403]);
    }
    for (const path of ALLOWED) {
      const r = await api('GET', path, { token });
      expect([path, r.status]).toEqual([path, 200]);
    }
    const pref = await api('PATCH', '/api/me/preferences', { token, body: { 'tweaks.density': 'compact' } });
    expect(pref.status).not.toBe(403);
  });

  it("the operator's listing JSON carries no cost, supplier or purchaser", async () => {
    const { token } = await loginAs(ALEX);
    const line = await freeSellableLine(token, 1);
    expect((await api('POST', '/api/ebay/listings', {
      token, body: { inventoryId: line.id, listings: [{ qty: 1, listPrice: 50 }] },
    })).status).toBe(201);
    const { token: op } = await loginAs(EBAY);
    const r = await api<{ rows: Record<string, unknown>[] }>('GET', '/api/ebay/listings', { token: op });
    expect(r.status).toBe(200);
    expect(r.body.rows).toHaveLength(1);
    const text = JSON.stringify(r.body);
    expect(text).not.toMatch(/cost|supplier|purchaser|commission|user_name|userName/i);
    expect(text).not.toContain(String(line.unit_cost));
  });

  it('a purchaser gets nothing from the eBay desk', async () => {
    const { token } = await loginAs(MARCUS);
    expect((await api('GET', '/api/ebay/listings', { token })).status).toBe(403);
    expect((await api('POST', '/api/ebay/listings', { token, body: {} })).status).toBe(403);
    expect((await api('POST', '/api/ebay/listings/EB-1/end', { token, body: { reason: 'no_buyer' } })).status).toBe(403);
    expect((await api('POST', '/api/ebay/listings/EB-1/sales', { token, body: {} })).status).toBe(403);
  });

  it('a manager creates an eBay member, who signs in to the eBay role', async () => {
    const { token } = await loginAs(ALEX);
    const r = await api<{ id: string; password: string }>('POST', '/api/members', {
      token, body: { email: 'seller@recycleservers.io', name: 'Eb Seller', role: 'ebay', password: 'a-long-password-1' },
    });
    expect(r.status).toBe(201);
    const { user, token: op } = await loginAs('seller@recycleservers.io', 'a-long-password-1');
    expect(user.role).toBe('ebay');
    expect((await api('GET', '/api/orders', { token: op })).status).toBe(403);
    expect((await api('GET', '/api/ebay/listings', { token: op })).status).toBe(200);
  });

  it('a purchaser given the eBay desk works it as the operator does, and keeps the purchaser pages', async () => {
    const { token: mgr } = await loginAs(ALEX);
    const line = await freeSellableLine(mgr, 1);
    expect((await api('POST', '/api/ebay/listings', {
      token: mgr, body: { inventoryId: line.id, listings: [{ qty: 1, listPrice: 50 }] },
    })).status).toBe(201);
    const list = await api<{ items: { id: string; email: string; ebayAccess: boolean }[] }>(
      'GET', '/api/members', { token: mgr });
    const marcus = list.body.items.find(m => m.email === MARCUS)!;
    expect(marcus.ebayAccess).toBe(false);

    expect((await api('PATCH', `/api/members/${marcus.id}`, { token: mgr, body: { ebayAccess: true } })).status).toBe(200);
    const after = await api<{ items: { email: string; ebayAccess: boolean }[] }>('GET', '/api/members', { token: mgr });
    expect(after.body.items.find(m => m.email === MARCUS)!.ebayAccess).toBe(true);

    const { token, user, cookies } = await loginAs(MARCUS);
    expect(user.role).toBe('purchaser');
    expect((user as { ebayAccess?: boolean }).ebayAccess).toBe(true);
    const me = await api<{ user: { ebayAccess: boolean } }>('GET', '/api/me', { token });
    expect(me.body.user.ebayAccess).toBe(true);
    const r = await api<{ rows: Record<string, unknown>[] }>('GET', '/api/ebay/listings', { token });
    expect(r.status).toBe(200);
    expect(r.body.rows).toHaveLength(1);
    expect((await api('GET', '/api/ebay/sales', { token })).status).toBe(200);
    expect((await api('GET', '/api/orders', { token })).status).toBe(200);
    // Sending stock to eBay stays a manager's call, as for the operator.
    expect((await api('POST', '/api/ebay/listings', {
      token, body: { inventoryId: line.id, listings: [{ qty: 1, listPrice: 50 }] },
    })).status).toBe(403);
    expect((await api('GET', '/api/ebay/connection', { token })).status).toBe(403);

    // Taking it away closes the desk on the next request: the session's token
    // is refused once, and the one it refreshes into no longer opens it.
    expect((await api('PATCH', `/api/members/${marcus.id}`, { token: mgr, body: { ebayAccess: false } })).status).toBe(200);
    expect((await api('GET', '/api/ebay/listings', { token })).status).toBe(401);
    const refresh = await api('POST', '/api/auth/refresh', { cookies: { rt: cookies.rt! } });
    expect(refresh.status).toBe(200);
    expect((await api('GET', '/api/ebay/listings', { token: refresh.setCookies.at })).status).toBe(403);
  });

  it('only a purchaser can be given the eBay desk, and leaving purchaser clears it', async () => {
    const { token: mgr } = await loginAs(ALEX);
    const list = await api<{ items: { id: string; email: string }[] }>('GET', '/api/members', { token: mgr });
    const id = (email: string) => list.body.items.find(m => m.email === email)!.id;
    expect((await api('PATCH', `/api/members/${id(EBAY)}`, { token: mgr, body: { ebayAccess: true } })).status).toBe(400);
    expect((await api('PATCH', `/api/members/${id(MARCUS)}`, { token: mgr, body: { ebayAccess: 'yes' } })).status).toBe(400);
    expect((await api('POST', '/api/members', {
      token: mgr, body: { email: 'm2@recycleservers.io', name: 'M Two', role: 'manager', ebayAccess: true },
    })).status).toBe(400);

    const made = await api<{ id: string }>('POST', '/api/members', {
      token: mgr, body: { email: 'p2@recycleservers.io', name: 'P Two', role: 'purchaser', ebayAccess: true, password: 'a-long-password-1' },
    });
    expect(made.status).toBe(201);
    expect((await api('PATCH', `/api/members/${made.body.id}`, { token: mgr, body: { role: 'manager' } })).status).toBe(200);
    expect((await api('PATCH', `/api/members/${made.body.id}`, { token: mgr, body: { role: 'purchaser' } })).status).toBe(200);
    const { token } = await loginAs('p2@recycleservers.io', 'a-long-password-1');
    expect((await api('GET', '/api/ebay/listings', { token })).status).toBe(403);
  });

  it('OAuth grants the eBay role no scopes', () => {
    expect(restrictScopes(['market:read', 'orders:read'], { role: 'ebay', access: builtInAccess('ebay') })).toEqual([]);
    expect(restrictScopes(['market:read', 'orders:read'], { role: 'purchaser', access: builtInAccess('purchaser') })).toEqual(['market:read']);
  });
});
