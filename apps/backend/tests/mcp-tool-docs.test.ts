import { describe, it, expect, beforeAll } from 'vitest';
import { resetDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX, MARCUS, EBAY } from './helpers/auth';

type Catalog = { scopes: { scope: string; tools: { name: string; readOnly: boolean; params: unknown[] }[] }[] };

describe('GET /api/me/mcp-tools', () => {
  beforeAll(async () => { await resetDb(); });

  it('lists every tool-bearing scope for a manager', async () => {
    const { token } = await loginAs(ALEX);
    const r = await api<Catalog>('GET', '/api/me/mcp-tools', { cookies: { at: token } });
    expect(r.status).toBe(200);
    const scopes = r.body.scopes.map(s => s.scope);
    for (const s of ['market:read', 'market:write', 'sellorder:read', 'sellorder:write', 'wechat:read',
      'finance:read', 'po:read', 'inventory:read']) expect(scopes).toContain(s);
    // Service-only scopes open no tool, so they have nothing to document.
    for (const s of ['wechat:write', 'fleet:read', 'pool:write', 'fbchat:write']) expect(scopes).not.toContain(s);
    const dash = r.body.scopes.find(s => s.scope === 'finance:read')!.tools.find(t => t.name === 'get_dashboard');
    expect(dash?.readOnly).toBe(true);
    expect(dash?.params.length).toBeGreaterThan(0);
  });

  it('lists only what a purchaser\'s consent can grant', async () => {
    const { token } = await loginAs(MARCUS);
    const r = await api<Catalog>('GET', '/api/me/mcp-tools', { cookies: { at: token } });
    expect(r.status).toBe(200);
    expect(r.body.scopes.map(s => s.scope)).toEqual(['market:read']);
    expect(r.body.scopes[0].tools.map(t => t.name).sort()).toEqual(['get_market_value', 'list_market_values']);
  });

  it('lists nothing for the eBay operator, whose consent grants nothing', async () => {
    const { token } = await loginAs(EBAY);
    const r = await api<Catalog>('GET', '/api/me/mcp-tools', { cookies: { at: token } });
    expect(r.status).toBe(200);
    expect(r.body.scopes).toEqual([]);
  });
});
