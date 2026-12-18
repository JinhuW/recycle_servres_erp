import { describe, it, expect, beforeEach } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { api, testEnv } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';
import { createOAuthClient } from '../src/oauth/clients';
import { issueRefreshToken, rotateRefreshToken } from '../src/oauth/tokens';

// H1 regression: DELETE /api/members/:id blocks self-removal and removing the
// last active manager, but PATCH /api/members/:id (which accepts {active} and
// {role}) had NO such guards — a manager could deactivate themselves or the
// last manager and permanently lock everyone out.

const SOFIA = 'sofia@recycleservers.io'; // second seeded manager

type M = { id: string; email: string; role: string; active: boolean };

async function members(token: string): Promise<M[]> {
  const r = await api<{ items: M[] }>('GET', '/api/members?includeInactive=true', { token });
  return r.body.items;
}
const byEmail = (list: M[], email: string) => list.find(m => m.email === email)!;

describe('PATCH /api/members/:id — lockout guards', () => {
  beforeEach(async () => { await resetDb(); });

  it('rejects a manager deactivating themselves', async () => {
    const { token } = await loginAs(ALEX);
    const me = byEmail(await members(token), ALEX);

    const r = await api('PATCH', `/api/members/${me.id}`, { token, body: { active: false } });
    expect(r.status).toBe(400);

    const after = byEmail(await members(token), ALEX);
    expect(after.active).toBe(true);
  });

  it('refuses a manager setting their own password here, where the current one is never asked', async () => {
    const { token } = await loginAs(ALEX);
    const me = byEmail(await members(token), ALEX);
    const [before] = await getTestDb()`SELECT password_hash FROM users WHERE id = ${me.id}`;

    const r = await api('PATCH', `/api/members/${me.id}`, { token, body: { password: 'a-brand-new-pass-1' } });
    expect(r.status).toBe(400);
    const [after] = await getTestDb()`SELECT password_hash FROM users WHERE id = ${me.id}`;
    expect(after.password_hash).toBe(before.password_hash);
    // Other fields of one's own profile still save.
    expect((await api('PATCH', `/api/members/${me.id}`, { token, body: { title: 'Boss' } })).status).toBe(200);
  });

  it('rejects deactivating the last active manager', async () => {
    const { token } = await loginAs(ALEX);
    const sofia = byEmail(await members(token), SOFIA);
    // Soft-delete the other manager so ALEX is the only active manager left.
    expect((await api('DELETE', `/api/members/${sofia.id}`, { token })).status).toBe(200);

    const me = byEmail(await members(token), ALEX);
    const r = await api('PATCH', `/api/members/${me.id}`, { token, body: { active: false } });
    expect(r.status).toBe(400);
    expect(byEmail(await members(token), ALEX).active).toBe(true);
  });

  it('rejects demoting the last active manager to purchaser', async () => {
    const { token } = await loginAs(ALEX);
    const sofia = byEmail(await members(token), SOFIA);
    expect((await api('DELETE', `/api/members/${sofia.id}`, { token })).status).toBe(200);

    const me = byEmail(await members(token), ALEX);
    const r = await api('PATCH', `/api/members/${me.id}`, { token, body: { role: 'purchaser' } });
    expect(r.status).toBe(400);
    expect(byEmail(await members(token), ALEX).role).toBe('manager');
  });

  // The count ran before the update's transaction, so two self-demotions
  // racing each saw the other manager still standing and both went through.
  it('serialises concurrent demotions so one active manager always remains', async () => {
    const alex = await loginAs(ALEX);
    const sofia = await loginAs(SOFIA);
    const results = await Promise.all([
      api('PATCH', `/api/members/${alex.user.id}`, { token: alex.token, body: { role: 'purchaser' } }),
      api('PATCH', `/api/members/${sofia.user.id}`, { token: sofia.token, body: { role: 'purchaser' } }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    const [{ n }] = await getTestDb()<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM users WHERE role = 'manager' AND active`;
    expect(n).toBe(1);
  });

  it('a concurrent deactivation and demotion of the last two managers leave one', async () => {
    const alex = await loginAs(ALEX);
    const sofia = await loginAs(SOFIA);
    const results = await Promise.all([
      api('DELETE', `/api/members/${sofia.user.id}`, { token: alex.token }),
      api('PATCH', `/api/members/${alex.user.id}`, { token: sofia.token, body: { role: 'purchaser' } }),
    ]);
    // The loser stopped being a manager by the winner's write: refused with a
    // 403 under the lock, or with the 401 a deactivated manager's own request
    // gets when the deactivation lands before it is checked at all.
    const statuses = results.map((r) => r.status).sort();
    expect(statuses[0]).toBe(200);
    expect([401, 403]).toContain(statuses[1]);
    const [{ n }] = await getTestDb()<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM users WHERE role = 'manager' AND active`;
    expect(n).toBe(1);
  });

  it('still allows deactivating a non-last manager', async () => {
    const { token } = await loginAs(ALEX);
    const sofia = byEmail(await members(token), SOFIA);

    const r = await api('PATCH', `/api/members/${sofia.id}`, { token, body: { active: false } });
    expect(r.status).toBe(200);
    expect(byEmail(await members(token), SOFIA).active).toBe(false);
  });
});

describe('PATCH /api/members/:id — deactivation ends sessions', () => {
  beforeEach(async () => { await resetDb(); });

  it('revokes the member’s cookie refresh families and OAuth grants', async () => {
    const { token } = await loginAs(ALEX);
    const marcus = await loginAs(MARCUS);
    const db = getTestDb();
    const client = await createOAuthClient(db, {
      name: 'deactivate-test', redirectUris: ['https://x/cb'],
      grantTypes: ['authorization_code', 'refresh_token'], scopes: ['market:read'],
      createdBy: null, public: false,
    });
    const grant = await issueRefreshToken(db, testEnv, {
      clientId: client.clientId, userId: marcus.user.id, scopes: ['market:read'],
    });

    const r = await api('PATCH', `/api/members/${marcus.user.id}`, { token, body: { active: false } });
    expect(r.status).toBe(200);

    const live = await db<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM refresh_tokens
      WHERE user_id = ${marcus.user.id} AND revoked_at IS NULL
    `;
    expect(live[0].n).toBe(0);
    // Revoked, not merely refused while inactive: reactivating must not bring
    // either grant back.
    await db`UPDATE users SET active = TRUE WHERE id = ${marcus.user.id}`;
    expect((await api('POST', '/api/auth/refresh', { cookies: { rt: marcus.cookies.rt } })).status)
      .toBe(401);
    expect((await rotateRefreshToken(db, testEnv, grant.raw, client.clientId)).ok).toBe(false);
  });
});
