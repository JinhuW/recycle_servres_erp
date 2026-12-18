import { describe, it, expect, beforeEach } from 'vitest';
import { resetDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX } from './helpers/auth';

describe('GET /api/market — target margin', () => {
  beforeEach(async () => { await resetDb(); });

  it('uses the workspace-configured target_margin for maxBuy', async () => {
    const { token } = await loginAs(ALEX);

    const def = await api<{ targetMargin: number; items: { avgSell: number; maxBuy: number; lastPrice: number | null }[] }>(
      'GET', '/api/market', { token });
    expect(def.status).toBe(200);
    expect(def.body.targetMargin).toBe(0.30);

    const w = await api('PATCH', '/api/workspace', { token, body: { target_margin: 0.5 } });
    expect(w.status).toBe(200);

    const r = await api<{ targetMargin: number; items: { avgSell: number; maxBuy: number; lastPrice: number | null }[] }>(
      'GET', '/api/market', { token });
    expect(r.body.targetMargin).toBe(0.5);
    const row = r.body.items.find(i => i.avgSell > 0)!;
    const basis = row.lastPrice ?? row.avgSell;
    expect(row.maxBuy).toBeCloseTo(+(basis * 0.5).toFixed(2), 2);

    const item = (r.body as any).items[0];
    // App versions up to 1.524.0 crash on a row without it.
    expect(item.ebay).toMatchObject({ price: null, url: null, skip: null });
    expect(item).toHaveProperty('lastPrice');
    expect(item).toHaveProperty('lastPriceAt');
    expect(item).toHaveProperty('lastPriceSource');
    expect(item).toHaveProperty('recentPrices');
    expect(Array.isArray(item.recentPrices)).toBe(true);
    if (item.recentPrices.length >= 2) {
      const first = new Date(item.recentPrices[0].ts).getTime();
      const last = new Date(item.recentPrices[item.recentPrices.length - 1].ts).getTime();
      expect(last).toBeGreaterThanOrEqual(first); // oldest first
    }
    // avg_sell still present (MCP/legacy compatibility)
    expect(item).toHaveProperty('avgSell');
  });
});
