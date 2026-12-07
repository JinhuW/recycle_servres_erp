import { describe, it, expect, beforeEach } from 'vitest';
import { getTestDb, resetDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';

describe('/api/workspace', () => {
  beforeEach(async () => { await resetDb(); });

  it('GET returns defaults', async () => {
    const { token } = await loginAs(ALEX);
    const r = await api<{ settings: Record<string, unknown> }>('GET', '/api/workspace', { token });
    expect(r.status).toBe(200);
    expect(r.body.settings.currency).toBe('USD');
    expect(r.body.settings.timezone).toBe('America/Los_Angeles');
  });

  it('PATCH manager can update', async () => {
    const { token } = await loginAs(ALEX);
    const r = await api('PATCH', '/api/workspace', { token, body: { currency: 'HKD' } });
    expect(r.status).toBe(200);
    const got = await api<{ settings: Record<string, unknown> }>('GET', '/api/workspace', { token });
    expect(got.body.settings.currency).toBe('HKD');
  });

  it('PATCH of ai_models waits for a key change holding the AI config lock, so a reset is not undone', async () => {
    const { token } = await loginAs(ALEX);
    const sql = getTestDb();
    let release!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => { locked = r; });
    // Stands in for a key save: it holds the lock and re-pins the old picks.
    const holder = sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('ai_config'))`;
      locked();
      await released;
      await tx`
        INSERT INTO workspace_settings (key, value, updated_at)
        VALUES ('ai_models', ${tx.json({ default: 'anthropic:claude-sonnet-5-5' })}, NOW())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`;
    });
    await isLocked;

    let done = false;
    const patch = api('PATCH', '/api/workspace', { token, body: { ai_models: { default: null } } })
      .then((r) => { done = true; return r; });
    await new Promise((r) => setTimeout(r, 300));
    expect(done).toBe(false);

    release();
    await holder;
    expect((await patch).status).toBe(200);
    const [row] = await sql<Array<{ value: unknown }>>`SELECT value FROM workspace_settings WHERE key = 'ai_models'`;
    expect(row!.value).toEqual({ default: null });
  });

  it('PATCH purchaser is forbidden', async () => {
    const { token } = await loginAs(MARCUS);
    const r = await api('PATCH', '/api/workspace', { token, body: { currency: 'EUR' } });
    expect(r.status).toBe(403);
  });
});
